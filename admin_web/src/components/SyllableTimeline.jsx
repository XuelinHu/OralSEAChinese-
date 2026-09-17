import { useEffect, useRef, useState } from 'react';

// 与学习者端一致的配色阈值：≥80 绿 / 60-79 黄 / <60 红。
function toneClass(toneScore) {
  const score = Number(toneScore) || 0;
  if (score >= 80) return 'good';
  if (score >= 60) return 'warn';
  return 'bad';
}

export function toneLabel(tone) {
  return { 1: '一声', 2: '二声', 3: '三声', 4: '四声', 5: '轻声' }[tone] || '—';
}

/**
 * 音节时间轴：纯 div 按 startMs/endMs 铺色块，不引图表库。
 * 点击某个音段就把它预填进标注表单——老师听到问题音时不用手抄时间码。
 */
export default function SyllableTimeline({ syllables = [], durationMs = 0, currentTimeMs = 0, onPick }) {
  const containerRef = useRef(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return undefined;
    const update = () => setWidth(element.clientWidth);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  if (!syllables.length) return null;

  const last = syllables[syllables.length - 1];
  const total = Math.max(durationMs || 0, Number(last.endMs) || 0, 1);

  return (
    <div className="timeline" ref={containerRef}>
      {syllables.map((item, index) => {
        const start = Number(item.startMs) || 0;
        const end = Number(item.endMs) || start + 1;
        const left = (start / total) * 100;
        const span = Math.max(((end - start) / total) * 100, 3);
        const active = currentTimeMs >= start && currentTimeMs < end;
        const mismatch =
          item.expectedTone && item.predictedTone && item.expectedTone !== item.predictedTone;
        return (
          <button
            key={`${item.syllable}-${index}`}
            type="button"
            className={`timeline-block ${toneClass(item.toneScore)}${active ? ' active' : ''}`}
            style={{ left: `${left}%`, width: `${span}%` }}
            title={[
              `${item.hanzi || ''} ${item.syllable || ''}`,
              `${Math.round(start)}–${Math.round(end)}ms`,
              `期望${toneLabel(item.expectedTone)} / 实际${toneLabel(item.predictedTone)}`,
              `声调分 ${Math.round(Number(item.toneScore) || 0)}`,
              item.message || '',
            ]
              .filter(Boolean)
              .join(' · ')}
            onClick={() => onPick?.(item)}
          >
            <span>{item.hanzi || item.syllable}</span>
            {mismatch && <i className="timeline-flag" />}
          </button>
        );
      })}
      {width > 0 && (
        <div
          className="timeline-playhead"
          style={{ left: `${Math.min(100, (currentTimeMs / total) * 100)}%` }}
        />
      )}
    </div>
  );
}
