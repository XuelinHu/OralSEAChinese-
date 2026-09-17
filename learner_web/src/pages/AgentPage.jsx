import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  ChevronLeft,
  Loader2,
  MessageSquare,
  Mic,
  MicOff,
  Plug,
  Send,
  Square,
  Volume2,
} from 'lucide-react';
import { corpusApi, getToken, WS_URL } from '../api.js';
import { enqueueAudio, stopAudio, subscribePlaying } from '../audioPlayer.js';
import { useAuth } from '../auth/AuthContext.jsx';
import ScoreCard from '../components/ScoreCard.jsx';
import LevelMeter from '../components/LevelMeter.jsx';
import { useRecorder } from '../hooks/useRecorder.js';

const STAGE_TEXT = {
  listening: '我在听',
  thinking: '小海在想…',
  scoring: '正在评分…',
  speaking: '小海在说',
  connecting: '连接中…',
  closed: '已断开',
};

let messageSeq = 0;
function nextId() {
  messageSeq += 1;
  return `m${messageSeq}`;
}

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export default function AgentPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [phase, setPhase] = useState('setup');
  const [mode, setMode] = useState(location.state?.mode || 'guided');
  const [corpus, setCorpus] = useState(location.state?.corpus || null);
  const [corpusOptions, setCorpusOptions] = useState([]);
  const [loadingCorpus, setLoadingCorpus] = useState(false);

  const [stage, setStage] = useState('closed');
  // 冷启动那轮 ollama 要先加载 10G 权重（实测 ~46s），干等一个"小海在想…"
  // 看起来跟卡死没区别，超过几秒就把已等时长显示出来。
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [messages, setMessages] = useState([]);
  const [streaming, setStreaming] = useState('');
  const [notice, setNotice] = useState('');
  const [micOn, setMicOn] = useState(true);
  const [textInput, setTextInput] = useState('');
  const [playing, setPlaying] = useState(false);

  const wsRef = useRef(null);
  const streamingRef = useRef('');
  const scrollRef = useRef(null);
  const autoScrollRef = useRef(true);

  useEffect(() => subscribePlaying(setPlaying), []);

  useEffect(() => {
    const busy = stage === 'thinking' || stage === 'scoring';
    if (!busy) {
      setWaitSeconds(0);
      return undefined;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => setWaitSeconds(Math.round((Date.now() - startedAt) / 1000)), 1000);
    return () => clearInterval(timer);
  }, [stage]);

  useEffect(() => {
    // 自由对话不需要语料；跟读模式没有现成语料时给一个列表让学习者挑。
    if (mode !== 'guided' || corpus) return;
    let cancelled = false;
    setLoadingCorpus(true);
    corpusApi
      .list({ type: 'sentence' })
      .then((data) => {
        if (!cancelled) setCorpusOptions(data?.items || []);
      })
      .catch(() => {
        if (!cancelled) setNotice('语料加载失败，可以先用自由对话模式');
      })
      .finally(() => {
        if (!cancelled) setLoadingCorpus(false);
      });
    return () => {
      cancelled = true;
    };
  }, [mode, corpus]);

  const push = useCallback((message) => {
    setMessages((prev) => [...prev, { id: nextId(), ...message }]);
  }, []);

  const handleEvent = useCallback(
    (event) => {
      switch (event.type) {
        case 'ready':
          setStage('listening');
          setNotice('');
          break;
        case 'status':
          setStage(event.stage);
          break;
        case 'transcript':
          push({ role: 'learner', text: event.text, backend: event.backend });
          break;
        case 'score':
          push({ role: 'system', score: event.score, practiceRecordId: event.score?.practice_record_id });
          break;
        case 'teacher_chunk':
          streamingRef.current += event.text || '';
          setStreaming(streamingRef.current);
          break;
        case 'teacher_text':
          // 流式增量已经显示过同样的内容，避免重复气泡。
          if (streamingRef.current.trim() === (event.text || '').trim()) streamingRef.current = '';
          setStreaming('');
          push({ role: 'teacher', text: event.text, greeting: event.greeting });
          break;
        case 'teacher_audio':
          if (event.audio) enqueueAudio(event.audio, event.sampleRate);
          else if (event.error) setNotice(`语音合成失败：${event.error}`);
          break;
        case 'error':
          setNotice(event.message);
          if (event.fatal) setStage('closed');
          break;
        case 'end':
          setStage('closed');
          break;
        default:
          break;
      }
    },
    [push],
  );

  const connect = useCallback(() => {
    const token = getToken();
    if (!token) {
      navigate('/login');
      return;
    }
    const separator = WS_URL.includes('?') ? '&' : '?';
    const socket = new WebSocket(`${WS_URL}${separator}token=${encodeURIComponent(token)}&mode=${mode}`);
    wsRef.current = socket;
    setStage('connecting');
    setNotice('');

    socket.onopen = () => {
      if (mode === 'guided' && corpus) {
        socket.send(JSON.stringify({ type: 'init', corpus }));
      }
    };
    socket.onmessage = (raw) => {
      try {
        handleEvent(JSON.parse(raw.data));
      } catch (error) {
        console.warn('无法解析服务端消息', error);
      }
    };
    socket.onerror = () => setNotice('连接出错，请点右上角重连');
    socket.onclose = (event) => {
      setStage('closed');
      if (event.code === 4001) setNotice('登录状态失效，请重新登录');
    };
  }, [corpus, handleEvent, mode, navigate]);

  const disconnect = useCallback(() => {
    const socket = wsRef.current;
    wsRef.current = null;
    if (socket) {
      try {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'end_session' }));
      } catch {
        /* 忽略：连接可能已经断了 */
      }
      socket.close();
    }
    stopAudio();
    setStage('closed');
  }, []);

  const recorder = useRecorder({
    autoStop: true,
    silenceMs: 800,
    onSegment: async (blob, info) => {
      const socket = wsRef.current;
      // 先把收音停掉再发送：老师处理/说话期间录进来的都是扬声器的回音。
      recorder.stop(false);
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      const data = await blobToBase64(blob);
      socket.send(JSON.stringify({ type: 'audio_utterance', data, mimeType: info?.mimeType || 'audio/webm' }));
    },
  });
  const { start: startMic, stop: stopMic, listening } = recorder;

  // 服务端进入 thinking/scoring/speaking 就暂停收音，回到 listening 再自动打开；
  // 手动关麦（micOn=false）时完全不碰麦克风。
  useEffect(() => {
    if (phase !== 'live' || !micOn) return;
    if (stage === 'listening') startMic();
    else stopMic(false);
  }, [phase, micOn, stage, startMic, stopMic]);

  useEffect(() => {
    if (phase !== 'live') return undefined;
    connect();
    return () => disconnect();
    // 只在进入 live / 重连时建立连接，corpus 变化走 init 由 connect 内部处理。
  }, [phase, connect, disconnect]);

  useEffect(() => {
    if (!autoScrollRef.current) return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [messages, streaming]);

  function beginSession() {
    if (mode === 'guided' && !corpus) {
      setNotice('先选一句要跟读的内容');
      return;
    }
    setMessages([]);
    streamingRef.current = '';
    setStreaming('');
    setPhase('live');
  }

  function hangUp() {
    disconnect();
    recorder.close();
    setPhase('setup');
  }

  function sendText(event) {
    event.preventDefault();
    const text = textInput.trim();
    const socket = wsRef.current;
    if (!text || !socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({ type: 'text', text }));
    setTextInput('');
  }

  function toggleMic() {
    if (listening) {
      setMicOn(false);
      stopMic(false);
    } else {
      setMicOn(true);
      startMic();
    }
  }

  const stageClass = useMemo(() => {
    if (stage === 'listening') return 'ok';
    if (stage === 'closed') return 'off';
    return 'busy';
  }, [stage]);

  if (phase === 'setup') {
    return (
      <div className="page">
        <header className="page-head">
          <Link to="/" className="icon-button" aria-label="返回">
            <ChevronLeft size={18} />
          </Link>
          <h1>语音陪练</h1>
        </header>

        <div className="mode-grid">
          <button
            type="button"
            className={`mode-card${mode === 'guided' ? ' mode-active' : ''}`}
            onClick={() => setMode('guided')}
          >
            <strong>课程跟读</strong>
            <small>读句子的同时打分，小海会点出哪个字声调不对</small>
          </button>
          <button
            type="button"
            className={`mode-card${mode === 'free' ? ' mode-active' : ''}`}
            onClick={() => setMode('free')}
          >
            <strong>自由对话</strong>
            <small>随便聊，小海会顺着话题带你多说中文</small>
          </button>
        </div>

        {mode === 'guided' && (
          <section className="section">
            <h2>选一句跟读内容</h2>
            {corpus ? (
              <div className="card corpus-card">
                <div className="corpus-main">
                  <strong className="hanzi">{corpus.hanzi}</strong>
                  <span className="pinyin">{corpus.pinyin}</span>
                </div>
                <button type="button" className="ghost" onClick={() => setCorpus(null)}>
                  换一句
                </button>
              </div>
            ) : loadingCorpus ? (
              <p className="status-line">加载语料…</p>
            ) : (
              <div className="card-list">
                {corpusOptions.slice(0, 20).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="card corpus-card"
                    onClick={() => setCorpus(item)}
                  >
                    <span className="corpus-main">
                      <strong className="hanzi">{item.hanzi}</strong>
                      <span className="pinyin">{item.pinyin}</span>
                    </span>
                  </button>
                ))}
                {corpusOptions.length === 0 && <p className="muted">语料库还是空的。</p>}
              </div>
            )}
          </section>
        )}

        {notice && <p className="form-error">{notice}</p>}

        <button type="button" className="primary block" onClick={beginSession}>
          <Mic size={18} /> 开始陪练
        </button>
        <p className="auth-hint">
          需要麦克风权限。手机浏览器请用 https 或 localhost 打开，否则浏览器不允许录音。
        </p>
      </div>
    );
  }

  return (
    <div className="agent-page">
      <header className="agent-bar">
        <button className="icon-button" type="button" onClick={hangUp} aria-label="结束">
          <ChevronLeft size={18} />
        </button>
        <div className="agent-bar-main">
          <strong>小海 · {mode === 'guided' ? '课程跟读' : '自由对话'}</strong>
          <span className={`stage-dot ${stageClass}`}>
            {stage === 'thinking' || stage === 'scoring' ? <Loader2 size={12} className="spin" /> : null}
            {STAGE_TEXT[stage] || stage}
            {waitSeconds >= 4 ? ` ${waitSeconds}s` : ''}
            {waitSeconds >= 20 ? '（首次对话需要加载模型，请稍等）' : ''}
          </span>
        </div>
        <button
          className="icon-button"
          type="button"
          aria-label="重连"
          onClick={() => {
            disconnect();
            connect();
          }}
        >
          <Plug size={18} />
        </button>
      </header>

      {corpus && mode === 'guided' && (
        <div className="agent-target">
          <strong>{corpus.hanzi}</strong>
          <span>{corpus.pinyin}</span>
        </div>
      )}

      {notice && (
        <p className="agent-notice" onClick={() => setNotice('')}>
          {notice}
        </p>
      )}

      <div
        className="chat-scroll"
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.target;
          autoScrollRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        }}
      >
        {messages.map((message) => {
          if (message.role === 'system') {
            return (
              <div key={message.id} className="bubble-row system">
                <div className="bubble-score">
                  <ScoreCard score={message.score} compact />
                  {message.practiceRecordId && (
                    <Link className="link" to={`/history/${message.practiceRecordId}`}>
                      查看详情
                    </Link>
                  )}
                </div>
              </div>
            );
          }
          if (message.role === 'learner') {
            return (
              <div key={message.id} className="bubble-row right">
                <div className="bubble learner">{message.text}</div>
              </div>
            );
          }
          return (
            <div key={message.id} className="bubble-row left">
              <div className="bubble teacher">
                {message.text}
                {message.greeting && <Volume2 size={13} className="bubble-mark" />}
              </div>
            </div>
          );
        })}
        {streaming && (
          <div className="bubble-row left">
            <div className="bubble teacher streaming">{streaming}</div>
          </div>
        )}
      </div>

      <footer className="agent-input">
        <LevelMeter level={recorder.level} active={listening} />
        {recorder.error && <p className="form-error">{recorder.error}</p>}
        <form onSubmit={sendText} className="agent-input-row">
          <button
            type="button"
            className={`mic-button${listening ? ' recording' : ''}`}
            onClick={toggleMic}
            disabled={!recorder.supported || stage === 'connecting'}
            aria-label={listening ? '暂停收音' : '开始说话'}
          >
            {listening ? <Square size={18} /> : <Mic size={18} />}
          </button>
          <input
            value={textInput}
            onChange={(event) => setTextInput(event.target.value)}
            placeholder={playing ? '小海在说话…' : '也可以打字'}
          />
          <button type="submit" className="icon-button" disabled={!textInput.trim()} aria-label="发送">
            <Send size={18} />
          </button>
        </form>
        <p className="mic-hint">
          {listening ? (
            <>
              <Mic size={12} /> 正在听，说完自动发送
            </>
          ) : (
            <>
              <MicOff size={12} /> 已暂停收音，点麦克风继续
            </>
          )}
          <button type="button" className="link" onClick={() => navigate('/history')}>
            <MessageSquare size={12} /> 练习记录
          </button>
        </p>
      </footer>
    </div>
  );
}
