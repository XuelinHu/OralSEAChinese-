"""音频容器解码与重采样。

浏览器 MediaRecorder 产出的是 webm/opus（Chrome）或 mp4/aac（Safari），
而评分器只认 16-bit PCM WAV。本机没有系统 ffmpeg，因此用 PyAV 自带的
解码器 + AudioResampler 完成归一化。
"""

from __future__ import annotations

import array
import io
import wave

import av

from .config import ASR_SAMPLE_RATE

# 单次上传的容器解析上限，防止畸形文件把内存吃满。
MAX_INPUT_SECONDS = 120


class AudioDecodeError(ValueError):
    """输入不是可解码的音频，或缺少音频流。"""


def pcm_to_wav(pcm: bytes, sample_rate: int, channels: int = 1, sample_width: int = 2) -> bytes:
    """把裸 PCM 打包成标准 WAV 容器。"""
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav_file:
        wav_file.setnchannels(channels)
        wav_file.setsampwidth(sample_width)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(pcm)
    return buffer.getvalue()


def wav_to_pcm(content: bytes) -> tuple[bytes, int, int, int]:
    """读取 WAV 容器，返回 (pcm, sample_rate, channels, sample_width)。

    只支持 16-bit PCM；其它位深直接报错而不是返回空数据，避免上层
    拿到"成功但无声"的假结果。
    """
    try:
        with wave.open(io.BytesIO(content), "rb") as wav_file:
            sample_width = wav_file.getsampwidth()
            if sample_width != 2:
                raise AudioDecodeError(f"仅支持 16-bit PCM WAV，当前位深 {sample_width * 8} bit")
            return (
                wav_file.readframes(wav_file.getnframes()),
                wav_file.getframerate(),
                wav_file.getnchannels(),
                sample_width,
            )
    except wave.Error as error:
        raise AudioDecodeError(f"WAV 解析失败：{error}") from error


def decode_to_pcm(content: bytes, target_rate: int = ASR_SAMPLE_RATE) -> tuple[bytes, int]:
    """任意容器 → 单声道 16-bit PCM（默认 16kHz）。

    返回 (pcm_bytes, sample_rate)。无声或全静音输入返回空 bytes，
    由调用方决定是报错还是按静音处理。
    """
    if not content:
        raise AudioDecodeError("音频内容为空")

    try:
        container = av.open(io.BytesIO(content))
    except av.FFmpegError as error:
        raise AudioDecodeError(f"无法识别的音频容器：{error}") from error

    with container:
        if not container.streams.audio:
            raise AudioDecodeError("文件中没有音频流")

        stream = container.streams.audio[0]
        resampler = av.AudioResampler(format="s16", layout="mono", rate=target_rate)
        chunks: list[bytes] = []
        decoded_samples = 0

        def collect(frames) -> None:
            nonlocal decoded_samples
            for frame in frames:
                if frame is None or frame.samples <= 0:
                    continue
                # planes[0] 的行宽可能大于实际样本数，必须按 samples 截断，
                # 否则会把对齐填充当成声音写进 WAV（听感上是尾部杂音）。
                chunks.append(bytes(frame.planes[0])[: frame.samples * 2])
                decoded_samples += frame.samples

        try:
            for frame in container.decode(stream):
                collect(resampler.resample(frame))
                if decoded_samples > target_rate * MAX_INPUT_SECONDS:
                    break
            collect(resampler.resample(None))  # 冲刷重采样器内部缓冲
        except av.FFmpegError as error:
            raise AudioDecodeError(f"音频解码失败：{error}") from error

    return b"".join(chunks), target_rate


def normalize_to_wav(content: bytes, target_rate: int = ASR_SAMPLE_RATE) -> tuple[bytes, int]:
    """任意容器 → 16kHz 单声道 16-bit PCM WAV bytes。

    输入已经是目标规格的 WAV 时原样返回，避免一次无谓的解码重采样。
    """
    if content[:4] == b"RIFF":
        try:
            pcm, rate, channels, _ = wav_to_pcm(content)
        except AudioDecodeError:
            pass
        else:
            if rate == target_rate and channels == 1:
                return content, rate
            pcm, rate = decode_to_pcm(content, target_rate)
            return pcm_to_wav(pcm, rate), rate

    pcm, rate = decode_to_pcm(content, target_rate)
    return pcm_to_wav(pcm, rate), rate


def pcm_to_samples(pcm: bytes) -> list[float]:
    """16-bit 小端 PCM → [-1, 1) 浮点样本。"""
    samples = array.array("h")
    samples.frombytes(pcm[: len(pcm) // 2 * 2])
    return [value / 32768.0 for value in samples]


def duration_ms_of(pcm: bytes, sample_rate: int) -> int:
    if sample_rate <= 0:
        return 0
    return round(len(pcm) / 2 / sample_rate * 1000)
