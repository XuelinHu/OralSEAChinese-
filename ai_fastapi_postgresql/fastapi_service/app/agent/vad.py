"""基于能量的语音活动检测。

客户端已经按静音断好句了，服务端再裁一次是为了兜住两种边界：
按住说话时前后拖了长静音，以及客户端 VAD 被环境噪声骗到、把整段
噪声当成一句话发上来。这里只做便宜的幅度判断，不引入额外模型。
"""

from __future__ import annotations

from ..config import MAX_UTTERANCE_SECONDS

FRAME_MS = 20
# 低于此 RMS 视为静音（16-bit 满量程 1.0）；同时用整段 RMS 的 0.35 倍做
# 自适应阈值，避免安静环境下的正常语音被切掉。
ABSOLUTE_FLOOR = 0.008
RELATIVE_FACTOR = 0.35
# 首尾各留一点余量，防止把字头/字尾的辅音削掉。
PADDING_MS = 150
# 有效语音短于此长度就认为没说话（避免把咳嗽、碰麦当成一句）。
MIN_SPEECH_MS = 200


def trim_silence(pcm: bytes, sample_rate: int) -> bytes:
    """裁掉首尾静音；整段都是静音时返回空 bytes。"""
    import array
    import math

    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    if not samples:
        return b""

    frame_size = max(1, sample_rate * FRAME_MS // 1000)
    frame_count = len(samples) // frame_size
    if frame_count == 0:
        return pcm

    energies = []
    for index in range(frame_count):
        frame = samples[index * frame_size : (index + 1) * frame_size]
        energies.append(math.sqrt(sum(value * value for value in frame) / len(frame)) / 32768.0)

    peak = max(energies)
    if peak < ABSOLUTE_FLOOR:
        return b""

    threshold = max(ABSOLUTE_FLOOR, peak * RELATIVE_FACTOR)
    first = next((i for i, value in enumerate(energies) if value >= threshold), None)
    if first is None:
        return b""
    last = next(
        (i for i in range(len(energies) - 1, -1, -1) if energies[i] >= threshold),
        first,
    )

    if (last - first + 1) * FRAME_MS < MIN_SPEECH_MS:
        return b""

    padding = sample_rate * PADDING_MS // 1000
    start = max(0, first * frame_size - padding)
    end = min(len(samples), (last + 1) * frame_size + padding)
    return samples[start:end].tobytes()


def truncate(pcm: bytes, sample_rate: int, max_seconds: float = MAX_UTTERANCE_SECONDS) -> bytes:
    """超过时长上限则截断，避免一次请求长时间占住 GPU。"""
    limit = int(sample_rate * max_seconds) * 2
    return pcm[:limit] if len(pcm) > limit else pcm


def rms(pcm: bytes) -> float:
    """整段均方根，用于诊断日志。"""
    import array
    import math

    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    if not samples:
        return 0.0
    return math.sqrt(sum(value * value for value in samples) / len(samples)) / 32768.0


def prepare(pcm: bytes, sample_rate: int) -> bytes:
    """给 ASR 用的预处理：先截断再裁静音。"""
    return trim_silence(truncate(pcm, sample_rate), sample_rate)
