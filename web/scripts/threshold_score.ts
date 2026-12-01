// Replay saved TypeScript candidate pools through the same estimator heads as the browser.
import { readFileSync } from 'node:fs';
import { scoreCandidates, type HGB } from '../src/engine/estimator';
import type { Hyp } from '../src/engine/hypotheses';

const input: { models: { ranker: HGB; authenticity: HGB }[]; groups: Hyp[][] } = JSON.parse(readFileSync(0, 'utf8'));
const output = input.models.map(({ ranker, authenticity }) => input.groups.map((hyps) =>
  scoreCandidates({ hyps, rates: hyps.map((h) => h.rate) }, ranker, authenticity)));
process.stdout.write(JSON.stringify(output));
