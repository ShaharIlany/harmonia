#!/bin/bash
# Plays Apple's push servers for the UI tests: whatever a test writes to the file (an .apns payload) reaches the booted
# simulator as a push. Runs until it's stopped.
#
#   iosapp/Tests/push-courier.sh <file> &
rm -f "$1"
while sleep 1; do
  [ -f "$1" ] || continue
  mv "$1" "$1.sent"
  xcrun simctl push booted "${HARMONIA_BUNDLE_ID:-local.harmonia.ios}" "$1.sent"
done
