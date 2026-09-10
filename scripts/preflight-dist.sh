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

# P-09: the resource check below is edition-agnostic; the compiled bundle check
# is not. The default deliberately matches `npm run build` = Personal.
edition='personal'
bundle_dir='out'
bundle_only=0
for arg in "$@"; do
  case "$arg" in
    --edition=*) edition="${arg#--edition=}" ;;
    --bundle-dir=*) bundle_dir="${arg#--bundle-dir=}" ;;
    --bundle-only) bundle_only=1 ;;
    *)
      echo "usage: npm run preflight:dist -- [--edition=personal|commercial] [--bundle-dir=out] [--bundle-only]" >&2
      exit 64
      ;;
  esac
done
if [[ "$edition" != 'personal' && "$edition" != 'commercial' ]]; then
  echo "NG: unknown edition: $edition (expected personal or commercial)" >&2
  exit 64
fi

if [ "$bundle_only" -eq 0 ]; then
  if [ "$edition" = 'personal' ]; then
    node scripts/verify-personal-billing.mjs
  fi

  # P23: nmws/nmwr production consumer is a packaged Mach-O, never runtime-compiled source.
  node scripts/check-required-native-helpers.mjs
  node scripts/check-ninjamic-release.mjs

  # The runtime directory is ignored build output, so existence alone cannot
  # distinguish a clean exact build from stale local binaries.
  node scripts/check-whisper-release-assets.mjs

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

# S30-14改: BlackHole(GPL-3.0)は候補には残すが**同梱しない**(ARCHITECTURE §12c)。
# 候補に戻した以上「pkgも置いておこう」が自然に見えるため、頒布物の側を実体で止める。
  if [ -d vendor/drivers ]; then
    gpl_pkgs=$(find vendor/drivers -iname '*blackhole*' 2>/dev/null || true)
    if [ -n "$gpl_pkgs" ]; then
      printf '\n  NG   vendor/drivers にGPLドライバが置かれています(同梱=頒布になります):\n%s\n' "$gpl_pkgs"
      echo '       BlackHoleはユーザー自身が導入する非常口です。配布物からは外してください。'
      missing=1
    fi
  fi

  if [ "$missing" -ne 0 ]; then
    cat <<'MSG'

配布ビルドに必要な資産が足りません。復旧:

  npm run setup:models   # 配布に必要な話者埋め込みモデルを取得
  npm run dev            # vendor/bin のSwiftヘルパーをmtimeリビルド(一度起動すれば生成される)

whisper.cpp は vendor/whisper.cpp を arm64+Metal で自前ビルドする必要があります
(この端末のHomebrewはx86_64/RosettaのためMetal非対応。README「ローカルSTT」参照)。
MSG
    exit 1
  fi
fi

edition_failed=0
for role in main preload renderer; do
  manifest="$bundle_dir/$role/edition-bundle-manifest.json"
  if [ ! -f "$manifest" ]; then
    printf '  NG   %s (edition bundle manifestがありません。先にedition buildを実行してください)\n' "$manifest"
    edition_failed=1
    continue
  fi
  if ! node - "$manifest" "$edition" <<'NODE'
const fs = require('node:fs')
const [manifestPath, edition] = process.argv.slice(2)
try {
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  const commercial = manifest.commercialModuleIds
  if (manifest.edition !== edition || !Array.isArray(commercial)) process.exit(1)
  if (edition === 'personal' && commercial.length !== 0) process.exit(1)
  if (edition === 'commercial' && commercial.length === 0) process.exit(1)
} catch {
  process.exit(1)
}
NODE
  then
    printf '  NG   %s (edition=%s のbundle契約に一致しません)\n' "$manifest" "$edition"
    edition_failed=1
  else
    printf '  OK   %-32s %s\n' "$role bundle manifest" "$edition"
  fi
done

if [ "$edition" = 'personal' ]; then
  forbidden_marker='jido-commercial-edition'
  forbidden_label='commercial code'
else
  forbidden_marker='jido-personal-byok-settings'
  forbidden_label='Personal BYOK settings'
fi
if [ -d "$bundle_dir" ]; then
  matches=$(grep -RIl --exclude='edition-bundle-manifest.json' -- "$forbidden_marker" "$bundle_dir" 2>/dev/null || true)
  if [ -n "$matches" ]; then
    printf '  NG   %s bundle contains forbidden %s:\n%s\n' "$edition" "$forbidden_label" "$matches"
    edition_failed=1
  else
    printf '  OK   %s bundle contains no forbidden %s\n' "$edition" "$forbidden_label"
  fi
fi

if [ "$edition_failed" -ne 0 ]; then
  exit 1
fi

echo
if [ "$bundle_only" -eq 1 ]; then
  echo "OK: $edition edition bundle は検査済みです(bundle-only)"
else
  echo "OK: extraResources の実体と $edition edition bundle は検査済みです"
fi
