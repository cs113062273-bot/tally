"""Strictly nested evaluation of the v5 stack (no indirect leakage between stacked models).

For outer test fold k, every component is fitted with no influence from fold k's labels:
  block model      : folds != k                                   (exactly as before)
  arbiter features : for each inner fold j != k, a block model fitted on folds not in {k, j} scores fold j
  arbiter          : fitted on those inner out-of-fold rows
  difficulty, q    : cross-fitted on the inner rows (for each j != k: fit on folds not in {k, j}, score j)
Outer test rows (fold k) come from the block model fitted on folds != k (results/runs/rate_b15_aug_oct.csv).
Writes results/fold_models_v5n/models_fold{k}.json (for the TypeScript engine) and results/runs/nested_v5.csv.
usage: python research/scripts/exp_nested.py
"""
import json
import os
import pickle
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
from exp_octave import arb_features, clf  # noqa: E402
from exp_rate import cq, predict_rows, reg, report  # noqa: E402
from export_v5 import arb_labels, tables  # noqa: E402
from tally_ref import decide as D  # noqa: E402
from tally_ref.core import Params  # noqa: E402
from tally_ref.deploy import ARB_FEATS, DIFF_V5, export_hgb, export_hgb_multi  # noqa: E402
from tally_ref.octave import TAGS  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
RUN = os.path.join(RES, "runs", "rate_b15_aug_oct.csv")
OUT = os.path.join(RES, "fold_models_v5n")
INNER = os.path.join(RES, "runs", "nested_inner_rows.csv")


def arbitrate_rows(d, am):
    X = arb_features(d)
    P = np.zeros((len(d), 3))
    P[:, am.classes_] = am.predict_proba(X)
    for j, t in enumerate(TAGS):
        P[d[f"{t}_valid"].values == 0, j] = 0
    ch = P.argmax(1)
    R = np.stack([d[f"{t}_rc"].where(np.isfinite(d[f"{t}_rc"]), c * d.rr_peak).values for t, c in TAGS.items()], 1)
    d = d.copy()
    d["rr"] = R[np.arange(len(d)), ch]
    d["arb_p"] = P.max(1)
    d["arb_switch"] = (ch != 1).astype(int)
    d["err"] = (d.rr - d.ref).abs()
    d["t"] = np.log(d.err + 0.5)
    return d


def main():
    d = pd.read_csv(RUN)
    folds = sorted(d.fold.unique())
    B = tables()
    os.makedirs(OUT, exist_ok=True)
    # ---- inner out-of-fold rows: (outer k, inner j) -> block model on folds not in {k, j} scores fold j
    if os.path.exists(INNER):
        inner = pd.read_csv(INNER)
    else:
        parts = []
        for k in folds:
            for j in folds:
                if j == k:
                    continue
                keep = ~B.fold.isin([k, j])
                bm = D.hgb().fit(B[keep][D.BLOCK_USE], B[keep].y)
                blob = pickle.dumps(bm)
                te = d[d.fold == j][["key", "subject", "fold", "consensus", "scale", "ref"]]
                with ProcessPoolExecutor(int(os.environ.get("TALLY_WORKERS", "4"))) as ex:
                    out = list(ex.map(predict_rows, [(r.key, "b15", r.scale, blob) for r in te.itertuples()], chunksize=4))
                p = pd.concat([te.reset_index(drop=True), pd.DataFrame(out)], axis=1)
                p["outer"] = k
                parts.append(p)
                print("inner", k, j, flush=True)
        inner = pd.concat(parts, ignore_index=True)
        inner.to_csv(INNER, index=False)
    # ---- per outer fold: arbiter, difficulty, conformal from inner rows only; apply to outer test rows
    tests = []
    p = Params()
    for k in folds:
        I = inner[inner.outer == k].reset_index(drop=True)
        am = clf().fit(arb_features(I), arb_labels(I))
        I = arbitrate_rows(I, am)
        scores = []
        for j in folds:
            if j == k:
                continue
            fit = I[I.fold != j]
            m = reg().fit(fit[DIFF_V5], fit.t)
            Ij = I[I.fold == j]
            scores.append(Ij.err.values / np.exp(m.predict(Ij[DIFF_V5])))
        scores = np.concatenate(scores)
        dm = reg().fit(I[DIFF_V5], I.t)
        q = {"80": cq(scores, 0.2), "90": cq(scores, 0.1), "95": cq(scores, 0.05)}
        te = arbitrate_rows(d[d.fold == k].reset_index(drop=True), am)
        sc = np.exp(dm.predict(te[DIFF_V5]))
        for L in q:
            te[f"hw{L}"] = q[L] * sc
        tests.append(te)
        bm = D.hgb().fit(B[B.fold != k][D.BLOCK_USE], B[B.fold != k].y)
        models = dict(
            version="tally-5n", params=dict(cell=p.cell, bcells=p.bcells, blur=p.blur, seg=p.seg, hop=p.hop,
                                            band=list(p.band), nfft=p.nfft, topk=p.topk, reg=p.reg, edge=p.edge,
                                            jump_z=p.jump_z, imp_max=p.imp_max, pool=p.pool, fs=10.0),
            block=dict(features=D.BLOCK_USE, **export_hgb(bm)),
            arbiter=dict(features=ARB_FEATS, **export_hgb_multi(am)),
            difficulty=dict(features=DIFF_V5, **export_hgb(dm)),
            conformal=q, abstain_hw90=4.0)
        json.dump(models, open(os.path.join(OUT, f"models_fold{k}.json"), "w"), separators=(",", ":"))
        print("outer", k, q, flush=True)
    r = pd.concat(tests, ignore_index=True)
    r.to_csv(os.path.join(RES, "runs", "nested_v5.csv"), index=False)
    report(r, "nested_v5 (strict)")


if __name__ == "__main__":
    main()
