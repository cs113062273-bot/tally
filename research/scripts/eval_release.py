"""Replay the desktop release from cached frames and publish aggregate results only."""

import argparse
from collections import Counter
import csv
import json
from pathlib import Path
import statistics
import subprocess


ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'web'


def score(rows):
    released = [row for row in rows if row['gate'] == 'available']
    positive = [row for row in rows if row['ref'] >= row['threshold']]
    negative = [row for row in rows if row['ref'] < row['threshold']]
    def coverage(batch):
        return sum(abs(r['rr'] - r['ref']) <= r['hw'] for r in batch)

    def mae(batch):
        return statistics.mean(abs(r['rr'] - r['ref']) for r in batch)

    def counts(batch):
        states = Counter(r['state'] for r in batch)
        return {state: states[state] for state in ('fast', 'normal', 'recount', 'borderline', 'repeat', 'quality', 'motion', 'dark', 'flat', 'insufficient', 'short')}

    return {
        'children': len(rows), 'reference_fast': len(positive), 'reference_below': len(negative),
        'all_point_mae': mae(rows), 'available_rate_mae': mae(released), 'available_rates': len(released),
        'interval_hits': coverage(rows), 'available_interval_hits': coverage(released),
        'states': counts(rows), 'fast_states': counts(positive), 'below_states': counts(negative),
        'correct_direct_alerts': sum(r['state'] == 'fast' for r in positive),
        'false_direct_alerts': sum(r['state'] == 'fast' for r in negative),
        'fast_waiting_for_review': sum(r['state'] != 'fast' for r in positive),
        'completed_manual_assessments': 0,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('cache', type=Path, help='VEP frame cache directory (vep320)')
    parser.add_argument('scratch', type=Path, help='Local working directory for clinical rows')
    parser.add_argument('--workers', type=int, default=6)
    parser.add_argument('--score-only', action='store_true', help='Score the existing shard outputs')
    args = parser.parse_args()
    if args.workers < 1:
        parser.error('--workers must be positive')
    args.scratch.mkdir(parents=True, exist_ok=True)
    with (ROOT / 'results/vep/v6test/engine_test_scored.csv').open(newline='', encoding='utf-8') as handle:
        roster = list(csv.DictReader(handle))
    assert len(roster) == len({row['key'] for row in roster}) == 195
    files = [(args.scratch / f'clin-{i}.jsonl').resolve() for i in range(args.workers)]
    if not args.score_only:
        jobs = (args.scratch / 'jobs.json').resolve()
        jobs.write_text(json.dumps([dict(key=r['key'], ref=float(r['ref']), threshold=int(r['imci_thr'])) for r in roster]), encoding='utf-8')
        processes = []
        for i, output in enumerate(files):
            output.write_text('', encoding='utf-8')
            processes.append(subprocess.Popen(['node', 'node_modules/tsx/dist/cli.mjs', 'scripts/eval_release.ts',
                str(jobs), str(args.cache.resolve()), str(output), str(i), str(args.workers)], cwd=WEB))
        codes = [process.wait() for process in processes]
        if any(codes):
            raise SystemExit(f'Frame replay failed: {codes}')
    rows = [json.loads(line) for path in files for line in path.read_text(encoding='utf-8').splitlines()]
    assert sorted(r['row'] for r in rows) == list(range(1, 196))
    result = score(rows)
    result['archived'] = {
        'point_mae': statistics.mean(abs(float(r['rr']) - float(r['ref'])) for r in roster),
        'interval_hits': sum(abs(float(r['rr']) - float(r['ref'])) <= float(r['hw90']) for r in roster),
        'max_point_difference': max(abs(row['rr'] - float(roster[row['row'] - 1]['rr'])) for row in rows),
    }
    missed = max(rows, key=lambda r: r['ref'] - r['rr'])
    result['large_underestimate'] = {name: missed[name] for name in ('ref', 'rr', 'hw', 'gate', 'threshold')}
    target = WEB / 'src/data/release.json'
    target.write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(target)


if __name__ == '__main__':
    main()
