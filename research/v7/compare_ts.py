"""v6 vs v7 acceptance test (results/vep/PROTOCOL.md, v7 protocol item 3). Both engines are the TypeScript engine on
identical clips; every clip is scored by a model fitted without its fold.
  v6 AIR      results/engine_eval_v5n_all.csv      (fold models, strictly nested v5 estimator + v6 rule)
  v6 VEP-dev  results/vep/engine_scored.csv        (rates from the shared estimator, decisions recomputed out of fold)
  v7 AIR/VEP  results/engine_eval_v7/*.csv         (fold models from the strictly nested v7 build)
Accept v7 if: VEP-dev MAE lower with the paired cluster-bootstrap 95 % CI excluding 0; AIR 1x and AIR all-speed MAE
not worse by more than 0.3; VEP-dev recount rate (at each version's own rule) not higher than v6's.
VEP-test is not loaded.
usage: python -P research/v7/compare_ts.py -> results/v7/compare_ts.json"""
import json, os, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from exp_rule6 import decide, intervals
from final_numbers import RULES, vep_dev_rows
from tally_ref.stats import accuracy, paired, proportion

RES = os.path.join(HERE, "..", "..", "results")
E7 = os.path.join(RES, "engine_eval_v7")


def calls(d, thr, tau):
    rec = (d.decision != "ok").values
    fast = ~rec & (d.rr - d.hw90 >= thr).values
    notfast = ~rec & (d.rr + d.hw90 < thr).values
    if tau is not None:
        h = d[["h40", "h50", "h60"]].values[np.arange(len(d)), np.clip((np.asarray(thr) // 10 - 4).astype(int), 0, 2)]
        notfast &= h < tau
    return np.where(fast, "fast", np.where(notfast, "notfast", "recount"))


def triage(d, pos):
    c = d.call
    x = d.assign(pos=pos)
    return dict(recount=float((c == "recount").mean()),
                miss=proportion(x, lambda z: (z.call == "notfast") & z.pos, lambda z: z.pos)["value"],
                strict_sens=proportion(x, lambda z: (z.call == "fast") & z.pos, lambda z: z.pos)["value"],
                spec_committed=proportion(x, lambda z: (z.call == "notfast") & ~z.pos,
                                          lambda z: (z.call != "recount") & ~z.pos)["value"])


def main():
    rule6 = RULES["v6"]
    tau6 = rule6["tau"]
    rule7 = json.load(open(os.path.join(RES, "v7", "rule_v7.json")))["chosen"]
    tau7 = rule7["tau"]
    a6 = pd.read_csv(os.path.join(RES, "engine_eval_v5n_all.csv"))
    meta = a6[["key", "scale", "ref", "subject", "fold"]]
    a7 = pd.concat([pd.read_csv(os.path.join(E7, f"air_s{s:g}.csv")) for s in (1, 0.6, 1.5, 2)], ignore_index=True)
    a7 = a7.drop(columns=["scale"]).rename(columns={"tscale": "scale"}).merge(meta, on=["key", "scale"])
    v6 = vep_dev_rows()
    vm = v6[["key", "ref", "subject", "imci_thr", "fast_ref"]]
    v7 = pd.read_csv(os.path.join(E7, "vepdev.csv")).merge(vm, on="key")
    assert len(v7) == len(v6) == 137 and len(a7) == len(a6) == 1580, (len(v7), len(a7))
    out = dict(rule_v7=dict(cal=rule7["cal"], G=rule7["G"], tau=tau7), tau_v6=tau6)
    # accuracy, paired (negative delta favours v7)
    for nm, x6, x7 in (("air_1x", a6[a6.scale == 1], a7[a7.scale == 1]), ("air_all", a6, a7), ("vep_dev", v6, v7)):
        on = ["key", "scale"] if "air" in nm else ["key"]
        m = x6[on + ["rr", "ref", "subject"] + (["fold"] if "air" in nm else [])].merge(
            x7[on + ["rr"]].rename(columns={"rr": "rr7"}), on=on)
        out[nm] = dict(n=int(len(m)), v6=accuracy(m, "rr"), v7=accuracy(m, "rr7"), paired_v7_minus_v6=paired(m, "rr7", "rr"))
    # The historical VEP rows store stage-1 decisions. Cross-fit the v6 interval and apply its own rule.
    features = pd.read_csv(os.path.join(RES, "runs", "safety_feats.csv"))
    air = a6.assign(domain="air", atag=np.where(a6.scale == 1, "base", "b15_s" + a6.scale.map(lambda s: f"{s:g}")))
    air = air.merge(features, on=["key", "atag"], validate="one_to_one")
    assert len(air) == len(a6)
    calibration = pd.concat([air, v6], ignore_index=True)
    hw90 = intervals(calibration, rule6["cal"])[len(air):]
    v6["call"] = decide(v6, hw90, v6.imci_thr.values, rule6["G"], tau6, "L")
    v7["call"] = calls(v7, v7.imci_thr.values, tau7)
    out["vep_triage"] = dict(v6=triage(v6, v6.fast_ref.values == 1), v7=triage(v7, v7.fast_ref.values == 1))
    # AIR triage, all four speeds. v6 numbers come from final_numbers.json (the frozen v6 rule on the nested rows);
    # engine_eval_v5n_all.csv carries the older v5 decisions, so its decision column is not used here.
    fn = json.load(open(os.path.join(RES, "final_numbers.json")))["air_imci"]["v6"]
    out["air_triage"] = {}
    for T in (40, 50, 60):
        x = a7.copy()
        x["call"] = calls(x, np.full(len(x), T), tau7)
        f = fn[str(T)]
        out["air_triage"][str(T)] = dict(
            v6=dict(recount=(f["pos"]["recount"] + f["neg"]["recount"]) / (f["pos"]["n"] + f["neg"]["n"]),
                    miss=f["miss"]["value"], strict_sens=f["sens_strict"]["value"], spec_committed=f["spec_cond"]["value"]),
            v7=triage(x, (x.ref >= T).values))
    # acceptance
    pv = out["vep_dev"]["paired_v7_minus_v6"]
    crit = dict(vep_lower_ci_excl_0=pv["delta_ci"][1] < 0,
                air1x_not_worse_0_3=out["air_1x"]["v7"]["mae"] - out["air_1x"]["v6"]["mae"] <= 0.3,
                airall_not_worse_0_3=out["air_all"]["v7"]["mae"] - out["air_all"]["v6"]["mae"] <= 0.3,
                vep_recount_not_higher=out["vep_triage"]["v7"]["recount"] <= out["vep_triage"]["v6"]["recount"])
    out["criteria"] = crit
    out["accept_v7"] = all(crit.values())
    json.dump(out, open(os.path.join(RES, "v7", "compare_ts.json"), "w"), indent=1, default=float)
    for nm in ("air_1x", "air_all", "vep_dev"):
        o = out[nm]; p = o["paired_v7_minus_v6"]
        print(f"{nm:8s} n={o['n']:4d} v6 {o['v6']['mae']:.3f} v7 {o['v7']['mae']:.3f}  delta {p['delta']:+.3f} "
              f"[{p['delta_ci'][0]:+.3f}, {p['delta_ci'][1]:+.3f}] p={p['p_boot']:.4f}")
    print("VEP triage", {k: {a: round(b, 3) for a, b in v.items()} for k, v in out["vep_triage"].items()})
    for T, r in out["air_triage"].items():
        print("AIR", T, {k: {a: round(b, 3) for a, b in v.items()} for k, v in r.items()})
    print("criteria", crit, "ACCEPT" if out["accept_v7"] else "REJECT")


if __name__ == "__main__":
    main()
