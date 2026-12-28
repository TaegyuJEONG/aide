#!/bin/sh
# Bundles the helper (fnhelper source) into Aide.app. It appears as "Aide" in permission dialogs and System Settings (2026-11-22: renamed from Fnhelper).
# The bundle identifier is left unchanged: macOS remembers permissions by identifier and signature, so permissions already granted carry over.
# macOS asks for permissions (microphone, speech recognition, Accessibility) on behalf of this app.
set -e
cd "$(dirname "$0")"
swift build -c release
APP=build/Aide.app
rm -rf "$APP" && mkdir -p "$APP/Contents/MacOS"
cp .build/release/fnhelper "$APP/Contents/MacOS/Aide"
cp Sources/fnhelper/Info.plist "$APP/Contents/Info.plist"
# The soul flame wearing a gat (traditional Korean hat) for each role: pre-baked images (to bake again, node assets/bake-gat.mjs). Look.swift reads them from Resources/gat.
mkdir -p "$APP/Contents/Resources/gat" && cp assets/gat/*.png assets/gat/meta.json "$APP/Contents/Resources/gat/"
cp assets/Aide.icns "$APP/Contents/Resources/"  # App icon: Aide's brush ring (CFBundleIconFile in Info.plist)
# Write this copy's Aide folder (the one above helper) into the app: the app moves to ~/Applications, so it cannot be found from the bundle location. main.swift reads it.
pwd -P | sed 's#/helper$##' | tr -d '\n' > "$APP/Contents/Resources/project-root"
/usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string Aide" -c "Add :CFBundlePackageType string APPL" -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist"
# Sign with a fixed certificate.
# macOS remembers microphone/speech recognition permissions by signature. With ad-hoc signing, every build looks like a new app
# and permissions have to be granted again. If there is no certificate, sign ad-hoc and warn.
SIGN_IDENTITY="${VS_SIGN_IDENTITY:-Aide Signing}"
if security find-identity -p codesigning 2>/dev/null | grep -q "$SIGN_IDENTITY"; then
  echo "==> Signing: fixed certificate ($SIGN_IDENTITY)"
  codesign --force --sign "$SIGN_IDENTITY" "$APP"
else
  echo "==> Signing: ad-hoc (there is no '$SIGN_IDENTITY' certificate. You have to grant permissions again after every build)"
  codesign --force --sign - "$APP"
fi
# Install in a fixed location. Permissions (Accessibility, microphone) are granted to the app at this location.
DEST="$HOME/Applications/Aide.app"
rm -rf "$HOME/Applications/Fnhelper.app" build/Fnhelper.app  # The one installed under the old name
mkdir -p "$HOME/Applications" && rm -rf "$DEST" && cp -R "$APP" "$DEST"
codesign -dr - "$DEST" 2>&1 | grep designated
echo "$DEST"
