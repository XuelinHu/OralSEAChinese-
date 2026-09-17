import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Bot, ChevronLeft, Pause, Play } from 'lucide-react';
import { assetUrl, practiceApi } from '../api.js';
import ScoreCard from '../components/ScoreCard.jsx';
import SyllableTimeline from '../components/SyllableTimeline.jsx';

export default function HistoryDetailPage() {
  const { recordId } = useParams();
  const navigate = useNavigate();
  const [item, setItem] = useState(null);
  const [status, setStatus] = useState('加载中…');
  const [playing, setPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const audioRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    practiceApi
      .detail(recordId)
      .then((data) => {
        if (cancelled) return;
        setItem(data?.item || null);
        setStatus('');
      })
      .catch((error) => {
        if (!cancelled) setStatus(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [recordId]);

  const audioUrl = item?.audio?.storagePath ? assetUrl(item.audio.storagePath) : '';

  function togglePlay() {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) audio.play();
    else audio.pause();
  }

  return (
    <div className="page">
      <header className="page-head">
        <Link to="/history" className="icon-button" aria-label="返回">
          <ChevronLeft size={18} />
        </Link>
        <h1>练习详情</h1>
      </header>

      {status && <p className="status-line">{status}</p>}

      {item && (
        <>
          <div className="practice-target">
            <strong className="hanzi-xl">{item.corpusItem?.hanzi}</strong>
            <span className="pinyin-lg">{item.corpusItem?.pinyin}</span>
            <small>{new Date(item.createdAt).toLocaleString('zh-CN')}</small>
          </div>

          {audioUrl ? (
            <div className="audio-bar">
              <button type="button" className="icon-button" onClick={togglePlay} aria-label="播放录音">
                {playing ? <Pause size={18} /> : <Play size={18} />}
              </button>
              <audio
                ref={audioRef}
                src={audioUrl}
                preload="metadata"
                onPlay={() => setPlaying(true)}
                onPause={() => setPlaying(false)}
                onEnded={() => {
                  setPlaying(false);
                  setCurrentTimeMs(0);
                }}
                onTimeUpdate={(event) => setCurrentTimeMs(event.target.currentTime * 1000)}
              />
              <span className="muted">{Math.round((item.audio?.durationMs || 0) / 100) / 10}s</span>
            </div>
          ) : (
            <p className="muted">这条记录没有保存录音。</p>
          )}

          {item.score?.syllableAnalysis?.length > 0 && (
            <section className="section">
              <h2>音节时间轴</h2>
              <SyllableTimeline
                syllables={item.score.syllableAnalysis}
                currentTimeMs={currentTimeMs}
                durationMs={item.audio?.durationMs || 0}
              />
              <p className="legend">
                <i className="good" /> 读得准
                <i className="warn" /> 将就对
                <i className="bad" /> 需要重练
              </p>
            </section>
          )}

          <section className="section">
            <h2>评分</h2>
            <ScoreCard score={item.score} />
          </section>

          {item.annotations?.length > 0 && (
            <section className="section">
              <h2>老师标注</h2>
              <div className="card-list">
                {item.annotations.map((annotation) => (
                  <div key={annotation.id} className="card annotation-card">
                    <span className="card-body">
                      <strong>{annotation.errorType || '备注'}</strong>
                      <small>
                        {Math.round(annotation.startMs || 0)}–{Math.round(annotation.endMs || 0)}ms
                      </small>
                      {annotation.note && <p>{annotation.note}</p>}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          <button
            type="button"
            className="primary block"
            onClick={() =>
              navigate('/agent', { state: { corpus: item.corpusItem, mode: 'guided' } })
            }
          >
            <Bot size={16} /> 让小海带我练这句
          </button>
        </>
      )}
    </div>
  );
}
