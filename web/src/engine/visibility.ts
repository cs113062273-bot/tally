export type Visibility = 'visible' | 'dark' | 'flat';
export const DARK_LEVEL = 28;
const MIN_EDGE_CONTRAST = 1;

export function frameVisibility(gray: ArrayLike<number>, width: number, divisor = 1) {
  let brightness = 0, contrast = 0, samples = 0, edges = 0;
  for (let i = 0; i < gray.length; i += 67) {
    brightness += gray[i];
    samples++;
    if (i % width < width - 1) {
      contrast += Math.abs(gray[i] - gray[i + 1]);
      edges++;
    }
  }
  return { brightness: brightness / samples / divisor, contrast: contrast / Math.max(edges, 1) / divisor };
}

/** Gate sustained darkness and visibly flat frames. This does not classify partial occlusion. */
export function clipVisibility(samples: ReturnType<typeof frameVisibility>[]): Visibility {
  if (samples.filter(({ brightness }) => brightness < DARK_LEVEL).length > samples.length / 2) return 'dark';
  if (samples.filter(({ contrast }) => contrast < MIN_EDGE_CONTRAST).length > samples.length / 2) return 'flat';
  return 'visible';
}
