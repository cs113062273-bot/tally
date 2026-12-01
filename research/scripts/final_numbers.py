"""Every headline number, in one place, with one statistical convention (research/tally_ref/stats.py).

AIR-400 rows: the shipped TS engine run with strictly nested fold models (results/engine_eval_v5n, assembled into
results/engine_eval_v5n_all.csv) when all 1,580 rows exist, else the non-nested TS-engine rows. Both decision rules are applied out-of-fold:
  v5.1  calibration on AIR only, gate 0.25, no safety rule                (frozen before VEP)
  v6    calibration AIR + VEP-dev ("mixw"), gate 0.35, safety tau 0.6     (frozen before VEP-test)
VEP: stage 1 (v5.1, all 332 clips) and stage 2 (v6, the 195 VEP-test clips, scored once), from results/vep.
usage: python -P research/scripts/final_numbers.py -> results/final_numbers.json
"""
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
from exp_rule6 import decide, intervals  # noqa: E402
from tally_ref.stats import accuracy, proportion  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
RULES = dict(v51=dict(cal="air", G=0.25, tau=None), v6=dict(cal="mixw", G=0.35, tau=0.6))


def nested_engine_rows():
    """Shipped TS engine with the strictly nested fold models (results/fold_models_v5n), all four speeds."""
    import glob
    fs = glob.glob(os.path.join(RES, "engine_eval_v5n", "pred_s*_*.csv"))
    if not fs:
        return None
    P = pd.concat([pd.read_csv(f) for f in fs]).rename(columns={"scale": "dscale"}).rename(columns={"tscale": "scale"})
    refs = pd.read_csv(os.path.join(RES, "runs", "rate_b15_aug_oct.csv"))[["key", "scale", "ref"]]
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))[["key", "subject", "fold", "gt_ann", "gt_fft"]]
    d = P.merge(refs, on=["key", "scale"]).merge(clips, on="key")
    d.to_csv(os.path.join(RES, "engine_eval_v5n_all.csv"), index=False)
    return d


def air_rows():
    d = nested_engine_rows()
    if d is not None and len(d) == 1580:
        src = "engine_nested"
    else:
        d = pd.read_csv(os.path.join(RES, "engine_eval_v5_all.csv"))
        src = "engine_v5"
    d["atag"] = np.where(d.scale == 1, "base", "b15_s" + d.scale.map(lambda s: f"{s:g}"))
    feats = pd.read_csv(os.path.join(RES, "runs", "safety_feats.csv"))
    d = d.merge(feats, on=["key", "atag"])
    d["domain"] = "air"
    return d, src


def vep_dev_rows():
    v = pd.read_csv(os.path.join(RES, "vep", "engine_scored.csv"))
    v = v[v.facility.str.startswith("Institute")].rename(columns={"scale": "dscale"})
    v["atag"] = "vep_base"
    v = v.merge(pd.read_csv(os.path.join(RES, "runs", "safety_feats.csv")), on=["key", "atag"])
    kids = sorted(v.subject.unique())
    v["fold"] = v.subject.map(dict(zip(kids, np.random.default_rng(0).permutation(np.arange(len(kids)) % 6))))
    v["domain"], v["scale"] = "vep", 1.0
    return v


def decisions(d, calls, thr):
    pos = d.ref >= thr
    x = d.assign(call=calls, pos=pos)
    out = {}
    for lab, m in (("pos", pos), ("neg", ~pos)):
        out[lab] = dict(n=int(m.sum()), **{k: int((calls[m.values] == k).sum()) for k in ("fast", "notfast", "recount")})
    out["sens_strict"] = proportion(x, lambda y: (y.call == "fast") & y.pos, lambda y: y.pos)
    out["sens_referral"] = proportion(x, lambda y: (y.call != "notfast") & y.pos, lambda y: y.pos)
    out["sens_cond"] = proportion(x, lambda y: (y.call == "fast") & y.pos, lambda y: (y.call != "recount") & y.pos)
    out["spec_cond"] = proportion(x, lambda y: (y.call == "notfast") & ~y.pos, lambda y: (y.call != "recount") & ~y.pos)
    out["miss"] = proportion(x, lambda y: (y.call == "notfast") & y.pos, lambda y: y.pos)
    out["recount_all"] = float((calls == "recount").mean())
    return out


def main():
    A, src = air_rows()
    V = vep_dev_rows()
    cols = ["key", "subject", "fold", "domain", "scale", "ref", "rr", "dscale", "hL40", "hL50", "hL60"]
    d = pd.concat([A[cols], V[cols]], ignore_index=True)
    ia = np.flatnonzero((d.domain == "air").values)
    res = dict(air_source=src, air={}, air_imci={})
    for name, r in RULES.items():
        hw = intervals(d, r["cal"])
        a = A.copy()
        a["hw90"] = hw[ia]
        a["ok"] = a.hw90 <= r["G"] * a.rr
        a["err"] = (a.rr - a.ref).abs()
        per = {}
        for s, g in a.groupby("scale"):
            per[f"{s:g}"] = dict(all=accuracy(g), accepted=accuracy(g[g.ok]), accept_share=float(g.ok.mean()),
                                 cov90=float((g.err <= g.hw90).mean()),
                                 cov90_accepted=float((g.err <= g.hw90)[g.ok].mean()))
        per["all_speeds"] = dict(all=accuracy(a), accepted=accuracy(a[a.ok]), accept_share=float(a.ok.mean()),
                                 cov90=float((a.err <= a.hw90).mean()))
        res["air"][name] = per
        sub = d.iloc[ia].reset_index(drop=True)
        res["air_imci"][name] = {T: decisions(a, decide(sub, hw[ia], T, r["G"], r["tau"], "L"), T) for T in (40, 50, 60)}
        if name == "v6":
            a[["key", "subject", "fold", "scale", "ref", "rr", "hw90", "ok", "dscale"]].to_csv(
                os.path.join(RES, "runs", "air_v6_rows.csv"), index=False)
    res["vep_stage1_all"] = json.load(open(os.path.join(RES, "vep", "summary.json")))
    res["vep_stage1_test"] = json.load(open(os.path.join(RES, "vep", "stage1_test_summary.json")))
    res["vep_stage2_test"] = json.load(open(os.path.join(RES, "vep", "v6test", "summary_test.json")))
    res["vep_paired"] = json.load(open(os.path.join(RES, "vep", "stage2_paired.json")))
    base = os.path.join(RES, "baselines.json")
    if os.path.exists(base):
        res["baselines"] = json.load(open(base))
    comparison = os.path.join(RES, "v7", "compare_ts.json")
    if os.path.exists(comparison):
        res["v7_development"] = json.load(open(comparison))
        res["release"] = dict(version="v6", model="web/src/engine/models.json", rollback_tag="v6",
                              decision="v7 rejected by the pre-specified AIR 1x regression limit",
                              v7_vep_test_evaluated=False)
    robustness = os.path.join(RES, "robustness_ts", "summary.json")
    if os.path.exists(robustness):
        res["robustness_ts"] = json.load(open(robustness))
    json.dump(res, open(os.path.join(RES, "final_numbers.json"), "w"), indent=1, default=float)
    for name in RULES:
        x = res["air"][name]["1"]
        print(f"{name} AIR 1x ({src}): MAE {x['all']['mae']:.2f} {np.round(x['all']['mae_ci'], 2)} fold-avg "
              f"{x['all']['mae_fold']:.2f} | accepted {x['accept_share']:.2f} MAE {x['accepted']['mae']:.2f} "
              f"cov90 {x['cov90']:.3f}")
        for T, m in res["air_imci"][name].items():
            print(f"   T{T} pos {m['pos']} neg {m['neg']} miss {m['miss']['value']:.3f} strict "
                  f"{m['sens_strict']['value']:.3f} spec_c {m['spec_cond']['value']:.3f} rec {m['recount_all']:.2f}")


if __name__ == "__main__":
    main()
