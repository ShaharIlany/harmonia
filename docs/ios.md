# The iPhone app

Harmonia on your iPhone is a window onto the Harmonia on your Mac: the same channels, the same teammates, the same page
the Mac app shows, laid out for a phone. Your team keeps working on the Mac; the phone reads along, answers, and hears
from it. There's no cloud service in between, so the phone has to reach the Mac: on the same Wi-Fi, or anywhere with
[Tailscale](https://tailscale.com) on both.

## The app on the phone

**Pairing.** The first screen lists the Macs on your Wi-Fi that have phone access on. Pick yours and type the code it
shows, or scan the QR code next to it (with the app or with the Camera), or type the Mac's address and code. A pairing
link opened from outside the app asks before it does anything, because any web page can hold one. The key the Mac gives
the phone stays in the phone's Keychain, and isn't part of its backups.

**The chat** is the Mac's page, so whatever is new on the Mac is new on the phone without an update of the app. Links
open in Safari, 📎 offers your photos, the camera and your files, and a file a teammate sent goes to the share sheet.
When the Mac doesn't answer, the app says so and keeps trying, also at the Mac's other addresses (Tailscale, once you
leave the Wi-Fi). Pins, muted channels and the theme are kept per address, because the page keeps them in the browser's
storage: the ones you set at home on the Wi-Fi aren't there when the phone comes in through Tailscale.

**Settings.** The phone's entry in the page's sidebar opens the app's own settings: which Mac, whether notifications
arrive and how, reload, unpair. Unpairing clears the phone; the Mac lists it until you remove it there. A phone you
lost: remove it on the Mac, and its key stops working at once.

**Notifications.** You get the ones the Mac app would show you, and the 🔔 setting in the page's sidebar decides which.
A message has **Reply**, a permission request **Allow** (this once) and **Deny**; Allow and Reply ask for Face ID when
the phone is locked, since both make a teammate do something on your Mac. Tapping a notification opens its channel, and
the app's icon counts what's unread. How they arrive:

| | |
|---|---|
| The app is open | From the page, as on the Mac. |
| The app is closed, and the Mac has a push key from Apple | As a push, at once. |
| The app is closed, and there's no push key | Only at iOS's own pace: every now and then it lets the app ask the Mac what's waiting for your answer. That can take hours. |

## Try it in the Simulator

You need a Mac with Xcode (26 or later) and one of its iPhone simulators. No Apple account.

```bash
iosapp/build.sh --run       # builds the app and opens it in the Simulator
```

or, without building, take `Harmonia-iOS-Simulator.zip` from a [release](https://github.com/ShaharIlany/harmonia/releases),
unzip it, start a simulator and run `xcrun simctl install booted Harmonia.app`.

Turn phone access on in Harmonia on the same Mac, click **Pair a phone**, and in the Simulator choose **Type the address
and code**: the address is `127.0.0.1:4750`. The Simulator has no camera, and no background checks.

## On your own iPhone

The app isn't in the App Store: you build it yourself, or put it on TestFlight ([Releases](releases.md)).

1. Give it your own ids. Make `iosapp/Local.xcconfig` (git ignores it):
   ```
   HARMONIA_BUNDLE_ID = com.yourname.harmonia
   DEVELOPMENT_TEAM = ABCDE12345
   ```
   The team id is in Xcode, Settings, Accounts, or on developer.apple.com under Membership.
2. `iosapp/build.sh --project`, then open `iosapp/Harmonia.xcodeproj` in Xcode.
3. Connect the iPhone, pick it next to the scheme, and Run. The first time, the phone asks you to turn on Developer Mode
   (Settings, Privacy & Security) and to trust the developer (Settings, General, VPN & Device Management).

A free Apple account is enough for this, with two limits: the app stops opening after 7 days, until you Run it again,
and it can't get pushes. With a paid one, add this line to `Local.xcconfig` for pushes:

```
HARMONIA_ENTITLEMENTS = App/Harmonia-Push.entitlements
```

## How it's built, and adding a feature to both apps

| What you're adding | Where it goes | Who gets it |
|---|---|---|
| Anything in the chat, the sidebar, a page | `public/` and the server | The Mac app, the iPhone app, Windows and the browser, at once. Check it at a phone's width too. |
| Something only the phone's page shows | `public/`, under the class `native-ios` | The iPhone app |
| What notifies, and in what words | `public/notify-rules.js` | The page and the pushes |
| How an Apple app treats the page (notifications, the badge, opening a channel) | `swift/HarmoniaKit/Sources/HarmoniaKit/WebBridge.swift` | Both Apple apps: `macapp/build.sh` compiles the file into the Mac app |
| What native iPhone code asks the Mac | `phones.ts` and `HarmoniaClient` | The app and its widgets |
| Pairing, the web view, notifications on the phone | `iosapp/App/` | The iPhone app |
| Widgets | `iosapp/Widgets/` | The iPhone app |

The Xcode project isn't in the repo: [XcodeGen](https://github.com/yonaskolb/XcodeGen) writes it from
`iosapp/project.yml`, and a new Swift file needs no entry anywhere. The ids, the app group and the signing come from
`iosapp/Harmonia.xcconfig`.

You don't need a Mac to work on it. Every push to a branch runs
[ios.yml](../.github/workflows/ios.yml) on GitHub's Macs: the shared Swift's tests, the app and its widgets with their
tests, the Mac app, and a sample run. For that one the app is paired with a Harmonia with canned teammates
(`iosapp/Tests/stub-mac.sh`) and goes through a chat, a notification and its settings; the pictures are the run's
artifact `ios-screenshots`, and the app itself is `Harmonia-iOS-Simulator`. On a Mac:

```bash
iosapp/build.sh --test unit
iosapp/Tests/stub-mac.sh /tmp/harmonia-stub
TEST_RUNNER_HARMONIA_MAC=http://127.0.0.1:4776 TEST_RUNNER_HARMONIA_PHONE_ADDRESS=127.0.0.1:4777 \
  iosapp/build.sh --test ui
```
