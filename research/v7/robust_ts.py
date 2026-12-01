"""Paired v6/v7 capture stress study with the actual TypeScript engines.

Deterministic subset: first lexicographic clip from EACH of the 17 AIR subjects,
chosen without looking at errors; all nine conditions from exp_robust.degrade.
Both versions see identical float32 degraded frames and their own frozen rules.
Every completed (clip, condition, version) is checkpointed. No model is fitted.
The v6 rate models are the strictly nested ones; their v6 mixw calibration is
reconstructed from the same development OOF rows as final_numbers.py.
python -P research/v7/robust_ts.py [--workers 2]
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import zlib

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE.parent), str(HERE.parent / 'scripts')]
from exp_robust import CONDS, degrade
from exp_rule6 import EDGES, wq
from final_numbers import air_rows, vep_dev_rows
from tally_ref.data import CACHE

ROOT = HERE.parents[1]
OUT = ROOT / 'results/robustness_ts'


def prepare():
    OUT.mkdir(exist_ok=True)
    clips = pd.read_csv(ROOT / 'results/clips.csv').sort_values('key').groupby('subject', sort=True).head(1)
    clips = clips[['key', 'subject', 'fold']]
    refs = pd.read_csv(ROOT / 'results/engine_eval_v5n_all.csv')
    clips = clips.merge(refs[refs.scale == 1][['key', 'ref']], on='key', validate='one_to_one')
    clips.to_csv(OUT / 'subset.csv', index=False)
    a, _ = air_rows()
    v = vep_dev_rows()
    d = pd.concat([a, v], ignore_index=True)
    score = (d.rr - d.ref).abs().values / d.dscale.values
    bins = np.digitize(d.rr.values, EDGES)
    isv = (d.domain == 'vep').values
    weight = np.ones(len(d)); weight[isv] = (~isv).sum() / isv.sum()
    models = OUT / 'models_v6'; models.mkdir(exist_ok=True)
    for k in range(6):
        m = json.loads((ROOT / f'results/fold_models_v5n/models_fold{k}.json').read_text())
        train = (d.fold != k).values
        q = {str(level): [wq(score[train & (bins == b)], weight[train & (bins == b)], level / 100)
                         for b in range(4)] for level in (80, 90, 95)}
        m.update(version=f'v6-robust-fold{k}', gate=.35, safety={'tau': .6}, mondrian={'edges': EDGES, 'q': q})
        (models / f'models_fold{k}.json').write_text(json.dumps(m, separators=(',', ':')), encoding='utf-8')
    return clips


def work(row):
    key, subject, fold, ref = row
    raw = np.load(Path(CACHE) / 'g320' / (key + '.npy'))
    x = raw.astype(np.float32) / (257 if raw.dtype == np.uint16 else 1)
    for i, (kind, value) in enumerate(CONDS):
        cond = 'clean' if kind == 'clean' else f'{kind}{value:g}'
        pending = [ver for ver in ('v6', 'v7') if not (OUT / f'{key}_{cond}_{ver}.json').exists()]
        if not pending:
            continue
        frames = degrade(x, kind, value, np.random.default_rng(zlib.crc32(f'{key}:{i}'.encode()))).astype(np.float32)
        with tempfile.TemporaryDirectory(prefix='tally-robust-') as td:
            td = Path(td)
            np.save(td / f'{key}.npy', frames)
            (td / 'keys.txt').write_text(f'{key},{fold}\n')
            for ver in pending:
                model = OUT / f'models_v6/models_fold{fold}.json' if ver == 'v6' else ROOT / f'results/fold_models_v7/models_fold{fold}.json'
                command = ['node', 'node_modules/tsx/dist/cli.mjs', 'scripts/run_engine.ts', str(model),
                           str(td / 'keys.txt'), str(td / 'row.csv'), str(td), '1']
                result = subprocess.run(command, cwd=ROOT / 'web', capture_output=True, text=True)
                if result.returncode:
                    raise RuntimeError(result.stderr)
                r = pd.read_csv(td / 'row.csv').iloc[0].to_dict()
                r.update(version=ver, subject=subject, fold=int(fold), ref=float(ref), cond=cond)
                (OUT / f'{key}_{cond}_{ver}.json').write_text(json.dumps(r), encoding='utf-8')
                print(key, cond, ver, round(r['rr'], 3), flush=True)


def summarize(from_archive=False):
    if from_archive:
        d = pd.read_csv(OUT / 'rows.csv')
    else:
        rows = [json.loads(p.read_text()) for p in sorted(OUT.glob('AIR_*.json'))]
        d = pd.DataFrame(rows)
    if len(d) != 17 * 9 * 2 or d.duplicated(['key', 'cond', 'version']).any():
        raise ValueError('Expected 306 unique capture-stress predictions')
    # Match the analysed-window references, including older checkpoints.
    refs = pd.read_csv(ROOT / 'results/engine_eval_v5n_all.csv')
    d = d.drop(columns='ref').merge(refs[refs.scale == 1][['key', 'ref']], on='key', validate='many_to_one')
    if len(d) != 17 * 9 * 2:
        raise ValueError('Capture-stress archive is missing analysed-window references')
    if not from_archive:
        d.to_csv(OUT / 'rows.csv', index=False)
    d['ae'] = abs(d.rr - d.ref)
    d['accepted'] = d.decision == 'ok'
    records = []
    for (ver, cond), g in d.groupby(['version', 'cond'], sort=True):
        records.append(dict(version=ver, cond=cond, n=len(g), mae=float(g.ae.mean()),
            within2=float((g.ae <= 2).mean()), coverage90=float((g.ae <= g.hw90).mean()),
            gate_recount=float((~g.accepted).mean()), accepted_n=int(g.accepted.sum()),
            accepted_mae=float(g.loc[g.accepted, 'ae'].mean()) if g.accepted.any() else None,
            confident_error_gt10_n=int(((g.ae > 10) & g.accepted).sum()),
            scale_median=float(g.scale.median())))
    report = {'engine': 'TypeScript run_engine.ts; identical float32 frames', 'n_subjects': int(d.subject.nunique()),
              'selection': 'first lexicographic clip per subject, independent of error',
              'scope': 'synthetic perturbations of real AIR frames; not a prospective clinical validation',
              'recount_definition': 'own frozen interval width gate; not age-specific triage recount',
              'rows': len(d), 'complete': len(d) == 17 * 9 * 2, 'metrics': records}
    (OUT / 'summary.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    print(pd.DataFrame(records).round(3).to_string(index=False), flush=True)


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--workers', type=int, default=2)
    ap.add_argument('--summarize', action='store_true'); args = ap.parse_args()
    if not args.summarize:
        clips = prepare()
        with ThreadPoolExecutor(args.workers) as ex:
            list(ex.map(work, clips.itertuples(index=False, name=None)))
    summarize(from_archive=args.summarize)


if __name__ == '__main__':
    main()
