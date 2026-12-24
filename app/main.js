// International Call for Linux: internationalcall.co in a window of its own, so the app always runs the same calling the
// site runs. What is native here: phone links from any other program open in the dialer, the computer stays awake while
// a call is on, closing the window during a call asks first, and other websites open in your own browser.
const { app, BrowserWindow, clipboard, dialog, powerSaveBlocker, session, shell } = require("electron");
const { execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const HOME = "https://internationalcall.co";
const START = `${HOME}/?app=linux&utm_source=linux-app`;
const CHECK = process.argv.find((a) => a.startsWith("--check="))?.slice(8); // ci/check.sh: writes what the window shows, then quits
const ICON = path.join(__dirname, "icon.png");

app.setName("International Call");
app.commandLine.appendSwitch("disable-features", "MediaSessionService,HardwareMediaKeyHandling");

let win = null;
let awake = null;
let quiet;

const hostOf = (url) => { try { return new URL(url).host; } catch { return ""; } };
const isOurs = (url) => { const h = hostOf(url); return h === "internationalcall.co" || h.endsWith(".internationalcall.co"); };
const isPayment = (url) => /(^|\.)(stripe\.com|stripe\.network|link\.com)$/.test(hostOf(url));

/** tel:, callto: and the old skype: links that hold a phone number. Null when there is no number in it. */
function numberIn(link) {
  const m = /^(tel|callto|skype):(.+)$/i.exec(String(link || "").trim());
  if (!m) return null;
  let rest = m[2].split(/[?;]/)[0];
  try { rest = decodeURIComponent(rest); } catch { /* keep it as it came */ }
  const digits = rest.replace(/[^\d+*#]/g, "");
  return digits.replace(/\D/g, "").length >= 3 && !/[a-z]{3}/i.test(rest) ? digits : null;
}
const linkIn = (argv) => argv.map(numberIn).find(Boolean) || null;
const pageFor = (number) => (number ? `${HOME}/?tel=${encodeURIComponent(`tel:${number}`)}&utm_source=linux-app` : START);

function openOutside(url) {
  if (/^(https?|mailto):/i.test(url)) shell.openExternal(url).catch(() => {});
}

/**
 * Ubuntu and other systems with snaps keep the microphone off for an app from the store until the person switches it on once (or the store grants it
 * to the app). Without it the other side hears nothing, so we ask before the first call and show the one step it takes.
 */
const MIC_COMMAND = "sudo snap connect international-call:audio-record";
const microphoneOn = () => new Promise((done) => {
  if (!process.env.SNAP) return done(true);
  execFile("snapctl", ["is-connected", "audio-record"], (error) => done(!error || typeof error.code !== "number"));
});
let asking = null;
function askForMicrophone() {
  asking ??= (async () => {
    let copied = false;
    while (win && !(await microphoneOn())) {
      const { response } = await dialog.showMessageBox(win, {
        type: "info", title: "International Call", noLink: true,
        buttons: ["It is on now", copied ? "Command copied" : "Copy the command", "Later"], defaultId: 0, cancelId: 2,
        message: "Turn on the microphone",
        detail: `Your computer keeps it off for a new app, so the person you call would not hear you.\n\nOpen Settings, then Apps, then International Call, and switch on "Record audio".\n\nOr paste this in a terminal:\n${MIC_COMMAND}`,
      });
      if (response === 2) break;
      if (response === 1) { clipboard.writeText(MIC_COMMAND); copied = true; }
    }
    return microphoneOn();
  })().finally(() => { asking = null; });
  return asking;
}

/** Links that leave the site open in the person's own browser; a payment's or a bank's own window stays with the app. */
function guard(contents) {
  contents.setWindowOpenHandler(({ url }) => {
    const child = { action: "allow", overrideBrowserWindowOptions: { icon: ICON, autoHideMenuBar: true, width: 760, height: 820, webPreferences: { sandbox: true, contextIsolation: true } } };
    if (url === "about:blank" || isPayment(url) || isOurs(url)) return child;
    openOutside(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event) => {
    const { url } = event;
    const number = numberIn(url);
    if (number) { event.preventDefault(); win?.loadURL(pageFor(number)); return; }
    // From our own page to someone else's site: their browser. From a bank's or Stripe's page: part of paying, so it stays.
    if (isOurs(contents.getURL()) && !isOurs(url) && !isPayment(url)) { event.preventDefault(); openOutside(url); }
  });
}

/** While a call makes sound the computer does not go to sleep, and for five minutes after it (a silent hold is still a call). */
function stayAwake(on) {
  clearTimeout(quiet);
  if (on) { if (awake === null) awake = powerSaveBlocker.start("prevent-app-suspension"); return; }
  quiet = setTimeout(() => { if (awake !== null) powerSaveBlocker.stop(awake); awake = null; }, 5 * 60 * 1000);
}

function createWindow() {
  win = new BrowserWindow({
    title: "International Call", icon: ICON, width: 1080, height: 860, minWidth: 340, minHeight: 520,
    backgroundColor: "#ffffff", autoHideMenuBar: true, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  const { webContents } = win;
  win.once("ready-to-show", () => { win?.show(); if (!CHECK) askForMicrophone(); });
  win.on("closed", () => { win = null; });
  webContents.on("audio-state-changed", ({ audible }) => stayAwake(audible));
  webContents.on("will-prevent-unload", (event) => {
    const answer = dialog.showMessageBoxSync(win, {
      type: "question", buttons: ["Keep the call", "End the call"], defaultId: 0, cancelId: 0,
      message: "A call is on.", detail: "Closing the window ends it.",
    });
    if (answer === 1) event.preventDefault();
  });
  webContents.on("did-fail-load", (_event, code, _text, url, isMainFrame) => {
    if (isMainFrame && code !== -3) win?.loadFile(path.join(__dirname, "offline.html"), { query: { to: isOurs(url) ? url : START } });
  });
  win.loadURL(pageFor(linkIn(process.argv)));
  if (CHECK) webContents.once("did-finish-load", () => setTimeout(() => runCheck(webContents), 12000));
}

async function runCheck(contents) {
  const seen = await contents.executeJavaScript(`(async () => {
    const out = { url: location.href, title: document.title, agent: navigator.userAgent, h1: document.querySelector("h1")?.innerText,
      width: document.documentElement.scrollWidth, inner: innerWidth, number: document.querySelector("input[type=tel]")?.value, rtc: typeof RTCPeerConnection };
    try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); const t = s.getAudioTracks()[0];
      const c = new AudioContext(); const a = c.createAnalyser(); c.createMediaStreamSource(s).connect(a); await c.resume();
      const b = new Uint8Array(a.fftSize); let peak = 0;
      for (let i = 0; i < 30; i++) { await new Promise((r) => setTimeout(r, 100)); a.getByteTimeDomainData(b); for (const v of b) peak = Math.max(peak, Math.abs(v - 128)); }
      out.mic = t.label; out.peak = peak; out.inputs = (await navigator.mediaDevices.enumerateDevices()).map((d) => d.kind + ": " + d.label); }
    catch (e) { out.mic = "refused: " + e.name + " " + e.message; }
    return out; })()`, true).catch((e) => ({ failed: String(e) }));
  fs.writeFileSync(CHECK, JSON.stringify(seen, null, 1));
  const picture = await contents.capturePage();
  fs.writeFileSync(CHECK.replace(/\.json$/, ".png"), picture.toPNG());
  app.exit(0);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", (_event, argv) => {
    if (!win) return createWindow();
    const number = linkIn(argv);
    if (win.isMinimized()) win.restore();
    win.focus();
    if (number) win.loadURL(pageFor(number));
  });
  app.on("web-contents-created", (_event, contents) => guard(contents));
  app.whenReady().then(() => {
    const s = session.defaultSession;
    // The page sees an ordinary browser of this version, with the app's own name behind it.
    s.setUserAgent(`Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome.split(".")[0]}.0.0.0 Safari/537.36 InternationalCallLinux/${app.getVersion()}`);
    const allowed = new Set(["media", "notifications", "clipboard-sanitized-write", "speaker-selection", "fullscreen"]);
    s.setPermissionRequestHandler(async (contents, permission, done, details) => {
      const fits = allowed.has(permission) && isOurs(details.requestingUrl || contents.getURL()) && !(details.mediaTypes || []).includes("video");
      done(fits && (permission !== "media" || CHECK ? fits : await askForMicrophone()));
    });
    s.setPermissionCheckHandler((_contents, permission, origin) => allowed.has(permission) && isOurs(origin));
    createWindow();
  });
  app.on("window-all-closed", () => app.quit());
}
