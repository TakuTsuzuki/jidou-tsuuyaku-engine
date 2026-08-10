#!/usr/bin/env bash
# ローカルSTT・話者分離・Kokoro資産の開発者向け取得。
# 保存先/サイズの単一ソースはsrc/main/config.ts(localWhisper/diarize/localAssets)。
# シェル単体で実行できるようURLは重複しているため、変更時はconfig.localAssetsと同時更新する。
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/models data/models/speaker data/models/kokoro/voices

fetch() {
  local dest="$1" url="$2"
  if [ -f "$dest" ]; then
    echo "already exists: $dest"
    return 0
  fi
  curl -L --fail --progress-bar -o "$dest.part" "$url"
  mv "$dest.part" "$dest"
  echo "done: $dest"
}

# whisper large-v3-turbo(STT)
fetch data/models/ggml-large-v3-turbo.bin \
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin"

# 3D-Speaker ERes2NetV2(話者埋め込み, R16/S10)。無いと話者分離が常にS?へ自己デグレードする
fetch data/models/speaker/eres2netv2_zh.onnx \
  "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_eres2netv2_sv_zh-cn_16k-common.onnx"

# Kokoro(local TTS)。実行時に選択する3声はconfig.kokoro.voiceから導出される。
# jm_kumo/zm_yunjianはS20-8のサンプル比較用。アプリ内取得フローと同じ集合を保つ。
fetch data/models/kokoro/model.onnx \
  "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx"
fetch data/models/kokoro/tokenizer.json \
  "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/tokenizer.json"
for voice in jf_alpha af_heart zf_xiaoxiao jm_kumo zm_yunjian; do
  fetch "data/models/kokoro/voices/$voice.bin" \
    "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/$voice.bin"
done
