"""Octave arbitration on top of a rate-study run (exp_rate.py output with octave columns).

For each (clip, scale) choose half / as-detected / double the consensus rate with a 3-class gradient-boosted
classifier on rate-free evidence (research/tally_ref/octave.py). Leave-one-fold-out over the published folds,
trained on every scale. Then the nested conformal step of exp_rate.py, with the arbiter's confidence added to the
difficulty features.
usage: python research/scripts/exp_octave.py results/runs/rate_b15_aug_oct.csv
"""
import os
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
from exp_rate import cq, reg, report  # noqa: E402
from tally_ref.deploy import QUALITY  # noqa: E402
from tally_ref.octave import FEATS, TAGS  # noqa: E402

TAG_LIST = list(TAGS)


def arb_features(d):
    X = pd.DataFrame(index=d.index)
    for t in TAG_LIST:
        for f in FEATS:
            X[f"{t}_{f}"] = d[f"{t}_{f}"]
        X[f"{t}_dac"] = d[f"{t}_ac"] - d["one_ac"]
    X["q_agree"] = d.q_agree
    X["q_sharp"] = d.q_sharp
    return X


def cand_rate(d, t):
    c = TAGS[t]
    rc = d[f"{t}_rc"]
    return rc.where(np.isfinite(rc), c * d.rr_peak)


def clf():
    return HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_leaf_nodes=15,
                                          l2_regularization=1.0, random_state=0)


def main(path):
    d = pd.read_csv(path)
    X = arb_features(d)
    R = np.stack([cand_rate(d, t).values for t in TAG_LIST], 1)
    rel = np.abs(R - d.ref.values[:, None]) / d.ref.values[:, None]
    for j, t in enumerate(TAG_LIST):
        rel[d[f"{t}_valid"].values == 0, j] = np.inf
    y = rel.argmin(1)
    folds = sorted(d.fold.unique())
    P = np.zeros((len(d), 3))
    for k in folds:
        tr, te = (d.fold != k).values, (d.fold == k).values
        m = clf().fit(X[tr], y[tr])
        P[np.ix_(te, m.classes_)] = m.predict_proba(X[te])
    for j, t in enumerate(TAG_LIST):
        P[d[f"{t}_valid"].values == 0, j] = 0
    choice = P.argmax(1)
    d["rr_base"] = d.rr
    d["rr"] = R[np.arange(len(d)), choice]
    d["arb_p"] = P.max(1)
    d["arb_switch"] = (choice != 1).astype(int)
    d["err"] = (d.rr - d.ref).abs()
    d["t"] = np.log(d.err + 0.5)
    print("label distribution", np.bincount(y, minlength=3), "| switched", int(d.arb_switch.sum()))
    feats = QUALITY + ["arb_p", "arb_switch"]
    out = []
    for k in folds:
        cal = []
        for j in folds:
            if j == k:
                continue
            fit = d[(d.fold != k) & (d.fold != j)]
            m = reg().fit(fit[feats], fit.t)
            cj = d[d.fold == j]
            cal.append(cj.err.values / np.exp(m.predict(cj[feats])))
        cal = np.concatenate(cal)
        m = reg().fit(d[d.fold != k][feats], d[d.fold != k].t)
        te = d[d.fold == k].copy()
        sc = np.exp(m.predict(te[feats]))
        for lvl, al in ((80, 0.2), (90, 0.1), (95, 0.05)):
            te[f"hw{lvl}"] = cq(cal, al) * sc
        out.append(te)
    d = pd.concat(out, ignore_index=True)
    d.to_csv(path.replace(".csv", "_arb.csv"), index=False)
    report(d, os.path.basename(path) + " + octave arbiter")


if __name__ == "__main__":
    main(sys.argv[1])
