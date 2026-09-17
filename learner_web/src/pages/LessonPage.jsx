import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Bot, ChevronLeft, Play, Volume2 } from 'lucide-react';
import { assetUrl, corpusApi } from '../api.js';
import { useAuth } from '../auth/AuthContext.jsx';
import { playBlobUrl, stopAudio } from '../audioPlayer.js';

export default function LessonPage() {
  const { lessonId } = useParams();
  const navigate = useNavigate();
  const { isAuthenticated } = useAuth();
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState('加载中…');
  const [playingId, setPlayingId] = useState('');

  useEffect(() => {
    let cancelled = false;
    corpusApi
      .list({ lessonId })
      .then((data) => {
        if (cancelled) return;
        setItems(data?.items || []);
        setStatus('');
      })
      .catch((error) => {
        if (!cancelled) setStatus(error.message);
      });
    return () => {
      cancelled = true;
      stopAudio();
    };
  }, [lessonId]);

  function preview(item) {
    if (!item.standardAudio?.storagePath) return;
    setPlayingId(item.id);
    playBlobUrl(assetUrl(item.standardAudio.storagePath));
    window.setTimeout(() => setPlayingId(''), 4000);
  }

  function practice(item) {
    if (!isAuthenticated) {
      navigate('/login');
      return;
    }
    navigate(`/practice/${item.id}`, { state: { corpus: item } });
  }

  return (
    <div className="page">
      <header className="page-head">
        <Link to={-1} className="icon-button" aria-label="返回">
          <ChevronLeft size={18} />
        </Link>
        <h1>本课语料</h1>
        <button
          className="icon-button"
          type="button"
          title="用本课第一句找小海陪练"
          disabled={items.length === 0}
          onClick={() => navigate('/agent', { state: { corpus: items[0], mode: 'guided' } })}
        >
          <Bot size={18} />
        </button>
      </header>

      {status && <p className="status-line">{status}</p>}

      <div className="card-list">
        {items.map((item) => (
          <div key={item.id} className="card corpus-card">
            <div className="corpus-main">
              <strong className="hanzi">{item.hanzi}</strong>
              <span className="pinyin">{item.pinyin}</span>
              {item.translationEn && <small>{item.translationEn}</small>}
              <span className={`type-pill type-${item.type}`}>{item.type}</span>
            </div>
            <div className="corpus-actions">
              <button
                type="button"
                className="icon-button"
                disabled={!item.standardAudio?.storagePath}
                title={item.standardAudio?.storagePath ? '听范读' : '暂无标准音频'}
                onClick={() => preview(item)}
              >
                <Volume2 size={18} className={playingId === item.id ? 'pulse' : ''} />
              </button>
              <button type="button" className="primary" onClick={() => practice(item)}>
                <Play size={16} />
                跟读
              </button>
            </div>
          </div>
        ))}
      </div>

      {!status && items.length === 0 && <p className="muted">这个课时还没有语料。</p>}
    </div>
  );
}
