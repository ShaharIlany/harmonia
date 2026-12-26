#!/bin/bash
# Selects the newest Xcode 26 on a GitHub macOS runner: the Mac app's transcriber needs the macOS 26 SDK, and the App
# Store takes iPhone apps built with the iOS 26 one.
set -euo pipefail
X="$(ls -d /Applications/Xcode_26*.app 2>/dev/null | sort -V | tail -1)"
if [ -n "$X" ]; then sudo xcode-select -s "$X"; fi
xcodebuild -version
