"""v4: learned block reliability (trained on consensus-reference clips) + learned candidate arbitration.
Strict leave-one-fold-out: both models for fold k are fitted on folds != k only.
"""
import argparse
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import decide as D  # noqa: E402
from tally_ref import pipeline  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402
from tally_ref.evaluate import fmt, summary  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default="base")
    ap.add_argument("--topk", type=int, default=32)
    ap.add_argument("--train_on", default="consensus", choices=["consensus", "all"])
    ap.add_argument("--nopool", action="store_true")
    a = ap.parse_args()
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    clips["consensus"] = (clips.gt_ann - clips.gt_fft).abs() <= 2
    def ana(k):
        return pipeline.load(os.path.join(CACHE, f"ana_{a.tag}", k + ".npz"))

    # ---- block table
    rows = []
    for _, r in clips.iterrows():
        F = D.block_frame(ana(r.key)).nlargest(400, "prom_pool")
        F["key"], F["fold"], F["cons"] = r.key, r.fold, r.consensus
        F["y"] = (np.abs(F.peak_hz * 60 - r.gt_ann) < 1.5).astype(int)
        rows.append(F)
    B = pd.concat(rows, ignore_index=True)
    trmask = B.cons if a.train_on == "consensus" else np.ones(len(B), bool)

    folds = sorted(clips.fold.unique())
    bmod = {k: D.hgb().fit(B[(B.fold != k) & trmask][D.BLOCK_USE], B[(B.fold != k) & trmask].y) for k in folds}

    # ---- candidates per clip (block weights from the clip's own leave-out model)
    cand, base = [], []
    for _, r in clips.iterrows():
        an = ana(r.key)
        w = bmod[r.fold].predict_proba(D.block_frame(an)[D.BLOCK_USE])[:, 1]
        cons, order, ww, C, wave, pk, rr_top, rc = D.candidates(an, w, a.topk, not a.nopool)
        ibi = np.diff(pk) / 10.0
        top = C.iloc[0] if len(C) else None
        base.append(dict(key=r.key, peak=rr_top, count=rc,
                         q_sharp=float(top.cons_sharp) if top is not None else 0.0,
                         q_wmax=float(ww.max()), q_wmean=float(ww.mean()),
                         q_nstrong=float((w > 0.5).sum()), q_npk=len(pk),
                         q_ibicv=float(ibi.std() / ibi.mean()) if len(ibi) > 2 else 1.0,
                         q_agree=float(abs(rc - rr_top) / rr_top) if np.isfinite(rc) else 1.0,
                         q_support=float(top.support) if top is not None else 0.0,
                         q_h2=float(top.h2) if top is not None else 0.0,
                         q_h05=float(top.h05) if top is not None else 0.0,
                         q_jumps=an.n_jumps, **pipeline.count_variants(wave, pk)))
        C["key"], C["fold"], C["cons"] = r.key, r.fold, r.consensus
        C["y"] = (np.abs(C.f * 60 - r.gt_ann) < 2).astype(int)
        cand.append(C)
    C = pd.concat(cand, ignore_index=True)
    base = clips.merge(pd.DataFrame(base), on="key")
    base["count_f"] = base["count"].fillna(base.peak)

    cm = C.cons if a.train_on == "consensus" else np.ones(len(C), bool)
    sel = {}
    for k in folds:
        m = D.hgb(max_iter=150, max_leaf_nodes=7).fit(C[(C.fold != k) & cm][D.CAND_USE], C[(C.fold != k) & cm].y)
        Ck = C[C.fold == k].copy()
        Ck["p"] = m.predict_proba(Ck[D.CAND_USE])[:, 1]
        for key, g in Ck.groupby("key"):
            best = g.loc[g.p.idxmax()]
            sel[key] = (best.f * 60, best.p, g.p.max() - (g.p.nlargest(2).iloc[-1] if len(g) > 1 else 0))
    base["arb"] = base.key.map(lambda k: sel.get(k, (np.nan,))[0])
    base["arb_p"] = base.key.map(lambda k: sel.get(k, (np.nan, np.nan))[1])
    base["arb"] = base.arb.fillna(base.count_f)
    # refine: if count agrees with arbitration within 12%, report count (time-domain, sub-bin)
    agree = (base["count"] - base.arb).abs() / base.arb < 0.12
    base["final"] = np.where(agree, base["count"], base.arb)

    tag = f"v4_{a.tag}_k{a.topk}_{a.train_on}{'_nopool' if a.nopool else ''}"
    base.to_csv(os.path.join(RES, "runs", tag + ".csv"), index=False)
    print(f"== {tag}")
    for c in ("c_med_ref", "c_span", "c_trim"):
        base[c] = base[c].fillna(base.peak)
    for col in ("peak", "count_f", "c_med_ref", "c_span", "c_trim"):
        print(f"  {col:8s} all  " + fmt(summary(base, col, "gt_ann")))
        print(f"  {col:8s} cons " + fmt(summary(base[base.consensus], col, "gt_ann")))


if __name__ == "__main__":
    main()
