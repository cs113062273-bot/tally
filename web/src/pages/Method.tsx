import ev from '../data/evidence.json';
import './method.css';

const STEPS = [
  {
    title: 'Sample the video',
    body: 'Ten frames a second, converted to gray and shrunk so the long side is 320 pixels. Breathing is slow, so this keeps every breath while making the analysis cheap enough for a laptop.',
    figure: 'frames',
  },
  {
    title: 'Measure motion everywhere',
    body: 'The frame is cut into hundreds of overlapping 16-pixel squares. Each provides three signals: left–right motion, up–down motion and brightness change, about 2,500 signals at 320 × 180 pixels. Tally measures these against the median frame of each 10-second window (Lucas–Kanade optical flow). Windows overlap by half and are stitched together.',
    figure: 'grid',
  },
  {
    title: 'Clean the signals',
    body: 'Video compression makes the whole picture jump at keyframes; those frames are found and removed. Signals dominated by a few sudden jumps are discarded. The rest are band-passed to breathing rates, their spectra are flattened so slow drift cannot win, and each square is pooled with its neighbours.',
    figure: 'clean',
  },
  {
    title: 'Decide which squares are breathing',
    body: 'A gradient-boosted model scores every square from peak sharpness, agreement with neighbours, impulsiveness and harmonic structure. It uses no explicit breathing-rate or image-position feature. Four training speeds broaden the rate range; performance outside the evaluated conditions is still unknown.',
    figure: 'heat',
  },
  {
    title: 'Count the breaths',
    body: 'The 32 most reliable squares are combined into one breathing waveform. A second model checks half and double the detected rate against the waveform’s own rhythm, so that an inhale and an exhale are not counted as two separate breaths. Each breath is a peak; the rate is 60 × (breaths − 1) divided by the time from the first breath to the last, the same definition a careful human counter uses.',
    figure: 'wave',
  },
  {
    title: 'Say how sure it is',
    body: 'A second model predicts how hard this clip is from the quality of the result. Conformal calibration on held-out infants and clinic video turns that into a 90% range, separately for slow, middle and fast counts. Tally says “fast” only if the whole range is above the cut-off, and “not fast” only if the whole range is below it and no strong rhythm above the cut-off remains. Otherwise it asks for a recount.',
    figure: 'range',
  },
];

function Fig({ kind }: { kind: string }) {
  const common = { width: '100%', viewBox: '0 0 200 120', 'aria-hidden': true } as const;
  switch (kind) {
    case 'frames':
      return (
        <svg {...common}>
          {[0, 1, 2, 3].map((i) => (
            <rect key={i} x={20 + i * 14} y={18 + i * 8} width="110" height="66" rx="4" className="f-frame" style={{ opacity: 0.35 + i * 0.2 }} />
          ))}
          <text x="190" y="112" textAnchor="end" className="f-txt">10 frames/s</text>
        </svg>
      );
    case 'grid':
      return (
        <svg {...common}>
          {Array.from({ length: 6 }, (_, r) => Array.from({ length: 10 }, (_, c) => (
            <rect key={`${r}-${c}`} x={10 + c * 18} y={6 + r * 18} width="16" height="16" rx="2" className="f-cell" />
          )))}
          {[[4, 2], [5, 2], [4, 3], [5, 3], [6, 3]].map(([c, r]) => (
            <g key={`${c}${r}`}>
              <line x1={18 + c * 18} y1={14 + r * 18} x2={18 + c * 18} y2={6 + r * 18} className="f-vec" />
            </g>
          ))}
        </svg>
      );
    case 'clean':
      return (
        <svg {...common}>
          <path d="M10 70 C 30 40, 40 100, 60 70 S 80 40, 90 70 L 92 20 L 94 70 C 110 100, 120 40, 140 70 S 170 100, 190 70" className="f-raw" />
          <path d="M10 70 C 30 40, 40 100, 60 70 S 80 40, 100 70 S 120 100, 140 70 S 170 40, 190 70" className="f-line" />
        </svg>
      );
    case 'heat':
      return (
        <svg {...common}>
          {Array.from({ length: 6 }, (_, r) => Array.from({ length: 10 }, (_, c) => {
            const v = Math.max(0, 1 - Math.hypot(c - 5.2, (r - 3) * 1.3) / 3.2);
            return <rect key={`${r}-${c}`} x={10 + c * 18} y={6 + r * 18} width="16" height="16" rx="2" className="f-cell" style={{ fill: v > 0.05 ? 'var(--c1)' : undefined, fillOpacity: v > 0.05 ? 0.15 + v * 0.75 : undefined }} />;
          }))}
        </svg>
      );
    case 'wave':
      return (
        <svg {...common}>
          <path d="M5 70 C 15 40, 25 40, 35 70 S 55 100, 65 70 S 85 40, 95 70 S 115 100, 125 70 S 145 40, 155 70 S 175 100, 195 70" className="f-line" />
          {[20, 80, 140].map((x) => <rect key={x} x={x - 1} y="18" width="2" height="12" className="f-tick" />)}
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <rect x="10" y="50" width="180" height="22" rx="5" className="f-cell" />
          <rect x="70" y="54" width="60" height="14" rx="3" className="f-range" />
          <rect x="98.5" y="44" width="3" height="34" rx="1.5" className="f-pin" />
          <text x="100" y="100" textAnchor="middle" className="f-txt">42 ± 2</text>
        </svg>
      );
  }
}

export function Method() {
  return (
    <main className="shell method">
      <header className="e-head">
        <span className="eyebrow">How it works</span>
        <h1>From pixels to a breath count in six steps, all on this computer.</h1>
        <p className="lede">
          Nothing leaves the device: the camera picture is analysed in the browser, in a background thread, in about the
          time it takes to finish the minute. The Evidence page reports this engine&rsquo;s accuracy and its evaluated alternatives.
        </p>
      </header>

      <ol className="steps">
        {STEPS.map((s, i) => (
          <li key={s.title}>
            <div className="fig-cell"><Fig kind={s.figure} /></div>
            <div>
              <span className="eyebrow">Step {i + 1}</span>
              <h2>{s.title}</h2>
              <p>{s.body}</p>
            </div>
          </li>
        ))}
      </ol>

      <section className="why">
        <div>
          <h2>Why a camera, and why count</h2>
          <p>
            Community health workers use a one-minute breath count as part of the WHO IMCI assessment for children with cough
            or difficult breathing. Motion makes a count harder to check by eye. Tally estimates the rate from video, with playback
            and a manual tally for recorded clips.
          </p>
        </div>
        <div>
          <h2>Why it can say &ldquo;count again&rdquo;</h2>
          <p>
            Tally asks for a recount when its calibrated range is too wide, crosses the age cut-off, or overlaps with evidence
            of a faster rhythm. On held-out clinic video it missed fast breathing in
            {' '}{ev.vep.test.paired.miss.s2} of {ev.vep.test.s2.imci.pos.n} children ({(ev.vep.test.s2.imci.miss * 100).toFixed(1)}%), and its 90% ranges held
            {' '}{Math.round(ev.vep.test.s2.cov90 * 100)}% of the time. The price is a recount for about two in three clips.
          </p>
        </div>
        <div>
          <h2>Open and reproducible</h2>
          <p>
            The signal-processing engine runs in TypeScript with no runtime dependencies. Its predictions are checked against a Python
            reference, and reported accuracy always comes from the deployed TypeScript engine. Every experiment, from raw video to the figures on the Evidence page,
            runs from scripts in the repository with free tools.
          </p>
        </div>
      </section>
    </main>
  );
}
