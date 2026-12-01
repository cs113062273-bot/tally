"""Rebuild paired shake conditions and compare the development rankers on identical signals."""

import argparse
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import pickle
import sys
import zlib

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ranker_ablation import CACHE, ROOT, WORK, MODES, choose, collect_candidates, decisions, pairs, prepare, representation
from exp_robust import CONDS, degrade
from exp_rule6 import EDGES
from tally_ref import core, pipeline


RES = ROOT / "results"
OUT = RES / "v7" / "ranker_ablation_shake.json"
LEVELS = (1.5, 4.)


def analyze_shake(task):
    key, value, fold = task
    raw = core.to_float(np.load(Path(CACHE) / "g320" / f"{key}.npy"))
    index = CONDS.index(("shake", value))
    seed = zlib.crc32(f"{key}:{index}".encode())
    perturbed = degrade(raw, "shake", value, np.random.default_rng(seed))
    cfg = json.loads((RES / "fold_models_v7" / f"models_fold{fold}.json").read_text(encoding="utf-8"))["params"]
    params = core.Params(**{k: tuple(v) if k == "band" else v for k, v in cfg.items() if k != "fs"})
    params.stab = 1  # Same tracker as the cached Python candidate training inputs.
    return collect_candidates(pipeline.analyze(perturbed, params), key, f"shake{value:g}")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--collect-only", action="store_true")
    args = parser.parse_args()
    WORK.mkdir(parents=True, exist_ok=True)
    subjects = pd.read_csv(RES / "robustness_ts/subset.csv").assign(domain="air", scale=1.)
    assert len(subjects) == subjects.subject.nunique() == 17
    cases = pd.concat([subjects.assign(tag=f"shake{level:g}") for level in LEVELS], ignore_index=True)
    path = WORK / "shake_candidates.pkl"
    if not path.exists():
        tasks = [(r.key, level, r.fold) for level in LEVELS for r in subjects.itertuples(index=False)]
        records = []
        with ProcessPoolExecutor(max_workers=args.workers) as pool:
            for i, candidate_rows in enumerate(pool.map(analyze_shake, tasks), 1):
                records.extend(candidate_rows)
                if i % 5 == 0:
                    print(f"Shake inputs {i}/{len(tasks)}", flush=True)
        pd.DataFrame(records).to_pickle(path)
    if args.collect_only:
        return
    raw = pd.read_pickle(path)
    result = {}
    for name, (mode, _, source) in MODES.items():
        with (WORK / f"{name}.pkl").open("rb") as f:
            models = pickle.load(f)
        table = prepare(raw, cases, source)
        left, right = pairs(table)
        fold_by_pair = table.fold.to_numpy()[left]
        selections = []
        for fold in range(6):
            mask = fold_by_pair == fold
            x, _ = representation(table, left[mask], right[mask], mode, source > 0)
            p = models[fold]["ranker"].predict_proba(x)[:, 1]
            picked = choose(table, left[mask], right[mask], p)
            picked = picked[picked.fold == fold].copy()
            picked["hw90"] = np.asarray(models[fold]["q90"])[np.digitize(picked.rate, EDGES)]
            selections.append(picked)
        selected = pd.concat(selections)
        assert len(selected) == 34
        by_level = {}
        for level, group in selected.groupby("tag"):
            e = (group.rate - group.ref).abs()
            ok = group.hw90 <= .5 * group.rate
            by_level[level] = {
                "n": len(group), "mae": float(e.mean()), "coverage90": float((e <= group.hw90).mean()),
                "width_accepted": int(ok.sum()), "width_accepted_error_gt10": int((ok & (e > 10)).sum()),
                "false_fast": {str(t): int(((decisions(group, np.full(len(group), t)) == "fast") & (group.ref < t)).sum())
                               for t in (40, 50, 60)},
            }
        result[name] = by_level
    OUT.write_text(json.dumps({"scope": "Matched Python ablation on the published 17-subject shake subset and seeds.",
                              "results": result}, indent=2) + "\n", encoding="utf-8")
    print(result, flush=True)


if __name__ == "__main__":
    main()
