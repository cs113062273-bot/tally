"""Calibrated uncertainty for the breath-rate estimate.

difficulty model g(x): gradient-boosted regressor of log(|err| + 0.5) on scale-free quality features
nonconformity      : s = |err| / exp(g(x))
interval           : pred ± q * exp(g(x)),  q = conformal quantile of calibration scores

Strictly nested over the published folds: for test fold k, calibration scores come from folds j != k,
each scored by a difficulty model fitted on folds not in {k, j}; the model used on fold k is fitted on
all folds != k. Every error used anywhere is itself out-of-fold (block models are leave-one-fold-out).
"""
import json
import os
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref.evaluate import fmt, summary  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
Q = ["q_sharp", "q_wmax", "q_wmean", "q_nstrong", "q_npk", "q_ibicv", "q_agree", "q_support", "q_h2", "q_h05", "q_jumps"]
ALPHA = 0.10


def reg():
    return HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, max_leaf_nodes=7,
                                         l2_regularization=1.0, random_state=0)


def conformal_q(scores, alpha):
    n = len(scores)
    k = min(n, int(np.ceil((n + 1) * (1 - alpha))))
    return float(np.sort(scores)[k - 1])


def main(run="v4_base_k32_consensus", ref="gt_ann"):
    d = pd.read_csv(os.path.join(RES, "runs", run + ".csv"))
    d["pred"] = d["count"].fillna(d.peak)
    d["err"] = (d.pred - d[ref]).abs()
    d["t"] = np.log(d.err + 0.5)
    folds = sorted(d.fold.unique())
    out = []
    for k in folds:
        trn = d[d.fold != k]
        cal_scores = []
        for j in folds:
            if j == k:
                continue
            fit = d[(d.fold != k) & (d.fold != j)]
            m = reg().fit(fit[Q], fit.t)
            cj = d[d.fold == j]
            cal_scores.append(cj.err.values / np.exp(m.predict(cj[Q])))
        cal = np.concatenate(cal_scores)
        m = reg().fit(trn[Q], trn.t)
        te = d[d.fold == k].copy()
        te["scale"] = np.exp(m.predict(te[Q]))
        for a in (0.2, 0.1, 0.05):
            q = conformal_q(cal, a)
            te[f"hw{int(100 * (1 - a))}"] = q * te.scale
        out.append(te)
    r = pd.concat(out)
    r["consensus"] = (r.gt_ann - r.gt_fft).abs() <= 2
    res = {}
    for lvl in (80, 90, 95):
        cov = (r.err <= r[f"hw{lvl}"]).mean()
        cov_c = (r[r.consensus].err <= r[r.consensus][f"hw{lvl}"]).mean()
        res[lvl] = dict(coverage=float(cov), coverage_consensus=float(cov_c),
                        median_halfwidth=float(r[f"hw{lvl}"].median()))
        print(f"{lvl}% interval: coverage all {cov:.3f} | consensus {cov_c:.3f} | median half-width {r[f'hw{lvl}'].median():.2f}/min")
    per_subj = r.assign(c=r.err <= r.hw90).groupby("subject").c.mean()
    print("90%% coverage by subject: min %.2f, median %.2f" % (per_subj.min(), per_subj.median()))
    # selective prediction: abstain ("recount") when the 90% half-width exceeds a threshold
    print("\nrisk-coverage (abstain if 90% half-width > h):")
    curve = []
    for h in [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 1e9]:
        kept = r[r.hw90 <= h]
        if len(kept) == 0:
            continue
        s = summary(kept, "pred", ref)
        kc = kept[kept.consensus]
        curve.append(dict(h=h, kept=len(kept) / len(r), mae=s["mae_clip"], within2=s["within2"],
                          within5=s["within5"], mae_consensus=float(kc.err.mean()) if len(kc) else np.nan))
        print(f"  h<={h:>5}: keep {len(kept) / len(r):5.1%}  MAE {s['mae_clip']:.2f}  ≤2 {s['within2']:.0%}  ≤5 {s['within5']:.0%}")
    r.to_csv(os.path.join(RES, "runs", run + "_conformal.csv"), index=False)
    json.dump(dict(intervals=res, risk_coverage=curve), open(os.path.join(RES, run + "_conformal.json"), "w"), indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:])
