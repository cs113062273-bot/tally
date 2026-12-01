"""Isolate TS/Python parity: same analysis, fresh frames, tracker resolution and cache precision.

python -P research/v7/diagnose_parity.py model clip.npy ts_dump output.json
Uses no labels and fits no models. TS dump made by web/scripts/diagnose_parity.ts.
"""
import json
from pathlib import Path
import sys

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from tally_ref import deploy, pipeline
from tally_ref.core import Params


def main():
    model, clip, dump, output = sys.argv[1:5]
    dump = Path(dump)
    m = deploy.load_models(model)
    meta = json.loads((dump / "meta.json").read_text())
    a = pipeline.Analysis(np.array(meta['fb']),
        np.fromfile(dump / 'Qn.f64', dtype=np.float64).reshape(meta['S'], meta['F']).T,
        np.fromfile(dump / 'Qp.f64', dtype=np.float64).reshape(meta['S'], meta['F']).T,
        np.stack([meta['feats'][n] for n in pipeline.FEAT_NAMES], 1),
        np.fromfile(dump / 'X.f64', dtype=np.float64).reshape(meta['S'], meta['T']).T,
        np.array(meta['inner'], bool), meta['gh'], meta['gw'], meta['nch'], meta['n_jumps'], meta['cam'])
    r = deploy.predict_analysis(a, m)
    result = {'ts': {k: meta[k] for k in ('rr', 'hw90', 'scale', 'cam')},
              'same_ts_analysis_python': {'rr': r['rr'], 'hw90': r['hw']['90'], 'scale': r['scale']},
              'same_analysis_rr_delta': r['rr'] - meta['rr'],
              'same_analysis_hw90_delta': r['hw']['90'] - meta['hw90'],
              'same_analysis_block_weight_max_delta': float(np.max(abs(r['weights'] - meta['weights']))),
              'same_analysis_q_delta': {k: float(v - meta['q'][k]) for k, v in r['q'].items() if k in meta['q']}}
    # The reference uses NumPy's default unstable argsort, while JS Array.sort
    # is stable. Isolate this feature-definition difference on stored features.
    pp = a.feats[:, pipeline.FEAT_NAMES.index('prom_pool')]
    jrank = pipeline.FEAT_NAMES.index('rank_pool')
    old = a.feats[:, jrank].copy()
    rank = np.argsort(np.argsort(-pp)) / len(pp)
    a.feats[:, jrank] = rank
    tied = deploy.predict_analysis(a, m)
    a.feats[:, jrank] = old
    result['tie_order_probe'] = {'n_signals': len(pp), 'n_unique_prominence': len(np.unique(pp)),
        'changed_rank_features': int(np.sum(abs(old - rank) > 1e-7)), 'reranked_rr': tied['rr'],
        'max_block_weight_delta': float(np.max(abs(r['weights'] - tied['weights']))),
        'limitation': 'Re-ranking stored float32 prominence does not reproduce original float64 pre-rounding ranks.'}
    if '--ties-only' in sys.argv[5:]:
        Path(output).write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
        print(json.dumps(result['tie_order_probe'], indent=2))
        return
    raw = np.load(clip)
    frames = raw.astype(np.float32) / (257 if raw.dtype == np.uint16 else 1)
    p = Params(**{k: tuple(v) if k == 'band' else v for k, v in m['params'].items() if k != 'fs'})
    for stab in (1, 2):
        p.stab = stab
        fresh = pipeline.analyze(frames, p)
        f = deploy.predict_analysis(fresh, m)
        # Exactly the cache format used in the research pipeline, no disk round trip needed.
        quant = pipeline.Analysis(fresh.fb, fresh.Qn.astype(np.float16).astype(np.float32),
            fresh.Qp.astype(np.float16).astype(np.float32), fresh.feats,
            fresh.X.astype(np.float16).astype(np.float32), fresh.inner,
            fresh.gh, fresh.gw, fresh.nch, fresh.n_jumps, fresh.cam)
        q = deploy.predict_analysis(quant, m)
        result[f'python_stab{stab}'] = {'rr': f['rr'], 'hw90': f['hw']['90'], 'cam': fresh.cam,
            'float16_cache_rr': q['rr'], 'float16_cache_hw90': q['hw']['90']}
        if stab == 2:
            result['matched_frontend'] = {'X_max_abs_delta': float(np.max(abs(fresh.X - a.X))),
                'Qp_max_abs_delta': float(np.max(abs(fresh.Qp - a.Qp))),
                'feature_max_abs_delta': {n: float(np.max(abs(fresh.feats[:, j] - a.feats[:, j])))
                                         for j, n in enumerate(pipeline.FEAT_NAMES)}}
    Path(output).write_text(json.dumps(result, indent=2) + '\n', encoding='utf-8')
    print(json.dumps({k: v for k, v in result.items() if k != 'same_analysis_q_delta'}, indent=2), flush=True)


if __name__ == '__main__':
    main()
