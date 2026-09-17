import { useCallback, useEffect, useRef, useState } from 'react';
import { Headphones, RefreshCw, Trash2 } from 'lucide-react';
import { assetUrl, scoreApi } from '../api.js';
import SyllableTimeline, { toneLabel } from '../components/SyllableTimeline.jsx';

const emptyAnnotationForm = { errorType: 'tone', note: '', startMs: '', endMs: '' };

function errorTypeLabel(value) {
  return (
    {
      initial: '声母错误',
      final: '韵母错误',
      tone: '声调错误',
      fluency: '流利度问题',
      pronunciation: '整体发音问题',
      other: '其他',
    }[value] || value
  );
}

function typeLabel(value) {
  return { pinyin: '拼音', word: '词语', sentence: '句子' }[value] || value;
}

export default function ScoresPage() {
  const [scores, setScores] = useState([]);
  const [selected, setSelected] = useState(null);
  const [annotationForm, setAnnotationForm] = useState(emptyAnnotationForm);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState('');
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const audioRef = useRef(null);

  const loadScores = useCallback(async () => {
    setLoading(true);
    try {
      const data = await scoreApi.list(30);
      setScores(data?.items || []);
      setStatus(`已加载 ${data?.items?.length || 0} 条评分`);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadScores();
  }, [loadScores]);

  const openDetail = useCallback(async (practiceRecordId) => {
    setLoading(true);
    try {
      const data = await scoreApi.detail(practiceRecordId);
      setSelected(data.item);
      setAnnotationForm(emptyAnnotationForm);
      setCurrentTimeMs(0);
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }, []);

  // 点击时间轴上的音段 → 预填标注表单。老师听到问题音不用再手抄时间码。
  function pickSyllable(item) {
    setAnnotationForm({
      errorType: 'tone',
      startMs: String(Math.round(Number(item.startMs) || 0)),
      endMs: String(Math.round(Number(item.endMs) || 0)),
      note: [
        `${item.hanzi || ''} ${item.syllable || ''}`.trim(),
        `期望${toneLabel(item.expectedTone)}，实际${toneLabel(item.predictedTone)}`,
        item.message || '',
      ]
        .filter(Boolean)
        .join('；'),
    });
    const audio = audioRef.current;
    if (audio && Number.isFinite(item.startMs)) {
      audio.currentTime = Number(item.startMs) / 1000;
      audio.play().catch(() => {});
    }
  }

  async function submitAnnotation(event) {
    event.preventDefault();
    if (!selected) return;
    setLoading(true);
    try {
      await scoreApi.createAnnotation({
        practiceRecordId: selected.practiceRecordId,
        errorType: annotationForm.errorType,
        note: annotationForm.note,
        startMs: annotationForm.startMs === '' ? null : Number(annotationForm.startMs),
        endMs: annotationForm.endMs === '' ? null : Number(annotationForm.endMs),
      });
      await openDetail(selected.practiceRecordId);
      setStatus('标注已保存');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  async function deleteAnnotation(annotationId) {
    setLoading(true);
    try {
      await scoreApi.removeAnnotation(annotationId);
      await openDetail(selected.practiceRecordId);
      setStatus('标注已删除');
    } catch (error) {
      setStatus(error.message);
    } finally {
      setLoading(false);
    }
  }

  const score = selected?.score;
  const syllables = score?.syllableAnalysis || [];

  return (
    <>
      <header className="topbar">
        <div>
          <h1>评分记录与人工标注</h1>
          <p>听学习者录音，点时间轴定位问题音节，标注后进入模型校准数据集</p>
        </div>
        <button className="icon-button" onClick={loadScores} disabled={loading} title="刷新">
          <RefreshCw size={18} />
        </button>
      </header>

      {status && <p className="status-line">{status}</p>}

      <section className="scores-panel">
        <h2>最近评分记录</h2>
        {scores.length === 0 ? (
          <p>暂无评分记录。</p>
        ) : (
          <div className="score-list">
            {scores.map((item) => (
              <button
                key={item.practiceRecordId}
                className={`score-item${selected?.practiceRecordId === item.practiceRecordId ? ' score-active' : ''}`}
                onClick={() => openDetail(item.practiceRecordId)}
              >
                <strong>{item.hanzi}</strong>
                <span>{item.pinyin}</span>
                <b>{Number(item.overallScore).toFixed(1)}</b>
              </button>
            ))}
          </div>
        )}
      </section>

      {selected && (
        <section className="detail-panel">
          <div className="panel-title">
            <Headphones size={18} />
            <h2>练习详情与人工标注</h2>
          </div>

          <div className="detail-grid">
            <div>
              <h3>{selected.corpusItem.hanzi}</h3>
              <p>{selected.corpusItem.pinyin}</p>
              <p>类型：{typeLabel(selected.corpusItem.type)}</p>
              <p>时间：{new Date(selected.createdAt).toLocaleString()}</p>
              <p>模型：{score?.modelVersion || '—'}</p>
              {selected.audio?.storagePath ? (
                <audio
                  ref={audioRef}
                  controls
                  src={assetUrl(selected.audio.storagePath)}
                  onTimeUpdate={(event) => setCurrentTimeMs(event.target.currentTime * 1000)}
                />
              ) : (
                <p>暂无录音文件</p>
              )}
            </div>
            <div className="score-metrics">
              <span>
                总分 <b>{Number(score?.overallScore || 0).toFixed(1)}</b>
              </span>
              <span>
                准确度 <b>{Number(score?.accuracyScore || 0).toFixed(1)}</b>
              </span>
              <span>
                流利度 <b>{Number(score?.fluencyScore || 0).toFixed(1)}</b>
              </span>
              <span>
                声调 <b>{Number(score?.toneScore || 0).toFixed(1)}</b>
              </span>
            </div>
          </div>

          {syllables.length > 0 ? (
            <div className="timeline-wrap">
              <div className="timeline-head">
                <strong>音节时间轴</strong>
                <span>点色块可定位并预填标注</span>
              </div>
              <SyllableTimeline
                syllables={syllables}
                durationMs={selected.audio?.durationMs || 0}
                currentTimeMs={currentTimeMs}
                onPick={pickSyllable}
              />
              <p className="legend">
                <i className="good" /> ≥80
                <i className="warn" /> 60-79
                <i className="bad" /> &lt;60
                <span className="legend-hint">带圆点的音段：实际声调与期望不一致</span>
              </p>
              <div className="syllable-table">
                {syllables.map((item, index) => (
                  <button
                    key={`${item.syllable}-${index}`}
                    type="button"
                    className="syllable-cell"
                    onClick={() => pickSyllable(item)}
                  >
                    <strong>{item.hanzi || item.syllable}</strong>
                    <span>{item.syllable}</span>
                    <small>
                      {toneLabel(item.expectedTone)} → {toneLabel(item.predictedTone)}
                    </small>
                    <b>{Math.round(Number(item.toneScore) || 0)}</b>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <p className="muted-cell">这条记录没有音节级分析（可能是旧数据）。</p>
          )}

          {Array.isArray(score?.feedback) && score.feedback.length > 0 && (
            <ul className="feedback-list">
              {score.feedback.map((text, index) => (
                <li key={index}>{typeof text === 'string' ? text : JSON.stringify(text)}</li>
              ))}
            </ul>
          )}

          <form className="annotation-form" onSubmit={submitAnnotation}>
            <label>
              错误类型
              <select
                value={annotationForm.errorType}
                onChange={(event) => setAnnotationForm({ ...annotationForm, errorType: event.target.value })}
              >
                <option value="initial">声母错误</option>
                <option value="final">韵母错误</option>
                <option value="tone">声调错误</option>
                <option value="fluency">流利度问题</option>
                <option value="pronunciation">整体发音问题</option>
                <option value="other">其他</option>
              </select>
            </label>
            <label>
              开始毫秒
              <input
                type="number"
                value={annotationForm.startMs}
                onChange={(event) => setAnnotationForm({ ...annotationForm, startMs: event.target.value })}
              />
            </label>
            <label>
              结束毫秒
              <input
                type="number"
                value={annotationForm.endMs}
                onChange={(event) => setAnnotationForm({ ...annotationForm, endMs: event.target.value })}
              />
            </label>
            <label>
              备注
              <input
                value={annotationForm.note}
                onChange={(event) => setAnnotationForm({ ...annotationForm, note: event.target.value })}
              />
            </label>
            <button className="primary" type="submit" disabled={loading}>
              保存标注
            </button>
          </form>

          <div className="annotation-list">
            {(selected.annotations || []).map((annotation) => (
              <div key={annotation.id} className="annotation-item">
                <strong>{errorTypeLabel(annotation.errorType)}</strong>
                <span>
                  {annotation.startMs ?? '-'}ms - {annotation.endMs ?? '-'}ms
                </span>
                <p>{annotation.note || '无备注'}</p>
                <button
                  className="danger"
                  type="button"
                  onClick={() => deleteAnnotation(annotation.id)}
                  title="删除标注"
                >
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}
