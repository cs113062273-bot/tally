import { useEffect, useRef, useState, type RefObject } from 'react';
import { warpPreview, type MotionField } from '../engine/motionPreview';

export function MotionPreview({ videoRef, field, width, height, amplifiable }: {
  videoRef: RefObject<HTMLVideoElement | null>; field: MotionField; width: number; height: number; amplifiable: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [gain, setGain] = useState(2);
  const [steady, setSteady] = useState(true);
  const [regions, setRegions] = useState(false);
  useEffect(() => {
    const video = videoRef.current;
    const ctx = canvas.current?.getContext('2d', { willReadFrequently: true });
    if (!video || !ctx) return;
    const output = ctx.createImageData(width, height);
    let frame = 0;
    let previousTime = -1;
    const draw = (force: boolean) => {
      if (video.readyState < 2 || video.seeking || (!force && Math.abs(video.currentTime - previousTime) < .065)) return;
      previousTime = video.currentTime;
      ctx.drawImage(video, 0, 0, width, height);
      warpPreview(ctx.getImageData(0, 0, width, height).data, output.data, width, height, 4, field, video.currentTime, amplifiable ? gain : 1, steady);
      ctx.putImageData(output, 0, 0);
      if (regions && amplifiable) {
        ctx.fillStyle = '#55e2c659';
        field.support.forEach((weight, index) => {
          if (weight < .27) return;
          ctx.fillRect((index % field.columns) * width / field.columns, Math.floor(index / field.columns) * height / field.rows,
            width / field.columns, height / field.rows);
        });
      }
    };
    const tick = () => { draw(false); if (!video.paused) frame = requestAnimationFrame(tick); };
    const play = () => { cancelAnimationFrame(frame); tick(); };
    const update = () => draw(true);
    video.addEventListener('play', play);
    video.addEventListener('seeked', update);
    video.addEventListener('pause', update);
    update();
    if (!video.paused) play();
    return () => {
      cancelAnimationFrame(frame);
      video.removeEventListener('play', play);
      video.removeEventListener('seeked', update);
      video.removeEventListener('pause', update);
    };
  }, [videoRef, field, width, height, amplifiable, gain, steady, regions]);

  return <figure className="motion-preview" aria-label="Enhanced motion">
    <figcaption>Enhanced view <span>Review aid</span></figcaption>
    <canvas ref={canvas} width={width} height={height} aria-label="Stabilized optical-flow preview" />
    <div className="motion-preview-options">
      {amplifiable && <label>Motion <select value={gain} onChange={event => setGain(Number(event.currentTarget.value))}>
        <option value={1}>1×</option><option value={2}>2×</option>
      </select></label>}
      <label><input type="checkbox" checked={steady} onChange={event => setSteady(event.currentTarget.checked)} /> Stabilize</label>
      {amplifiable && <label><input type="checkbox" checked={regions} onChange={event => setRegions(event.currentTarget.checked)} /> Model regions</label>}
    </div>
  </figure>;
}
