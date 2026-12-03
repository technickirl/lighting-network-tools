#!/bin/bash
# Builds both iPad apps and uploads them to TestFlight. CI runs it on every v* tag
# (.github/workflows/testflight.yml); it also runs on a Mac with Xcode.
#
# Needs, from App Store Connect (Users and Access > Integrations > App Store Connect API):
#   ASC_KEY_ID        the key's ID
#   ASC_ISSUER_ID     the issuer ID shown above the keys
#   ASC_KEY_PATH      path to the AuthKey_<id>.p8 file (downloadable once)
#   DEVELOPMENT_TEAM  the team ID (Membership details on developer.apple.com)
# The key signs as well as uploads: xcodebuild makes the App Store profiles and uses
# Apple's cloud-managed distribution certificate, so no certificate is kept anywhere.
#
# UPLOAD=0 stops after making the .ipa files (in ios/build/testflight/).
# VERSION and BUILD are passed on to build.sh.
set -eo pipefail # a failed xcodebuild fails the script, though its output goes through tail
cd "$(dirname "$0")"

for v in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_PATH DEVELOPMENT_TEAM; do
	eval "val=\$$v"
	if [ -z "$val" ]; then
		echo "testflight.sh: $v is not set (see the top of this file)" >&2
		exit 1
	fi
done

./build.sh

out=build/testflight
rm -rf "$out"
mkdir -p "$out"
plutil -insert teamID -string "$DEVELOPMENT_TEAM" -o "$out/ExportOptions.plist" ExportOptions.plist

auth=(-allowProvisioningUpdates -authenticationKeyPath "$ASC_KEY_PATH"
	-authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")

for scheme in LightingNetworkTools LightingNetworkToolsLive; do
	echo "== $scheme"
	# The archive is left unsigned: signing it here would make a new development
	# certificate on every CI run. The export signs it for the App Store.
	xcodebuild archive -project LightingNetworkTools.xcodeproj -scheme "$scheme" \
		-destination 'generic/platform=iOS' -archivePath "$out/$scheme.xcarchive" \
		-derivedDataPath DerivedData CODE_SIGNING_ALLOWED=NO | tail -3
	xcodebuild -exportArchive -archivePath "$out/$scheme.xcarchive" -exportPath "$out/$scheme" \
		-exportOptionsPlist "$out/ExportOptions.plist" "${auth[@]}"
	ipa=$(ls "$out/$scheme"/*.ipa)

	# What it was signed with, for the log (the multicast entitlement shows here once granted).
	rm -rf "$out/check" && mkdir -p "$out/check" && unzip -q "$ipa" -d "$out/check"
	app=$(ls -d "$out/check/Payload/"*.app)
	codesign -dv "$app" 2>&1 | grep -E '^(Identifier|Authority|TeamIdentifier)='
	codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -p - || true
	/usr/libexec/PlistBuddy -c 'Print CFBundleShortVersionString' -c 'Print CFBundleVersion' "$app/Info.plist" | paste -sd' ' -

	if [ "${UPLOAD:-1}" = 1 ]; then
		xcrun altool --upload-package "$ipa" --api-key "$ASC_KEY_ID" --api-issuer "$ASC_ISSUER_ID" --p8-file-path "$ASC_KEY_PATH"
	fi
done
