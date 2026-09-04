#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export JIDO_EDITION=personal
export CSC_IDENTITY_AUTO_DISCOVERY=false

node scripts/materialize-whisper-release-assets.mjs
node scripts/materialize-speaker-release-assets.mjs
node scripts/materialize-ninjamic-pkg.mjs
node scripts/build-required-native-helpers.mjs
node scripts/verify-personal-billing.mjs
npx electron-vite build
npm run preflight:dist -- --edition=personal
npx electron-builder --config electron-builder.config.cjs --publish never

app=$(find dist/personal -maxdepth 2 -name '*.app' -print -quit 2>/dev/null || true)
if [ -z "$app" ]; then
  echo 'NG: Personal .app was not produced' >&2
  exit 1
fi
bash scripts/finalize-signature.sh "$app" build/entitlements.mac.plist personal
bash scripts/verify-entitlements.sh --edition=personal
