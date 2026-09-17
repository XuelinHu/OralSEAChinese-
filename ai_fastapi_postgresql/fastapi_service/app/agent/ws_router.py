"""语音陪练的 WebSocket 端点。

协议（文本帧 JSON + base64 音频，避免二进制/文本帧混用带来的分支）：

客户端 → 服务端
  {"type":"init",  "corpus": {...}}           guided 模式必须带，用于取跟读内容
  {"type":"audio_utterance", "data": "<b64>", "mimeType":"audio/webm"}
  {"type":"text",  "text": "..."}             打字兜底，不走 ASR
  {"type":"end_session"}

服务端 → 客户端
  {"type":"ready",         "sessionId", "mode", "userId"}      连接建立（尚无问候语）
  {"type":"status",        "stage": "listening"|"thinking"|"scoring"|"speaking"}
  {"type":"transcript",    "text", "backend"}
  {"type":"score",         "score": {...}}                     guided 模式每次跟读后
  {"type":"teacher_text",  "text", "greeting"?}
  {"type":"teacher_chunk", "text"}                             流式增量，前端可边收边显示
  {"type":"teacher_audio", "text", "audio", "sampleRate", "error"}
  {"type":"error",         "message", "fatal"}
  {"type":"end"}

问候语统一走 teacher_text/teacher_audio（带 "greeting": true）：
free 模式连上即发；guided 模式在收到 init 之后发，这样问候语里能带上
具体要跟读的那句话。

所有阻塞调用（whisper / 打分 / piper / PyAV）都走 asyncio.to_thread：
uvicorn 单 worker 下，事件循环一旦被占住，同一个进程里的 /health 和
其他会话都会一起卡死。
"""

from __future__ import annotations

import asyncio
import base64
import binascii
import json
import logging
from typing import Any

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from ..audio_io import AudioDecodeError, duration_ms_of, pcm_to_wav, wav_to_pcm
from ..config import ASR_SAMPLE_RATE, PIPER_SAMPLE_RATE
from ..pronunciation_model import evaluate_audio_baseline
from . import asr, llm_client, node_client, prompts, vad
from .session import AgentSession, registry
from .tts import TtsError
from .tts import synthesize as tts_synthesize

logger = logging.getLogger(__name__)

router = APIRouter()

# 客户端把整段 utterance 切成 base64 发过来，限制单帧大小防止内存被撑爆。
MAX_FRAME_BYTES = 8 * 1024 * 1024
CLOSE_UNAUTHORIZED = 4001
CLOSE_BAD_MESSAGE = 4002


@router.websocket("/ws/agent")
async def agent_socket(websocket: WebSocket) -> None:
    token = websocket.query_params.get("token") or ""
    mode = websocket.query_params.get("mode") or "free"

    await websocket.accept()

    user = await node_client.fetch_user(token)
    if not user:
        await _close(websocket, CLOSE_UNAUTHORIZED, "登录状态无效，请重新登录")
        return

    session = registry.create(user_id=user["id"], mode=mode, corpus=None)
    await node_client.create_session(session.id, user["id"], session.mode, None)

    try:
        await _send(
            websocket,
            {
                "type": "ready",
                "sessionId": session.id,
                "mode": session.mode,
                "userId": user["id"],
            },
        )
        # 自由对话没有 init，连上就打招呼；跟读模式要等 init 拿到跟读内容，
        # 才能说"这一句是……"，否则问候语会误导学习者。
        if session.mode == "free":
            await _greet(websocket, session)
        await _run_loop(websocket, session)
    except WebSocketDisconnect:
        logger.info("陪练连接断开 session=%s", session.id)
    except Exception:  # noqa: BLE001 - 兜底记录，避免异常静默丢失
        logger.exception("陪练会话异常 session=%s", session.id)
    finally:
        session.ended = True
        registry.drop(session.id)
        await node_client.end_session(session.id)


async def _run_loop(websocket: WebSocket, session: AgentSession) -> None:
    while True:
        try:
            raw = await websocket.receive_text()
        except WebSocketDisconnect:
            # 客户端正常关页面/断网：这是预期路径，不该记成异常。
            raise
        except RuntimeError:
            # starlette 在连接已被对端关掉后再 receive 会抛 RuntimeError，
            # 语义同样是"断了"，转成 WebSocketDisconnect 让上层按正常断开处理。
            raise WebSocketDisconnect(code=1006) from None
        if len(raw) > MAX_FRAME_BYTES:
            await _send(websocket, {"type": "error", "message": "音频数据过大", "fatal": False})
            continue

        try:
            message = json.loads(raw)
        except json.JSONDecodeError:
            await _send(websocket, {"type": "error", "message": "消息不是合法 JSON", "fatal": False})
            continue

        kind = message.get("type")
        if kind == "init":
            await _handle_init(websocket, session, message)
        elif kind == "audio_utterance":
            await _handle_audio(websocket, session, message)
        elif kind == "text":
            await _handle_text(websocket, session, message)
        elif kind == "end_session":
            await _send(websocket, {"type": "end", "sessionId": session.id})
            return
        else:
            await _send(
                websocket,
                {"type": "error", "message": f"未知消息类型：{kind}", "fatal": False},
            )


# ------------------------------------------------------------------ 处理器


async def _handle_init(websocket: WebSocket, session: AgentSession, message: dict[str, Any]) -> None:
    corpus = message.get("corpus")
    if isinstance(corpus, dict) and corpus.get("hanzi"):
        session.corpus = corpus
        # Node 侧按 id 幂等 upsert，这里补上 corpus_item_id 即可。
        await node_client.create_session(
            session.id, session.user_id, session.mode, corpus.get("id")
        )

    # free 模式在连接时已经问候过了；init 只用来补跟读内容，不能再问候一遍。
    if not session.greeted:
        await _greet(websocket, session)


async def _greet(websocket: WebSocket, session: AgentSession) -> None:
    """发问候语：先出文字，再出语音，最后把状态切回 listening。"""
    if session.greeted:
        return
    session.greeted = True
    greeting = prompts.greeting(session.mode, session.corpus)
    session.add("assistant", greeting)
    await node_client.append_message(session.id, "teacher", "text", greeting)

    await _send(
        websocket,
        {
            "type": "teacher_text",
            "text": greeting,
            "greeting": True,
        },
    )
    await _send(websocket, {"type": "status", "stage": "speaking"})
    audio, error = await _speak(greeting)
    await _send(
        websocket,
        {
            "type": "teacher_audio",
            "text": greeting,
            "audio": audio,
            "sampleRate": PIPER_SAMPLE_RATE,
            "error": error,
            "greeting": True,
        },
    )
    await _send(websocket, {"type": "status", "stage": "listening"})


async def _handle_audio(websocket: WebSocket, session: AgentSession, message: dict[str, Any]) -> None:
    payload = message.get("data") or ""
    try:
        raw = base64.b64decode(payload, validate=True)
    except (binascii.Error, ValueError):
        await _send(websocket, {"type": "error", "message": "音频 base64 解码失败", "fatal": False})
        return

    await _send(websocket, {"type": "status", "stage": "thinking"})
    await node_client.append_message(
        session.id, "learner", "audio", None, {"bytes": len(raw), "mimeType": message.get("mimeType")}
    )

    try:
        pcm = await asyncio.to_thread(_decode_utterance, raw)
    except AudioDecodeError as error:
        await _send(websocket, {"type": "error", "message": f"音频无法识别：{error}", "fatal": False})
        await _send(websocket, {"type": "status", "stage": "listening"})
        return

    speech = await asyncio.to_thread(vad.prepare, pcm, ASR_SAMPLE_RATE)
    if not speech:
        await _send(
            websocket,
            {"type": "error", "message": "没有听到声音，请靠近麦克风再说一次", "fatal": False},
        )
        await _send(websocket, {"type": "status", "stage": "listening"})
        return

    try:
        result = await asyncio.to_thread(asr.transcribe_pcm, speech)
    except asr.AsrError as error:
        await _send(websocket, {"type": "error", "message": f"语音识别不可用：{error}", "fatal": False})
        await _send(websocket, {"type": "status", "stage": "listening"})
        return

    text = str(result.get("text") or "").strip()
    if not text:
        await _send(
            websocket,
            {"type": "error", "message": "没听清，请再说一遍", "fatal": False},
        )
        await _send(websocket, {"type": "status", "stage": "listening"})
        return

    await _send(websocket, {"type": "transcript", "text": text, "backend": result.get("backend")})
    await node_client.append_message(session.id, "learner", "text", text)
    session.add("user", text)

    score = await _score_if_guided(websocket, session, speech)
    await _respond(websocket, session, score)


async def _handle_text(websocket: WebSocket, session: AgentSession, message: dict[str, Any]) -> None:
    text = str(message.get("text") or "").strip()
    if not text:
        return
    await _send(websocket, {"type": "transcript", "text": text, "backend": "typed"})
    await node_client.append_message(session.id, "learner", "text", text)
    session.add("user", text)
    # 打字输入没有音频，无法评分；guided 模式下退化成纯对话。
    await _respond(websocket, session, None)


async def _score_if_guided(
    websocket: WebSocket, session: AgentSession, speech_pcm: bytes
) -> dict[str, Any] | None:
    """guided 模式下对本次跟读打分，作为纠音依据。"""
    corpus = session.corpus
    if session.mode != "guided" or not corpus:
        return None

    await _send(websocket, {"type": "status", "stage": "scoring"})
    try:
        response = await asyncio.to_thread(
            evaluate_audio_baseline,
            audio_content=pcm_to_wav(speech_pcm, ASR_SAMPLE_RATE),
            corpus_type=corpus.get("type") or "sentence",
            hanzi=corpus.get("hanzi") or "",
            pinyin=corpus.get("pinyin") or "",
        )
    except Exception as error:  # noqa: BLE001 - 打分失败不该中断对话
        logger.warning("跟读打分失败：%s", error)
        await _send(websocket, {"type": "error", "message": "评分服务暂时不可用", "fatal": False})
        return None

    score = response.model_dump() if hasattr(response, "model_dump") else dict(response)
    session.last_score = score
    session.rounds += 1

    # 落库成正式练习记录，让陪练跟读同样进入练习历史与标注队列。
    corpus_id = corpus.get("id")
    if corpus_id:
        record_id = await node_client.save_practice(
            user_id=session.user_id,
            corpus_item_id=corpus_id,
            wav_bytes=pcm_to_wav(speech_pcm, ASR_SAMPLE_RATE),
            score=score,
            duration_ms=duration_ms_of(speech_pcm, ASR_SAMPLE_RATE),
        )
        if record_id:
            score["practice_record_id"] = record_id
            session.practice_record_ids.append(record_id)

    await _send(websocket, {"type": "score", "score": score})
    await node_client.append_message(
        session.id,
        "system",
        "score",
        None,
        {
            "overallScore": score.get("overall_score"),
            "accuracyScore": score.get("accuracy_score"),
            "fluencyScore": score.get("fluency_score"),
            "toneScore": score.get("tone_score"),
            "syllableAnalysis": score.get("syllable_analysis"),
            "practiceRecordId": score.get("practice_record_id"),
        },
    )
    return score


async def _respond(websocket: WebSocket, session: AgentSession, score: dict[str, Any] | None) -> None:
    """生成老师回复并合成语音。"""
    system_prompt = prompts.build_system_prompt(session.mode, session.corpus, score)
    messages = session.history(system_prompt)

    await _send(websocket, {"type": "status", "stage": "thinking"})
    try:
        chunks: list[str] = []
        async for piece in llm_client.stream_reply(messages):
            chunks.append(piece)
            await _send(websocket, {"type": "teacher_chunk", "text": piece})
        reply = prompts.sanitize_reply("".join(chunks))
    except llm_client.LlmError as error:
        await _send(websocket, {"type": "error", "message": f"老师暂时无法回复：{error}", "fatal": False})
        await _send(websocket, {"type": "status", "stage": "listening"})
        return

    if not reply:
        await _send(websocket, {"type": "error", "message": "老师没有生成内容", "fatal": False})
        await _send(websocket, {"type": "status", "stage": "listening"})
        return

    session.add("assistant", reply)
    await _send(websocket, {"type": "teacher_text", "text": reply})
    await node_client.append_message(session.id, "teacher", "text", reply)

    await _send(websocket, {"type": "status", "stage": "speaking"})
    audio, error = await _speak(reply)
    await _send(
        websocket,
        {
            "type": "teacher_audio",
            "text": reply,
            "audio": audio,
            "sampleRate": PIPER_SAMPLE_RATE,
            "error": error,
        },
    )
    await _send(websocket, {"type": "status", "stage": "listening"})


# ------------------------------------------------------------------ 工具


def _decode_utterance(raw: bytes) -> bytes:
    """把上传的音频容器解成 16kHz 单声道 PCM。

    wav 直接读；webm/opus、mp4/aac 交给 PyAV。客户端已按句切好，
    所以这里不做分片重组。
    """
    from ..audio_io import decode_to_pcm

    if raw[:4] == b"RIFF":
        pcm, rate, channels, _ = wav_to_pcm(raw)
        if rate == ASR_SAMPLE_RATE and channels == 1:
            return pcm
    pcm, _rate = decode_to_pcm(raw, ASR_SAMPLE_RATE)
    return pcm


async def _speak(text: str) -> tuple[str | None, str | None]:
    """合成语音并返回 base64；失败时返回 (None, 错误信息)。"""
    try:
        wav_bytes, _engine, _rate, _hit = await asyncio.to_thread(tts_synthesize, text)
    except TtsError as error:
        logger.warning("老师语音合成失败：%s", error)
        return None, str(error)
    return base64.b64encode(wav_bytes).decode("ascii"), None


async def _send(websocket: WebSocket, payload: dict[str, Any]) -> None:
    if websocket.client_state is not WebSocketState.CONNECTED:
        return
    try:
        await websocket.send_text(json.dumps(payload, ensure_ascii=False))
    except (WebSocketDisconnect, RuntimeError):
        pass


async def _close(websocket: WebSocket, code: int, reason: str) -> None:
    await _send(websocket, {"type": "error", "message": reason, "fatal": True})
    try:
        await websocket.close(code=code, reason=reason)
    except RuntimeError:
        pass
