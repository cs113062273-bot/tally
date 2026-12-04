import type { Snapshot } from '../engine/worker';

function qualityWindows(result: Snapshot) {
  return result.evidence.windows.map(window => {
    const margin = Math.max(0, ...window.margins);
    const flags = [window.luminance < 28 ? 'Low light' : '', (window.contrast ?? 2) < 1 ? 'Low detail or blocked view' : '',
      window.jumps ? `${window.jumps} frame jumps` : '', margin >= .19 ? 'Frame-edge motion' : '',
      window.local > .25 && window.local > 2 * margin ? 'Local motion' : ''].filter(Boolean);
    const severity = result.gate === 'dark' ? 255 - window.luminance : result.gate === 'flat' ? 1 / (.25 + (window.contrast ?? 0))
      : result.gate === 'motion' ? margin : flags.length + window.jumps * .3 + (1 / (1 + window.local));
    return { window, flags, severity };
  }).sort((a, b) => b.severity - a.severity || a.window.start - b.window.start);
}

export function QualityRescue({ result, recorded, short, interruptedAt, onPlay, onEnhance, onFresh, onManual }: {
  result: Snapshot | null; recorded: boolean; interruptedAt?: number;
  short: boolean; onPlay: (window: { start: number; end: number }) => void; onEnhance: () => void; onFresh: () => void; onManual?: () => void;
}) {
  const windows = result ? qualityWindows(result) : [];
  const inspection = result?.inspection ?? [];
  const tip = result?.gate === 'dark' ? 'Increase the light on the chest and abdomen.'
    : result?.gate === 'flat' ? 'Clear the view and bring the chest and abdomen into focus.'
      : result?.gate === 'motion' ? 'Steady the camera and keep the chest in frame.'
        : result?.gate === 'insufficient' || result?.gate === 'available' && short ? 'Record an uninterrupted full minute.'
          : interruptedAt !== undefined ? 'Keep the camera connected and the tab visible for a fresh full minute.'
            : 'Reframe the chest and abdomen in a steady, evenly lit view.';
  return <section className="rescue-panel" aria-label="Quality Rescue">
    <div className="analysis-heading"><h2>Quality Rescue</h2><span>{result?.gate === 'available' && short ? 'Full minute needed' : 'AI estimate withheld'}</span></div>
    <p className="summary-note">{tip}</p>
    {interruptedAt !== undefined && !result && <p className="rescue-attention">Observation interrupted at approximately {interruptedAt.toFixed(1)} s.</p>}
    {recorded && inspection.length > 0 && <div className="rescue-window-list" aria-label="Inspect local movement">
      {inspection.map(window => <button key={window.start} type="button" className="btn" onClick={() => onPlay(window)}>
        <b className="num">{window.start.toFixed(1)}–{window.end.toFixed(1)} s</b>
        <span>Repeated motion in {window.regions} regions</span>
      </button>)}
    </div>}
    {recorded && windows.length > 0 && <div className="rescue-window-list" aria-label="Review quality intervals">
      {windows.map(({ window, flags }) => <button key={window.start} type="button" className="btn" onClick={() => onPlay(window)}>
        <b className="num">{window.start.toFixed(1)}–{window.end.toFixed(1)} s</b>
        <span>{flags.join(' · ') || 'Check breathing visibility'}</span>
      </button>)}
    </div>}
    <div className="rescue-decisions">
      {recorded && result?.preview && <button type="button" className="btn" onClick={onEnhance}>Inspect stabilization</button>}
      {onManual && <button type="button" className="btn" onClick={onManual}>Observe the full clip</button>}
      <button type="button" className="btn primary" onClick={onFresh}>Start a fresh observation</button>
    </div>
  </section>;
}
