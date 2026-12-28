#!/bin/bash
# What the two "Start Aide ..." files run: finds Node (and the recorded voice), then scripts/preview/run.mts.
cd "$(dirname "$0")/../.." || exit 1
PATH="$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
stop() { echo; echo "$1"; echo "You can close this window."; read -r _; exit 1; }
command -v node >/dev/null 2>&1 || stop "Aide needs Node. Install it from nodejs.org, then double-click again."
command -v python3 >/dev/null 2>&1 || stop "Aide needs Python. Open Terminal, type: xcode-select --install, then double-click again."
if [ ! -e node_modules/tsx ]; then
  echo "Getting Aide ready. This happens only once."
  npm install --no-audit --no-fund --loglevel=error || stop "That download did not finish. Check the internet, then double-click again."
fi
voice=()
[ -d ../aide-beta-voice ] && voice=(--voice ../aide-beta-voice)
case " $* " in *" --real "*) ;; *) echo "Aide sample walk: a made-up person and project. Nothing of yours is used. Close this window to stop." ;; esac
node --import tsx scripts/preview/run.mts --open ${voice[@]+"${voice[@]}"} "$@" || stop "Aide stopped. The lines above say why."
