"""标准发音与陪练语音的合成。

默认走本地 Piper（CPU，22050Hz），保证离线可用；需要更自然的音色时可
切到 edge-tts，一旦在线合成失败自动回退 Piper，不把错误抛给学习者。

合成按 (engine, text) 的 sha256 落盘缓存，并再叠一层小容量内存 LRU：
陪练里"你好""再来一次"这类短句重复率很高，缓存能把响应压到毫秒级。
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import threading
from collections import OrderedDict

from ..audio_io import pcm_to_wav
from ..config import PIPER_MODEL_DIR, PIPER_SAMPLE_RATE, TTS_CACHE_DIR, TTS_ENGINE

logger = logging.getLogger(__name__)

MEMORY_CACHE_SIZE = 64
MAX_TEXT_LENGTH = 300

_voice = None
_voice_lock = threading.Lock()
_memory_cache: "OrderedDict[str, bytes]" = OrderedDict()
_memory_lock = threading.Lock()


class TtsError(RuntimeError):
    """合成失败，且没有可用的回退引擎。"""


def _cache_key(text: str, engine: str) -> str:
    return hashlib.sha256(f"{engine}\x00{text}".encode("utf-8")).hexdigest()


def _load_voice():
    """懒加载 Piper 音色；onnxruntime 会话较慢，进程内只建一次。"""
    global _voice
    if _voice is not None:
        return _voice
    with _voice_lock:
        if _voice is not None:
            return _voice

        from piper import PiperVoice

        model_path = PIPER_MODEL_DIR / "zh_CN-huayan-medium.onnx"
        if not model_path.exists():
            raise TtsError(
                f"未找到 Piper 模型 {model_path}；请先执行 scripts/setup-models.sh"
            )
        # 多线程（asyncio.to_thread）可能并发首次调用，这里在锁内完成加载。
        _voice = PiperVoice.load(str(model_path))
        logger.info("Piper 音色已加载：%s", model_path.name)
        return _voice


def _synthesize_piper(text: str) -> bytes:
    voice = _load_voice()
    # 不用 voice.synthesize(text, wav_file) 的文件 API：它写出的 WAV 头
    # 缺少声道数，wave 模块会拒绝读取。这里自己拼 PCM 再打包。
    pcm = b"".join(chunk.audio_int16_bytes for chunk in voice.synthesize(text))
    if not pcm:
        raise TtsError("Piper 未产生音频数据")
    return pcm_to_wav(pcm, PIPER_SAMPLE_RATE, channels=1, sample_width=2)


def _synthesize_edge(text: str) -> bytes:
    import edge_tts

    async def run() -> bytes:
        communicate = edge_tts.Communicate(text, "zh-CN-XiaoxiaoNeural")
        chunks = bytearray()
        # edge-tts 输出 mp3，交给 PyAV 统一转成 16-bit PCM WAV。
        async for message in communicate.stream():
            if message["type"] == "audio":
                chunks.extend(message["data"])
        return bytes(chunks)

    mp3 = asyncio.run(run()) if not _has_running_loop() else _run_in_new_loop(run())
    if not mp3:
        raise TtsError("edge-tts 未返回音频")

    from ..audio_io import decode_to_pcm

    pcm, rate = decode_to_pcm(mp3, PIPER_SAMPLE_RATE)
    return pcm_to_wav(pcm, rate)


def _has_running_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


def _run_in_new_loop(coro_factory) -> bytes:
    """在独立线程里跑一个新事件循环，避免在已有循环的线程中调用 asyncio.run。"""
    result: list[bytes] = []
    error: list[BaseException] = []

    def worker() -> None:
        try:
            result.append(asyncio.run(coro_factory()))
        except BaseException as exc:  # noqa: BLE001 - 原样带回调用线程重抛
            error.append(exc)

    thread = threading.Thread(target=worker)
    thread.start()
    thread.join()
    if error:
        raise error[0]
    return result[0]


def synthesize(text: str, engine: str | None = None) -> tuple[bytes, str, int, bool]:
    """合成语音，返回 (wav_bytes, engine, sample_rate, cache_hit)。

    同步阻塞（Piper 是 CPU 推理），调用方需放进线程池。
    """
    cleaned = (text or "").strip()
    if not cleaned:
        raise TtsError("待合成文本为空")
    if len(cleaned) > MAX_TEXT_LENGTH:
        cleaned = cleaned[:MAX_TEXT_LENGTH]

    preferred = (engine or TTS_ENGINE or "piper").lower()
    if preferred not in {"piper", "edge"}:
        preferred = "piper"

    key = _cache_key(cleaned, preferred)
    cached = _memory_get(key)
    if cached is not None:
        return cached, preferred, PIPER_SAMPLE_RATE, True

    cache_file = TTS_CACHE_DIR / f"{key}.wav"
    if cache_file.exists():
        data = cache_file.read_bytes()
        _memory_put(key, data)
        return data, preferred, PIPER_SAMPLE_RATE, True

    data, used_engine, sample_rate = _render(cleaned, preferred)

    try:
        TTS_CACHE_DIR.mkdir(parents=True, exist_ok=True)
        cache_file.write_bytes(data)
    except OSError as error:  # 缓存写不进去不影响本次返回
        logger.warning("TTS 缓存写入失败：%s", error)
    _memory_put(key, data)
    return data, used_engine, sample_rate, False


def _render(text: str, preferred: str) -> tuple[bytes, str, int]:
    if preferred == "edge":
        try:
            return _synthesize_edge(text), "edge", PIPER_SAMPLE_RATE
        except Exception as error:  # noqa: BLE001 - 在线合成任何失败都回退本地
            logger.warning("edge-tts 合成失败，回退 Piper：%s", error)
    return _synthesize_piper(text), "piper", PIPER_SAMPLE_RATE


def _memory_get(key: str) -> bytes | None:
    with _memory_lock:
        data = _memory_cache.get(key)
        if data is not None:
            _memory_cache.move_to_end(key)
        return data


def _memory_put(key: str, data: bytes) -> None:
    with _memory_lock:
        _memory_cache[key] = data
        _memory_cache.move_to_end(key)
        while len(_memory_cache) > MEMORY_CACHE_SIZE:
            _memory_cache.popitem(last=False)


def warm_up() -> None:
    """预热 Piper 会话，避免第一条陪练语音等待模型加载。"""
    try:
        synthesize("你好")
    except Exception as error:  # noqa: BLE001 - 预热失败不阻塞启动
        logger.warning("TTS 预热失败：%s", error)
