#!/bin/sh
# 헬퍼(fnhelper 소스)를 Aide.app으로 묶는다. 권한 창과 시스템 설정에 "Aide"로 보인다 (2026-11-22: Fnhelper에서 이름 바꿈).
# 번들 식별자는 그대로 둔다: macOS가 권한을 식별자와 서명으로 기억해서, 이미 준 권한이 이어진다.
# macOS는 권한(마이크, 음성 인식, 손쉬운 사용)을 이 앱 기준으로 묻는다.
set -e
cd "$(dirname "$0")"
swift build -c release
APP=build/Aide.app
rm -rf "$APP" && mkdir -p "$APP/Contents/MacOS"
cp .build/release/fnhelper "$APP/Contents/MacOS/Aide"
cp Sources/fnhelper/Info.plist "$APP/Contents/Info.plist"
# 역할의 갓 쓴 혼불: 미리 구운 그림 (다시 구우려면 node assets/bake-gat.mjs). Look.swift가 Resources/gat에서 읽는다.
mkdir -p "$APP/Contents/Resources/gat" && cp assets/gat/*.png assets/gat/meta.json "$APP/Contents/Resources/gat/"
cp assets/Aide.icns "$APP/Contents/Resources/"  # 앱 아이콘: 에이드의 붓 고리 (Info.plist의 CFBundleIconFile)
# 이 복사본의 에이드 폴더(helper의 위)를 앱에 적어 둔다: 앱은 ~/Applications로 옮겨 가므로 번들 위치로는 못 찾는다. main.swift가 읽는다.
pwd -P | sed 's#/helper$##' | tr -d '\n' > "$APP/Contents/Resources/project-root"
/usr/libexec/PlistBuddy -c "Add :CFBundleExecutable string Aide" -c "Add :CFBundlePackageType string APPL" -c "Add :LSUIElement bool true" "$APP/Contents/Info.plist"
# 고정 인증서로 서명한다.
# macOS는 마이크/음성 인식 권한을 서명 기준으로 기억한다. ad-hoc 서명은 빌드할 때마다 새 앱으로 보여
# 권한을 다시 줘야 한다. 인증서가 없으면 ad-hoc으로 서명하고 경고한다.
SIGN_IDENTITY="${VS_SIGN_IDENTITY:-Aide Signing}"
if security find-identity -p codesigning 2>/dev/null | grep -q "$SIGN_IDENTITY"; then
  echo "==> 서명: 고정 인증서 ($SIGN_IDENTITY)"
  codesign --force --sign "$SIGN_IDENTITY" "$APP"
else
  echo "==> 서명: ad-hoc ('$SIGN_IDENTITY' 인증서가 없어요. 빌드할 때마다 권한을 다시 줘야 해요)"
  codesign --force --sign - "$APP"
fi
# 고정된 위치에 설치한다. 권한(손쉬운 사용, 마이크)은 이 위치의 앱에 준다.
DEST="$HOME/Applications/Aide.app"
rm -rf "$HOME/Applications/Fnhelper.app" build/Fnhelper.app  # 예전 이름으로 설치된 것
mkdir -p "$HOME/Applications" && rm -rf "$DEST" && cp -R "$APP" "$DEST"
codesign -dr - "$DEST" 2>&1 | grep designated
echo "$DEST"
