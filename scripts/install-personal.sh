#!/usr/bin/env bash
# AP-111: Personal 配布ビルドを所有者の /Applications へ導入し、導入物がビルドと同一であることを現物で確かめる。
#
#   bash scripts/install-personal.sh [--app dist/personal/mac-arm64/自動通訳くん.app]
#
# なぜ要るか: 2026-09-21 にカレンダー連携(P-14)を作業用 worktree の配布ビルドで実機検証したが、
# /Applications は 9/20 のビルドのまま入れ替わらず、所有者が日常で使うアプリに機能が無かった。
# 「Personal で検証済み」は、所有者が起動するこの導入物に対してだけ言える。
set -euo pipefail
cd "$(dirname "$0")/.."

app="dist/personal/mac-arm64/自動通訳くん.app"
while [[ $# -gt 0 ]]; do case "$1" in
  --app) app="$2"; shift 2;;
  *) echo "usage: scripts/install-personal.sh [--app <app>]" >&2; exit 64;; esac; done
dest="/Applications/自動通訳くん.app"

[[ -d "$app" ]] || { echo "NG: app not found: $app" >&2; exit 1; }
if pgrep -f "$dest/Contents/MacOS/" >/dev/null; then
  echo "NG: 自動通訳くんが起動中です。終了してから再実行してください(会議・議事録生成を止めないため自動終了しない)" >&2
  exit 1
fi
# 導入前に、ビルドの現物が日常利用に要る entitlement を持つことを確かめる(AP-26 / AP-106)
entitlements="$(codesign -d --entitlements - "$app" 2>/dev/null)"
for key in com.apple.security.device.audio-input com.apple.security.personal-information.calendars com.apple.security.personal-information.addressbook; do
  grep -q "$key" <<<"$entitlements" || { echo "NG: $app に $key がありません" >&2; exit 1; }
done

if [[ -d "$dest" ]]; then
  backup="$dest.before-$(date +%Y%m%d-%H%M%S)"
  mv "$dest" "$backup"
  echo "backup: $backup"
fi
ditto "$app" "$dest"

cmp -s "$app/Contents/Resources/app.asar" "$dest/Contents/Resources/app.asar" || { echo "NG: 導入物の app.asar がビルドと一致しません" >&2; exit 1; }
codesign --verify --deep --strict "$dest"
echo "OK: installed $dest (engine $(git rev-parse --short HEAD)$( [[ -n "$(git status --porcelain --untracked-files=no)" ]] && echo ' +dirty'))"
