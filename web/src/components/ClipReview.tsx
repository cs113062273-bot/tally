import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { FS, markBreath } from '../lib/capture';
import { Trace } from './Trace';

export function ClipReview({ videoRef, seconds, manual, wave, peaks, onFinish, onTime, stopAt, saveOnly = false, estimateWithheld = false }: {
  videoRef: RefObject<HTMLVideoElement | null>;
  seconds: number;
  manual: boolean;
  wave?: Float64Array;
  peaks?: number[];
  onFinish: (marks: number[]) => void;
  onTime: (seconds: number) => void;
  stopAt?: RefObject<number | null>;
  saveOnly?: boolean;
  estimateWithheld?: boolean;
}) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [slow, setSlow] = useState(false);
  const [marks, setMarks] = useState<number[]>([]);
  const [observed, setObserved] = useState(false);
  const [error, setError] = useState(false);
  const finished = time >= seconds;

  useEffect(() => {
    const video = videoRef.current!;
    let frame = 0;
    const sync = () => {
      const limit = stopAt?.current ?? seconds;
      if (limit < seconds && video.currentTime >= limit && stopAt) {
        stopAt.current = null;
        video.pause();
        video.currentTime = limit;
      }
      if (video.currentTime >= seconds) {
        setObserved(true);
        video.pause();
        if (video.currentTime > seconds) video.currentTime = seconds;
      }
      const time = Math.min(seconds, Math.floor(video.currentTime * 10) / 10);
      setTime(time);
      onTime(time);
    };
    const tick = () => {
      sync();
      if (!video.paused) frame = requestAnimationFrame(tick);
    };
    const onPlay = () => { cancelAnimationFrame(frame); setPlaying(true); tick(); };
    const onPause = () => { cancelAnimationFrame(frame); setPlaying(false); sync(); };
    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('seeked', sync);
    if (video.paused) sync();
    else onPlay();
    return () => {
      cancelAnimationFrame(frame);
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('seeked', sync);
    };
  }, [videoRef, seconds, onTime, stopAt]);

  function restart() {
    const video = videoRef.current!;
    video.pause();
    video.currentTime = 0;
    setTime(0);
    setMarks([]);
    setObserved(false);
  }

  async function togglePlayback() {
    const video = videoRef.current!;
    if (!video.paused) { video.pause(); return; }
    if (finished) restart();
    setError(false);
    try { await video.play(); } catch { setError(true); }
  }

  function addMark() {
    const video = videoRef.current!;
    if (video.currentTime <= 0 || video.currentTime >= seconds || video.seeking) return;
    const timestamp = video.currentTime;
    setMarks((old) => markBreath(old, timestamp));
  }

  return (
    <section className="clip-review" aria-label={manual ? 'Manual recount' : 'Video playback'} onKeyDown={event => {
      if (!manual || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key.toLowerCase() === 'b') { event.preventDefault(); addMark(); }
      if (event.key === 'Backspace') { event.preventDefault(); setMarks(old => old.slice(0, -1)); }
    }}>
      <div className="review-heading">
        <h2>{manual ? 'Manual recount' : wave ? 'Breathing trace' : 'Review the recording'}</h2>
        <span className="num" aria-label="Playback time">{time.toFixed(1)} / {seconds} s</span>
      </div>
      {manual ? (
        <div className="review-timeline" aria-label="Manual event timeline">
          <div className="review-played" style={{ width: `${100 * time / seconds}%` }} />
          {[...marks].sort((a, b) => a - b).map(mark => <button key={mark} type="button" aria-label={`Jump to breath at ${mark.toFixed(1)} s`}
            title={`${mark.toFixed(1)} s`} style={{ left: `${100 * mark / seconds}%` }} onClick={() => {
              const video = videoRef.current!;
              video.pause();
              video.currentTime = mark;
            }} />)}
        </div>
      ) : <>
        {!estimateWithheld && <div className="review-trace">
          <Trace wave={wave ?? null} peaks={peaks ?? []} T={seconds * FS} height={76} />
          <div className="review-cursor" aria-hidden="true" style={{ left: `${100 * time / seconds}%` }} />
        </div>}
        <input className="review-scrub" type="range" aria-label="Seek in analysed video" min={0} max={seconds} step={0.1}
          value={time} onChange={(event) => {
            const time = event.currentTarget.valueAsNumber;
            if (stopAt) stopAt.current = null;
            videoRef.current!.currentTime = time;
            setTime(time);
            onTime(time);
          }} />
      </>}
      <div className="review-controls">
        {!(manual && finished) && <button className="btn" autoFocus={manual && time === 0} onClick={togglePlayback}>{playing ? 'Pause' : time === 0 ? 'Play from start' : finished ? 'Replay' : 'Play'}</button>}
        <button className="btn" aria-pressed={slow} onClick={() => { videoRef.current!.playbackRate = slow ? 1 : 0.5; setSlow(!slow); }}>Slow playback</button>
        {manual && <>
          <button className="btn primary" aria-keyshortcuts="B" onClick={addMark} disabled={time === 0 || finished}>Mark a breath <kbd aria-hidden="true">B</kbd></button>
          <button className="btn ghost" aria-keyshortcuts="Backspace" onClick={() => setMarks((old) => old.slice(0, -1))} disabled={!marks.length}>Undo mark</button>
          <button className="btn ghost" onClick={restart} disabled={time === 0 && !marks.length}>Restart recount</button>
        </>}
      </div>
      {manual && (
        <div className="manual-tally" role="status">
          <b className="num">{marks.length}</b>
          <span>{marks.length === 1 ? 'breath' : 'breaths'} marked{observed ? ` in ${seconds} seconds` : ''}</span>
          {observed && <button className="btn" disabled={!marks.length} onClick={() => onFinish(marks)}>
            {saveOnly ? 'Save manual tally' : 'Compare with estimate'}
          </button>}
        </div>
      )}
      {error && <p role="alert">Playback could not start. Try playing again.</p>}
    </section>
  );
}
