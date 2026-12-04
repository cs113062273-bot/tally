import { readFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import type { Analysis } from '../src/engine/analysis';
import { median } from '../src/engine/dsp';

const FEATURES = ['prom', 'prom_pool', 'imp', 'logamp', 'peak_hz', 'ych', 'xch', 'ch_u', 'ch_v', 'ch_i',
  'nb_agree', 'harm_ratio', 'sub_ratio', 'rank_pool'];

const half = Float64Array.from({ length: 65536 }, (_, bits) => {
  const sign = bits & 0x8000 ? -1 : 1, exponent = (bits >> 10) & 31, mantissa = bits & 1023;
  if (exponent === 31) return mantissa ? NaN : sign * Infinity;
  return sign * (exponent ? 1 + mantissa / 1024 : mantissa / 1024) * 2 ** (exponent ? exponent - 15 : -14);
});

function unpack(file: Buffer) {
  const members = new Map<string, Buffer>();
  // NumPy's per-entry headers can use ZIP64, but benchmark archives have ordinary central-directory offsets.
  const end = file.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('Missing NPZ central directory');
  let pos = file.readUInt32LE(end + 16);
  for (let i = 0; i < file.readUInt16LE(end + 10); i++) {
    if (file.readUInt32LE(pos) !== 0x02014b50) throw new Error('Invalid NPZ directory entry');
    const method = file.readUInt16LE(pos + 10), size = file.readUInt32LE(pos + 20);
    const nameSize = file.readUInt16LE(pos + 28), extra = file.readUInt16LE(pos + 30), comment = file.readUInt16LE(pos + 32);
    const local = file.readUInt32LE(pos + 42);
    const start = local + 30 + file.readUInt16LE(local + 26) + file.readUInt16LE(local + 28);
    const data = file.subarray(start, start + size);
    const name = file.toString('ascii', pos + 46, pos + 46 + nameSize);
    if (method !== 0 && method !== 8) throw new Error(`Unsupported NPZ compression ${method}`);
    members.set(name, method === 8 ? inflateRawSync(data) : data);
    pos += 46 + nameSize + extra + comment;
  }
  return members;
}

function numpy(data: Buffer) {
  const offset = 10 + data.readUInt16LE(8);
  const header = data.toString('ascii', 10, offset);
  const dtype = /'descr':\s*'([^']+)'/.exec(header)?.[1];
  const shape = /'shape':\s*\(([^)]*)\)/.exec(header)?.[1].split(',').filter((s) => s.trim()).map(Number) ?? [];
  const itemBytes = Number(dtype?.slice(2));
  const type = (i: number) => {
    const p = offset + i * itemBytes;
    switch (dtype) {
      case '<f2': return half[data.readUInt16LE(p)];
      case '<f4': return data.readFloatLE(p);
      case '<f8': return data.readDoubleLE(p);
      case '<i8': return Number(data.readBigInt64LE(p));
      case '<i4': return data.readInt32LE(p);
      case '|b1': return data[p];
      default: throw new Error(`Unsupported cached-analysis dtype ${dtype}`);
    }
  };
  const n = shape.reduce((a, b) => a * b, 1);
  const flat = () => Float64Array.from({ length: n }, (_, i) => type(i));
  const signalMajor = () => {
    if (shape.length !== 2) throw new Error('Expected a two-dimensional analysis array');
    const [rows, cols] = shape;
    if (header.includes("'fortran_order': True")) return flat();
    return Float64Array.from({ length: n }, (_, i) => type(i % rows * cols + Math.floor(i / rows)));
  };
  return { shape, flat, signalMajor };
}

/** Use a stored Python stage-1 snapshot to run the same TypeScript selection and decision stages over the whole cohort. */
export function cachedAnalysis(path: string): Analysis {
  const members = unpack(readFileSync(path));
  const get = (name: string) => {
    const data = members.get(`${name}.npy`);
    if (!data) throw new Error(`Missing ${name} in ${path}`);
    return numpy(data);
  };
  const [gh, gw, nch, nJumps] = get('meta').flat(), S = gh * gw * nch;
  const x = get('X'), T = x.shape[0], fb = get('fb').flat();
  const feature = get('feats').signalMajor();
  const feats = Object.fromEntries(FEATURES.map((name, j) => [name, feature.slice(j * S, (j + 1) * S)]));
  const center = median(feats.logamp);
  feats.logamp_rel = Float64Array.from(feats.logamp, (x) => Math.fround(x - center));
  return { T, S, F: fb.length, gh, gw, nch, fb, inner: Uint8Array.from(get('inner').flat()), X: x.signalMajor(),
    Qp: get('Qp').signalMajor(), Qn: new Float64Array(), feats, nJumps, jumpFrames: [],
    cam: members.has('cam.npy') ? get('cam').flat()[0] : 0 };
}
