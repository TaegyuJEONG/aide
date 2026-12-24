#!/bin/bash
# install/sign-app.sh: two different builds from two different folders must look like the same app to macOS.
# Everything happens in a temporary home. It reads your real keychain settings before and after and fails if they differ.
# Needs Apple's command line tools. Does not install anything and does not touch macOS permissions.
#
#   bash scripts/test-app-signing.sh
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd -P)"
T="$(mktemp -d "${TMPDIR:-/tmp}/aide-sign-test.XXXXXX")" || exit 1
T="$(cd "$T" && pwd -P)"
trap 'rm -rf "$T"' EXIT
FAILED=0
ok() { if [ "$1" = 0 ]; then echo "ok   $2"; else echo "FAIL $2"; FAILED=$((FAILED + 1)); fi; }
is() { "$@" >/dev/null 2>&1; echo $?; }
real() { security list-keychains -d user; echo ---; security default-keychain -d user; }
BEFORE="$(real)"

H="$T/home"; mkdir -p "$H/Library/Preferences"
echo "temporary home: $H"
# the keychain tool must follow HOME, or nothing below is safe to run
if [ -n "$(HOME="$H" security list-keychains -d user 2>/dev/null)" ]; then
  echo "FAIL the keychain tool does not follow a temporary home here. Stopping."; exit 1
fi

# make_app <folder> <number>: a tiny program with its own code, in an app with Aide's real Info.plist
make_app() {
  mkdir -p "$1/install" "$1/Aide.app/Contents/MacOS"
  cp "$REPO/install/sign-app.sh" "$1/install/"
  printf 'int main(void) { return %s; }\n' "$2" > "$1/main.c"
  xcrun clang -o "$1/Aide.app/Contents/MacOS/Aide" "$1/main.c" || exit 1
  cp "$REPO/helper/Sources/fnhelper/Info.plist" "$1/Aide.app/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string Aide" -c "Add :CFBundlePackageType string APPL" "$1/Aide.app/Contents/Info.plist"
}
sign() { HOME="$H" bash "$1/install/sign-app.sh" "$1/Aide.app" 2>>"$T/sign.log"; }
dr() { codesign -dr - "$1/Aide.app" 2>/dev/null | sed -n 's/^#* *designated => //p'; }
cdhash() { codesign -dvvv "$1/Aide.app" 2>&1 | sed -n 's/^CDHash=//p'; }

A="$T/first clone"; B="$T/second clone"; C="$T/third clone"
make_app "$A" 1; make_app "$B" 2; make_app "$C" 3

S1="$(sign "$A")"; ok "$(is test "$S1" = new)" "first install makes the certificate"
S2="$(sign "$B")"; ok "$(is test "$S2" = reused)" "a second clone reuses it"
HOME="$H" security lock-keychain "$H/Library/Application Support/AideSigning/aide-signing.keychain-db"
S3="$(sign "$C")"; ok "$(is test "$S3" = reused)" "it still signs after its keychain was locked (as after a restart of the Mac)"

R1="$(dr "$A")"; R2="$(dr "$B")"
echo "     requirement 1: $R1"
echo "     requirement 2: $R2"
ok "$(is test "$(cdhash "$A")" != "$(cdhash "$B")")" "the two builds really are different programs"
ok "$(is test -n "$R1" -a "$R1" = "$R2")" "both have the same designated requirement"
ok "$(is grep -q 'identifier "tech.talktoaide.aide" and certificate leaf' <<<"$R1")" "it names the certificate"
ok "$(! grep -q cdhash <<<"$R1"; echo $?)" "it does not name one build (no cdhash)"
ok "$(is codesign --verify --strict -R="$R1" "$B/Aide.app")" "the second build passes the first build's requirement"

cp -R "$A/Aide.app" "$T/adhoc.app"; codesign --force --sign - "$T/adhoc.app" 2>/dev/null
ok "$(is grep -q cdhash <<<"$(codesign -dr - "$T/adhoc.app" 2>&1)")" "for comparison: an ad hoc signature names one build"

D="$H/Library/Application Support/AideSigning"
ok "$(is test -z "$(find "$D" -name '*.pem' -o -name '*.p12' -o -name 'new.*')")" "no loose key files are left"
ok "$(is test "$(stat -f %Lp "$D/keychain-password")" = 600)" "only this user can read the keychain password"
ok "$(is test -z "$(HOME="$H" security list-keychains -d user 2>/dev/null)")" "no keychain was added to the search list"

H2="$T/home2"; mkdir -p "$H2/Library/Application Support"; : > "$H2/Library/Application Support/AideSigning"   # a file in the way
HOME="$H2" bash "$A/install/sign-app.sh" "$A/Aide.app" >/dev/null 2>&1
ok "$(is test $? != 0)" "when the certificate cannot be made it says so (the installer then signs ad hoc and goes on)"

ok "$(is test "$BEFORE" = "$(real)")" "your keychain search list and default keychain did not change"
[ "$FAILED" = 0 ] || { echo "--- signing log"; cat "$T/sign.log"; echo "$FAILED failed"; exit 1; }
echo "all passed"
