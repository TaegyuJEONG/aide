#!/bin/bash
# Double-click: the sample walk, with a made-up person and project. Nothing of yours is used. Close this window to stop.
cd "$(dirname "$0")" || exit 1
exec /bin/bash scripts/preview/start.sh "$@"
