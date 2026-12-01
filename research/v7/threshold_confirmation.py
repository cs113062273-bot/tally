"""Score the second, pre-specified motion set with and without perimeter registration."""

import json
from pathlib import Path
import pickle
import sys

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from threshold_inputs import CONFIRM, WORK, roster
from threshold_study import (MODES, OUT, THRESHOLDS, accuracy, add_specialist, apply_calibration, decision_counts,
                             inputs, predict, seal_frame)


def main():
    calibration = pd.read_csv(OUT / 'frozen_calibration.csv')
    all_rates, all_ranks, all_results = [], [], []
    for scope in ('confirm', 'peripheral', 'residual'):
        table, frozen = inputs('residual_single' if scope == 'residual' else scope, roster())
        if table is None or table.id.nunique() != 8 * len(CONFIRM):
            raise ValueError(f'Expected 48 full TypeScript motion cases in {scope}')
        predictions, rankings = [], []
        for held, fold in table.groupby('fold'):
            with (WORK / f'heads_frozen_{held}.pkl').open('rb') as file:
                models = pickle.load(file)
            for name, (selected, ranks) in predict(fold, models).items():
                if name not in ('motion', 'no_motion'):
                    continue
                ref = calibration[calibration.held.eq(held) & calibration.selector.eq(name)]
                estimated = apply_calibration(selected, ref, 'scaled')
                estimated = add_specialist(estimated, frozen).assign(selector=name, scope=scope)
                predictions.extend(seal_frame(estimated, ranks, t, clinical=False) for t in THRESHOLDS)
                rankings.append(ranks.assign(selector=name, scope=scope))
        p = pd.concat(predictions, ignore_index=True)
        p['condition'] = p.id.str.split(':').str[1]
        p['frozen_rate'] = p.id.map(lambda i: frozen[i]['rr'])
        p['frozen_width'] = p.id.map(lambda i: frozen[i]['hw90'])
        p['frozen_accepts'] = p.id.map(lambda i: frozen[i]['decision'] == 'ok')
        p['rotation_zoom_registration'] = p.id.map(lambda i: frozen[i]['registration'].get('applied', False))
        p['registration_coverage'] = p.id.map(lambda i: frozen[i]['registration'].get('coverage', 0.))
        p['removed_reference_rates'] = p.id.map(lambda i: ';'.join(f'{v:.5f}' for v in frozen[i]['reference_rates']))
        for (name, condition, threshold), g in p.groupby(['selector', 'condition', 'threshold']):
            error = (g.rate - g.ref).abs()
            frozen_error = (g.frozen_rate - g.ref).abs()
            accepted = g[['hw_low', 'hw_high']].max(axis=1) <= .5 * g.rate
            all_results.append(dict(scope=scope, selector=name, condition=condition, cutoff=int(threshold), **accuracy(g),
                registered=int(g.rotation_zoom_registration.sum()), regression_applied=int(g.removed_reference_rates.ne('').sum()),
                frozen_v7_mae=float(frozen_error.mean()),
                severe_accepted=int((error.gt(10) & accepted).sum()),
                frozen_severe_accepted=int((frozen_error.gt(10) & g.frozen_accepts).sum()),
                camera_rate_hits=None if condition == 'clean' else int(g.rate.sub(60 * CONFIRM[condition][0]).abs().le(5).sum()),
                policy={mode: decision_counts(g[mode].to_numpy(), g.ref >= threshold, g.baseline.to_numpy())
                        for mode in (*MODES, 'baseline')}))
        all_rates.append(p)
        all_ranks.extend(rankings)
    d = pd.concat(all_rates, ignore_index=True)
    r = pd.concat(all_ranks, ignore_index=True)
    d[['id', 'fold', 'scope', 'selector', 'condition', 'threshold', 'ref', 'rate', 'selected', 'hw_low', 'hw_high',
       'frozen_rate', 'frozen_width', 'frozen_accepts', 'rotation_zoom_registration', 'registration_coverage', 'removed_reference_rates',
       'baseline', *MODES]].to_csv(OUT / 'confirmation_predictions.csv', index=False)
    r[['id', 'fold', 'scope', 'selector', 'i', 'f', 'rate', 'pair_score', 'authenticity', 'motion_coherence',
       'motion_residual', 'motion_prominence']].to_csv(OUT / 'confirmation_candidates.csv', index=False)
    (OUT / 'confirmation_summary.json').write_text(json.dumps({'n_subjects': 8, 'conditions': CONFIRM, 'metrics': all_results},
                                                               indent=2, allow_nan=False) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
