#!/bin/bash
# Installs the snap on a real Ubuntu and opens it with a sound server whose microphone plays a tone.
# Writes to out/: mic-off.png (what a person sees before the microphone is on), then for a plain start and for a clicked
# phone link the window (png) and what the page says (json: address, title, number, microphone, how loud it heard the tone).
set -uxo pipefail
mkdir -p out
# With FROM_STORE set it is the version people get from the Snap Store, not the one just built.
if [ -n "${FROM_STORE:-}" ]; then sudo snap install international-call; else sudo snap install --dangerous "$(ls ./*.snap | head -1)"; fi
snap list international-call | tee out/version.txt
sudo apt-get update -qq; sudo apt-get install -y -qq pulseaudio pulseaudio-utils xvfb dbus-user-session desktop-file-utils imagemagick >/dev/null
# A snap starts in a login session only: the runner gets one of its own.
sudo loginctl enable-linger "$(id -un)"; sleep 4
export XDG_RUNTIME_DIR=/run/user/$(id -u); export DBUS_SESSION_BUS_ADDRESS=unix:path=$XDG_RUNTIME_DIR/bus
Xvfb :99 -screen 0 1280x960x24 >/dev/null 2>&1 & screen=$!
export DISPLAY=:99
systemctl --user start pulseaudio 2>/dev/null || pulseaudio --start --exit-idle-time=-1
pactl load-module module-null-sink sink_name=tone sink_properties=device.description=Tone
# Chromium passes over a speaker's own monitor, so the tone reaches it through a microphone of its own.
pactl load-module module-remap-source master=tone.monitor source_name=mic source_properties=device.description=Mic
pactl set-default-source mic; pactl set-default-sink tone; pactl list short sources > out/sources.txt
python3 - <<'PY'
import math, struct, wave
w = wave.open("/tmp/tone.wav", "wb"); w.setparams((1, 2, 48000, 0, "NONE", "")); w.writeframes(b"".join(struct.pack("<h", int(12000 * math.sin(2 * math.pi * 440 * i / 48000))) for i in range(48000 * 280))); w.close()
PY
paplay --device=tone /tmp/tone.wav & tone=$!
data="$HOME/snap/international-call/common"; mkdir -p "$data"

snap run international-call > out/mic-off.log 2>&1 & opened=$!
sleep 25; import -window root out/mic-off.png; kill $opened; sleep 4

sudo snap connect international-call:audio-record
snap connections international-call > out/connections.txt
for try in home tel; do
  link=""; [ "$try" = tel ] && link="tel:+44-20-7946-0958"
  timeout 90 snap run international-call --check="$data/$try.json" $link > "out/$try.log" 2>&1
  echo "exit $?" >> "out/$try.log"
  cp "$data/$try.json" "$data/$try.png" out/
done
desktop=$(ls /var/lib/snapd/desktop/applications/international-call_*.desktop | head -1); cp "$desktop" out/; desktop-file-validate "$desktop" > out/desktop.txt 2>&1
sudo journalctl -k --since "-10 min" | grep 'apparmor="DENIED"' | grep 'snap.international-call' | sed 's/.*apparmor/apparmor/; s/pid=[0-9]*//' | cut -c1-240 | sort | uniq -c | sort -rn | head -30 > out/denied.txt
kill $tone $screen 2>/dev/null
cat out/*.json out/denied.txt; tail -15 out/*.log
exit 0
