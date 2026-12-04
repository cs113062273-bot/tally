import { useMemo } from 'react';
import type { Snapshot } from '../engine/worker';
import { markedRegion, type RegionName, type RegionPoint } from '../engine/reviewEvidence';
import { Trace } from './Trace';

const AXES = ['Horizontal', 'Vertical', 'Expansion', 'Rotation'];
const W = 360;
const H = 92;
const NO_EVENTS: number[] = [];

export function FrequencyEvidence({ result, threshold }: { result: Snapshot; threshold?: number }) {
  const { spectrum, rhythms, octave } = result.evidence;
  if (!spectrum.length) return null;
  const maxRate = spectrum[spectrum.length - 1].rate;
  const peak = Math.max(...spectrum.map((bin) => bin.strength));
  if (!(peak > 0)) return null;
  const x = (rate: number) => 14 + rate / maxRate * (W - 28);
  const y = (strength: number) => H - 22 - 60 * strength / peak;
  const points = spectrum.map((bin) => `${x(bin.rate)},${y(bin.strength)}`).join(' ');
  const area = `${x(spectrum[0].rate)},${y(0)} ${points} ${x(maxRate)},${y(0)}`;
  const strongest = spectrum.find((bin) => bin.strength === peak)!;
  const inBand = (rate: number) => 0 <= rate && rate <= maxRate;
  return (
    <section className="frequency" aria-label="Frequency evidence">
      <div className="analysis-heading"><h2>Frequency evidence</h2><span>breaths/min</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Weighted motion spectrum, relative strength">
        <defs>
          <linearGradient id="frequency-fill" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--accent)" stopOpacity=".32" />
            <stop offset="100%" stopColor="var(--accent)" stopOpacity=".03" />
          </linearGradient>
        </defs>
        {[15, 30, 45, 60, 75, 90].filter(inBand).map((rate) => (
          <g key={rate}>
            <line className="plot-grid" x1={x(rate)} x2={x(rate)} y1="10" y2={H - 22} />
            <text x={x(rate)} y={H - 5}>{rate}</text>
          </g>
        ))}
        {threshold !== undefined && inBand(threshold) &&
          <line className="plot-threshold" x1={x(threshold)} x2={x(threshold)} y1="9" y2={H - 22}><title>{threshold}/min age cut-off</title></line>}
        <polygon points={area} fill="url(#frequency-fill)" />
        <polyline className="plot-spectrum" points={points} />
        <circle cx={x(strongest.rate)} cy={y(strongest.strength)} r="2.6" fill="var(--accent)" />
        {inBand(result.rr) &&
          <line className="plot-selected" x1={x(result.rr)} x2={x(result.rr)} y1="11" y2={H - 22}><title>Selected rate {result.rr.toFixed(1)}/min</title></line>}
      </svg>
      <div className="rhythms">
        {rhythms.filter((rhythm) => rhythm.strength >= .15).slice(0, 3).map((rhythm, i) => (
          <span key={rhythm.rate} title={`${Math.round(rhythm.strength * 100)}% of strongest spectral peak`}>
            {i === 0 ? 'Strongest' : i === 1 ? 'Other peaks' : <span className="sr-only">Other peak</span>}
            {' '}<b className="num">{rhythm.rate.toFixed(1)}</b>
          </span>
        ))}
        {(octave === 'half' || octave === 'dbl') && <span>{octave === 'half' ? 'Half-rate correction' : 'Double-rate correction'}</span>}
      </div>
      {threshold !== undefined && result.tau !== undefined && result.hFast[String(threshold)] >= result.tau &&
        result.rr < threshold && <p className="faster-evidence">Faster motion near or above the cut-off</p>}
    </section>
  );
}

const REGIONS = ['Chest', 'Belly'] as const;
export function WindowEvidence({ result, time, seek, marks, marking, chooseRegion }: {
  result: Snapshot; time: number; seek: (time: number) => void;
  marks: Partial<Record<RegionName, RegionPoint>>; marking: RegionName | null;
  chooseRegion?: (name: RegionName) => void;
}) {
  const { windows, regions } = result.evidence;
  const marked = useMemo(() => REGIONS.map((label) => ({
    label, point: marks[label], evidence: marks[label] ? markedRegion(result.evidence.regionSignals, marks[label]) : null,
  })), [marks, result]);
  if (!windows.length) return null;
  const index = Math.min(windows.length - 1, Math.floor(Math.max(0, time) / 5));
  const window = windows[index];
  const max = Math.max(.25, ...windows.map((w) => w.margins.reduce((a, b) => Math.max(a, b), 0)));
  const localMax = Math.max(0, ...window.margins);
  const axis = window.margins.indexOf(localMax);
  const eventRate = window.events.length >= 4
    ? 60 * (window.events.length - 1) / (window.events[window.events.length - 1] - window.events[0]) : null;
  return (
    <section className="window-panel" aria-label="Motion timeline">
      <div className="analysis-heading">
        <h2>Frame-edge motion</h2><span className="num">{window.start}–{window.end} s</span>
      </div>
      <div className="motion-track" style={{ gridTemplateColumns: windows.map((w) => `${w.end - w.start}fr`).join(' ') }}>
        {windows.map((w, i) => {
          const value = Math.max(0, ...w.margins);
          const title = `${w.start}–${w.end} s, ${value.toFixed(2)} px RMS${w.jumps ? `, ${w.jumps} frame jumps` : ''}`;
          return <button key={w.start} type="button" aria-pressed={i === index} aria-label={title} title={title}
            onClick={() => seek(w.start)} style={{ backgroundSize: `100% ${80 * value / max}%` }} />;
        })}
      </div>
      <div className="window-values">
        {axis >= 0 && <span>{AXES[axis]} <b className="num">{localMax.toFixed(2)} px</b></span>}
        {window.luminance < 28 && <span>Low light</span>}
        {window.jumps > 0 && <span>Frame jumps <b className="num">{window.jumps}</b></span>}
        {eventRate !== null && <span>From detected events <b className="num">{eventRate.toFixed(1)}/min</b></span>}
      </div>
      {window.events.length > 0 && <details className="region-details">
        <summary>Detected events · {window.events.length}</summary>
        <div className="window-values">
          <span>Time <b className="num">{window.events.map((v) => v.toFixed(1)).join(' · ')} s</b></span>
          {window.intervals.length > 0 && <span>Intervals <b className="num">{window.intervals.map((v) => v.toFixed(1)).join(' · ')} s</b></span>}
        </div>
      </details>}
      {(regions.length > 0 || (chooseRegion && result.evidence.regionSignals.length > 0)) && <details className="region-details">
        <summary>Regional traces <span className="region-note">Separate scales</span></summary>
        {chooseRegion && result.evidence.regionSignals.length > 0 && <div className="region-actions">
          {REGIONS.map((name) => <button key={name} type="button" className="btn" aria-pressed={marking === name}
            onClick={() => chooseRegion(name)}>{marks[name] ? `Move ${name.toLowerCase()} marker` : `Mark ${name.toLowerCase()}`}</button>)}
        </div>}
        {marked.map(({ label, point, evidence }) => {
          if (!point) return null;
          return evidence
            ? <RegionTrace key={label} label={label} peak={evidence.peak} wave={evidence.wave} time={time} />
            : <p key={label} className="region-signal">{label} · too few reliable blocks</p>;
        })}
        {regions.filter(({ label }) => (!marks.Chest && !marks.Belly) || label === 'Frame edge')
          .map(({ label, wave }) => <RegionTrace key={label} label={label} wave={wave} time={time} />)}
      </details>}
    </section>
  );
}

function RegionTrace({ label, wave, time, peak }: { label: string; wave: Float64Array; time: number; peak?: number }) {
  return (
    <div className="region-signal">
      <span>{label}</span>
      {peak !== undefined && <span className="region-note">Motion peak <b className="num">{peak.toFixed(1)}/min</b></span>}
      <Trace wave={wave} peaks={NO_EVENTS} T={wave.length} height={72} label={label} />
      <div aria-hidden="true" className="review-cursor" style={{ left: `${100 * Math.min(1, time * 10 / wave.length)}%` }} />
    </div>
  );
}
