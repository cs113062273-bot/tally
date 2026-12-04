import { useEffect, useMemo, useRef, useState } from 'react';
import { FrequencyEvidence, WindowEvidence } from '../components/AnalysisPanel';
import type { RegionName, RegionPoint } from '../engine/reviewEvidence';
import { ClipReview } from '../components/ClipReview';
import { HeatOverlay } from '../components/HeatOverlay';
import { TallyMarks } from '../components/TallyMarks';
import { ThresholdBar } from '../components/ThresholdBar';
import { Trace } from '../components/Trace';
import { FS, frameSize, markBreath, type Facing } from '../lib/capture';
import { AGE_BANDS, insufficientMotionVerdict, motionVerdict, readCount, verifyReading, type AgeBand } from '../lib/clinical';
import { COUNT_SECONDS, loadSamples, useMeasure, type SampleEntry } from '../lib/useMeasure';
import './measure.css';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const LAYERS = [
  ['original', 'Original'], ['motion', 'Motion'], ['reliability', 'Reliability'], ['edge', 'Frame edge'],
] as const;
type Layer = typeof LAYERS[number][0];

export function Measure() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { s, chooseCamera, chooseFile, chooseSample, clearSource, start, startManualCamera, cancel, reset } = useMeasure(videoRef);
  const [band, setBand] = useState<AgeBand | null>(null);
  const [drag, setDrag] = useState(false);
  const [manual, setManual] = useState(false);
  const [parallelFile, setParallelFile] = useState(false);
  const [liveMarks, setLiveMarks] = useState<number[] | null>([]);
  const [liveConfirmed, setLiveConfirmed] = useState(false);
  const [manualResult, setManualResult] = useState<{ count: number | null } | null>(null);
  const [time, setTime] = useState(0);
  const [layerChoice, setLayer] = useState<Layer | null>(null);
  const [regionMarks, setRegionMarks] = useState<Partial<Record<RegionName, RegionPoint>>>({});
  const [marking, setMarking] = useState<RegionName | null>(null);
  const markerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (marking) markerRef.current?.focus();
  }, [marking]);
  const [samples, setSamples] = useState<SampleEntry[]>([]);
  useEffect(() => { loadSamples().then(setSamples); }, []);
  const featuredSample = samples.find((sample) => sample.id === 'training-mannequin');
  const otherSamples = samples.filter((sample) => sample !== featuredSample && !sample.fixture);
  const sample = s.sample;
  const exampleAge = sample?.exampleAge;
  const trainingSample = exampleAge && sample?.kind === 'synthetic' ? sample : null;
  const selectedBand = exampleAge ?? band;
  const v = videoRef.current;
  const size = v && v.videoWidth ? frameSize(v.videoWidth, v.videoHeight) : { W: 320, H: 180 };
  const busy = s.phase === 'counting' || s.phase === 'analyzing';
  const res = s.result;
  const live = s.source === 'camera';
  const liveTally = live && busy;
  const liveCount = liveMarks?.length ?? null;
  const liveComplete = live && !busy && s.t >= s.T;
  const liveDraft = liveComplete && liveCount !== null && liveCount > 0 && !liveConfirmed;
  const liveReview = liveComplete && (liveCount === null || liveConfirmed) ? { count: liveCount } : null;
  const savedReview = liveReview ?? manualResult;
  const seconds = s.T / FS;
  const review = !!res && s.source === 'file';
  const short = seconds < COUNT_SECONDS;
  const obscured = !!res?.motionObscured;
  const checkMissing = res?.gate === 'insufficient';
  const weakShort = res?.gate === 'quality';
  const withheld = !!res && res.gate !== 'available';
  const layer = layerChoice ?? (trainingSample ? withheld ? 'edge' : 'motion' : 'original');
  const displayEvidence = !!res && !manual && !liveDraft;
  const window = res?.evidence.windows[Math.min(res.evidence.windows.length - 1, Math.floor(time / 5))];
  const motionScale = useMemo(() => {
    const values = res?.evidence.windows.flatMap((w) => Array.from(w.motion)) ?? [];
    values.sort((a, b) => a - b);
    return values[Math.floor(values.length * .98)] ?? 1;
  }, [res]);
  const age = AGE_BANDS.find((option) => option.id === selectedBand);
  const cutOff = age?.threshold;
  const automated = res && selectedBand && !short ? readCount(selectedBand, res.rr, res.halfWidth['90'], res.decision === 'ok',
    { hFast: res.hFast, tau: res.tau, motionObscured: obscured }) : null;
  const visibilityVerdict = res?.gate === 'dark' || res?.gate === 'flat' ? {
    kind: 'recount' as const, title: 'Estimate withheld',
    detail: res.gate === 'dark' ? 'Add more light or count by hand.' : 'Check the camera view or count by hand.',
  } : null;
  const verdict = visibilityVerdict ?? (checkMissing ? insufficientMotionVerdict : weakShort && !obscured ? {
    kind: 'recount' as const, title: 'Estimate withheld', detail: 'The breathing signal is unclear. Count by hand or use a clearer recording.',
  } : automated && selectedBand && res ? verifyReading(automated, selectedBand, savedReview?.count, {
    low: Math.max(0, res.rr - res.halfWidth['90']), high: res.rr + res.halfWidth['90'],
  }) : obscured ? motionVerdict : null);
  const repeat = verdict?.kind === 'repeat';
  const recount = withheld || repeat || verdict?.kind === 'recount' || verdict?.kind === 'borderline';
  const verifySampleBelow = trainingSample && automated?.kind === 'normal' && verdict?.kind === 'recount' && savedReview?.count == null;
  useEffect(() => {
    if (review && !manual && !exampleAge) videoRef.current!.currentTime = 0;
  }, [review, manual, exampleAge]);

  const setReviewMode = (next: boolean) => {
    const video = videoRef.current!;
    video.pause();
    video.playbackRate = 1;
    video.currentTime = 0;
    setManual(next);
    if (!next) setParallelFile(false);
  };

  const finishRecount = (count: number | null) => {
    setManualResult({ count });
    setReviewMode(false);
  };
  const clearTallies = () => {
    setLiveMarks([]);
    setLiveConfirmed(false);
    setManualResult(null);
    setLayer(null);
    setRegionMarks({});
    setMarking(null);
    setTime(0);
  };

  const changeSource = (select: () => void) => {
    if (manual) setReviewMode(false);
    clearTallies();
    setBand(null);
    select();
  };

  const openCamera = (facing?: Facing) => changeSource(() => chooseCamera(facing));
  const openFile = (file: File) => changeSource(() => chooseFile(file));
  const openSample = (sample: SampleEntry) => changeSource(() => chooseSample(sample));
  const resetCount = () => {
    clearTallies();
    reset();
  };

  const startCount = () => {
    if (live) clearTallies();
    start(!!exampleAge);
    if (exampleAge) void videoRef.current?.play().catch(() => {});
  };
  const startFileAlongside = () => {
    clearTallies();
    const video = videoRef.current!;
    setReviewMode(true);
    setParallelFile(true);
    if (!busy) start(true);
    // The operator can still press Play if the browser blocks playback from this click.
    video.play().catch(() => {});
  };
  const startManual = () => {
    clearTallies();
    if (live) startManualCamera();
    else setReviewMode(true);
  };
  const seek = (position: number) => {
    setTime(position);
    if (review && videoRef.current) videoRef.current.currentTime = position;
  };
  const placeRegion = (name: RegionName, x: number, y: number) => {
    const limit = (v: number) => Math.min(.99, Math.max(.01, v));
    setRegionMarks((old) => ({ ...old, [name]: { x: limit(x), y: limit(y) } }));
  };
  const breaths = res?.peaks.length ?? 0;
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const f = e.dataTransfer.files?.[0];
    if (f && !busy) openFile(f);
  };

  const rangeText = res && `90% range ${Math.max(0, res.rr - res.halfWidth['90']).toFixed(1)}–${(res.rr + res.halfWidth['90']).toFixed(1)}`;
  const reading = res && (
    <>
      <div className="rate">
        <span className="num big">{Math.round(res.rr)}</span>
        <span className="unit">estimated breaths<br />per minute</span>
      </div>
      <p className="range num">{rangeText}</p>
      {!short && cutOff !== undefined && <ThresholdBar threshold={cutOff} rr={res.rr} hw={res.halfWidth['90']} />}
    </>
  );
  const sampleReference = res && sample && !trainingSample && (
    <div className="truth">
      <p>{sample.truth.split('{ref}')[0]}<b className="num">{sample.ref.toFixed(1)}</b>{sample.truth.split('{ref}')[1] ?? ''}
        {sample.eventCount !== undefined && <> <b className="num">{sample.eventCount}</b> scheduled breaths in the first minute.</>}
      </p>
    </div>
  );
  const sampleError = trainingSample && res && !withheld
    ? Math.abs(res.rr - trainingSample.ref)
    : null;

  return (
    <main className="shell measure">
      <header className="m-head">
        <h1>Pediatric breathing assessment</h1>
      </header>

      <div className="m-grid">
        <section className="m-left">
          {displayEvidence && !live && <div className="viewer-toolbar">
            <h2>Video</h2>
            <div className="layer-tabs" role="group" aria-label="Video overlay">
              {LAYERS.filter(([id]) => id !== 'reliability' || !withheld).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={layer === id} onClick={() => setLayer(id)}>{label}</button>
              ))}
            </div>
          </div>}
          <div
            className={`viewer ${s.source ? 'live' : ''} ${drag ? 'drag' : ''} ${trainingSample ? 'training-sample' : ''}`}
            style={{ aspectRatio: `${size.W} / ${size.H}`, maxWidth: s.source ? 418 * size.W / size.H : undefined }}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={onDrop}
          >
            <video ref={videoRef} playsInline muted hidden={!s.source} controls={!!exampleAge && !manual && !review} />
            {displayEvidence && res && !live && layer !== 'original' && window && (layer !== 'reliability' || !withheld) && <>
              <HeatOverlay heat={layer === 'reliability' ? res.heat : window.motion} gh={res.gh} gw={res.gw} W={size.W} H={size.H}
                cell={res.evidence.cell} bcells={res.evidence.blockCells} mode={layer} scale={motionScale} />
              <span className="overlay-key">{layer === 'reliability' ? 'Whole-clip model weights' :
                `${layer === 'edge' ? 'Edge' : 'Local'} motion · ${window.start}–${window.end} s`}</span>
            </>}
            {displayEvidence && !live && Object.entries(regionMarks).map(([name, point]) => (
              <span key={name} className="region-marker" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }}>
                <span>{name}</span>
              </span>
            ))}
            {displayEvidence && marking && !live && <button ref={markerRef} className="region-target" type="button"
              aria-label={`Place ${marking.toLowerCase()} marker. Use arrow keys to adjust.`}
              onClick={(event) => {
                const bounds = event.currentTarget.getBoundingClientRect();
                const prior = regionMarks[marking] ?? { x: marking === 'Chest' ? .42 : .64, y: .5 };
                const point = event.detail ? { x: (event.clientX - bounds.left) / bounds.width,
                  y: (event.clientY - bounds.top) / bounds.height } : prior;
                placeRegion(marking, point.x, point.y);
                setMarking(null);
              }}
              onKeyDown={(event) => {
                const moves: Record<string, [number, number]> = {
                  ArrowLeft: [-.025, 0], ArrowRight: [.025, 0], ArrowUp: [0, -.025], ArrowDown: [0, .025],
                };
                if (event.key === 'Escape') { setMarking(null); return; }
                const move = moves[event.key];
                if (!move) return;
                event.preventDefault();
                const p = regionMarks[marking] ?? { x: marking === 'Chest' ? .42 : .64, y: .5 };
                placeRegion(marking, p.x + move[0], p.y + move[1]);
              }}><span>Mark the {marking.toLowerCase()}</span></button>}
            {!s.source && <div className="sample-preview">
              <img src="samples/training-mannequin.webp" alt="Synthetic infant training mannequin" />
              <div className="sample-preview-copy">
                <h2>Training mannequin</h2>
                {featuredSample && <button className="btn" disabled={s.phase === 'loading'} onClick={() => openSample(featuredSample)}>
                  <PlayIcon /> Try the sample
                </button>}
              </div>
            </div>}
            {s.source && (
              <div className="hud">
                {s.phase === 'counting' && !parallelFile && !exampleAge && (
                  <span className="chip rec"><i />Counting <b className="num">{clock(s.t / FS)}</b><span className="num"> / {clock(s.T / FS)}</span></span>
                )}
                {s.phase === 'analyzing' && !parallelFile && !exampleAge && <span className="chip">Finishing the count&hellip;</span>}
                {(s.phase === 'ready' || exampleAge) && (
                  <span className="chip">{s.source === 'camera' ? 'Frame the chest and belly' : s.fileName}</span>
                )}
              </div>
            )}
            {s.source === 'camera' && busy && (s.hints.dark || s.hints.moving) && (
              <div className="hud" style={{ top: 'auto', bottom: 18 }}>
                {s.hints.dark && <span className="chip warn">Add more light</span>}
                {s.hints.moving && <span className="chip warn">Steady the camera</span>}
              </div>
            )}
            {s.source === 'camera' && s.phase === 'ready' && s.cameras > 1 && (
              <div className="camctl">
                <button onClick={() => openCamera(s.facing === 'environment' ? 'user' : 'environment')}>
                  Switch camera
                </button>
              </div>
            )}
            {s.source && busy && !parallelFile && !exampleAge && (
              <div className="progress"><div style={{ width: `${(100 * s.t) / s.T}%` }} /></div>
            )}
          </div>
          <input
            ref={fileRef} type="file" accept="video/*" hidden id="file-input"
            onChange={(e) => { const f = e.target.files?.[0]; if (f && !busy) openFile(f); e.target.value = ''; }}
          />

          {(review || parallelFile || manual) && <ClipReview key={String(manual)} videoRef={videoRef} seconds={seconds} manual={manual}
            wave={withheld ? undefined : res?.wave} peaks={withheld ? undefined : res?.peaks}
            onFinish={finishRecount} onTime={setTime} saveOnly={!res || withheld} estimateWithheld={withheld} />}

          {res && !review && !liveTally && !liveDraft && !parallelFile && !withheld && <div className="trace-card">
            <div className="row">
              <span className="eyebrow">Breathing trace</span>
              <span className="legend"><i className="l-wave" />estimated breathing motion <i className="l-tick" />detected breath</span>
            </div>
            <Trace wave={res.wave} peaks={res.peaks} T={s.T} />
          </div>}
          {displayEvidence && res && <WindowEvidence result={res} time={time} seek={seek}
            marks={regionMarks} marking={marking} chooseRegion={review && !withheld ? (name) => {
              videoRef.current?.pause();
              setMarking(name);
            } : undefined} />}
        </section>

        <aside className="panel">
          {!s.source ? (
            <div className="block input-picker">
              <h2>Video source</h2>
              {s.phase === 'loading' && <p role="status">Opening video…</p>}
              <button className="input-option" onClick={() => openCamera()}>
                <CamIcon />
                <span><b>Use camera</b></span>
              </button>
              <button className="input-option" onClick={() => fileRef.current?.click()}>
                <FileIcon />
                <span><b>Open a video file</b><small>Or drop a file onto the preview</small></span>
              </button>
              {otherSamples.length > 0 && <div className="sample-options" role="group" aria-label="Synthetic examples">
                <span className="eyebrow">Synthetic examples</span>
                {otherSamples.map((x) => <button key={x.id} className="input-option" onClick={() => openSample(x)}>
                  <PlayIcon /><span><b>{x.title}</b></span>
                </button>)}
              </div>}
              {s.error && <div className="verdict recount" role="alert"><p>{s.error}</p></div>}
            </div>
          ) : liveTally ? (
            <div className="block live-tally" aria-label="Live manual count">
              <h2>Count by hand</h2>
              <p className="num live-time">{clock(s.t / FS)} <span>/ {clock(seconds)}</span></p>
              <p role="status">{liveCount === null ? 'Unable to verify' : `${liveCount} marked`}</p>
              <button className="btn primary big" disabled={s.phase !== 'counting' || liveCount === null}
                onClick={() => {
                  const time = videoRef.current!.currentTime;
                  setLiveMarks((marks) => marks && markBreath(marks, time));
                }}>Mark a breath</button>
              <div className="switch">
                <button className="btn ghost" disabled={s.phase !== 'counting' || !liveCount}
                  onClick={() => setLiveMarks((marks) => marks?.slice(0, -1) ?? null)}>Undo mark</button>
                <button className="btn ghost" disabled={s.phase !== 'counting' || liveCount === null}
                  onClick={() => setLiveMarks(null)}>Breaths are hard to see</button>
              </div>
              <button className="btn big" onClick={cancel}>Stop</button>
            </div>
          ) : liveDraft ? (
            <div className="block live-tally">
              <h2>Review your tally</h2>
              <p className="review-summary"><b>Manual tally</b><span><strong className="num">{liveCount}</strong> marked in {seconds} s</span></p>
              <button className="btn primary big" onClick={() => setLiveConfirmed(true)}>Confirm my full-minute tally</button>
              <button className="btn ghost" onClick={() => setLiveMarks(null)}>Continue without my tally</button>
            </div>
          ) : manual ? (
            <div className="block manual-guide">
              <h2>Watch the chest and belly</h2>
              <p>Mark each breath as you see it.</p>
              {parallelFile && busy && <p role="status">Analysing video…</p>}
              {parallelFile && s.error && <p role="alert">{s.error}</p>}
              <button className="btn big" onClick={() => finishRecount(null)}>Breaths are hard to see</button>
              <button className="btn ghost" onClick={() => setReviewMode(false)}>{res ? 'Back to result' : 'Exit manual count'}</button>
              {parallelFile && <button className="btn ghost" onClick={() => { cancel(); setReviewMode(false); }}>Stop both counts</button>}
            </div>
          ) : <>
          {!short && s.phase === 'ready' && !exampleAge && <div className="block">
            <span className="eyebrow">Select the child’s age</span>
            <div className="seg" role="group" aria-label="Age group">
              {AGE_BANDS.map((b) => (
                <button key={b.id} aria-pressed={band === b.id} onClick={() => setBand(b.id)}>
                  {b.short}<small>fast ≥ {b.threshold}</small>
                </button>
              ))}
            </div>
          </div>}
          {!short && (s.phase !== 'ready' || exampleAge) && age && <div className="row age-summary">
            <span>{exampleAge ? 'Example age' : 'Age group'} <b>{age.short}</b></span><span className="num">Cut-off {age.threshold}/min</span>
          </div>}
          {busy && exampleAge && <div className="block sample-progress">
            <label htmlFor="sample-progress">Analysing sample…</label>
            <progress id="sample-progress" max={s.T} value={s.t} />
          </div>}

          {res && !recount && !trainingSample && <div className="block">
            <div className="row"><span className="eyebrow">Breaths detected</span><span className="num count">{breaths}</span></div>
            {breaths > 0 && <TallyMarks count={breaths} />}
          </div>}

          {(res || s.error || savedReview) && <div className={`block reading${trainingSample ? ' sample-reading' : ''}`}>
            {res && trainingSample && <section className="sample-result" aria-labelledby="sample-result-title">
              <div className="row sample-result-title">
                <h2 id="sample-result-title">Sample result</h2>
                <span>breaths/min</span>
              </div>
              <dl className="sample-comparison">
                <div>
                  <dt>Tally estimate</dt>
                  {withheld ? <dd className="withheld">Withheld</dd> : <dd className="num rate">{res.rr.toFixed(1)}</dd>}
                </div>
                <div>
                  <dt>Sample reference</dt>
                  <dd className="num">{trainingSample.ref.toFixed(1)}</dd>
                </div>
              </dl>
              {sampleError !== null && <div className="sample-result-meta">
                <p>Absolute error <b className="num">{sampleError.toFixed(1)}</b></p>
                <p className="range num" title="The range uses errors observed across calibration videos. The sample error is for this clip.">{rangeText}</p>
              </div>}
              {!withheld && cutOff !== undefined && <ThresholdBar threshold={cutOff} rr={res.rr} hw={res.halfWidth['90']} />}
            </section>}
            {!trainingSample && !recount && reading}
            {res && short && <p className="verdict recount">{seconds}-second clip. Use a full minute for an age-based reading.</p>}
            {verdict && (
              <div className={`verdict ${repeat || obscured ? 'recount' : verdict.kind}`} role="status">
                <b>{verifySampleBelow ? 'Below the cut-off · verify by hand' : verdict.title}</b>
                <p>{verifySampleBelow ? `The estimated range stays below ${cutOff}/min. Count by hand for one minute to confirm.` : verdict.detail}</p>
              </div>
            )}
            {savedReview && <p className="review-summary" role="status">
              <b>Manual review</b>
              {savedReview.count === null ? <span>Unable to verify</span> : <span><strong className="num">{savedReview.count}</strong> marked in {seconds} s</span>}
            </p>}
            {recount && !withheld && !trainingSample && <details className="estimate-details" key={savedReview === null ? 'initial' : 'reviewed'}
              open={savedReview !== null && savedReview.count !== null}>
              <summary>Show automated estimate</summary>{reading}{sampleReference}
            </details>}
            {(!recount || obscured) && sampleReference}
            {s.error && <div className="verdict recount" role="alert"><p>{s.error}</p></div>}
          </div>}

          <div className="actions">
            {s.phase === 'ready' && (
              <>
                {live && <p className="live-instruction">Mark each breath during the count.</p>}
                <button className="btn primary big" disabled={!short && !selectedBand} onClick={startCount}>
                  Start counting{short ? ` (${seconds} s)` : ' for 60 s'}
                </button>
                {!live && <button className="btn big" disabled={!short && !selectedBand} onClick={startFileAlongside}>Count by hand alongside Tally</button>}
                <button className="btn ghost" onClick={startManual}>Count by hand only</button>
              </>
            )}
            {busy && exampleAge && <button className="btn big" onClick={startFileAlongside}>Count by hand alongside Tally</button>}
            {busy && <button className="btn big" onClick={cancel}>{exampleAge ? 'Stop analysis' : 'Stop'}</button>}
            {review && repeat && <button className="btn primary big" onClick={() => fileRef.current?.click()}>Open a new recording</button>}
            {review && <button className={`btn big ${recount && !repeat ? 'primary' : ''}`} onClick={() => setReviewMode(true)}>{repeat ? 'Review this minute' : 'Recount by hand'}</button>}
            {s.phase === 'done' && <button className={`btn big ${recount && review ? '' : 'primary'}`} onClick={resetCount}>{live ? 'Start a new minute' : 'Start over'}</button>}
            {s.phase === 'error' && <>
              <button className="btn primary big" onClick={resetCount}>Try again</button>
              <button className="btn ghost" onClick={startManual}>Count by hand only</button>
            </>}
            {(!busy || exampleAge) && <button className="btn ghost" onClick={() => changeSource(clearSource)}>Change source</button>}
          </div>
          {displayEvidence && res && !withheld && <FrequencyEvidence result={res} threshold={short ? undefined : cutOff} />}
          </>}
        </aside>
      </div>
    </main>
  );
}

function CamIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h2l1.2-1.8A1 1 0 0 1 8.5 4h7a1 1 0 0 1 .8.4L17.5 6h2A1.5 1.5 0 0 1 21 7.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
      <circle cx="12" cy="12.5" r="3.5" />
    </svg>
  );
}
function PlayIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="m10 8.5 5 3.5-5 3.5z" />
    </svg>
  );
}
function FileIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
      <path d="m10 11.5 4.5 2.5-4.5 2.5z" />
    </svg>
  );
}
