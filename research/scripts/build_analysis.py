"""Run the expensive analysis stage for every clip and cache it (<cache>/ana/<key>.npz)."""
import argparse
import ast
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import pipeline  # noqa: E402
from tally_ref.augment import time_scale  # noqa: E402
from tally_ref.core import Params  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")


def work(args):
    key, params, tag, scale, src = args
    dst = os.path.join(CACHE, f"ana_{tag}", key + ".npz")
    if os.path.exists(dst):
        return key
    frames = np.load(os.path.join(CACHE, src, key + ".npy"))
    if scale != 1.0:
        frames = time_scale(frames, scale, max_len=len(frames))
    a = pipeline.analyze(frames, Params(**params))
    pipeline.save(a, dst)
    return key


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default="base")
    ap.add_argument("--param", action="append", default=[])
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--scale", type=float, default=1.0, help="time-scale factor (rate augmentation)")
    ap.add_argument("--src", default="g320", help="frame cache folder under data/cache (vep320 for VEP)")
    ap.add_argument("--keys", default=None, help="text file with one key per line (default: AIR clips.csv)")
    a = ap.parse_args()
    params = {kv.split("=", 1)[0]: ast.literal_eval(kv.split("=", 1)[1]) for kv in a.param}
    os.makedirs(os.path.join(CACHE, f"ana_{a.tag}"), exist_ok=True)
    keys = (open(a.keys).read().split() if a.keys else pd.read_csv(os.path.join(RES, "clips.csv")).key)
    with ProcessPoolExecutor(max_workers=a.workers) as ex:
        for i, k in enumerate(ex.map(work, [(k, params, a.tag, a.scale, a.src) for k in keys], chunksize=2)):
            if i % 50 == 0:
                print(i, k, flush=True)
    print("done", a.tag, params, a.scale)


if __name__ == "__main__":
    main()
