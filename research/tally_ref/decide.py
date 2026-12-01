"""Decision layer: learned block reliability + learned candidate arbitration.

Both models see only scale-free descriptors (no absolute breathing rate, no image
position), so they cannot learn this dataset's typical rates or camera geometry.
"""
from __future__ import annotations

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier

from . import core, pipeline

FN = pipeline.FEAT_NAMES
BLOCK_USE = ["prom", "prom_pool", "imp", "logamp_rel", "ch_u", "ch_v", "ch_i", "nb_agree", "harm_ratio",
             "sub_ratio", "rank_pool"]
CAND_USE = ["rel_height", "rank", "h2", "h05", "support", "support_rank", "count_agree", "ratio_top",
            "is_count", "cons_sharp", "wmax", "n_strong"]


def block_frame(a: pipeline.Analysis) -> pd.DataFrame:
    F = pd.DataFrame(a.feats, columns=FN)
    F["logamp_rel"] = F.logamp - F.logamp.median()
    return F


def hgb(seed=0, **kw):
    p = dict(max_iter=200, learning_rate=0.05, max_leaf_nodes=15, l2_regularization=1.0, random_state=seed)
    p.update(kw)
    return HistGradientBoostingClassifier(**p)


def candidates(a: pipeline.Analysis, w: np.ndarray, topk: int = 32, pooled: bool = True):
    """Return (consensus, order, weights, DataFrame of candidate rates with features, waveform, peaks)."""
    cons, order, ww = pipeline.consensus(a, w, topk, pooled)
    ci = np.where(a.inner, cons, 0)
    top = float(ci.max()) + 1e-12
    mean = float(ci[a.inner].mean()) + 1e-12
    # local maxima of the consensus
    lm = np.flatnonzero((ci[1:-1] > ci[:-2]) & (ci[1:-1] >= ci[2:])) + 1
    lm = lm[np.argsort(-ci[lm], kind="stable")[:5]]
    fb = a.fb
    f_top = core.interp_peak(fb, ci, int(np.argmax(ci)))
    rr_top = f_top * 60
    wave = pipeline.fused_wave(a, order, ww, rr_top)
    rc, pk = pipeline.count_rate(wave, rr_top)
    # block peak support among the 64 most reliable signals
    o64 = np.argsort(-w, kind="stable")[:64]
    bp = a.feats[o64, FN.index("peak_hz")]
    bw = np.maximum(w[o64], 0) + 1e-12

    def val(f):
        return float(np.interp(f, fb, cons, left=0, right=0))

    rows = []
    cand_f = [core.interp_peak(fb, ci, int(k)) for k in lm]
    if np.isfinite(rc):
        cand_f.append(rc / 60)
    for i, f in enumerate(cand_f):
        h = val(f)
        sup = float(bw[np.abs(bp - f) < 0.03].sum() / bw.sum())
        rows.append(dict(f=f, rel_height=h / top, rank=i if i < len(lm) else -1, h2=val(2 * f) / (h + 1e-12),
                         h05=val(0.5 * f) / (h + 1e-12), support=sup,
                         count_agree=abs(f * 60 - rc) / (f * 60) if np.isfinite(rc) else 1.0,
                         ratio_top=f / f_top, is_count=int(i >= len(lm)), cons_sharp=top / mean,
                         wmax=float(ww.max()), n_strong=float((w > 0.5).sum())))
    C = pd.DataFrame(rows)
    if len(C):
        C["support_rank"] = C.support.rank(ascending=False)
    return cons, order, ww, C, wave, pk, rr_top, rc
