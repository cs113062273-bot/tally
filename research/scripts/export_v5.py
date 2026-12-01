"""Export the v5 estimator (rate-augmented block model + octave arbiter) for the browser engine.

block model : consensus clips x all time scales (0.6, 1, 1.5, 2), band 0.12-1.5 Hz
arbiter     : 3-class HGB on the out-of-fold octave features of the rate study (rate_b15_aug_oct.csv)
difficulty  : on the out-of-fold arbitrated errors (rate_b15_aug_oct_arb.csv), features QUALITY + arbiter
conformal   : cross-fitted quantiles, exactly as exp_octave.py
usage: python research/scripts/export_v5.py            -> web/src/engine/models.json
       python research/scripts/export_v5.py --folds    -> results/fold_models_v5/models_fold{k}.json
"""
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
from exp_octave import arb_features, clf  # noqa: E402
from exp_rate import SCALES, block_rows, cq, reg  # noqa: E402
from tally_ref import decide as D  # noqa: E402
from tally_ref.core import Params  # noqa: E402
from tally_ref.deploy import ARB_FEATS, DIFF_V5, export_hgb, export_hgb_multi  # noqa: E402
from tally_ref.octave import TAGS  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
OUT = os.path.join(HERE, "..", "..", "web", "src", "engine", "models.json")
RUN = os.path.join(RES, "runs", "rate_b15_aug_oct.csv")


def tables():
    d = pd.read_csv(RUN)
    trn = d[d.consensus]
    with ProcessPoolExecutor(int(os.environ.get("TALLY_WORKERS", "4"))) as ex:
        tabs = list(ex.map(block_rows, [(r.key, "b15", r.scale, r.ref) for r in trn.itertuples()], chunksize=4))
    for t, f in zip(tabs, trn.fold.values):
        t["fold"] = f
    return pd.concat(tabs, ignore_index=True)


def arb_labels(d):
    R = np.stack([d[f"{t}_rc"].where(np.isfinite(d[f"{t}_rc"]), c * d.rr_peak).values for t, c in TAGS.items()], 1)
    rel = np.abs(R - d.ref.values[:, None]) / d.ref.values[:, None]
    for j, t in enumerate(TAGS):
        rel[d[f"{t}_valid"].values == 0, j] = np.inf
    return rel.argmin(1)


def fit_set(B, d, a, exclude=None):
    """Models fitted without fold `exclude` (None = all data)."""
    keep_b = B.fold != exclude if exclude is not None else np.ones(len(B), bool)
    keep_d = d.fold != exclude if exclude is not None else np.ones(len(d), bool)
    bm = D.hgb().fit(B[keep_b][D.BLOCK_USE], B[keep_b].y)
    X = arb_features(d)
    assert list(X.columns) == ARB_FEATS
    am = clf().fit(X[keep_d], arb_labels(d)[keep_d])
    folds = sorted(a.fold.unique())
    scores = []
    for j in folds:
        if j == exclude:
            continue
        fit = a[(a.fold != j) & ((a.fold != exclude) if exclude is not None else True)]
        m = reg().fit(fit[DIFF_V5], fit.t)
        aj = a[a.fold == j]
        scores.append(aj.err.values / np.exp(m.predict(aj[DIFF_V5])))
    scores = np.concatenate(scores)
    ka = a.fold != exclude if exclude is not None else np.ones(len(a), bool)
    dm = reg().fit(a[ka][DIFF_V5], a[ka].t)
    p = Params()
    return dict(
        version="tally-5",
        params=dict(cell=p.cell, bcells=p.bcells, blur=p.blur, seg=p.seg, hop=p.hop, band=list(p.band),
                    nfft=p.nfft, topk=p.topk, reg=p.reg, edge=p.edge, jump_z=p.jump_z, imp_max=p.imp_max,
                    pool=p.pool, fs=10.0),
        block=dict(features=D.BLOCK_USE, **export_hgb(bm)),
        arbiter=dict(features=ARB_FEATS, **export_hgb_multi(am)),
        difficulty=dict(features=DIFF_V5, **export_hgb(dm)),
        conformal={"80": cq(scores, 0.2), "90": cq(scores, 0.1), "95": cq(scores, 0.05)},
        abstain_hw90=4.0,
    )


def main():
    folds_mode = len(sys.argv) > 1 and sys.argv[1] == "--folds"
    B = tables()
    d = pd.read_csv(RUN)
    a = pd.read_csv(RUN.replace(".csv", "_arb.csv"))
    print("block rows", len(B), "scales", SCALES, flush=True)
    if folds_mode:
        out = os.path.join(RES, "fold_models_v5")
        os.makedirs(out, exist_ok=True)
        for k in sorted(d.fold.unique()):
            m = fit_set(B, d, a, exclude=k)
            json.dump(m, open(os.path.join(out, f"models_fold{k}.json"), "w"), separators=(",", ":"))
            print("fold", k, m["conformal"], flush=True)
    else:
        m = fit_set(B, d, a)
        json.dump(m, open(OUT, "w"), separators=(",", ":"))
        card = dict(version=m["version"], block_rows=int(len(B)), arbiter_rows=int(len(d)),
                    conformal=m["conformal"], size_kb=round(os.path.getsize(OUT) / 1024, 1))
        json.dump(card, open(os.path.join(RES, "models_card.json"), "w"), indent=1)
        print(card)


if __name__ == "__main__":
    main()
