import { useCallback, useEffect, useRef, useState } from 'react';

// 浏览器端分句：MediaRecorder 的分片不能独立解码（webm 的 cluster 依赖前面的
// 头），所以必须在客户端按"一句"切好，整段发出去。这里用 AnalyserNode 的
// 时域 RMS 做能量 VAD：连续静音超过 silenceMs 就认为这句说完了。
const SILENCE_RMS = 0.012;
const MIN_SPEECH_MS = 250;
const MAX_SEGMENT_MS = 28000;
const FFT_SIZE = 1024;

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

export function pickMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const supported = MIME_CANDIDATES.find((type) => {
    try {
      return MediaRecorder.isTypeSupported(type);
    } catch {
      return false;
    }
  });
  return supported || '';
}

export function recorderSupported() {
  return Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices?.getUserMedia &&
      typeof MediaRecorder !== 'undefined',
  );
}

/**
 * 录音 + 自动断句。
 *
 * @param {{autoStop?: boolean, silenceMs?: number, onSegment?: (blob, info) => void}} options
 *   autoStop=true 时静音自动收句并继续听下一句（免手操）；false 时一直录到手动 stop()。
 * @returns {{supported, listening, level, error, open, start, stop, close}}
 */
export function useRecorder({ autoStop = true, silenceMs = 800, onSegment } = {}) {
  const [listening, setListening] = useState(false);
  const [level, setLevel] = useState(0);
  const [error, setError] = useState('');
  const supported = useRef(recorderSupported()).current;

  const streamRef = useRef(null);
  const contextRef = useRef(null);
  const analyserRef = useRef(null);
  const bufferRef = useRef(null);
  const rafRef = useRef(0);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const segmentStartRef = useRef(0);
  const speechStartRef = useRef(0);
  const lastVoiceRef = useRef(0);
  const listeningRef = useRef(false);
  const lastLevelPushRef = useRef(0);
  const onSegmentRef = useRef(onSegment);
  const autoStopRef = useRef(autoStop);
  const silenceRef = useRef(silenceMs);

  onSegmentRef.current = onSegment;
  autoStopRef.current = autoStop;
  silenceRef.current = silenceMs;

  const releaseStream = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    analyserRef.current = null;
    bufferRef.current = null;
    if (contextRef.current) {
      contextRef.current.close().catch(() => {});
      contextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  }, []);

  const close = useCallback(() => {
    listeningRef.current = false;
    const recorder = recorderRef.current;
    recorderRef.current = null;
    chunksRef.current = [];
    if (recorder && recorder.state !== 'inactive') {
      recorder.onstop = null;
      recorder.stop();
    }
    releaseStream();
    setListening(false);
    setLevel(0);
  }, [releaseStream]);

  useEffect(() => close, [close]);

  const beginSegment = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const mimeType = pickMimeType();
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    chunksRef.current = [];
    segmentStartRef.current = performance.now();
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) chunksRef.current.push(event.data);
    };
    recorder.start(200);
    recorderRef.current = recorder;
  }, []);

  const finishSegment = useCallback(
    (emitSegment) => {
      const recorder = recorderRef.current;
      if (!recorder) return;
      recorderRef.current = null;
      const chunks = chunksRef.current;
      chunksRef.current = [];
      const startedAt = segmentStartRef.current;
      segmentStartRef.current = 0;

      recorder.onstop = () => {
        if (!emitSegment || chunks.length === 0) return;
        const blob = new Blob(chunks, { type: 'audio/webm' });
        // 太短的片段通常是咳嗽/杂音，发过去只会得到"没听清"。
        if (blob.size < 1500) return;
        onSegmentRef.current?.(blob, {
          durationMs: Math.round(performance.now() - startedAt),
          mimeType: blob.type,
        });
      };
      if (recorder.state !== 'inactive') recorder.stop();
    },
    [],
  );

  const tick = useCallback(() => {
    rafRef.current = requestAnimationFrame(tick);
    const analyser = analyserRef.current;
    const buffer = bufferRef.current;
    if (!analyser || !buffer) return;

    analyser.getByteTimeDomainData(buffer);
    let sum = 0;
    for (let i = 0; i < buffer.length; i += 1) {
      const value = (buffer[i] - 128) / 128;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / buffer.length);

    // 电平条每帧都 setState 会让整页 60fps 重渲染，这里限流到 ~12fps。
    const now = performance.now();
    if (now - lastLevelPushRef.current > 80) {
      lastLevelPushRef.current = now;
      setLevel(rms);
    }

    if (!listeningRef.current || !autoStopRef.current) return;

    if (rms > SILENCE_RMS) {
      lastVoiceRef.current = now;
      if (!speechStartRef.current) speechStartRef.current = now;
    }
    const speechMs = speechStartRef.current ? now - speechStartRef.current : 0;
    const silentMs = now - lastVoiceRef.current;
    const segmentMs = segmentStartRef.current ? now - segmentStartRef.current : 0;

    const shouldCut =
      (speechMs > MIN_SPEECH_MS && silentMs > silenceRef.current) ||
      (segmentMs > MAX_SEGMENT_MS && speechMs > MIN_SPEECH_MS);

    if (shouldCut) {
      speechStartRef.current = 0;
      lastVoiceRef.current = now;
      finishSegment(true);
      // 说完一句继续听下一句，实现免手操的连续跟读。
      if (listeningRef.current) beginSegment();
    }
  }, [beginSegment, finishSegment]);

  const open = useCallback(async () => {
    if (!supported) {
      setError('当前浏览器不支持录音，请改用 Chrome / Safari 新版本');
      return false;
    }
    if (streamRef.current) return true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
      });
      streamRef.current = stream;
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      const context = new AudioContextClass();
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      source.connect(analyser);
      contextRef.current = context;
      analyserRef.current = analyser;
      bufferRef.current = new Uint8Array(analyser.fftSize);
      lastVoiceRef.current = performance.now();
      setError('');
      if (!rafRef.current) rafRef.current = requestAnimationFrame(tick);
      return true;
    } catch (err) {
      // 手机浏览器只在 https 或 localhost 下给麦克风权限，http + 局域网 IP 会被拒。
      const hint = window.isSecureContext ? '' : '（需 https 或 localhost 才能用麦克风）';
      setError(`无法访问麦克风：${err?.message || err}${hint}`);
      releaseStream();
      return false;
    }
  }, [releaseStream, supported, tick]);

  const start = useCallback(async () => {
    if (listeningRef.current) return;
    const ok = await open();
    if (!ok) return;
    if (contextRef.current?.state === 'suspended') await contextRef.current.resume();
    listeningRef.current = true;
    speechStartRef.current = 0;
    lastVoiceRef.current = performance.now();
    setListening(true);
    beginSegment();
  }, [beginSegment, open]);

  /**
   * 停止收音。
   * @param {boolean} flush 是否把当前这段发出去。老师说话期间要暂停收音，
   *   这时必须 flush=false：否则会把扬声器里的老师声音当成学习者的下一句。
   */
  const stop = useCallback(
    (flush = true) => {
      if (!listeningRef.current) return;
      listeningRef.current = false;
      setListening(false);
      finishSegment(flush);
    },
    [finishSegment],
  );

  return { supported, listening, level, error, open, start, stop, close };
}
