"""Rate-conditional, sign-aware conformal intervals (cross-fitted over folds) + decision analysis.

Scores use the difficulty model's scale s (hw90 = q90 * s):
  symmetric  : |rr - ref| / s                      -> rr +- q s           (v5)
  signed     : (ref - rr) / s for the upper side, (rr - ref) / s for the lower side, quantiles 1 - a/2 each
  mondrian   : quantiles computed separately within bins of the PREDICTED rate rr (never the reference)
For fold k the quantiles come only from rows of the other folds. Coverage is reported per speed and overall, and
the decision rule (FAST if lo >= thr, NOT FAST if hi < thr, else RECOUNT; plus RECOUNT if hw90 > gate*rr) is
evaluated over the whole population with exp_decision.table.
Pre-specified selection criterion (written before looking at the external data): among calibrations with overall
90% coverage >= 0.89 and per-speed coverage >= 0.85, and decision rules with miss rate <= 5% at every cut-off and
conditional specificity >= 0.95, choose the one with the lowest overall recount rate. The chosen rule is then
frozen for external validation.
usage: python research/scripts/exp_calib.py <csv with fold, subject, scale, ref, rr, hw90, dscale>
"""
import itertools
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
from exp_decision import THRS  # noqa: E402

BINS = {"none": [0, 1e9], "3bin": [0, 30, 45, 1e9], "4bin": [0, 20, 32, 45, 1e9]}


def cq(s, level):
    s = np.sort(s)
    n = len(s)
    return float(s[min(n, int(np.ceil((n + 1) * level))) - 1]) if n else np.inf


def intervals(d, kind, bins, level):
    """Cross-fitted lower/upper bounds; returns (lo, hi, table of quantiles per fold/bin)."""
    lo = np.full(len(d), np.nan)
    hi = np.full(len(d), np.nan)
    edges = BINS[bins]
    b = np.digitize(d.rr.values, edges[1:-1])
    s = d.dscale.values
    up = (d.ref.values - d.rr.values) / s
    dn = (d.rr.values - d.ref.values) / s
    ab = np.abs(up)
    for k in sorted(d.fold.unique()):
        tr, te = (d.fold != k).values, (d.fold == k).values
        for bi in range(len(edges) - 1):
            mt, mx = tr & (b == bi), te & (b == bi)
            if not mx.any():
                continue
            if mt.sum() < 30:  # too few calibration rows in this bin: fall back to all bins
                mt = tr
            if kind == "symmetric":
                q = cq(ab[mt], level)
                lo[mx], hi[mx] = d.rr.values[mx] - q * s[mx], d.rr.values[mx] + q * s[mx]
            else:
                a = 1 - level
                qu, qd = cq(up[mt], 1 - a / 2), cq(dn[mt], 1 - a / 2)
                lo[mx], hi[mx] = d.rr.values[mx] - qd * s[mx], d.rr.values[mx] + qu * s[mx]
    return lo, hi


def decisions(d, lo, hi, thr, gate):
    fast = lo >= thr
    notfast = hi < thr
    rec = ~(fast | notfast)
    if gate is not None:
        g = (hi - lo) / 2 > gate * d.rr.values
        rec |= g
        fast &= ~g
    return pd.Series(np.where(rec, "recount", np.where(fast, "fast", "notfast")), index=d.index)


def summarise(d, dec, thr):
    pos = (d.ref >= thr).values
    n_pos, n_neg = pos.sum(), (~pos).sum()
    f = lambda m, k: float((dec[m] == k).mean()) if m.sum() else 0.0  # noqa: E731
    cond = (dec != "recount").values
    sens_c = ((dec == "fast").values & pos).sum() / max((cond & pos).sum(), 1)
    spec_c = ((dec == "notfast").values & ~pos).sum() / max((cond & ~pos).sum(), 1)
    return dict(thr=thr, n_pos=int(n_pos), n_neg=int(n_neg), pos_fast=f(pos, "fast"), miss=f(pos, "notfast"),
                pos_recount=f(pos, "recount"), neg_fast=f(~pos, "fast"), neg_recount=f(~pos, "recount"),
                sens_cond=float(sens_c), spec_cond=float(spec_c), recount_all=float((dec == "recount").mean()))


def main(path, out=None):
    d = pd.read_csv(path).reset_index(drop=True)
    if "dscale" not in d:
        d["dscale"] = d.hw90 / d.hw90.median()  # proportional fallback
    rows = []
    for kind, bins, level in itertools.product(["symmetric", "signed"], BINS, [0.8, 0.9, 0.95]):
        lo, hi = intervals(d, kind, bins, level)
        inside = (d.ref.values >= lo) & (d.ref.values <= hi)
        cov_s = d.assign(c=inside).groupby("scale").c.mean().to_dict()
        for gate in (None, 0.15, 0.25, 0.35):
            res = [summarise(d, decisions(d, lo, hi, t, gate), t) for t in THRS]
            rows.append(dict(kind=kind, bins=bins, level=level, gate=gate, coverage=float(inside.mean()),
                             cov_min_scale=float(min(cov_s.values())), cov_by_scale=cov_s,
                             miss_max=max(r["miss"] for r in res), spec_min=min(r["spec_cond"] for r in res),
                             recount_all=float(np.mean([r["recount_all"] for r in res])),
                             strict_sens=[r["pos_fast"] for r in res], per_thr=res))
    R = pd.DataFrame(rows)
    show = R[["kind", "bins", "level", "gate", "coverage", "cov_min_scale", "miss_max", "spec_min", "recount_all"]]
    print(show[R.level == 0.9].round(3).to_string())
    ok = R[(R.level == 0.9) & (R.coverage >= 0.89) & (R.cov_min_scale >= 0.85) & (R.miss_max <= 0.05)
           & (R.spec_min >= 0.95)]
    print("\nmeets pre-specified criterion:", len(ok))
    if len(ok):
        best = ok.sort_values("recount_all").iloc[0]
        print("CHOSEN:", best[["kind", "bins", "level", "gate", "coverage", "cov_min_scale", "miss_max", "spec_min",
                               "recount_all"]].to_dict())
        for r in best.per_thr:
            print("  ", {k: (round(v, 3) if isinstance(v, float) else v) for k, v in r.items()})
    if out:
        R.to_json(out, orient="records", indent=1)


if __name__ == "__main__":
    main(*sys.argv[1:])
