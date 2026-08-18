#!/usr/bin/env bash
# P-09: source selection is compile-time.  Do not replace this with a
# runtime setting: the Personal bundle must not contain Commercial modules.
set -euo pipefail

edition="${1:-}"
if [[ "$edition" != 'personal' && "$edition" != 'commercial' ]]; then
  echo 'usage: scripts/build-edition.sh personal|commercial' >&2
  exit 64
fi

export JIDO_EDITION="$edition"
npx electron-vite build
npm run preflight:dist -- --edition="$edition"
npx electron-builder --config electron-builder.config.cjs --publish never
