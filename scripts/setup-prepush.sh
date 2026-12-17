#!/bin/bash
# For whoever pushes this repo: with ~/.aide/private-words.txt, add a git pre-push check (scripts/prepush-check.mjs).
# One private word or phrase per line; "#" starts a comment; a line starting with "!" is a phrase that may be published.
# Without that file this does nothing, so ordinary users are not affected.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LIST="${AIDE_HOME:-$HOME/.aide}/private-words.txt"
[ -f "$LIST" ] && [ -e "$ROOT/.git" ] || exit 0
HOOK="$(cd "$ROOT" && git rev-parse --git-path hooks/pre-push)"
case "$HOOK" in /*) ;; *) HOOK="$ROOT/$HOOK" ;; esac
if [ -f "$HOOK" ] && ! grep -q "prepush-check.mjs" "$HOOK"; then
  echo "There is already another pre-push hook, so the private-word check was not added: $HOOK" >&2; exit 1
fi
mkdir -p "$(dirname "$HOOK")"
cat > "$HOOK" <<'HOOK'
#!/bin/sh
# added by scripts/setup-prepush.sh: no push with private words or keys
root="$(git rev-parse --show-toplevel)"
node="$root/.runtime/node/bin/node"
[ -x "$node" ] || node=node
exec "$node" "$root/scripts/prepush-check.mjs" "$@"
HOOK
chmod +x "$HOOK"
echo "Private-word check added: every push from this folder is checked against $LIST"
