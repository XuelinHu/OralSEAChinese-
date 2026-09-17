"""AI 服务的运行时配置。

模型权重统一放在仓库根的 models/ 目录（由 scripts/setup-models.sh 准备），
不随代码提交；缺失时相关能力自行降级而不是让进程起不来。
"""

import os
from pathlib import Path

# app/config.py -> app -> fastapi_service -> ai_fastapi_postgresql -> 仓库根
REPO_ROOT = Path(__file__).resolve().parents[3]

MODELS_DIR = Path(os.getenv("MODELS_DIR") or REPO_ROOT / "models")

WHISPER_MODEL_DIR = Path(
    os.getenv("WHISPER_MODEL_DIR") or MODELS_DIR / "whisper-large-v3-turbo"
)
FASTER_WHISPER_MODEL_DIR = Path(
    os.getenv("FASTER_WHISPER_MODEL_DIR") or MODELS_DIR / "faster-whisper-base"
)
PIPER_MODEL_DIR = Path(
    os.getenv("PIPER_MODEL_DIR") or MODELS_DIR / "piper-zh_CN-huayan-medium"
)

# 合成结果按内容 hash 落盘缓存，重复的标准音频请求不再占用 CPU。
TTS_CACHE_DIR = Path(os.getenv("TTS_CACHE_DIR") or MODELS_DIR / "tts_cache")

# ASR 引擎：whisper（transformers，精度更高、显存占用更大）
#         | faster-whisper（CTranslate2，低显存降级）
ASR_ENGINE = os.getenv("ASR_ENGINE", "whisper").strip().lower()

# TTS 引擎：piper（本地）| edge（在线，失败自动回退 piper）
TTS_ENGINE = os.getenv("TTS_ENGINE", "piper").strip().lower()

# 显存被别的服务占满时 ASR 会降级到 CPU（base 模型 int8，一句一秒级）。
# 显存通常只是被临时占着，所以降级后每隔这么久重试一次升回 GPU，
# 免得服务在没人察觉的情况下一直跑在慢路径上。设为 0 表示不重试。
ASR_UPGRADE_RETRY_SECONDS = float(os.getenv("ASR_UPGRADE_RETRY_SECONDS", "600"))

OLLAMA_URL = os.getenv("OLLAMA_URL", "http://127.0.0.1:11434")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "qwen3:14b")
OLLAMA_NUM_CTX = int(os.getenv("OLLAMA_NUM_CTX", "4096"))
# 超时要按"最坏情况是一次冷加载"来定：实测 qwen3:14b 从磁盘加载到能出字要 ~46s
# （机器上还有别的服务在抢显存，模型会被挤掉，keep_alive 也保不住），
# 再加上生成时间，120s 会在冷启动那轮直接超时，学习者看到的是"老师无法回复"。
OLLAMA_TIMEOUT_SECONDS = float(os.getenv("OLLAMA_TIMEOUT_SECONDS", "240"))

# 浏览器录音统一归一化成 16kHz 单声道 16-bit PCM —— 既喂给打分器，
# 也喂给 whisper（whisper 内部亦按 16k 处理）。
ASR_SAMPLE_RATE = 16000
PIPER_SAMPLE_RATE = 22050

# Node 业务后端的内部接口地址与令牌（用于把陪练会话落库）。
NODE_API_URL = os.getenv("NODE_API_URL", "http://127.0.0.1:8021")
INTERNAL_API_TOKEN = os.getenv("INTERNAL_API_TOKEN", "")

# 单条语音上限，超过则截断，避免一次请求长时间占住 GPU。
MAX_UTTERANCE_SECONDS = float(os.getenv("MAX_UTTERANCE_SECONDS", "30"))

# 会话在内存中的存活时间，超时后在下次访问时回收。
AGENT_SESSION_TTL_SECONDS = float(os.getenv("AGENT_SESSION_TTL_SECONDS", "2700"))
