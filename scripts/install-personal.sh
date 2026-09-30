#!/usr/bin/env bash
# AP-111: Personal 配布ビルドを所有者の /Applications へ導入し、導入物がビルドと同一であることを現物で確かめる。
#
#   bash scripts/install-personal.sh [--app dist/personal/mac-arm64/自動通訳くん.app] [--allow-unmerged] [--waive <gate>=<理由>]...
#   bash scripts/install-personal.sh --status     # 導入済みのアプリが master の修正をすべて含むか・関門の状態を表示する
#
# なぜ要るか: 2026-09-21 にカレンダー連携(P-14)を作業用 worktree の配布ビルドで実機検証したが、
# /Applications は 9/20 のビルドのまま入れ替わらず、所有者が日常で使うアプリに機能が無かった。
# 「Personal で検証済み」は、所有者が起動するこの導入物に対してだけ言える。
#
# AP-124: 2026-09-23 は AP-114(同時通訳中に生声が届く)の修正が別ブランチにある間に、修正を含まない
# ブランチのビルドをこのスクリプトで入れた。asar の一致は「どのソースか」を示さないので、ビルドに刻んだ
# 出所(build-provenance.json)を実 git と突き合わせ、master の修正を欠くビルドは入れない。
#
# S9-9: master の修正を含んでも、発売の約束1〜7の関門(実機 E2E)をその commit で通していなければ入れない
# (2026-09-30 に関門を通していない 6abe2c4・d14e11f が入った)。記録は各 E2E が機械で書く
# (scripts/release-gates.mjs)。関門を通せない事情があるときだけ `--waive <gate>=<理由>` で免除し、
# 免除は scripts/e2e/reports/gates/waivers.jsonl に残る。
set -euo pipefail
cd "$(dirname "$0")/.."

app="dist/personal/mac-arm64/自動通訳くん.app"
allow_unmerged=0
status_only=0
waivers=()
while [[ $# -gt 0 ]]; do case "$1" in
  --app) app="$2"; shift 2;;
  --allow-unmerged) allow_unmerged=1; shift;;   # 未統合ブランチを意図して試すときだけ。導入物が master を欠くことを表示して続ける
  --status) status_only=1; shift;;
  --waive) waivers+=("--waive=$2"); shift 2;;  # S9-9: 関門を通せない事情があるときだけ。理由は必須
  *) echo "usage: scripts/install-personal.sh [--app <app>] [--allow-unmerged] [--waive <gate>=<理由>]... | --status" >&2; exit 64;; esac; done
dest="/Applications/自動通訳くん.app"

if [[ "$status_only" == 1 ]]; then
  [[ -d "$dest" ]] || { echo "NG: $dest がありません" >&2; exit 1; }
  node scripts/build-provenance.mjs status "$dest"
  node scripts/release-gates.mjs status "$dest"
  exit 0
fi

[[ -d "$app" ]] || { echo "NG: app not found: $app" >&2; exit 1; }
# AP-124: master の修正をすべて含むビルドだけを所有者の日常利用へ入れる
if ! node scripts/build-provenance.mjs check "$app"; then
  if [[ "$allow_unmerged" == 1 ]]; then
    echo "WARN: --allow-unmerged により、master の修正を欠く可能性のあるビルドを導入します" >&2
  else
    echo "NG: 導入を中止しました(master へ統合してからビルドし直す。意図して試すときだけ --allow-unmerged)" >&2
    exit 1
  fi
fi
# S9-9: 発売の約束1〜7の関門を、このビルドの commit で通した記録があるものだけを入れる
if ! node scripts/release-gates.mjs check "$app" ${waivers[@]+"${waivers[@]}"}; then
  echo "NG: 導入を中止しました(不足の関門を回して記録を作る。通せない事情があるときだけ --waive <gate>=<理由>)" >&2
  exit 1
fi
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
echo "OK: installed $dest"
node scripts/build-provenance.mjs status "$dest"
