"""Paired old/new elevated-display replay using the production v6 worker's signal path."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from threshold_inputs import ROOT, WORK, roster, run_shard, stress_jobs


OUT = ROOT / 'results' / 'motion_guard'
CUTS = (40, 50, 60)


def build(phase, data, workers):
    if phase == 'clinic':
        jobs = data.loc[data.domain.eq('vep'), ['id', 'key']].to_dict('records')
    else:
        jobs = list(stress_jobs(data, confirm=phase == 'confirm', guard_holdout=phase in ('holdout', 'separation')))
    model = ROOT / 'web/src/engine/models.json'
    n = min(workers, len(jobs))
    with ThreadPoolExecutor(n) as pool:
        mode = 'separation' if phase == 'separation' else 'guard'
        list(pool.map(run_shard, [(mode, f'guard_{phase}_{i}', jobs[i::n], model) for i in range(n)]))


def records(name):
    files = [p for p in WORK.glob(f'guard_{name}_*.jsonl') if not p.name.endswith('.running.jsonl')]
    return [json.loads(line) for p in files for line in p.read_text(encoding='utf-8').splitlines()]


def get_guard_flags(rows):
    run = subprocess.run(['node', 'node_modules/tsx/dist/cli.mjs', 'scripts/eval_motion_guard.ts', 'replay'],
                         cwd=ROOT / 'web', input=json.dumps([row['matches'] for row in rows]), capture_output=True,
                         text=True, encoding='utf-8', check=True)
    return json.loads(run.stdout)


def display_counts(p):
    report = []
    for (phase, condition, cutoff), g in p.groupby(['phase', 'condition', 'cutoff']):
        report.append(dict(phase=phase, condition=condition, cutoff=int(cutoff), n=len(g), positive=int(g.positive.sum()),
                           correct_before=int((g.positive & g.direct_before).sum()), correct_after=int((g.positive & g.direct_after).sum()),
                           false_before=int((~g.positive & g.direct_before).sum()), false_after=int((~g.positive & g.direct_after).sum()),
                           withheld=int(g.after.eq('motion').sum())))
    return report


def verify_published():
    p = pd.read_csv(OUT / 'predictions.csv', float_precision='round_trip')
    m = pd.read_csv(OUT / 'matches.csv', float_precision='round_trip')
    inputs = {(phase, id_): json.loads(g.drop(columns=['phase', 'id']).to_json(orient='records', double_precision=15))
              for (phase, id_), g in m.groupby(['phase', 'id'], sort=False)}
    observed = p.drop_duplicates(['phase', 'id'])
    flags = get_guard_flags([{'matches': inputs.get((r.phase, r.id), [])} for r in observed.itertuples()])
    assert flags == observed.motion_detected.to_list()
    assert p.after.eq('motion').eq(p.motion_detected).all()
    assert p.direct_after.eq(p.direct_before & ~p.motion_detected).all()
    expected = json.loads((OUT / 'summary.json').read_text(encoding='utf-8'))['records']
    assert display_counts(p) == expected
    print(f'PASS {len(p)} paired display decisions and {len(m)} frame-motion measurements')


def summarize(data):
    by_id = data.set_index('id')
    expected = {'stress': 56, 'confirm': 48, 'holdout': 48, 'clinic': 137}
    predictions, diagnostic = [], []
    for phase, count in expected.items():
        rows = records(phase)
        if len(rows) != count or len({r['id'] for r in rows}) != count:
            raise ValueError(f'Expected {count} unique {phase} records')
        for row, guarded in zip(rows, get_guard_flags(rows), strict=True):
            id0, _, condition = row['id'].partition(':')
            case = by_id.loc[id0]
            match = row['matches']
            for m in match:
                diagnostic.append(dict(id=row['id'], phase=phase, **m))
            for cutoff, before in zip(CUTS, row['calls'], strict=True):
                if phase == 'clinic' and cutoff != case.imci_thr:
                    continue
                displayed_before = before == 'fast' and (phase != 'clinic' or case.age_m >= 2)
                after = 'motion' if guarded else before
                predictions.append(dict(id=row['id'], phase=phase, condition=condition or 'unperturbed',
                                        cutoff=cutoff, ref=case.ref, rate=row['rate'], hw90=row['width'], motion_ms=row['motionMs'],
                                        before=before, after=after, motion_detected=guarded, direct_before=displayed_before,
                                        direct_after=displayed_before and after == 'fast'))
    p = pd.DataFrame(predictions)
    p['positive'] = p.ref >= p.cutoff
    OUT.mkdir(parents=True, exist_ok=True)
    p.to_csv(OUT / 'predictions.csv', index=False, float_format='%.10g')
    pd.DataFrame(diagnostic).to_csv(OUT / 'matches.csv', index=False, float_format='%.17g')
    source = pd.read_csv(ROOT / 'results/vep/v6dev/engine.csv')[['key', 'rr', 'hw90']]
    clinic = p[p.phase.eq('clinic')].assign(key=lambda x: x.id.map(by_id.key))
    paired = clinic.merge(source, on='key', suffixes=('', '_archived'), validate='one_to_one')
    if len(paired) != expected['clinic']:
        raise ValueError('A clinic replay is missing its archived v6 pair')
    profile = p.drop_duplicates(['phase', 'id']).motion_ms
    (OUT / 'summary.json').write_text(json.dumps({'records': display_counts(p), 'motion_ms': {
        'n': len(profile), 'median': profile.median(), 'p95': profile.quantile(.95)}, 'n_development_children': expected['clinic'],
        'archived_v6_pair': {'max_rate_difference': (paired.rate - paired.rr).abs().max(),
                             'max_half_width_difference': (paired.hw90 - paired.hw90_archived).abs().max()}},
        indent=2, allow_nan=False) + '\n', encoding='utf-8')


def summarize_separation():
    rows = pd.DataFrame(records('separation'))
    previous = pd.read_csv(OUT / 'predictions.csv').query("phase == 'holdout' and cutoff == 50")
    paired = rows.merge(previous[['id', 'condition', 'ref', 'direct_before', 'rate']], on='id', suffixes=('', '_archived'), validate='one_to_one')
    assert len(paired) == len(rows) == 48 and (paired.rate - paired.rate_archived).abs().max() < 1e-5
    report = []
    for condition, group in [('all', paired), *paired.groupby('condition')]:
        for policy, accepted, rates, direct in (
            ('v6', group.baselineOK, group.rate, group.direct_before),
            ('v6 + motion guard', group.baselineOK & ~group.obscured, group.rate, group.direct_before & ~group.obscured),
            ('v6 + guard + periodic residual', (group.baselineOK & ~group.obscured) | group.recovered,
             group.afterRate, group.afterKind.eq('fast')),
        ):
            count = int(accepted.sum())
            report.append(dict(condition=condition, policy=policy, clips=len(group), accepted=count,
                withheld=len(group) - count, false_alerts=int((accepted & direct & group.ref.lt(50)).sum()),
                accepted_mae=float((rates[accepted] - group.ref[accepted]).abs().mean()) if count else None))
    (OUT / 'separation.json').write_text(json.dumps({
        'scope': 'Fixed 48 AIR clean and perturbation pairs. Residual inference runs only after the frozen motion guard refuses.',
        'recovered': int(paired.recovered.sum()), 'results': report,
    }, indent=2, allow_nan=False) + '\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=('clinic', 'stress', 'confirm', 'holdout', 'separation', 'summarize-separation', 'summarize', 'verify'))
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    if args.phase == 'verify':
        verify_published()
        return
    if args.phase == 'summarize-separation':
        summarize_separation()
        return
    WORK.mkdir(parents=True, exist_ok=True)
    data = roster()
    if args.phase == 'summarize':
        summarize(data)
    else:
        build(args.phase, data, args.workers)


if __name__ == '__main__':
    main()
