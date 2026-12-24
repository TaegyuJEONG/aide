#!/bin/bash
# Removes Aide's background services, the Aide app it put in ~/Applications, and the talk-key mapping.
# Your journal and memory (~/.aide) and the folder you cloned stay; delete them yourself if you want them gone.
# Aide's signing certificate (install/sign-app.sh) stays too, so that a later install keeps the same macOS switches.
#
#   bash install/uninstall.sh
set -euo pipefail

ENV_FILE="$HOME/.aide/install.env"
if [ ! -f "$ENV_FILE" ]; then
  echo "Aide is not installed for this user (no ~/.aide/install.env)."
  exit 0
fi
# shellcheck disable=SC1090
. "$ENV_FILE"   # written by install.sh: ROOT, AGENTS, LABELS, AIDE_APP, …

echo "Removing Aide…"
UIDN=$(id -u)
for l in $LABELS; do
  launchctl bootout "gui/$UIDN/$l" 2>/dev/null || true
  rm -f "$AGENTS/$l.plist"
done

# the circle app this install started (only this path: another Aide on the Mac is left alone)
if [ -n "${AIDE_APP:-}" ]; then
  for pid in $(pgrep -f "$AIDE_APP/Contents/MacOS/" 2>/dev/null || true); do kill "$pid" 2>/dev/null || true; done
  case "$AIDE_APP" in */Applications/Aide.app) rm -rf "$AIDE_APP" ;; esac
fi

# the talk key: put right Command back, unless another Aide on this Mac still uses it
# (0x7000000E7, right Command, is 30064771303 in hidutil's output)
OTHER_KEY=$(launchctl list 2>/dev/null | awk '{print $3}' | grep -E 'aide\.(coworker|rightcmd-f18)$' | grep -vxF "$(printf '%s\n' $LABELS)" || true)
NOW=$(hidutil property --get UserKeyMapping 2>/dev/null || true)
if [ -z "$OTHER_KEY" ] && [ "$(printf '%s' "$NOW" | grep -c 'HIDKeyboardModifierMappingSrc')" = "1" ] && printf '%s' "$NOW" | grep -q '30064771303'; then
  hidutil property --set '{"UserKeyMapping":[]}' >/dev/null
  echo "The right Command key works as before."
fi

# Command Center and Aide's own processes from the cloned folder, if any outlived their service
if [ -n "${ROOT:-}" ] && [ -d "$ROOT/src" ]; then pkill -f "$ROOT/" 2>/dev/null || true; fi
rm -f "$ENV_FILE"

echo "Aide is removed. Your journal and memory are still in ~/.aide, and the code is still in ${ROOT:-the folder you cloned}."
if [ -d "$HOME/Library/Application Support/AideSigning" ]; then
  echo "Aide's signing certificate is kept, so a later install keeps the same macOS switches."
  echo "To remove it too, delete this folder: $HOME/Library/Application Support/AideSigning"
fi
