/** 麦克风电平条：录得进去、有没有声音，学习者要能一眼看见。 */
export default function LevelMeter({ level = 0, active = false }) {
  // RMS 一般在 0~0.35 之间，乘 3 放大到肉眼可见的区间。
  const bars = 12;
  const filled = active ? Math.min(bars, Math.round(Math.min(level * 3, 1) * bars)) : 0;

  return (
    <div className={`level-meter${active ? ' active' : ''}`} aria-hidden="true">
      {Array.from({ length: bars }, (_, index) => (
        <i key={index} className={index < filled ? 'on' : ''} />
      ))}
    </div>
  );
}
