#!/bin/bash
# Installs the snap that was just built on a real Ubuntu and opens it with a sound server whose microphone plays a tone.
# Writes what the window shows to out/: check.json (address, title, microphone, how loud it heard the tone), check.png.
set -uxo pipefail
snap_file=$(ls ./*.snap | head -1); mkdir -p out
sudo snap install --dangerous "./$snap_file"
snap connections international-call | tee out/connections.txt
sudo apt-get update -qq; sudo apt-get install -y -qq pulseaudio pulseaudio-utils xvfb dbus-x11 desktop-file-utils >/dev/null
export XDG_RUNTIME_DIR=/run/user/$(id -u); sudo mkdir -p "$XDG_RUNTIME_DIR"; sudo chown "$(id -u)" "$XDG_RUNTIME_DIR"; chmod 700 "$XDG_RUNTIME_DIR"
pulseaudio --start --exit-idle-time=-1 --disallow-exit || true
pactl load-module module-null-sink sink_name=tone sink_properties=device.description=Tone
pactl set-default-source tone.monitor; pactl set-default-sink tone
(while true; do speaker-test -D pulse -t sine -f 440 -l 1 >/dev/null 2>&1 || sleep 1; done) & tone=$!
paplay --version || true
python3 - <<'PY'
import math, struct, wave
w = wave.open("/tmp/tone.wav", "wb"); w.setparams((1, 2, 48000, 0, "NONE", "")); w.writeframes(b"".join(struct.pack("<h", int(12000 * math.sin(2 * math.pi * 440 * i / 48000))) for i in range(48000 * 60))); w.close()
PY
(paplay --device=tone /tmp/tone.wav &) 
data="$HOME/snap/international-call/common"; mkdir -p "$data"
for try in home tel; do
  link=""; [ "$try" = tel ] && link="tel:+44-20-7946-0958"
  timeout 90 dbus-run-session -- xvfb-run -a -s "-screen 0 1280x960x24" snap run international-call --check="$data/$try.json" $link > "out/$try.log" 2>&1
  echo "exit $?" >> "out/$try.log"
  cp "$data/$try.json" "$data/$try.png" out/ 2>/dev/null
done
desktop=$(ls /var/lib/snapd/desktop/applications/international-call_*.desktop | head -1); cp "$desktop" out/ ; desktop-file-validate "$desktop" | tee out/desktop.txt
sudo journalctl -k --since "-10 min" | grep -i "apparmor=\"DENIED\"" | grep international-call | cut -c1-260 | sort | uniq -c | head -40 > out/denied.txt
kill $tone 2>/dev/null
cat out/*.json out/*.txt; tail -20 out/*.log
exit 0
