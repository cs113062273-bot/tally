import { useEffect, useState, type RefObject } from 'react';
import { Grabber } from '../lib/capture';
import { CaptureQuality, type CaptureCue } from '../lib/captureQuality';

const text: Record<CaptureCue, string> = {
  dark: 'Add more light', detail: 'Check focus and clear the view', camera: 'Steady the camera',
  local: 'Wait for large movements to settle', frames: 'Camera preview is interrupted',
};

export function CaptureCoach({ videoRef, framing }: { videoRef: RefObject<HTMLVideoElement | null>; framing: boolean }) {
  const [state, setState] = useState<{ cues: CaptureCue[]; ready: boolean }>({ cues: [], ready: false });
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const ratio = video.videoWidth / video.videoHeight;
    const width = ratio >= 1 ? 120 : Math.round(120 * ratio), height = ratio >= 1 ? Math.round(120 / ratio) : 120;
    const grabber = new Grabber(width, height);
    const quality = new CaptureQuality();
    let lastFrame = -1;
    let presentFrame = -1;
    let callback = 0;
    const hasFrameCallback = typeof video.requestVideoFrameCallback === 'function';
    let lastUpdate = performance.now();
    let samples = 0;
    const observe: VideoFrameRequestCallback = (_now, frame) => {
      presentFrame = frame.presentedFrames;
      callback = video.requestVideoFrameCallback(observe);
    };
    if (hasFrameCallback) callback = video.requestVideoFrameCallback(observe);
    const update = (cues: CaptureCue[], ready: boolean) => setState(old =>
      old.ready === ready && old.cues.join(',') === cues.join(',') ? old : { cues, ready });
    const timer = window.setInterval(() => {
      const frame = hasFrameCallback ? presentFrame : video.currentTime;
      if (video.readyState >= 2 && frame !== lastFrame) {
        lastFrame = frame;
        lastUpdate = performance.now();
        try { update(quality.inspect(grabber.grab(video), width, height), ++samples >= 3); }
        catch { update(['frames'], false); }
      } else if (performance.now() - lastUpdate > 600) update(['frames'], false);
    }, 180);
    return () => {
      window.clearInterval(timer);
      if (callback) video.cancelVideoFrameCallback(callback);
    };
  }, [videoRef]);

  return <>
    {framing && <div className="capture-guide" aria-hidden="true" />}
    <div className="hud capture-coach" role="status" aria-label="Capture quality">
      {state.cues.length ? state.cues.map(cue => <span className="chip warn" key={cue}>{text[cue]}</span>)
        : framing && <span className="chip">{state.ready ? 'Framing ready' : 'Checking the view'}</span>}
    </div>
  </>;
}
