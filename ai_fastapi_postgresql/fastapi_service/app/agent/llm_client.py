"""调用本地 ollama 上的 qwen3:14b 生成老师回复。

流式是为了让首字尽快到达（浏览器端先出文字再出语音），同时把
qwen3 的思考模式关掉——"think": false 能省掉一大段推理 token，
陪练场景要的是快，不是让模型慢慢想。
"""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator

import httpx

from ..config import (
    OLLAMA_MODEL,
    OLLAMA_NUM_CTX,
    OLLAMA_TIMEOUT_SECONDS,
    OLLAMA_URL,
)

logger = logging.getLogger(__name__)

# 送进模型的历史轮数（user+assistant 各算一条），再多对陪练没有增益，
# 反而拖慢首字延迟、挤占 num_ctx。
HISTORY_LIMIT = 12

# 老师一次回复的长度上限，防止模型跑偏成长篇大论。
NUM_PREDICT = 220


class LlmError(RuntimeError):
    """ollama 不可用或返回异常。"""


def _options() -> dict[str, object]:
    return {
        "num_ctx": OLLAMA_NUM_CTX,
        "num_predict": NUM_PREDICT,
        "temperature": 0.7,
        "top_p": 0.9,
        "repeat_penalty": 1.1,
    }


def _payload(messages: list[dict[str, str]], stream: bool) -> dict[str, object]:
    return {
        "model": OLLAMA_MODEL,
        "messages": messages,
        "stream": stream,
        "think": False,  # qwen3 关闭思考链
        "keep_alive": "30m",  # 陪练期间常驻，避免每轮重新加载 10G 权重
        "options": _options(),
    }


async def stream_reply(messages: list[dict[str, str]]) -> AsyncIterator[str]:
    """流式产出老师回复的增量文本片段。"""
    trimmed = _trim(messages)
    try:
        async with httpx.AsyncClient(timeout=OLLAMA_TIMEOUT_SECONDS) as client:
            async with client.stream(
                "POST", f"{OLLAMA_URL}/api/chat", json=_payload(trimmed, stream=True)
            ) as response:
                if response.status_code >= 400:
                    detail = (await response.aread()).decode("utf-8", "replace")
                    raise LlmError(f"ollama 返回 {response.status_code}：{detail[:200]}")

                async for line in response.aiter_lines():
                    if not line.strip():
                        continue
                    try:
                        chunk = json.loads(line)
                    except json.JSONDecodeError:
                        continue
                    if chunk.get("error"):
                        raise LlmError(str(chunk["error"]))
                    piece = (chunk.get("message") or {}).get("content") or ""
                    if piece:
                        yield piece
                    if chunk.get("done"):
                        break
    except httpx.HTTPError as error:
        raise LlmError(f"无法连接 ollama（{OLLAMA_URL}）：{error}") from error


async def complete(messages: list[dict[str, str]]) -> str:
    """一次性拿到完整回复。"""
    chunks = [piece async for piece in stream_reply(messages)]
    text = "".join(chunks).strip()
    if not text:
        raise LlmError("模型没有返回内容")
    return text


async def warm_up() -> bool:
    """预热模型，把首次加载的几十秒挪到服务启动阶段。"""
    try:
        async with httpx.AsyncClient(timeout=OLLAMA_TIMEOUT_SECONDS) as client:
            response = await client.post(
                f"{OLLAMA_URL}/api/chat",
                json=_payload([{"role": "user", "content": "你好"}], stream=False)
                | {"options": _options() | {"num_predict": 4}},
            )
            response.raise_for_status()
        logger.info("ollama 预热完成：%s (num_ctx=%s)", OLLAMA_MODEL, OLLAMA_NUM_CTX)
        return True
    except Exception as error:  # noqa: BLE001 - 预热失败不影响服务启动
        logger.warning("ollama 预热失败：%s", error)
        return False


async def status() -> dict[str, object]:
    """报告 ollama 可达性、模型是否已加载及其上下文长度。"""
    info: dict[str, object] = {
        "url": OLLAMA_URL,
        "model": OLLAMA_MODEL,
        "num_ctx": OLLAMA_NUM_CTX,
        "reachable": False,
        "loaded": False,
        "size_vram": None,
        "context_length": None,
    }
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.get(f"{OLLAMA_URL}/api/ps")
            response.raise_for_status()
            info["reachable"] = True
            for model in response.json().get("models", []):
                if model.get("name") == OLLAMA_MODEL:
                    info["loaded"] = True
                    info["size_vram"] = model.get("size_vram")
                    info["context_length"] = model.get("context_length")
                    break
    except Exception as error:  # noqa: BLE001 - 状态查询失败本身就是信息
        info["error"] = str(error)
    return info


def _trim(messages: list[dict[str, str]]) -> list[dict[str, str]]:
    """保留 system 提示 + 最近若干轮对话。"""
    if len(messages) <= HISTORY_LIMIT + 1:
        return messages
    system = [m for m in messages if m.get("role") == "system"]
    rest = [m for m in messages if m.get("role") != "system"]
    return system + rest[-HISTORY_LIMIT:]
