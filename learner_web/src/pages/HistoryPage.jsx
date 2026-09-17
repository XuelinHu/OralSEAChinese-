import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, History as HistoryIcon, RefreshCw } from 'lucide-react';
import { practiceApi } from '../api.js';
import { scoreTone } from '../components/ScoreCard.jsx';

function formatTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export default function HistoryPage() {
  const [items, setItems] = useState([]);
  const [status, setStatus] = useState('加载中…');

  async function load() {
    setStatus('加载中…');
    try {
      const data = await practiceApi.history(100);
      setItems(data?.items || []);
      setStatus('');
    } catch (error) {
      setStatus(error.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const average = items.length
    ? Math.round(items.reduce((sum, item) => sum + (Number(item.score?.overallScore) || 0), 0) / items.length)
    : 0;

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <p className="muted">共 {items.length} 次练习</p>
          <h1>练习记录</h1>
        </div>
        <button className="icon-button" type="button" onClick={load} aria-label="刷新">
          <RefreshCw size={18} />
        </button>
      </header>

      {items.length > 0 && (
        <div className={`summary-banner ${scoreTone(average)}`}>
          <span>平均分</span>
          <strong>{average}</strong>
        </div>
      )}

      {status && <p className="status-line">{status}</p>}

      <div className="card-list">
        {items.map((item) => (
          <Link key={item.practiceRecordId} to={`/history/${item.practiceRecordId}`} className="card">
            <span className="card-icon">
              <HistoryIcon size={18} />
            </span>
            <span className="card-body">
              <strong>{item.corpusItem?.hanzi}</strong>
              <small>
                {item.corpusItem?.pinyin} · {formatTime(item.createdAt)}
              </small>
            </span>
            <span className={`score-pill ${scoreTone(item.score?.overallScore)}`}>
              {Math.round(Number(item.score?.overallScore) || 0)}
            </span>
            <ChevronRight size={16} />
          </Link>
        ))}
      </div>

      {!status && items.length === 0 && <p className="muted">还没有练习记录，先去课程里读一句吧。</p>}
    </div>
  );
}
