#!/usr/bin/env bash
# ローカルLLM用llama.cpp+Qwen3 GGUFを準備する(開発者向けCLI)。
# brew版llama.cpp禁止(この端末のbrewはx86_64/Rosetta、Metal非対応)。
# MODEL/MODEL_URLはsrc/main/config.ts localAssetsのqwen3-ggufと対応する。
# シェル単体で実行できるよう値は重複しているため、変更時はconfigと同時更新する。
set -euo pipefail
cd "$(dirname "$0")/.."

LLAMA_DIR="vendor/llama.cpp"
SERVER_BIN="$LLAMA_DIR/build/bin/llama-server"
MODEL="data/models/qwen3-4b-instruct-2507-q4_k_m.gguf"
MODEL_URL="https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/resolve/main/Qwen3-4B-Instruct-2507-Q4_K_M.gguf"

if [ ! -d "$LLAMA_DIR/.git" ]; then
  mkdir -p vendor
  git clone --depth 1 https://github.com/ggml-org/llama.cpp.git "$LLAMA_DIR"
else
  echo "already exists: $LLAMA_DIR"
fi

if [ ! -x "$SERVER_BIN" ]; then
  # -DCMAKE_OSX_ARCHITECTURES=arm64: brewのcmakeがx86_64のためホスト誤判定でx86ビルドになる事故を防ぐ
  # -DLLAMA_OPENSSL=OFF: x86_64版brew OpenSSLを掴んでリンクに失敗するため(HTTPSは不要)
  # -DLLAMA_BUILD_UI=OFF: WebUIアセットのnpm/viteビルドは不要
  cmake -S "$LLAMA_DIR" -B "$LLAMA_DIR/build" \
    -DGGML_METAL=ON \
    -DLLAMA_CURL=OFF \
    -DLLAMA_OPENSSL=OFF \
    -DLLAMA_BUILD_UI=OFF \
    -DCMAKE_OSX_ARCHITECTURES=arm64
  cmake --build "$LLAMA_DIR/build" -j 12 --target llama-server
else
  echo "already exists: $SERVER_BIN"
fi

mkdir -p data/models
if [ -f "$MODEL" ]; then
  echo "already exists: $MODEL"
else
  curl -L --fail --progress-bar -o "$MODEL.part" "$MODEL_URL"
  mv "$MODEL.part" "$MODEL"
  echo "done: $MODEL"
fi
