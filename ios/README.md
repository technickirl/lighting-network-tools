# Lighting Network Tools for iPad

The whole Go server runs inside the app (`mobile/lntmobile`, bound with gomobile)
and a `WKWebView` shows its page on `http://localhost:3800/`. Every screen is the
desktop build's page (`internal/app`); the Swift is only the shell around it.

**Two apps from the same code**, installed side by side:

| App | Scheme | Mode | Icon |
|---|---|---|---|
| **LNT** | `LightingNetworkTools` | Dry run, fixed: no write reaches a device | The desktop artwork |
| **LNT LIVE** | `LightingNetworkToolsLive` (Swift flag `LIVE`) | Live: resets, IP changes, recalls and sACN output are real | The same with a red LIVE band |

As on the desktop in live mode, the LIVE app's page shows no DRY RUN badge. The
app's name and icon are the warning.

## Build

```bash
go install golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind   # from the repo: go.mod's version
brew install xcodegen
ios/build.sh
open ios/LightingNetworkTools.xcodeproj
```

`build.sh` makes everything the project needs, none of it kept in git:

- `build/Lntmobile.xcframework`, the Go server, with the version compiled in.
- `Generated/`: both icons (from `luminex-commission-go/icon/artwork.jpg`, by `icons.swift`), the version and the Info.plists.
- The Xcode project, by xcodegen from `project.yml`.

Version and build number:

- The version is the `v*` tag, as for the desktop builds. `VERSION=2.3.0` overrides it.
- The build number is the commit count. `BUILD=42` overrides it; TestFlight needs it to go up with every upload.

Your signing team goes in `ios/Local.xcconfig` (`DEVELOPMENT_TEAM = ...`). The first run
of `build.sh` fills it from a project Xcode already signed, and git ignores it. To run
on an iPad:

1. Pick the team under Signing if it is not set.
2. Plug the iPad in (Developer Mode on).
3. Choose the scheme and press Run.

CI builds both apps for the simulator on every PR (the `ipad app` job), and uploads
them to TestFlight on every tag (see TestFlight below).

## What is different on iPad

| | On iPad | Why |
|---|---|---|
| Device scan | Through Apple's `NWBrowser` (`Bonjour.swift`) | iOS blocks our raw UDP 5353 socket without Apple's multicast entitlement |
| Job confirmation | An IP change is confirmed at the target address over HTTP. A device that stopped answering but is still listed is re-checked (`DNSServiceReconfirmRecord`) | `NWBrowser` answers from the system's mDNS cache, which kept stale entries for a minute or more |
| sACN output | Multicast send is refused ("no route to host") until Apple grants the entitlement | Phase 4 (unicast to the nodes) is the way round |
| sACN view, RDM, Find Art-Net nodes | As on the desktop | Receiving multicast, unicast and directed broadcast were all allowed |
| Leaving the app | Jobs pause. The page says so while a job runs; sACN output is ended cleanly; coming back scans again | iPadOS suspends an app soon after it leaves the screen |
| Screen lock | Off while the app is in front | So auto-lock does not pause a job |
| Log | One file per launch in `Documents`, named for when the app started (`commission-2026-12-08-150113.log`); the newest 20 are kept. They show in the Files app under On My iPad > LNT (or LNT LIVE) | iOS discards stdout |
| The page's link to the server | The page runs its own event link (`/api/events`) and, while that is down, asks for the state once a second (`/api/state`). It tells the app what happens to the link by script message, not over HTTP, so the log has it even when nothing gets through (`page: link down…`, `link back after…`). After 10 s with nothing getting through the app asks its own server, logs the answer, and loads the page again if the server answers. The server logs each link it opens and closes | On an iPad the AGENT pill went red after a Wi-Fi change and stayed red until the app was restarted (2.5.1, 11 Dec 2026); the log of that build could not say why. The load-again step has only run in the simulator |
| Access from other devices | Off | The iPad is the screen |

Proved on a real iPad (Nick, 3 Dec 2026, Wi-Fi, prototype build):

- **Worked:** scan, Configure, RDM, sACN view, Find Art-Net nodes, IP change, and factory reset with and without Keep IP.
- **Was slow:** confirming an IP change or a Keep-IP reset. The job changes above are the fix, still to be tried on the rig.

**Not yet tried:**

- the re-check (`DNSServiceReconfirmRecord`) and the HTTP confirmation on a real iPad;
- a wired iPad (USB-C Ethernet), alone and beside Wi-Fi;
- IPv6 link-local (Fix duplicates) through the adapter.

## TestFlight

`.github/workflows/testflight.yml` builds both apps and uploads them to TestFlight
on every `v*` tag, the same tag that makes the desktop release. To upload without a
release, use Actions > TestFlight > Run workflow. Until all four secrets below are
set, the workflow only leaves a note.

The script it runs is `ios/testflight.sh`, which also works on a Mac with Xcode.
`UPLOAD=0` stops it after making the `.ipa` files.

**Once, in your Apple accounts:**

1. **App IDs.** Under Certificates, Identifiers & Profiles > Identifiers, register
   `com.technickirl.lightingnetworktools` and `com.technickirl.lightingnetworktools.live`.
2. **App records.** In App Store Connect > Apps, make one app record for each bundle ID.
3. **API key.** In Users and Access > Integrations > App Store Connect API, create a
   team key with the **Admin** role. Cloud signing, which signs the apps without a
   certificate kept anywhere, is reported to refuse App Manager keys. Download the
   `.p8` file; Apple offers the download only once.

**Repository secrets** (Settings > Secrets and variables > Actions):

| Secret | Value |
|---|---|
| `ASC_KEY_ID` | The key's ID |
| `ASC_ISSUER_ID` | The Issuer ID shown above the keys |
| `ASC_KEY_P8` | The whole text of the `.p8` file, `BEGIN` and `END` lines included |
| `APPLE_TEAM_ID` | The Team ID (developer.apple.com > Account > Membership details) |

The workflow runs only on tags and by hand, never on pull requests, so a fork's PR
cannot reach the secrets.

**How it signs:**

- Each app is archived unsigned, so CI does not make a new development certificate on
  every run.
- The export signs it with Apple's cloud-managed distribution certificate and makes
  the App Store profile as needed.
- The log prints each app's signer and entitlements. Once Apple grants the multicast
  entitlement, check that it shows there.

**Version and build number:**

- The version is the tag (`v2.3.0` gives 2.3.0).
- The build number is the commit count, so every upload from a new commit goes up.
- Uploading the same commit twice is refused by App Store Connect as a duplicate.

**After an upload:**

- App Store Connect processes the build, which takes a few minutes, and then lists it
  under TestFlight.
- Internal testers (people on the team, up to 100) get it straight away.
- External testers need Apple's beta review first.

## Multicast entitlement

Apply on Apple's form (developer.apple.com/contact/request/networking-multicast). Once
granted:

1. Turn on **Multicast Networking** under Additional Capabilities for both App IDs.
2. Add `com.apple.developer.networking.multicast` to the apps' entitlements.

It works on a device only, not in the simulator.
