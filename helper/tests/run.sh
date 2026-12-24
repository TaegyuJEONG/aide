#!/bin/bash
# Tests of the Mac app that need no permission and touch nothing: they build their own programs in a temporary folder, use a
# temporary Aide home and draw far outside every screen. A running Aide is not touched.
#
#   bash helper/tests/run.sh                 both tests   (SHOTS=<folder> keeps pictures)
#   bash helper/tests/run.sh first-run-test  only this one
set -uo pipefail
H="$(cd "$(dirname "$0")/.." && pwd -P)"
T="$(mktemp -d "${TMPDIR:-/tmp}/aide-helper-test.XXXXXX")" || exit 1
trap 'rm -rf "$T"' EXIT
SRC=(); for f in "$H"/Sources/fnhelper/*.swift; do [ "$(basename "$f")" = main.swift ] || SRC+=("$f"); done
BAD=0
for t in ${1:-first-run-test box-overlap-test}; do
  echo "== $t"
  swiftc -swift-version 5 -parse-as-library -o "$T/$t" "${SRC[@]}" "$H/tests/$t.swift" 2>"$T/build.log" || { grep error "$T/build.log"; echo "FAIL build"; BAD=1; continue; }
  AIDE_HOME="$T/home" VS_LOCALE=en-US "$T/$t" || BAD=1
done
exit $BAD
