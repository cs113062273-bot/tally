import { useMemo, useRef } from 'react';
import { lin, ticks, Tooltip, useTip, XAxis, YGrid } from './kit';

export interface ClipRow { k: string; s: string; ref: number; fft: number; rr: number; hw: number; ok: boolean; c: boolean; u?: number }

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** Share of counts within ±2 and ±5 /min: two panels, one bar per method. */
export function WithinBars({ rows }: { rows: { name: string; note: string; w2: number; w5: number; ours: boolean }[] }) {
  const W = 1176, rowH = 46, top = 34, labelW = 300, gap = 48;
  const panelW = (W - labelW - gap) / 2;
  const H = top + rows.length * rowH + 8;
  const panels = [{ key: 'w2' as const, title: 'Within ±2 breaths/min' }, { key: 'w5' as const, title: 'Within ±5 breaths/min' }];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Share of counts within 2 and 5 breaths per minute">
      {rows.map((r, i) => (
        <g key={r.name} transform={`translate(0, ${top + i * rowH})`}>
          <text x={0} y={17} className="row-name">{r.name}</text>
          <text x={0} y={34} className="row-note">{r.note}</text>
        </g>
      ))}
      {panels.map((p, j) => {
        const x0 = labelW + j * (panelW + gap);
        const x = lin(0, 1, x0, x0 + panelW - 50);
        return (
          <g key={p.key}>
            <text x={x0} y={14} className="panel-title">{p.title}</text>
            {[0, 0.5, 1].map((t) => <line key={t} x1={x(t)} x2={x(t)} y1={top - 6} y2={H - 4} className="grid" />)}
            {rows.map((r, i) => {
              const v = r[p.key], y = top + i * rowH + 8;
              const w = x(v) - x0;
              return (
                <g key={r.name}>
                  <path d={`M${x0},${y} h${w - 4} a4,4 0 0 1 4,4 v16 a4,4 0 0 1 -4,4 h${-(w - 4)} z`}
                    className={r.ours ? 'm-ours' : 'm-ref'} />
                  <text x={x(v) + 8} y={y + 17} className="bar-val">{pct(v)}</text>
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}

/** Bland–Altman: difference (Tally − annotated count) against their mean. */
export function BlandAltman({ clips }: { clips: ClipRow[] }) {
  const W = 1176, H = 420, L = 56, R = 20, T = 24, B = 48;
  const { tip, show, hide } = useTip();
  const box = useRef<HTMLDivElement>(null);
  const x = lin(10, 50, L, W - R), y = lin(-20, 20, H - B, T);
  const acc = clips.filter((c) => c.ok);
  const d = acc.map((c) => c.rr - c.ref);
  const bias = d.reduce((a, b) => a + b, 0) / d.length;
  const sd = Math.sqrt(d.reduce((a, b) => a + (b - bias) ** 2, 0) / (d.length - 1));
  const clampY = (v: number) => Math.max(-20, Math.min(20, v));
  const pts = [...clips].sort((a, b) => Number(a.ok) - Number(b.ok));
  return (
    <div className="chart-box" ref={box} onMouseLeave={hide}>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Bland–Altman agreement plot">
        <YGrid y={y} values={ticks(-20, 20, 4)} x0={L} x1={W - R} fmt={(v) => (v > 0 ? `+${v}` : String(v))} label="Tally − annotated count (/min)" />
        <XAxis x={x} y={H - B} values={ticks(10, 50, 8)} label="Mean of the two (/min)" w={W - R} />
        <line x1={L} x2={W - R} y1={y(0)} y2={y(0)} className="zero" />
        {[bias - 1.96 * sd, bias + 1.96 * sd].map((v, i) => (
          <g key={i}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} className="loa" />
            <text x={W - R} y={y(v) - 6} textAnchor="end" className="ann">{i ? 'upper' : 'lower'} 95% limit, readings given {v > 0 ? '+' : ''}{v.toFixed(1)}</text>
          </g>
        ))}
        {pts.map((c) => {
          const dv = c.rr - c.ref, cx = x((c.rr + c.ref) / 2), cy = y(clampY(dv));
          const clipped = Math.abs(dv) > 20;
          return (
            <g key={c.k}
              onMouseEnter={(e) => {
                const r = box.current!.getBoundingClientRect();
                show({ x: e.clientX - r.left, y: e.clientY - r.top, body: (
                  <>
                    <b>Clip {c.k.replace('AIR_125_', 'A·').replace('AIR_400_', 'B·')}</b>
                    <span>Annotated <em className="num">{c.ref.toFixed(1)}</em></span>
                    <span>Tally <em className="num">{c.rr.toFixed(1)}</em> ± {c.hw.toFixed(1)}</span>
                    <span>{c.ok ? 'Reading given' : 'Recount requested'}</span>
                  </>) });
              }}>
              <circle cx={cx} cy={cy} r={9} className="hit" />
              {clipped
                ? <path d={dv > 0 ? `M${cx - 5},${cy + 5} L${cx},${cy - 4} L${cx + 5},${cy + 5}z` : `M${cx - 5},${cy - 5} L${cx},${cy + 4} L${cx + 5},${cy - 5}z`} className={c.ok ? 'dot-ok' : 'dot-no'} />
                : <circle cx={cx} cy={cy} r={4} className={c.ok ? 'dot-ok' : 'dot-no'} />}
            </g>
          );
        })}
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

/** Mean error of the counts kept when clips are ranked by the difficulty model's uncertainty score (u). */
export function RiskCoverage({ clips }: { clips: ClipRow[] }) {
  const W = 560, H = 320, L = 52, R = 16, T = 28, B = 48;
  const { tip, show, hide } = useTip();
  const box = useRef<HTMLDivElement>(null);
  const curve = useMemo(() => {
    const rel = (c: ClipRow) => c.u ?? c.hw;
    const s = [...clips].sort((a, b) => rel(a) - rel(b));
    const out: { kept: number; mae: number; w2: number; thr: number }[] = [];
    let se = 0, n2 = 0;
    s.forEach((c, i) => {
      const e = Math.abs(c.rr - c.ref);
      se += e; n2 += e <= 2 ? 1 : 0;
      if (i >= 39) out.push({ kept: (i + 1) / s.length, mae: se / (i + 1), w2: n2 / (i + 1), thr: rel(c) });
    });
    return out;
  }, [clips]);
  const yMax = Math.max(2, Math.ceil(Math.max(...curve.map((p) => p.mae))));
  const x = lin(0.1, 1, L, W - R), y = lin(0, yMax, H - B, T);
  const op = curve.reduce((a, b) => (Math.abs(b.kept - 0.6) < Math.abs(a.kept - 0.6) ? b : a));
  const path = curve.map((p, i) => `${i ? 'L' : 'M'}${x(p.kept)},${y(Math.min(p.mae, yMax))}`).join('');
  return (
    <div className="chart-box" ref={box} onMouseLeave={hide}
      onMouseMove={(e) => {
        const r = box.current!.getBoundingClientRect();
        const sx = ((e.clientX - r.left) / r.width) * W;
        const k = Math.min(1, Math.max(curve[0].kept, ((sx - L) / (W - R - L)) * 0.9 + 0.1));
        const p = curve.reduce((a, b) => (Math.abs(b.kept - k) < Math.abs(a.kept - k) ? b : a));
        show({ x: (x(p.kept) / W) * r.width, y: (y(p.mae) / H) * r.height, body: (
          <>
            <b>Keep {pct(p.kept)} of counts</b>
            <span>Error <em className="num">{p.mae.toFixed(2)}</em> /min</span>
            <span>Within ±2: <em className="num">{pct(p.w2)}</em></span>
          </>) });
      }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Error against share of counts kept">
        <YGrid y={y} values={ticks(0, yMax, 4)} x0={L} x1={W - R}  label="Mean error of kept counts (/min)" />
        <XAxis x={x} y={H - B} values={[0.2, 0.4, 0.6, 0.8, 1]} fmt={pct} label="Share of counts given a reading" w={W - R} />
        <path d={`${path}L${x(1)},${y(0)}L${x(curve[0].kept)},${y(0)}z`} className="area" />
        <path d={path} className="line" />
        <line x1={x(op.kept)} x2={x(op.kept)} y1={y(0)} y2={y(op.mae)} className="op-rule" />
        <circle cx={x(op.kept)} cy={y(op.mae)} r={5} className="end-dot" />
        <text x={x(op.kept) - 6} y={y(op.mae) - 26} textAnchor="middle" className="ann">Most confident {pct(op.kept)}: error {op.mae.toFixed(2)}</text>
        <circle cx={x(1)} cy={y(Math.min(curve[curve.length - 1].mae, yMax))} r={4} className="end-dot muted" />
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

/** Tally against the annotated rate across time-scaled clips, with the IMCI thresholds. */
export function RateScatter({ points, title = (p) => `Played at ${p.s}× speed`, refLabel = 'Annotated' }: {
  points: { r: number; e: number; ok: boolean; s: number; t?: string }[];
  title?: (p: { s: number; t?: string }) => string; refLabel?: string;
}) {
  const W = 620, H = 470, L = 52, R = 16, T = 20, B = 48, MAX = 100;
  const { tip, show, hide } = useTip();
  const box = useRef<HTMLDivElement>(null);
  const x = lin(0, MAX, L, W - R), y = lin(0, MAX, H - B, T);
  const cl = (v: number) => Math.min(MAX, Math.max(0, v));
  const pts = [...points].sort((a, b) => Number(a.ok) - Number(b.ok));
  return (
    <div className="chart-box" ref={box} onMouseLeave={hide}>
      <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Tally against annotated rate, 11 to 90 breaths per minute">
        <YGrid y={y} values={[0, 20, 40, 60, 80, 100]} x0={L} x1={W - R} label="Tally (/min)" />
        <XAxis x={x} y={H - B} values={[0, 20, 40, 60, 80, 100]} label={`${refLabel} rate (/min)`} w={W - R} />
        {[40, 50, 60].map((t) => (
          <g key={t}>
            <line x1={x(t)} x2={x(t)} y1={y(0)} y2={y(MAX)} className="thr" />
            <text x={x(t) + 4} y={y(MAX) + 12} className="ann small">{t}</text>
          </g>
        ))}
        <line x1={x(0)} y1={y(0)} x2={x(MAX)} y2={y(MAX)} className="zero" />
        {pts.map((p, i) => (
          <circle key={i} cx={x(cl(p.r))} cy={y(cl(p.e))} r={p.ok ? 2.6 : 2.4} className={p.ok ? 'dot-ok sm' : 'dot-no sm'}
            onMouseEnter={(ev) => {
              const r = box.current!.getBoundingClientRect();
              show({ x: ev.clientX - r.left, y: ev.clientY - r.top, body: (
                <>
                  <b>{title(p)}</b>
                  <span>{refLabel} <em className="num">{p.r.toFixed(1)}</em></span>
                  <span>Tally <em className="num">{p.e.toFixed(1)}</em></span>
                  <span>{p.ok ? 'Reading given' : 'Recount requested'}</span>
                </>) });
            }} />
        ))}
      </svg>
      <Tooltip tip={tip} />
    </div>
  );
}

export interface CallRow { name: string; note: string; fast: number; notfast: number; recount: number; positive: boolean }

/** FAST / NOT FAST / RECOUNT shares over every clip in a group (recounts included), one bar per row. */
export function CallBars({ rows }: { rows: CallRow[] }) {
  const W = 1176, rowH = 58, top = 8, labelW = 330, x0 = labelW, x1 = W - 8, gap = 2;
  const H = top + rows.length * rowH;
  const x = lin(0, 1, x0, x1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="chart" role="img" aria-label="Fast, not fast and recount calls for each group of children">
      {rows.map((r, i) => {
        const n = r.fast + r.notfast + r.recount;
        const order = (r.positive ? ['fast', 'recount', 'notfast'] : ['notfast', 'recount', 'fast']) as ('fast' | 'notfast' | 'recount')[];
        let acc = 0;
        const y = top + i * rowH;
        return (
          <g key={r.name + i}>
            <text x={0} y={y + 20} className="row-name">{r.name}</text>
            <text x={0} y={y + 37} className="row-note">{r.note}</text>
            {order.map((k, j) => {
              const v = r[k] / n;
              const xa = x(acc), xb = x(acc + v);
              acc += v;
              if (v <= 0) return null;
              const w = Math.max(xb - xa - (j < 2 ? gap : 0), 1);
              const miss = k === 'notfast' && r.positive;
              const label = `${r[k]}${w > 120 ? ` · ${Math.round(v * 100)}%` : ''}`;
              return (
                <g key={k}>
                  <rect x={xa} y={y + 6} width={w} height={34} rx={4} className={`call-${k}${miss ? ' miss' : ''}`} />
                  {w > 26 && <text x={xa + 8} y={y + 28} className={`call-val ${k}`}>{label}</text>}
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}
