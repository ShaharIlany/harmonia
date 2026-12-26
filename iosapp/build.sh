#!/bin/bash
# Builds the iPhone app into build/ios/, from the project XcodeGen writes out of iosapp/project.yml.
#
#   iosapp/build.sh                build/ios/Harmonia.app for the Simulator (no Apple account needed)
#   iosapp/build.sh --run          the same, then opens it in the Simulator
#   iosapp/build.sh --project      only writes iosapp/Harmonia.xcodeproj, to open in Xcode (and run on your own iPhone)
#   iosapp/build.sh --test unit    the unit tests; --test ui runs the UI tests (they need a Harmonia to pair with, see
#                                  Tests/UI). Results: build/ios/unit.xcresult, build/ios/ui.xcresult
#   iosapp/build.sh --simulator    starts the simulator --run and --test use, and waits until it's up
#   iosapp/build.sh --archive      build/ios/Harmonia.xcarchive for a real iPhone, not signed for one yet
#   iosapp/build.sh --ipa          the archive, signed for TestFlight: build/ios/Harmonia.ipa
#   iosapp/build.sh --testflight   the same, uploaded to TestFlight
#
# Environment: HARMONIA_VERSION (a release's version, the same one macapp/build.sh takes; without it the newest version
# tag), HARMONIA_BUILD (the build number, by default the number of commits), HARMONIA_BUNDLE_ID and HARMONIA_TEAM_ID
# (or iosapp/Local.xcconfig, see Harmonia.xcconfig), HARMONIA_SIMULATOR (a simulator's name or id).
# For --ipa and --testflight also an App Store Connect API key: ASC_KEY_FILE, ASC_KEY_ID, ASC_ISSUER_ID.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT="$PWD/build/ios"
MODE="${1:-}"
mkdir -p "$OUT/logs"

command -v xcodebuild >/dev/null || { echo "This needs Xcode (the app, not only its command line tools)."; exit 1; }
xcodebuild -version >/dev/null 2>&1 || { echo "Xcode isn't selected: sudo xcode-select -s /Applications/Xcode.app"; exit 1; }
# XcodeGen: the one you have, or this release of it, kept in build/ios/tools. Homebrew is only the way out when that
# download fails: on GitHub's runners it sometimes stalls for minutes and gives up.
XCODEGEN="$(command -v xcodegen || true)"
if [ -z "$XCODEGEN" ]; then
  V=2.44.1 TOOLS="$OUT/tools"
  SHA=a2e905fb68446e9bb4008cdfe2e13e3f176d0cbcca828b71770f8e53fca91b73 # of the zip: change it with the version
  XCODEGEN="$TOOLS/xcodegen-$V/xcodegen/bin/xcodegen"
  if [ ! -x "$XCODEGEN" ]; then
    echo "› getting XcodeGen $V"
    mkdir -p "$TOOLS/xcodegen-$V"
    if curl -fsSL --retry 3 -o "$TOOLS/xcodegen.zip" "https://github.com/yonaskolb/XcodeGen/releases/download/$V/xcodegen.zip" &&
      [ "$(shasum -a 256 "$TOOLS/xcodegen.zip" | cut -d' ' -f1)" = "$SHA" ] &&
      ditto -x -k "$TOOLS/xcodegen.zip" "$TOOLS/xcodegen-$V" && [ -x "$XCODEGEN" ]; then
      rm "$TOOLS/xcodegen.zip"
    else
      echo "  its download failed, or isn't the file it should be"
      command -v brew >/dev/null || { echo "This needs XcodeGen: https://github.com/yonaskolb/XcodeGen#installing"; exit 1; }
      HOMEBREW_NO_AUTO_UPDATE=1 brew install xcodegen
      XCODEGEN="$(command -v xcodegen)"
    fi
  fi
fi

# The version, like the Mac app's: a release's own, or the newest tag. Apple wants plain numbers, so commits past the tag
# show in the build number only.
VERSION="${HARMONIA_VERSION:-$(git describe --tags --abbrev=0 --match 'v[0-9]*' 2>/dev/null | sed 's/^v//' || true)}"
BUILD="${HARMONIA_BUILD:-$(git rev-list --count HEAD 2>/dev/null || echo 1)}"
SETTINGS=(MARKETING_VERSION="${VERSION:-0.0.0}" CURRENT_PROJECT_VERSION="$BUILD")
[ -n "${HARMONIA_BUNDLE_ID:-}" ] && SETTINGS+=(HARMONIA_BUNDLE_ID="$HARMONIA_BUNDLE_ID")
[ -n "${HARMONIA_TEAM_ID:-}" ] && SETTINGS+=(DEVELOPMENT_TEAM="$HARMONIA_TEAM_ID")

# Runs xcodebuild with its thousands of lines in a log file. What it prints is what you need: the errors, if any.
xcode() {
  local name="$1" log="$OUT/logs/$1.log"; shift
  echo "› $name"
  if xcodebuild -project iosapp/Harmonia.xcodeproj -scheme Harmonia -derivedDataPath "$OUT/derived" "$@" "${SETTINGS[@]}" \
    -skipPackagePluginValidation COMPILER_INDEX_STORE_ENABLE=NO >"$log" 2>&1; then
    grep -E "Executed [0-9]+ tests|: warning: " "$log" | sed "s|$PWD/||" | sort -u | head -40 || true
    return 0
  fi
  echo; echo "✘ $name failed. The errors (the whole log: $log):"
  grep -E "error:|failed:|Testing failed|\*\* .* FAILED|^Undefined symbols|ld: " "$log" | sed "s|$PWD/||" | awk '!seen[$0]++' | head -80 || true
  # A UI test tells what it did when, which shows where one got stuck.
  grep -E "^ +t = " "$log" | tail -60 || true
  echo; echo "The log's last lines:"; tail -25 "$log"
  return 1
}

echo "› project"
(cd iosapp && "$XCODEGEN" generate --quiet)
[ "$MODE" = --project ] && { echo "Wrote iosapp/Harmonia.xcodeproj"; exit 0; }

# The simulator to use: the one named, a booted iPhone, or the newest iPhone there is.
simulator() {
  xcrun simctl list devices available -j | HARMONIA_SIMULATOR="${HARMONIA_SIMULATOR:-}" python3 -c '
import json, os, re, sys
want, found = os.environ["HARMONIA_SIMULATOR"], []
for runtime, devices in json.load(sys.stdin)["devices"].items():
    m = re.search(r"iOS-(\d+)-(\d+)", runtime)
    if not m or int(m[1]) < 17: continue
    for d in devices:
        if want in (d["name"], d["udid"]) if want else d["name"].startswith("iPhone"):
            found.append((d["state"] == "Booted", int(m[1]), int(m[2]), " Pro" in d["name"] and "Max" not in d["name"], d["name"], d["udid"]))
print(max(found)[-1] if found else "")'
}

case "$MODE" in
  "" | --run)
    xcode "build for the Simulator" build -configuration Release -destination "generic/platform=iOS Simulator" \
      ARCHS="$(uname -m)" CODE_SIGN_IDENTITY=-
    rm -rf "$OUT/Harmonia.app"
    ditto "$OUT/derived/Build/Products/Release-iphonesimulator/Harmonia.app" "$OUT/Harmonia.app"
    echo "Built $OUT/Harmonia.app"
    if [ "$MODE" = --run ]; then
      SIM="$(simulator)"
      [ -n "$SIM" ] || { echo "No iPhone simulator with iOS 17 or later: add one in Xcode, Settings, Components."; exit 1; }
      xcrun simctl bootstatus "$SIM" -b >/dev/null
      open -a Simulator --args -CurrentDeviceUDID "$SIM"
      xcrun simctl install "$SIM" "$OUT/Harmonia.app"
      xcrun simctl launch "$SIM" "$(plutil -extract CFBundleIdentifier raw "$OUT/Harmonia.app/Info.plist")"
    fi
    ;;
  --simulator)
    SIM="$(simulator)"
    [ -n "$SIM" ] || { echo "No iPhone simulator with iOS 17 or later."; exit 1; }
    xcrun simctl bootstatus "$SIM" -b >/dev/null
    echo "Started $SIM"
    ;;
  --test)
    WHAT="${2:-unit}"
    case "$WHAT" in unit) TARGET=HarmoniaTests ;; ui) TARGET=HarmoniaUITests ;; *) echo "--test unit or --test ui"; exit 1 ;; esac
    SIM="$(simulator)"
    [ -n "$SIM" ] || { echo "No iPhone simulator with iOS 17 or later."; exit 1; }
    rm -rf "$OUT/$WHAT.xcresult"
    # Where the unit tests put pictures of every widget (xcodebuild hands TEST_RUNNER_… variables to the tests).
    export TEST_RUNNER_WIDGET_SNAPSHOTS="$OUT/widget-snapshots"
    xcode "$WHAT tests" test -destination "id=$SIM" -only-testing:"$TARGET" -resultBundlePath "$OUT/$WHAT.xcresult" \
      -parallel-testing-enabled NO -test-timeouts-enabled YES -default-test-execution-time-allowance "${HARMONIA_TEST_SECONDS:-300}"
    ;;
  --archive | --ipa | --testflight)
    if [ "$MODE" != --archive ]; then
      for v in HARMONIA_TEAM_ID HARMONIA_BUNDLE_ID ASC_KEY_FILE ASC_KEY_ID ASC_ISSUER_ID; do
        [ -n "${!v:-}" ] || { echo "$MODE needs $v (docs/releases.md)."; exit 1; }
      done
    fi
    ARCHIVE="$OUT/Harmonia.xcarchive"
    rm -rf "$ARCHIVE" "$OUT/export"
    # Signing while archiving would make a new development certificate on every fresh machine, and Apple allows only a
    # few. So the archive is built unsigned, gets an ad hoc signature that carries what the app asks for (its app group,
    # push), and the export below signs it for real, with a certificate Apple keeps.
    xcode "archive" archive -configuration Release -destination "generic/platform=iOS" -archivePath "$ARCHIVE" CODE_SIGNING_ALLOWED=NO
    APP="$ARCHIVE/Products/Applications/Harmonia.app"
    GROUP="$(plutil -extract HarmoniaAppGroup raw "$APP/Info.plist")"
    entitle() { # <entitlements file> <bundle>
      sed -e "s/\$(HARMONIA_APP_GROUP)/$GROUP/" -e 's/\$(HARMONIA_APS_ENVIRONMENT)/production/' "$1" > "$OUT/entitlements.plist"
      codesign --force --sign - --generate-entitlement-der --entitlements "$OUT/entitlements.plist" "$2"
    }
    entitle iosapp/App/Harmonia.entitlements "$APP/PlugIns/HarmoniaWidgets.appex"
    entitle iosapp/App/Harmonia-Push.entitlements "$APP"
    codesign -d --entitlements - --xml "$APP" 2>/dev/null | plutil -p -
    echo "Built $ARCHIVE"
    [ "$MODE" = --archive ] && exit 0

    DESTINATION=export; [ "$MODE" = --testflight ] && DESTINATION=upload
    cat > "$OUT/export.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>$DESTINATION</string>
  <key>teamID</key><string>$HARMONIA_TEAM_ID</string>
  <key>signingStyle</key><string>automatic</string>
</dict></plist>
PLIST
    echo "› $DESTINATION"
    # With the API key, Xcode makes the app's ids, the app group and the profiles in the Apple account by itself.
    if ! xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportOptionsPlist "$OUT/export.plist" -exportPath "$OUT/export" \
      -allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_FILE" -authenticationKeyID "$ASC_KEY_ID" \
      -authenticationKeyIssuerID "$ASC_ISSUER_ID" >"$OUT/logs/export.log" 2>&1; then
      grep -E "error:" "$OUT/logs/export.log" || tail -25 "$OUT/logs/export.log"
      exit 1
    fi
    if [ "$DESTINATION" = export ]; then
      mv "$OUT"/export/*.ipa "$OUT/Harmonia.ipa"
      echo "Built $OUT/Harmonia.ipa"
    else
      echo "Uploaded to TestFlight. Apple takes a few minutes to process it."
    fi
    ;;
  *) echo "Unknown option $MODE (see the top of iosapp/build.sh)"; exit 1 ;;
esac
