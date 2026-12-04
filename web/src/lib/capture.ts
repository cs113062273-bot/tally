// Frame capture at the engine's input format: gray levels 0..255, long side 320 px, 10 frames per second.
export const FS = 10;
export const LONG_SIDE = 320;
export const VIDEO_PIXELS_UNAVAILABLE = 'This browser is not providing readable video frames. Use another browser or count by hand.';
// A second tap within 250 ms of video time is treated as a duplicate.
export function markBreath(marks: number[], seconds: number): number[] {
  return marks.length && seconds - marks[marks.length - 1] < 0.25 ? marks : [...marks, seconds];
}

export function frameSize(vw: number, vh: number): { W: number; H: number } {
  return vw >= vh
    ? { W: LONG_SIDE, H: Math.round((LONG_SIDE * vh) / vw) }
    : { W: Math.round((LONG_SIDE * vw) / vh), H: LONG_SIDE };
}

export function grayscale(rgba: Uint8ClampedArray): Float32Array {
  if (!rgba[3] && !rgba.some((value, i) => i % 4 === 3 && value > 0)) {
    throw new Error(VIDEO_PIXELS_UNAVAILABLE);
  }
  const gray = new Float32Array(rgba.length / 4);
  for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
    gray[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  }
  return gray;
}

export class Grabber {
  readonly W: number; readonly H: number;
  private ctx: CanvasRenderingContext2D;
  constructor(W: number, H: number) {
    this.W = W; this.H = H;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    this.ctx = c.getContext('2d', { willReadFrequently: true })!;
    this.ctx.imageSmoothingEnabled = true;
    this.ctx.imageSmoothingQuality = 'high';
  }
  grab(src: CanvasImageSource): Float32Array {
    this.ctx.drawImage(src, 0, 0, this.W, this.H);
    return grayscale(this.ctx.getImageData(0, 0, this.W, this.H).data);
  }
}

export type Facing = 'environment' | 'user';

/** Open a camera, preferring the requested facing mode; degrade gracefully on older or picky devices. */
export async function openCamera(facing: Facing = 'environment'): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('insecure'), { name: 'InsecureContext' });
  const attempts: MediaStreamConstraints[] = [
    { audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } } },
    { audio: false, video: { facingMode: { ideal: facing } } },
    { audio: false, video: true },
  ];
  let last: unknown;
  for (const c of attempts) {
    try { return await navigator.mediaDevices.getUserMedia(c); } catch (e) {
      last = e;
      const n = (e as DOMException)?.name;
      if (n === 'NotAllowedError' || n === 'SecurityError') throw e;
    }
  }
  throw last;
}

export async function countCameras(): Promise<number> {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput').length;
  } catch { return 1; }
}

/** Cheap per-frame quality cues: mean brightness and mean absolute change from the previous frame (gray 0..255). */
export class QualityMeter {
  private prev: Float32Array | null = null;
  bright = 128; motion = 0;
  update(g: Float32Array) {
    let sb = 0, sd = 0, n = 0;
    const p = this.prev;
    for (let i = 0; i < g.length; i += 7) {
      sb += g[i];
      if (p) sd += Math.abs(g[i] - p[i]);
      n++;
    }
    this.bright = 0.8 * this.bright + 0.2 * (sb / n);
    if (p) this.motion = 0.7 * this.motion + 0.3 * (sd / n);
    this.prev = g.slice();
  }
  get dark() { return this.bright < 28; }
  get moving() { return this.motion > 9; }
}

/** Seek through a video element at 10 Hz. Calls onFrame for each sampled frame; awaits it (back-pressure). */
export async function sampleVideo(
  video: HTMLVideoElement, start: number, n: number, onFrame: (k: number) => Promise<void> | void,
  signal: { cancelled: boolean },
): Promise<void> {
  for (let k = 0; k < n && !signal.cancelled; k++) {
    const t = start + k / FS;
    if (!video.seeking && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && Math.abs(video.currentTime - t) < 1e-6) {
      await onFrame(k);
      continue;
    }
    await new Promise<void>((res, rej) => {
      const cleanup = () => { clearTimeout(timer); video.removeEventListener('seeked', done); video.removeEventListener('error', failed); };
      const done = () => { cleanup(); res(); };
      const failed = () => { cleanup(); rej(new Error('decode')); };
      const timer = setTimeout(failed, 10000);
      video.addEventListener('seeked', done);
      video.addEventListener('error', failed);
      video.currentTime = t;
    });
    await onFrame(k);
  }
}
