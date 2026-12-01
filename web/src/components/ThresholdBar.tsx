import { AGE_BANDS, NEWS2, type AgeBand } from '../lib/clinical';

/** The count and its 90% range placed on the clinical scale for the chosen age. */
export function ThresholdBar({ band, rr, hw }: { band: AgeBand; rr: number | null; hw: number | null }) {
  const b = AGE_BANDS.find((x) => x.id === band)!;
  const thr = b.threshold;
  const max = thr ? Math.max(thr + 30, Math.ceil(((rr ?? 0) + (hw ?? 0) + 6) / 10) * 10) : Math.max(40, Math.ceil(((rr ?? 0) + (hw ?? 0) + 4) / 10) * 10);
  const P = (v: number) => `${(Math.min(Math.max(v, 0), max) / max) * 100}%`;
  const zones = thr
    ? [{ lo: 0, hi: thr, cls: 'z0', label: 'not fast' }, { lo: thr, hi: max, cls: 'z3', label: 'fast breathing' }]
    : NEWS2.map((z) => ({ lo: z.lo, hi: Math.min(z.hi, max), cls: `z${z.score}`, label: String(z.score) }));
  const ticks = thr ? [0, thr, max] : [0, 9, 12, 21, 25, max];
  return (
    <div className="tbar">
      <div className="track">
        {zones.map((z) => (
          <div key={z.lo} className={`zone ${z.cls}`} style={{ left: P(z.lo), width: `calc(${P(z.hi)} - ${P(z.lo)})` }}>
            <span>{thr ? z.label : `NEWS2 ${z.label}`}</span>
          </div>
        ))}
        {rr !== null && hw !== null && (
          <>
            <div className="range" style={{ left: P(rr - hw), width: `calc(${P(rr + hw)} - ${P(rr - hw)})` }} />
            <div className="pin" style={{ left: P(rr) }} />
          </>
        )}
      </div>
      <div className="ticks num">
        {ticks.map((t) => <span key={t} style={{ left: P(t) }}>{t}</span>)}
      </div>
      <style>{`
        .tbar { position: relative; padding-bottom: 18px; }
        .tbar .track { position: relative; height: 34px; border-radius: 7px; overflow: hidden; background: var(--sunk); }
        .tbar .zone { position: absolute; top: 0; bottom: 0; display: flex; align-items: center; padding-left: 8px;
          font: 500 10.5px/1 var(--mono); letter-spacing: .04em; text-transform: uppercase; color: var(--ink-3);
          border-right: 1px solid var(--paper); overflow: hidden; white-space: nowrap; }
        .tbar .z0 { background: var(--sunk); }
        .tbar .z1 { background: var(--warn-soft); }
        .tbar .z2 { background: color-mix(in srgb, var(--warn-soft) 55%, var(--alert-soft)); }
        .tbar .z3 { background: var(--alert-soft); color: var(--alert); }
        .tbar .range { position: absolute; top: 7px; bottom: 7px; border-radius: 4px; background: var(--ink); opacity: .22; transition: all .4s; }
        .tbar .pin { position: absolute; top: 3px; bottom: 3px; width: 3px; margin-left: -1.5px; border-radius: 2px; background: var(--ink); transition: left .4s; }
        .tbar .ticks { position: relative; height: 14px; margin-top: 4px; font-size: 11px; color: var(--ink-3); }
        .tbar .ticks span { position: absolute; transform: translateX(-50%); }
        .tbar .ticks span:first-child { transform: none; }
        .tbar .ticks span:last-child { transform: translateX(-100%); }
      `}</style>
    </div>
  );
}
