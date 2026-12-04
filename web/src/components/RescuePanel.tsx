import { useState } from 'react';
import { rescueOutcome, type Discrepancy, type RescuePlan, type ReviewDecision, type ReviewEdit, type ReviewWindow } from '../lib/rescue';

const decisions: { value: ReviewDecision; label: string }[] = [
  { value: 'breath', label: 'Breath' }, { value: 'not-breath', label: 'No breath' }, { value: 'uncertain', label: 'Unclear' },
];

export function RescuePanel({ plan, edits, threshold, onEdit, onPlay, onSeek, onClose }: {
  plan: RescuePlan; edits: ReviewEdit[]; threshold?: number;
  onEdit: (event: Discrepancy, decision: ReviewDecision) => void;
  onPlay: (window: ReviewWindow) => void; onSeek: (position: number) => void; onClose: () => void;
}) {
  const [selected, setSelected] = useState(0);
  const window = plan.windows[selected];
  const outcome = rescueOutcome(plan, edits);
  const complete = outcome.uncertain === 0 && outcome.pending === 0;
  const changedSide = complete && threshold !== undefined && ((plan.manualCount >= threshold) !== (outcome.count >= threshold));
  return <section className="rescue-panel" aria-label="Rescue">
    <div className="analysis-heading"><h2>Rescue</h2><button type="button" className="btn ghost" onClick={onClose}>Close</button></div>
    <div className="rescue-counts">
      <span>Manual <b className="num">{plan.manualCount}</b></span>
      <span>AI events <b className="num">{plan.modelCount}</b></span>
      <span>Paired <b className="num">{plan.matched}</b></span>
    </div>
    {(plan.phaseAdjusted || plan.offset !== 0) && <p className="summary-note">{plan.phaseAdjusted ? 'Alternate waveform phase' : 'Timing alignment'}
      {plan.offset !== 0 && ` · ${Math.abs(plan.offset).toFixed(2)} s shift`}</p>}
    {plan.halfRate && <p className="rescue-attention">Possible half-rate count in {plan.halfRate === 'model' ? 'AI events' : 'manual marks'}.</p>}
    {window ? <>
      <div className="rescue-window-list" role="group" aria-label="Review segments">
        {plan.windows.map((item, index) => {
          const pending = item.events.filter(event => !outcome.current.has(event.id)).length;
          return <button type="button" key={item.start} className="btn" aria-pressed={index === selected} onClick={() => {
            setSelected(index);
            onSeek(item.start);
          }}><span className="num">{item.start.toFixed(1)}–{item.end.toFixed(1)} s</span>
            <span>{pending} pending{item.thresholdRelevant ? ' · cut-off' : ''}</span></button>;
        })}
      </div>
      <button type="button" className="btn" onClick={() => onPlay(window)}>Play this segment</button>
      <ul className="rescue-events">
        {window.events.map(event => <li key={event.id}>
          <button type="button" className="rescue-event-time" onClick={() => onSeek(event.time)}>
            <b className="num">{event.time.toFixed(2)} s</b> {event.source === 'model' ? 'AI only' : 'Manual only'}
          </button>
          {event.closePair && <span className="summary-note">Close to another mark</span>}
          <div className="rescue-decisions" role="group" aria-label={`Decide event at ${event.time.toFixed(2)} seconds`}>
            {decisions.map(decision => <button type="button" key={decision.value} className="btn"
              aria-pressed={outcome.current.get(event.id) === decision.value} onClick={() => onEdit(event, decision.value)}>{decision.label}</button>)}
          </div>
        </li>)}
      </ul>
      <p className="summary-note" role="status">{complete ? <>Reviewed tally <b className="num">{outcome.count}</b>{changedSide && ' · crosses the age cut-off'}</>
        : `${outcome.pending} pending · ${outcome.uncertain} unclear`}</p>
      {(outcome.uncertain > 0 || changedSide) && <p className="rescue-attention">Use a fresh full minute to resolve the uncertainty.</p>}
    </> : <p className="summary-note">The event lists align. A breath missed by both counts won’t appear here.</p>}
  </section>;
}
