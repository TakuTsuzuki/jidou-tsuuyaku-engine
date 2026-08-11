#!/usr/bin/env bash
# S30-16(AP-17): パッケージビルド前の実体チェック。
#
# package.json の build.extraResources に宣言した from が実在するかを見る。
# 宣言そのものの正しさ(撤廃資産の残骸・scriptsの絞り込み)は tests/packaging.test.ts が守る。
#
# 実体は .gitignore 対象(ビルド生成物・モデル)なので、クリーンなチェックアウトや
# git worktree には無い。`npm test` でこれを必須にすると環境依存で赤になるため、
# 実体チェックは配布ビルドの直前であるここに置く。
set -euo pipefail
cd "$(dirname "$0")/.."

missing=0
while IFS= read -r p; do
  if [ -e "$p" ]; then
    printf '  OK   %-36s %s\n' "$p" "$(du -sh "$p" 2>/dev/null | cut -f1)"
  else
    printf '  NG   %-36s (見つかりません)\n' "$p"
    missing=1
  fi
done < <(node -e "
  const r = require('./package.json').build.extraResources
  for (const e of r) console.log(e.from)
")

if [ "$missing" -ne 0 ]; then
  cat <<'MSG'

配布ビルドに必要な資産が足りません。復旧:

  npm run setup:models   # data/models(whisper 約1.5GB + 話者埋め込み 約68MB)
  npm run dev            # vendor/bin のSwiftヘルパーをmtimeリビルド(一度起動すれば生成される)

whisper.cpp は vendor/whisper.cpp を arm64+Metal で自前ビルドする必要があります
(この端末のHomebrewはx86_64/RosettaのためMetal非対応。README「ローカルSTT」参照)。
MSG
  exit 1
fi

echo
echo "OK: extraResources の実体はすべて存在します"
