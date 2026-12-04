import { CameraSampling } from './cameraSampling';
import { grayscale } from './capture';

export type CameraInput =
  | { type: 'start'; width: number; height: number; frames: number }
  | { type: 'frame'; frame: VideoFrame };
export type CameraMessage =
  | { type: 'sample'; index: number; gray: Float32Array }
  | { type: 'interrupted'; reason: string };

const send = (message: CameraMessage, transfer: Transferable[] = []) =>
  (self as unknown as Worker).postMessage(message, transfer);

let sampler: CameraSampling | undefined;
let ctx: OffscreenCanvasRenderingContext2D | null = null;

self.onmessage = ({ data }: MessageEvent<CameraInput>) => {
  try {
    if (data.type === 'start') {
      ctx = new OffscreenCanvas(data.width, data.height).getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Camera canvas unavailable');
      sampler = new CameraSampling(data.frames);
      return;
    }
    const frame = data.frame, canvas = ctx;
    if (!sampler || sampler.done || !canvas) return;
    const { width, height } = canvas.canvas;
    sampler.push(frame.timestamp / 1e6, () => {
      canvas.drawImage(frame, 0, 0, width, height);
      return grayscale(canvas.getImageData(0, 0, width, height).data);
    }, (index, gray) => send({ type: 'sample', index, gray }, [gray.buffer]));
  } catch (error) {
    send({ type: 'interrupted', reason: error instanceof Error ? error.message : 'Capture stopped' });
    sampler = undefined;
  } finally {
    if (data.type === 'frame') data.frame.close();
  }
};
