#!/usr/bin/env bash
# ローカルSTT用whisperモデルの取得(config.localWhisper.modelPathと対応)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/models
MODEL=data/models/ggml-large-v3-turbo.bin
if [ -f "$MODEL" ]; then
  echo "already exists: $MODEL"
  exit 0
fi
curl -L --fail --progress-bar -o "$MODEL.part" \
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin"
mv "$MODEL.part" "$MODEL"
echo "done: $MODEL"
