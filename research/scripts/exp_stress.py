"""Stress tests of the deployed estimator (leave-one-fold-out models, Python deploy == TS engine).

  scale s : time-compress the clip by s (frames resampled at t*s, linear blend) -> breathing s x faster.
            Covers the WHO IMCI fast-breathing thresholds (40/50/60 per min) that AIR-400 rarely reaches.
  dur d   : first d seconds only (measurement-duration trade-off).
Reference: annotated breath times mapped into the same window (60 / mean inter-breath interval).
usage: python research/scripts/exp_stress.py  -> results/runs/stress.csv
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import deploy  # noqa: E402
from tally_ref.data import CACHE, list_clips, load_label  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
CONDS = [("scale", 1.5), ("scale", 2.0), ("dur", 15), ("dur", 30), ("dur", 45)]


def resample(frames, s):
    n = len(frames)
    t = np.arange(0, (n - 1) / s + 1e-9, 1.0) * s  # source frame positions
    i0 = np.floor(t).astype(int)
    i1 = np.minimum(i0 + 1, n - 1)
    a = (t - i0)[:, None, None]
    f = frames.astype(np.float32)
    return ((1 - a) * f[i0] + a * f[i1]).astype(np.float32) / 257.0  # same scale as to_float(uint16)


def ref_rate(bt):
    return float(60.0 / np.mean(np.diff(bt))) if len(bt) >= 3 else np.nan


def work(args):
    key, fold, bt = args
    m = deploy.load_models(os.path.join(RES, "fold_models", f"models_fold{fold}.json"))
    fr = np.load(os.path.join(CACHE, "g320", key + ".npy"))
    T = len(fr) / 10.0
    out = []
    for kind, v in CONDS:
        if kind == "scale":
            x = resample(fr, v)
            b = bt[bt <= (len(fr) - 1) / 10.0] / v
        else:
            x = fr[: int(v * 10)]
            b = bt[bt < v]
        r = deploy.predict(x, m)
        out.append(dict(key=key, fold=fold, cond=f"{kind}{v:g}", dur=len(x) / 10.0, gt=ref_rate(b),
                        rr=r["rr"], rr_peak=r["rr_peak"], rr_count=r["rr_count"], hw80=r["hw"]["80"],
                        hw90=r["hw"]["90"], hw95=r["hw"]["95"], **r["q"]))
    return out


if __name__ == "__main__":
    clips = pd.read_csv(os.path.join(RES, "clips.csv")).set_index("key")
    tasks = []
    for c in list_clips():
        if c.key not in clips.index:
            continue
        _, imp = load_label(c)
        fs = round(c.fps) if c.fps > 0 else 30
        tasks.append((c.key, int(clips.loc[c.key, "fold"]), np.flatnonzero(imp > 0.5) / fs))
    rows = []
    with ProcessPoolExecutor(12) as ex:
        for i, o in enumerate(ex.map(work, tasks, chunksize=2)):
            rows += o
            if i % 20 == 0:
                print(i, flush=True)
    pd.DataFrame(rows).to_csv(os.path.join(RES, "runs", "stress.csv"), index=False)
    print("done")
