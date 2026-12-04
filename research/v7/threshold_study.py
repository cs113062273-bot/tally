"""Evaluate rate selection, candidate authenticity and threshold decisions as separate tasks."""

import argparse
import json
from pathlib import Path
import pickle
import subprocess
import sys

import numpy as np
import pandas as pd
from scipy.stats import wilcoxon
from sklearn.metrics import average_precision_score, brier_score_loss

sys.path.insert(0, str(Path(__file__).resolve().parent))
from threshold_inputs import DIAGNOSTICS, MODELS, ROOT, STRESS, WORK, roster
from ranker_ablation import QUALITY, cands, pairs, targets, train_mask
from eval_hybrid import decision_counts, expert, load_development, routed, score_policy
from exp_rule6 import wq
from tally_ref.decide import hgb
from tally_ref.deploy import export_hgb
from tally_ref.stats import N_BOOT, ci


OUT = ROOT / 'results/v7/threshold_study'
THRESHOLDS = (40, 50, 60)
EDGES = (20, 32, 45)
MOTION = ['motion_coherence', 'motion_residual', 'motion_prominence']
FIELD = cands.HYP + QUALITY
POINT = cands.HYP + cands.REL + cands.CTX + QUALITY
MODES = ('range_only', 'credible_veto', 'credible_threshold', 'retained_specialist', 'motion_confirmed_specialist',
         'background_veto', 'background_confirmed')


def inputs(scope, data):
    files = sorted(WORK.glob(f'{scope}_*.jsonl'))
    files = [fn for fn in files if fn.stem.removeprefix(f'{scope}_').isdigit()]
    lines = [json.loads(line) for fn in files for line in fn.read_text(encoding='utf-8').splitlines()]
    if not lines:
        return None, None
    meta = pd.DataFrame(dict(id=x['id'], id0=x['id'].split(':')[0], cam=x['cam'], ms=x['ms'],
                             **{f'h{t}': x['hFast'][str(t)] for t in THRESHOLDS}) for x in lines)
    meta = meta.merge(data.rename(columns={'id': 'id0', 'cam': 'cam_old'}), on='id0', validate='many_to_one')
    tab = pd.DataFrame(dict(h, id=r['id'], i=i) for r in lines for i, h in enumerate(r['candidates']))
    tab = tab.merge(meta, on='id', suffixes=('', '_clip'), validate='many_to_one').sort_values(['id', 'i'])
    tab['gid'] = tab.groupby('id', sort=True).ngroup()
    return tab.reset_index(drop=True), {x['id']: (dict(x['frozen'], registration=x.get('registration', {}),
                                                     reference_rates=x.get('referenceRates', []))
                                                 if x.get('frozen') else None) for x in lines}


def weights(t):
    per_domain = t.groupby('domain').id.nunique()
    multiplier = t.domain.map(per_domain.max() / per_domain)
    return multiplier / t.groupby('id').id.transform('size')


def pair_features(table, left, right, motion):
    keys = FIELD + (MOTION if motion else [])
    absolute = table[keys + cands.REL].to_numpy(np.float32)
    context = table[cands.CTX].to_numpy(np.float32)
    feats = [f'd:{name}' for name in keys] + [f'c:{name}' for name in cands.CTX]
    feats += [f'{side}:{name}' for side in ('l', 'r') for name in keys + cands.REL]
    diff = absolute[left, :len(keys)] - absolute[right, :len(keys)]
    return np.column_stack([diff, context[left], absolute[left], absolute[right]]), feats


def train_models(table):
    train = table[train_mask(table)].reset_index(drop=True)
    # Rate loss uses the rate emitted by each waveform. Authenticity instead targets the within-5 hit event.
    cost = targets(train, 'absolute')
    left, right = pairs(train)
    different = np.abs(cost[left] - cost[right]) > .05
    left, right = left[different], right[different]
    pair_weight = train.iloc[left][['id', 'domain']].reset_index(drop=True)
    pair_weight = (weights(pair_weight) * len(left) / pair_weight.id.nunique()).to_numpy()
    output = {}
    for motion in (False, True):
        x, column = pair_features(train, left, right, motion)
        rate = hgb(max_iter=100).fit(x, cost[left] < cost[right], sample_weight=pair_weight)
        column_point = POINT + (MOTION if motion else [])
        auth = hgb(max_iter=120).fit(train[column_point].to_numpy(np.float32), cost <= 5,
                                    sample_weight=weights(train).to_numpy() * len(train) / train.id.nunique())
        output[motion] = (rate, auth, column, column_point)
    return output


def predict(table, models):
    t = table.reset_index(drop=True).copy()
    packed = [dict(ranker=dict(features=column, **export_hgb(rank)), authenticity=dict(features=features, **export_hgb(auth)))
              for rank, auth, column, features in models.values()]
    fields = list(dict.fromkeys(POINT + MOTION + ['rate']))
    groups = [json.loads(g[fields].to_json(orient='records', double_precision=15)) for _, g in t.groupby('id', sort=True)]
    command = ['node', 'node_modules/tsx/dist/cli.mjs', 'scripts/threshold_score.ts']
    run = subprocess.run(command, cwd=ROOT / 'web', input=json.dumps(dict(models=packed, groups=groups)),
                         text=True, encoding='utf-8', capture_output=True, check=True)
    output = {}
    for motion, predictions in zip(models, json.loads(run.stdout), strict=True):
        score = np.concatenate([entry['scores'] for entry in predictions])
        prob = np.concatenate([entry['probabilities'] for entry in predictions])
        combined = np.concatenate([entry['combined'] for entry in predictions])
        table_scores = t.assign(pair_score=score, authenticity=prob, blend=combined, authentic=(t.rate - t.ref).abs().le(5))
        evidence = pd.DataFrame.from_records([{f'candidate_{kind}_{thr}': result['evidence'][str(thr)][kind]
                                               for thr in THRESHOLDS for kind in ('fast', 'contrast')} for result in predictions],
                                             index=t.id.drop_duplicates())
        pick = 'motion' if motion else 'no_motion'
        selected = table_scores.loc[table_scores.groupby('id').pair_score.idxmax(), 'i']
        output[pick] = summarize_pairs(table_scores, selected, evidence, picked_by='pair_score'), table_scores
        # Candidate probability is also a point-selection ablation. Clinical evidence remains separate below.
        best = table_scores.loc[table_scores.groupby('id').authenticity.idxmax(), 'i']
        output[f'{pick}_pointwise'] = summarize_pairs(table_scores, best, evidence, picked_by='authenticity'), table_scores
        best = table_scores.loc[table_scores.groupby('id').blend.idxmax(), 'i']
        output[f'{pick}_blend'] = summarize_pairs(table_scores, best, evidence, picked_by='blend'), table_scores
    return output


def summarize_pairs(t, pick, evidence, picked_by):
    d = t.loc[pick.index].copy().rename(columns={'i': 'selected'})
    for column in evidence:
        d[column] = d.id.map(evidence[column])
    d['pool_hit'] = d.id.map(t.authentic.groupby(t.id).any())
    d['agreement'] = d.id.map(t[t.authenticity.ge(.30)].groupby('id').rate.agg(lambda r: r.max() - r.min())).fillna(0.)
    d['picked_by'] = picked_by
    return d


def interval_scale(d):
    # High ambiguity can raise the width before calibration. A probability floor avoids near-zero errors dividing by zero.
    return (.35 + (1 - d.authenticity) + .4 * np.minimum(d.agreement / 30., 1.)).to_numpy()


def interval_arrays(cal, mode):
    e = (cal.ref - cal.rate).to_numpy()
    factor = interval_scale(cal) if mode == 'scaled' else 1.
    e = e / factor
    ve = cal.domain.eq('vep').to_numpy()
    w = np.where(ve, (~ve).sum() / max(1, ve.sum()), 1.)
    bins = np.digitize(cal.rate, EDGES)
    scores = [(np.abs(e), .9)] * 2 if mode != 'signed' else [(-e, .95), (e, .95)]
    return [[max(0., wq(s[m], w[m], q)) for i in range(len(EDGES) + 1)
             for m in [bins == i if (bins == i).sum() >= 10 else np.ones(len(cal), dtype=bool)]] for s, q in scores]


def limits(cal, threshold):
    neg = cal[cal.ref.lt(threshold) & (cal.domain.eq('air') | cal.imci_thr.eq(threshold))]
    vep = neg.domain.eq('vep').to_numpy()
    weight = np.where(vep, (~vep).sum() / max(1, vep.sum()), 1.)
    return (wq(neg[f'candidate_fast_{threshold}'].to_numpy(), weight, .90),
            wq(neg[f'candidate_contrast_{threshold}'].to_numpy(), weight, .975))


def apply_calibration(selected, calibration, mode):
    d = selected.copy()
    bins = np.digitize(d.rate, EDGES)
    low, high = interval_arrays(calibration, mode)
    fac = interval_scale(d) if mode == 'scaled' else 1.
    d['hw_low'], d['hw_high'] = np.asarray(low)[bins] * fac, np.asarray(high)[bins] * fac
    for t in THRESHOLDS:
        d[f'veto_at_{t}'], d[f'elevate_at_{t}'] = limits(calibration, t)
    return d


def calls(d, threshold, mode):
    t = np.broadcast_to(np.asarray(threshold, dtype=int), len(d))
    col = (t - 40) // 10
    by_t = lambda prefix: d[[f'{prefix}_{thr}' for thr in THRESHOLDS]].to_numpy()[np.arange(len(d)), col]
    h = d[['h40', 'h50', 'h60']].to_numpy()[np.arange(len(d)), col]
    width_ok = np.maximum(d.hw_low, d.hw_high) <= d.get('width_gate', .5) * d.rate
    rate_fast = width_ok & (d.rate - d.hw_low >= t)
    rate_below = width_ok & (d.rate + d.hw_high < t) & (h < .6)
    credible = by_t('candidate_fast') > by_t('veto_at')
    positive = by_t('candidate_contrast') > by_t('elevate_at')
    specialist = d.specialist.eq('fast') if 'specialist' in d else d.frozen_fast
    related = d.specialist_supported if 'specialist_supported' in d else credible
    if mode == 'range_only':
        return np.where(rate_fast, 'fast', np.where(rate_below, 'notfast', 'recount'))
    below = rate_below & ~credible & ~positive
    if mode == 'credible_veto':
        fast = rate_fast
    elif mode == 'credible_threshold':
        fast = positive
    elif mode == 'retained_specialist':
        fast = rate_fast | specialist
    elif mode == 'motion_confirmed_specialist':
        fast = positive | ((rate_fast | specialist) & related)
    else:
        fast = (rate_fast & ~d.rate_explained_by_background) | (specialist & ~d.specialist_explained_by_background)
        if mode == 'background_confirmed':
            fast = (fast & related) | (positive & ~d.evidence_explained_by_background)
        below = below & ~((rate_fast | specialist) & ~fast)
    return np.where(fast, 'fast', np.where(below & ~specialist, 'notfast', 'recount'))


def accuracy(d):
    e = d.rate - d.ref
    hits = e.abs().le(5)
    return dict(n=len(d), mae=float(e.abs().mean()), hits=int(hits.sum()), pool_hits=int(d.pool_hit.sum()),
                selection_misses=int((d.pool_hit & ~hits).sum()),
                coverage=float(((-d.hw_high <= e) & (e <= d.hw_low)).mean()))


def score_scopes(d):
    scopes = {'air_1x': d[d.domain.eq('air') & d.scale.eq(1)], 'air_all': d[d.domain.eq('air')],
              'dhaka': d[d.domain.eq('vep')], 'dhaka_60plus': d[d.domain.eq('vep') & d.ref.ge(60)]}
    return {scope: accuracy(g) for scope, g in scopes.items() if len(g)}


def route_rates(d):
    """A fixed camera gate combines the moving-camera candidate with the guard-railed deployment path."""
    x = d.copy()
    v6 = x.cam_old.lt(.3)
    x.loc[v6, 'rate'] = x.loc[v6, 'rr6']
    x.loc[v6, 'hw_low'] = x.loc[v6, 'hw906']
    x.loc[v6, 'hw_high'] = x.loc[v6, 'hw906']
    x.loc[v6, 'selected'] = -1  # The v6 forecast is outside this candidate model by construction.
    x['width_gate'] = np.where(v6, .35, .50)
    for t in THRESHOLDS:
        x.loc[v6, f'h{t}'] = x.loc[v6, f'h{t}6']
    x['interval'] = x.interval + '_routed'
    return x


def calibrate_and_score(calibration, validation):
    a = {}
    for key, (va, _) in validation.items():
        ca, _ = calibration[key]
        for interval in ('symmetric', 'scaled', 'signed'):
            a[key, interval] = apply_calibration(va, ca, interval)
    return a


def add_specialist(table, frozen):
    x = table.copy()
    for t in THRESHOLDS:
        x[f'frozen_fast_{t}'] = x.id.map(lambda i: frozen[i]['calls'][str(t)] == 'fast')
        x[f'frozen_rate_{t}'] = x.id.map(lambda i: frozen[i]['rr'])
    return x


def seal_frame(x, ranks, threshold, *, clinical):
    x = x.copy()
    a = x.imci_thr.to_numpy(dtype=int) if clinical else np.full(len(x), threshold, dtype=int)
    if clinical:
        old = score_policy(routed(x.assign(cam=x.cam_old)), a)
        x['specialist'], x['baseline'] = old['protect_below'], old['v6']
        x['chosen_expert_rate'] = np.where(x.cam_old >= .3, x.rr7, x.rr6)
    else:
        x['specialist'] = np.where(x[f'frozen_fast_{threshold}'], 'fast', 'recount')
        x['baseline'] = x.specialist
        x['chosen_expert_rate'] = x[f'frozen_rate_{threshold}']
    x['threshold'] = a
    # Corroboration asks whether an authentic waveform supports the specialist at this threshold.
    # Its score is computed on the entire pool, even if the rate estimator picked another waveform.
    expert_rates = x.set_index('id')['chosen_expert_rate']
    cutoff = x.set_index('id')['threshold']
    candidate = ranks[ranks.id.isin(expert_rates.index)]
    related = (candidate.rate.ge(candidate.id.map(cutoff))
               & (candidate.rate - candidate.id.map(expert_rates)).abs().le(5)
               & candidate.authenticity.ge(.30) & candidate.motion_residual.ge(.30))
    x['specialist_supported'] = x.id.map(related.groupby(candidate.id).any()).fillna(False)
    nuisance = (candidate.motion_coherence.ge(.8) & candidate.motion_residual.le(.25)
                & candidate.motion_prominence.ge(1.0))
    eligible = candidate[candidate.rate.ge(candidate.id.map(cutoff))]
    best = eligible.loc[eligible.groupby('id').authenticity.idxmax()].set_index('id').rate
    for rates, name in ((expert_rates, 'specialist'), (x.set_index('id').rate, 'rate'), (best, 'evidence')):
        plausible = candidate.index.isin(eligible.index) & candidate.rate.sub(candidate.id.map(rates)).abs().le(5.)
        explained = nuisance[plausible].groupby(candidate.id[plausible]).all()
        x[f'{name}_explained_by_background'] = x.id.map(explained).eq(True)
    for mode in MODES:
        x[mode] = calls(x, a, mode)
        if mode != 'range_only':
            x.loc[x[mode].eq('notfast') & x.baseline.ne('notfast'), mode] = 'recount'
    return x


def clinical_metrics(x):
    return {mode: decision_counts(x[mode].to_numpy(), x.ref >= x.threshold, x.baseline.to_numpy(), x.age_m < 2)
            for mode in (*MODES, 'specialist', 'baseline')}


def paired_clinic(v):
    if not v.subject.is_unique:
        raise ValueError('Dhaka paired bootstrap expects exactly one observation per child')
    ea, eb = (v.rate - v.ref).abs().to_numpy(), (v.rr6 - v.ref).abs().to_numpy()
    d = ea - eb
    # The shared subject bootstrap reduces to vectorized indexing when each child has one row.
    samples = np.random.default_rng(0).choice(len(d), size=(N_BOOT, len(d)), replace=True)
    boot = d[samples].mean(axis=1)
    return dict(delta=float(d.mean()), delta_ci=ci(boot),
                p_boot=float(min(1., 2 * min((boot >= 0).mean(), (boot <= 0).mean()))),
                wilcoxon_p=float(wilcoxon(ea, eb).pvalue) if len(d) > 5 and (d != 0).any() else None,
                n_subjects=len(d), subjects_a_better=int((d < 0).sum()))


def scored_groups(rows):
    estimates = {}
    paired_changes = {}
    for (selector, width), p in rows.groupby(['selector', 'interval']):
        v = p[p.domain.eq('vep')]
        rate_key = (selector, width.endswith('_routed'))
        if rate_key not in paired_changes:
            paired_changes[rate_key] = paired_clinic(v)
        estimates[f'{selector}/{width}'] = {'estimates': score_scopes(p), 'clinical': clinical_metrics(v),
                                            'dhaka_paired_vs_v6': paired_changes[rate_key]}
    return estimates


def diagnose_frequency_band(base, candidates):
    wide, _ = inputs('diagnostic', base)
    if wide is None:
        return []
    output = []
    for suffix in DIAGNOSTICS:
        extended = wide[wide.key.str.endswith(f'-{suffix}')]
        actual = candidates[candidates.key.str.endswith(f'-{suffix}') & candidates.raw.eq(True)
                            & candidates.selector.eq('motion')]
        if len(extended) == 0 or len(actual) == 0:
            raise ValueError(f'Missing raw candidate probe for {suffix}')
        reference = float(actual.ref.iloc[0])
        a, w = ((g.rate - reference).abs().idxmin() for g in (actual, extended))
        output.append(dict(case=suffix, reference=reference, frozen_v7=float(actual.rr7.iloc[0]),
                           original_nearest=float(actual.rate.loc[a]), original_max=float(actual.rate.max()),
                           original_best_authenticity=float(actual.authenticity.loc[a]),
                           original_nearest_rank=int(actual.pair_score.gt(actual.pair_score.loc[a]).sum() + 1),
                           extended_nearest=float(extended.rate.loc[w]), extended_max=float(extended.rate.max()),
                           extended_candidate_count=len(extended), original_candidate_count=len(actual)))
    return output


def previous_nine(base):
    prior = pd.read_csv(WORK.parent / 'ranker_ablation/full_absolute.csv')[['key', 'domain', 'scale', 'rate', 'hw90']]
    v = base[base.domain.eq('vep')].merge(prior, on=['key', 'domain', 'scale'], validate='one_to_one')
    cutoff = v.imci_thr
    routed_v7 = v.cam >= .3
    direct = v.age_m.ge(2) & v.ref.ge(cutoff)
    old = score_policy(routed(v), cutoff.to_numpy())['protect_below']
    old_hw = np.where(routed_v7, v.hw907, v.hw906)
    old_rate = np.where(routed_v7, v.rr7, v.rr6)
    new_hw = np.where(routed_v7, v.hw90, v.hw906)
    new_rate = np.where(routed_v7, v.rate, v.rr6)
    gate = np.where(routed_v7, .5, .35)
    elevated = lambda rate, hw: (hw <= gate * rate) & (rate - hw >= cutoff)
    new = elevated(new_rate, new_hw)
    lost = direct & (old == 'fast') & ~new
    gained = direct & (old != 'fast') & new
    result = v.loc[lost | gained, ['id', 'ref', 'imci_thr']].copy()
    for k, a in dict(old_rate=old_rate, new_rate=new_rate, old_width=old_hw, new_width=new_hw,
                     old_fast=old == 'fast', new_fast=new, swap_rate_only=elevated(new_rate, old_hw),
                     swap_width_only=elevated(old_rate, new_hw), point_crosses=new_rate >= cutoff,
                     gate_passes=new_hw <= gate * new_rate,
                     interval_clears=new_rate - new_hw >= cutoff).items():
        result[k] = np.asarray(a)[lost | gained]
    return result, dict(old_correct=int((direct & (old == 'fast')).sum()), new_correct=int((direct & new).sum()),
                        lost=int(lost.sum()), gained=int(gained.sum()), safety_rule_can_block_positive=False,
                        lost_after_rate_swap=int((lost & ~elevated(new_rate, old_hw)).sum()),
                        lost_after_width_swap=int((lost & ~elevated(old_rate, new_hw)).sum()),
                        lost_new_point_below_cutoff=int((lost & (new_rate < cutoff)).sum()))


def model_files(models, fold, *, independent):
    folder = WORK / 'fitted_models' / ('independent' if independent else 'frozen')
    folder.mkdir(parents=True, exist_ok=True)
    base = WORK / 'independent_block/models_fold0.json' if independent else MODELS / f'models_fold{fold}.json'
    for motion, (rate, auth, keys, cols) in models.items():
        d = folder / ('motion' if motion else 'no_motion')
        d.mkdir(exist_ok=True)
        model = json.loads(base.read_text(encoding='utf-8'))
        model['ranker'] = dict(features=keys, **export_hgb(rate))
        model['authenticity'] = dict(features=cols, **export_hgb(auth))
        model['candidateSources'] = 'deformation'
        (d / f'models_fold{fold}.json').write_text(json.dumps(model, separators=(',', ':')), encoding='utf-8')


def study(cached, base, raw, frozen, stress, frozen_stress, *, independent):
    prefix = 'independent' if independent else 'frozen'
    folds = [5] if independent else range(6)
    cached_rows, frame_rows, stress_rows, ranks, calibration_rows = [], [], [], [], []
    main_mode = ('motion', 'scaled')
    for held in folds:
        cal = 4 if independent else (held + 1) % 6
        train = cached[~cached.fold.isin([held, cal])]
        checkpoint = WORK / f'heads_{prefix}_{held}.pkl'
        if checkpoint.exists():
            with checkpoint.open('rb') as file:
                models = pickle.load(file)
        else:
            models = train_models(train)
            with checkpoint.open('wb') as file:
                pickle.dump(models, file)
        model_files(models, held, independent=independent)
        calibration = predict(cached[cached.fold.eq(cal)], models)
        validation = predict(cached[cached.fold.eq(held)], models)
        for name, (sel, _) in calibration.items():
            calibration_rows.append(sel.assign(held=held, selector=name))
        x = calibrate_and_score(calibration, validation)
        for (name, width), selected in x.items():
            tab = validation[name][1]
            if name in ('motion', 'no_motion') and width == 'scaled':
                ranks.append(tab.assign(selector=name, held=held))
            d = selected.assign(selector=name, interval=width, held=held)
            for branch in (d, route_rates(d)):
                v = seal_frame(branch[branch.domain.eq('vep')], tab, None, clinical=True)
                cached_rows.extend([branch[branch.domain.eq('air')], v])
        if raw is not None:
            actual_raw = raw[raw.fold.eq(held)]
            if len(actual_raw):
                v = predict(actual_raw, models)
                for (name, width), selected in calibrate_and_score(calibration, v).items():
                    if name in ('motion', 'no_motion') and width == 'scaled':
                        ranks.append(v[name][1].assign(selector=name, held=held, raw=True))
                    d = selected.assign(selector=name, interval=width, held=held)
                    frame_rows.extend(seal_frame(branch, v[name][1], None, clinical=True) for branch in (d, route_rates(d)))
        if stress is not None:
            actual_stress = stress[stress.fold.eq(held)]
            if len(actual_stress):
                v = predict(actual_stress, models)
                for (name, width), selected in calibrate_and_score(calibration, v).items():
                    if width != 'scaled':
                        continue
                    selected = add_specialist(selected, frozen_stress).assign(selector=name, interval=width, held=held)
                    stress_rows.extend(seal_frame(selected, v[name][1], t, clinical=False) for t in THRESHOLDS)
                    if name in ('motion', 'no_motion'):
                        ranks.append(v[name][1].assign(selector=name, held=held, raw=True))
        print(prefix, f'held={held}', 'trained', flush=True)

    predictions = pd.concat(cached_rows, ignore_index=True).assign(scope='cached')
    candidate_rows = pd.concat(ranks, ignore_index=True)
    calibration_rows = pd.concat(calibration_rows, ignore_index=True)
    output = {'scope': prefix, 'metrics': scored_groups(predictions)}
    for label, group in candidate_rows.groupby(['selector', 'domain']):
        clean = group[group.raw.ne(True)] if 'raw' in group else group
        output.setdefault('candidate_authenticity', {})['/'.join(label)] = {
            'candidates': len(clean), 'average_precision': float(average_precision_score(clean.authentic, clean.authenticity)),
            'brier': float(brier_score_loss(clean.authentic, clean.authenticity)),
        }
    if not independent:
        difference, output['previous_hybrid_regression'] = previous_nine(base)
        difference.to_csv(OUT / 'previous_hybrid_regression.csv', index=False)
    if frame_rows:
        frames = pd.concat(frame_rows, ignore_index=True)
        frames['scope'] = 'raw_dhaka'
        output['raw_dhaka'] = scored_groups(frames)
        points = frames[frames.selector.eq(main_mode[0]) & frames.interval.eq(main_mode[1])]
        output['raw_dhaka']['archived_v7_max_rate_difference'] = float(max(
            abs(frozen[i]['rr'] - r) for i, r in points[['id', 'rr7']].itertuples(index=False, name=None)))
        output['band_diagnostics'] = diagnose_frequency_band(base, candidate_rows)
        predictions = pd.concat([predictions, frames], ignore_index=True)
    if stress_rows:
        st = pd.concat(stress_rows, ignore_index=True)
        st['condition'] = st.id.str.split(':').str[1]
        st['scope'] = 'raw_stress'
        output['stress'] = []
        for (selector, condition, threshold), v in st.groupby(['selector', 'condition', 'threshold']):
            frozen_v7 = [frozen_stress[i] for i in v.id]
            error_v7 = np.abs(np.array([x['rr'] for x in frozen_v7]) - v.ref)
            error = (v.rate - v.ref).abs()
            accepted = v[['hw_low', 'hw_high']].max(axis=1) <= .5 * v.rate
            output['stress'].append(dict(selector=selector, condition=condition, cutoff=int(threshold),
                **accuracy(v), frozen_v7_mae=float(error_v7.mean()), severe_accepted=int((error.gt(10) & accepted).sum()),
                frozen_severe_accepted=int(sum(e > 10 and row['decision'] == 'ok' for e, row in zip(error_v7, frozen_v7))),
                camera_rate_hits=(None if condition == 'clean' else
                    int(v.rate.sub(60 * STRESS[condition][0]).abs().le(5).sum())),
                policy={mode: decision_counts(v[mode].to_numpy(), v.ref >= threshold, v.baseline.to_numpy())
                        for mode in (*MODES, 'baseline')}))
        predictions = pd.concat([predictions, st], ignore_index=True)
    export_tables(prefix, predictions, candidate_rows, calibration_rows)
    (OUT / f'{prefix}_summary.json').write_text(json.dumps(output, indent=2, allow_nan=False) + '\n', encoding='utf-8')


def export_tables(prefix, predictions, candidates, calibration):
    prefix = f'{prefix}_'
    def save(df, name, columns):
        selected = df.reindex(columns=columns)
        selected.to_csv(OUT / f'{prefix}{name}.csv', index=False, float_format='%.10g')

    common = ['id', 'domain', 'scale', 'fold', 'held', 'ref', 'imci_thr', 'selector']
    blocks = {name: i for i, name in enumerate(sorted(predictions.subject.unique()))}
    predictions = predictions.assign(age_m_ge_2=np.where(predictions.domain.eq('vep'), predictions.age_m.ge(2), None),
                                     subject_id=predictions.subject.map(lambda name: f's{blocks[name]:03d}'))
    candidates = candidates.assign(raw=candidates.raw.eq(True) if 'raw' in candidates else False)
    grouping = candidates.groupby(['id', 'selector', 'raw'], sort=False)
    candidates = candidates.assign(pair_rank=grouping.pair_score.rank(method='first', ascending=False).astype(int),
                                   authenticity_rank=grouping.authenticity.rank(method='first', ascending=False).astype(int))
    signals = [f'{stem}_{t}' for stem in ('candidate_fast', 'candidate_contrast') for t in THRESHOLDS]
    save(predictions.rename(columns={'rr6': 'v6_rate', 'rr7': 'v7_rate'}), 'predictions', common +
         ['subject_id', 'scope', 'condition', 'interval', 'selected', 'rate', 'v6_rate', 'v7_rate', 'pool_hit',
         'hw_low', 'hw_high', 'width_gate', 'threshold', 'age_m_ge_2', 'h40', 'h50', 'h60', 'baseline', 'specialist',
         'rate_explained_by_background', 'specialist_explained_by_background', 'evidence_explained_by_background', *MODES, *signals,
         *[f'{stem}_at_{t}' for stem in ('veto', 'elevate') for t in THRESHOLDS]])
    save(candidates, 'candidates', common + ['raw', 'i', 'rate', 'f', 'source_local', 'source_deformation',
         'pair_score', 'pair_rank', 'authenticity', 'authenticity_rank', 'blend', *MOTION])
    save(calibration, 'calibration', common + ['rate', 'authenticity', 'agreement', *signals])


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--independent', action='store_true')
    parser.add_argument('--frame-ablation', action='store_true')
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    base = load_development()
    research = roster().merge(base, on=['key', 'domain', 'scale', 'fold', 'subject'],
                              how='left', suffixes=('', '_old'), validate='one_to_one')
    np.testing.assert_allclose(research.ref, research.ref_old, atol=1e-7, rtol=0)
    for feature in ('cam', 'rr6', 'hw906', 'rr7', 'hw907'):
        if research[feature].isna().any():
            raise ValueError(f'Missing archived {feature} from the matched roster')
    scope = 'independent' if args.independent else 'cached'
    cached, _ = inputs(scope, research)
    assert cached.id.nunique() == (int(research.fold.ge(2).sum()) if args.independent else len(research))
    raw, frozen = inputs('clinic', research) if args.frame_ablation else (None, None)
    stress, frozen_stress = inputs('stress', research) if args.frame_ablation else (None, None)
    if args.frame_ablation and (raw is None or raw.id.nunique() != 137 or stress is None or stress.id.nunique() != 8 * len(STRESS)):
        raise ValueError('Raw-frame ablations require all 137 Dhaka clips and 56 fixed stress clips')
    study(cached, research, raw, frozen, stress, frozen_stress, independent=args.independent)


if __name__ == '__main__':
    main()
