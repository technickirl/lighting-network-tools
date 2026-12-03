# Lighting Network Tools for iPad

The whole Go server runs inside the app (`mobile/lntmobile`, bound with gomobile)
and a `WKWebView` shows its page on `http://localhost:3800/`. Every screen is the
desktop build's page (`internal/app`); the Swift is only the shell around it.

**Two apps from the same code**, installed side by side:

| App | Scheme | Mode | Icon |
|---|---|---|---|
| **Commission** | `LightingNetworkTools` | Dry run, fixed: no write reaches a device | The desktop artwork |
| **Commission LIVE** | `LightingNetworkToolsLive` (Swift flag `LIVE`) | Live: resets, IP changes, recalls and sACN output are real | The same with a red LIVE band |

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

CI builds both apps for the simulator on every PR (the `ipad app` job).

## What is different on iPad

| | On iPad | Why |
|---|---|---|
| Device scan | Through Apple's `NWBrowser` (`Bonjour.swift`) | iOS blocks our raw UDP 5353 socket without Apple's multicast entitlement |
| Job confirmation | An IP change is confirmed at the target address over HTTP. A device that stopped answering but is still listed is re-checked (`DNSServiceReconfirmRecord`) | `NWBrowser` answers from the system's mDNS cache, which kept stale entries for a minute or more |
| sACN output | Multicast send is refused ("no route to host") until Apple grants the entitlement | Phase 4 (unicast to the nodes) is the way round |
| sACN view, RDM, Find Art-Net nodes | As on the desktop | Receiving multicast, unicast and directed broadcast were all allowed |
| Leaving the app | Jobs pause. The page says so while a job runs; sACN output is ended cleanly; coming back scans again | iPadOS suspends an app soon after it leaves the screen |
| Screen lock | Off while the app is in front | So auto-lock does not pause a job |
| Log | `Documents/commission.log`, with the run before as `commission-previous.log`. It shows in the Files app under On My iPad > Commission | iOS discards stdout |
| Access from other devices | Off | The iPad is the screen |

Proved on a real iPad (Nick, 3 Dec 2026, Wi-Fi, prototype build):

- **Worked:** scan, Configure, RDM, sACN view, Find Art-Net nodes, IP change, and factory reset with and without Keep IP.
- **Was slow:** confirming an IP change or a Keep-IP reset. The job changes above are the fix, still to be tried on the rig.

**Not yet tried:**

- the re-check (`DNSServiceReconfirmRecord`) and the HTTP confirmation on a real iPad;
- a wired iPad (USB-C Ethernet), alone and beside Wi-Fi;
- IPv6 link-local (Fix duplicates) through the adapter.

## Multicast entitlement

Apply on Apple's form (developer.apple.com/contact/request/networking-multicast). Once
granted:

1. Turn on **Multicast Networking** under Additional Capabilities for both App IDs.
2. Add `com.apple.developer.networking.multicast` to the apps' entitlements.

It works on a device only, not in the simulator.
