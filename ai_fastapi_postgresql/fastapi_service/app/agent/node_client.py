"""把陪练会话写入 Node 业务后端。

会话与消息的归属权在 Node（那边才有数据库和用户体系），本服务只做
转发，不直接连 PostgreSQL，避免两套写入逻辑分叉。

落库失败一律只记日志、不打断陪练：学习者正说到一半，不该因为一次
写库超时就整个会话报错。
"""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx

from ..config import INTERNAL_API_TOKEN, NODE_API_URL

logger = logging.getLogger(__name__)

TIMEOUT_SECONDS = 15.0


def _headers() -> dict[str, str]:
    headers = {"content-type": "application/json"}
    if INTERNAL_API_TOKEN:
        headers["x-internal-token"] = INTERNAL_API_TOKEN
    return headers


async def fetch_user(token: str) -> dict[str, Any] | None:
    """用学习者的 JWT 换取用户信息；无效 token 返回 None。

    JWT 密钥只存在于 Node，这里靠回调校验，本服务不持有也不解析密钥。
    """
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            response = await client.get(
                f"{NODE_API_URL}/api/v1/auth/me",
                headers={"authorization": f"Bearer {token}"},
            )
    except httpx.HTTPError as error:
        logger.warning("校验 token 时无法连接 Node：%s", error)
        return None

    if response.status_code != 200:
        return None
    return (response.json() or {}).get("user")


async def create_session(
    session_id: str, user_id: str, mode: str, corpus_item_id: str | None
) -> bool:
    return await _post(
        "/api/v1/internal/agent-sessions",
        {"sessionId": session_id, "userId": user_id, "mode": mode, "corpusItemId": corpus_item_id},
    )


async def append_message(
    session_id: str,
    sender: str,
    kind: str,
    content: str | None = None,
    payload: dict[str, Any] | None = None,
) -> bool:
    return await _post(
        f"/api/v1/internal/agent-sessions/{session_id}/messages",
        {"sender": sender, "kind": kind, "content": content, "payload": payload or {}},
    )


async def end_session(session_id: str) -> bool:
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            response = await client.put(
                f"{NODE_API_URL}/api/v1/internal/agent-sessions/{session_id}",
                headers=_headers(),
            )
        if response.status_code >= 400:
            logger.warning("结束会话失败 %s：%s", response.status_code, response.text[:200])
            return False
        return True
    except httpx.HTTPError as error:
        logger.warning("结束会话请求失败：%s", error)
        return False


async def save_practice(
    user_id: str,
    corpus_item_id: str,
    wav_bytes: bytes,
    score: dict[str, Any],
    duration_ms: int,
) -> str | None:
    """把跟读的音频与评分交给 Node 落库，返回练习记录 id。

    走 multipart 是因为音频要一并存进 audio_asset：老师后续标注、
    模型校准都依赖原始录音。
    """
    files = {"audio": ("practice.wav", wav_bytes, "audio/wav")}
    data = {
        "userId": user_id,
        "corpusItemId": corpus_item_id,
        "durationMs": str(duration_ms),
        "score": json.dumps(score, ensure_ascii=False),
    }
    try:
        async with httpx.AsyncClient(timeout=30) as client:
            response = await client.post(
                f"{NODE_API_URL}/api/v1/internal/practice-records",
                headers={"x-internal-token": INTERNAL_API_TOKEN} if INTERNAL_API_TOKEN else {},
                data=data,
                files=files,
            )
        if response.status_code >= 400:
            logger.warning("保存练习记录失败 %s：%s", response.status_code, response.text[:200])
            return None
        return (response.json() or {}).get("practiceRecordId")
    except httpx.HTTPError as error:
        logger.warning("保存练习记录请求失败：%s", error)
        return None


async def _post(path: str, body: dict[str, Any]) -> bool:
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT_SECONDS) as client:
            response = await client.post(
                f"{NODE_API_URL}{path}", headers=_headers(), json=body
            )
        if response.status_code >= 400:
            logger.warning("写入 Node 失败 %s %s：%s", path, response.status_code, response.text[:200])
            return False
        return True
    except httpx.HTTPError as error:
        logger.warning("写入 Node 请求失败 %s：%s", path, error)
        return False
