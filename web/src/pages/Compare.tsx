import { useEffect, useRef, useState, type RefObject } from 'react';
import { AssessmentSummary } from '../components/AssessmentSummary';
import { FrequencyEvidence, WindowEvidence } from '../components/AnalysisPanel';
import { HeatOverlay } from '../components/HeatOverlay';
import { Trace } from '../components/Trace';
import { MOTION_SCALE, MOTION_STEP } from '../engine/reviewEvidence';
import { assessmentState } from '../lib/assessment';
import { frameSize } from '../lib/capture';
import { COUNT_SECONDS, loadSamples, useMeasure, type SampleEntry } from '../lib/useMeasure';
import './measure.css';

const pairs = [
  { label: 'Steady vs. fast', ids: ['training-calm', 'training-fast'] },
  { label: 'Shallow vs. camera shake', ids: ['training-shallow', 'training-shake'] },
];
const noEvents: number[] = [];

export function Compare() {
  const [samples, setSamples] = useState<SampleEntry[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [time, setTime] = useState(0);
  const [layer, setLayer] = useState<'motion' | 'edge' | 'original'>('motion');
  const first = useRef<HTMLVideoElement>(null);
  const second = useRef<HTMLVideoElement>(null);
  useEffect(() => { void loadSamples().then(setSamples); }, []);
  const seek = (position: number) => {
    for (const video of [first.current, second.current]) if (video) video.currentTime = position;
    setTime(position);
  };
  const syncTime = (position: number) => {
    if (position >= COUNT_SECONDS) {
      for (const video of [first.current, second.current]) {
        if (!video) continue;
        video.pause();
        if (video.currentTime !== COUNT_SECONDS) video.currentTime = COUNT_SECONDS;
      }
    }
    setTime(Math.min(position, COUNT_SECONDS));
  };
  const pair = selected === null ? null : pairs[selected];
  const entries = pair?.ids.map(id => samples.find(sample => sample.id === id));
  return <main className="shell measure comparison">
    <header className="m-head"><div><h1>Compare recordings</h1>
      <p>{selected === 1 ? 'Same shallow breaths, with camera motion added to the second clip.' : 'Synthetic recordings with known breathing rates.'}</p></div></header>
    <div className="compare-controls">
      <div className="layer-tabs" role="group" aria-label="Comparison pair">
        {pairs.map((item, index) => <button type="button" key={item.label} aria-pressed={selected === index} disabled={!samples.length}
          onClick={() => { if (selected !== index) { setTime(0); setSelected(index); } }}>{item.label}</button>)}
      </div>
      {pair && <>
        <div className="layer-tabs" role="group" aria-label="Comparison overlay">
          {(['original', 'motion', 'edge'] as const).map(option => <button type="button" key={option} aria-pressed={option === layer}
            onClick={() => setLayer(option)}>{option === 'edge' ? 'Frame edge' : option[0].toUpperCase() + option.slice(1)}</button>)}
        </div>
        <button type="button" className="btn" onClick={() => {
          for (const video of [first.current, second.current]) {
            if (video && video.readyState >= 2) { if (time >= COUNT_SECONDS) video.currentTime = 0; void video.play().catch(() => {}); }
          }
        }}>Play both</button>
        <button type="button" className="btn" onClick={() => { first.current?.pause(); second.current?.pause(); }}>Pause both</button>
      </>}
    </div>
    {entries?.[0] && entries[1] && <>
      <label className="compare-seek"><span className="num">{time.toFixed(1)} / {COUNT_SECONDS} s</span>
        <input type="range" aria-label="Seek both recordings" min="0" max={COUNT_SECONDS} step="0.1" value={time}
          onChange={event => seek(event.currentTarget.valueAsNumber)} /></label>
      <div className="compare-grid" key={selected}>
        <CompareRecording sample={entries[0]} videoRef={first} time={time} layer={layer} seek={seek} onTime={syncTime} />
        <CompareRecording sample={entries[1]} videoRef={second} time={time} layer={layer} seek={seek} />
      </div>
    </>}
  </main>;
}

function CompareRecording({ sample, videoRef, time, layer, seek, onTime }: {
  sample: SampleEntry; videoRef: RefObject<HTMLVideoElement | null>; time: number;
  layer: 'motion' | 'edge' | 'original'; seek: (time: number) => void; onTime?: (time: number) => void;
}) {
  const { s, chooseSample } = useMeasure(videoRef);
  useEffect(() => { void chooseSample(sample, false); }, [sample, chooseSample]);
  const result = s.result;
  const map = result?.evidence.maps[Math.min(result.evidence.maps.length - 1, Math.floor(time / MOTION_STEP))];
  const { videoWidth = 0, videoHeight = 0 } = videoRef.current ?? {};
  const size = videoWidth ? frameSize(videoWidth, videoHeight) : { W: 320, H: 180 };
  return <article className="compare-recording" aria-label={sample.title}>
    <h2>{sample.title}</h2>
    <div className="compare-top">
      <div className="viewer live" style={{ aspectRatio: `${size.W} / ${size.H}` }}>
        <video ref={videoRef} playsInline muted onTimeUpdate={onTime ? event => onTime(event.currentTarget.currentTime) : undefined} />
        {result && map && layer !== 'original' && <>
          <HeatOverlay heat={map.motion} gh={result.gh} gw={result.gw} W={size.W} H={size.H}
            cell={result.evidence.cell} bcells={result.evidence.blockCells} mode={layer} scale={MOTION_SCALE} />
          <span className="overlay-key">{map.start.toFixed(1)}–{map.end.toFixed(1)} s · 0–1 px RMS</span>
        </>}
      </div>
      {result && <AssessmentSummary result={result} band={sample.exampleAge ?? null} seconds={COUNT_SECONDS} exampleAge sample={sample}
        assessment={assessmentState({ result, band: sample.exampleAge ?? null, seconds: COUNT_SECONDS, plan: null, edits: [], reviewing: false })} />}
      {!result && <div className="block sample-progress">
        {s.error ? <p role="alert">{s.error}</p> : <><span>Analysing video…</span><progress aria-label={`Analysing ${sample.title}`} max={s.T} value={s.t} /></>}
      </div>}
    </div>
    {result && <>
      <section className="clip-review">
        <div className="analysis-heading"><h2>{result.gate === 'available' ? 'Breathing trace' : 'Rejected motion trace'}</h2></div>
        <div className="review-trace">
          <Trace wave={result.gate === 'available' || result.gate === 'motion' ? result.wave : null}
            peaks={result.gate === 'available' ? result.peaks : noEvents} T={result.covered} height={78} />
          <div className="review-cursor" aria-hidden="true" style={{ left: `${100 * time / COUNT_SECONDS}%` }} />
        </div>
      </section>
      <WindowEvidence result={result} time={time} seek={seek} />
      <FrequencyEvidence result={result} threshold={50} />
    </>}
  </article>;
}
