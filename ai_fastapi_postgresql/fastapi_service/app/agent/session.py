"""陪练会话的内存状态。

会话只在单个 uvicorn worker 内存在（启动脚本强制 --workers 1），
持久化由 Node 侧负责，这里保存的是对话上下文与最近一次评分——
它们每轮都要用到，放数据库反而多一次往返。
"""

from __future__ import annotations

import time
import uuid
from dataclasses import dataclass, field
from typing import Any

from ..config import AGENT_SESSION_TTL_SECONDS

VALID_MODES = ("guided", "free")


@dataclass
class AgentSession:
    id: str
    user_id: str
    mode: str
    corpus: dict[str, Any] | None = None
    messages: list[dict[str, str]] = field(default_factory=list)
    last_score: dict[str, Any] | None = None
    # 本轮会话产生的练习记录，便于结束后回溯与排障。
    practice_record_ids: list[str] = field(default_factory=list)
    rounds: int = 0
    # 问候语只发一次：free 模式连上就打招呼，客户端再发 init 不该重复问候，
    # 否则学习者会听到两遍开场白，会话记录里也会多一条重复消息。
    greeted: bool = False
    created_at: float = field(default_factory=time.time)
    touched_at: float = field(default_factory=time.time)
    ended: bool = False

    def touch(self) -> None:
        self.touched_at = time.time()

    def add(self, role: str, content: str) -> None:
        """追加一条对话历史；content 为空的轮次不记录。"""
        if content and content.strip():
            self.messages.append({"role": role, "content": content.strip()})
        self.touch()

    def history(self, system_prompt: str) -> list[dict[str, str]]:
        return [{"role": "system", "content": system_prompt}, *self.messages]

    @property
    def expired(self) -> bool:
        return time.time() - self.touched_at > AGENT_SESSION_TTL_SECONDS


class SessionRegistry:
    def __init__(self) -> None:
        self._sessions: dict[str, AgentSession] = {}

    def create(self, user_id: str, mode: str, corpus: dict[str, Any] | None) -> AgentSession:
        self.sweep()
        session = AgentSession(
            id=str(uuid.uuid4()),
            user_id=user_id,
            mode=mode if mode in VALID_MODES else "free",
            corpus=corpus,
        )
        self._sessions[session.id] = session
        return session

    def get(self, session_id: str) -> AgentSession | None:
        session = self._sessions.get(session_id)
        if session and session.expired:
            self._sessions.pop(session_id, None)
            return None
        return session

    def drop(self, session_id: str) -> None:
        self._sessions.pop(session_id, None)

    def sweep(self) -> int:
        stale = [key for key, value in self._sessions.items() if value.expired]
        for key in stale:
            self._sessions.pop(key, None)
        return len(stale)

    def stats(self) -> dict[str, int]:
        return {
            "active": sum(1 for s in self._sessions.values() if not s.ended),
            "total": len(self._sessions),
        }


registry = SessionRegistry()
