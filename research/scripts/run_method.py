"""Run the reference pipeline on every cached clip and score it.

python research/scripts/run_method.py --name v0 [--param key=value ...] [--limit N]
Writes results/runs/<name>.csv (per-clip predictions + candidates + features).
"""
import argparse
import ast
import os
import sys
import time
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import core  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402
from tally_ref.evaluate import fmt, summary  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")


def work(args):
    key, params = args
    frames = np.load(os.path.join(CACHE, "g320", key + ".npy"))
    t0 = time.perf_counter()
    r = core.estimate(frames, core.Params(**params))
    dt = time.perf_counter() - t0
    row = dict(key=key, pred=r.rr, sec=dt, **{f"c_{k}": v for k, v in r.candidates.items()},
               **{f"f_{k}": v for k, v in r.feats.items()})
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    ap.add_argument("--param", action="append", default=[])
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--workers", type=int, default=14)
    a = ap.parse_args()
    params = {}
    for kv in a.param:
        k, v = kv.split("=", 1)
        params[k] = ast.literal_eval(v)
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    if a.limit:
        clips = clips.groupby("subject").head(max(1, a.limit // 17))
    jobs = [(k, params) for k in clips.key]
    with ProcessPoolExecutor(max_workers=a.workers) as ex:
        rows = list(ex.map(work, jobs, chunksize=2))
    df = clips.merge(pd.DataFrame(rows), on="key")
    os.makedirs(os.path.join(RES, "runs"), exist_ok=True)
    df.to_csv(os.path.join(RES, "runs", f"{a.name}.csv"), index=False)
    print(f"[{a.name}] params={params}  n={len(df)}  sec/clip={df.sec.mean():.2f}")
    for ref in ("gt_ann", "gt_fft"):
        print(f"  vs {ref}: " + fmt(summary(df, "pred", ref)))
    if "c_count" in df:
        d = df.dropna(subset=["c_count"])
        print(f"  count-only vs gt_ann (n={len(d)}): " + fmt(summary(d, "c_count", "gt_ann")))


if __name__ == "__main__":
    main()
