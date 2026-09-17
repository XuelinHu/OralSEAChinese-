// 老师语音的播放队列。
//
// 老师的回复是「先出文字、后出语音」，语音又可能连着来好几段；如果每段都
// 直接 new Audio().play()，后一段会把前一段打断。这里用一个模块级队列串起来，
// 并且用 base64 → Blob URL 播放（WAV 的 data URI 在移动端 Safari 上会被拒）。

const queue = [];
const listeners = new Set();

let current = null;
let currentUrl = '';
let playing = false;

function emit() {
  for (const listener of listeners) listener(playing);
}

/** 订阅播放状态（true = 正在播老师语音）。返回取消订阅函数。 */
export function subscribePlaying(listener) {
  listeners.add(listener);
  listener(playing);
  return () => listeners.delete(listener);
}

function base64ToBlob(base64, mimeType) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

function playNext() {
  if (current || queue.length === 0) {
    playing = Boolean(current);
    emit();
    return;
  }

  const item = queue.shift();
  const url = URL.createObjectURL(item.blob);
  const audio = new Audio(url);
  audio.preload = 'auto';
  current = audio;
  currentUrl = url;
  playing = true;
  emit();

  const finish = () => {
    URL.revokeObjectURL(url);
    if (current === audio) {
      current = null;
      currentUrl = '';
    }
    playNext();
  };

  audio.onended = finish;
  audio.onerror = finish;
  audio.play().catch(finish);
}

/**
 * 把一段 base64 WAV 排进播放队列。
 * @param {string} base64 服务端 teacher_audio 帧里的 audio 字段
 * @param {number} sampleRate 仅用于日志，WAV 头里已带采样率
 */
export function enqueueAudio(base64, sampleRate) {
  if (!base64) return;
  try {
    queue.push({ blob: base64ToBlob(base64, 'audio/wav'), sampleRate });
  } catch (error) {
    console.warn('老师语音解码失败', error);
    return;
  }
  playNext();
}

/** 停止播放并清空队列（切换页面、重连、结束会话时调用）。 */
export function stopAudio() {
  queue.length = 0;
  if (current) {
    try {
      current.pause();
    } catch {
      /* 忽略：暂停失败不影响后续清理 */
    }
    current = null;
  }
  if (currentUrl) {
    URL.revokeObjectURL(currentUrl);
    currentUrl = '';
  }
  playing = false;
  emit();
}

/** 播放一段完整音频 Blob（学习者回放自己的录音 / 标准音频试听）。 */
export function playBlobUrl(url) {
  stopAudio();
  const audio = new Audio(url);
  current = audio;
  currentUrl = '';
  playing = true;
  emit();
  const finish = () => {
    if (current === audio) {
      current = null;
      playing = false;
      emit();
    }
  };
  audio.onended = finish;
  audio.onerror = finish;
  audio.play().catch(finish);
}
