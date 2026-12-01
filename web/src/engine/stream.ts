// Streaming front end of the analysis: frames are pushed one at a time (10 Hz), each 10-s segment is
// processed as soon as its last frame arrives, and only the spectral stage runs at the end.
// For any prefix that ends on a segment boundary the result is identical to batch analyze().
import {
  analyzeSignals, gridShape, jumpFrames, meanAbsDiff, prepareFrame, segmentLK, segmentStarts, Stitcher, STAB_MIN_SPREAD,
  type Analysis, type Params,
} from './analysis';
import { cameraSpread, ShakeTracker, warpFrame } from './stab';

export class StreamAnalyzer {
  readonly H: number; readonly W: number; readonly T: number; readonly p: Params;
  readonly gh: number; readonly gw: number;
  private starts: number[]; private L: number;
  private next = 0;                         // index into starts of the next segment to process
  private frames = new Map<number, Float32Array>();
  private sframes = new Map<number, Float32Array>();   // v7: stabilised + blurred frames
  private raw: Float32Array[] = [];                     // v7: raw frames until the tracker's reference exists
  private tracker: ShakeTracker | null = null;
  readonly shifts: [number, number][] = [];
  private prev: Float32Array | null = null;
  private gm: Float64Array;
  private st: Stitcher;
  t = 0;                                    // frames received
  covered = 0;                              // frames covered by processed segments

  constructor(H: number, W: number, T: number, p: Params) {
    this.H = H; this.W = W; this.T = T; this.p = p;
    [this.gh, this.gw] = gridShape(H, W, p);
    ({ starts: this.starts, L: this.L } = segmentStarts(T, p));
    this.gm = new Float64Array(Math.max(T - 1, 0));
    this.st = new Stitcher(T, this.gh * this.gw, this.starts.length > 1);
  }

  /** Push one gray frame (0..255). Returns true when a new segment was processed. */
  push(gray: Float32Array): boolean {
    if (this.t >= this.T) return false;
    const f = prepareFrame(gray, this.H, this.W, this.p);
    if (this.prev) this.gm[this.t - 1] = meanAbsDiff(f, this.prev);
    this.prev = f;
    this.frames.set(this.t, f);
    this.t++;
    if (this.p.stab) this.track(gray);
    let did = false;
    while (this.next < this.starts.length && this.starts[this.next] + this.L <= this.t) {
      const a = this.starts[this.next];
      const seg: Float32Array[] = [];
      const moved = !!this.p.stab && cameraSpread(this.shifts.slice(a, a + this.L)) >= STAB_MIN_SPREAD;
      for (let k = a; k < a + this.L; k++) seg.push((moved ? this.sframes : this.frames).get(k)!);
      this.st.add(a, this.L, segmentLK(seg, this.H, this.W, moved || !this.p.stab ? this.p : { ...this.p, gmc: 0 }));
      this.covered = a + this.L;
      this.next++;
      const keepFrom = this.next < this.starts.length ? this.starts[this.next] : this.T;
      for (const k of [...this.frames.keys()]) if (k < keepFrom) { this.frames.delete(k); this.sframes.delete(k); }
      did = true;
    }
    return did;
  }

  /** v7: camera tracking. The reference is the median of the first 10 s (or of the whole clip if shorter). */
  private track(gray: Float32Array) {
    const nref = Math.min(this.T, 100);
    const add = (g: Float32Array) => {
      const d = this.tracker!.next(g, this.H, this.W);
      this.shifts.push(d);
      this.sframes.set(this.shifts.length - 1, prepareFrame(warpFrame(g, this.H, this.W, d), this.H, this.W, this.p));
    };
    if (this.tracker) { add(gray); return; }
    this.raw.push(gray);
    if (this.raw.length === nref) {
      this.tracker = new ShakeTracker(this.raw, this.H, this.W, (this.p.stab ?? 0) >= 2);
      for (const g of this.raw) add(g);
      this.raw = [];
    }
  }

  /** Camera shake so far (robust spread of the shift track, px). */
  get cam(): number { return this.shifts.length ? cameraSpread(this.shifts) : 0; }

  get done(): boolean { return this.next >= this.starts.length; }

  /** Analysis of everything covered so far (equals batch analysis of the first `covered` frames). */
  analysis(): Analysis | null {
    const n = this.covered;
    if (n < this.L) return null;
    const X = this.st.resultUpTo(n);
    const J = this.p.jump_z > 0 ? jumpFrames(this.gm.subarray(0, n - 1), this.p.jump_z) : [];
    const res = analyzeSignals(X, n, this.gh, this.gw, J, this.p);
    res.cam = this.p.stab ? cameraSpread(this.shifts.slice(0, n)) : 0;
    return res;
  }
}
