"""Freeze the Dhaka native-video ranker and examine prompts on two other archived sites."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import csv
from functools import partial
import json
from pathlib import Path

from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from audit_fast_frontend import ROOT, analyze_one, ranking_features

VARIANTS = ((320, 10), (480, 10), (320, 20))
MIN_DISAGREEMENT = 10


def fit_ranker(development):
    features, labels = [], []
    for row in development:
        for series in row['sources']:
            if series['variant'] == '640px-10Hz':
                continue
            for candidate in series['candidates']:
                features.append(ranking_features(row, candidate))
                labels.append(abs(row['ref'] - candidate['rate']) <= 5)
    return make_pipeline(StandardScaler(), LogisticRegression(C=.5, class_weight='balanced', max_iter=1000)).fit(features, labels)


def prompt(row, ranker):
    entries = [(candidate, series['variant']) for series in row['sources'] for candidate in series['candidates']]
    scores = ranker.predict_proba([ranking_features(row, candidate) for candidate, _ in entries])[:, 1]
    i = int(scores.argmax())
    candidate, series = entries[i]
    starts = [w['start'] for w in candidate['windows']]
    sustained = len(starts) >= 2 and max(starts) - min(starts) >= 10
    allowed = candidate['rate'] >= row['threshold'] and candidate['rate'] - row['v6'] >= MIN_DISAGREEMENT
    rule = allowed and scores[i] >= .50 and sustained and candidate['spatial_support'] >= 3
    return dict(candidate=round(candidate['rate'], 2), score=round(float(scores[i]), 4), variant=series,
                windows=candidate['windows'], ungated=bool(allowed), localized=bool(rule))


def native_report(batch):
    out = {}
    for mode in ('ungated', 'localized'):
        alerts = [r for r in batch if r['hint'] and r['hint'][mode]]
        fast = [r for r in batch if r['ref'] >= r['threshold']]
        below = [r for r in batch if r['ref'] < r['threshold']]
        opportunities = [r for r in fast if r['rr'] < r['threshold'] and r['duration'] == 60 and r['gate'] in ('quality', 'available')]
        useful = [r for r in alerts if r in opportunities]
        out[mode] = dict(alerts=len(alerts), alerts_reference_fast=sum(r in fast for r in alerts),
            alerts_reference_below=sum(r in below for r in alerts), tested_fast=len(fast), tested_below=len(below),
            targeted_misses=len(opportunities), targeted_misses_flagged=len(useful),
            within5_among_targeted_alerts=sum(abs(r['hint']['candidate'] - r['ref']) <= 5 for r in useful))
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('release', type=Path, help='Scratch directory from eval_release.py, with 195 per-row replays')
    parser.add_argument('--data', type=Path, default=ROOT.parent / 'data')
    parser.add_argument('--workers', type=int, default=4)
    parser.add_argument('--out', type=Path, default=ROOT / 'results/fast_review_native.json')
    args = parser.parse_args()
    development = json.loads((ROOT / 'results/tally_frontend_dhaka.json').read_text(encoding='utf-8'))['cases']
    ranker = fit_ranker(development)
    with (args.data / 'vep/index.csv').open(newline='', encoding='utf-8') as fh:
        index = {r['key']: r for r in csv.DictReader(fh)}
    jobs = json.loads((args.release / 'jobs.json').read_text(encoding='utf-8'))
    released = sorted((json.loads(line) for file in args.release.glob('clin-*.jsonl')
                       for line in file.read_text(encoding='utf-8').splitlines()), key=lambda r: r['row'])
    assert len(jobs) == len(released) == 195
    dev_keys = set((args.data / 'vep/keys_dev.txt').read_text(encoding='utf-8').splitlines())
    assert dev_keys.isdisjoint(j['key'] for j in jobs)
    out, eligible = [], []
    for row, job in zip(released, jobs, strict=True):
        assert row['threshold'] == job['threshold'] and row['ref'] == job['ref']
        record = dict(id=f'External-{row["row"]:03}', threshold=row['threshold'], ref=row['ref'],
                      rr=row['rr'], duration=row['duration'], gate=row['gate'], hint=None)
        out.append(record)
        if row['duration'] == 60 and row['gate'] in ('quality', 'available') and row['rr'] < row['threshold']:
            eligible.append((index[job['key']], dict(id=record['id'], v6=row['rr'], candidate=None)))
    records = {r['id']: r for r in out}
    print(f'{len(eligible)} / {len(out)} recordings eligible for a new review hint', flush=True)
    with ProcessPoolExecutor(max_workers=args.workers) as executor:
        analyze = partial(analyze_one, with_windows=True, variants=VARIANTS)
        for i, row in enumerate(executor.map(analyze, eligible), 1):
            records[row['id']]['hint'] = prompt(row, ranker)
            if i % 10 == 0 or i == len(eligible):
                print(i, '/', len(eligible), flush=True)
    result = dict(scope='Retrospective two-site replay. The 41 Dhaka training children are disjoint. These sites were previously used for evaluation. Clinical references are clip-level.',
                  protocol='Top native candidate with 10/min disagreement. Localized prompt additionally needs >=0.50 rank score, three spatial signals and two nonoverlapping 10-second windows with local support.',
                  n=len(out), eligible=len(eligible), outcomes=native_report(out), rows=out)
    args.out.write_text(json.dumps(result, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(result['outcomes'])


if __name__ == '__main__':
    main()
