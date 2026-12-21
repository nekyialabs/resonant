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
  shot 2b-approval "$look" -demo YES -place sessions -openSession s-squash
  shot 2c-question "$look" -demo YES -place sessions -openSession s-seeds
  shot 2f-markdown "$look" -demo YES -place sessions -openSession s-frost
  shot 2d-details "$look" -demo YES -place sessions -openSession s-timer -sheet details
  shot 2e-new-session "$look" -demo YES -place sessions -sheet new
  shot 3-home "$look" -demo YES -place home -homePage Home
  shot 4-command "$look" -demo YES -place home -homePage Command
  shot 5-keep "$look" -demo YES -place home -homePage Keep
  shot 6-settings "$look" -demo YES -place settings
done
ls -la "$out"
