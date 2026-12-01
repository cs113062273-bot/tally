"""Capture-robustness study on real AIR-400 frames (deployed engine, leave-one-fold-out models).

Degradations are applied to the 10 Hz, 320 px grayscale frames (8-bit units, x in 0..255):
  dark L    : underexposure without enough gain: x' = round(L*x + n) / L, with n ~ N(0, 0.6^2 + 0.05*L*x)
              (read + shot noise in the dim image, then 8-bit quantisation; L = 0.25, 0.1, 0.04)
  noise s   : additive sensor noise N(0, s^2) per pixel and frame, then 8-bit rounding (s = 3, 8)
  shake a   : hand-held camera: per-frame translation = AR(1) drift + 1.7/1.3 Hz sway, RMS a px at 320 px
              (a = 0.5, 1.5, 4), sub-pixel warp with reflected borders
Each clip is also run clean. Reported: MAE, within 2, the difficulty scale (does the uncertainty rise with the damage?),
coverage of the fold's 90% range, and the share passing a gate hw90 <= 0.25 rr with the error of those.
usage: python -P research/scripts/exp_robust.py [models_dir] [workers] [out.csv]  -> results/runs/robust.csv
"""
import os
import zlib
import sys
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import deploy  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
CONDS = [("clean", 0), ("dark", 0.25), ("dark", 0.1), ("dark", 0.04), ("noise", 3), ("noise", 8),
         ("shake", 0.5), ("shake", 1.5), ("shake", 4)]
MODELS = os.path.join(RES, "fold_models_v5n")  # strictly nested fold models


def degrade(x, kind, v, rng):
    if kind == "clean":
        return x
    if kind == "dark":
        n = rng.standard_normal(x.shape).astype(np.float32) * np.sqrt(0.36 + 0.05 * v * x)
        return np.clip(np.round(v * x + n), 0, 255) / v
    if kind == "noise":
        return np.clip(np.round(x + v * rng.standard_normal(x.shape).astype(np.float32)), 0, 255)
    T, H, W = x.shape
    t = np.arange(T) / 10.0
    dx, dy = np.zeros(T), np.zeros(T)
    for k in range(1, T):
        dx[k] = 0.95 * dx[k - 1] + rng.standard_normal()
        dy[k] = 0.95 * dy[k - 1] + rng.standard_normal()
    dx = dx / (dx.std() + 1e-9) + np.sin(2 * np.pi * 1.7 * t + rng.uniform(0, 6))
    dy = dy / (dy.std() + 1e-9) + np.sin(2 * np.pi * 1.3 * t + rng.uniform(0, 6))
    s = v / np.sqrt(np.mean(dx ** 2 + dy ** 2))
    out = np.empty_like(x)
    for k in range(T):
        M = np.float32([[1, 0, s * dx[k]], [0, 1, s * dy[k]]])
        out[k] = cv2.warpAffine(x[k], M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
    return out


def work(args):
    key, fold, ref, mdir = args
    m = deploy.load_models(os.path.join(mdir, f"models_fold{fold}.json"))
    x0 = np.load(os.path.join(CACHE, "g320", key + ".npy")).astype(np.float32) / 257.0
    rows = []
    for i, (kind, v) in enumerate(CONDS):
        rng = np.random.default_rng(zlib.crc32(f"{key}:{i}".encode()))  # reproducible across runs
        r = deploy.predict(degrade(x0, kind, v, rng).astype(np.float32), m)
        rows.append(dict(key=key, fold=fold, ref=ref, cond=f"{kind}{v:g}" if kind != "clean" else "clean",
                         rr=r["rr"], hw90=r["hw"]["90"], scale=r["scale"]))
    return rows


def main(mdir=MODELS, workers=6, out="robust.csv"):
    clips = pd.read_csv(os.path.join(RES, "engine_eval_v5_all.csv"))
    clips = clips[clips.scale == 1][["key", "fold", "ref", "subject"]]
    tasks = [(r.key, int(r.fold), float(r.ref), mdir) for r in clips.itertuples()]
    rows = []
    with ProcessPoolExecutor(int(workers)) as ex:
        for i, o in enumerate(ex.map(work, tasks, chunksize=2)):
            rows += o
            if i % 40 == 0:
                print(i, flush=True)
    d = pd.DataFrame(rows).merge(clips[["key", "subject"]], on="key")
    d.to_csv(os.path.join(RES, "runs", out), index=False)
    d["ae"] = (d.rr - d.ref).abs()
    d["ok"] = d.hw90 <= 0.25 * d.rr
    print(d.groupby("cond", sort=False).apply(lambda g: pd.Series(dict(
        mae=g.ae.mean(), within2=(g.ae <= 2).mean(), accepted=g.ok.mean(), mae_acc=g.ae[g.ok].mean(),
        scale_med=g.scale.median(), cov90=(g.ae <= g.hw90).mean()))).round(3))


if __name__ == "__main__":
    main(*sys.argv[1:])
