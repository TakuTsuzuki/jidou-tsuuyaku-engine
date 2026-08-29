#!/usr/bin/env bash
# P-09: source selection is compile-time.  Do not replace this with a
# runtime setting: the Personal bundle must not contain Commercial modules.
set -euo pipefail

cd "$(dirname "$0")/.."

# The clean release worktree materializes whisper.cpp only from the exact local
# v1.9.2 source authority; no branch-tip/network fallback is permitted.
node scripts/materialize-whisper-release-assets.mjs
node scripts/materialize-speaker-release-assets.mjs
node scripts/materialize-ninjamic-pkg.mjs

# P23: package only native helpers built from these exact source/builder bytes.
# preflight independently rejects removal, mutation, or stale lineage.
node scripts/build-native-ninjamic-diagnostics.mjs
node scripts/build-native-audio-play.mjs

edition="${1:-}"
if [[ "$edition" != 'personal' && "$edition" != 'commercial' ]]; then
  echo 'usage: scripts/build-edition.sh personal|commercial' >&2
  exit 64
fi

export JIDO_EDITION="$edition"
if [ "$edition" = 'personal' ]; then
  node scripts/verify-personal-billing.mjs
fi
npx electron-vite build
npm run preflight:dist -- --edition="$edition"
npx electron-builder --config electron-builder.config.cjs --publish never
# The generated bundle, not nominal identity presence, is authoritative. Preserve
# any strict-valid real signature; only strict-invalid output receives ad-hoc fallback.
app=$(find "dist/$edition" -maxdepth 2 -name '*.app' -print -quit 2>/dev/null || true)
if [ -z "$app" ]; then
  echo "NG: dist/$edition に署名検証対象の.appがありません" >&2
  exit 1
fi
bash scripts/finalize-signature.sh "$app" build/entitlements.mac.plist
# S40-1(AP-26): 署名の現物にentitlementが乗っているかを最後に検査する
bash scripts/verify-entitlements.sh "--edition=$edition"
