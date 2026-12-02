"""Score the preselected pairwise candidate on actual TypeScript frame-analysis outputs."""

import argparse
import json
from pathlib import Path
import pickle
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from threshold_inputs import ROOT, WORK, roster
from threshold_study import (OUT, apply_calibration, clinical_metrics, inputs, load_development, paired_clinic, predict,
                             route_rates, score_scopes, seal_frame)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('scope', choices=('air', 'independent_raw'))
    args = parser.parse_args()
    independent = args.scope == 'independent_raw'
    base = load_development()
    data = roster().merge(base, on=['key', 'domain', 'scale', 'fold', 'subject'], suffixes=('', '_old'), validate='one_to_one')
    table, frozen = inputs(args.scope, data)
    expected = 202 if independent else 1580
    if table is None or table.id.nunique() != expected:
        raise ValueError(f'Expected all {expected} raw-frame rows in {args.scope}')
    study = 'independent' if independent else 'frozen'
    calibration = pd.read_csv(OUT / f'{study}_calibration.csv')
    report = {}
    rows = []
    for held, fold in table.groupby('fold'):
        with (WORK / f'heads_{study}_{held}.pkl').open('rb') as file:
            models = pickle.load(file)
        selected, ranks = predict(fold, {False: models[False]})['no_motion']
        subset = calibration[calibration.held.eq(held) & calibration.selector.eq('no_motion')]
        p = apply_calibration(selected, subset, 'symmetric').assign(interval='symmetric', held=held)
        for policy, variant in [('candidate', p), ('routed', route_rates(p.assign(cam_old=p.cam)))]:
            v = variant[variant.domain.eq('vep')]
            if len(v):
                v = seal_frame(v, ranks, None, clinical=True)
                variant = pd.concat([variant[variant.domain.eq('air')], v], ignore_index=True)
            rows.append(variant.assign(policy=policy))
    runs = pd.concat(rows, ignore_index=True)
    for policy, group in runs.groupby('policy'):
        v = group[group.domain.eq('vep')]
        entry = {'estimates': score_scopes(group)}
        for name, a in [('air_1x', group[group.domain.eq('air') & group.scale.eq(1)]),
                        ('air_all', group[group.domain.eq('air')])]:
            entry[name + '_v6_mae'] = float((a.rr6 - a.ref).abs().mean())
            entry[name + '_paired_delta'] = entry['estimates'][name]['mae'] - entry[name + '_v6_mae']
        if len(v):
            entry.update(clinical=clinical_metrics(v), dhaka_paired_vs_v6=paired_clinic(v))
        report[policy] = entry
    if not independent:
        original = runs[runs.policy.eq('candidate')]
        report['archived_v7_max_rate_difference'] = float(max(abs(frozen[i]['rr'] - r) for i, r in zip(original.id, original.rr7)))
    runs = runs.assign(age_m_ge_2=np.where(runs.domain.eq('vep'), runs.age_m.ge(2), None))
    publish = ROOT / 'results' / 'raw_frame_check'
    publish.mkdir(parents=True, exist_ok=True)
    fields = ['id', 'domain', 'fold', 'scale', 'ref', 'policy', 'rate', 'rr6', 'rr7', 'cam', 'hw_low', 'hw_high', 'pool_hit']
    if independent:
        fields += ['imci_thr', 'age_m_ge_2', 'background_confirmed', 'baseline', 'specialist']
    runs[fields].to_csv(publish / f'{args.scope}.csv', index=False, float_format='%.10g')
    (publish / f'{args.scope}.json').write_text(json.dumps(report, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
