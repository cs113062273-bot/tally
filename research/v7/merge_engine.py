"""Validate and merge completed TS shards, including shards without a final newline.

No inference is repeated. Run after eval_v7.sh completes (or with --partial while
the remaining scales run). Keys/folds come from the canonical development table.
"""
import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

RES = Path(__file__).resolve().parents[2] / "results"
OUT = RES / "engine_eval_v7"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--partial", action="store_true")
    args = ap.parse_args()
    meta = pd.read_csv(RES / "v7/outer_nested_v7u.csv")
    report = {"source": "raw TS shards; no inference repeated", "sets": {}}
    for name, domain, speed in [("vepdev", "vep", 1), *[(f"air_s{s:g}", "air", s) for s in (1, .6, 1.5, 2)]]:
        expected = meta[(meta.domain == domain) & (meta.scale == speed)]
        files = sorted(OUT.glob(f"{name}_p*.csv"))
        keyfiles = sorted(OUT.glob(f"{name}_k[0-9]*.txt"))
        if not files and args.partial:
            continue
        assert files and len(files) == len(keyfiles), (name, "incomplete shards")
        rows = []
        sources = []
        for f in files:
            keys = pd.read_csv(OUT / f.name.replace("_p", "_k").replace(".csv", ".txt"), header=None, names=["key", "fold"])
            d = pd.read_csv(f)
            assert d.columns.tolist() == pd.read_csv(files[0], nrows=0).columns.tolist()
            assert not d.key.duplicated().any(), (f, "duplicates")
            assert set(d.key) == set(keys.key), (f, "missing/unexpected keys")
            check = keys.merge(expected[["key", "fold"]], on="key", validate="one_to_one")
            assert len(check) == len(keys) and (check.fold_x == check.fold_y).all(), (f, "fold mapping")
            assert (d.tscale == speed).all(), (f, "wrong speed")
            required = ["rr", "hw80", "hw90", "hw95", "scale", "h40", "h50", "h60", "sel_p", "sel_margin", "cam"]
            assert np.isfinite(d[required].to_numpy()).all(), (f, "nonfinite")
            assert (d.rr > 0).all() and (d.hw90 >= 0).all()
            assert d.decision.isin(["ok", "recount"]).all()
            # Reject stale outputs from an earlier engine/model build.
            dependencies = [RES / "fold_models_v7" / f"models_fold{k}.json" for k in keys.fold.unique()]
            dependencies += list((RES.parent / "web/src/engine").glob("*.ts"))
            assert f.stat().st_mtime >= max(p.stat().st_mtime for p in dependencies), (f, "stale engine/model")
            sources.append({"file": f.name, "rows": len(d)})
            rows.append(d)
        d = pd.concat(rows, ignore_index=True)
        assert len(d) == len(expected) and set(d.key) == set(expected.key) and not d.key.duplicated().any(), name
        d.to_csv(OUT / f"{name}.csv", index=False)
        report["sets"][name] = {"n": len(d), "missing": 0, "duplicates": 0, "stale": 0, "fold_mapping": "PASS", "shards": sources}
        print(name, len(d), "PASS", flush=True)
    report["complete"] = len(report["sets"]) == 5
    (OUT / "integrity.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
