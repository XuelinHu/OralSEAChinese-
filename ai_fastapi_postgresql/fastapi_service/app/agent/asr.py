"""语音识别：把学习者的一句话转成中文文本。

首选 whisper-large-v3-turbo（transformers + fp16 CUDA），中文识别质量明显
好于 base 模型；显存不足时自动降级到 faster-whisper-base（CTranslate2，
int8 量化，占用小一个数量级），再不行还有 CPU 兜底，保证陪练不会因为
显存被别的服务占满而彻底不可用。

降级到 CPU 之后不是一直将就下去：显存往往只是被别的服务临时占满，
过一阵子会还回来，所以每 ASR_UPGRADE_RETRY_SECONDS 会重试一次首选后端。
"""

from __future__ import annotations

import logging
import threading
import time

from ..config import (
    ASR_ENGINE,
    ASR_SAMPLE_RATE,
    ASR_UPGRADE_RETRY_SECONDS,
    FASTER_WHISPER_MODEL_DIR,
    WHISPER_MODEL_DIR,
)

logger = logging.getLogger(__name__)


class AsrError(RuntimeError):
    """语音识别不可用或识别失败。"""


class _Transcriber:
    """进程内单例；模型加载与推理都在锁内串行，避免显存峰值叠加。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._backend: str | None = None
        self._impl: str | None = None
        self._model = None
        self._processor = None
        self._device = "cpu"
        self._dtype = None
        self._load_error: str | None = None
        # CPU 兜底的下一次"升级回 GPU"重试时刻（time.monotonic）。
        self._next_upgrade_at = 0.0
        self._upgrade_note: str | None = None

    # ---------------------------------------------------------------- 加载

    def _load_whisper(self) -> bool:
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor

        if not WHISPER_MODEL_DIR.exists():
            self._load_error = f"未找到 whisper 模型目录 {WHISPER_MODEL_DIR}"
            return False

        # 没有 CUDA 就不加载这个大模型：CPU 上跑 large-v3-turbo fp32 一句要几十秒，
        # 而 faster-whisper-base int8 在 CPU 上只要一秒级，兜底明显更划算。
        if not torch.cuda.is_available():
            self._load_error = "没有可用的 CUDA，跳过 whisper-large（CPU 上改用 faster-whisper-base）"
            return False

        self._device = "cuda"
        self._dtype = torch.float16

        self._processor = AutoProcessor.from_pretrained(str(WHISPER_MODEL_DIR))
        self._model = AutoModelForSpeechSeq2Seq.from_pretrained(
            str(WHISPER_MODEL_DIR),
            dtype=self._dtype,
            low_cpu_mem_usage=True,
        ).to(self._device)
        self._model.eval()
        self._backend = "whisper:cuda"
        self._impl = "whisper"
        logger.info("whisper 已加载：%s（%s / %s）", WHISPER_MODEL_DIR.name, self._device, self._dtype)
        return True

    def _load_faster_whisper(self, device: str = "cuda") -> bool:
        """加载 CTranslate2 版模型。

        device 由调用方显式指定，不在这里自动挑：CUDA 可用 != 显存够用。
        这台机器的显卡是多个服务共用的，别的服务把显存吃满时
        `torch.cuda.is_available()` 依然是 True，自动挑 CUDA 就会直接 OOM，
        连降级到 CPU 的机会都没有。
        """
        from faster_whisper import WhisperModel

        if not FASTER_WHISPER_MODEL_DIR.exists():
            self._load_error = f"未找到 faster-whisper 模型目录 {FASTER_WHISPER_MODEL_DIR}"
            return False

        self._model = WhisperModel(
            str(FASTER_WHISPER_MODEL_DIR),
            device=device,
            compute_type="int8_float16" if device == "cuda" else "int8",
        )
        self._device = device
        self._backend = f"faster-whisper:{device}"
        self._impl = "faster-whisper"
        if device == "cpu":
            self._next_upgrade_at = _upgrade_deadline()
        logger.info("faster-whisper 已加载：%s（%s）", FASTER_WHISPER_MODEL_DIR.name, device)
        return True

    def _load_faster_whisper_cuda(self) -> bool:
        return self._load_faster_whisper("cuda")

    # 最后一道兜底：base 模型 int8 在 CPU 上跑一句只要一秒级，
    # 比"整个陪练不能用"好得多。宁可慢一点、识别糙一点。
    def _load_faster_whisper_cpu(self) -> bool:
        return self._load_faster_whisper("cpu")

    def ensure_loaded(self) -> str:
        """返回实际使用的后端名；全部失败时抛 AsrError。"""
        if self._backend:
            return self._backend
        with self._lock:
            if self._backend:
                return self._backend

            # CPU 兜底永远排在最后：宁可识别糙一点，也不能让陪练整个不能用。
            loaders = [*self._preferred_loaders(), self._load_faster_whisper_cpu]

            errors: list[str] = []
            for loader in loaders:
                try:
                    if loader():
                        return self._backend  # type: ignore[return-value]
                except Exception as error:  # noqa: BLE001 - 逐个降级尝试
                    errors.append(f"{loader.__name__}: {error}")
                    logger.warning("ASR 后端加载失败，尝试降级：%s", error)
                    self._release()

            self._load_error = "；".join(errors) or "没有可用的 ASR 后端"
            raise AsrError(f"语音识别模型不可用：{self._load_error}")

    def _release(self) -> None:
        self._restore(None)
        _free_cuda_cache()

    def _restore(self, state: tuple | None) -> None:
        """把加载状态整体切回 state（None 表示清空）。"""
        if state is None:
            self._model = self._processor = None
            self._backend = self._impl = None
            self._device = "cpu"
            return
        self._model, self._processor, self._backend, self._impl, self._device = state

    def _snapshot(self) -> tuple:
        return (self._model, self._processor, self._backend, self._impl, self._device)

    # ------------------------------------------------------------ 升回 GPU

    def _preferred_loaders(self) -> list:
        if ASR_ENGINE == "faster-whisper":
            return [self._load_faster_whisper_cuda, self._load_whisper]
        return [self._load_whisper, self._load_faster_whisper_cuda]

    def _maybe_upgrade(self) -> None:
        """CPU 兜底期间定期重试首选后端。调用方必须已持有 self._lock。

        不先把 CPU 模型卸掉再试：加载失败时必须能原样退回去，
        否则一次失败的升级会让当前会话连兜底都没有了。
        """
        now = time.monotonic()
        if now < self._next_upgrade_at:
            return
        self._next_upgrade_at = _upgrade_deadline()

        try:
            import torch

            if not torch.cuda.is_available():
                # 没有 CUDA 就别试了：_load_whisper 会退化成在 CPU 上加载
                # 1.6G 的大模型，比现在的 base 模型慢得多。
                return
        except ImportError:
            return

        keep = self._snapshot()
        errors: list[str] = []
        for loader in self._preferred_loaders():
            try:
                if loader():
                    self._upgrade_note = None
                    logger.info("ASR 已从 CPU 兜底升回 %s", self._backend)
                    return
            except Exception as error:  # noqa: BLE001 - 升级失败不影响兜底
                errors.append(str(error))
                self._restore(keep)
                _free_cuda_cache()

        self._upgrade_note = "；".join(errors)
        logger.info("ASR 暂时升不回 GPU，继续用 CPU 兜底：%s", self._upgrade_note[:200])

    # ---------------------------------------------------------------- 推理

    def transcribe(self, pcm: bytes) -> dict[str, object]:
        """16kHz 单声道 16-bit PCM → {text, backend, duration_ms}。"""
        backend = self.ensure_loaded()

        import numpy as np

        from ..audio_io import pcm_to_samples

        samples = pcm_to_samples(pcm)
        if not samples:
            return {"text": "", "backend": backend, "duration_ms": 0}
        audio = np.asarray(samples, dtype=np.float32)
        duration_ms = round(len(audio) / ASR_SAMPLE_RATE * 1000)

        with self._lock:
            if self._impl != "whisper" and self._device == "cpu":
                self._maybe_upgrade()
                backend = self._backend or backend
            if self._impl == "whisper":
                text = self._transcribe_whisper(audio)
            else:
                text = self._transcribe_faster_whisper(audio)

        return {"text": text, "backend": backend, "duration_ms": duration_ms}

    def _transcribe_whisper(self, audio) -> str:
        import torch

        inputs = self._processor(audio, sampling_rate=ASR_SAMPLE_RATE, return_tensors="pt")
        input_features = inputs.input_features.to(self._device, dtype=self._dtype)
        with torch.inference_mode():
            generated = self._model.generate(
                input_features,
                language="zh",
                task="transcribe",
                max_new_tokens=128,
                do_sample=False,
                num_beams=1,
            )
        decoded = self._processor.batch_decode(generated, skip_special_tokens=True)
        return _clean(decoded[0] if decoded else "")

    def _transcribe_faster_whisper(self, audio) -> str:
        segments, _info = self._model.transcribe(
            audio,
            language="zh",
            beam_size=1,
            vad_filter=False,
            condition_on_previous_text=False,
        )
        return _clean("".join(segment.text for segment in segments))

    # ---------------------------------------------------------------- 状态

    def status(self) -> dict[str, object]:
        return {
            "engine": ASR_ENGINE,
            "loaded_backend": self._backend,
            "prefer_cpu_fallback": self._backend == "faster-whisper:cpu",
            "device": self._device if self._backend else None,
            "whisper_dir_ready": WHISPER_MODEL_DIR.exists(),
            "faster_whisper_dir_ready": FASTER_WHISPER_MODEL_DIR.exists(),
            "last_error": self._load_error,
            "upgrade_note": self._upgrade_note,
        }


def _upgrade_deadline() -> float:
    """下一次"升回 GPU"的时刻；ASR_UPGRADE_RETRY_SECONDS<=0 表示不再重试。"""
    if ASR_UPGRADE_RETRY_SECONDS <= 0:
        return float("inf")
    return time.monotonic() + ASR_UPGRADE_RETRY_SECONDS


def _free_cuda_cache() -> None:
    """把加载失败留下的显存碎片还给驱动，否则下一次尝试更容易 OOM。"""
    try:
        import torch

        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except ImportError:
        pass


_to_simplified = None


def _simplify(text: str) -> str:
    """繁体转简体。

    whisper 中文模型在部分音频上会输出繁体（实测 CPU 兜底的 base 模型更容易，
    出现过"葉薑飯""馬來西亞"）。这是面向马来西亚学习者的简体中文产品，
    转一遍比让学习者看到混排的繁简要好；已经是简体的文本转换后不变。
    opencc 缺失时原样返回，不影响可用性。
    """
    global _to_simplified
    if _to_simplified is None:
        try:
            import opencc

            _to_simplified = opencc.OpenCC("t2s")
        except Exception:  # noqa: BLE001 - 可选依赖，缺了也要能用
            _to_simplified = False
    if _to_simplified is False:
        return text
    try:
        return _to_simplified.convert(text)
    except Exception:  # noqa: BLE001
        return text


def _clean(text: str) -> str:
    """whisper 对静音/噪声会吐出固定幻觉短语，这里做一次保守过滤。"""
    cleaned = _simplify((text or "").strip())
    hallucinations = {
        "谢谢大家",
        "谢谢观看",
        "字幕由 Amara.org 社区提供",
        "请不吝点赞 订阅 转发 打赏支持明镜与点点栏目",
        "字幕志愿者 李宗盛",
    }
    if cleaned in hallucinations:
        return ""
    return cleaned


_transcriber = _Transcriber()


def transcribe_pcm(pcm: bytes) -> dict[str, object]:
    return _transcriber.transcribe(pcm)


def ensure_loaded() -> str:
    return _transcriber.ensure_loaded()


def status() -> dict[str, object]:
    return _transcriber.status()
