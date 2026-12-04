export type CaptureCue = 'dark' | 'detail' | 'camera' | 'local' | 'frames';

export class CaptureQuality {
  private previous: Float32Array | null = null;
  private readings: { brightness: number; detail: number; edge: number; local: number }[] = [];

  inspect(gray: Float32Array, width: number, height: number) {
    let brightness = 0, detail = 0, edge = 0, local = 0, inside = 0, outside = 0;
    const previous = this.previous;
    for (let y = 1; y < height - 1; y += 2) for (let x = 1; x < width - 1; x += 2) {
      const index = y * width + x;
      const inGuide = x > width * .2 && x < width * .8 && y > height * .16 && y < height * .84;
      const changed = previous ? Math.abs(gray[index] - previous[index]) : 0;
      if (inGuide) {
        inside++;
        brightness += gray[index];
        detail += (Math.abs(gray[index] - gray[index + 1]) + Math.abs(gray[index] - gray[index + width])) / 2;
        local += changed;
      } else {
        outside++;
        edge += changed;
      }
    }
    this.previous = gray;
    this.readings.push({ brightness: brightness / inside, detail: detail / inside, edge: edge / outside, local: local / inside });
    if (this.readings.length > 4) this.readings.shift();
    if (this.readings.length < 3) return [];
    const sustained = (predicate: (sample: (typeof this.readings)[number]) => boolean) => this.readings.filter(predicate).length >= 3;
    const cues: CaptureCue[] = [];
    if (sustained(sample => sample.brightness < 30)) cues.push('dark');
    else if (sustained(sample => sample.detail < 1.7)) cues.push('detail');
    if (sustained(sample => sample.edge > 6 && sample.local >= 4)) cues.push('camera');
    else if (sustained(sample => sample.local > 8 && sample.local > 2.2 * sample.edge)) cues.push('local');
    return cues;
  }
}
