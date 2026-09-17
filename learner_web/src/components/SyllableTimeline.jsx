import { useEffect, useRef, useState } from 'react';
import { toneClass } from './SyllableFeedback.jsx';

/**
 * 音节时间轴：按 syllableAnalysis 的 startMs/endMs 在一条横轴上铺出色块。
 * 用纯 div 定位实现（不引图表库），色块宽度和位置都按真实时间比例算，
 * 学习者一眼能看出是哪一段读飘了。
 */
export default function SyllableTimeline({ syllables = [], currentTimeMs = 0, durationMs = 0 }) {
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
        const span = Math.max(((end - start) / total) * 100, 4);
        const active = currentTimeMs >= start && currentTimeMs < end;
        return (
          <div
            key={`${item.syllable}-${index}`}
            className={`timeline-block ${toneClass(item.toneScore)}${active ? ' active' : ''}`}
            style={{ left: `${left}%`, width: `${span}%` }}
            title={`${item.hanzi || ''} ${item.syllable || ''} ${Math.round(start)}-${Math.round(end)}ms`}
          >
            <span>{item.hanzi || item.syllable}</span>
          </div>
        );
      })}
      {width > 0 && <div className="timeline-playhead" style={{ left: `${Math.min(100, (currentTimeMs / total) * 100)}%` }} />}
    </div>
  );
}
