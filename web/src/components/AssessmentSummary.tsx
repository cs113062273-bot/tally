import type { Snapshot } from '../engine/worker';
import { MOTION_AXES } from '../engine/reviewEvidence';
import { AGE_BANDS, type AgeBand } from '../lib/clinical';
import type { assessmentState, PreviousObservation } from '../lib/assessment';
import { FS } from '../lib/capture';
import { ThresholdBar } from './ThresholdBar';
import type { RescuePlan, ReviewEdit } from '../lib/rescue';

const labels = {
  available: 'Estimate available', motion: 'Matched frame-edge motion', insufficient: 'Insufficient motion evidence',
  quality: 'Unclear breathing signal', dark: 'Sustained low light', flat: 'Obscured or low-detail view',
};

export function AssessmentSummary({ result, band, seconds, manual, sample, exampleAge, assessment, rescue, simulation, previous }: {
  result: Snapshot | null; band: AgeBand | null; seconds: number; manual?: { count: number | null; times?: number[] } | null;
  sample?: { ref: number; title: string; models?: string } | null; exampleAge?: boolean;
  assessment: ReturnType<typeof assessmentState>; simulation?: string;
  rescue?: { plan: RescuePlan; edits: ReviewEdit[] };
  previous?: PreviousObservation | null;
}) {
  const age = AGE_BANDS.find(option => option.id === band);
  const available = result?.gate === 'available';
  const range = result && available ? `${Math.max(0, result.rr - result.halfWidth['90']).toFixed(1)}–${(result.rr + result.halfWidth['90']).toFixed(1)}` : null;
  const motionMatch = result?.gate === 'motion' ? [...result.motion.matches].filter(m => Number.isFinite(m.coherence)).sort((a, b) => b.coherence - a.coherence)[0] : null;
  const quality = result ? `${labels[result.gate]}${motionMatch ? ` · ${MOTION_AXES[motionMatch.axis].toLowerCase()}` : ''}` : 'Manual observation';
  const delta = result && available && seconds === 60 && manual?.count != null ? Math.abs(result.rr - manual.count) : null;
  const crosses = delta !== null && age && result && manual?.count != null && ((result.rr >= age.threshold) !== (manual.count >= age.threshold));
  const title = sample ? 'Sample result' : 'Assessment summary';
  const { outcome: reviewed, verdict, usedCount, source, requiresNewObservation } = assessment;
  const eventTimes = (times: number[]) => times.map(time => time.toFixed(2)).join(', ');
  const exportSummary = () => {
    const lines = ['Tally · Respiratory assessment',
      `Age group: ${age?.short ?? 'Not selected'}`, `Observation: ${seconds} seconds`,
      `Age cut-off: ${age && seconds === 60 ? `${age.threshold} breaths/min` : 'Unavailable'}`,
      `AI estimate: ${result ? available ? `${result.rr.toFixed(1)} breaths/min` : 'Withheld' : 'Not run'}`,
      ...(range ? [`90% prediction interval: ${range} breaths/min`] : []),
      `Manual tally: ${manual ? manual.count === null ? 'Unable to verify' : `${manual.count} marked in ${seconds} s` : 'Not recorded'}`,
      ...(previous ? [`Prior observation: ${previous.seconds} s · ${previous.decision}`,
        ...(previous.detail ? [`Prior assessment note: ${previous.detail}`] : []),
        ...(previous.quality ? [`Prior mean brightness: ${previous.quality.light.toFixed(0)}/255`,
          `Prior peak edge motion: ${previous.quality.edge.toFixed(2)} px RMS`] : []),
        `Prior manual tally: ${previous.manual ?? 'Unavailable'}`, 'The current assessment uses the follow-up observation.'] : []),
      ...(simulation ? [`Training scenario: ${simulation}`] : []),
      ...(manual?.times ? [`Original hand marks (s): ${eventTimes(manual.times)}`] : []),
      ...(result && available ? [`Original AI events (s): ${eventTimes(result.peaks.map(tick => tick / FS))}`] : []),
      `Hand tally used for the decision: ${usedCount === null ? 'None' : `${usedCount} (${source})`}`,
      `Fresh observation required: ${requiresNewObservation ? 'Yes' : 'No'}`,
      ...(delta === null ? [] : [`Difference: ${delta.toFixed(1)} breaths/min${age ? crosses ? ' · opposite sides of the cut-off' : ' · same side of the cut-off' : ''}`]),
      `Signal: ${quality}`, `Decision: ${verdict?.title ?? (seconds < 60 ? 'Short observation' : 'Manual tally only')}`,
      ...(verdict ? [`Next step: ${verdict.detail}`] : []),
      ...(reviewed && rescue && assessment.active ? [
        `Rescue: ${rescue.plan.matched} paired, ${reviewed.pending} pending, ${reviewed.uncertain} unclear${rescue.plan.phaseAdjusted ? ' · alternate waveform phase' : ''}`,
        ...(reviewed.pending || reviewed.uncertain || !rescue.edits.length ? [] : [`Reviewed tally: ${reviewed.count} marked in ${seconds} s`]),
        ...(assessment.reviewed === null ? [] : [`Reviewed event timestamps (s): ${eventTimes(reviewed.revisedEvents.map(mark => mark.time))}`]),
        ...rescue.edits.map(({ event, decision, newTime }, index) => `Review ${index + 1}: ${event.time.toFixed(2)} s · ${event.source} ${event.id} · ${decision}${newTime === undefined ? '' : ` → ${newTime.toFixed(2)} s`}`),
      ] : []),
      ...(sample ? [`Synthetic reference: ${sample.ref.toFixed(1)} breaths/min`] : []),
      `Engine: ${result ? sample?.models ?? 'Tally v6 with motion and visibility checks' : 'Manual only'}`,
    ];
    const href = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = href;
    link.download = 'tally-assessment.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };

  return <section className="assessment-summary reading" aria-label={title}>
    <div className="analysis-heading"><h2>{title}</h2><span className="num">{seconds} s</span></div>
    {previous && <p className="summary-note">Follow-up observation · prior result {previous.decision.toLowerCase()}</p>}
    {simulation && <p className="summary-note">{simulation}</p>}
    {age && <div className="row age-summary"><span>{exampleAge ? 'Example age' : 'Age group'} <b>{age.short}</b></span>
      {seconds === 60 && <span className="num">Cut-off {age.threshold}/min</span>}</div>}
    {result && <>
      <div className="assessment-rate">
        {available ? <div className="rate"><strong className="num big">{result.rr.toFixed(1)}</strong><span className="unit">breaths/min</span></div>
          : <strong className="withheld">Withheld</strong>}
        {sample && <span className="sample-ref">Sample reference <b className="num">{sample.ref.toFixed(1)}</b></span>}
      </div>
      {available && <>
        <p className="range num" title="The prediction interval is estimated from errors on calibration videos.">90% range {range}</p>
        {sample && <span className="summary-note">Absolute error <b className="num">{Math.abs(result.rr - sample.ref).toFixed(1)}</b></span>}
        {age && seconds === 60 && <ThresholdBar threshold={age.threshold} rr={result.rr} hw={result.halfWidth['90']} />}
      </>}
      <p className="summary-note">{quality}{available && result.peaks.length > 0 && ` · ${result.peaks.length} detected events`}</p>
    </>}
    {manual && <p className="review-summary" role="status"><b>Manual tally</b>{manual.count === null ? <span>Unable to verify</span> :
      <span><strong className="num">{manual.count}</strong> marked in {seconds} s</span>}</p>}
    {delta !== null && <p className="summary-note"><b className="num">{delta.toFixed(1)}/min</b> difference{age ? crosses ? ' · opposite sides of the cut-off' : ' · same side of the cut-off' : ''}</p>}
    {reviewed && assessment.active && (reviewed.pending > 0 || reviewed.uncertain > 0 || assessment.reviewed !== null) &&
      <p className="review-summary rescue-summary" data-reviewed-count={assessment.reviewed ?? undefined}><b>Rescue review</b><span>{reviewed.pending || reviewed.uncertain
        ? `${reviewed.pending} pending · ${reviewed.uncertain} unclear` : `${assessment.reviewed} after review`}</span></p>}
    {source === 'reviewed hand tally' && <p className="summary-note">Decision uses the reviewed tally.</p>}
    {seconds < 60 && <p className="summary-note">{seconds}-second clip. Use a full minute for an age-based reading.</p>}
    {verdict && <div className={`verdict ${verdict.kind}`} role="status"><b>{verdict.title}</b><p>{verdict.detail}</p></div>}
    <button className="btn summary-download" type="button" onClick={exportSummary}>Download summary</button>
  </section>;
}
