import asyncio
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field

from .agent import asr as asr_agent
from .agent import llm_client
from .agent import tts as tts_agent
from .agent.session import registry as agent_registry
from .agent.ws_router import router as agent_router
from .audio_io import AudioDecodeError, normalize_to_wav
from .audio_utils import analyze_wav_duration
from .config import (
    MODELS_DIR,
    OLLAMA_MODEL,
    OLLAMA_NUM_CTX,
    PIPER_SAMPLE_RATE,
    TTS_ENGINE,
)
from .evaluator import evaluate_pronunciation
from .pronunciation_model import evaluate_audio_baseline
from .schemas import EvaluateRequest, EvaluateResponse, TrainRequest

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    """后台预热模型。

    ollama 首次加载 qwen3:14b 要几十秒，Piper 首次建 onnxruntime 会话也要几秒。
    放在 lifespan 里预热，学习者点开陪练时就不用等这两段时间；预热失败只记录，
    不影响服务启动（对应能力会在真正调用时再降级）。
    """

    async def warm() -> None:
        await llm_client.warm_up()
        await asyncio.to_thread(tts_agent.warm_up)

    task = asyncio.create_task(warm())
    try:
        yield
    finally:
        task.cancel()
        try:
            await task
        except (asyncio.CancelledError, Exception):  # noqa: BLE001 - 退出路径不关心预热结果
            pass


app = FastAPI(title="OralSEAChinese AI Service", version="0.2.0", lifespan=lifespan)
app.include_router(agent_router)


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "ai-fastapi"}


@app.get("/api/v1/models/status")
async def models_status() -> dict[str, object]:
    """陪练链路上各模型的就绪情况，供管理台与冒烟脚本排查。"""
    return {
        "models_dir": str(MODELS_DIR),
        "models_dir_ready": MODELS_DIR.exists(),
        "asr": asr_agent.status(),
        "tts": {"engine": TTS_ENGINE, "sample_rate": PIPER_SAMPLE_RATE},
        "llm": {"model": OLLAMA_MODEL, "num_ctx": OLLAMA_NUM_CTX, **(await llm_client.status())},
        "sessions": agent_registry.stats(),
    }


@app.post("/api/v1/pronunciation/evaluate", response_model=EvaluateResponse)
def evaluate(payload: EvaluateRequest) -> EvaluateResponse:
    return evaluate_pronunciation(payload)


@app.post("/api/v1/audio/analyze")
async def analyze_audio(audio: UploadFile = File(...)) -> dict[str, object]:
    content = await audio.read()
    analysis = analyze_wav_duration(content)
    return {
        "filename": audio.filename,
        "content_type": audio.content_type,
        "size": len(content),
        "analysis": analysis,
    }


@app.post("/api/v1/pronunciation/evaluate-audio", response_model=EvaluateResponse)
async def evaluate_audio(
    corpus_type: str = Form(...),
    hanzi: str = Form(...),
    pinyin: str = Form(...),
    audio: UploadFile = File(...),
) -> EvaluateResponse:
    content = await audio.read()

    # 浏览器录音是 webm/opus 或 mp4/aac，评分器只认 16-bit PCM WAV，
    # 因此先统一归一化（PyAV 解码重采样，本机无 ffmpeg）。
    wav_content = await _normalize_upload(content, audio.content_type)

    # 打分是同步的 CPU/GPU 计算，直接放在事件循环里会把 /health 和
    # 并发的 TTS 请求一起卡住，必须丢进线程池。
    return await asyncio.to_thread(
        evaluate_audio_baseline,
        audio_content=wav_content,
        corpus_type=corpus_type,  # type: ignore[arg-type]
        hanzi=hanzi,
        pinyin=pinyin,
    )


async def _normalize_upload(content: bytes, content_type: str | None) -> bytes:
    """把上传的音频转成 16kHz 单声道 WAV；已经是目标格式则原样返回。"""
    try:
        wav_content, _ = await asyncio.to_thread(normalize_to_wav, content)
    except AudioDecodeError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    if len(wav_content) <= 44:  # 只有 WAV 头，没有实际采样
        raise HTTPException(
            status_code=400,
            detail=f"音频中没有可用的声音数据（content-type={content_type or 'unknown'}）",
        )
    return wav_content


class TtsRequest(BaseModel):
    text: str = Field(min_length=1)
    engine: str | None = None


class TtsResponseMeta(BaseModel):
    engine: str
    sample_rate: int
    duration_ms: int
    cache_hit: bool


@app.post("/api/v1/tts")
async def synthesize_speech(payload: TtsRequest) -> Response:
    """文本转语音，直接返回 wav 二进制；元信息放在 X-TTS-* 响应头。"""
    try:
        wav_bytes, engine, sample_rate, cache_hit = await asyncio.to_thread(
            tts_agent.synthesize, payload.text, payload.engine
        )
    except tts_agent.TtsError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error

    duration_ms = int(analyze_wav_duration(wav_bytes)["duration_ms"])
    return Response(
        content=wav_bytes,
        media_type="audio/wav",
        headers={
            "X-TTS-Engine": engine,
            "X-TTS-Sample-Rate": str(sample_rate),
            "X-TTS-Duration-Ms": str(duration_ms),
            "X-TTS-Cache": "hit" if cache_hit else "miss",
            "Cache-Control": "public, max-age=86400",
        },
    )


@app.post("/api/v1/tts/meta", response_model=TtsResponseMeta)
async def synthesize_speech_meta(payload: TtsRequest) -> TtsResponseMeta:
    """只返回合成元信息（不传音频），便于排查音色/缓存问题。"""
    try:
        wav_bytes, engine, sample_rate, cache_hit = await asyncio.to_thread(
            tts_agent.synthesize, payload.text, payload.engine
        )
    except tts_agent.TtsError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    return TtsResponseMeta(
        engine=engine,
        sample_rate=sample_rate,
        duration_ms=int(analyze_wav_duration(wav_bytes)["duration_ms"]),
        cache_hit=cache_hit,
    )


@app.get("/api/v1/model/versions")
def model_versions() -> dict[str, list[dict[str, object]]]:
    return {
        "items": [
            {
                "version_code": "mock-v1",
                "model_type": "pronunciation-evaluator",
                "description": "规则占位版发音评分，用于跑通第一阶段业务闭环。",
                "is_active": True,
            },
            {
                "version_code": "baseline-v1",
                "model_type": "pronunciation-evaluator",
                "description": "基于真实 WAV 音频时长、能量、有效语音占比和停顿特征的本地发音评分基线模型。",
                "is_active": False,
            },
            {
                "version_code": "tone-segment-v1",
                "model_type": "pronunciation-evaluator",
                "description": "在 baseline-v1 基础上增加基频走势、拼音声调解析和音节级声调反馈的原型模型。",
                "is_active": False,
            },
            {
                "version_code": "tone-align-calibrated-v1",
                "model_type": "pronunciation-evaluator",
                "description": "增加能量谷值音节对齐，并可加载人工标注生成的声调校准参数。",
                "is_active": True,
            },
        ]
    }


@app.post("/api/v1/model/train")
def create_training_task(payload: TrainRequest) -> dict[str, object]:
    return {
        "task_id": str(uuid4()),
        "task_name": payload.task_name,
        "status": "pending",
        "message": "训练任务已创建。第一版仅记录任务，不执行真实训练。",
    }
