import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { Bot, ChevronLeft, Loader2, Mic, Play, RotateCcw, Square, Volume2 } from 'lucide-react';
import { assetUrl, corpusApi, practiceApi } from '../api.js';
import { playBlobUrl, stopAudio } from '../audioPlayer.js';
import ScoreCard from '../components/ScoreCard.jsx';
import LevelMeter from '../components/LevelMeter.jsx';
import { useRecorder } from '../hooks/useRecorder.js';

export default function PracticePage() {
  const { corpusId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  // 从课时页点进来时语料已经在手里，直接用，别再打一次接口。
  const [corpus, setCorpus] = useState(location.state?.corpus || null);
  const [status, setStatus] = useState('');
  const [phase, setPhase] = useState('idle');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const ownAudioRef = useRef('');
  const [ownAudioUrl, setOwnAudioUrl] = useState('');

  // 直接刷新 /practice/:id 时拿不到路由 state，回退到语料列表里找。
  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (corpus) return;
      try {
        const list = await corpusApi.list();
        const found = (list?.items || []).find((item) => item.id === corpusId);
        if (cancelled) return;
        if (found) setCorpus(found);
        else setError('找不到这条语料');
      } catch (err) {
        if (!cancelled) setError(err.message);
      }
    })();
    return () => {
      cancelled = true;
      stopAudio();
      if (ownAudioRef.current) URL.revokeObjectURL(ownAudioRef.current);
    };
  }, [corpusId]);

  const submit = useCallback(
    async (blob, info) => {
      setPhase('scoring');
      setError('');
      if (ownAudioRef.current) URL.revokeObjectURL(ownAudioRef.current);
      ownAudioRef.current = URL.createObjectURL(blob);
      setOwnAudioUrl(ownAudioRef.current);
      try {
        const data = await practiceApi.evaluate({
          corpusItemId: corpusId,
          blob,
          durationMs: info?.durationMs,
        });
        setResult(data);
        setPhase('done');
      } catch (err) {
        setError(err.message);
        setPhase('idle');
      }
    },
    [corpusId],
  );

  const recorder = useRecorder({
    autoStop: true,
    silenceMs: 900,
    onSegment: (blob, info) => {
      recorder.stop();
      submit(blob, info);
    },
  });

  const listening = recorder.listening;
  useEffect(() => {
    if (listening) setPhase('recording');
  }, [listening]);

  const target = corpus;
  const canRecord = useMemo(() => recorder.supported && phase !== 'scoring', [recorder.supported, phase]);

  async function toggleRecord() {
    setError('');
    if (listening) {
      recorder.stop();
      return;
    }
    setResult(null);
    setPhase('recording');
    await recorder.start();
  }

  return (
    <div className="page">
      <header className="page-head">
        <Link to={-1} className="icon-button" aria-label="返回">
          <ChevronLeft size={18} />
        </Link>
        <h1>跟读练习</h1>
      </header>

      {target ? (
        <div className="practice-target">
          <strong className="hanzi-xl">{target.hanzi}</strong>
          <span className="pinyin-lg">{target.pinyin}</span>
          {target.translationEn && <small>{target.translationEn}</small>}
          <button
            type="button"
            className="ghost"
            disabled={!target.standardAudio?.storagePath}
            onClick={() => playBlobUrl(assetUrl(target.standardAudio.storagePath))}
          >
            <Volume2 size={16} />
            {target.standardAudio?.storagePath ? '听范读' : '暂无范读'}
          </button>
        </div>
      ) : (
        <p className="status-line">{error || '加载语料…'}</p>
      )}

      {recorder.error && <p className="form-error">{recorder.error}</p>}
      {error && target && <p className="form-error">{error}</p>}

      <div className="record-zone">
        <LevelMeter level={recorder.level} active={listening} />
        <button
          type="button"
          className={`record-button${listening ? ' recording' : ''}`}
          onClick={toggleRecord}
          disabled={!canRecord}
        >
          {phase === 'scoring' ? (
            <Loader2 size={30} className="spin" />
          ) : listening ? (
            <Square size={26} />
          ) : (
            <Mic size={30} />
          )}
        </button>
        <p className="record-hint">
          {phase === 'scoring'
            ? '正在评分…'
            : listening
              ? '正在听…说完会自动停止'
              : phase === 'done'
                ? '再点一次可以重新读'
                : '点一下开始读'}
        </p>
      </div>

      {phase === 'done' && result?.score && (
        <section className="section">
          <div className="section-head">
            <h2>本次评分</h2>
            {ownAudioUrl && (
              <button type="button" className="link" onClick={() => playBlobUrl(ownAudioUrl)}>
                <Play size={14} /> 听我的录音
              </button>
            )}
          </div>
          <ScoreCard score={result.score} />
          <div className="row-actions">
            <button type="button" className="ghost" onClick={toggleRecord}>
              <RotateCcw size={16} /> 再读一次
            </button>
            <button
              type="button"
              className="primary"
              onClick={() =>
                navigate('/agent', {
                  state: { corpus: target || result.corpusItem, mode: 'guided' },
                })
              }
            >
              <Bot size={16} /> 让小海点评
            </button>
          </div>
        </section>
      )}
    </div>
  );
}
