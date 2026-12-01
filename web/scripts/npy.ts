// Minimal .npy reader for the research frame cache (uint16 / uint8, C order).
import { readFileSync } from 'fs';

export function readNpy(path: string): { data: Uint16Array | Uint8Array | Float32Array; shape: number[] } {
  const buf = readFileSync(path);
  const hlen = buf.readUInt16LE(8);
  const header = buf.subarray(10, 10 + hlen).toString('latin1');
  const descr = /'descr':\s*'([^']+)'/.exec(header)![1];
  const shape = /'shape':\s*\(([^)]*)\)/.exec(header)![1].split(',').filter((s) => s.trim()).map(Number);
  const off = 10 + hlen;
  const raw = buf.buffer.slice(buf.byteOffset + off, buf.byteOffset + buf.length);
  if (!['<u2', '|u1', '<f4'].includes(descr)) throw new Error(`Unsupported npy dtype ${descr}`);
  const data = descr === '<u2' ? new Uint16Array(raw) : descr === '<f4' ? new Float32Array(raw) : new Uint8Array(raw);
  return { data, shape };
}

/** Frames as gray levels 0..255 (uint16 cache is gray16 = 257 x gray8). */
export function framesFromNpy(path: string): { frames: Float32Array[]; H: number; W: number } {
  const { data, shape } = readNpy(path);
  const [T, H, W] = shape;
  const div = data instanceof Uint16Array ? 257 : 1;
  const frames: Float32Array[] = [];
  for (let t = 0; t < T; t++) {
    const f = new Float32Array(H * W);
    for (let i = 0; i < H * W; i++) f[i] = data[t * H * W + i] / div;
    frames.push(f);
  }
  return { frames, H, W };
}

/** Rate augmentation, identical to research/tally_ref/augment.time_scale (linear blend at positions k*s). */
export function timeScale(frames: Float32Array[], s: number, maxLen = frames.length): Float32Array[] {
  if (s === 1) return frames;
  const n = frames.length, out: Float32Array[] = [];
  for (let k = 0; out.length < maxLen; k++) {
    const t = k * s;
    if (t > n - 1 + 1e-9 * s) break;
    const i0 = Math.floor(t), i1 = Math.min(i0 + 1, n - 1), a = Math.fround(t - i0);
    const f0 = frames[i0], f1 = frames[i1], f = new Float32Array(f0.length);
    for (let i = 0; i < f.length; i++) f[i] = (1 - a) * f0[i] + a * f1[i];
    out.push(f);
  }
  return out;
}
