# Releases

Every version tag is a release, built on GitHub
([.github/workflows/release.yml](../.github/workflows/release.yml), on an Apple
Silicon runner), and every push to `main` gets a version tag: the next patch
after the newest one (v2.1.1, then v2.1.2), from
[.github/workflows/tag.yml](../.github/workflows/tag.yml).

For a minor or major version, tag the commit yourself and push it with the
commit. A commit that already has a version tag gets no other, and the patches
after it count up from it:

```bash
git tag v2.2.0 && git push --atomic origin main v2.2.0
```

To push to `main` without a release, put `[skip ci]` in the commit message.

The release builds the app with `build.sh` and publishes `Harmonia-arm64.zip`
(about 20 MB) with its `.sha256`, and the same app as `Team-Chat-arm64.zip`:
installs from before the rename look for that name.

## The iPhone app

Once the Mac app is out, the release starts
[release-ios.yml](../.github/workflows/release-ios.yml) on the same tag, a workflow of its own: the Mac and Windows
downloads don't wait for it, and nothing that goes wrong in it touches them. It adds `Harmonia-iOS-Simulator.zip` with
its `.sha256`, the [iPhone app](ios.md) for Xcode's Simulator, with the same version as the Mac app. To run it again for
a release: Actions, **Release iOS**, Run workflow, and pick the tag.

A real iPhone only takes an app signed by an Apple Developer account (paid, $99 a year). With these in the repository's
settings (Secrets and variables, Actions), each release also goes to TestFlight; without them that job does nothing:

| Name | Kind | What it is |
|---|---|---|
| `IOS_BUNDLE_ID` | variable | Your own id for the app, for example `com.yourname.harmonia`. Ids are unique across all of Apple. |
| `APPLE_TEAM_ID` | secret | The 10-character team id (developer.apple.com, Membership). |
| `ASC_KEY_ID`, `ASC_ISSUER_ID` | secrets | An App Store Connect API key (App Store Connect, Users and Access, Integrations) with the Admin role, and the issuer id above the list of keys. |
| `ASC_KEY_P8` | secret | The text of that key's `.p8` file, which Apple lets you download once. |

There's no certificate or provisioning profile to store: with the API key, Xcode makes the app's ids, its app group and
its profile, and signs with a distribution certificate that Apple keeps. Make the app itself once by hand first (App
Store Connect, Apps, +, with that id), then add yourself as a tester under TestFlight.

The same from your own Mac: `iosapp/build.sh --testflight`, with the variables named at the top of that script.
