#!/usr/bin/env bash
# Packaging finalizer: the artifact itself is authoritative. A nominal keychain
# identity does not prove electron-builder produced a strict-valid bundle.
set -euo pipefail

app="${1:-}"
entitlements="${2:-build/entitlements.mac.plist}"
if [ -z "$app" ] || [ ! -d "$app" ]; then
  echo 'usage: scripts/finalize-signature.sh /path/to/App.app [entitlements.plist]' >&2
  exit 64
fi

if codesign --verify --deep --strict "$app" >/dev/null 2>&1; then
  echo "  OK   strict-valid実署名を保存: $app"
  exit 0
fi

echo "  WARN strict-invalid現物をad-hoc Hardened Runtimeで再署名: $app"
codesign --force --deep --sign - --options runtime \
  --entitlements "$entitlements" "$app"
codesign --verify --deep --strict "$app"
echo "  OK   ad-hoc再署名後のdeep strict検証: $app"
