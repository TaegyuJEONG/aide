#!/bin/bash
# Double-click: the first run of Aide on your own Mac, with your own Claude Code and your own projects.
# It opens in your browser. Close this window to stop.
cd "$(dirname "$0")" || exit 1
exec /bin/bash scripts/preview/start.sh --real "$@"
