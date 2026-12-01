// Minimal SVG chart kit: linear scales, axes, hover tooltip. Colors come from CSS tokens.
import { useState, type ReactNode } from 'react';

export const lin = (d0: number, d1: number, r0: number, r1: number) => (v: number) => r0 + ((v - d0) / (d1 - d0)) * (r1 - r0);

export function ticks(lo: number, hi: number, n = 5): number[] {
  const step0 = (hi - lo) / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0)!;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

export interface Tip { x: number; y: number; body: ReactNode }

export function useTip() {
  const [tip, setTip] = useState<Tip | null>(null);
  return { tip, show: (t: Tip) => setTip(t), hide: () => setTip(null) };
}

export function Tooltip({ tip }: { tip: Tip | null }) {
  if (!tip) return null;
  return <div className="tip" style={{ left: tip.x, top: tip.y }}>{tip.body}</div>;
}

export function XAxis({ x, y, values, fmt = String, label, w }: {
  x: (v: number) => number; y: number; values: number[]; fmt?: (v: number) => string; label?: string; w: number;
}) {
  return (
    <g className="axis">
      {values.map((v) => (
        <text key={v} x={x(v)} y={y + 18} textAnchor="middle">{fmt(v)}</text>
      ))}
      {label && <text x={w} y={y + 38} textAnchor="end" className="axis-label">{label}</text>}
    </g>
  );
}

export function YGrid({ y, values, x0, x1, fmt = String, label }: {
  y: (v: number) => number; values: number[]; x0: number; x1: number; fmt?: (v: number) => string; label?: string;
}) {
  return (
    <g className="axis">
      {values.map((v) => (
        <g key={v}>
          <line x1={x0} x2={x1} y1={y(v)} y2={y(v)} className="grid" />
          <text x={x0 - 8} y={y(v) + 4} textAnchor="end">{fmt(v)}</text>
        </g>
      ))}
      {label && <text x={x0} y={y(values[values.length - 1]) - 14} className="axis-label">{label}</text>}
    </g>
  );
}
