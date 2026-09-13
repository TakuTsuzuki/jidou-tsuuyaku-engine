#!/usr/bin/env bash
# docs/DESIGN-PRINCIPLES.md §2: send the design-lint captures to Codex (gpt-6-astra) and get a list of 違和感.
# Usage: scripts/design-review.sh [out.md]   (captures: test-results/design-lint/*.png, produced by `npm run lint:design`)
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-test-results/design-lint/review-$(date +%Y-%m-%d).md}"
shots=(test-results/design-lint/*.png)
[ ${#shots[@]} -gt 0 ] || { echo "no captures; run npm run lint:design first" >&2; exit 1; }
imgs=(); for s in "${shots[@]}"; do imgs+=(-i "$s"); done
prompt=$(cat <<'P'
あなたは UI/UX の目のよいレビュアー。添付は macOS アプリ「同時通訳くん」(Commercial 版プレビュー)の実画面キャプチャです:
boost-sheet(Boostチケット購入シート)、power-up-sheet(月額500円のパワーアップ)、tip-sheet(投げ銭)、tip-nudge(右下のおねだりカード)、settings-account(設定→アカウント)。
参考にしている設計思想: 一画面一目的、大きな数字は1つ、1行説明、買う瞬間に読ませない、余白は均衡、部品は他画面と揃える。
次の観点で「違和感」だけを列挙してください(褒め言葉・総評は不要): 1 空間(余白の偏り・孤立・詰めすぎ・横長縦長の無駄) 2 階層(主役が一目で分かるか) 3 文字(多すぎ・段落化・硬さ) 4 一貫性(角丸・余白・ボタンが他 surface と揃うか) 5 唐突さ 6 参考との距離(余計なもの)。
出力は Markdown の表だけ。列= surface | 観点(番号) | 何がどう変か(1文) | 直すなら(1文)。断定を避け、確信が低い行は末尾に「?」を付ける。最大15行。日本語。
P
)
codex exec --approve-for-me -s read-only "${imgs[@]}" -o "$out" "$prompt" >/dev/null 2>&1 || codex exec "${imgs[@]}" -o "$out" "$prompt" >/dev/null 2>&1
echo "$out"
