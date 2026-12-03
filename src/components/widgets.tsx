"use client";
// Small SVG widgets: sparkline, circular gauge, timeline bars.

export function Sparkline({ values, zero = false, w = 92, h = 26 }: { values: number[]; zero?: boolean; w?: number; h?: number }) {
  if (values.length < 2) return <svg width={w} height={h} className="spark"><line x1={0} y1={h / 2} x2={w} y2={h / 2} stroke="rgba(255,255,255,.12)" strokeDasharray="2 3" /></svg>;
  let min = Math.min(...values), max = Math.max(...values);
  if (zero) { min = Math.min(min, 0); max = Math.max(max, 0); }
  if (max === min) { max += 1; min -= 1; }
  const x = (i: number) => (i / (values.length - 1)) * w;
  const y = (v: number) => h - 2 - ((v - min) / (max - min)) * (h - 4);
  const d = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const area = `${d} L${w},${h} L0,${h} Z`;
  const last = values[values.length - 1];
  return (
    <svg width={w} height={h} className="spark">
      <defs>
        <linearGradient id="sg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.45" />
          <stop offset="100%" stopColor="#f59e0b" stopOpacity="0" />
        </linearGradient>
      </defs>
      {zero && <line x1={0} x2={w} y1={y(0)} y2={y(0)} stroke="rgba(255,255,255,.15)" strokeDasharray="2 3" />}
      <path d={area} fill="url(#sg)" />
      <path d={d} fill="none" stroke="#fbbf24" strokeWidth={1.4} />
      <circle cx={w} cy={y(last)} r={2.6} fill="#fde68a" style={{ filter: "drop-shadow(0 0 4px #f59e0b)" }} />
    </svg>
  );
}

export function Gauge({ value, label, sub, color, size = 108 }: { value: number; label: string; sub: string; color: string; size?: number }) {
  const r = size / 2 - 9, c = size / 2;
  const start = Math.PI * 0.75, sweep = Math.PI * 1.5;
  const arc = (frac: number) => {
    const a0 = start, a1 = start + sweep * Math.max(0.0001, Math.min(1, frac));
    const p = (a: number) => [c + r * Math.cos(a), c + r * Math.sin(a)];
    const [x0, y0] = p(a0), [x1, y1] = p(a1);
    return `M${x0},${y0} A${r},${r} 0 ${a1 - a0 > Math.PI ? 1 : 0} 1 ${x1},${y1}`;
  };
  const ticks = Array.from({ length: 28 }, (_, i) => {
    const a = start + (sweep * i) / 27;
    return [c + (r + 5) * Math.cos(a), c + (r + 5) * Math.sin(a), c + (r + 2) * Math.cos(a), c + (r + 2) * Math.sin(a)];
  });
  return (
    <svg width={size} height={size} className="gauge">
      {ticks.map(([x1, y1, x2, y2], i) => <line key={i} x1={x1} y1={y1} x2={x2} y2={y2} stroke="rgba(255,255,255,.18)" strokeWidth={1} />)}
      <path d={arc(1)} stroke="rgba(255,255,255,.08)" strokeWidth={7} fill="none" strokeLinecap="round" />
      <path d={arc(value)} stroke={color} strokeWidth={7} fill="none" strokeLinecap="round" style={{ filter: `drop-shadow(0 0 6px ${color})` }} />
      <text x={c} y={c + 2} textAnchor="middle" className="gauge-v">{label}</text>
      <text x={c} y={c + 18} textAnchor="middle" className="gauge-s">{sub}</text>
    </svg>
  );
}

export function Timeline({ counts, start, end, h = 54 }: { counts: number[]; start: number; end: number; h?: number }) {
  const max = Math.max(1, ...counts);
  const n = counts.length;
  const fmt = (t: number) => new Date(t).toISOString().slice(5, 13).replace("T", " ") + "h";
  return (
    <div className="timeline">
      <svg width="100%" height={h} viewBox={`0 0 ${n * 10} ${h}`} preserveAspectRatio="none">
        {Array.from({ length: 4 }, (_, i) => <line key={i} x1={0} x2={n * 10} y1={(h / 4) * i + 0.5} y2={(h / 4) * i + 0.5} stroke="rgba(255,255,255,.05)" />)}
        {counts.map((v, i) => {
          const bh = v ? Math.max(3, (v / max) * (h - 4)) : 1.5;
          return <rect key={i} x={i * 10 + 2} y={h - bh} width={6} height={bh} rx={1} fill={v ? "#86efac" : "rgba(255,255,255,.08)"} opacity={v ? 0.9 : 1} />;
        })}
      </svg>
      <div className="tl-axis mono"><span>{fmt(start)}</span><span>{counts.reduce((a, b) => a + b, 0)} reports</span><span>{fmt(end)}</span></div>
    </div>
  );
}
