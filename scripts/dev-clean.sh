#!/bin/bash
# 実機テスト前のクリーン起動。二重起動(S6-12)とポート8299占有を潰してから dev を上げる。
# 使い方: bash scripts/dev-clean.sh [追加のenv...]   例: JIDO_VIRTUAL_MIC="BlackHole 16ch" bash scripts/dev-clean.sh
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

pkill -f "electron-vite" 2>/dev/null
pkill -f "node_modules/electron/dist/Electron.app" 2>/dev/null
for _ in $(seq 1 20); do
  lsof -ti :8299 >/dev/null 2>&1 || break
  sleep 0.5
done
if lsof -ti :8299 >/dev/null 2>&1; then
  echo "error: port 8299 is still in use:" >&2
  lsof -i :8299 >&2
  exit 1
fi
echo "[dev-clean] no stale instance; port 8299 free"
exec npm run dev
