#!/bin/sh
# Builds what the iPad app's Xcode project needs, then the project itself:
#   build/Lntmobile.xcframework   the Go server (gomobile), with the version compiled in
#   Generated/                    icons, version, Info.plists
#   LightingNetworkTools.xcodeproj   (xcodegen, from project.yml)
# None of them are kept in git. Needs, once (from the repo, at go.mod's version):
#   go install golang.org/x/mobile/cmd/gomobile golang.org/x/mobile/cmd/gobind
#   brew install xcodegen
# Then open ios/LightingNetworkTools.xcodeproj, pick the scheme (LightingNetworkTools is
# dry run, LightingNetworkToolsLive is live) and run. VERSION=2.3.0 overrides the
# version, BUILD=42 the build number (TestFlight needs it to go up every upload).
set -e
cd "$(dirname "$0")"
PATH="$PATH:$(go env GOPATH)/bin"

# Version: the v* tag (as for the desktop builds), digits only for iOS.
if [ -z "$VERSION" ]; then
	VERSION=$(git describe --tags --match 'v*' 2>/dev/null || echo v0.0.0)
fi
VERSION=$(echo "${VERSION#v}" | sed -E 's/^([0-9]+(\.[0-9]+){0,2}).*/\1/')
BUILD=${BUILD:-$(git rev-list --count HEAD)}
echo "Lighting Network Tools for iPad $VERSION ($BUILD)"

# Your signing team lives in Local.xcconfig (git ignores it), so regenerating the
# project keeps it. The first time, take it from a project Xcode already signed.
if [ ! -f Local.xcconfig ]; then
	team=$(grep -o 'DEVELOPMENT_TEAM = [A-Z0-9]*' LightingNetworkTools.xcodeproj/project.pbxproj 2>/dev/null | head -1 | awk '{print $3}')
	echo "// Local signing settings, not kept in git." >Local.xcconfig
	[ -n "$team" ] && echo "DEVELOPMENT_TEAM = $team" >>Local.xcconfig
fi

mkdir -p build Generated
printf 'MARKETING_VERSION = %s\nCURRENT_PROJECT_VERSION = %s\n' "$VERSION" "$BUILD" >Generated/Version.xcconfig

# Icons, from the desktop app's artwork.
set_dir=Generated/Assets.xcassets
mkdir -p "$set_dir/AppIcon.appiconset" "$set_dir/AppIconLive.appiconset"
printf '{"info":{"author":"xcode","version":1}}\n' >"$set_dir/Contents.json"
for s in AppIcon AppIconLive; do
	printf '{"images":[{"filename":"%s.png","idiom":"universal","platform":"ios","size":"1024x1024"}],"info":{"author":"xcode","version":1}}\n' "$s" >"$set_dir/$s.appiconset/Contents.json"
done
swift icons.swift ../luminex-commission-go/icon/artwork.jpg "$set_dir/AppIcon.appiconset/AppIcon.png" "$set_dir/AppIconLive.appiconset/AppIconLive.png"

gomobile bind -target=ios,iossimulator -iosversion=16.0 \
	-ldflags "-X github.com/technickirl/lighting-network-tools/mobile/lntmobile.version=$VERSION" \
	-o build/Lntmobile.xcframework ../mobile/lntmobile
xcodegen generate
