"""Test a v6-to-candidate switch on the existing disjoint calibration split.

The candidate heads use folds 2–3. The switch model and its threshold use only
fold 4, with subject-grouped predictions for choosing the threshold. Fold 5
is read for scoring and its frame-recomputed variant is reported separately.
The Zakiganj set is excluded.
"""

import pickle
import sys
import json
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold
from sklearn.preprocessing import StandardScaler

sys.path.insert(0, str(Path(__file__).resolve().parent))
from threshold_inputs import ROOT, WORK, roster
from threshold_study import inputs, load_development, predict


def features(d):
    delta = d.rate - d.rr6
    return pd.DataFrame({
        'base_rate': d.rr6.clip(0, 120),
        'difference': delta.clip(-60, 60),
        'disagreement': delta.abs().clip(0, 60),
        'pair_score': d.pair_score,
        'credibility': d.authenticity,
        'motion': np.log1p(d.cam.clip(lower=0)),
        'edge_agreement': d.motion_coherence * (1 - d.motion_residual.clip(0, 1)),
        'local_evidence': d.h32,
        'nearby_agreement': d.share_w,
    }).fillna(0).to_numpy()


def errors(d):
    return (d.rr6 - d.ref).abs().to_numpy(), (d.rate - d.ref).abs().to_numpy()


def fit(d):
    base, candidate = errors(d)
    target = (base - candidate) >= 3
    weight = np.maximum(1, np.minimum(24, np.abs(base - candidate)))
    weight *= d.domain.map(1 / d.domain.value_counts()).to_numpy()
    weight *= len(d) / weight.sum()
    x = features(d)
    transform = StandardScaler().fit(x)
    clf = LogisticRegression(C=.35).fit(transform.transform(x), target, sample_weight=weight)
    return transform, clf


def probability(fitted, d):
    transform, clf = fitted
    return clf.predict_proba(transform.transform(features(d)))[:, 1]


def select(d, score, cutoff):
    return np.where(score >= cutoff, d.rate, d.rr6)


def rate_metrics(d, prediction):
    truth = d.ref.to_numpy()
    air = d.domain.eq('air').to_numpy()
    native = air & d.scale.eq(1).to_numpy()
    clinic = ~air
    fast = clinic & (truth >= 60)
    threshold = d.imci_thr.to_numpy()
    expert_fast = clinic & (truth >= threshold)
    expert_below = clinic & (truth < threshold)
    err = np.abs(prediction - truth)
    return {
        'air_1x_n': int(native.sum()),
        'air_1x_mae': float(err[native].mean()),
        'air_all_mae': float(err[air].mean()),
        'clinic_n': int(clinic.sum()),
        'clinic_mae': float(err[clinic].mean()),
        'clinic_fast_60_n': int(fast.sum()),
        'clinic_fast_60_mae': float(err[fast].mean()),
        'clinic_point_false_high': int((expert_below & (prediction >= threshold)).sum()),
        'clinic_point_false_low': int((expert_fast & (prediction < threshold)).sum()),
    }


def summarize(d, score, cutoff, half_width):
    base = d.rr6.to_numpy()
    routed = np.where(d.cam >= .3, d.rate, base)
    result = select(d, score, cutoff)
    error = np.abs(result - d.ref.to_numpy())
    return {
        'v6': rate_metrics(d, base),
        'candidate': rate_metrics(d, d.rate.to_numpy()),
        'fixed_camera_route': rate_metrics(d, routed),
        'learned_switch': rate_metrics(d, result),
        'switches': {domain: int(((score >= cutoff) & d.domain.eq(domain).to_numpy()).sum())
                     for domain in ('air', 'vep')},
        'symmetric_interval': {'half_width': half_width,
                               'clinic_coverage': float((error[d.domain.eq('vep')] <= half_width).mean())},
    }


def motion_stress(d):
    perturbed = ~d.id.str.endswith(':clean')
    negative = d.ref < 50
    routed = np.where(d.cam >= .3, d.rate, d.rr6)
    high = negative & (routed >= 50)
    background = ((d.rate - routed).abs() <= 5) & (d.motion_coherence >= .8) & (d.motion_residual <= .25) & (d.motion_prominence >= 1)
    return {
        'clips': len(d), 'perturbed_expert_below_50': int((perturbed & negative).sum()),
        'point_false_high_before_screen': int((perturbed & high).sum()),
        'point_false_high_after_screen': int((perturbed & high & ~background).sum()),
        'interpretation': 'Fixed perturbations from the existing AIR confirmation screen. The recorded candidate attribution serves as a retrospective proxy, not a replacement for end-to-end motion validation.',
    }


def main():
    meta = roster().merge(load_development(), on=['key', 'domain', 'scale', 'fold', 'subject'],
                          suffixes=('', '_old'), validate='one_to_one')
    with (WORK / 'heads_independent_5.pkl').open('rb') as file:
        heads = pickle.load(file)
    prefit = {False: heads[False]}
    cached, _ = inputs('independent', meta)
    rebuilt, _ = inputs('independent_raw', meta)
    assert rebuilt.id.nunique() == 202 and set(rebuilt.fold) == {5}
    selected, _ = predict(cached[cached.fold.ge(4)], prefit)['no_motion']
    cal = selected[selected.fold.eq(4)].reset_index(drop=True)
    held = selected[selected.fold.eq(5)]
    assert cal.subject.nunique() >= 5 and not set(cal.subject).intersection(held.subject)
    raw_variants = predict(rebuilt, heads)
    raw, _ = raw_variants['no_motion']
    assert set(raw.id) == set(held.id)
    oof = np.zeros(len(cal))
    for train, validate in GroupKFold(5).split(cal, groups=cal.subject):
        oof[validate] = probability(fit(cal.iloc[train]), cal.iloc[validate])
    baseline = rate_metrics(cal, cal.rr6.to_numpy())
    scores = []
    for cutoff in [*np.arange(.20, .96, .05), 1.01]:
        metric = rate_metrics(cal, select(cal, oof, cutoff))
        scores.append((float(cutoff), metric))
    eligible = [item for item in scores if
                item[1]['air_1x_mae'] <= baseline['air_1x_mae'] + .03 and
                item[1]['clinic_point_false_high'] <= baseline['clinic_point_false_high']]
    chosen, _ = min(eligible, key=lambda item: (item[1]['clinic_mae'], item[1]['air_1x_mae'], -item[0]))
    clinic = cal.domain.eq('vep').to_numpy()
    residual = np.sort(np.abs(select(cal, oof, chosen) - cal.ref.to_numpy())[clinic])
    half_width = float(residual[min(len(residual) - 1, int(np.ceil(.9 * (len(residual) + 1))) - 1)])
    fitted = fit(cal)
    perturbations, _ = inputs('confirm', meta)
    assert perturbations.id.nunique() == 48
    stress, _ = predict(perturbations, {True: heads[True]})['motion']
    report = {
        'scope': 'AIR and Dhaka disjoint splits. The 195-child Zakiganj cohort was not used.',
        'calibration': {'cutoff': chosen, 'clips': len(cal), 'subjects': int(cal.subject.nunique()),
                        **summarize(cal, oof, chosen, half_width)},
        'held_cached': summarize(held, probability(fitted, held), chosen, half_width),
        'held_raw': summarize(raw, probability(fitted, raw), chosen, half_width),
        'raw_ranker_ablation': {
            name: {
                'all_clips': rate_metrics(selected, selected.rate.to_numpy()),
                'camera_route': rate_metrics(selected, np.where(selected.cam >= .3, selected.rate, selected.rr6)),
            }
            for name, (selected, _) in raw_variants.items()
        },
        'motion_route_stress': motion_stress(stress),
    }
    dest = Path(ROOT) / 'results' / 'v7' / 'candidate_switch.json'
    dest.write_text(json.dumps(report, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(json.dumps(report, indent=2, allow_nan=False))


if __name__ == '__main__':
    main()
