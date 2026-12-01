"""Reference baselines on the same clips/folds.

constant      : training-fold mean of the reference (what a model learns with no signal)
frame_mean    : whole-frame mean intensity -> band-pass -> FFT peak
frame_flow    : whole-frame Farneback vertical flow (OpenCV) -> FFT peak
Writes results/runs/baseline_*.csv
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import cv2
import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import core  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402
from tally_ref.evaluate import fmt, summary  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
P = core.Params()


def peak_rr(x):
    x = core.bandpass(x - x.mean(), P.band)
    f, S = core.spectra(x[:, None], P)
    m = (f >= P.band[0]) & (f <= P.band[1])
    return float(f[m][np.argmax(S[m, 0])] * 60)


def work(key):
    fr = np.load(os.path.join(CACHE, "g320", key + ".npy"))
    fr = (fr / 257).round().astype(np.uint8)
    mean_sig = fr.reshape(len(fr), -1).mean(1).astype(float)
    vy = [0.0]
    for t in range(1, len(fr)):
        fl = cv2.calcOpticalFlowFarneback(fr[t - 1], fr[t], None, 0.5, 3, 15, 3, 5, 1.2, 0)
        vy.append(float(np.mean(fl[..., 1])))
    return dict(key=key, frame_mean=peak_rr(mean_sig), frame_flow=peak_rr(np.cumsum(vy)))


def main():
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    with ProcessPoolExecutor(max_workers=14) as ex:
        rows = list(ex.map(work, clips.key, chunksize=2))
    df = clips.merge(pd.DataFrame(rows), on="key")
    for ref in ("gt_ann", "gt_fft"):
        const = np.zeros(len(df))
        for k in df.fold.unique():
            const[df.fold.values == k] = df.loc[df.fold != k, ref].mean()
        df[f"constant_{ref}"] = const
    os.makedirs(os.path.join(RES, "runs"), exist_ok=True)
    df.to_csv(os.path.join(RES, "runs", "baselines.csv"), index=False)
    for ref in ("gt_ann", "gt_fft"):
        print(f"== reference {ref}")
        for m in (f"constant_{ref}", "frame_mean", "frame_flow"):
            print(f"  {m:18s} " + fmt(summary(df, m, ref)))


if __name__ == "__main__":
    main()
