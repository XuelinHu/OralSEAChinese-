import { TONES } from './SyllableFeedback.jsx';

const METRICS = [
  { key: 'overallScore', label: '总分' },
  { key: 'accuracyScore', label: '准确度' },
  { key: 'fluencyScore', label: '流利度' },
  { key: 'toneScore', label: '声调' },
];

export function scoreTone(value) {
  const score = Number(value) || 0;
  if (score >= 80) return 'good';
  if (score >= 60) return 'warn';
  return 'bad';
}

/** 综合四项分数给一句人话结论，学习者不需要自己去解读数字。 */
export function scoreVerdict(score = {}) {
  const overall = Number(score.overallScore) || 0;
  if (overall >= 90) return '非常标准，可以进入下一句了';
  if (overall >= 80) return '读得不错，再注意一下细节';
  if (overall >= 60) return '基本能听懂，声调再练一练';
  return '再听一遍范读，跟着慢慢读';
}

export default function ScoreCard({ score, compact = false }) {
  if (!score) return null;
  const syllables = score.syllableAnalysis || [];

  return (
    <div className={`score-card${compact ? ' score-card-compact' : ''}`}>
      <div className="score-card-head">
        <div className={`score-big ${scoreTone(score.overallScore)}`}>
          {Math.round(Number(score.overallScore) || 0)}
          <small>分</small>
        </div>
        <p className="score-verdict">{scoreVerdict(score)}</p>
      </div>

      <div className="score-metrics">
        {METRICS.slice(1).map(({ key, label }) => {
          const value = Math.round(Number(score[key]) || 0);
          return (
            <div key={key} className="score-metric">
              <span>{label}</span>
              <div className="metric-bar">
                <i className={scoreTone(value)} style={{ width: `${Math.max(4, Math.min(100, value))}%` }} />
              </div>
              <b>{value}</b>
            </div>
          );
        })}
      </div>

      {syllables.length > 0 && (
        <div className="syllable-row">
          {syllables.map((item, index) => {
            const tone = scoreTone(item.toneScore);
            const expected = TONES[item.expectedTone] || '';
            const predicted = TONES[item.predictedTone] || '';
            const mismatch = item.expectedTone && item.predictedTone && item.expectedTone !== item.predictedTone;
            return (
              <div key={`${item.syllable}-${index}`} className={`syllable-chip ${tone}`}>
                <strong>{item.hanzi || item.syllable}</strong>
                <span className="syllable-pinyin">{item.syllable}</span>
                <span className="syllable-tone">
                  {mismatch ? `${expected}→${predicted}` : expected || '—'}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {Array.isArray(score.feedback) && score.feedback.length > 0 && (
        <ul className="feedback-list">
          {score.feedback.map((text, index) => (
            <li key={index}>{typeof text === 'string' ? text : JSON.stringify(text)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
