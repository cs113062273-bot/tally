import { useEffect, useState } from 'react';
import type { RefObject } from 'react';
import { FS, markBreath } from '../lib/capture';
import { Trace } from './Trace';

export function ClipReview({ videoRef, seconds, manual, wave, peaks, onFinish, onTime, saveOnly = false, estimateWithheld = false }: {
  videoRef: RefObject<HTMLVideoElement | null>;
  seconds: number;
  manual: boolean;
  wave?: Float64Array;
  peaks?: number[];
  onFinish: (count: number) => void;
  onTime: (seconds: number) => void;
  saveOnly?: boolean;
  estimateWithheld?: boolean;
}) {
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [slow, setSlow] = useState(false);
  const [marks, setMarks] = useState<number[]>([]);
  const [error, setError] = useState(false);
  const finished = time >= seconds;

  useEffect(() => {
    const video = videoRef.current!;
    let frame = 0;
    const sync = () => {
      if (video.currentTime >= seconds) {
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
  }, [videoRef, seconds, onTime]);

  function restart() {
    const video = videoRef.current!;
    video.pause();
    video.currentTime = 0;
    setTime(0);
    setMarks([]);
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
    <section className="clip-review" aria-label={manual ? 'Manual recount' : 'Video playback'}>
      <div className="review-heading">
        <h2>{manual ? 'Manual recount' : wave ? 'Breathing trace' : 'Review the recording'}</h2>
        <span className="num" aria-label="Playback time">{time.toFixed(1)} / {seconds} s</span>
      </div>
      {manual ? (
        <div className="review-timeline" aria-hidden="true">
          <div className="review-played" style={{ width: `${100 * time / seconds}%` }} />
          {marks.map((mark) => <i key={mark} style={{ left: `${100 * mark / seconds}%` }} />)}
        </div>
      ) : <>
        {!estimateWithheld && <div className="review-trace">
          <Trace wave={wave ?? null} peaks={peaks ?? []} T={seconds * FS} height={76} />
          <div className="review-cursor" aria-hidden="true" style={{ left: `${100 * time / seconds}%` }} />
        </div>}
        <input className="review-scrub" type="range" aria-label="Seek in analysed video" min={0} max={seconds} step={0.1}
          value={time} onChange={(event) => {
            const time = event.currentTarget.valueAsNumber;
            videoRef.current!.currentTime = time;
            setTime(time);
            onTime(time);
          }} />
      </>}
      <div className="review-controls">
        {!(manual && finished) && <button className="btn" autoFocus={manual && time === 0} onClick={togglePlayback}>{playing ? 'Pause' : time === 0 ? 'Play from start' : finished ? 'Replay' : 'Play'}</button>}
        <button className="btn" aria-pressed={slow} onClick={() => { videoRef.current!.playbackRate = slow ? 1 : 0.5; setSlow(!slow); }}>Slow playback</button>
        {manual && <>
          <button className="btn primary" onClick={addMark} disabled={time === 0 || finished}>Mark a breath</button>
          <button className="btn ghost" onClick={() => setMarks((old) => old.slice(0, -1))} disabled={!marks.length}>Undo mark</button>
          <button className="btn ghost" onClick={restart} disabled={time === 0 && !marks.length}>Restart recount</button>
        </>}
      </div>
      {manual && (
        <div className="manual-tally" role="status">
          <b className="num">{marks.length}</b>
          <span>{marks.length === 1 ? 'breath' : 'breaths'} marked{finished ? ` in ${seconds} seconds` : ''}</span>
          {finished && <button className="btn" disabled={!marks.length} onClick={() => onFinish(marks.length)}>
            {saveOnly ? 'Save manual tally' : 'Compare with estimate'}
          </button>}
        </div>
      )}
      {error && <p role="alert">Playback could not start. Try playing again.</p>}
    </section>
  );
}
