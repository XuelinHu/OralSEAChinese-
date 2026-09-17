// 音节级反馈色块：每个音节给「汉字 + 拼音 + 声调」，按声调得分着色。
// 管理端的音节时间轴用同一套配色，学习者看到的颜色和老师标注时一致。

export const TONES = { 1: '一声', 2: '二声', 3: '三声', 4: '四声', 5: '轻声', 0: '' };

export function toneClass(toneScore) {
  const score = Number(toneScore) || 0;
  if (score >= 80) return 'good';
  if (score >= 60) return 'warn';
  return 'bad';
}

export default function SyllableFeedback({ syllables = [], onSelect }) {
  if (!syllables.length) return null;

  return (
    <div className="syllable-row">
      {syllables.map((item, index) => {
        const expected = TONES[item.expectedTone] || '—';
        const predicted = TONES[item.predictedTone] || '—';
        const mismatch =
          item.expectedTone && item.predictedTone && item.expectedTone !== item.predictedTone;
        const className = `syllable-chip ${toneClass(item.toneScore)}${
          onSelect ? ' selectable' : ''
        }`;
        const content = (
          <>
            <strong>{item.hanzi || item.syllable}</strong>
            <span className="syllable-pinyin">{item.syllable}</span>
            <span className="syllable-tone">{mismatch ? `${expected} → ${predicted}` : expected}</span>
            {item.message && <span className="syllable-message">{item.message}</span>}
          </>
        );

        return onSelect ? (
          <button
            key={`${item.syllable}-${index}`}
            type="button"
            className={className}
            onClick={() => onSelect(item)}
          >
            {content}
          </button>
        ) : (
          <div key={`${item.syllable}-${index}`} className={className}>
            {content}
          </div>
        );
      })}
    </div>
  );
}
