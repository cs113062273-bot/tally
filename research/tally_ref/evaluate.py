"""Metrics shared by every experiment.

Two references are always reported:
  gt_ann - annotators' breath count (60 / mean inter-breath interval). Primary.
  gt_fft - the published AIR-400 reference (FFT of the label waveform).
Published aggregation: pooled MAE over clips within a fold, then mean over the 6 folds.
"""
from __future__ import annotations

import numpy as np
import pandas as pd


def fold_mae(df: pd.DataFrame, pred: str, ref: str) -> tuple[float, list[float]]:
    per = [float(np.mean(np.abs(g[pred] - g[ref]))) for _, g in df.groupby("fold")]
    return float(np.mean(per)), per


def summary(df: pd.DataFrame, pred: str = "pred", ref: str = "gt_ann") -> dict:
    e = df[pred] - df[ref]
    a = e.abs()
    m, per = fold_mae(df, pred, ref)
    out = dict(
        n=int(len(df)),
        mae_fold=m,
        mae_clip=float(a.mean()),
        rmse=float(np.sqrt((e ** 2).mean())),
        medae=float(a.median()),
        bias=float(e.mean()),
        loa=float(1.96 * e.std()),
        within2=float((a <= 2).mean()),
        within5=float((a <= 5).mean()),
        pearson=float(np.corrcoef(df[pred], df[ref])[0, 1]),
        folds=[round(x, 2) for x in per],
    )
    return out


def cluster_bootstrap_ci(df: pd.DataFrame, pred: str, ref: str, stat="mae", n_boot=2000, seed=0):
    """95% CI resampling subjects (clips within a subject are correlated)."""
    rng = np.random.default_rng(seed)
    subj = df.subject.unique()
    groups = {s: g for s, g in df.groupby("subject")}
    vals = []
    for _ in range(n_boot):
        pick = rng.choice(subj, size=len(subj), replace=True)
        d = pd.concat([groups[s] for s in pick])
        a = (d[pred] - d[ref]).abs()
        vals.append(a.mean() if stat == "mae" else (a <= 2).mean())
    return float(np.percentile(vals, 2.5)), float(np.percentile(vals, 97.5))


def fmt(s: dict) -> str:
    return ("MAE(fold) %.2f | MAE %.2f | RMSE %.2f | MedAE %.2f | bias %+.2f | LoA ±%.1f | "
            "≤2 %.0f%% | ≤5 %.0f%% | r %.2f | folds %s") % (
        s["mae_fold"], s["mae_clip"], s["rmse"], s["medae"], s["bias"], s["loa"],
        100 * s["within2"], 100 * s["within5"], s["pearson"], s["folds"])
