#!/usr/bin/env bash
# ローカルSTT・話者分離モデルの取得。
# 保存先の単一ソースは src/main/config.ts(localWhisper.modelPath / diarize.modelPath)。
# シェル単体で実行できるようURLは重複しているため、変更時はconfig.tsと同時に更新する。
#
# S30-16: ここで取得したモデルは package.json の extraResources 経由で .app に同梱される
# (自分chのSTTは常にwhisperを通るため必須資産。初回DLにはしない=AP-06/T74)。
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p data/models data/models/speaker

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
