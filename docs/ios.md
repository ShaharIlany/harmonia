# The iPhone app

Harmonia on your iPhone is a window onto the Harmonia on your Mac: the same channels, the same teammates, the same page
the Mac app shows, laid out for a phone. Your team keeps working on the Mac; the phone reads along, answers, and hears
from it. There's no cloud service in between, so the phone has to reach the Mac: on the same Wi-Fi, or anywhere with
[Tailscale](https://tailscale.com) on both.

## On the Mac

### Turn phone access on

Click **Phones off** at the bottom left of the sidebar, then **Turn on**. It's off until you do, and until then nothing
outside the Mac can reach Harmonia. While it's on, Harmonia listens for phones on port 4750, and the page lists the
addresses a phone can use: the Mac's `.local` name, its address on your network, and its Tailscale address if it has
one. The Mac also announces itself on the local network (Bonjour), so the app can list it.

The Mac has to be awake, with Harmonia open. macOS may ask whether Harmonia may accept incoming connections (when its
firewall is on) or find devices on your local network: allow both. Phone access stays on across restarts and updates,
until you click **Turn off**, which also cuts off every phone that's connected.

If the page says the port is in use, set another one in Settings (`mobilePort`), and pair again: a phone keeps looking
for the port it was paired on.

### Pair a phone

Click **Pair a phone** and scan the QR code with the app, or type the 8 characters under it. The code works for one
phone and for 5 minutes, and stops working after 5 wrong tries. The phone then shows up under **Your phones**, with when
it was last here. **Remove** cuts it off at once, and it has to be paired again to come back.

The phone has to be on the same network as the Mac to pair, or on the same Tailscale network. Scan the QR code when you
can: a Mac you pick from the app's list is only as real as the name it goes by (see [below](#how-its-kept-safe)).

### What a phone can and can't do

A paired phone can do what you do in the chat: read every channel and DM, write to the teammates, answer their
questions, allow or deny what they ask for, start and stop jobs, make and archive channels, and change a teammate's
settings. Since the teammates run commands and change files on your Mac, **a paired phone can do that through them. Only
pair a phone that's yours, and that has a passcode.**

Some things stay at the Mac, and answer a phone with "That's only available on the Mac.":

- letting anyone or anything else in: pairing and removing phones, phone access itself, senders, the tunnel, and setting
  up Slack (a phone also isn't shown Slack's pairing code)
- Harmonia's settings and its setup check, to read as well as to change, restarting it, updates, and signing in to
  Claude (a phone sees whether Claude Code is signed in, not to which account)
- whatever opens a window on the Mac: a session in the Claude app, a folder, a task in Chrome, a file in its app

A channel you make on the phone works in Harmonia's default folder, in one of your Claude projects, or in a folder
another channel works in. For any other folder, make it on the Mac.

So whoever finds an unlocked phone can use Harmonia until you remove the phone, but can't use it to get back in after.

### Away from home

With [Tailscale](https://tailscale.com) on the Mac and on the phone there's nothing to set up here: the page lists the
Mac's Tailscale address, and the connection is encrypted all the way.

Or let phones in through the sidebar's tunnel (see [MCP](mcp.md)): **Let phones in through the tunnel** on the Phones
page. The tunnel's address is on the internet, so it still answers nothing but `/mcp` to anyone without a paired phone's
token, and it can't be used to pair. Without a domain of your own the address changes each time the tunnel starts, and
the phone has to learn the new one by pairing again, so give the tunnel a fixed address first.

### Notifications while the app is closed

Only Apple can wake an app that's closed, and it takes notifications only from the holder of a push key. Harmonia sends
them from your Mac to Apple itself, with your own key. It needs a paid Apple Developer account:

1. On [developer.apple.com](https://developer.apple.com/account/resources/authkeys/list), under Certificates,
   Identifiers & Profiles → **Keys**, make a key with **Apple Push Notifications service (APNs)** turned on. If it asks
   for an environment, pick both sandbox and production: an app run from Xcode uses the first, TestFlight the second.
2. Download the `AuthKey_….p8` file. Apple gives it to you once. Keep it somewhere only you can read, and out of the
   folders your teammates work in.
3. In Harmonia's Settings, fill in `apnsKeyFile` (the file's path), `apnsKeyId` (the key's 10 characters) and
   `apnsTeamId` (your team's, under Membership). No restart.
4. Open the app on the phone, allow notifications, and click **Send a test** next to the phone on the Phones page. If it
   doesn't arrive, the page says why.

The app has to be your own build, with push notifications turned on for its id ([below](#on-your-own-iphone)). A push
carries the notification's words through Apple's servers: who wrote, the channel, and the first 180 characters. A phone
that has Harmonia in front gets no push, because its page shows the message.

### How it's kept safe

- **Nothing is open by default.** Harmonia's own port only answers programs on the Mac, as before. Phones have a port of
  their own that exists only while phone access is on, and answers only addresses on the Mac's own networks, also if
  your router forwards the port to the internet.
- **Everyone is a stranger until they show a token.** Without one, the port says it's a Harmonia, its version, the
  Mac's name and yours, and takes a pairing code. Whatever else a request claims, also that it comes from the Mac, changes nothing.
- **The code can't be guessed.** It's 1 of about a trillion, with 5 tries, and there is none unless you've just asked for
  one.
- **Strangers can't crowd you out.** Whoever hasn't shown a token gets a few connections, 10 seconds and a few KB, so a
  computer on the Wi-Fi that opens thousands of connections doesn't slow down Harmonia on your Mac or a phone that's
  connected. (While it goes on, a phone may need a second try to connect.)
- **Each phone has its own token**, 256 random bits. The Mac keeps only its SHA-256, in `devices.json` in the data folder,
  which only you can read. The phone keeps the token in its Keychain.
- **Web pages can't use your phone's access.** A page you visit, on the phone or the Mac, can't pair, can't read
  anything, and can't act with a cookie the app's page has: changes and the live feed only work from the page's own
  address.

What it doesn't protect you from:

- **Your own Wi-Fi isn't encrypted by Harmonia.** On the local network the phone and the Mac talk plain HTTP. Someone
  who can listen in on that network (a public Wi-Fi, or a network with people on it you don't trust) can read the chat
  and copy the phone's token, and use Harmonia as that phone. At home behind a Wi-Fi password that's a small risk.
  Anywhere else, use Tailscale, and leave phone access off when you don't need it.
- **A fake Mac.** On a network like that, someone can announce a Mac with your Mac's name, and pass on the code you type
  into it to the real one. The QR code holds the real Mac's addresses, so scan that. After pairing, look at **Your
  phones**: a phone there that isn't yours has to go.
- **A lost, unlocked phone.** Remove it on the Mac.

## The app on the phone

**Pairing.** The first screen lists the Macs on your Wi-Fi that have phone access on. Pick yours and type the code it
shows, or scan the QR code next to it (with the app or with the Camera), or type the Mac's address and code. A pairing
link opened from outside the app asks before it does anything, because any web page can hold one. The key the Mac gives
the phone stays in the phone's Keychain, and isn't part of its backups.

**The chat** is the Mac's page, so whatever is new on the Mac is new on the phone without an update of the app. Links
open in Safari, 📎 offers your photos, the camera and your files, and a file a teammate sent goes to the share sheet.
When the Mac doesn't answer, the app says so and keeps trying, also at the Mac's other addresses (Tailscale, once you
leave the Wi-Fi). Pins, muted channels and the theme are kept per address, because the page keeps them in the browser's
storage: the ones you set at home on the Wi-Fi aren't there while the phone comes in through Tailscale.

**Getting around.** The channel list is the home screen. A channel slides in over it, and **‹** or a swipe from the left
edge goes back. Waiting on you, Sessions and a job's transcript cover the whole screen, with their own way back. A long
press on a message, a channel or a teammate opens the menu a right-click opens on the Mac; **Select text** in a message's
menu lets you copy a part of it. Return adds a line and the round button sends, since a phone's keyboard has no
Shift+Return. After a lost connection the page reconnects and catches up by itself. What belongs to the Mac isn't there:
opening folders, the Finder and the Claude app, updates, Harmonia's own settings and the Phones page. An iPad, or a
phone on its side, gets as much of the Mac's layout as fits.

**Settings.** The phone's entry in the page's sidebar opens the app's own settings: which Mac, whether notifications
arrive and how, reload, unpair. Unpairing clears the phone; the Mac lists it until you remove it there. A phone you
lost: remove it on the Mac, and its key stops working at once.

**Notifications.** You get the ones the Mac app would show you, and the 🔔 setting in the page's sidebar decides which.
A message has **Reply**, a permission request **Allow** (this once) and **Deny**, or **Read it all** in place of Allow
when the command is too long to show whole. Allow and Reply ask for Face ID when the phone is locked, since both make a
teammate do something on your Mac. Tapping a notification opens its channel, and
the app's icon counts what's unread. How they arrive:

| | |
|---|---|
| The app is open | From the page, as on the Mac. |
| The app is closed, and the Mac has a push key from Apple | As a push, at once. |
| The app is closed, and there's no push key | Only at iOS's own pace: every now and then it lets the app ask the Mac what's waiting for your answer. That can take hours. |

**Widgets.** Touch and hold the home screen, **Edit**, **Add Widget**, Harmonia. (For the Lock Screen: touch and hold
it, **Customize**.)

| | |
|---|---|
| **Team** (small, medium) | Who is working right now, on what, and for how long. |
| **Needs you** (small, medium, Lock Screen) | Requests and questions that wait on you, and how many. In the medium size you can **Allow** (this once) or **Deny** a request right there; the phone has to be unlocked. Allow only shows next to the whole request: a longer one says **Read it all** and opens the channel. |
| **Channel** (medium, large) | The latest messages of a channel. Touch and hold the widget, **Edit Widget**, to pick one; without a pick it shows the channel that was active last. |

A tap opens the channel. iOS decides how often a widget may ask the Mac for news: about every 15 minutes at best, at
once when you leave the app, and soon after a push arrives, as often as iOS allows. When the Mac doesn't answer, a
widget keeps showing what it last knew, with how long ago that was. The Lock Screen shows who needs you and what for; to
hide that while the phone is locked, turn off **Lock Screen Widgets** in Settings, Face ID & Passcode.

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
artifact `ios-screenshots`, the widgets drawn with made-up data are `ios-widgets`
(`iosapp/Tests/Unit/WidgetSnapshotTests.swift`), and the app itself is `Harmonia-iOS-Simulator`. On a Mac:

```bash
iosapp/build.sh --test unit
iosapp/Tests/stub-mac.sh /tmp/harmonia-stub
iosapp/build.sh --simulator && iosapp/Tests/courier.sh /tmp/harmonia-push.apns &   # plays Apple's push servers
TEST_RUNNER_HARMONIA_MAC=http://127.0.0.1:4776 TEST_RUNNER_HARMONIA_PHONE_ADDRESS=127.0.0.1:4777 \
  TEST_RUNNER_HARMONIA_PUSHBOX=/tmp/harmonia-push.apns iosapp/build.sh --test ui
```
