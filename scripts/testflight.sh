#!/usr/bin/env bash
#
# Archive, sign and upload BatteryBuddy to TestFlight — non-interactively.
#
#   ./scripts/testflight.sh
#
# NO APPLE PASSWORD IS INVOLVED. Authentication is an App Store Connect API key
# (a .p8 file), which is scoped to one team, revocable from the dashboard, and
# never prompts for 2FA. It is the same mechanism CI uses.
#
# SETUP (once):
#   1. App Store Connect -> Users and Access -> Integrations ->
#      App Store Connect API -> Team Keys -> generate a key.
#        Role: App Manager (enough for TestFlight)
#      ⚠️ The .p8 downloads ONCE. Apple will not show it again.
#   2. Move it into this repo's .secrets/ (git-ignored):
#        mv ~/Downloads/AuthKey_ABC123XYZ.p8 .secrets/
#   3. Add the two IDs to .env.local — neither is a secret:
#        ASC_KEY_ID=ABC123XYZ           # shown next to the key
#        ASC_ISSUER_ID=xxxxxxxx-xxxx-…  # top of the same page, one per team
#
# NOTE ON THE OTHER APPLE ACCOUNT: unlike the Supabase CLI, this cannot collide
# with your GoHustlr Apple ID. An API key is bound to one team, and Xcode
# happily holds several Apple IDs at once. Nothing here touches the other
# account's signing setup.
set -euo pipefail
cd "$(dirname "$0")/.."

[ -f .env.local ] && { set -a; . ./.env.local; set +a; }

# ASC_KEY_PATH (from .env.local) wins, so an existing team key can be reused in
# place rather than copied — one private key on the machine, not two. Falls back
# to a key dropped in this repo's .secrets/.
KEY="${ASC_KEY_PATH:-$(ls .secrets/AuthKey_*.p8 2>/dev/null | head -1 || true)}"
if [ -n "$KEY" ] && [ ! -f "$KEY" ]; then
  echo "✗ ASC_KEY_PATH points at a file that does not exist: $KEY" >&2; exit 1
fi
if [ -z "$KEY" ] || [ -z "${ASC_KEY_ID:-}" ] || [ -z "${ASC_ISSUER_ID:-}" ]; then
  echo "✗ App Store Connect API key not configured." >&2
  echo "  .p8 file      : ${KEY:-MISSING (set ASC_KEY_PATH or drop one in .secrets/)}" >&2
  echo "  ASC_KEY_ID    : ${ASC_KEY_ID:-MISSING (set in .env.local)}" >&2
  echo "  ASC_ISSUER_ID : ${ASC_ISSUER_ID:-MISSING (set in .env.local)}" >&2
  echo >&2; sed -n '6,24p' "$0" | sed 's/^# \{0,1\}//' >&2
  exit 1
fi
KEY_ABS="$(cd "$(dirname "$KEY")" && pwd)/$(basename "$KEY")"

echo "▸ Using key $(basename "$KEY")  (id ${ASC_KEY_ID})"
export LANG=en_US.UTF-8 LC_ALL=en_US.UTF-8

echo "▸ Regenerating the native project so app.json changes are picked up"
npx expo prebuild -p ios

# ⚠️ RECORDED HERE, FROM THIS EXACT TREE, NOT COPIED FROM MEMORY LATER. Build
# 10 shipped (commit a2825ac) without anyone updating
# scripts/check-ota-runtime.mjs's EXPECTED_RUNTIME, so every OTA since
# correctly refused to publish to a runtime no installed build has - "update
# a hardcoded constant when a new binary ships" is exactly the instruction
# that got forgotten. Writing .expected-runtime here, right after the prebuild
# whose output is about to be archived and uploaded, removes the remembering:
# there is a file to `git add`, not a hash to re-derive from a shipped IPA.
# Fingerprinting straight after prebuild - before the signing-pin patch below,
# which touches project.pbxproj but is not a fingerprint input - matches
# exactly what check-ota-runtime.mjs itself measures, so the two can never
# disagree about what "this tree" means.
echo "▸ Recording this build's runtime fingerprint for the OTA guard"
FP_HASH=$(npx expo-updates fingerprint:generate --platform ios | python3 -c "import json,sys; print(json.load(sys.stdin)['hash'])")
if [ -z "$FP_HASH" ]; then
  echo "✗ Could not compute the runtime fingerprint - not recording .expected-runtime." >&2
  exit 1
fi
echo "$FP_HASH" > .expected-runtime
echo "  recorded: $FP_HASH"

# Expo pins CODE_SIGN_IDENTITY[sdk=iphoneos*] to "iPhone Developer" in EVERY
# build configuration, Release included. Left in place, archiving looks for an
# iOS App *Development* profile and fails with "your team has no devices" — an
# error about device registration that is really about the wrong identity type.
#
# It cannot be overridden on the xcodebuild command line: sdk-qualified settings
# get split at the first '=', yielding a key of "CODE_SIGN_IDENTITY[sdk" and the
# confusing complaint that an identity named "iphoneos*]=Apple Distribution" was
# manually specified. So remove the line and let automatic signing pick the
# distribution identity the archive actually needs.
python3 - <<'PYEOF'
import re, sys
pbx = "ios/BatteryBuddy.xcodeproj/project.pbxproj"
src = open(pbx).read()
# The key is QUOTED in the pbxproj: "CODE_SIGN_IDENTITY[sdk=iphoneos*]" = "iPhone Developer";
pat = re.compile(r'^\s*"CODE_SIGN_IDENTITY\[sdk=iphoneos\*\]"\s*=\s*"iPhone Developer";\s*\n', re.M)
out, n = pat.subn('', src)
open(pbx, 'w').write(out)
print(f"\u25b8 Removed {n} hardcoded \"iPhone Developer\" signing pin(s) from the project")
if n == 0:
    print("\u25b8 (none found - either already clean or Expo changed the format)", file=sys.stderr)
PYEOF

ARCHIVE="build/BatteryBuddy.xcarchive"
EXPORT_DIR="build/export"
rm -rf "$ARCHIVE" "$EXPORT_DIR"; mkdir -p build

# -allowProvisioningUpdates with the API key lets xcodebuild create the
# distribution certificate, register the Bundle ID and mint the provisioning
# profile on its own. No Xcode GUI sign-in, no password.
AUTH=( -allowProvisioningUpdates
       -authenticationKeyPath "$KEY_ABS"
       -authenticationKeyID "$ASC_KEY_ID"
       -authenticationKeyIssuerID "$ASC_ISSUER_ID" )

# The generated Xcode project has no DEVELOPMENT_TEAM, and -allowProvisioningUpdates
# cannot infer one — it can mint a profile, but only once it knows which team to
# mint it for. Without this the archive dies with "Signing for BatteryBuddy
# requires a development team", which reads like a missing certificate and is not.
if [ -z "${APPLE_TEAM_ID:-}" ]; then
  echo "✗ APPLE_TEAM_ID is not set (expected in .env.local)." >&2; exit 1
fi
# Expo's generated project pins CODE_SIGN_IDENTITY[sdk=iphoneos*] to
# "iPhone Developer" in EVERY configuration, Release included. Archiving with
# that set makes xcodebuild look for an iOS App *Development* profile, which
# then fails with "your team has no devices" — an error about device
# registration that is really about the wrong identity type. Override the
# sdk-qualified key specifically; overriding the plain one is not enough.
SIGN=( DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic )

echo "▸ Archiving (Release, generic iOS device)"
xcodebuild -workspace ios/BatteryBuddy.xcworkspace -scheme BatteryBuddy \
  -configuration Release -destination "generic/platform=iOS" \
  -archivePath "$ARCHIVE" "${AUTH[@]}" "${SIGN[@]}" archive

cat > build/ExportOptions.plist <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>automatic</string>
  <key>uploadSymbols</key><true/>
  <key>teamID</key><string>__TEAM_ID__</string>
</dict></plist>
PLIST
sed -i '' "s/__TEAM_ID__/$APPLE_TEAM_ID/" build/ExportOptions.plist

echo "▸ Exporting signed .ipa"
xcodebuild -exportArchive -archivePath "$ARCHIVE" \
  -exportOptionsPlist build/ExportOptions.plist \
  -exportPath "$EXPORT_DIR" "${AUTH[@]}"

IPA=$(ls "$EXPORT_DIR"/*.ipa | head -1)
echo "▸ Validating $IPA"
xcrun altool --validate-app -f "$IPA" -t ios \
  --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"

echo "▸ Uploading to App Store Connect"
xcrun altool --upload-app -f "$IPA" -t ios \
  --apiKey "$ASC_KEY_ID" --apiIssuer "$ASC_ISSUER_ID"

echo
echo "✓ Uploaded. Processing takes 5-15 minutes."
echo "  App Store Connect -> TestFlight -> Internal Testing -> add testers."
echo "  Internal testing needs NO App Review; testers can install as soon as"
echo "  processing finishes."
echo
echo "⚠️  .expected-runtime now reads $FP_HASH for this build."
echo "   Commit it before the next OTA, in its own commit:"
echo "     git add .expected-runtime && git commit -m 'Record build fingerprint' && git push"
echo "   scripts/ota.sh (via check-ota-runtime.mjs) will correctly refuse to publish"
echo "   until that commit is pushed - this message is the reminder that used to be"
echo "   missing entirely."
