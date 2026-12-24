#!/bin/bash
# Signs an app with a certificate made on this Mac for this user (free, self-signed).
#
#   bash install/sign-app.sh <path to Aide.app>      prints "new" or "reused"; exit 1 = not signed
#
# Why: macOS remembers the Accessibility and Screen Recording switches by who signed the app. An ad hoc signature
# (codesign --sign -) is a different "who" after every build, so the switches stop working after an update. The same
# certificate every time keeps them.
#
# The certificate is in its own keychain file, outside the Aide folder and ~/.aide, so it outlives a reinstall and a
# new clone. Nothing else changes: not the default keychain, not the keychain search list (codesign is given the file),
# no trust setting, no admin password. The keychain's password is in a file next to it that only this user can read.
set -euo pipefail
umask 077

APP="${1:?usage: bash install/sign-app.sh <app>}"
DIR="$HOME/Library/Application Support/AideSigning"
KC="$DIR/aide-signing.keychain-db"
PWF="$DIR/keychain-password"
NAME="Aide Local Signing"

identity() { security find-identity -p codesigning "$KC" 2>/dev/null | awk '/[0-9A-F]{40}/ && !h {h=$2} END {print h}'; }
usable() {
  [ -f "$KC" ] && [ -f "$PWF" ] && security unlock-keychain -p "$(cat "$PWF")" "$KC" >/dev/null 2>&1 && [ -n "$(identity)" ]
}

STATE=reused
if ! usable; then
  STATE=new
  mkdir -p "$DIR"
  chmod 700 "$DIR"
  # a keychain that cannot be used any more is set aside, not deleted
  if [ -e "$KC" ]; then mv "$KC" "$KC.old-$(date +%Y%m%d%H%M%S)"; fi
  TMP=$(mktemp -d "$DIR/new.XXXXXX")
  DONE=""
  trap 'rm -rf "$TMP"; [ -n "$DONE" ] || rm -f "$KC" "$PWF"' EXIT
  PW=$(/usr/bin/openssl rand -hex 24)
  printf '%s\n' '[req]' 'distinguished_name=dn' 'x509_extensions=v3' 'prompt=no' '[dn]' "CN=$NAME" '[v3]' \
    'basicConstraints=critical,CA:false' 'keyUsage=critical,digitalSignature' 'extendedKeyUsage=critical,codeSigning' > "$TMP/req.cnf"
  # Apple's own openssl on purpose: macOS cannot read the files a newer one (Homebrew) writes
  /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 7300 -config "$TMP/req.cnf" -keyout "$TMP/key.pem" -out "$TMP/cert.pem" 2>/dev/null
  /usr/bin/openssl pkcs12 -export -inkey "$TMP/key.pem" -in "$TMP/cert.pem" -out "$TMP/id.p12" -passout "pass:$PW"
  printf '%s\n' "$PW" > "$PWF"
  security create-keychain -p "$PW" "$KC" >&2
  security set-keychain-settings "$KC" >&2     # never locks by itself
  security unlock-keychain -p "$PW" "$KC" >&2
  security import "$TMP/id.p12" -k "$KC" -P "$PW" -T /usr/bin/codesign >&2
  # lets codesign use the key without a pop-up
  security set-key-partition-list -S apple-tool:,apple: -s -k "$PW" "$KC" >/dev/null
  DONE=1
fi

H=$(identity)
[ -n "$H" ] || { echo "no signing certificate in $KC" >&2; exit 1; }
codesign --force --sign "$H" --keychain "$KC" "$APP" >&2
printf '%s\n' "$STATE"
