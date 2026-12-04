import { useEffect, useMemo, useRef, useState } from 'react';
import { FrequencyEvidence, RegionalEvidence, WindowEvidence } from '../components/AnalysisPanel';
import { MOTION_SCALE, MOTION_STEP, type RegionName, type RegionPoint } from '../engine/reviewEvidence';
import { AssessmentSummary } from '../components/AssessmentSummary';
import { assessmentState, type PreviousObservation } from '../lib/assessment';
import { ClipReview } from '../components/ClipReview';
import { CaptureCoach } from '../components/CaptureCoach';
import { HeatOverlay } from '../components/HeatOverlay';
import { MotionPreview } from '../components/MotionPreview';
import { RescuePanel } from '../components/RescuePanel';
import { QualityRescue } from '../components/QualityRescue';
import { Trace } from '../components/Trace';
import { FS, frameSize, markBreath, type Facing } from '../lib/capture';
import { AGE_BANDS, type AgeBand } from '../lib/clinical';
import { incorporateLocalGaps, localGapCandidates, prioritizeRhythmGaps } from '../lib/localRescue';
import { alternatePhase, halfRatePattern, planRescue, rankRescue, sharedMissCandidates, type ReviewEdit } from '../lib/rescue';
import { COUNT_SECONDS, loadSamples, useMeasure, type SampleEntry } from '../lib/useMeasure';
import './measure.css';

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const LAYERS = [
  ['original', 'Original'], ['motion', 'Motion'], ['reliability', 'Reliability'], ['edge', 'Frame edge'],
] as const;
type Layer = typeof LAYERS[number][0];
const SCENARIOS = [
  { id: 'A', sample: 'training-calm', title: 'Manual miss' },
  { id: 'B', sample: 'training-fast', title: 'Shared miss' },
  { id: 'C', sample: 'training-mannequin', title: 'Near the cut-off' },
  { id: 'D', sample: 'training-shake', title: 'Camera motion' },
  { id: 'E', sample: 'training-obscured', title: 'Obscured view' },
] as const;
type Scenario = typeof SCENARIOS[number];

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
  const [manualResult, setManualResult] = useState<{ count: number | null; times?: number[] } | null>(null);
  const [reviewEdits, setReviewEdits] = useState<ReviewEdit[]>([]);
  const [rescueOpen, setRescueOpen] = useState(false);
  const [rescueStarted, setRescueStarted] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const [removedCycles, setRemovedCycles] = useState<{ start: number; end: number }[]>([]);
  const [trainingError, setTrainingError] = useState(false);
  const [previousObservation, setPreviousObservation] = useState<PreviousObservation | null>(null);
  const [sameRecordingRepeat, setSameRecordingRepeat] = useState<string | null>(null);
  const [followUpError, setFollowUpError] = useState(false);
  const followUpFile = useRef<PreviousObservation | null>(null);
  const openedFile = useRef<{ name: string; size: number; lastModified: number } | null>(null);
  const [enhanced, setEnhanced] = useState(false);
  const previewStop = useRef<number | null>(null);
  const [time, setTime] = useState(0);
  const [layerChoice, setLayer] = useState<Layer | null>(null);
  const [regionMarks, setRegionMarks] = useState<Partial<Record<RegionName, RegionPoint>>>({});
  const [marking, setMarking] = useState<RegionName | null>(null);
  const markerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const input = fileRef.current;
    const clear = () => { followUpFile.current = null; };
    input?.addEventListener('cancel', clear);
    return () => input?.removeEventListener('cancel', clear);
  }, []);
  useEffect(() => {
    if (marking) markerRef.current?.focus();
  }, [marking]);
  const [samples, setSamples] = useState<SampleEntry[]>([]);
  useEffect(() => { loadSamples().then(setSamples); }, []);
  const featuredSample = samples.find((sample) => sample.id === 'training-mannequin');
  const otherSamples = samples.filter((sample) => sample !== featuredSample && !sample.fixture);
  const sample = s.sample;
  useEffect(() => {
    if (!scenario || !sample || sample.id !== scenario.sample || scenario.id === 'D' || scenario.id === 'E') return;
    const controller = new AbortController();
    void fetch(`samples/${sample.id}.json`, { signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error('Missing scenario labels');
      return response.json() as Promise<{ breath_times: number[] }>;
    }).then(({ breath_times: onsets }) => {
      if (controller.signal.aborted) return;
      const omitted = scenario.id === 'C' ? [7, 15, 22, 29, 36, 42] : [8, 17, 24];
      const cycles = onsets.slice(0, -1).map((start, i) => ({ start, end: onsets[i + 1] }));
      const annotated = cycles.flatMap(({ start, end }, i) => omitted.includes(i) ? [] : [start + .4 * (end - start)])
        .filter(time => time < COUNT_SECONDS);
      setManualResult({ count: annotated.length, times: annotated });
      if (scenario.id === 'B') setRemovedCycles(cycles.filter((_, i) => omitted.includes(i)));
    }).catch(() => { if (!controller.signal.aborted) setTrainingError(true); });
    return () => controller.abort();
  }, [sample, scenario]);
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
  const withheld = !!res && res.gate !== 'available';
  const layer = layerChoice ?? (trainingSample ? withheld ? 'edge' : 'motion' : 'original');
  const displayEvidence = !!res && !manual && !liveDraft;
  const enhancedField = displayEvidence && review && enhanced ? res?.preview : null;
  const motionMap = res?.evidence.maps[Math.min(res.evidence.maps.length - 1, Math.floor(time / MOTION_STEP))];
  const cutOff = AGE_BANDS.find(option => option.id === selectedBand)?.threshold;
  const rescue = useMemo(() => {
    if (!displayEvidence || res.gate !== 'available' || !review || short || !manualResult?.times || res.peaks.length < 3) return null;
    const eligible = (time: number) => !removedCycles.some(cycle => time >= cycle.start && time < cycle.end);
    const plan = planRescue(manualResult.times, res.peaks.map(tick => tick / FS).filter(eligible), seconds, cutOff,
      alternatePhase(res.wave, res.rr, FS).filter(eligible));
    if (!res.reviewSignals) return rankRescue(plan, [], seconds, cutOff);
    const prior = sharedMissCandidates(plan, res.reviewSignals, res.evidence.windows);
    const local = localGapCandidates(plan, res.reviewSignals, res.evidence.windows, prior);
    const reviewPlan = incorporateLocalGaps(plan, prior, local);
    const ranked = rankRescue(reviewPlan.plan, reviewPlan.additions, seconds, cutOff);
    return prioritizeRhythmGaps(ranked, res.evidence.windows, seconds, FS);
  }, [displayEvidence, res, review, short, manualResult, seconds, cutOff, removedCycles]);
  const liveHalfRate = displayEvidence && liveConfirmed && !!liveMarks && res.gate === 'available'
    && halfRatePattern(liveMarks, res.peaks.map(tick => tick / FS)) !== null;
  const assessment = useMemo(() => assessmentState({ result: res, band: selectedBand, seconds, manual: savedReview?.count,
    plan: rescue, edits: reviewEdits, reviewing: rescueStarted, liveHalfRate, followUp: previousObservation !== null, sameRecordingRepeat }),
  [res, selectedBand, seconds, savedReview?.count, rescue, reviewEdits, rescueStarted, liveHalfRate, previousObservation, sameRecordingRepeat]);
  const verdict = assessment.verdict;
  const interruptedAt = live && s.phase === 'error' && s.t > 0 ? s.t / FS : undefined;
  const qualityRescue = (displayEvidence && (withheld || review && short && !!res.inspection?.length)) || (interruptedAt !== undefined && !manual);
  const currentQuality = res && res.evidence.windows.length ? { gate: res.gate,
    light: res.evidence.windows.reduce((sum, window) => sum + window.luminance, 0) / res.evidence.windows.length,
    edge: Math.max(0, ...res.evidence.windows.flatMap(window => window.margins)) } : null;
  const repeat = verdict?.kind === 'repeat';
  const recount = withheld || repeat || verdict?.kind === 'recount' || verdict?.kind === 'borderline';
  useEffect(() => {
    if (review && !manual && !exampleAge) videoRef.current!.currentTime = 0;
  }, [review, manual, exampleAge]);
  const liveCounting = liveTally && s.phase === 'counting';
  useEffect(() => {
    if (!liveCounting) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.key.toLowerCase() !== 'b') return;
      event.preventDefault();
      const time = videoRef.current!.currentTime;
      setLiveMarks((marks) => marks && markBreath(marks, time));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [liveCounting, videoRef]);

  const setReviewMode = (next: boolean) => {
    if (next && s.source === 'file' && verdict?.kind === 'repeat') setSameRecordingRepeat(verdict.detail);
    const video = videoRef.current!;
    video.pause();
    video.playbackRate = 1;
    video.currentTime = 0;
    previewStop.current = null;
    setRescueOpen(false);
    setReportOpen(false);
    setManual(next);
    if (!next) setParallelFile(false);
  };

  const finishRecount = (times: number[] | null) => {
    setManualResult(times ? { count: times.length, times } : { count: null });
    setReviewEdits([]);
    setRescueStarted(false);
    setReviewMode(false);
  };
  const clearTallies = () => {
    setLiveMarks([]);
    setLiveConfirmed(false);
    setManualResult(null);
    setRemovedCycles([]);
    setScenario(null);
    setTrainingError(false);
    setReviewEdits([]);
    setRescueOpen(false);
    setRescueStarted(false);
    setReportOpen(false);
    previewStop.current = null;
    setEnhanced(false);
    setLayer(null);
    setRegionMarks({});
    setMarking(null);
    setTime(0);
  };

  const changeSource = (select: () => void) => {
    if (manual) setReviewMode(false);
    clearTallies();
    setBand(null);
    setPreviousObservation(null);
    setSameRecordingRepeat(null);
    setFollowUpError(false);
    followUpFile.current = null;
    openedFile.current = null;
    select();
  };

  const openCamera = (facing?: Facing) => changeSource(() => chooseCamera(facing));
  const openFile = (file: File, previous: PreviousObservation | null = null) => {
    const prior = openedFile.current;
    if (previous && prior?.name === file.name && prior.size === file.size && prior.lastModified === file.lastModified) {
      setFollowUpError(true);
      return;
    }
    changeSource(() => chooseFile(file));
    openedFile.current = { name: file.name, size: file.size, lastModified: file.lastModified };
    if (previous) {
      setBand(previous.band);
      setPreviousObservation(previous);
    }
  };
  const openSample = (sample: SampleEntry) => changeSource(() => chooseSample(sample));
  const resetCount = () => {
    if (live) setSameRecordingRepeat(null);
    else if (verdict?.kind === 'repeat') setSameRecordingRepeat(verdict.detail);
    setFollowUpError(false);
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
    previewStop.current = null;
    setTime(position);
    if (review && videoRef.current) videoRef.current.currentTime = position;
  };
  const playRange = ({ start, end }: { start: number; end: number }) => {
    const video = videoRef.current;
    if (!video || !review) return;
    video.pause();
    video.currentTime = start;
    previewStop.current = end;
    void video.play().catch(() => {});
  };
  const freshObservation = () => {
    setFollowUpError(false);
    const previous = { band: selectedBand, seconds: res ? seconds : Math.floor(s.t / FS),
      decision: verdict?.title ?? 'Interrupted observation', detail: verdict?.detail,
      manual: assessment.usedCount ?? savedReview?.count ?? null,
      quality: currentQuality };
    if (live) {
      setPreviousObservation(previous);
      resetCount();
    } else {
      followUpFile.current = previous;
      fileRef.current?.click();
    }
  };
  const startRescue = () => {
    setReportOpen(false);
    setRescueOpen(true);
    setRescueStarted(true);
  };
  const placeRegion = (name: RegionName, x: number, y: number) => {
    const limit = (v: number) => Math.min(.99, Math.max(.01, v));
    setRegionMarks((old) => ({ ...old, [name]: { x: limit(x), y: limit(y) } }));
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDrag(false);
    const f = e.dataTransfer.files?.[0];
    if (f && !busy) openFile(f);
  };
  const summary = (res || savedReview) && <AssessmentSummary result={res} band={selectedBand} seconds={seconds}
    manual={savedReview} sample={sample?.kind === 'synthetic' && sample.id !== 'training-obscured' ? sample : null}
    exampleAge={!!exampleAge} assessment={assessment} simulation={scenario && `Synthetic case ${scenario.id} · ${scenario.title}${scenario.id === 'B'
      ? ' · omissions injected in both review lists' : ['A', 'C'].includes(scenario.id) ? ' · simulated hand tally' : ''}` || undefined}
    rescue={rescue ? { plan: rescue, edits: reviewEdits } : undefined} previous={previousObservation} />;

  return (
    <main className="shell measure">
      <header className="m-head">
        <div><h1>Pediatric breathing assessment</h1>
          <p>Measure breathing, find disputed breaths, and verify the count.</p></div>
        <a className="btn compare-link" href="#compare">Compare recordings <span aria-hidden="true">↗</span></a>
      </header>

      {s.source && <div className="assessment-stages layer-tabs" aria-label="Assessment workflow">
        <span aria-current={!res ? 'step' : undefined}>Capture</span>
        <button type="button" disabled={!displayEvidence} aria-pressed={displayEvidence && !rescueOpen && !reportOpen}
          onClick={() => { setReportOpen(false); setRescueOpen(false); previewStop.current = null; }}>Analyze</button>
        <button type="button" className="rescue-stage" disabled={!rescue && !qualityRescue} aria-pressed={rescueOpen}
          onClick={startRescue}>Rescue</button>
        <button type="button" disabled={manual || liveDraft || !(res || savedReview)} aria-pressed={reportOpen}
          onClick={() => { setRescueOpen(false); previewStop.current = null; setReportOpen(true); }}>Report</button>
      </div>}

      <div className="m-grid">
        <section className="m-left">
          {displayEvidence && !live && <div className="viewer-toolbar">
            <h2>Video</h2>
            <div className="layer-tabs" role="group" aria-label="Video overlay">
              {LAYERS.filter(([id]) => id !== 'reliability' || !withheld).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={!enhancedField && layer === id} onClick={() => {
                  setEnhanced(false);
                  setLayer(id);
                }}>{label}</button>
              ))}
              {res?.preview && <button type="button" className="enhance-toggle" aria-pressed={enhanced} onClick={() => setEnhanced(!enhanced)}>Enhance</button>}
            </div>
          </div>}
          <div className={`viewer-pair${enhancedField ? ' enhanced' : ''}`}>
          <div
            className={`viewer ${s.source ? 'live' : ''} ${drag ? 'drag' : ''} ${trainingSample ? 'training-sample' : ''}`}
            style={{ aspectRatio: `${size.W} / ${size.H}`, maxWidth: s.source ? 312 * size.W / size.H : undefined }}
            onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
            onDragLeave={() => setDrag(false)}
            onDrop={onDrop}
          >
            <video ref={videoRef} playsInline muted hidden={!s.source} controls={!!exampleAge && !manual && !review} />
            {displayEvidence && res && !enhancedField && !live && layer !== 'original' && motionMap && (layer !== 'reliability' || !withheld) && <>
              <HeatOverlay heat={layer === 'reliability' ? res.heat : motionMap.motion} gh={res.gh} gw={res.gw} W={size.W} H={size.H}
                cell={res.evidence.cell} bcells={res.evidence.blockCells} mode={layer} scale={MOTION_SCALE} />
              <span className="overlay-key">{layer === 'reliability' ? 'Whole-clip model weights ? 0.5?1' :
                `${layer === 'edge' ? 'Edge' : 'Local'} motion · ${motionMap.start.toFixed(1)}–${motionMap.end.toFixed(1)} s · 0–1 px RMS`}</span>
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
            {live && (s.phase === 'ready' || busy) && <CaptureCoach videoRef={videoRef} framing={s.phase === 'ready'} />}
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
          {enhancedField && <MotionPreview videoRef={videoRef} field={enhancedField} width={size.W} height={size.H} amplifiable={!withheld} />}
          </div>
          <input
            ref={fileRef} type="file" accept="video/*" hidden id="file-input"
            onChange={(e) => {
              const f = e.target.files?.[0], previous = followUpFile.current;
              followUpFile.current = null;
              if (f && !busy) openFile(f, previous);
              e.target.value = '';
            }}
          />

          {(review || parallelFile || manual) && <ClipReview key={String(manual)} videoRef={videoRef} seconds={seconds} manual={manual}
            wave={withheld ? undefined : res?.wave} peaks={withheld ? undefined : res?.peaks}
            onFinish={finishRecount} onTime={setTime} stopAt={previewStop} saveOnly={!res || withheld} estimateWithheld={withheld} />}

          {res && !review && !liveTally && !liveDraft && !parallelFile && !withheld && <div className="trace-card">
            <div className="row">
              <span className="eyebrow">Breathing trace</span>
              <span className="legend"><i className="l-wave" />estimated breathing motion <i className="l-tick" />detected breath</span>
            </div>
            <div className="review-trace"><Trace wave={res.wave} peaks={res.peaks} T={s.T} height={76} />
              <div className="review-cursor" aria-hidden="true" style={{ left: `${100 * time / seconds}%` }} /></div>
          </div>}
          {displayEvidence && res && <WindowEvidence result={res} time={time} seek={seek} />}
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
              <details className="region-details training-cases">
                <summary>Try a Rescue case</summary>
                <div className="rescue-decisions">
                  {SCENARIOS.map(item => {
                    const clip = samples.find(candidate => candidate.id === item.sample);
                    return clip && <button key={item.id} type="button" className="btn" onClick={() => {
                      changeSource(() => chooseSample(clip, false));
                      setScenario(item);
                      startRescue();
                    }}>{item.title}</button>;
                  })}
                </div>
              </details>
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
                }} aria-keyshortcuts="B">Mark a breath <kbd aria-hidden="true">B</kbd></button>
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
              {parallelFile && busy && <p role="status">Analysing video… <span className="num">{Math.round(100 * s.t / s.T)}%</span></p>}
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
          {busy && exampleAge && <div className="block sample-progress">
            <span className="age-summary">Example age <b>{AGE_BANDS.find(option => option.id === exampleAge)?.short}</b></span>
            <label htmlFor="sample-progress">{s.phase === 'analyzing' ? 'Finishing analysis' : 'Analysing sample…'}</label>
            <progress id="sample-progress" max={s.T} value={s.t} />
          </div>}
          {busy && !exampleAge && <div className="block sample-progress">
            <label htmlFor="analysis-progress">{s.phase === 'analyzing' ? 'Finishing analysis' : 'Analysing video…'}</label>
            <progress id="analysis-progress" max={s.T} value={s.t} />
          </div>}
          {!rescueOpen && summary}
          {trainingError && <p role="alert">The training event labels could not be loaded.</p>}
          {previousObservation?.quality && currentQuality && <div className="quality-comparison" aria-label="Retake quality comparison">
            <h3>Retake quality</h3>
            <span>Brightness <b className="num">{previousObservation.quality.light.toFixed(0)} → {currentQuality.light.toFixed(0)}</b></span>
            <span>Peak edge motion <b className="num">{previousObservation.quality.edge.toFixed(2)} → {currentQuality.edge.toFixed(2)} px RMS</b></span>
            <span>{currentQuality.gate === 'available' ? 'Estimate now available' : 'Estimate still withheld'}</span>
          </div>}
          {qualityRescue && rescueOpen && <QualityRescue result={res} recorded={review} short={short} interruptedAt={interruptedAt}
            onPlay={playRange} onEnhance={() => setEnhanced(true)} onFresh={freshObservation}
            onManual={review ? () => setReviewMode(true) : undefined} />}
          {rescue && rescueOpen && <RescuePanel plan={rescue} outcome={assessment.outcome!} time={time} seconds={seconds}
            cutoff={cutOff} prioritizeShared={scenario?.id === 'B'}
            requiresNewObservation={assessment.requiresNewObservation} onFresh={freshObservation}
            onEdit={edit => setReviewEdits(old => [...old, edit])}
            onCancel={() => { setReviewEdits([]); setRescueOpen(false); setRescueStarted(false); previewStop.current = null; }}
            onSeek={position => { videoRef.current?.pause(); seek(position); }}
            onPlay={playRange} onClose={() => { setRescueOpen(false); previewStop.current = null; }} />}
          {rescueOpen && summary}
          {followUpError && <p role="alert">Choose a different recording for the follow-up minute.</p>}
          {s.error && <div className="verdict recount" role="alert"><p>{s.error}</p></div>}

          <div className="actions">
            {qualityRescue && !rescueOpen && <button type="button" className="btn primary quality-rescue-entry" onClick={startRescue}>Review recording quality</button>}
            {rescue && !rescueOpen && <button type="button" className="btn primary rescue-entry" onClick={startRescue}>
              {rescue.events.length ? `Review ${rescue.events.length} event differences` : 'Compare breath events'}
            </button>}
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
            {review && repeat && <button className="btn primary big" onClick={freshObservation}>Open a new recording</button>}
            {review && <button className={`btn big ${recount && !repeat ? 'primary' : ''}`} onClick={() => setReviewMode(true)}>{repeat ? 'Review this minute' : 'Recount by hand'}</button>}
            {s.phase === 'done' && <button className={`btn big ${recount && review ? '' : 'primary'}`}
              onClick={live && assessment.requiresNewObservation ? freshObservation : resetCount}>{live ? 'Start a new minute' : 'Start over'}</button>}
            {s.phase === 'error' && <>
              <button className="btn primary big" onClick={interruptedAt !== undefined ? freshObservation : resetCount}>Try again</button>
              <button className="btn ghost" onClick={startManual}>Count by hand only</button>
            </>}
            {(!busy || exampleAge) && <button className="btn ghost" onClick={() => changeSource(clearSource)}>Change source</button>}
          </div>
          {displayEvidence && res && !withheld && !rescueOpen && !reportOpen && <FrequencyEvidence result={res} threshold={short ? undefined : cutOff} />}
          {displayEvidence && (res?.gate === 'motion' || res?.gate === 'quality') && res.evidence.spectrum.length > 0 && <details className="region-details diagnostic-details">
            <summary>Inspect rejected signal</summary>
            <Trace wave={res.wave} peaks={[]} T={s.T} height={64} label="Rejected waveform" />
            <FrequencyEvidence result={res} />
          </details>}
          {displayEvidence && res && review && !withheld && !rescueOpen && !reportOpen && <RegionalEvidence result={res} time={time}
            marks={regionMarks} marking={marking} chooseRegion={name => {
              videoRef.current?.pause();
              setMarking(name);
            }} />}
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
