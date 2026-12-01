"""Index every available AIR clip with its reference RR and published CV fold.

Writes results/clips.csv. Run: python research/scripts/build_index.py
"""
import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from tally_ref.data import (air400_fft_rr, annotation_rr, chunked_len, list_clips,  # noqa: E402
                            load_label, published_folds)

OUT = os.path.join(os.path.dirname(__file__), "..", "..", "results", "clips.csv")


def main():
    folds = published_folds()
    fold_of = {s: i for i, f in enumerate(folds) for s in f}
    rows = []
    for c in list_clips():
        resp, imp = load_label(c)
        fs = round(c.fps) if c.fps > 0 else 30
        n = chunked_len(len(resp))
        rows.append(dict(
            key=c.key, dataset=c.dataset, subject=c.subject, fold=fold_of[c.subject],
            fps=c.fps, n_label=len(resp), n_eval=n,
            gt_fft=air400_fft_rr(resp[:n], fs),
            gt_ann=annotation_rr(imp, fs),
            n_breaths=int((imp > 0.5).sum()),
        ))
    df = pd.DataFrame(rows)
    df.to_csv(OUT, index=False)
    print(df.groupby(["dataset", "subject"]).agg(n=("key", "size"), fps=("fps", "median"),
                                                 gt=("gt_fft", "mean"), fold=("fold", "first")))
    print("folds:", folds)
    print("clips:", len(df), " gt_fft mean/sd", df.gt_fft.mean().round(2), df.gt_fft.std().round(2))
    d = (df.gt_fft - df.gt_ann).abs()
    print("|gt_fft - gt_ann|: median %.2f, mean %.2f, >2 bpm: %d" % (d.median(), d.mean(), (d > 2).sum()))
    print("gt_ann < 18 bpm:", (df.gt_ann < 18).sum())


if __name__ == "__main__":
    main()
