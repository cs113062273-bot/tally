"""v7 failure analysis on VEP-dev (Dhaka site only; VEP-test is never opened here).
For each clip: where does the reference rate sit in the learned consensus, and does ANY block see it?
usage: python -P research/v7/diag_vep.py -> results/v7/diag_vep_dev.csv
"""
import json, os, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import deploy, pipeline, decide as D
RES = os.path.join(HERE, "..", "..", "results")
CACHE = os.path.join(HERE, "..", "..", "..", "data", "cache")
os.makedirs(os.path.join(RES, "v7"), exist_ok=True)

def near(fb, spec, f, tol):
    m = np.abs(fb - f) <= tol
    return spec[m].max() if m.any() else 0.0

def main():
    M = json.load(open(os.path.join(HERE, "..", "..", "web", "src", "engine", "models.json")))
    v = pd.read_csv(os.path.join(RES, "vep", "engine_scored.csv"))
    v = v[v.facility.str.startswith("Institute")]
    rows = []
    for r in v.itertuples():
        a = pipeline.load(os.path.join(CACHE, "ana_vep_base", r.key + ".npz"))
        F = D.block_frame(a)
        w = 1 / (1 + np.exp(-deploy.hgb_raw(M["block"], F[M["block"]["features"]].to_numpy(float))))
        cons, order, ww = pipeline.consensus(a, w)
        ci = np.where(a.inner, cons, 0)
        f0, fr = r.ref / 60, r.rr / 60
        tol = max(0.05, 0.08 * f0)
        pk = a.feats[:, 4]
        S = a.Qp.shape[1]
        nearref = np.abs(pk - f0) <= tol
        prom = a.feats[:, 1]
        rank = np.argsort(np.argsort(-w))
        rows.append(dict(key=r.key, ref=r.ref, rr=r.rr, rr_peak=r.rr_peak, octave=r.octave,
                         cons_ref=near(a.fb, ci, f0, tol) / ci.max(), cons_half=near(a.fb, ci, f0 / 2, tol / 2) / ci.max(),
                         cons_low=ci[a.fb < 0.3].max() / ci.max(),
                         share_blocks_ref=nearref.mean(), share_top32_ref=nearref[order].mean(),
                         best_rank_ref=int(rank[nearref].min()) if nearref.any() else S,
                         w_ref_med=float(np.median(w[nearref])) if nearref.any() else 0, w_med=float(np.median(w)),
                         prom_ref_max=float(prom[nearref].max()) if nearref.any() else 0, prom_max=float(prom.max()),
                         ch_top=np.bincount(order // (a.gh * a.gw), minlength=3).tolist(),
                         ch_ref=np.bincount((np.flatnonzero(nearref) // (a.gh * a.gw)), minlength=3).tolist()))
    d = pd.DataFrame(rows)
    d.to_csv(os.path.join(RES, "v7", "diag_vep_dev.csv"), index=False)
    d["fail"] = (d.rr - d.ref).abs() > 0.15 * d.ref
    pd.set_option("display.width", 250)
    print(d[d.ref >= 50].round(3).to_string())
    print(d.groupby([d.ref >= 50, "fail"])[["cons_ref", "share_top32_ref", "best_rank_ref", "prom_ref_max", "cons_low"]].median())

main()
