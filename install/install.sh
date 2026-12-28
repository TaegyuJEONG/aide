#!/bin/bash
# Aide installer. Runs as you: no admin password, no Homebrew.
#
#   git clone <this repo> aide && cd aide && bash install/install.sh
#
# What it does, in order:
#   1. Checks this Mac before downloading anything, and lists every problem at once: Apple Silicon, Claude Code,
#      Apple's command line tools (they come with git), the internet, and free disk space. Google Chrome is optional.
#   2. Keeps your data apart from the code. The code is this folder and Aide never writes to its tracked files, so
#      "git pull" never clashes. Your journal, memory, history, screenshots and settings live in ~/.aide.
#   3. Fetches its own Node and Python (uv) into .runtime/ in this folder, installs Aide's packages and the speech tools.
#      The speech model download keeps going in the background.
#   4. Builds the Aide app (the circle) and the voice player with Apple's tools, signs the app with a certificate made on
#      this Mac (install/sign-app.sh, so macOS keeps its switches on after updates), and puts the app in ~/Applications.
#   5. Says which background notices macOS may show, writes the two background services (Aide, Command Center) into
#      ~/Library/LaunchAgents, starts them, and opens Command Center at its welcome page. Aide itself sets right Command
#      as the talk key each time it starts (src/talk-key.ts).
#
# Settings (environment, all optional; the defaults are the real install):
#   AIDE_LABEL_PREFIX default tech.talktoaide.aide   (services: <prefix>.coworker, .command-center)
#   AIDE_CC_PORT      default 8800
#   AIDE_STT_MODEL    default mlx-community/whisper-large-v3-turbo (a smaller one cuts the download)
#   AIDE_START        which services to start now: all (default), none, or a list like "command-center,coworker"
#   AIDE_NO_OPEN=1    do not open the welcome page at the end
#   For tests only: AIDE_NODE_BIN, AIDE_PYTHON_BIN (use these instead of fetching), AIDE_SKIP_SPEECH=1,
#                   AIDE_CLAUDE_BIN, AIDE_CHROME_APP (use these instead of searching), AIDE_SKIP_NET_CHECK=1
set -euo pipefail

VERSION="0.1"
DATA_VERSION="1"   # the layout of ~/.aide; a later Aide reads it before it changes anything there
ROOT="$(cd "$(dirname "$0")/.." && pwd -P)"
DATA_HOME="$HOME/.aide"
RT="$ROOT/.runtime"
PREFIX="${AIDE_LABEL_PREFIX:-tech.talktoaide.aide}"
CC_PORT="${AIDE_CC_PORT:-8800}"
STT_MODEL="${AIDE_STT_MODEL:-mlx-community/whisper-large-v3-turbo}"
START="${AIDE_START:-all}"
AGENTS="$HOME/Library/LaunchAgents"
NEED_GB=5
T0=$(date +%s)

say_line() { printf '%s\n' "$*"; }
step() { printf '\n== %s\n' "$*"; }
fail() { printf '\n%s\n' "$1" >&2; exit "${2:-1}"; }
elapsed() { echo $(( $(date +%s) - T0 )); }

{ [ -f "$ROOT/src/coworker.ts" ] && [ -d "$ROOT/command-center/cc" ]; } || fail "Run this from the Aide folder you cloned: bash install/install.sh"

# ---- 1. Check this Mac first (nothing is downloaded or changed yet) ----------------------------
step "Checking this Mac"
PROBLEMS=()
[ "$(uname -s)" = "Darwin" ] || PROBLEMS+=("Aide runs on a Mac only.")
[ "$(uname -m)" = "arm64" ] || PROBLEMS+=("Aide needs an Apple Silicon Mac (M1 or newer). This Mac has an Intel chip.")

CLAUDE="${AIDE_CLAUDE_BIN:-}"
if [ -z "$CLAUDE" ]; then
  CLAUDE=$(command -v claude 2>/dev/null || true)
  if [ -z "$CLAUDE" ]; then CLAUDE=$(/bin/zsh -lc 'command -v claude' 2>/dev/null | tail -n 1 || true); fi
  for c in "$HOME/.local/bin/claude" "$HOME/.claude/local/claude" "$HOME/.npm-global/bin/claude" /opt/homebrew/bin/claude /usr/local/bin/claude; do
    if [ -z "$CLAUDE" ] && [ -x "$c" ]; then CLAUDE="$c"; fi
  done
fi
# Last: the Claude Code that comes with the Claude desktop app. The app keeps it in
# <dir>/<version>/<build id>/claude.app/Contents/MacOS/claude and puts each update in a new version folder,
# so Aide gets a small launcher that picks the newest one every time it starts, not a path an update breaks.
DESKTOP_CC_DIR="${AIDE_DESKTOP_CC_DIR:-$HOME/Library/Application Support/Claude/claude-code}"
newest_desktop_claude() {
  local v b
  for v in $(ls -1 "$DESKTOP_CC_DIR" 2>/dev/null | sort -rV); do
    for b in "$DESKTOP_CC_DIR/$v"/*/claude.app/Contents/MacOS/claude; do
      if [ -x "$b" ]; then printf '%s\n' "$b"; return 0; fi
    done
  done
  return 1
}
CLAUDE_FROM_DESKTOP=""
if [ -z "$CLAUDE" ] && newest_desktop_claude >/dev/null; then CLAUDE_FROM_DESKTOP="$(newest_desktop_claude)"; CLAUDE="$CLAUDE_FROM_DESKTOP"; fi
if [ -z "$CLAUDE" ] || [ ! -x "$CLAUDE" ]; then
  PROBLEMS+=("Claude Code was not found. Install it first (claude.com/claude-code, or the Claude desktop app with its Code tab) and sign in once.")
  CLAUDE=""
fi

xcrun --find swift >/dev/null 2>&1 || PROBLEMS+=("Apple's command line tools are missing. Run: xcode-select --install")

if [ "${AIDE_SKIP_NET_CHECK:-}" != "1" ]; then
  curl -fsI --max-time 10 https://nodejs.org/ >/dev/null 2>&1 || PROBLEMS+=("No internet connection. Aide downloads about 2 GB of tools and a speech model while it installs.")
fi

FREE_GB=$(df -Pk "$ROOT" | awk 'NR==2 {print int($4/1024/1024)}')
[ "${FREE_GB:-0}" -ge "$NEED_GB" ] || PROBLEMS+=("Not enough free disk space: Aide needs about $NEED_GB GB, and this Mac has ${FREE_GB:-0} GB free.")

AIDE_APP="$HOME/Applications/Aide.app"
if [ -e "$AIDE_APP" ] && ! grep -q "^AIDE_APP=" "$DATA_HOME/install.env" 2>/dev/null; then
  PROBLEMS+=("There is already an Aide app in the Applications folder of your home folder. Move it away first.")
fi

if [ "${#PROBLEMS[@]}" -gt 0 ]; then
  printf '\nAide cannot be installed yet:\n' >&2
  for p in "${PROBLEMS[@]}"; do printf '  - %s\n' "$p" >&2; done
  fail "Fix these and run the same line again. Nothing was downloaded or changed."
fi
if [ -n "$CLAUDE_FROM_DESKTOP" ]; then
  mkdir -p "$RT/bin"
  {
    echo '#!/bin/bash'
    echo '# Claude Code from the Claude desktop app (written by install/install.sh). The app puts each update in a new'
    echo '# version folder, so this picks the newest one each time.'
    printf 'D=%q\n' "$DESKTOP_CC_DIR"
    echo 'for v in $(ls -1 "$D" 2>/dev/null | sort -rV); do'
    echo '  for b in "$D/$v"/*/claude.app/Contents/MacOS/claude; do [ -x "$b" ] && exec "$b" "$@"; done'
    echo 'done'
    echo 'echo "Claude Code from the Claude app was not found. Open the Claude app once, then try again." >&2'
    echo 'exit 127'
  } > "$RT/bin/claude"
  chmod +x "$RT/bin/claude"
  CLAUDE="$RT/bin/claude"
  say_line "Claude Code: using the one that comes with the Claude desktop app ($("$CLAUDE" --version 2>/dev/null | awk '{print $1}'))."
fi
CLAUDE="$(cd "$(dirname "$CLAUDE")" && pwd -P)/$(basename "$CLAUDE")"
say_line "Apple Silicon Mac, Claude Code, Apple's tools, internet, ${FREE_GB} GB free: all good."

CHROME_APP="${AIDE_CHROME_APP:-}"
if [ -z "$CHROME_APP" ]; then
  CHROME_APP=$(mdfind "kMDItemCFBundleIdentifier == 'com.google.Chrome'" 2>/dev/null | head -n 1 || true)
  for c in "/Applications/Google Chrome.app" "$HOME/Applications/Google Chrome.app"; do
    if [ -z "$CHROME_APP" ] && [ -d "$c" ]; then CHROME_APP="$c"; fi
  done
fi
CHROME_BIN=""
if [ -n "$CHROME_APP" ] && [ -x "$CHROME_APP/Contents/MacOS/Google Chrome" ]; then
  CHROME_BIN="$CHROME_APP/Contents/MacOS/Google Chrome"; say_line "Google Chrome: found (optional)."
else
  say_line "Google Chrome: not found. It is optional: without it Aide reads web pages but does not open them in its own Chrome."
fi

WORK=$(mktemp -d "${TMPDIR:-/tmp}/aide-install.XXXXXX")
trap 'rm -rf "$WORK"' EXIT

# ---- 2. Your data, apart from the code ---------------------------------------------------------
step "Setting up your data folder (~/.aide)"
mkdir -p "$DATA_HOME/run" "$DATA_HOME/logs" "$DATA_HOME/command-center"
[ -f "$DATA_HOME/VERSION" ] || printf '%s\n' "$DATA_VERSION" > "$DATA_HOME/VERSION"
[ -f "$DATA_HOME/settings.json" ] || printf '{ "locale": "en-US", "qaPushGate": false }\n' > "$DATA_HOME/settings.json"
# your own words (dictation fixes, vocabulary, pronunciation, voice speed) live here; the code folder has only defaults
mkdir -p "$DATA_HOME/config"
[ -f "$DATA_HOME/config/replacements.json" ] || printf '{\n  "rules": []\n}\n' > "$DATA_HOME/config/replacements.json"
# for the repo's owner only: with a list of private words, block pushes that contain them (does nothing otherwise)
AIDE_HOME="$DATA_HOME" bash "$ROOT/scripts/setup-prepush.sh" || true
# Aide's code writes its run data to data/ and reads config/settings.json: both point into ~/.aide (git ignores them)
if [ -d "$ROOT/data" ] && [ ! -L "$ROOT/data" ]; then cp -Rn "$ROOT/data/" "$DATA_HOME/run/" 2>/dev/null || true; rm -rf "$ROOT/data"; fi
ln -sfn "$DATA_HOME/run" "$ROOT/data"
# Aide's own Chrome profile (its sign-ins) is your data too
mkdir -p "$DATA_HOME/browser"
if [ -d "$ROOT/browser-data" ] && [ ! -L "$ROOT/browser-data" ]; then rm -rf "$ROOT/browser-data"; fi
ln -sfn "$DATA_HOME/browser" "$ROOT/browser-data"
if [ -f "$ROOT/config/settings.json" ] && [ ! -L "$ROOT/config/settings.json" ]; then rm -f "$ROOT/config/settings.json"; fi
ln -sfn "$DATA_HOME/settings.json" "$ROOT/config/settings.json"
# a home Aide has never worked in starts at the welcome page
if [ ! -f "$DATA_HOME/me/first-run.json" ] && [ ! -s "$DATA_HOME/me/journal.jsonl" ] && [ -z "$(ls -A "$DATA_HOME/projects" 2>/dev/null)" ]; then
  mkdir -p "$DATA_HOME/me"
  printf '{"step":"voice"}\n' > "$DATA_HOME/me/first-run.json"
fi

L_AIDE="$PREFIX.coworker"; L_CC="$PREFIX.command-center"
q() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }
record() {
  echo "VERSION=$(q "$VERSION")"; echo "INSTALLED_AT=$(q "$(date -u +%Y-%m-%dT%H:%M:%SZ)")"
  echo "ROOT=$(q "$ROOT")"; echo "AGENTS=$(q "$AGENTS")"; echo "LABELS=$(q "$L_AIDE $L_CC")"
  echo "AIDE_APP=$(q "$AIDE_APP")"; echo "CC_PORT=$(q "$CC_PORT")"
}
record > "$DATA_HOME/install.env"

# ---- 3. Node, packages, Python, speech --------------------------------------------------------
mkdir -p "$RT"
UV="$RT/uv/uv"
export UV_PYTHON_INSTALL_DIR="$RT/python" UV_CACHE_DIR="$RT/uv-cache" UV_NO_CONFIG=1
if [ -n "${AIDE_NODE_BIN:-}" ]; then NODE="$AIDE_NODE_BIN"
elif [ -x "$RT/node/bin/node" ]; then NODE="$RT/node/bin/node"
else
  step "Getting Node, which runs Aide (about 30 seconds)"
  NODE_DIST="${AIDE_NODE_DIST:-https://nodejs.org/dist/latest-v24.x}"
  curl -fsSL "$NODE_DIST/SHASUMS256.txt" -o "$WORK/node.sums" || fail "Could not download Node. Check the internet connection and run the same line again."
  NODE_TGZ=$(awk '/node-v[0-9.]+-darwin-arm64\.tar\.gz$/ {print $2; exit}' "$WORK/node.sums")
  NODE_SUM=$(awk '/node-v[0-9.]+-darwin-arm64\.tar\.gz$/ {print $1; exit}' "$WORK/node.sums")
  [ -n "$NODE_TGZ" ] || fail "Could not find Node for this Mac. Run the same line again later."
  curl -fsSL "$NODE_DIST/$NODE_TGZ" -o "$WORK/$NODE_TGZ" || fail "Could not download Node. Check the internet connection and run the same line again."
  [ "$(shasum -a 256 "$WORK/$NODE_TGZ" | cut -d' ' -f1)" = "$NODE_SUM" ] || fail "The Node download was damaged. Run the same line again."
  mkdir -p "$RT/node"
  tar -xzf "$WORK/$NODE_TGZ" -C "$RT/node" --strip-components 1
  NODE="$RT/node/bin/node"
fi
"$NODE" -e 'process.exit(+process.versions.node.split(".")[0] >= 20 ? 0 : 1)' || fail "The Node that came with Aide does not run on this Mac."

step "Installing Aide's packages (about 30 seconds)"
NPM_CLI="$(dirname "$NODE")/../lib/node_modules/npm/bin/npm-cli.js"
if [ -f "$NPM_CLI" ]; then NPM=("$NODE" "$NPM_CLI"); else NPM=(npm); fi
( cd "$ROOT" && PATH="$(dirname "$NODE"):$PATH" "${NPM[@]}" ci --ignore-scripts --no-audit --no-fund --loglevel=error ) \
  || fail "Aide's packages could not be installed. Check the internet connection and run the same line again."

if [ -n "${AIDE_PYTHON_BIN:-}" ]; then PY="$AIDE_PYTHON_BIN"
else
  if [ ! -x "$UV" ]; then
    step "Getting Python, which runs Command Center and speech (about 30 seconds)"
    UV_URL="${AIDE_UV_URL:-https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-apple-darwin.tar.gz}"
    curl -fsSL "$UV_URL" -o "$WORK/uv.tgz" || fail "Could not download the Python tools. Check the internet connection and run the same line again."
    curl -fsSL "$UV_URL.sha256" -o "$WORK/uv.sha" || fail "Could not download the Python tools. Check the internet connection and run the same line again."
    [ "$(shasum -a 256 "$WORK/uv.tgz" | cut -d' ' -f1)" = "$(cut -d' ' -f1 "$WORK/uv.sha")" ] || fail "The Python tools download was damaged. Run the same line again."
    mkdir -p "$RT/uv"
    tar -xzf "$WORK/uv.tgz" -C "$RT/uv" --strip-components 1
  fi
  VENV="$ROOT/tts/.venv"
  if [ ! -x "$VENV/bin/python" ]; then
    "$UV" venv --quiet --python 3.12 "$VENV" || fail "Python could not be set up. Run the same line again."
  fi
  PY="$VENV/bin/python"
fi
"$PY" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)' || fail "The Python that came with Aide does not run on this Mac."

# the built-in example project (Fundraising, made-up founder), only for a home that has no Fundraising data yet.
# It never overwrites anything: a second run does nothing (command-center/cc/fundraising.py).
if [ ! -e "$DATA_HOME/projects/fundraising" ]; then
  (cd "$ROOT/command-center" && "$PY" -m cc.fundraising seed --home "$DATA_HOME" --data "$DATA_HOME/command-center") || say_line "Could not add the Fundraising example. Aide still works."
fi

if [ "${AIDE_SKIP_SPEECH:-}" != "1" ]; then
  step "Getting the speech tools (about 2 minutes)"
  "$UV" pip install --quiet --python "$PY" "mlx-whisper==0.4.3" "numpy==1.26.4" "soundfile==0.14.0" "supertonic==1.3.1" "imageio-ffmpeg==0.6.0" \
    || fail "The speech tools could not be installed. Check the internet connection and run the same line again."
  say_line "The speech model keeps downloading in the background (a few minutes on home Wi-Fi)."
  mkdir -p "$RT/models"
  # the welcome page reads ~/.aide/voice-status.json to show that the download is running, done or stopped
  printf '{"state":"downloading"}' > "$DATA_HOME/voice-status.json"
  HF_HOME="$RT/models" STT_MODEL="$STT_MODEL" STATUS="$DATA_HOME/voice-status.json" nohup "$PY" -c 'import os
def status(s): open(os.environ["STATUS"], "w").write("{\"state\":\"%s\"}" % s)
try:
    from huggingface_hub import snapshot_download; snapshot_download(os.environ["STT_MODEL"])
except BaseException:
    status("failed"); raise
open(os.path.join(os.environ["HF_HOME"], "ready"), "w").write(os.environ["STT_MODEL"]); status("ready")' \
    > "$DATA_HOME/logs/speech-model.log" 2>&1 < /dev/null &
else
  say_line "(test run: speech tools skipped)"
fi

# ---- 4. The Aide app and the voice player -----------------------------------------------------
step "Building the Aide app (about 1 minute)"
HB="$ROOT/helper"
swift build -c release --arch arm64 --package-path "$HB" --scratch-path "$RT/swiftbuild" >"$DATA_HOME/logs/build.log" 2>&1 \
  || fail "The Aide app could not be built. The details are in ~/.aide/logs/build.log."
BIN_DIR=$(swift build -c release --arch arm64 --package-path "$HB" --scratch-path "$RT/swiftbuild" --show-bin-path)
APP="$RT/Aide.app"
rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/gat"
cp "$BIN_DIR/fnhelper" "$APP/Contents/MacOS/Aide"
cp "$HB/Sources/fnhelper/Info.plist" "$APP/Contents/Info.plist"
cp "$HB/assets/Aide.icns" "$APP/Contents/Resources/"
cp "$HB"/assets/gat/*.png "$HB/assets/gat/meta.json" "$APP/Contents/Resources/gat/"
/usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string Aide" -c "Add :CFBundlePackageType string APPL" -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist"
printf '%s' "$ROOT" > "$APP/Contents/Resources/project-root"
# Aide.app starts Claude Code itself (so macOS asks permissions for Aide): it runs the one found here and no other
printf '%s' "$CLAUDE" > "$APP/Contents/Resources/claude-path"
# the same certificate every time, so macOS sees the same app and the Accessibility and Screen Recording switches stay on
if SIGNED=$(bash "$ROOT/install/sign-app.sh" "$APP" 2>>"$DATA_HOME/logs/build.log"); then
  if [ "$SIGNED" = "new" ]; then
    say_line "Made a signing certificate for Aide on this Mac, so its switches stay on after updates."
    say_line "If Aide is already in the Accessibility or Screen Recording list from before: select it, press the minus button, then turn it on again."
  fi
else
  codesign --force --sign - "$APP" >>"$DATA_HOME/logs/build.log" 2>&1 || true
  say_line "Could not sign Aide with its own certificate. Aide still installs, but you may need to turn its switches on again after updates."
fi
mkdir -p "$HOME/Applications"
rm -rf "$AIDE_APP"
ditto "$APP" "$AIDE_APP"
# one Aide only: the copy it was built in is taken out, so macOS never lists two apps named Aide
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "$APP" >/dev/null 2>&1 || true
rm -rf "$APP"
xcrun swiftc -O -swift-version 5 -target arm64-apple-macos14.0 -o "$ROOT/tts/player" "$ROOT/tts/player.swift" >>"$DATA_HOME/logs/build.log" 2>&1 \
  || fail "The voice player could not be built. The details are in ~/.aide/logs/build.log."
codesign --force --sign - "$ROOT/tts/player" 2>/dev/null || true
say_line "Aide app: built. ($(elapsed) s)"

# ---- 5. Services ------------------------------------------------------------------------------
step "Setting up Aide to run in the background"
# said before the services are written, because that is when macOS shows its notices (same words: welcome.html, README)
say_line "Your Mac may show notices about python and Node.js running in the background. They are parts of Aide. You can turn them off in Login Items, but Aide needs them to work."
mkdir -p "$AGENTS"
# an earlier Aide set the talk key with a service of its own: take it away (Aide sets the key itself now)
L_OLD_KEY="$PREFIX.rightcmd-f18"
if [ -f "$AGENTS/$L_OLD_KEY.plist" ]; then
  launchctl bootout "gui/$(id -u)/$L_OLD_KEY" 2>/dev/null || true
  rm -f "$AGENTS/$L_OLD_KEY.plist"
fi
PATH_SVC="$(dirname "$NODE"):$(dirname "$PY"):$(dirname "$CLAUDE"):/usr/bin:/bin:/usr/sbin:/sbin"
CC_URL="http://127.0.0.1:$CC_PORT"
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
kv() { printf '    <key>%s</key><string>%s</string>\n' "$1" "$(xml "$2")"; }
args() { for a in "$@"; do printf '    <string>%s</string>\n' "$(xml "$a")"; done; }
top() { printf '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n<dict>\n  <key>Label</key><string>%s</string>\n' "$1"; }
# Login Items is told that these services belong to the Aide app
of_aide() { printf '  <key>AssociatedBundleIdentifiers</key>\n  <array><string>tech.talktoaide.aide</string></array>\n'; }
logs() { printf '  <key>StandardOutPath</key><string>%s</string>\n  <key>StandardErrorPath</key><string>%s</string>\n' "$(xml "$1")" "$(xml "$1")"; }

{
  top "$L_AIDE"
  of_aide
  printf '  <key>ProgramArguments</key>\n  <array>\n'; args "$NODE" "$ROOT/node_modules/tsx/dist/cli.mjs" src/coworker.ts; printf '  </array>\n'
  printf '  <key>WorkingDirectory</key><string>%s</string>\n' "$(xml "$ROOT")"
  printf '  <key>EnvironmentVariables</key>\n  <dict>\n'
  kv HOME "$HOME"; kv PATH "$PATH_SVC"; kv VS_SUPERVISED 1; kv AIDE_TALK_KEY rightcmd; kv VS_ARCH cc; kv AIDE_LABEL "$L_AIDE"
  kv VS_CLAUDE "$CLAUDE"; kv VS_CLAUDE_BIN "$CLAUDE"; kv CC_DIR "$ROOT/command-center"; kv CC_DATA "$DATA_HOME/command-center"; kv VS_PROJECT "$ROOT"
  kv VS_LOCALE "en-US"; kv VS_COMMAND_CENTER "$CC_URL"; kv VS_CC_URL "$CC_URL/"; kv VS_STT_MODEL "$STT_MODEL"; kv HF_HOME "$RT/models"
  if [ -n "$CHROME_BIN" ]; then kv VS_CHROME "$CHROME_BIN"; fi
  printf '  </dict>\n'
  logs "$DATA_HOME/logs/aide.log"
  printf '  <key>ProcessType</key><string>Interactive</string>\n  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n  <key>ThrottleInterval</key><integer>5</integer>\n</dict>\n</plist>\n'
} > "$AGENTS/$L_AIDE.plist"
# Aide's restart compares its own copy (scripts/<label>.plist, ignored by git) with the registered one: keep them the same
mkdir -p "$ROOT/scripts"
cp "$AGENTS/$L_AIDE.plist" "$ROOT/scripts/$L_AIDE.plist"

{
  top "$L_CC"
  of_aide
  printf '  <key>ProgramArguments</key>\n  <array>\n'; args "$PY" -m cc.server --port "$CC_PORT"; printf '  </array>\n'
  printf '  <key>WorkingDirectory</key><string>%s</string>\n' "$(xml "$ROOT/command-center")"
  printf '  <key>EnvironmentVariables</key>\n  <dict>\n'
  kv HOME "$HOME"; kv PATH "$PATH_SVC"; kv AIDE_DIR "$ROOT"; kv VS_CLAUDE "$CLAUDE"; kv CC_DATA "$DATA_HOME/command-center"; kv AIDE_CC_LABEL "$L_CC"
  printf '  </dict>\n'
  logs "$DATA_HOME/logs/command-center.log"
  printf '  <key>RunAtLoad</key><true/>\n  <key>KeepAlive</key><true/>\n</dict>\n</plist>\n'
} > "$AGENTS/$L_CC.plist"

for p in "$AGENTS/$L_AIDE.plist" "$AGENTS/$L_CC.plist"; do
  plutil -lint -s "$p" || fail "Aide could not write its background settings. Run the same line again."
done

{
  record
  echo "NODE=$(q "$NODE")"; echo "PY=$(q "$PY")"; echo "CLAUDE=$(q "$CLAUDE")"; echo "CHROME_BIN=$(q "$CHROME_BIN")"; echo "STT_MODEL=$(q "$STT_MODEL")"
} > "$DATA_HOME/install.env"

# ---- 6. Start ---------------------------------------------------------------------------------
want() {
  case "$START" in all) return 0 ;; none) return 1 ;; esac
  printf ',%s,' "$START" | grep -q ",$1,"
}
for pair in "command-center:$L_CC" "coworker:$L_AIDE"; do
  name=${pair%%:*}; label=${pair#*:}
  if want "$name"; then
    launchctl bootout "gui/$(id -u)/$label" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$AGENTS/$label.plist" || fail "Aide's background part ($name) did not start. Run the same line again."
  fi
done

if want command-center; then
  step "Waiting for Command Center (up to 20 seconds)"
  up=""
  for _ in $(seq 1 40); do
    if curl -fs -o /dev/null --max-time 1 "$CC_URL/"; then up=1; break; fi
    sleep 0.5
  done
  if [ -z "$up" ]; then say_line "Command Center is slow to start. It opens at $CC_URL when it is ready."
  elif [ "${AIDE_NO_OPEN:-}" != "1" ]; then open "$CC_URL/" || true; fi
fi

printf '\nAide is installed. (%s s)\n' "$(elapsed)"
say_line "Hold the right Command key and talk. To remove Aide later: bash install/uninstall.sh"
