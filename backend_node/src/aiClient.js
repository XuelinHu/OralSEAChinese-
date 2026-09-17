import crypto from "node:crypto";
import fs from "node:fs/promises";

import { config } from "./config.js";

// AI 服务不可用（连接被拒/超时）时抛出的错误标记，便于上层映射成 502。
export class AiServiceError extends Error {
  constructor(message, status = 502, body = null) {
    super(message);
    this.name = "AiServiceError";
    this.status = status;
    this.body = body;
  }
}

async function readBody(response) {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// 统一的 JSON 调用：上游 4xx 原样透传（例如 FastAPI 的 422 校验），
// 5xx 与网络异常统一收敛为 502，避免把上游堆栈泄漏给前端。
async function callJson(path, { method = "GET", body, timeoutMs = 120000 } = {}) {
  let response;
  try {
    response = await fetch(`${config.aiServiceUrl}${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new AiServiceError(`AI 服务不可用：${error.message}`, 502);
  }

  if (!response.ok) {
    const payload = await readBody(response);
    const message =
      (payload && typeof payload === "object" && payload.detail) ||
      (typeof payload === "string" && payload) ||
      `AI 服务返回 ${response.status}`;
    throw new AiServiceError(
      String(message).slice(0, 500),
      response.status >= 500 ? 502 : response.status,
    );
  }

  return response.json();
}

export async function evaluatePronunciation(payload) {
  return callJson("/api/v1/pronunciation/evaluate", { method: "POST", body: payload });
}

// 浏览器录音可能是 webm/opus、mp4/aac 或 wav，FastAPI 侧用 PyAV 归一化，
// 因此这里按真实上传的 MIME 声明，不再硬编码 audio/wav。
function audioMimeType(filePath, fallback = "application/octet-stream") {
  const extension = filePath.split(".").pop()?.toLowerCase();
  const byExtension = {
    wav: "audio/wav",
    webm: "audio/webm",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    mp4: "audio/mp4",
    m4a: "audio/mp4",
    mp3: "audio/mpeg",
    aac: "audio/aac",
  };
  return byExtension[extension] || fallback;
}

export async function evaluatePronunciationAudio(payload, audioFilePath) {
  if (!audioFilePath) {
    return evaluatePronunciation(payload);
  }

  const form = new FormData();
  form.append("corpus_type", payload.corpus_type);
  form.append("hanzi", payload.hanzi);
  form.append("pinyin", payload.pinyin);
  const audioContent = await fs.readFile(audioFilePath);
  form.append(
    "audio",
    new Blob([audioContent], { type: audioMimeType(audioFilePath) }),
    `practice.${audioFilePath.split(".").pop() || "wav"}`,
  );

  let response;
  try {
    response = await fetch(`${config.aiServiceUrl}/api/v1/pronunciation/evaluate-audio`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(120000),
    });
  } catch (error) {
    throw new AiServiceError(`AI 音频服务不可用：${error.message}`, 502);
  }

  if (!response.ok) {
    const text = await response.text();
    throw new AiServiceError(`AI 音频服务失败：${text.slice(0, 500)}`, response.status >= 500 ? 502 : response.status);
  }

  return response.json();
}

// 标准发音合成：返回 wav 二进制 + 上游给出的引擎/时长元信息。
export async function synthesizeTts(text, engine) {
  let response;
  try {
    response = await fetch(`${config.aiServiceUrl}/api/v1/tts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, engine }),
      signal: AbortSignal.timeout(120000),
    });
  } catch (error) {
    throw new AiServiceError(`TTS 服务不可用：${error.message}`, 502);
  }

  if (!response.ok) {
    const payload = await readBody(response);
    throw new AiServiceError(`TTS 合成失败：${JSON.stringify(payload).slice(0, 300)}`, 502);
  }

  const buffer = Buffer.from(await response.arrayBuffer());
  const contentHash = response.headers.get("x-tts-hash") || null;
  return {
    buffer,
    // 上游没给 hash 时按内容回退计算，保证标准音频文件名天然去重。
    contentHash: contentHash || crypto.createHash("sha256").update(buffer).digest("hex"),
    engine: response.headers.get("x-tts-engine") || engine || "piper",
    sampleRate: Number(response.headers.get("x-tts-sample-rate") || 22050),
    durationMs: Number(response.headers.get("x-tts-duration-ms") || 0) || null,
    cache: response.headers.get("x-tts-cache") || "miss",
  };
}

export async function fetchModelVersions() {
  return callJson("/api/v1/model/versions", { timeoutMs: 15000 });
}

// 运行时状态（ASR 引擎/设备、TTS 引擎、ollama 是否已加载、显存占用）。
// 管理台要靠它判断"陪练没声音"是模型没起来还是浏览器的问题。
export async function fetchModelStatus() {
  return callJson("/api/v1/models/status", { timeoutMs: 15000 });
}

// 对齐 FastAPI 的 TrainRequest：task_name / corpus_type / min_annotation_count。
export async function createTrainingTask(payload = {}) {
  const corpusType = ["pinyin", "word", "sentence"].includes(payload.corpusType)
    ? payload.corpusType
    : null;
  return callJson("/api/v1/model/train", {
    method: "POST",
    timeoutMs: 30000,
    body: {
      task_name: payload.taskName || `训练任务-${new Date().toISOString().slice(0, 19)}`,
      corpus_type: corpusType,
      min_annotation_count: Math.max(Number(payload.minAnnotationCount || 0), 0),
    },
  });
}
