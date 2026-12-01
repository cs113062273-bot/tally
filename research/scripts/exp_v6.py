"""v6 development: multi-domain training on AIR-400 (all four speeds) + VEP-dev (Dhaka site only).

VEP-dev children are assigned to the six folds at random (seed 0), so leave-one-fold-out gives out-of-fold
predictions for both domains. VEP-test (the Zakiganj sites) is never loaded here.
Stages refitted per fold: block-reliability model (sample weight w_vep on VEP rows) and octave arbiter. Difficulty
and conformal are cross-fitted as in exp_octave.py (development version, without the strict nesting of
exp_nested.py).
usage: python -P research/scripts/exp_v6.py --name v6a [--vep-weight 4] [--no-vep] [--workers 4]
       -> results/runs/v6_<name>.csv
"""
import argparse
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
from exp_rate import cq, reg, tag  # noqa: E402
from export_v5 import arb_labels  # noqa: E402
from tally_ref import decide as D  # noqa: E402
from tally_ref import octave, pipeline  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402
from tally_ref.deploy import DIFF_V5, quality_features  # noqa: E402
from tally_ref.octave import TAGS  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))


def ana_path(r):
    return os.path.join(CACHE, f"ana_{r.atag}", r.key + ".npz")


def block_rows(args):
    path, ref = args
    F = D.block_frame(pipeline.load(path)).nlargest(400, "prom_pool")
    F["y"] = (np.abs(F.peak_hz * 60 - ref) < max(1.5, 0.06 * ref)).astype(np.int8)
    return F[D.BLOCK_USE + ["y"]].astype(np.float32)


def predict_rows(args):
    path, blob = args
    an = pipeline.load(path)
    m = pickle.loads(blob)
    w = m.predict_proba(D.block_frame(an)[D.BLOCK_USE])[:, 1]
    r = quality_features(an, w)
    rr = r["rr_count"] if np.isfinite(r["rr_count"]) else r["rr_peak"]
    oc = octave.candidates(an, w, r["order"], r["ww"], r["rr_peak"] / 60, r["cons"])
    return dict(rr=float(rr), rr_peak=float(r["rr_peak"]), rr_count=float(r["rr_count"]), **r["q"], **oc)


def rows(use_vep):
    air = pd.read_csv(os.path.join(RES, "runs", "rate_b15_aug_oct.csv"))[
        ["key", "subject", "fold", "consensus", "scale", "ref"]]
    air["domain"] = "air"
    air["atag"] = [tag("b15", s) for s in air.scale]
    if not use_vep:
        return air
    idx = pd.read_csv(os.path.join(ROOT, "data", "vep", "index.csv"))
    dev = idx[idx.facility.str.startswith("Institute")].copy()
    rng = np.random.default_rng(0)
    kids = sorted(dev.subject.unique())
    fmap = dict(zip(kids, rng.permutation(np.arange(len(kids)) % 6)))
    vep = pd.DataFrame(dict(key=dev.key, subject=dev.subject, fold=dev.subject.map(fmap), consensus=True, scale=1.0,
                            ref=dev.ref, domain="vep", atag="vep_base"))
    return pd.concat([air, vep], ignore_index=True)


def arbitrate(d):
    X = arb_features(d)
    R = np.stack([d[f"{t}_rc"].where(np.isfinite(d[f"{t}_rc"]), c * d.rr_peak).values for t, c in TAGS.items()], 1)
    y = arb_labels(d)
    P = np.zeros((len(d), 3))
    for k in sorted(d.fold.unique()):
        tr, te = (d.fold != k).values, (d.fold == k).values
        m = clf().fit(X[tr], y[tr])
        P[np.ix_(te, m.classes_)] = m.predict_proba(X[te])
    for j, t in enumerate(TAGS):
        P[d[f"{t}_valid"].values == 0, j] = 0
    ch = P.argmax(1)
    d["rr_noarb"] = d.rr
    d["rr"] = R[np.arange(len(d)), ch]
    d["arb_p"] = P.max(1)
    d["arb_switch"] = (ch != 1).astype(int)
    return d


def conformal(d):
    d["err"] = (d.rr - d.ref).abs()
    d["t"] = np.log(d.err + 0.5)
    folds = sorted(d.fold.unique())
    out = []
    for k in folds:
        cal = []
        for j in folds:
            if j == k:
                continue
            fit = d[(d.fold != k) & (d.fold != j)]
            m = reg().fit(fit[DIFF_V5], fit.t)
            cj = d[d.fold == j]
            cal.append(cj.err.values / np.exp(m.predict(cj[DIFF_V5])))
        cal = np.concatenate(cal)
        m = reg().fit(d[d.fold != k][DIFF_V5], d[d.fold != k].t)
        te = d[d.fold == k].copy()
        te["dscale"] = np.exp(m.predict(te[DIFF_V5]))
        for lvl, al in ((80, 0.2), (90, 0.1), (95, 0.05)):
            te[f"hw{lvl}"] = cq(cal, al) * te.dscale
        out.append(te)
    return pd.concat(out, ignore_index=True)


def summary(d, name):
    print(f"== {name}")
    for (dom, s), g in d.groupby(["domain", "scale"]):
        ok = g.hw90 <= 0.25 * g.rr
        print(f"  {dom} x{s:<4g} n={len(g):4d} MAE {g.err.mean():5.2f} MedAE {g.err.median():4.2f} <=2 "
              f"{(g.err <= 2).mean():.2f} cov90 {(g.err <= g.hw90).mean():.2f} accepted {ok.mean():.2f} "
              f"MAE acc {g.err[ok].mean():5.2f}")
    v = d[d.domain == "vep"]
    if len(v):
        for b, g in v.groupby(pd.cut(v.ref, [0, 40, 50, 60, 200], right=False), observed=True):
            print(f"    vep ref {b}: n={len(g)} MAE {g.err.mean():5.2f} (no arbiter {(g.rr_noarb - g.ref).abs().mean():5.2f})"
                  f" bias {(g.rr - g.ref).mean():6.2f}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--name", required=True)
    ap.add_argument("--vep-weight", type=float, default=4.0)
    ap.add_argument("--no-vep", action="store_true")
    ap.add_argument("--workers", type=int, default=4)
    a = ap.parse_args()
    d = rows(not a.no_vep)
    trn = d[d.consensus]
    with ProcessPoolExecutor(a.workers) as ex:
        tabs = list(ex.map(block_rows, [(ana_path(r), r.ref) for r in trn.itertuples()], chunksize=4))
    for t, r in zip(tabs, trn.itertuples()):
        t["fold"] = r.fold
        t["w"] = a.vep_weight if r.domain == "vep" else 1.0
    B = pd.concat(tabs, ignore_index=True)
    print("block rows", len(B), "vep rows", int((B.w != 1).sum()), flush=True)
    preds = []
    for k in sorted(d.fold.unique()):
        tr = B.fold != k
        bm = D.hgb().fit(B[tr][D.BLOCK_USE], B[tr].y, sample_weight=B[tr].w)
        blob = pickle.dumps(bm)
        te = d[d.fold == k]
        with ProcessPoolExecutor(a.workers) as ex:
            out = list(ex.map(predict_rows, [(ana_path(r), blob) for r in te.itertuples()], chunksize=4))
        preds.append(pd.concat([te.reset_index(drop=True), pd.DataFrame(out)], axis=1))
        print("fold", k, flush=True)
    d = pd.concat(preds, ignore_index=True)
    d = conformal(arbitrate(d))
    d.to_csv(os.path.join(RES, "runs", f"v6_{a.name}.csv"), index=False)
    summary(d, a.name)


if __name__ == "__main__":
    main()
