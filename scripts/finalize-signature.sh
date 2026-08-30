#!/usr/bin/env bash
# Packaging finalizer: the artifact itself is authoritative. A nominal keychain
# identity does not prove electron-builder produced a strict-valid bundle.
set -euo pipefail

app="${1:-}"
entitlements="${2:-build/entitlements.mac.plist}"
edition="${3:-personal}"
if [ -z "$app" ] || [ ! -d "$app" ]; then
  echo 'usage: scripts/finalize-signature.sh /path/to/App.app [entitlements.plist] [personal|commercial]' >&2
  exit 64
fi
if [ "$edition" != 'personal' ] && [ "$edition" != 'commercial' ]; then
  echo "NG: unknown edition: $edition" >&2
  exit 64
fi

if [ "$edition" = 'commercial' ]; then
  expected_team="${JIDO_EXPECTED_TEAM_ID:-}"
  if [ -z "$expected_team" ]; then
    echo 'NG: Commercial finalizer requires JIDO_EXPECTED_TEAM_ID' >&2
    exit 1
  fi
  if ! printf '%s\n' "$expected_team" | grep -Eq '^[A-Za-z0-9]{10}$'; then
    echo 'NG: expected Commercial Team ID must be exactly 10 alphanumeric characters' >&2
    exit 1
  fi
  if ! codesign --verify --deep --strict "$app" >/dev/null 2>&1; then
    echo 'NG: Commercial app is not deep/strict valid; ad-hoc fallback is forbidden' >&2
    exit 1
  fi
  details=$(codesign -dvvv "$app" 2>&1)
  requirement=$(codesign -d -r- "$app" 2>&1)
  normalized_requirement=$(printf '%s\n' "$requirement" | tr -d '"')
  if printf '%s\n' "$details" | grep -Fqx 'Signature=adhoc'; then
    echo 'NG: Commercial app has Signature=adhoc' >&2
    exit 1
  fi
  if ! printf '%s\n' "$details" | grep -Fqx "TeamIdentifier=$expected_team"; then
    echo 'NG: Commercial app TeamIdentifier does not match expected Team ID' >&2
    exit 1
  fi
  if ! printf '%s\n' "$details" | grep -Fq '(runtime)'; then
    echo 'NG: Commercial app does not have Hardened Runtime flag' >&2
    exit 1
  fi
  timestamp=$(printf '%s\n' "$details" | sed -n 's/^Timestamp=//p' | head -n 1)
  if [ -z "$timestamp" ] || [ "$timestamp" = 'none' ]; then
    echo 'NG: Commercial app does not have a secure timestamp' >&2
    exit 1
  fi
  if ! printf '%s\n' "$requirement" | grep -Fq 'identifier "com.takutsuzuki.jido-tsuyaku-kun"' ||
    ! printf '%s\n' "$requirement" | grep -Fq 'anchor apple generic' ||
    ! printf '%s\n' "$requirement" | grep -Fq 'certificate leaf[field.1.2.840.113635.100.6.1.13]' ||
    ! printf '%s\n' "$normalized_requirement" | grep -Fq "certificate leaf[subject.OU] = $expected_team"; then
    echo 'NG: Commercial app designated requirement is not exact Developer ID Application/Team' >&2
    exit 1
  fi
  echo "  OK   Commercial deep strict + Developer ID requirement/Team/runtime/timestamp: $app"
  exit 0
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
