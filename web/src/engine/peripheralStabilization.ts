import { cameraSpread, ShakeTracker } from './stab';

type PatchMotion = { x: number; y: number; u: number; v: number };
type Similarity = { tx: number; ty: number; expansion: number; rotation: number };
const identity: Similarity = { tx: 0, ty: 0, expansion: 0, rotation: 0 };

function fit(points: PatchMotion[]): Similarity {
  const average = (key: keyof PatchMotion) => points.reduce((sum, point) => sum + point[key], 0) / points.length;
  const x = average('x'), y = average('y'), u = average('u'), v = average('v');
  let diagonal = 0, cross = 0, norm = 0;
  for (const p of points) {
    const dx = p.x - x, dy = p.y - y, du = p.u - u, dv = p.v - v;
    diagonal += dx * du + dy * dv;
    cross += dx * dv - dy * du;
    norm += dx * dx + dy * dy;
  }
  const expansion = diagonal / norm, rotation = cross / norm;
  return { tx: u - expansion * x + rotation * y, ty: v - rotation * x - expansion * y, expansion, rotation };
}

function error(p: PatchMotion, m: Similarity) {
  return Math.hypot(p.u - m.tx - m.expansion * p.x + m.rotation * p.y,
    p.v - m.ty - m.rotation * p.x - m.expansion * p.y);
}

function robustFit(points: PatchMotion[]): Similarity | null {
  let inliers: PatchMotion[] = [], bestError = Infinity;
  for (let l = 0; l < points.length - 1; l++) for (let r = l + 1; r < points.length; r++) {
    const m = fit([points[l], points[r]]);
    const group = points.filter((p) => error(p, m) <= .8);
    const total = group.reduce((sum, p) => sum + error(p, m), 0);
    if (group.length > inliers.length || (group.length === inliers.length && total < bestError)) {
      inliers = group;
      bestError = total;
    }
  }
  if (inliers.length < 3) return null;
  const model = fit(inliers);
  return Math.abs(model.rotation) <= .10 && Math.abs(model.expansion) <= .10 ? model : null;
}

function warp(input: Float32Array, H: number, W: number, m: Similarity) {
  const out = new Float32Array(input.length), cx = (W - 1) / 2, cy = (H - 1) / 2;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const xx = Math.min(W - 1, Math.max(0, x + m.tx + m.expansion * (x - cx) - m.rotation * (y - cy)));
    const yy = Math.min(H - 1, Math.max(0, y + m.ty + m.rotation * (x - cx) + m.expansion * (y - cy)));
    const a = Math.floor(xx), b = Math.floor(yy), dx = xx - a, dy = yy - b;
    const nextX = Math.min(a + 1, W - 1), nextY = Math.min(b + 1, H - 1);
    out[y * W + x] = (1 - dy) * ((1 - dx) * input[b * W + a] + dx * input[b * W + nextX])
      + dy * ((1 - dx) * input[nextY * W + a] + dx * input[nextY * W + nextX]);
  }
  return out;
}

/** Research: fit translation, rotation and scale from agreeing corner patches and leave the central subject unused. */
export function stabilizeByMargins(frames: Float32Array[], H: number, W: number) {
  const ph = 4 * Math.floor(.32 * H / 4), pw = 4 * Math.floor(.25 * W / 4);
  if (ph < 32 || pw < 32) return { frames, applied: false, coverage: 0 };
  const initial = Math.min(60, frames.length);
  const patches = [0, 1].flatMap((row) => [0, 1].map((column) => {
    const top = row ? H - ph : 0, left = column ? W - pw : 0;
    const crop = (f: Float32Array) => {
      const out = new Float32Array(ph * pw);
      for (let j = 0; j < ph; j++) out.set(f.subarray((top + j) * W + left, (top + j) * W + left + pw), j * pw);
      return out;
    };
    const tracker = new ShakeTracker(frames.slice(0, initial).map(crop), ph, pw, false, 16, 10, .003);
    return { x: left + (pw - W) / 2, y: top + (ph - H) / 2, crop, tracker };
  }));
  const models = frames.map((frame) => robustFit(patches.map(({ x, y, tracker, crop }) => {
    const [u, v] = tracker.next(crop(frame), ph, pw);
    return { x, y, u, v };
  })));
  const usable = models.filter((model): model is Similarity => model !== null);
  const coverage = usable.length / frames.length;
  const drift = Math.max(
    cameraSpread(usable.map((m) => [m.tx, m.ty])),
    cameraSpread(usable.map((m) => [m.expansion * W / 2, m.rotation * W / 2])),
  );
  const applied = coverage >= .9 && drift >= .3;
  if (!applied) return { frames, applied, coverage };
  let last = usable[0] ?? identity;
  const stabilize = (frame: Float32Array, i: number) => {
    last = models[i] ?? last;
    return warp(frame, H, W, last);
  };
  return { frames: frames.map(stabilize), applied, coverage };
}
