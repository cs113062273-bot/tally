import { FS } from './capture';

export const MAX_FRAME_GAP = 0.16;
const CLOCK_TOLERANCE = 1e-6;

/** Put genuine observations on the estimator's 10 Hz grid. Never extrapolate across a missing interval. */
export class CameraSampling {
  private startedAt: number | undefined;
  private previous: { at: number; gray: Float32Array } | undefined;
  private readonly total: number;
  private n = 0;

  constructor(total: number) { this.total = total; }

  get done() { return this.n >= this.total; }

  push(at: number, grab: () => Float32Array, emit: (index: number, gray: Float32Array) => void) {
    this.startedAt ??= at;
    const time = at - this.startedAt;
    const before = this.previous;
    if (!Number.isFinite(time) || (before && time < before.at)) throw new Error('Camera timestamps are out of order');
    if (before && time - before.at > MAX_FRAME_GAP) {
      throw new Error(`A camera sample is missing (${Math.round((time - before.at) * 1000)} ms gap)`);
    }
    if (before && time === before.at) return;
    const gray = grab();
    while (before && !this.done && time + CLOCK_TOLERANCE >= (this.n + 1) / FS) {
      const target = (this.n + 1) / FS;
      const fraction = Math.min(1, Math.max(0, (target - before.at) / (time - before.at)));
      const sample = new Float32Array(gray.length);
      for (let i = 0; i < sample.length; i++) sample[i] = before.gray[i] + fraction * (gray[i] - before.gray[i]);
      emit(this.n++, sample);
    }
    this.previous = { at: time, gray };
  }
}
