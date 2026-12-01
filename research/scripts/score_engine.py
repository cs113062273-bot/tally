"""Score the shipped TS engine (leave-one-fold-out models) on all clips.
usage: python research/scripts/score_engine.py"""
import glob
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref.evaluate import summary, fmt  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
clips = pd.read_csv(os.path.join(RES, "clips.csv"))
pred = pd.concat([pd.read_csv(f) for f in sorted(glob.glob(os.path.join(RES, "engine_eval", "pred_*.csv")))])
d = clips.merge(pred, on="key")
d["consensus"] = (d.gt_ann - d.gt_fft).abs() <= 2
out = {"n": len(d), "median_ms": float(d.ms.median())}
for name, sub, ref in [("all_ann", d, "gt_ann"), ("consensus_ann", d[d.consensus], "gt_ann"), ("all_fft", d, "gt_fft")]:
    s = summary(sub, "rr", ref)
    out[name] = s
    print(name, fmt(s))
err = (d.rr - d.gt_ann).abs()
cov = {L: float((err <= d["hw" + L]).mean()) for L in ["80", "90", "95"]}
subj = d.assign(c=err <= d.hw90).groupby("subject").c.mean()
ok = d.decision == "ok"
out["coverage"] = cov
out["subject_cov90_min"] = float(subj.min())
out["hw90_median"] = float(d.hw90.median())
out["accept_rate"] = float(ok.mean())
out["accepted"] = summary(d[ok], "rr", "gt_ann")
print("coverage", cov, "subj min", subj.min(), "hw90 med", d.hw90.median())
print("accepted", ok.mean(), fmt(out["accepted"]))
json.dump(out, open(os.path.join(RES, "engine_eval.json"), "w"), indent=1, default=float)
