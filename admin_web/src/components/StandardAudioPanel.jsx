import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles, Upload, Volume2, X } from 'lucide-react';
import { assetUrl, standardAudioApi } from '../api.js';

/**
 * 标准音频面板：Piper / edge-tts 生成范读，或手工上传真人录音。
 * 生成走 Node → FastAPI /api/v1/tts，按文本 hash 去重落盘。
 */
export default function StandardAudioPanel({ corpusItem, onClose, onChanged }) {
  const [items, setItems] = useState([]);
  const [engine, setEngine] = useState('piper');
  const [text, setText] = useState(corpusItem?.hanzi || '');
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const fileRef = useRef(null);

  const load = useCallback(async () => {
    try {
      const data = await standardAudioApi.list(corpusItem.id);
      setItems(data?.items || []);
    } catch (error) {
      setStatus(error.message);
    }
  }, [corpusItem.id]);

  useEffect(() => {
    load();
  }, [load]);

  async function generate() {
    setBusy('generate');
    setStatus(`正在用 ${engine} 合成…`);
    try {
      const data = await standardAudioApi.generate(corpusItem.id, { engine, text });
      setStatus(`合成完成（${data.engine}）`);
      await load();
      onChanged?.();
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy('');
    }
  }

  async function upload(event) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy('upload');
    setStatus('正在上传…');
    try {
      // 读出真实时长，管理端列表里能直接看到录音长度。
      const durationMs = await readDurationMs(file);
      await standardAudioApi.upload(corpusItem.id, file, { durationMs });
      setStatus('上传完成');
      await load();
      onChanged?.();
    } catch (error) {
      setStatus(error.message);
    } finally {
      setBusy('');
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  return (
    <section className="detail-panel">
      <div className="panel-title">
        <Volume2 size={18} />
        <h2>标准发音音频 · {corpusItem.hanzi}</h2>
        <button className="icon-button" type="button" onClick={onClose} title="关闭">
          <X size={16} />
        </button>
      </div>

      <div className="audio-generate">
        <label>
          合成文本
          <input value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <label>
          引擎
          <select value={engine} onChange={(event) => setEngine(event.target.value)}>
            <option value="piper">Piper（本地，离线）</option>
            <option value="edge">edge-tts（需外网）</option>
          </select>
        </label>
        <button className="primary" type="button" onClick={generate} disabled={Boolean(busy) || !text.trim()}>
          {busy === 'generate' ? <Loader2 size={16} className="spin" /> : <Sparkles size={16} />}
          生成范读
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} disabled={Boolean(busy)}>
          {busy === 'upload' ? <Loader2 size={16} className="spin" /> : <Upload size={16} />}
          上传真人录音
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*,video/webm"
          hidden
          onChange={upload}
        />
      </div>

      {status && <p className="status-line">{status}</p>}

      {items.length === 0 ? (
        <p className="muted-cell">这条语料还没有标准音频。</p>
      ) : (
        <div className="audio-history">
          {items.map((item) => (
            <div key={item.id} className="audio-row">
              <span className="audio-time">{new Date(item.createdAt).toLocaleString()}</span>
              <span className="audio-meta">
                {item.sampleRate ? `${item.sampleRate}Hz` : '—'}
                {item.durationMs ? ` · ${(item.durationMs / 1000).toFixed(1)}s` : ''}
              </span>
              <audio controls preload="none" src={assetUrl(item.storagePath)} />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function readDurationMs(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const audio = new Audio();
    audio.preload = 'metadata';
    audio.onloadedmetadata = () => {
      const duration = Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : 0;
      URL.revokeObjectURL(url);
      resolve(duration);
    };
    audio.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(0);
    };
    audio.src = url;
  });
}
