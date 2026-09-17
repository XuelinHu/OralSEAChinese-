#!/usr/bin/env bash
# 复制本项目所需的语音模型到项目 models/ 目录。
#
# 只复制本系统实际用到的三个模型（约 1.8G），不复制完整的 HF 缓存。
# 源目录中的 faster-whisper 与 piper 文件是软链接，必须用 -L 解引用后再复制。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODELS="$ROOT/models"

WHISPER_SRC="/ds2/ComfyUI/models/audio_encoders/openai_whisper-large-v3-turbo"
FASTER_WHISPER_SRC="/ds2/workspace/ai/hf_cache/hub/models--Systran--faster-whisper-base/snapshots"
PIPER_SRC="/ds2/ComfyUI/models/tts/piper"

mkdir -p "$MODELS" "$MODELS/tts_cache"

echo "==> 复制 whisper-large-v3-turbo (transformers)"
cp -rL "$WHISPER_SRC" "$MODELS/whisper-large-v3-turbo"

echo "==> 复制 faster-whisper-base (CTranslate2)"
mkdir -p "$MODELS/faster-whisper-base"
cp -rL "$FASTER_WHISPER_SRC"/*/. "$MODELS/faster-whisper-base/"

echo "==> 复制 piper zh_CN-huayan-medium"
mkdir -p "$MODELS/piper-zh_CN-huayan-medium"
cp -L "$PIPER_SRC/zh_CN-huayan-medium.onnx" \
      "$PIPER_SRC/zh_CN-huayan-medium.onnx.json" \
      "$MODELS/piper-zh_CN-huayan-medium/"

echo "==> 校验"
fail=0
check() {
  if [ -s "$1" ]; then
    printf '  ok   %s (%s)\n' "$1" "$(du -h "$1" | cut -f1)"
  else
    printf '  FAIL %s 缺失或为空\n' "$1"
    fail=1
  fi
}
check "$MODELS/whisper-large-v3-turbo/model.safetensors"
check "$MODELS/whisper-large-v3-turbo/preprocessor_config.json"
check "$MODELS/faster-whisper-base/model.bin"
check "$MODELS/piper-zh_CN-huayan-medium/zh_CN-huayan-medium.onnx"
check "$MODELS/piper-zh_CN-huayan-medium/zh_CN-huayan-medium.onnx.json"

if [ "$fail" -ne 0 ]; then
  echo "模型复制未通过校验" >&2
  exit 1
fi

echo
du -sh "$MODELS"/*/
echo "模型已就绪：$MODELS"
