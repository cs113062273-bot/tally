"""Selector comparison on a cached candidate table (results/v7/cands_RUN.csv). Cross-fitted by fold, AIR + VEP-dev.
Fixed list of variants (no per-variant tuning on VEP-dev). usage: python -P research/v7/cands_sel.py RUN"""
import os, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, HERE)
from cands import HYP, REL, CTX, WIN, add_relative, hyp_rate, summarize, RES
from tally_ref.decide import hgb


def load(run, pool="all"):
    d = pd.read_csv(os.path.join(RES, "v7", "runs", run + ".csv"))
    C = pd.read_csv(os.path.join(RES, "v7", "cands_" + run + ".csv"))
    if pool == "nohist":
        C = C[~((C.src_hist == 1) & (C.n_src == 1))].copy()
    C = C.merge(d[["key", "tag", "ref", "fold", "domain", "scale", "consensus", "rr"]], on=["key", "tag"])
    C = add_relative(C.reset_index(drop=True))
    C["rate"] = hyp_rate(C, "rc32")
    C["y"] = (np.abs(60 * C.f - C.ref) < np.maximum(1.5, 0.06 * C.ref)).astype(int)
    C["is0"] = (C.src_c32 == 1) & (np.abs(C.ratio0 - 1) < 0.04)
    C["gid"] = C.groupby(["key", "tag"]).ngroup()
    C = C.sort_values("gid", kind="stable").reset_index(drop=True)
    return d, C


def train_mask(C):
    return (C.domain == "vep") | C.consensus


def pointwise(C, feats, wv=1.0):
    P = np.zeros(len(C)); tm = train_mask(C)
    for k in range(6):
        tr = (tm & (C.fold != k)).values; te = (C.fold == k).values
        m = hgb().fit(C.loc[tr, feats], C.y[tr], sample_weight=np.where(C.domain[tr] == "vep", wv, 1.0))
        P[te] = m.predict_proba(C.loc[te, feats])[:, 1]
    return P


def pairs(C):
    g = C.gid.values
    st = np.r_[0, np.flatnonzero(np.diff(g)) + 1, len(C)]
    I, J = [], []
    for s, e in zip(st[:-1], st[1:]):
        ii, jj = np.meshgrid(np.arange(s, e), np.arange(s, e), indexing="ij")
        m = ii != jj
        I.append(ii[m]); J.append(jj[m])
    return np.concatenate(I), np.concatenate(J)


def pairwise(C, feats, wv=1.0):
    X = C[feats].values; I, J = pairs(C)
    D = X[I] - X[J]; yi, yj = C.y.values[I], C.y.values[J]
    lab = (yi > yj).astype(int); fold = C.fold.values[I]
    tr_all = train_mask(C).values[I] & (yi != yj)
    w = np.where(C.domain.values[I] == "vep", wv, 1.0)
    P = np.zeros(len(C))
    for k in range(6):
        tr = tr_all & (fold != k); te = fold == k
        m = hgb().fit(D[tr], lab[tr], sample_weight=w[tr])
        s = pd.Series(m.predict_proba(D[te])[:, 1]).groupby(I[te]).mean()
        P[s.index.values] = s.values
    return P


def pick(C, P):
    Cp = C.assign(p=P)
    return Cp.loc[Cp.groupby("gid").p.idxmax()]


if __name__ == "__main__":
    run = sys.argv[1]
    for pool in ("nohist", "all"):
        d, C = load(run, pool)
        print(f"== {run} pool={pool}  hyps/clip {C.groupby('gid').size().mean():.2f}")
        summarize("default (top-32 peak)", pick(C, C.is0.astype(float).values))
        summarize("oracle", C.loc[C.assign(e=(C.rate - C.ref).abs()).groupby("gid").e.idxmin()])
        for nm, F in (("HYP+REL+CTX", HYP + REL + CTX), ("+WIN", HYP + REL + CTX + WIN)):
            summarize(f"pointwise {nm}", pick(C, pointwise(C, F)))
            b = pick(C, pairwise(C, F))
            summarize(f"pairwise {nm}", b)
        b.to_csv(os.path.join(RES, "v7", f"sel_{run}_{pool}.csv"), index=False)
