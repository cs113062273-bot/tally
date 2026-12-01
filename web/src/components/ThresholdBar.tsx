/** The count and its 90% range placed on the clinical scale for the chosen age. */
export function ThresholdBar({ threshold, rr, hw }: { threshold: number; rr: number | null; hw: number | null }) {
  const max = Math.max(threshold + 30, Math.ceil(((rr ?? 0) + (hw ?? 0) + 6) / 10) * 10);
  const P = (v: number) => `${(Math.min(Math.max(v, 0), max) / max) * 100}%`;
  const zones = [
    { lo: 0, hi: threshold, cls: 'z0', label: `Below ${threshold}` },
    { lo: threshold, hi: max, cls: 'z3', label: `≥ ${threshold}/min` },
  ];
  return (
    <div className="tbar">
      <div className="track">
        {zones.map((z) => (
          <div key={z.lo} className={`zone ${z.cls}`} style={{ left: P(z.lo), width: `calc(${P(z.hi)} - ${P(z.lo)})` }}>
            <span>{z.label}</span>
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
        {[0, threshold, max].map((t) => <span key={t} style={{ left: P(t) }}>{t}</span>)}
      </div>
      <style>{`
        .tbar { position: relative; padding-bottom: 18px; }
        .tbar .track { position: relative; height: 34px; border-radius: 7px; overflow: hidden; background: var(--sunk); }
        .tbar .zone { position: absolute; top: 0; bottom: 0; display: flex; align-items: center; padding-left: 8px;
          font: 500 10.5px/1 var(--mono); letter-spacing: .04em; text-transform: uppercase; color: var(--ink-3);
          border-right: 1px solid var(--paper); overflow: hidden; white-space: nowrap; }
        .tbar .z0 { background: var(--sunk); }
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
