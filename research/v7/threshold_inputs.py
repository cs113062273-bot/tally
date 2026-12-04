"""Run the TypeScript front-end audit and frozen-cache study on explicit development rosters."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import zlib

import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ranker_ablation import CACHE, ROOT
from harness import block_rows, rows
from tally_ref import decide as D
from tally_ref.deploy import export_hgb


CACHE = Path(CACHE).resolve()
WORK = CACHE / 'threshold_study'
MODELS = ROOT / 'results/fold_models_v7'
STRESS = {
    'clean': (0., 0.), 'shift_047': (.47, 2.4), 'shift_107': (1.07, 2.4), 'shift_142': (1.42, 2.4),
    'rotation_080': (.80, 1.6), 'zoom_135': (1.35, .032), 'local_093': (.93, 3.2),
}
CONFIRM = {'clean': (0., 0.), 'shift_061': (.61, 3.), 'shift_124': (1.24, 2.8),
           'rotation_102': (1.02, 2.), 'zoom_118': (1.18, .025), 'local_112': (1.12, 2.8)}
GUARD_HOLDOUT = {'clean': (0., 0.), 'shift_053': (.53, 2.1), 'shift_132': (1.32, 2.3),
                 'rotation_096': (.96, 1.7), 'zoom_110': (1.10, .026), 'local_103': (1.03, 2.8)}
DIAGNOSTICS = ('4703', '4807', '4980', '4818')


def perturb(x, condition, key, conditions):
    if condition == 'clean':
        return x
    f, amplitude = conditions[condition]
    rng = np.random.default_rng(zlib.crc32(f'round4:{key}:{condition}'.encode()))
    phase = np.arange(len(x)) * (2 * np.pi * f / 10) + rng.uniform(0, 2 * np.pi)
    h, w = x.shape[1:]
    center = ((w - 1) / 2, (h - 1) / 2)
    yy, xx = np.mgrid[:h, :w].astype(np.float32)
    field = np.exp(-.5 * (((xx / w - .73) / .12) ** 2 + ((yy / h - .60) / .19) ** 2))
    out = np.empty_like(x)
    for i, (frame, p) in enumerate(zip(x, phase, strict=True)):
        value = np.float32(amplitude * np.sin(p))
        if condition.startswith('local'):
            out[i] = cv2.remap(frame, xx + .5 * value * field, yy + value * field,
                               cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101)
            continue
        m = cv2.getRotationMatrix2D(center, value if condition.startswith('rotation') else 0.,
                                   1. + value if condition.startswith('zoom') else 1.)
        if condition.startswith('shift'):
            m[:, 2] += (value, .65 * amplitude * np.sin(p + .9))
        out[i] = cv2.warpAffine(frame, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REFLECT_101)
    return np.clip(out, 0, 255)


def roster():
    data = rows('v7u')
    if len(data) != 1717 or data.groupby('subject').fold.nunique().ne(1).any():
        raise ValueError('Unexpected development clips or overlapping subject folds')
    return data.assign(id=[f'd{i:04d}' for i in range(len(data))])


def run_shard(task):
    mode, name, jobs, models = task
    output = WORK / f'{name}.jsonl'
    scratch = output.with_suffix('.running.jsonl')
    previous = {}
    for path in (output, scratch):
        if path.exists():
            # An interrupted writer can leave a partial final line. Every complete record is reusable.
            for row in path.read_text(encoding='utf-8').splitlines():
                try:
                    record = json.loads(row)
                except json.JSONDecodeError:
                    if path == scratch:
                        continue
                    raise
                previous[record['id']] = record
    if scratch.exists():
        output.write_text(''.join(json.dumps(record) + '\n' for record in previous.values()), encoding='utf-8')
        scratch.unlink()
    done = previous.keys()
    remaining = [j for j in jobs if j['id'] not in done]
    if remaining:
        manifest = WORK / f'{name}.json'
        manifest.write_text(json.dumps(remaining), encoding='utf-8')
        entry = 'eval_motion_guard.ts' if mode in ('guard', 'separation') else 'threshold_study.ts'
        command = ['node', 'node_modules/tsx/dist/cli.mjs', f'scripts/{entry}', mode,
                   str(manifest), str(CACHE), str(models), str(scratch)]
        run = subprocess.run(command, cwd=ROOT / 'web', capture_output=True, text=True, encoding='utf-8', errors='replace')
        if scratch.exists():
            with output.open('a', encoding='utf-8') as file:
                file.write(scratch.read_text(encoding='utf-8'))
            scratch.unlink()
        if run.returncode:
            raise RuntimeError(run.stderr)
    print(name, len(jobs), flush=True)


def stress_jobs(data, confirm=False, guard_holdout=False):
    cv2.setNumThreads(1)
    # Second ID for every subject (the old study used the first). The eight-subject screen is fixed by subject ID.
    one = data.query("domain == 'air' and scale == 1").sort_values('key')
    selected = one[one.groupby('subject').cumcount().eq(2 if guard_holdout else 1)].sort_values('subject').iloc[int(confirm)::2].head(8)
    if len(selected) != 8:
        raise ValueError('Expected eight distinct AIR subjects')
    folder = WORK / ('guard_holdout_frames' if guard_holdout else 'confirm_frames' if confirm else 'stress_frames')
    conditions = GUARD_HOLDOUT if guard_holdout else CONFIRM if confirm else STRESS
    folder.mkdir(exist_ok=True)
    for row in selected.itertuples():
        inp = np.load(CACHE / 'g320' / f'{row.key}.npy')
        raw = inp.astype(np.float32) / (257 if inp.dtype == np.uint16 else 1)
        for condition in conditions:
            dest = folder / f'{row.id}_{condition}.npy'
            if not dest.exists():
                temporary = dest.with_suffix(f'.{os.getpid()}.npy')
                np.save(temporary, perturb(raw, condition, row.key, conditions))
                try:
                    temporary.replace(dest)
                except PermissionError:
                    if not dest.exists():
                        raise
                    temporary.unlink()
            yield dict(id=f'{row.id}:{condition}', key=row.key, fold=row.fold, tag=row.tag,
                       scale=1., frames=str(dest))


def independent_block(data, workers):
    """Keep label use at each stage disjoint in this fixed split (AIR folds 0/1 train the block)."""
    out = WORK / 'independent_block'
    out.mkdir(exist_ok=True)
    path = out / 'models_fold0.json'
    if not path.exists():
        base = data.query("domain == 'air' and fold in [0, 1] and consensus")
        tasks = [(r.key, r.tag, r.ref, D.BLOCK_USE) for r in base.itertuples()]
        import pandas as pd
        from concurrent.futures import ProcessPoolExecutor
        with ProcessPoolExecutor(workers) as pool:
            blocks = pd.concat(pool.map(block_rows, tasks, chunksize=6), ignore_index=True)
        block = D.hgb().fit(blocks[D.BLOCK_USE], blocks.y)
        config = json.loads((MODELS / 'models_fold0.json').read_text(encoding='utf-8'))
        config['block'] = dict(features=D.BLOCK_USE, **export_hgb(block))
        path.write_text(json.dumps(config), encoding='utf-8')
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('scope', choices=('cached', 'clinic', 'air', 'stress', 'diagnostic', 'independent', 'independent_raw',
                                         'confirm', 'peripheral', 'residual'))
    parser.add_argument('--workers', type=int, default=5)
    args = parser.parse_args()
    WORK.mkdir(parents=True, exist_ok=True)
    data = roster()
    selected = data if args.scope == 'cached' else data[data.domain.eq('vep')]
    if args.scope == 'air':
        selected = data[data.domain.eq('air')].sort_values('scale', key=lambda s: s.ne(1), kind='stable')
    model_dir = MODELS
    if args.scope in ('independent', 'independent_raw'):
        model_dir = independent_block(data, args.workers)
        selected = data[data.fold.ge(2) if args.scope == 'independent' else data.fold.eq(5)].assign(fold=0)
        if args.scope == 'independent_raw':
            selected = selected.sort_values(['domain', 'scale'], key=lambda s: s.ne('vep') if s.name == 'domain' else s.ne(1), kind='stable')
    if args.scope == 'diagnostic':
        selected = selected[selected.key.str.rsplit('-', n=1).str[-1].isin(DIAGNOSTICS)]
    stress_scope = args.scope in ('stress', 'confirm', 'peripheral', 'residual')
    jobs = (list(stress_jobs(data, confirm=args.scope != 'stress')) if stress_scope
            else selected[['id', 'key', 'fold', 'tag', 'scale']].to_dict('records'))
    mode = {'cached': 'cached', 'clinic': 'raw', 'air': 'raw', 'stress': 'raw', 'diagnostic': 'wide',
            'independent': 'cached', 'independent_raw': 'raw',
            'confirm': 'raw', 'peripheral': 'peripheral', 'residual': 'residual'}[args.scope]
    n = min(args.workers, len(jobs))
    prefix = 'residual_single' if args.scope == 'residual' else args.scope
    with ThreadPoolExecutor(n) as pool:
        list(pool.map(run_shard, [(mode, f'{prefix}_{i}', jobs[i::n], model_dir) for i in range(n)]))


if __name__ == '__main__':
    main()
