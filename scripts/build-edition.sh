#!/usr/bin/env bash
# P-09: source selection is compile-time.  Do not replace this with a
# runtime setting: the Personal bundle must not contain Commercial modules.
set -euo pipefail

cd "$(dirname "$0")/.."

edition="${1:-}"
if [[ "$edition" != 'personal' && "$edition" != 'commercial' ]]; then
  echo 'usage: scripts/build-edition.sh personal|commercial' >&2
  exit 64
fi

export JIDO_EDITION="$edition"
unset JIDO_COMMERCIAL_SANDBOX_ARTIFACT JIDO_COMMERCIAL_LIVE_ARTIFACT

# S63/R27: 配布buildはOWNER端末の実コーパスと実ローカル経路が
# 全scenarioでgreenになるまで開始しない。未設定をsynthetic/SKIPで代替しない。
node scripts/owner-local-corpus-gate.mjs

runtime_config_dir=''
cleanup_runtime_config() {
  if [ -n "$runtime_config_dir" ]; then
    rm -rf -- "$runtime_config_dir"
  fi
}
trap cleanup_runtime_config EXIT

if [ "$edition" = 'commercial' ]; then
  runtime_config_dir=$(mktemp -d "${TMPDIR:-/tmp}/jido-commercial-runtime-config.XXXXXX")
  export JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH="$runtime_config_dir/commercial-runtime-config.v1.json"
  ./node_modules/.bin/tsx scripts/materialize-commercial-runtime-config.ts \
    "--output=$JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH"
else
  unset JIDO_COMMERCIAL_RUNTIME_RESOURCE_PATH
fi

# Materialize only assets used by the current Apple-only release.
node scripts/materialize-speaker-release-assets.mjs
node scripts/materialize-ninjamic-pkg.mjs

# S53/P23: package only the complete required helper set built from these exact
# source/builder bytes. preflight independently rejects omission/mutation/stale lineage.
node scripts/build-required-native-helpers.mjs

if [ "$edition" = 'personal' ]; then
  # Normal Personal builds are local development artifacts. Never let an
  # installed Developer ID identity silently turn this path into a release.
  # The separate artifact factory owns explicit signing and notarization.
  export CSC_IDENTITY_AUTO_DISCOVERY='false'
  node scripts/verify-personal-billing.mjs
fi
npx electron-vite build
npm run preflight:dist -- --edition="$edition"
# AP-124: どのソースのビルドかを配布物へ刻む(install-personal.sh が master を含むかを判定する)
mkdir -p dist
export JIDO_BUILD_PROVENANCE_PATH="dist/build-provenance-$edition.json"
node scripts/build-provenance.mjs write "$JIDO_BUILD_PROVENANCE_PATH" "--edition=$edition"
npx electron-builder --config electron-builder.config.cjs --publish never
# The generated bundle, not nominal identity presence, is authoritative.
# Personal local is re-signed by the finalizer with the owner's stable Developer ID
# identity when present (ad-hoc otherwise; AP-92); Commercial keeps its exact release gate.
app=$(find "dist/$edition" -maxdepth 2 -name '*.app' -print -quit 2>/dev/null || true)
if [ -z "$app" ]; then
  echo "NG: dist/$edition に署名検証対象の.appがありません" >&2
  exit 1
fi
bash scripts/finalize-signature.sh "$app" build/entitlements.mac.plist "$edition"
# S40-1(AP-26): 署名の現物にentitlementが乗っているかを最後に検査する
bash scripts/verify-entitlements.sh "--edition=$edition"
