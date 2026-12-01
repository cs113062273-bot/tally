"""Recompute threshold study results from the exported CSVs, without frames or models."""

import argparse
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from exp_rule6 import wq


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--prefix', choices=('frozen', 'independent'), default='frozen')
    parser.add_argument('--folder', type=Path, default=Path('results/v7/threshold_study'))
    args = parser.parse_args()
    f = args.folder
    prefix = args.prefix
    rows = pd.read_csv(f / f'{prefix}_predictions.csv', low_memory=False)
    candidates = pd.read_csv(f / f'{prefix}_candidates.csv', low_memory=False)
    calibrations = pd.read_csv(f / f'{prefix}_calibration.csv', low_memory=False)
    summary = json.loads((f / f'{prefix}_summary.json').read_text(encoding='utf-8'))
    assert (calibrations.fold == (calibrations.held + 1) % 6).all() if prefix == 'frozen' else calibrations.fold.eq(4).all()
    assert (rows.fold == rows.held).all() and (candidates.fold == candidates.held).all()
    groups = candidates.groupby(['id', 'selector', 'raw'])
    best = groups.agg(pair=('pair_rank', 'min'), authenticity=('authenticity_rank', 'min'))
    assert best.eq(1).all().all()
    for (held, selector), cal in calibrations.groupby(['held', 'selector']):
        outputs = rows[rows.held.eq(held) & rows.selector.eq(selector)]
        for t in (40, 50, 60):
            neg = cal[cal.ref.lt(t) & (cal.domain.eq('air') | cal.imci_thr.eq(t))]
            clinic = neg.domain.eq('vep').to_numpy()
            weights = np.where(clinic, (~clinic).sum() / max(1, clinic.sum()), 1.)
            for policy, signal, level in (('veto', 'fast', .90), ('elevate', 'contrast', .975)):
                q = wq(neg[f'candidate_{signal}_{t}'].to_numpy(), weights, level)
                assert np.allclose(outputs[f'{policy}_at_{t}'], q, atol=1e-9)
    for (scope, selector, interval), d in rows[rows.scope.isin(['cached', 'raw_dhaka'])].groupby(['scope', 'selector', 'interval']):
        ref = summary['metrics' if scope == 'cached' else 'raw_dhaka'][f'{selector}/{interval}']
        populations = {'air_1x': d[d.domain.eq('air') & d.scale.eq(1)], 'air_all': d[d.domain.eq('air')],
                       'dhaka': d[d.domain.eq('vep')], 'dhaka_60plus': d[d.domain.eq('vep') & d.ref.ge(60)]}
        for name, population in populations.items():
            if len(population):
                expected = ref['estimates'][name]
                delta = population.rate - population.ref
                assert len(population) == expected['n'] and int(delta.abs().le(5).sum()) == expected['hits']
                assert np.isclose(delta.abs().mean(), expected['mae'], atol=1e-7)
                assert np.isclose((delta.ge(-population.hw_high - 1e-8) & delta.le(population.hw_low + 1e-8)).mean(),
                                  expected['coverage'])
        v = populations['dhaka']
        positive = v.ref >= v.threshold
        older = v.age_m_ge_2.eq(True)
        for policy, r in ref['clinical'].items():
            displayed = v[policy].eq('fast') & older
            assert int((displayed & positive).sum()) == r['ui_without_tally']['correct_elevated']
            assert int((displayed & ~positive).sum()) == r['ui_without_tally']['false_elevated']
            assert int((v[policy].eq('notfast') & positive).sum()) == r['expert_fast']['miss']
    for r in summary.get('stress', []):
        selector, condition, cutoff = (r[k] for k in ('selector', 'condition', 'cutoff'))
        p = rows[rows.scope.eq('raw_stress') & rows.selector.eq(selector) & rows.condition.eq(condition) & rows.threshold.eq(cutoff)]
        assert len(p) == r['n'] and np.isclose((p.rate - p.ref).abs().mean(), r['mae'], atol=1e-7)
        for policy, report in r['policy'].items():
            assert int((p[policy].eq('fast') & p.ref.lt(cutoff)).sum()) == report['expert_below']['false_fast']
    if prefix == 'frozen' and (f / 'confirmation_summary.json').exists():
        secondary = json.loads((f / 'confirmation_summary.json').read_text(encoding='utf-8'))
        confirmed = pd.read_csv(f / 'confirmation_predictions.csv', low_memory=False)
        for r in secondary['metrics']:
            scope, selector, condition, cutoff = (r[k] for k in ('scope', 'selector', 'condition', 'cutoff'))
            p = confirmed[confirmed.scope.eq(scope) & confirmed.selector.eq(selector) & confirmed.condition.eq(condition)
                          & confirmed.threshold.eq(cutoff)]
            assert len(p) == r['n'] and np.isclose((p.rate - p.ref).abs().mean(), r['mae'], atol=1e-7)
            for policy, report in r['policy'].items():
                assert int((p[policy].eq('fast') & p.ref.lt(cutoff)).sum()) == report['expert_below']['false_fast']
        print(f'PASS motion confirmation: {len(confirmed)} threshold decisions')
    print(f'PASS {prefix}: {len(rows)} predictions, {len(candidates)} ranked candidates, {len(calibrations)} calibration rows')


if __name__ == '__main__':
    main()
