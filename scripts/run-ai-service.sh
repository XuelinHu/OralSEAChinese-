#!/usr/bin/env bash
# 启动 FastAPI AI 服务（评分 + TTS + ASR + 语音陪练 WS）。
#
# 必须单 worker：会话状态、whisper/piper 模型单例都在进程内存里，
# 多 worker 会导致 /ws/agent 与打分请求落到不同进程而互相看不见。
#
# 用 rc-llm-eval 环境：torch/transformers/av/piper-tts/faster-whisper 都在那里。
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON="${PYTHON:-/home/xuelin/miniconda3/envs/rc-llm-eval/bin/python}"
HOST="${HOST:-0.0.0.0}"
PORT="${PORT:-8022}"

if [[ ! -x "$PYTHON" ]]; then
  echo "找不到 Python 解释器：$PYTHON（可用 PYTHON=... 覆盖）" >&2
  exit 1
fi

cd "$REPO_ROOT/ai_fastapi_postgresql/fastapi_service"

if [[ ! -d "$REPO_ROOT/models/whisper-large-v3-turbo" ]]; then
  echo "提醒：models/ 尚未准备好，语音识别将被跳过。请先执行 scripts/setup-models.sh" >&2
fi

exec "$PYTHON" -m uvicorn app.main:app --host "$HOST" --port "$PORT" --workers 1
