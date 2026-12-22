#!/usr/bin/env bash
# Takes the screenshots a pull request shows: the Simulator build of the app on an iPhone,
# each place in dark and light. Run on a Mac after building for the Simulator:
#   scripts/screenshots.sh <path to Resonant.app> <output folder>
set -euo pipefail
app="$1"
out="$2"
mkdir -p "$out"

# The newest iPhone Pro Max the Simulator has.
device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
names = [d for runtime, ds in devices.items() if "iOS" in runtime for d in ds if "Pro Max" in d["name"]]
names.sort(key=lambda d: d["name"])
print(names[-1]["udid"])
')
xcrun simctl boot "$device" || true
xcrun simctl bootstatus "$device" -b
xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
xcrun simctl install "$device" "$app"

shot() { # name appearance launch-arguments...
  local name="$1" look="$2"
  shift 2
  xcrun simctl ui "$device" appearance "$look"
  xcrun simctl terminate "$device" com.nekyialabs.resonant 2>/dev/null || true
  xcrun simctl launch "$device" com.nekyialabs.resonant "$@"
  sleep 4
  xcrun simctl io "$device" screenshot "$out/$name-$look.png"
}

# -demo YES shows made-up content (Demo.swift); without it a fresh install shows the connect screen.
for look in dark light; do
  shot 0-connect "$look" -place sessions
  shot 1-sessions "$look" -demo YES -place sessions
  shot 2-conversation "$look" -demo YES -place sessions -openSession s-timer
  shot 2-long "$look" -demo YES -place sessions -openSession s-map
  shot 2b-approval "$look" -demo YES -place sessions -openSession s-squash
  shot 2c-question "$look" -demo YES -place sessions -openSession s-seeds
  shot 2f-markdown "$look" -demo YES -place sessions -openSession s-frost
  shot 2g-reading "$look" -demo YES -place sessions -openSession s-dry -showRow 2
  shot 2h-labels "$look" -demo YES -place sessions -openSession s-dry -showRow 4
  shot 2i-work "$look" -demo YES -place sessions -openSession s-map -openWork YES
  shot 2d-details "$look" -demo YES -place sessions -openSession s-timer -sheet details
  shot 2e-new-session "$look" -demo YES -place sessions -sheet new
  shot 3-home "$look" -demo YES -place home -homePage Home
  shot 4-command "$look" -demo YES -place home -homePage Command
  shot 5-keep "$look" -demo YES -place home -homePage Keep
  shot 6-settings "$look" -demo YES -place settings
  shot 6-settings-alerts "$look" -demo YES -place settings -settingsPage alerts
done
# Every other page of Settings, once each.
for page in defaults routines mcp skills plugins terminal keep usage hearing general diagnostics machines devices claudeCode; do
  shot "6-settings-$page" dark -demo YES -place settings -settingsPage "$page"
done
shot 6-settings-mcp-server dark -demo YES -place settings -settingsPage mcp -settingsDetail garden-almanac
for step in 1 2 3; do
  shot "6-settings-bark-$step" dark -demo YES -place settings -settingsPage alerts -sheet bark -barkStep "$step"
done

# Going from one session to another, frame by frame: nothing should jump between two neighbours.
# flip <name> <first second> <seconds apart> <frames> <launch arguments...>
flip() {
  local name="$1" from="$2" apart="$3" frames="$4"
  shift 4
  xcrun simctl terminate "$device" com.nekyialabs.resonant 2>/dev/null || true
  # Job control on: a script's background jobs otherwise ignore the interrupt that ends a recording.
  set -m
  xcrun simctl io "$device" recordVideo --codec h264 --force "$out/$name.mov" &
  local recording=$!
  set +m
  sleep 2
  xcrun simctl launch "$device" com.nekyialabs.resonant "$@"
  sleep 16
  kill -INT "$recording"
  (sleep 20; kill -9 "$recording" 2>/dev/null) &
  wait "$recording" || true
  swift "$(dirname "$0")/flipbook.swift" "$out/$name.mov" "$out/$name.png" "$from" "$apart" "$frames"
  rm -f "$out/$name.mov"
}
xcrun simctl ui "$device" appearance dark
flip 7-switching 3 0.07 190 -demo YES -demoSlow YES -place sessions -tour s-map,s-timer,s-map
flip 8-sending 2 0.05 320 -demo YES -place sessions -openSession s-frost -send "Can you check the timer too?"
ls -la "$out"
