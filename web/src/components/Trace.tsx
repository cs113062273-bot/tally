import { useEffect, useRef } from 'react';

/** Fused breathing waveform with detected breaths. wave covers the first wave.length samples of `T`. */
export function Trace({ wave, peaks, T, fs = 10, height = 120, label = 'Breathing trace' }: {
  wave: Float64Array | null; peaks: number[]; T: number; fs?: number; height?: number; label?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const draw = () => {
      const computed = getComputedStyle(c);
      const css = (name: string) => computed.getPropertyValue(name).trim();
      const dpr = window.devicePixelRatio || 1;
      const w = c.clientWidth, h = height;
      c.width = w * dpr; c.height = h * dpr;
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      const padB = 20, top = 18, ph = h - padB - top;
      const X = (t: number) => (t / T) * w;
      // grid: every 10 s
      g.strokeStyle = css('--line'); g.lineWidth = 1;
      g.fillStyle = css('--ink-3'); g.font = `11px ${css('--mono')}`; g.textBaseline = 'alphabetic';
      for (let s = 0; s <= T / fs; s += 10) {
        const x = Math.round(X(s * fs)) + 0.5;
        g.beginPath(); g.moveTo(x, top); g.lineTo(x, top + ph); g.stroke();
        g.textAlign = s === 0 ? 'left' : s >= T / fs ? 'right' : 'center';
        g.fillText(`${s}s`, x, h - 5);
      }
      if (!wave || wave.length < 2) return;
      let lo = Infinity, hi = -Infinity;
      for (const v of wave) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      const Y = (v: number) => top + ph - ((v - lo) / (hi - lo + 1e-12)) * ph;
      const grad = g.createLinearGradient(0, top, 0, top + ph);
      const acc = css('--accent');
      grad.addColorStop(0, acc + '33'); grad.addColorStop(1, acc + '00');
      g.beginPath(); g.moveTo(X(0), top + ph);
      for (let t = 0; t < wave.length; t++) g.lineTo(X(t), Y(wave[t]));
      g.lineTo(X(wave.length - 1), top + ph); g.closePath(); g.fillStyle = grad; g.fill();
      g.beginPath();
      g.moveTo(X(0), Y(wave[0]));
      for (let t = 1; t < wave.length; t++) g.lineTo(X(t), Y(wave[t]));
      g.strokeStyle = acc; g.lineWidth = 1.8; g.lineJoin = 'round'; g.stroke();
      // breaths: tick above the trace + dot on the peak
      g.fillStyle = css('--ink');
      for (const k of peaks) {
        const x = X(k);
        g.fillRect(Math.round(x) - 1, 2, 2, 10);
        g.beginPath(); g.arc(x, Y(wave[k]), 2.6, 0, Math.PI * 2); g.fill();
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [wave, peaks, T, fs, height]);
  return <canvas ref={ref} style={{ width: '100%', height, display: 'block' }} aria-label={label} />;
}
