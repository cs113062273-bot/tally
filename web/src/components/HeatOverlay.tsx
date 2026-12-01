import { useEffect, useRef } from 'react';

/** Where the count came from: block reliability drawn over the frame (blocks are 16 px at 320-px scale). */
export function HeatOverlay({ heat, gh, gw, W, H, cell = 8, bcells = 2 }: {
  heat: Float32Array | null; gh: number; gw: number; W: number; H: number; cell?: number; bcells?: number;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    c.width = W * 2; c.height = H * 2;
    const g = c.getContext('2d')!;
    g.setTransform(2, 0, 0, 2, 0, 0);
    g.clearRect(0, 0, W, H);
    if (!heat) return;
    const acc = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#2a45c4';
    const order = Array.from(heat.keys()).sort((a, b) => heat[b] - heat[a]);
    const top = new Set(order.slice(0, 32));
    // per-cell maximum over the overlapping blocks that cover it, drawn once (no alpha stacking)
    const ch = gh + bcells - 1, cw = gw + bcells - 1;
    const cellV = new Float32Array(ch * cw);
    for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
      const v = heat[by * gw + bx];
      for (let dy = 0; dy < bcells; dy++) for (let dx = 0; dx < bcells; dx++) {
        const i = (by + dy) * cw + bx + dx;
        if (v > cellV[i]) cellV[i] = v;
      }
    }
    g.fillStyle = acc;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const v = cellV[y * cw + x];
      if (v < 0.5) continue;
      g.globalAlpha = Math.min(0.38, (v - 0.5) * 0.9);
      g.fillRect(x * cell, y * cell, cell, cell);
    }
    g.globalAlpha = 1;
    g.strokeStyle = 'rgba(255,255,255,0.75)'; g.lineWidth = 0.6;
    for (const b of top) {
      const by = Math.floor(b / gw), bx = b % gw;
      g.strokeRect(bx * cell + 0.5, by * cell + 0.5, cell * bcells - 1, cell * bcells - 1);
    }
  }, [heat, gh, gw, W, H, cell, bcells]);
  return <canvas ref={ref} className="heat" aria-hidden="true" />;
}
