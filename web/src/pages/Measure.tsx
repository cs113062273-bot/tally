import { useEffect, useRef, useState } from 'react';
import { ClipReview } from '../components/ClipReview';
import { HeatOverlay } from '../components/HeatOverlay';
import { TallyMarks } from '../components/TallyMarks';
import { ThresholdBar } from '../components/ThresholdBar';
import { Trace } from '../components/Trace';
import { FS, frameSize, markBreath, type Facing } from '../lib/capture';
import { AGE_BANDS, readCount, verifyReading, type AgeBand } from '../lib/clinical';
import { COUNT_SECONDS, loadSamples, useMeasure, type SampleEntry } from '../lib/useMeasure';
import './measure.css';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function Measure() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { s, chooseCamera, chooseFile, chooseSample, start, cancel, reset } = useMeasure(videoRef);
  const [band, setBand] = useState<AgeBand | null>(null);
  const [drag, setDrag] = useState(false);
  const [manual, setManual] = useState(false);
  const [parallelFile, setParallelFile] = useState(false);
  const [liveMarks, setLiveMarks] = useState<number[] | null>([]);
  const [liveConfirmed, setLiveConfirmed] = useState(false);
  const [manualResult, setManualResult] = useState<{ count: number | null } | null>(null);
  const [samples, setSamples] = useState<SampleEntry[]>([]);
  useEffect(() => { loadSamples().then(setSamples); }, []);
  const featuredSample = samples.find((sample) => sample.id === 'training-mannequin');
  const otherSamples = samples.filter((sample) => sample !== featuredSample && !sample.fixture);
  const v = videoRef.current;
  const size = v && v.videoWidth ? frameSize(v.videoWidth, v.videoHeight) : { W: 320, H: 180 };
  const snap = s.result ?? s.provisional;
  const busy = s.phase === 'counting' || s.phase === 'analyzing';
  const res = s.result;
  const live = s.source === 'camera';
  const liveTally = live && busy;
  const liveCount = liveMarks?.length ?? null;
  const liveDraft = live && res && liveCount !== null && liveCount > 0 && !liveConfirmed;
  const liveReview = live && res && (liveCount === null || liveConfirmed) ? { count: liveCount } : null;
  const savedReview = res ? liveReview ?? manualResult : null;
  const seconds = s.T / FS;
  const review = s.phase === 'done' && s.source === 'file';
  const short = seconds < COUNT_SECONDS;
  const cutOff = AGE_BANDS.find((option) => option.id === band)?.threshold;
  const automated = res && band && !short ? readCount(band, res.rr, res.halfWidth['90'], res.decision === 'ok', { hFast: res.hFast, tau: res.tau }) : null;
  const verdict = automated && band && res ? verifyReading(automated, band, savedReview?.count, {
    low: Math.max(0, res.rr - res.halfWidth['90']), high: res.rr + res.halfWidth['90'],
  }) : null;
  const repeat = verdict?.kind === 'repeat';
  const recount = repeat || verdict?.kind === 'recount' || verdict?.kind === 'borderline';
  useEffect(() => {
    if (review && !manual) videoRef.current!.currentTime = 0;
  }, [review, manual]);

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
    clearTallies();
    start();
  };
  const startFileAlongside = () => {
    clearTallies();
    const video = videoRef.current!;
    video.currentTime = 0;
    setParallelFile(true);
    setManual(true);
    start(true);
    // The operator can still press Play if the browser blocks playback from this click.
    video.play().catch(() => {});
  };
  const breaths = snap ? snap.peaks.length : 0;
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const f = e.dataTransfer.files?.[0];
    if (f && !busy) openFile(f);
  };

  const reading = (
    <>
      <div className={`rate ${res ? '' : 'pending'}`}>
        <span className={`num big ${snap ? '' : 'ghost'}`}>{snap ? Math.round(snap.rr) : '—'}</span>
        <span className="unit">estimated breaths<br />per minute</span>
      </div>
      <p className="range num">
        {res
          ? `90% range ${Math.max(0, res.rr - res.halfWidth['90']).toFixed(1)}–${(res.rr + res.halfWidth['90']).toFixed(1)}`
          : snap ? 'Provisional, still counting' : 'Waiting for a count'}
      </p>
      {!short && cutOff !== undefined && <ThresholdBar threshold={cutOff} rr={res ? res.rr : null} hw={res ? res.halfWidth['90'] : null} />}
    </>
  );
  const examples = s.sample;
  const falseFastSample = examples?.cameraRate !== undefined && cutOff !== undefined
    && examples.ref < cutOff && automated?.kind === 'fast';
  const sampleReference = res && examples && (
    <div className="truth">
      <p>{examples.truth.split('{ref}')[0]}<b className="num">{examples.ref.toFixed(1)}</b>{examples.truth.split('{ref}')[1] ?? ''}
        {examples.eventCount !== undefined && <> The first minute contains <b className="num">{examples.eventCount}</b> scheduled breaths.</>}
      </p>
      {falseFastSample && <p><strong>False fast reading in this example.</strong> The camera moves at {examples.cameraRate?.toFixed(1)} cycles/min.</p>}
    </div>
  );

  return (
    <main className="shell measure">
      <header className="m-head">
        <h1>Count breaths from video.</h1>
        <p>
          Measure breathing from chest and belly movement. Count by hand alongside Tally or review a recording.
        </p>
      </header>

      <div className="m-grid">
        <section className="m-left">
          <div
            className={`viewer ${s.source ? 'live' : ''} ${drag ? 'drag' : ''}`}
            style={{ aspectRatio: `${size.W} / ${size.H}` }}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={onDrop}
          >
            <video ref={videoRef} playsInline muted hidden={!s.source} />
            {s.source && snap && !manual && !live && <HeatOverlay heat={snap.heat} gh={snap.gh} gw={snap.gw} W={size.W} H={size.H} />}
            {!s.source && <div className="sample-preview">
              <img src="samples/training-mannequin.webp" alt="A synthetic infant training mannequin wearing a striped cotton onesie" />
              <div className="sample-preview-copy">
                <div>
                  <span className="eyebrow">Synthetic training clip</span>
                  <h2>Try a one-minute breath count</h2>
                </div>
                {featuredSample && <button className="btn" aria-label="Training mannequin sample" onClick={() => openSample(featuredSample)}>
                  <PlayIcon /> Try the sample
                </button>}
              </div>
            </div>}
            {s.source && (
              <div className="hud">
                {s.phase === 'counting' && !parallelFile && (
                  <span className="chip rec"><i />Counting <b className="num">{clock(s.t / FS)}</b><span className="num"> / {clock(s.T / FS)}</span></span>
                )}
                {s.phase === 'analyzing' && !parallelFile && <span className="chip">Finishing the count&hellip;</span>}
                {s.phase === 'ready' && (
                  <span className="chip">{s.source === 'camera' ? 'Camera on · frame the chest and belly' : s.fileName}</span>
                )}
                {review && !manual && <span className="chip">Highlighted squares show which regions drove the estimate</span>}
              </div>
            )}
            {s.source === 'camera' && busy && (s.hints.dark || s.hints.moving) && (
              <div className="hud" style={{ top: 'auto', bottom: 18 }}>
                {s.hints.dark && <span className="chip warn">Too dark: add light or move closer to a window</span>}
                {s.hints.moving && <span className="chip warn">Camera is moving: rest it on something steady</span>}
              </div>
            )}
            {s.source === 'camera' && s.phase === 'ready' && s.cameras > 1 && (
              <div className="camctl">
                <button onClick={() => openCamera(s.facing === 'environment' ? 'user' : 'environment')}>
                  Switch camera
                </button>
              </div>
            )}
            {s.source && busy && !parallelFile && (
              <div className="progress"><div style={{ width: `${(100 * s.t) / s.T}%` }} /></div>
            )}
          </div>
          <input
            ref={fileRef} type="file" accept="video/*" hidden id="file-input"
            onChange={(e) => { const f = e.target.files?.[0]; if (f && !busy) openFile(f); e.target.value = ''; }}
          />

          {(review || parallelFile) && <ClipReview key={String(manual)} videoRef={videoRef} seconds={seconds} manual={manual}
            wave={res?.wave} peaks={res?.peaks} onFinish={finishRecount} canCompare={res !== null} />}

          {s.source && !review && !liveTally && !liveDraft && !parallelFile && <div className="trace-card">
            <div className="row">
              <span className="eyebrow">Breathing trace</span>
              <span className="legend"><i className="l-wave" />estimated breathing motion <i className="l-tick" />detected breath</span>
            </div>
            <Trace wave={snap?.wave ?? null} peaks={snap?.peaks ?? []} T={s.T} />
          </div>}
        </section>

        <aside className="panel">
          {!s.source ? (
            <div className="block input-picker">
              <h2>Start a measurement</h2>
              {s.phase === 'loading' && <p role="status">Opening video input…</p>}
              <button className="input-option" onClick={() => openCamera()}>
                <CamIcon />
                <span><b>Use this device&rsquo;s camera</b><small>Point a steady camera at the chest and belly.</small></span>
              </button>
              <button className="input-option" onClick={() => fileRef.current?.click()}>
                <FileIcon />
                <span><b>Open a video file</b><small>Choose a recording or drop it into the viewer.</small></span>
              </button>
              {otherSamples.length > 0 && <div className="sample-options" role="group" aria-label="More example videos">
                <span className="eyebrow">More synthetic examples</span>
                {otherSamples.map((x) => <button key={x.id} className="input-option" onClick={() => openSample(x)}>
                  <PlayIcon /><span><b>{x.title}</b><small>{x.blurb}</small></span>
                </button>)}
              </div>}
              {s.error && <div className="verdict recount" role="alert"><b>Measurement could not start</b><p>{s.error}</p></div>}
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
              <p>Mark each breath as you see it. Pause to check a movement or slow the recording when it is hard to follow.</p>
              {parallelFile && busy && <p role="status">Tally is analysing the same segment in the background.</p>}
              {parallelFile && s.error && <p role="alert">{s.error} Your manual count stays visible as you mark it.</p>}
              <button className="btn big" onClick={() => finishRecount(null)}>Breaths are hard to see</button>
              <button className="btn ghost" onClick={() => setReviewMode(false)}>{parallelFile ? 'Show automated analysis' : 'Back to automated result'}</button>
              {parallelFile && <button className="btn ghost" onClick={() => { cancel(); setReviewMode(false); }}>Stop both counts</button>}
            </div>
          ) : <>
          {!short && <div className="block">
            <span className="eyebrow">{s.phase === 'ready' ? 'Select the child’s age' : 'Age group'}</span>
            <div className="seg" role="group" aria-label="Age group">
              {AGE_BANDS.map((b) => (
                <button key={b.id} aria-pressed={band === b.id} disabled={s.phase !== 'ready'} onClick={() => setBand(b.id)}>
                  {b.short}<small>fast ≥ {b.threshold}</small>
                </button>
              ))}
            </div>
            {s.sample && s.phase === 'ready' && !band && <p className="hint">Choose an age group to test its cut-off on this synthetic clip.</p>}
          </div>}

          {snap && !recount && <div className="block">
            <div className="row"><span className="eyebrow">Breaths detected</span><span className="num count">{breaths}</span></div>
            {breaths > 0 ? <TallyMarks count={breaths} dim={!res} /> : <p className="hint">Each breath is tallied here as it is found, in groups of five.</p>}
          </div>}

          <div className="block reading">
            {!recount && reading}
            {res && short && <p className="verdict recount">{seconds}-second clip. Use a full minute for an age-based reading.</p>}
            {verdict && (
              <div className={`verdict ${repeat ? 'recount' : verdict.kind}`} role="status">
                <b>{verdict.title}</b>
                <p>{verdict.detail}</p>
              </div>
            )}
            {savedReview && <p className="review-summary" role="status">
              <b>Manual review</b>
              {savedReview.count === null ? <span>Unable to verify</span> : <span><strong className="num">{savedReview.count}</strong> marked in {seconds} s</span>}
            </p>}
            {recount && <details className="estimate-details" key={savedReview === null ? 'initial' : 'reviewed'}
              open={savedReview !== null && savedReview.count !== null}>
              <summary>Show automated estimate</summary>{reading}{sampleReference}
            </details>}
            {!recount && sampleReference}
            {s.error && <div className="verdict recount" role="alert"><b>Something went wrong</b><p>{s.error}</p></div>}
          </div>

          <div className="actions">
            {s.phase === 'ready' && (
              <>
                {live && <p className="live-instruction">Mark breaths during the minute, then confirm your tally to see the estimate.</p>}
                <button className="btn primary big" disabled={!short && !band} onClick={startCount}>
                  Start counting{short ? ` (${seconds} s)` : ' for 60 s'}
                </button>
                {!live && <button className="btn big" disabled={!short && !band} onClick={startFileAlongside}>Count by hand alongside Tally</button>}
              </>
            )}
            {busy && <button className="btn big" onClick={cancel}>Stop</button>}
            {review && repeat && <button className="btn primary big" onClick={() => fileRef.current?.click()}>Open a new recording</button>}
            {review && <button className={`btn big ${recount && !repeat ? 'primary' : ''}`} onClick={() => setReviewMode(true)}>{repeat ? 'Review this minute' : 'Recount by hand'}</button>}
            {s.phase === 'done' && <button className={`btn big ${recount && review ? '' : 'primary'}`} onClick={resetCount}>{live ? 'Start a new minute' : 'Start over'}</button>}
            {s.phase === 'error' && <button className="btn primary big" onClick={resetCount}>Try again</button>}
            <div className="switch">
              {s.source === 'file' && !busy && <button className="btn ghost" onClick={() => openCamera()}>Use camera</button>}
              {!busy && <button className="btn ghost" onClick={() => fileRef.current?.click()}>Open a video file</button>}
              {!busy && samples.filter((x) => x.id !== s.sample?.id).slice(0, 1).map((x) => (
                <button key={x.id} className="btn ghost" onClick={() => openSample(x)}>Sample: {x.title.toLowerCase()}</button>
              ))}
            </div>
          </div>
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
