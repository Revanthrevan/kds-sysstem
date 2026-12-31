#!/usr/bin/env bash
# Uses the packed app the way a person does, on an emulated Android device:  test-emulator.sh tablet|tv <system image> <device>
# The emulator sees this computer as 10.0.2.2, an ordinary address on its own network, so the search for the main PC is the real one.
set -euo pipefail
kind=$1 image=$2 device=$3; root=$(cd "$(dirname "$0")/.." && pwd); sdk=${ANDROID_HOME:?}
export PATH="$sdk/cmdline-tools/latest/bin:$sdk/platform-tools:$sdk/emulator:$PATH"
work=$(mktemp -d); export ANDROID_AVD_HOME="$work/avd"; mkdir -p "$ANDROID_AVD_HOME"      # avdmanager and emulator look in different places by default
app=app.smashboard; server=

yes | sdkmanager --licenses > /dev/null 2>&1 || true
sdkmanager --install "$image" emulator platform-tools > /dev/null
echo no | avdmanager create avd -n test -k "$image" -d "$device" > /dev/null
mkdir -p ~/.android; [ -f ~/.android/adbkey ] || adb keygen ~/.android/adbkey; adb start-server 2> /dev/null      # the device learns this key while it starts, and refuses every other
emulator -avd test -no-window -no-audio -no-snapshot -no-boot-anim -gpu swiftshader_indirect -memory 3072 > "$work/emulator.log" 2>&1 & emulator=$!
trap 'kill $emulator $server 2>/dev/null || true' EXIT

shot() { adb exec-out screencap -p > "$work/s.png"; convert "$work/s.png" -resize 1280x -quality 70 "$work/s.jpg" || return 0; base64 -w 4000 "$work/s.jpg" | sed "s/^/PIC $kind-$1 /"; }
fail() { echo "FAIL  $1"; echo "info  overlay: $(adb shell appops get $app SYSTEM_ALERT_WINDOW)"; adb logcat -d | grep -iE 'SmashBoard|Background activity|BOOT_COMPLETED|START u0' | tail -40; curl -s http://127.0.0.1:3100/test || true; adb shell uiautomator dump /sdcard/u.xml > /dev/null 2>&1 && adb shell cat /sdcard/u.xml | grep -o 'text="[^"]\+"' | head -30; adb logcat -d -t 400 | grep -iE "smashboard|AndroidRuntime|chromium" | tail -40; shot stuck; exit 1; }
until_ok() { local what=$1 seconds=$2; shift 2; local end=$((SECONDS + seconds)); while [ $SECONDS -lt $end ]; do if "$@" > /dev/null 2>&1; then echo "ok    $what"; return; fi; sleep 1; done; fail "$what"; }
ui() { adb shell rm -f /sdcard/u.xml; adb shell uiautomator dump /sdcard/u.xml > /dev/null 2>&1; adb shell cat /sdcard/u.xml; }
sees() { ui | grep -qF "text=\"$1"; }
tap() { local b; b=$(ui | grep -oE "text=\"$1\"[^>]*bounds=\"\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]\"" | head -1 | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' | tr -c '0-9\n' ' '); [ -n "$b" ] || fail "no '$1' to tap"; set -- $b; adb shell input tap $((($1 + $3) / 2)) $((($2 + $4) / 2)); }
start_pc() { node --no-warnings "$root/android/test-server.js" > "$work/server.log" 2>&1 & server=$!; for _ in $(seq 40); do curl -sf http://127.0.0.1:3100/ping > /dev/null && return; sleep 0.25; done; cat "$work/server.log"; exit 1; }
stop_pc() { kill $server; wait $server 2>/dev/null || true; }
connected() { curl -sf http://127.0.0.1:3100/test | grep -q "\"$1\":[1-9]"; }
open_app() { adb shell am start -W -n $app/.MainActivity > /dev/null; }
healthy() { if adb logcat -d | grep -E "ANR in $app|Process: $app,"; then fail 'the app crashed or did not respond'; fi; echo 'ok    no crash, no hanging'; }
on_top() { adb shell dumpsys activity activities | grep -E "ResumedActivity" | grep -q $app; }

for _ in $(seq 120); do
  kill -0 $emulator 2>/dev/null || { echo 'FAIL  the emulator stopped'; tail -30 "$work/emulator.log"; exit 1; }
  timeout 5 adb wait-for-device && break
done
ready() { local i; for i in $(seq 100); do timeout 10 adb shell true > /dev/null 2>&1 && return; sleep 1.5; done; echo 'FAIL  no connection to the device'; adb devices; exit 1; }      # it first refuses while it is still starting
ready
for _ in $(seq 200); do [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] && break; sleep 1.5; done
adb root > /dev/null || true; sleep 3; ready
adb shell settings put global window_animation_scale 0; adb shell settings put global hide_error_dialogs 1;      # Android's own parts can be slow here; our app is checked in healthy()
adb shell settings put secure immersive_mode_confirmations confirmed
echo "info  Android $(adb shell getprop ro.build.version.release), page engine $(adb shell dumpsys webviewupdate | grep -i 'current webview package' | head -1)"
until_ok 'the app installs' 90 adb install -r "$root/public/SmashBoard.apk"

[ "$kind" = tv ] || sleep 60            # a new tablet sets up Google Play services first and restarts them once
if [ "$kind" = tv ]; then role=tv; else role=board; fi
start_pc
open_app
until_ok 'asks what this screen is for' 40 sees 'What is this screen for?'; shot 1-question
if [ "$kind" = tv ]; then adb shell input keyevent DPAD_DOWN; sleep 1; adb shell input keyevent DPAD_CENTER; else tap 'Kitchen board'; fi      # the TV with its remote control only
until_ok 'finds the main PC by itself and shows the page' 60 connected $role
sleep 8; shot 2-page
if [ "$kind" = tv ]; then
  curl -s -X POST "http://127.0.0.1:3100/announce?id=1"
  until_ok 'the TV asks for the spoken sentence without a press' 30 connected spoken; sleep 3; shot 3-spoken
fi
adb shell dumpsys window | grep -q 'KEEP_SCREEN_ON' && echo 'ok    keeps the screen on' || fail 'keeps the screen on'

adb shell input keyevent BACK; until_ok 'Back opens the menu' 20 sees 'Search for the main PC again'; shot 4-menu; adb shell input keyevent BACK

stop_pc; sleep 25; start_pc
until_ok 'comes back after the main PC restarts' 60 connected $role

if [ "$(adb shell id -u | tr -d '\r')" = 0 ]; then
  # Google Play services restart when they update themselves. Android then closes every app that is using their fonts at that moment.
  sleep 45; before=$(adb shell pidof $app | tr -d '\r'); adb shell 'pkill -9 -f com.google.android.gms' || true; sleep 15
  adb logcat -d | grep -E "Killing .*$app" | tail -3 | sed 's/^/info  /' || true
  [ -n "$before" ] && [ "$(adb shell pidof $app | tr -d '\r')" = "$before" ] && on_top && connected $role && echo 'ok    stays open when Google Play services restart' || fail 'stays open when Google Play services restart'
fi

adb shell am force-stop $app; stop_pc; open_app
until_ok 'says so when the main PC is off' 40 sees 'The main PC does not answer'; shot 5-off
start_pc; until_ok 'opens by itself when the main PC is on again' 60 connected $role

if [ "$(adb shell id -u | tr -d '\r')" = 0 ]; then          # changing the remembered address needs a device that allows it; the TV image does not
  adb shell am force-stop $app; adb shell "sed -i 's/10\.0\.2\.2:/10.0.2.77:/' /data/data/$app/shared_prefs/app.xml"; adb shell grep -q 10.0.2.77 /data/data/$app/shared_prefs/app.xml || fail 'address not changed for the test'
  open_app; until_ok 'finds the main PC at its new address' 120 connected $role
else echo 'info  new address of the main PC: tested on the tablet only'; fi

adb shell appops set $app SYSTEM_ALERT_WINDOW allow; adb shell input keyevent HOME; sleep 5; adb shell appops write-settings; healthy; adb reboot; sleep 15; ready
until_ok 'opens by itself after the device was switched off and on, if that is allowed' 180 on_top
until_ok 'and shows the page' 90 connected $role; sleep 5; shot 8-restarted

if [ "$kind" = tablet ]; then
  stop_pc; adb shell pm clear $app > /dev/null; open_app; until_ok 'starts again from nothing' 30 sees 'What is this screen for?'; tap 'Kitchen board'
  until_ok 'says when no main PC is found' 60 sees 'The main PC was not found'; shot 6-not-found
  start_pc; tap 'Or type the address[^"]*'; sleep 2; adb shell input text 10.0.2.2; sleep 1; shot 7-typing; adb shell input keyevent ENTER
  until_ok 'connects to a typed address' 40 connected board
fi
healthy
echo "All app checks passed on the $kind."
