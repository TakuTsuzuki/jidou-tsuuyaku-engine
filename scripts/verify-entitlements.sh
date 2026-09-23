#!/usr/bin/env bash
# S40-1(AP-26): 署名済み .app が「必要なentitlementを実際に持っているか」を現物で検査する。
#
# なぜ宣言(package.json)の検査だけでは足りないか:
# entitlementの欠落は**ビルドも署名も成功する**。実機で会議を始めて初めて、tccdが
# 「requires entitlement com.apple.security.device.audio-input but it is missing」で
# 拒否し、CoreAudioが全サンプル0を返し続ける(2026-08-20の実地事故)。
# 署名の張り替えでTCC許可の要件一致が崩れた瞬間に発現するため、次のビルドまで潜伏する。
set -euo pipefail
cd "$(dirname "$0")/.."

edition='personal'
for arg in "$@"; do
  case "$arg" in
    --edition=*) edition="${arg#--edition=}" ;;
    *) echo "usage: scripts/verify-entitlements.sh [--edition=personal|commercial]" >&2; exit 64 ;;
  esac
done

app=$(find "dist/$edition" -maxdepth 2 -name '*.app' -print -quit 2>/dev/null || true)
if [ -z "$app" ]; then
  echo "NG: dist/$edition に .app が見つかりません(先にパッケージビルドを実行してください)" >&2
  exit 1
fi

failed=0
if codesign --verify --deep --strict "$app"; then
  echo '  OK   deep strict署名検証'
else
  echo '  NG   deep strict署名検証に失敗しました'
  failed=1
fi
entitlements=$(codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -p - 2>/dev/null || true)
for key in \
  com.apple.security.device.audio-input \
  com.apple.security.personal-information.calendars \
  com.apple.security.personal-information.addressbook \
  com.apple.security.cs.allow-jit \
  com.apple.security.cs.allow-unsigned-executable-memory \
  com.apple.security.cs.disable-library-validation
do
  # plutilのbool表記はmacOSのバージョンで `true` / `1` が揺れるため両方を受ける
  if printf '%s' "$entitlements" | grep -Eq "\"$key\" => (true|1)"; then
    printf '  OK   entitlement %s\n' "$key"
  else
    printf '  NG   entitlement %s が署名に含まれていません\n' "$key"
    failed=1
  fi
done

# マイクの利用目的文言(これが無いと権限プロンプト自体がクラッシュ扱いになる)
if /usr/libexec/PlistBuddy -c 'Print :NSMicrophoneUsageDescription' "$app/Contents/Info.plist" >/dev/null 2>&1; then
  echo '  OK   Info.plist NSMicrophoneUsageDescription'
else
  echo '  NG   Info.plist に NSMicrophoneUsageDescription がありません'
  failed=1
fi

# SpeechAnalyzer/SpeechTranscriberの利用目的。音声取得と音声認識は別のTCC宣言。
if /usr/libexec/PlistBuddy -c 'Print :NSSpeechRecognitionUsageDescription' "$app/Contents/Info.plist" >/dev/null 2>&1; then
  echo '  OK   Info.plist NSSpeechRecognitionUsageDescription'
else
  echo '  NG   Info.plist に NSSpeechRecognitionUsageDescription がありません'
  failed=1
fi

# 先に文字列へ落とす: `set -o pipefail` + `grep -q`(先に終わる)はSIGPIPEでcodesign側が
# 非ゼロになり、実際には有効なのに「無効」と誤判定する
signature=$(codesign -dv --verbose=2 "$app" 2>&1 || true)
if printf '%s' "$signature" | grep -Eq 'flags=[^ ]*runtime'; then
  echo '  OK   Hardened Runtime 有効'
else
  echo '  警告 Hardened Runtime が無効です(配布時は有効化が必要)'
fi

if [ "$failed" -ne 0 ]; then
  cat >&2 <<'MSG'

NG: 署名済みアプリのentitlementが不足しています。build/entitlements.mac.plist と
package.json の build.mac.entitlements / entitlementsInherit を確認してください。
MSG
  exit 1
fi

echo "OK: $app のentitlementとマイク文言は検査済みです"
