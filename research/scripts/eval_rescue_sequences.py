"""Evaluate fixed event candidates on local caches. No clinical video or path is published."""
import argparse
import csv
import json
from pathlib import Path
import statistics
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
WEB = ROOT / 'web'
RATES = ('v6', 'roi', 'residual', 'sequence', 'consensus', 'routed')


def roster(cohort, data, cache, skip=0, count=3):
    if cohort == 'clinical':
        development = set((data / 'vep/keys_dev.txt').read_text().splitlines())
        with (data / 'vep/index.csv').open(newline='', encoding='utf-8') as handle:
            rows = sorted((r for r in csv.DictReader(handle) if r['key'] in development), key=lambda row: row['key'])
        assert len(rows) == 137
        return [dict(key=r['key'], id=f'Dhaka-{i + 1:03}', ref=float(r['ref']), cutoff=int(r['imci_thr'])) for i, r in enumerate(rows)]

    import cv2
    import numpy as np
    sys.path.insert(0, str(ROOT / 'research'))
    from tally_ref.data import Clip, load_label

    with (ROOT / 'results/clips.csv').open(newline='', encoding='utf-8') as handle:
        rows = sorted(csv.DictReader(handle), key=lambda row: row['key'])
    subjects = {}
    expanded = cohort in ('air-signals', 'air-inspection')
    per_subject = skip + count if expanded else 1
    jobs = []
    for row in rows:
        key = row['key']
        if subjects.get(row['subject'], 0) >= per_subject or not (cache / f'{key}.npy').is_file():
            continue
        dataset, subject, stem = key.rsplit('_', 2)
        folder = data / 'air400/extracted' / dataset / subject
        video = folder / f'{stem}.mp4'
        label = folder / ('out' if dataset == 'AIR_400' else '') / f'{stem}.hdf5'
        if not video.is_file() or not label.is_file():
            continue
        cap = cv2.VideoCapture(str(video))
        fps, frames = cap.get(cv2.CAP_PROP_FPS), int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
        cap.release()
        if fps <= 0:
            continue
        _, impulses = load_label(Clip(key, dataset, row['subject'], str(video), str(label), fps, int(row['n_label']), frames))
        times = [float(i / fps) for i in np.flatnonzero(impulses) if i / fps < 60]
        if len(times) < 3:
            continue
        index = subjects.get(row['subject'], 0)
        subjects[row['subject']] = index + 1
        if index < skip and expanded:
            continue
        alias = f'{row["subject"]}/{index + 1}' if expanded else row['subject']
        jobs.append(dict(key=key, id=alias, ref=60 / statistics.mean(np.diff(times)), times=times))
    return jobs


def score(cohort, rows):
    if cohort == 'air':
        return {'scope': 'One lexicographic annotated clip per available subject. These subjects may have been used to fit production v6.',
                'clips': len(rows), 'annotated_events': sum(row['truth_events'] for row in rows),
                'mean_f1': {name: statistics.mean(r['events'][name]['emitted']['f1'] for r in rows)
                            for name in ('v6', 'roi', 'residual', 'sequence')}, 'rows': rows}

    def metrics(batch):
        return {name: {
            'mae': statistics.mean(abs(r[name] - r['ref']) for r in batch if r[name] is not None),
            'available': sum(r[name] is not None for r in batch),
            'point_false_low': sum(r[name] is not None and r[name] < r['cutoff'] <= r['ref'] for r in batch),
            'point_false_high': sum(r[name] is not None and r[name] >= r['cutoff'] > r['ref'] for r in batch),
        } for name in RATES}

    fast = [r for r in rows if r['ref'] >= r['cutoff']]
    very_fast = [r for r in rows if r['ref'] >= 60]
    threshold_misses = [r for r in fast if r['v6'] < r['cutoff']]
    return {'scope': 'Fixed 137-child Dhaka development roster. Candidate point estimates do not have calibrated clinical intervals.',
            'n': len(rows), 'fast_n': len(fast), 'at_least_60_n': len(very_fast), 'all': metrics(rows), 'fast': metrics(fast),
            'at_least_60': metrics(very_fast), 'historical_v6': {
                'below_cutoff_point_fast_cases': len(threshold_misses),
                'near_reference_candidate_exists': sum(r['candidate'] for r in threshold_misses),
                'near_reference_candidate_missing': sum(not r['candidate'] for r in threshold_misses),
                'half_rate_pattern': sum(.38 <= r['v6'] / r['ref'] <= .62 for r in threshold_misses),
                'fast_gate_quality': sum(r['gate'] == 'quality' for r in fast), 'fast_gate_motion': sum(r['gate'] == 'motion' for r in fast),
            }, 'rows': rows}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('cohort', choices=('clinical', 'air', 'air-signals', 'air-inspection'))
    parser.add_argument('scratch', type=Path)
    parser.add_argument('--data', type=Path, default=ROOT.parent / 'data')
    parser.add_argument('--workers', type=int, default=5)
    parser.add_argument('--skip-per-subject', type=int, default=0)
    parser.add_argument('--clips-per-subject', type=int, default=3)
    args = parser.parse_args()
    cache = args.data.resolve() / 'cache' / ('vep320' if args.cohort == 'clinical' else 'g320')
    args.scratch.mkdir(parents=True, exist_ok=True)
    jobs = roster(args.cohort, args.data, cache, args.skip_per_subject, args.clips_per_subject)
    assert jobs and args.workers > 0
    manifest = (args.scratch / f'{args.cohort}.json').resolve()
    manifest.write_text(json.dumps(jobs), encoding='utf-8')
    outputs = [(args.scratch / f'{args.cohort}-{i}.jsonl').resolve() for i in range(args.workers)]
    workers = [subprocess.Popen(['node', 'node_modules/tsx/dist/cli.mjs', 'scripts/eval_event_research.ts', args.cohort,
        str(output), str(manifest), str(cache), str(i), str(args.workers)], cwd=WEB) for i, output in enumerate(outputs)]
    print(f'{args.cohort}: {len(jobs)} recordings', flush=True)
    status = [worker.wait() for worker in workers]
    if any(status):
        raise SystemExit(f'Worker failed: {status}')
    rows = [json.loads(line) for out in outputs for line in out.read_text().splitlines()]
    rows.sort(key=lambda row: row['id'])
    assert len(rows) == len(jobs)
    if args.cohort in ('air-signals', 'air-inspection'):
        (args.scratch / 'signals.json').write_text(json.dumps(rows, allow_nan=False) + '\n', encoding='utf-8')
        return
    result = score(args.cohort, rows)
    output = ROOT / 'results' / f'rescue_{args.cohort}_sequences.json'
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(json.dumps({key: value for key, value in result.items() if key != 'rows'}, indent=2))


if __name__ == '__main__':
    main()
