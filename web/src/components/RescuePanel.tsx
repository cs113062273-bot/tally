import { useRef, useState } from 'react';
import type { Discrepancy, RescuePlan, ReviewDecision, ReviewEdit, ReviewWindow, rescueOutcome } from '../lib/rescue';

const decisions: { value: ReviewDecision; label: string }[] = [
  { value: 'breath', label: 'Breath' }, { value: 'not-breath', label: 'No breath' }, { value: 'uncertain', label: 'Unclear' },
];

const eventLabel = (event: Discrepancy) => {
  if (event.source === 'model') return 'AI only';
  if (event.source === 'manual') return 'Manual mark';
  if (event.source === 'operator') return 'Review mark';
  if (event.signal === 'observed') return 'Possible shared miss';
  if (event.signal === 'unreadable') return 'Unreadable interval';
  return 'Rhythm gap';
};

export function RescuePanel({ plan, outcome, time, seconds, cutoff, prioritizeShared, requiresNewObservation, onEdit, onPlay, onSeek, onFresh, onClose, onCancel }: {
  plan: RescuePlan; outcome: ReturnType<typeof rescueOutcome>; time: number; seconds: number;
  cutoff?: number; prioritizeShared: boolean;
  requiresNewObservation: boolean; onEdit: (edit: ReviewEdit) => void; onFresh: () => void;
  onPlay: (window: ReviewWindow) => void; onSeek: (position: number) => void; onClose: () => void; onCancel: () => void;
}) {
  const [selected, setSelected] = useState(() => prioritizeShared
    ? Math.max(0, plan.windows.findIndex(window => window.events.some(event => event.signal === 'observed'))) : 0);
  const [inspecting, setInspecting] = useState<Discrepancy | null>(null);
  const nextId = useRef(0);
  const window = plan.windows[selected];
  const pending = (item: ReviewWindow) => item.events.filter(event =>
    event.signal !== 'rhythm' && event.signal !== 'unreadable' && !outcome.current.has(event.id)).length;
  const later = plan.windows.findIndex((item, i) => i > selected && pending(item) > 0);
  const next = later !== -1 ? later : plan.windows.findIndex((item, i) => i < selected && pending(item) > 0);
  const chooseWindow = (index: number) => {
    setInspecting(null);
    setSelected(index);
    onSeek(plan.windows[index].start);
  };
  const inspectEvent = (event: Discrepancy) => {
    setInspecting(event);
    onSeek(event.time);
  };
  const lanes = [
    { label: 'Manual', events: plan.manualEvents.map((time, i) => ({ id: `manual-${i}`, time })) },
    { label: 'AI', events: plan.modelEvents.map((time, i) => ({ id: `ai-${i}`, time })) },
    { label: 'Paired', events: plan.paired.map(([index], i) => ({ id: `pair-${i}`, time: plan.manualEvents[index] })) },
    { label: outcome.pending || outcome.uncertain ? 'Review draft' : 'Reviewed', events: outcome.revisedEvents },
  ];
  const complete = outcome.uncertain === 0 && outcome.pending === 0;
  const decide = (event: Discrepancy, decision: ReviewDecision) => onEdit({ event, decision });
  return <section className="rescue-panel" aria-label="Rescue">
    <div className="analysis-heading"><h2>Rescue</h2>{cutoff !== undefined && <span className="num">Cut-off {cutoff}/min</span>}
      <button type="button" className="btn ghost" onClick={onClose}>Close</button></div>
    {plan.halfRate && <p className="rescue-attention">Possible half-rate count in {plan.halfRate === 'model' ? 'AI events' : 'manual marks'}.</p>}
    <div className="event-lanes" aria-label="Breath event timeline">
      {lanes.map(lane => <div className="event-lane" key={lane.label}>
        <span>{lane.label} <b className="num">{lane.events.length}</b></span>
        <div className="event-track" aria-hidden="true">
          {lane.events.map(event => <i key={event.id} style={{ left: `${100 * event.time / seconds}%` }} />)}
          <em style={{ left: `${100 * time / seconds}%` }} />
        </div>
      </div>)}
    </div>
    {(plan.phaseAdjusted || plan.offset !== 0) && <p className="summary-note">{plan.phaseAdjusted ? 'Alternate waveform phase' : 'Timing alignment'}
      {plan.offset !== 0 && ` · ${Math.abs(plan.offset).toFixed(2)} s shift`}</p>}
    {window && <>
      <div className="rescue-window-list" role="group" aria-label="Review segments">
        {plan.windows.map((item, index) => <button type="button" key={item.start} className="btn"
          aria-pressed={index === selected} onClick={() => chooseWindow(index)}>
          <span className="num">{item.start.toFixed(1)}–{item.end.toFixed(1)} s</span>
          <span>{pending(item) > 0 ? `${pending(item)} pending` : item.rhythmReview || !item.events.length ? 'Inspect segment'
            : item.events.some(event => outcome.current.get(event.id) === 'uncertain' || outcome.conflicts.has(event.id)) ? 'Unclear'
            : item.events.some(event => event.signal === 'rhythm' || event.signal === 'unreadable')
            ? 'Inspect signal' : 'Reviewed'}{item.thresholdRelevant ? ' · cut-off' : ''}</span>
        </button>)}
      </div>
      <div className="rescue-decisions">
        <button type="button" className="btn" onClick={() => onPlay(window)}>Play this segment</button>
        <button type="button" className="btn" disabled={next === -1} onClick={() => chooseWindow(next)}>Next pending</button>
      </div>
      <ul className="rescue-events">{window.events.map(event => <li key={event.id}>
        <button type="button" className="rescue-event-time" onClick={() => inspectEvent(event)}>
          <b className="num">{event.time.toFixed(2)} s</b> {eventLabel(event)}
        </button>
        {event.evidence?.length ? <p className="summary-note">{event.evidence.join(' · ')}</p> : event.closePair && <span className="summary-note">Close to another mark</span>}
        <div className="rescue-decisions" role="group" aria-label={`Decide event at ${event.time.toFixed(2)} seconds`}>
          {decisions.filter(decision => event.signal !== 'unreadable' || decision.value === 'uncertain').map(decision => <button type="button" key={decision.value} className="btn"
            aria-pressed={outcome.current.get(event.id) === decision.value} onClick={() => decide(event, decision.value)}>{decision.label}</button>)}
        </div>
      </li>)}</ul>
    </>}
    <details className="region-details">
      <summary>Edit event marks</summary>
      <label>Choose a reviewed mark <select value={inspecting?.id ?? ''} onChange={e => {
        const mark = outcome.revisedEvents.find(event => event.id === e.currentTarget.value);
        if (mark) inspectEvent({ ...mark, source: mark.id.startsWith('manual-') ? 'manual' : 'operator', closePair: false });
        else setInspecting(null);
      }}>
        <option value="">Select a timestamp</option>
        {outcome.revisedEvents.map(event => <option key={event.id} value={event.id}>{event.time.toFixed(2)} s</option>)}
      </select></label>
      <div className="rescue-decisions">
        <button type="button" className="btn" onClick={() => {
          const event: Discrepancy = { id: `operator-${nextId.current++}-${performance.now()}`, source: 'operator', time, closePair: false };
          decide(event, 'breath');
          setInspecting(event);
        }}>Add at {time.toFixed(2)} s</button>
        <button type="button" className="btn" disabled={!inspecting} onClick={() => {
          if (inspecting) onEdit({ event: inspecting, decision: 'breath', newTime: time });
        }}>Move to playhead</button>
        <button type="button" className="btn" disabled={!inspecting} onClick={() => {
          if (inspecting) decide(inspecting, 'not-breath');
        }}>Remove mark</button>
      </div>
    </details>
    <div className="rescue-decisions">
      <button type="button" className="btn" disabled={!outcome.latestEdit}
        onClick={() => { if (outcome.latestEdit) decide(outcome.latestEdit.event, 'undo'); }}>Undo last change</button>
      <button type="button" className="btn ghost" onClick={onCancel}>Discard review</button>
      {requiresNewObservation && <button type="button" className="btn primary" onClick={onFresh}>Start a fresh observation</button>}
    </div>
    <p className="summary-note" role="status">{complete ? <>Reviewed tally <b className="num">{outcome.count}</b></>
      : `${outcome.pending} pending · ${outcome.uncertain} unclear`}</p>
  </section>;
}
