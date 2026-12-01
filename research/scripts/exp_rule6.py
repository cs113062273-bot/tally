"""Stage-2 decision-rule search on AIR-400 (4 speeds, out-of-fold TS engine rows) + VEP-dev (deployed TS engine).
Criterion pre-registered in results/vep/PROTOCOL.md. VEP-test is not loaded.

Interval: symmetric Mondrian (bins on predicted rate [20, 32, 45]) on score |rr - ref| / s, cross-fitted by fold.
  cal = air     : quantiles from AIR rows of other folds (VEP-dev rows use all AIR rows = the frozen v5.1 rule)
  cal = mix     : AIR + VEP-dev rows of other folds (VEP-dev children in 6 random folds, seed 0)
  cal = mixw    : as mix, VEP-dev rows weighted to half of the total calibration weight
Decision at cut-off T: RECOUNT if hw90 > G * rr; FAST if lo90 >= T; NOT FAST if hi90 < T and h_fast(T) < tau;
else RECOUNT.
usage: python -P research/scripts/exp_rule6.py -> results/runs/rule6.json (+ printed table)
"""
import itertools
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
RES = os.path.join(HERE, "..", "..", "results")
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
EDGES = [20, 32, 45]
TAUS = [None, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6]


def wq(s, w, level):
    o = np.argsort(s)
    s, w = s[o], w[o]
    c = np.cumsum(w) / w.sum()
    n_eff = w.sum() ** 2 / (w ** 2).sum()
    lv = min(1.0, level * (1 + 1 / n_eff))  # finite-sample correction (exact for equal weights)
    return float(s[min(len(s) - 1, np.searchsorted(c, lv))])


def load():
    feats = pd.read_csv(os.path.join(RES, "runs", "safety_feats.csv"))
    air = pd.read_csv(os.path.join(RES, "engine_eval_v5_all.csv"))
    air["atag"] = np.where(air.scale == 1, "base", "b15_s" + air.scale.map(lambda s: f"{s:g}"))
    air = air.merge(feats, on=["key", "atag"])
    air["domain"] = "air"
    vep = pd.read_csv(os.path.join(RES, "vep", "engine_scored.csv"))
    vep = vep[vep.facility.str.startswith("Institute")].copy()
    vep = vep.rename(columns={"scale": "dscale"})
    vep["atag"] = "vep_base"
    vep = vep.merge(feats, on=["key", "atag"])
    kids = sorted(vep.subject.unique())
    fmap = dict(zip(kids, np.random.default_rng(0).permutation(np.arange(len(kids)) % 6)))
    vep["fold"] = vep.subject.map(fmap)
    vep["domain"] = "vep"
    vep["scale"] = 1.0
    cols = ["key", "subject", "fold", "domain", "scale", "ref", "rr", "dscale"] + [c for c in feats if c[0] == "h"]
    d = pd.concat([air[cols], vep[cols + ["imci_thr"]]], ignore_index=True)
    return d.reset_index(drop=True)


def intervals(d, cal):
    s = (d.rr - d.ref).abs().values / d.dscale.values
    b = np.digitize(d.rr.values, EDGES)
    hw = np.full(len(d), np.nan)
    isv = (d.domain == "vep").values
    for k in range(6):
        te = (d.fold == k).values
        if cal == "air":
            tr = (~isv) & (d.fold != k).values
            # VEP-dev rows: quantiles from ALL AIR rows (exactly the frozen v5.1 rule)
            trv = ~isv
        else:
            tr = (d.fold != k).values
            trv = tr
        w = np.ones(len(d))
        if cal == "mixw":
            w[isv] = (~isv).sum() / max(isv.sum(), 1)
        for bi in range(len(EDGES) + 1):
            for rows, src in ((te & ~isv, tr), (te & isv, trv)):
                m = rows & (b == bi)
                if m.any():
                    sm = src & (b == bi)
                    hw[m] = wq(s[sm], w[sm], 0.9) * d.dscale.values[m]
    return hw


def decide(d, hw, T, G, tau, src):
    lo, hi = d.rr.values - hw, d.rr.values + hw
    rec = hw > G * d.rr.values
    fast = ~rec & (lo >= T)
    h = d[[f"h{src}{t}" for t in (40, 50, 60)]].values[np.arange(len(d)), (np.asarray(T) // 10 - 4).astype(int)] \
        if np.ndim(T) else d[f"h{src}{T}"].values
    notfast = ~rec & (hi < T) & ((h < tau) if tau is not None else True)
    return np.where(fast, "fast", np.where(notfast, "notfast", "recount"))


def stats(dec, pos):
    neg = ~pos
    committed_neg = neg & (dec != "recount")
    return dict(n_pos=int(pos.sum()), miss=float((dec[pos] == "notfast").mean()) if pos.any() else 0.0,
                strict=float((dec[pos] == "fast").mean()) if pos.any() else 0.0,
                spec_c=float((dec[committed_neg] == "notfast").mean()) if committed_neg.any() else 1.0,
                rec_pos=float((dec[pos] == "recount").mean()) if pos.any() else 0.0,
                rec_all=float((dec == "recount").mean()))


def main():
    d = load()
    A = d[d.domain == "air"]
    V = d[d.domain == "vep"]
    print("rows: air", len(A), "vep-dev", len(V))
    res = []
    for cal in ("air", "mix", "mixw"):
        hw = intervals(d, cal)
        cov_air = float(((A.rr - A.ref).abs() <= hw[A.index]).mean())
        cov_vep = float(((V.rr - V.ref).abs() <= hw[V.index]).mean())
        for G, tau, src in itertools.product((0.25, 0.35), TAUS, ("L", "U")):
            if tau is None and src == "U":
                continue
            r = dict(cal=cal, G=G, tau=tau, src=src if tau is not None else "-", cov_air=cov_air, cov_vep=cov_vep)
            for T in (40, 50, 60):
                r[f"air{T}"] = stats(decide(A, hw[A.index], T, G, tau, src), (A.ref >= T).values)
            r["vep"] = stats(decide(V, hw[V.index], V.imci_thr.values, G, tau, src), (V.ref >= V.imci_thr).values)
            r["miss_max"] = max([r[f"air{T}"]["miss"] for T in (40, 50, 60)] + [r["vep"]["miss"]])
            r["spec_min"] = min([r[f"air{T}"]["spec_c"] for T in (40, 50, 60)] + [r["vep"]["spec_c"]])
            res.append(r)
    flat = pd.DataFrame([dict(cal=r["cal"], G=r["G"], tau=r["tau"], src=r["src"], cov_air=r["cov_air"],
                              cov_vep=r["cov_vep"], miss_max=r["miss_max"], spec_min=r["spec_min"],
                              vep_miss=r["vep"]["miss"], vep_strict=r["vep"]["strict"], vep_rec=r["vep"]["rec_all"],
                              air_miss=max(r[f"air{T}"]["miss"] for T in (40, 50, 60)),
                              air_rec=np.mean([r[f"air{T}"]["rec_all"] for T in (40, 50, 60)])) for r in res])
    pd.set_option("display.width", 200)
    print(flat.round(3).to_string())
    ok = flat[(flat.miss_max <= 0.05) & (flat.spec_min >= 0.95)]
    print("\nqualifying:", len(ok))
    best = (ok.sort_values(["vep_strict", "vep_rec"], ascending=[False, True]) if len(ok)
            else flat.sort_values(["miss_max", "vep_strict", "vep_rec"], ascending=[True, False, True])).index[0]
    print("CHOSEN:", flat.loc[best].to_dict())
    print(json.dumps(res[best], indent=1, default=float))
    json.dump(dict(chosen=res[best], all=res, qualifying=int(len(ok))), open(os.path.join(RES, "runs", "rule6.json"), "w"),
              indent=1, default=float)


if __name__ == "__main__":
    main()
