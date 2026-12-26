#!/bin/bash
# Does for the UI tests what only the computer outside the simulator can: whatever a test writes to the file (an .apns
# payload) reaches the booted simulator as a push, the way Apple would deliver it. The word "dark" turns dark mode on.
# Runs until it's stopped.
#
#   iosapp/Tests/courier.sh <file> &
rm -f "$1"
while sleep 1; do
  [ -f "$1" ] || continue
  mv "$1" "$1.taken"
  case "$(cat "$1.taken")" in
    dark) xcrun simctl ui booted appearance dark ;;
    *) xcrun simctl push booted "${HARMONIA_BUNDLE_ID:-local.harmonia.ios}" "$1.taken" ;;
  esac
done
