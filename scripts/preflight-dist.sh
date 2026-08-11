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

# 出力するサイズは「実際に同梱される量」であること。ディレクトリ全体のサイズを出すと
# filter で絞ってあっても巨大な数字が見え、「絞り込みが効いていない」と誤読される
# (S30-16 の 343MB→120KB を直した当人が誤読しかけた)。
missing=0
while IFS=$'\t' read -r p filter; do
  if [ ! -e "$p" ]; then
    printf '  NG   %-32s (見つかりません)\n' "$p"
    missing=1
    continue
  fi
  if [ -z "$filter" ]; then
    printf '  OK   %-32s %s\n' "$p" "$(du -sh "$p" 2>/dev/null | cut -f1)"
    continue
  fi
  # filter付き: 許可パターンに一致するものだけを数える(先頭が ! の除外指定は対象外として無視)
  size=$(
    IFS=','
    # shellcheck disable=SC2086
    set -- $filter
    for pat; do
      # 除外指定(!…)と全許可(**/*)は「絞り込み」ではないので数えない。
      # case を使うとパターンの ) が $( ) の終端と誤認されるため [[ ]] で書く
      [[ "$pat" == '!'* ]] && continue
      [[ "$pat" == '**/*' ]] && continue
      find "$p" -maxdepth 1 -name "$pat" -print0 2>/dev/null
    done | xargs -0 du -ch 2>/dev/null | tail -1 | cut -f1
  )
  printf '  OK   %-32s %s (同梱分。ディレクトリ全体は %s / filter: %s)\n' \
    "$p" "${size:-?}" "$(du -sh "$p" 2>/dev/null | cut -f1)" "$filter"
done < <(node -e "
  const r = require('./package.json').build.extraResources
  for (const e of r) console.log(e.from + '\t' + (e.filter ? e.filter.join(',') : ''))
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
