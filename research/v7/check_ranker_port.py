"""Verify real fitted context/full rankers and ordered probabilities across Python and TypeScript."""

import json
from pathlib import Path
import pickle
import subprocess
import sys
import tempfile

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ranker_ablation import WORK, ROOT, prepare, representation, pairs
from harness import rows
from tally_ref.deploy import export_hgb

MODES = (("context_binary", "context", 0), ("full_absolute", "full", 0),
         ("full_deformation_clinical", "full", 2))


def main():
    raw = pd.read_pickle(WORK / "candidates.pkl")
    metadata = rows("v7u")
    fixtures = []
    for label, mode, source in MODES:
        with (WORK / f"{label}.pkl").open("rb") as file:
            models = pickle.load(file)
        for fold, model in enumerate(models):
            chosen = metadata[metadata.fold.eq(fold)].groupby("domain", sort=True).head(1)
            base = raw.merge(chosen[["key", "tag"]], on=["key", "tag"])
            c = prepare(base, chosen, source)
            for _, clip in c.groupby("gid"):
                clip = clip.reset_index(drop=True)
                i, j = pairs(clip)
                X, feats = representation(clip, i, j, mode, source > 0)
                prob = model["ranker"].predict_proba(X)[:, 1]
                p = np.bincount(i, weights=prob, minlength=len(clip)) / np.maximum(np.bincount(i, minlength=len(clip)), 1)
                keys = {name.split(":")[-1] for name in feats}
                records = clip[sorted(keys)].replace([np.inf, -np.inf], np.nan).astype(object)
                records = records.where(pd.notnull(records), None).to_dict("records")
                fixtures.append({"mode": label, "key": clip.key.iloc[0], "hypotheses": records,
                                 "model": {"features": feats, **export_hgb(model["ranker"])},
                                 "scores": p.tolist()})
    with tempfile.TemporaryDirectory(prefix="tally-rank-port-") as work:
        fixture = Path(work) / "cases.json"
        fixture.write_text(json.dumps(fixtures, allow_nan=False), encoding="utf-8")
        outcome = subprocess.check_output(["node", "node_modules/tsx/dist/cli.mjs",
                                           "scripts/check_ranker_probabilities.ts", str(fixture)],
                                          cwd=ROOT / "web", text=True)
    out = ROOT / "results/v7/ranker_port.json"
    out.write_text(outcome.rstrip() + "\n", encoding="utf-8")
    print(outcome.strip())


if __name__ == "__main__":
    main()
