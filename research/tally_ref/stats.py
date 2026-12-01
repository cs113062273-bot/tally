"""One statistical convention for every number Tally reports.

Primary accuracy metric : MAE pooled over clips ("mae"), breaths/min.
CI                      : 95% percentile interval of the SAME statistic under a subject-cluster bootstrap
                          (resample subjects with replacement, keep all their clips; 4000 draws, seed 0).
Secondary               : MAE averaged over the six published folds ("mae_fold"), for comparability with
                          the AIR-400 paper, which aggregates that way. Never mixed with the pooled CI.
Paired comparison       : delta = MAE(a) - MAE(b) on the same clips; subject-cluster bootstrap CI and a
                          two-sided bootstrap p-value; plus Wilcoxon signed-rank on per-subject mean |error|.
Proportions             : sensitivity / specificity / coverage with subject-cluster bootstrap CIs.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from scipy.stats import wilcoxon

N_BOOT = 4000


def _groups(df: pd.DataFrame, by: str = "subject"):
    keys = df[by].unique()
    idx = {k: np.flatnonzero(df[by].values == k) for k in keys}
    return keys, idx


def cluster_boot(df: pd.DataFrame, stat, n_boot: int = N_BOOT, seed: int = 0, by: str = "subject") -> np.ndarray:
    rng = np.random.default_rng(seed)
    keys, idx = _groups(df, by)
    out = np.empty(n_boot)
    for b in range(n_boot):
        pick = rng.choice(len(keys), size=len(keys), replace=True)
        rows = np.concatenate([idx[keys[i]] for i in pick])
        out[b] = stat(df.iloc[rows])
    return out


def ci(v: np.ndarray) -> list[float]:
    v = v[np.isfinite(v)]
    return [float(np.percentile(v, 2.5)), float(np.percentile(v, 97.5))]


def accuracy(df: pd.DataFrame, pred: str = "rr", ref: str = "ref", fold: str = "fold") -> dict:
    e = df[pred] - df[ref]
    a = e.abs()
    mae = lambda x: float(np.mean(np.abs(x[pred] - x[ref])))  # noqa: E731
    return dict(
        n=int(len(df)), n_subjects=int(df.subject.nunique()),
        mae=float(a.mean()), mae_ci=ci(cluster_boot(df, mae)),
        mae_fold=float(np.mean([np.mean(np.abs(g[pred] - g[ref])) for _, g in df.groupby(fold)])) if fold in df else None,
        medae=float(a.median()), rmse=float(np.sqrt((e ** 2).mean())), bias=float(e.mean()),
        loa=float(1.96 * e.std()), within2=float((a <= 2).mean()), within5=float((a <= 5).mean()),
        within2_ci=ci(cluster_boot(df, lambda x: float((np.abs(x[pred] - x[ref]) <= 2).mean()))),
    )


def paired(df: pd.DataFrame, a: str, b: str, ref: str = "ref") -> dict:
    """MAE(a) - MAE(b) on identical clips. Negative favours a."""
    d = lambda x: float(np.mean(np.abs(x[a] - x[ref])) - np.mean(np.abs(x[b] - x[ref])))  # noqa: E731
    boot = cluster_boot(df, d)
    delta = d(df)
    p_boot = float(min(1.0, 2 * min((boot >= 0).mean(), (boot <= 0).mean())))
    per = df.assign(ea=(df[a] - df[ref]).abs(), eb=(df[b] - df[ref]).abs()).groupby("subject")[["ea", "eb"]].mean()
    w = wilcoxon(per.ea, per.eb) if len(per) > 5 and (per.ea != per.eb).any() else None
    return dict(delta=delta, delta_ci=ci(boot), p_boot=p_boot,
                wilcoxon_p=float(w.pvalue) if w is not None else None, n_subjects=int(len(per)),
                subjects_a_better=int((per.ea < per.eb).sum()))


def proportion(df: pd.DataFrame, mask_num, mask_den) -> dict:
    """Clustered proportion num/den where both are boolean column functions of a frame."""
    f = lambda x: float(mask_num(x).sum() / max(mask_den(x).sum(), 1))  # noqa: E731
    return dict(value=f(df), ci=ci(cluster_boot(df, f)), num=int(mask_num(df).sum()), den=int(mask_den(df).sum()))
