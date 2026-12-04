import { useId, useMemo } from 'react';
import type { Snapshot } from '../engine/worker';
import { markedRegion, MOTION_AXES, QUALITY_STEP, type RegionName, type RegionPoint } from '../engine/reviewEvidence';
import { DARK_LEVEL } from '../engine/visibility';
import { Trace } from './Trace';

const NO_EVENTS: number[] = [];
const candidates = { half: 'Half-rate', one: 'Spectral peak', dbl: 'Double-rate' };
const percent = (value: number) => Number.isFinite(value) ? `${Math.round(value * 100)}%` : '—';

export function FrequencyEvidence({ result, threshold }: { result: Snapshot; threshold?: number }) {
  const fillId = useId();
  const { spectrum, rhythms, candidates: rates } = result.evidence;
  const peak = spectrum.reduce((max, bin) => Math.max(max, bin.strength), 0);
  if (!(peak > 0)) return null;
  const minRate = spectrum[0].rate, maxRate = spectrum[spectrum.length - 1].rate;
  const x = (rate: number) => 14 + (rate - minRate) / (maxRate - minRate) * 332;
  const y = (strength: number) => 76 - 62 * strength / peak;
  const points = spectrum.map(bin => `${x(bin.rate)},${y(bin.strength)}`).join(' ');
  const inBand = (rate: number) => minRate <= rate && rate <= maxRate;
  const available = result.gate === 'available';
  return (
    <section className="frequency" aria-label="Frequency evidence">
      <div className="analysis-heading"><h2>Frequency evidence</h2><span>{available ? 'breaths/min' : 'Diagnostic spectrum'}</span></div>
      <svg viewBox="0 0 360 97" role="img" aria-label="Weighted motion spectrum, relative strength">
        <defs><linearGradient id={fillId} x2="0" y2="1">
          <stop offset="0%" stopColor="var(--accent)" stopOpacity=".27" />
          <stop offset="100%" stopColor="var(--accent)" stopOpacity=".02" />
        </linearGradient></defs>
        {[15, 30, 45, 60, 75, 90].filter(inBand).map(rate => (
          <g key={rate}>
            <line className="plot-grid" x1={x(rate)} x2={x(rate)} y1="10" y2="76" />
            <text x={x(rate)} y="92">{rate}</text>
          </g>
        ))}
        {threshold !== undefined && inBand(threshold) &&
          <line className="plot-threshold" x1={x(threshold)} x2={x(threshold)} y1="9" y2="76"><title>{threshold}/min age cut-off</title></line>}
        <polygon points={`14,76 ${points} 346,76`} fill={`url(#${fillId})`} />
        <polyline className="plot-spectrum" points={points} />
        {rhythms.filter(r => inBand(r.rate)).map(r => {
          const bin = spectrum.reduce((closest, item) => Math.abs(item.rate - r.rate) < Math.abs(closest.rate - r.rate) ? item : closest);
          return <circle key={r.rate} cx={x(r.rate)} cy={y(bin.strength)} r="2.6" fill="var(--accent)"><title>{r.rate.toFixed(1)}/min spectral peak</title></circle>;
        })}
        {available && inBand(result.rr) &&
          <line className="plot-selected" x1={x(result.rr)} x2={x(result.rr)} y1="11" y2="76"><title>Selected estimate {result.rr.toFixed(1)}/min</title></line>}
      </svg>
      <div className="rhythms">
        <span>Spectral peak <b className="num">{result.rrPeak.toFixed(1)}</b></span>
        {available && <span>Estimate <b className="num">{result.rr.toFixed(1)}</b></span>}
        {threshold !== undefined && <span>Cut-off <b className="num">{threshold}</b></span>}
      </div>
      {rates.length > 0 && available && <>
        <table className="candidate-table" aria-label="Model candidates">
          <thead><tr><th scope="col">Candidate</th><th scope="col">Rate</th><th scope="col" title="Relative to the strongest spectral peak">Power</th>
            <th scope="col" title="Weighted share of blocks with a matching peak">Support</th><th scope="col" title="Arbiter model score">Model</th><th scope="col" title="Strongest frame-edge phase coherence">Edge match</th></tr></thead>
          <tbody>{rates.map(rate => {
            const match = rate.matches.filter(m => Number.isFinite(m.coherence)).sort((a, b) => b.coherence - a.coherence)[0];
            return <tr key={rate.source} className={rate.selected ? 'candidate-selected' : undefined}>
              <th scope="row">{candidates[rate.source]}{rate.selected && <span className="sr-only"> selected</span>}</th>
              <td>{rate.spectralRate.toFixed(1)}</td><td>{percent(rate.strength)}</td><td>{percent(rate.support)}</td>
              <td>{rate.modelScore?.toFixed(2) ?? '—'}</td>
              <td>{match ? <abbr title={MOTION_AXES[match.axis]}>{match.coherence.toFixed(2)}</abbr> : '—'}</td>
            </tr>;
          })}</tbody>
        </table>
        <p className="analysis-note">{candidates[result.evidence.octave ?? 'one']} chosen by the arbiter{Number.isFinite(result.evidence.candidates.find(c => c.selected)?.eventRate) ? ' · rate from event intervals' : ' · rate from spectral peak'}.</p>
      </>}
      {available && threshold !== undefined && result.tau !== undefined && result.hFast[String(threshold)] >= result.tau &&
        result.rr < threshold && <p className="faster-evidence">Faster motion near or above the cut-off</p>}
    </section>
  );
}

const REGIONS = ['Chest', 'Belly'] as const;
export function RegionalEvidence({ result, time, marks, marking, chooseRegion }: {
  result: Snapshot; time: number;
  marks: Partial<Record<RegionName, RegionPoint>>; marking: RegionName | null;
  chooseRegion: (name: RegionName) => void;
}) {
  const { regionSignals, regions, fs } = result.evidence;
  const marked = useMemo(() => REGIONS.map(label => ({
    label, point: marks[label], evidence: marks[label] ? markedRegion(regionSignals, marks[label], fs) : null,
  })), [marks, regionSignals, fs]);
  if (!regionSignals.length) return null;
  return (
    <section className="region-panel" aria-label="Regional traces">
      <div className="analysis-heading"><h2>Regional traces</h2><span>Manual markers · separate scales</span></div>
      <div className="region-actions">
        {REGIONS.map(name => <button key={name} type="button" className="btn" aria-pressed={marking === name}
          onClick={() => chooseRegion(name)}>{marks[name] ? `Move ${name.toLowerCase()} marker` : `Mark ${name.toLowerCase()}`}</button>)}
      </div>
      <div className="region-signals">
        {marked.map(({ label, point, evidence }) => point && (evidence ? (
          <RegionTrace key={label} label={label} wave={evidence.wave} time={time} fs={fs}
            detail={`${evidence.peak.toFixed(1)}/min · ${evidence.blocks} blocks · ${percent(evidence.concentration)} band power at peak`} />
        ) : <p key={label} className="region-signal">{label} · too few reliable blocks</p>))}
        {!marks.Chest && !marks.Belly && regions.filter(r => r.label !== 'Frame edge').map(({ label, wave }) =>
          <RegionTrace key={label} label={label} wave={wave} time={time} fs={fs} />)}
      </div>
    </section>
  );
}

export function WindowEvidence({ result, time, seek }: { result: Snapshot; time: number; seek?: (time: number) => void }) {
  const { windows, margins, fs } = result.evidence;
  const clipSeconds = result.covered / fs;
  const index = Math.min(windows.length - 1, Math.floor(Math.max(0, time) / QUALITY_STEP));
  const current = windows[index];
  const xs = (index: number) => 100 * index / result.covered;
  const matches = result.motion.matches.filter(m => Number.isFinite(m.coherence));
  const ordered = [...matches].sort((a, b) => b.coherence - a.coherence);
  const lead = ordered[0];
  const marginScale = Math.max(.25, ...windows.flatMap(w => w.margins)) * 2;
  const edgePoints = useMemo(() => margins.map(wave => Array.from(wave, (v, k) =>
    `${100 * k / result.covered},${8 - Math.max(-7, Math.min(7, 7 * v / marginScale))}`).join(' ')), [margins, marginScale, result.covered]);
  const state = { failed: 'Motion match', passed: 'Motion check passed', insufficient: 'Insufficient motion evidence' }[result.motion.state];

  if (!current) return null;
  return <section className="window-panel" aria-label="Motion timeline">
    <div className="analysis-heading"><h2>Signal quality timeline</h2><span className="num">{current.start}–{current.end} s</span></div>
    <div className="timeline-rows">
      {margins.map((_, index) => (
        <div className="timeline-row" key={index}>
          <span>{MOTION_AXES[index]}</span>
          <svg viewBox="0 0 100 16" preserveAspectRatio="none" role="img" aria-label={`${MOTION_AXES[index]} frame-edge motion`}>
            <line x1="0" x2="100" y1="8" y2="8" className="plot-grid" />
            <polyline className="timeline-edge" points={edgePoints[index]} />
          </svg>
          <b className="num" title="Window displacement RMS in analysis pixels">{current.margins[index].toFixed(2)} px</b>
        </div>
      ))}
      <div className="timeline-row"><span>Brightness</span><svg viewBox="0 0 100 16" preserveAspectRatio="none" role="img" aria-label="Mean brightness by window">
        <polyline className="timeline-light" points={windows.map(w => `${100 * (w.start + w.end) / 2 / clipSeconds},${16 - 16 * w.luminance / 255}`).join(' ')} />
      </svg><b className="num">{Math.round(current.luminance)}/255</b></div>
      <div className="timeline-row"><span>Local motion</span><svg viewBox="0 0 100 16" preserveAspectRatio="none" role="img" aria-label="Local displacement by window">
        {windows.map(w => <rect key={w.start} className="timeline-local" x={100 * w.start / clipSeconds} width={100 * (w.end - w.start) / clipSeconds - .18}
          y={16 - 16 * Math.min(1, w.local)} height={16 * Math.min(1, w.local)} />)}
      </svg><b className="num">{current.local.toFixed(2)} px</b></div>
      {result.gate === 'available' && <div className="timeline-row"><span>Breath events</span>
        <svg viewBox="0 0 100 16" preserveAspectRatio="none" role="img" aria-label="Detected breath event times">
          {result.peaks.map(event => <line key={event} x1={xs(event)} x2={xs(event)} y1="2" y2="14" className="timeline-event" />)}
        </svg><b className="num">{current.events.length} events</b>
      </div>}
      <div className="timeline-row"><span>Review window</span>
        <div className="motion-track" style={{ gridTemplateColumns: windows.map(w => `${w.end - w.start}fr`).join(' ') }}>
          {windows.map((w, i) => {
            const flags = [w.jumps ? `${w.jumps} frame jumps` : '', w.luminance < DARK_LEVEL ? 'low light' : ''].filter(Boolean);
            const label = `${w.start}–${w.end} s${flags.length ? `, ${flags.join(', ')}` : ''}`;
            return <button key={w.start} type="button" aria-pressed={i === index} aria-label={label} title={label}
              data-flag={flags.length > 0} disabled={!seek} onClick={() => seek?.(w.start)}>{i === index && <span>{w.start}s</span>}</button>;
          })}
        </div><b className="num">{current.jumps} jumps</b>
      </div>
      <div aria-hidden="true" className="timeline-pointer"><i style={{ left: `${Math.min(100, 100 * time / clipSeconds)}%` }} /></div>
    </div>
    <div className="window-values">
      <b>{state}</b>
      {lead && <span title="Phase coherence and displacement near the estimated rate">{MOTION_AXES[lead.axis]} <b className="num">{lead.coherence.toFixed(2)}</b> coherence · <b className="num">{lead.rms.toFixed(2)} px</b> RMS</span>}
      {current.luminance < DARK_LEVEL && <span>Low light</span>}
      {current.events.length > 0 && <span>{current.events.length} detected events</span>}
    </div>
    {matches.length > 0 && <details className="region-details">
      <summary>Motion match details</summary>
      <table className="candidate-table">
        <thead><tr><th>Axis</th><th>Rate</th><th>RMS (px)</th><th>Band power</th><th>Coherence</th><th>Residual</th></tr></thead>
        <tbody>{matches.map(m => <tr key={m.axis}><th>{MOTION_AXES[m.axis]}</th><td>{m.rate.toFixed(1)}</td><td>{m.rms.toFixed(2)}</td>
          <td>{percent(m.concentration)}</td><td>{m.coherence.toFixed(2)}</td><td>{m.residual.toFixed(2)}</td></tr>)}</tbody>
      </table>
    </details>}
    {current.events.length > 0 && <details className="region-details">
      <summary>Breath event times and intervals</summary>
      <div className="event-chips">
        {current.events.map((event, i) => <button key={event} type="button" className="btn num" disabled={!seek} onClick={() => seek?.(event)}
          title={current.intervals[i] == null ? 'First detected event' : `${current.intervals[i]?.toFixed(1)} s since previous event`}>{event.toFixed(1)} s</button>)}
      </div>
    </details>}
  </section>;
}

function RegionTrace({ label, wave, time, fs, detail }: { label: string; wave: Float64Array; time: number; fs: number; detail?: string }) {
  return <div className="region-signal">
    <span>{label}</span>{detail && <span className="region-note">{detail}</span>}
    <Trace wave={wave} peaks={NO_EVENTS} T={wave.length} fs={fs} height={56} label={label} />
    <div aria-hidden="true" className="review-cursor" style={{ left: `${100 * Math.min(1, time * fs / wave.length)}%` }} />
  </div>;
}
