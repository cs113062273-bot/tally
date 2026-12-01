"""External validation on VEP with the frozen deployment engine (web/src/engine/models.json, rule frozen in
results/frozen_rule.json before any VEP clip was scored). Every clip is counted, recounts included.

Reports (subject = child, cluster bootstrap 4000 draws):
  accuracy  : all clips and accepted clips; by facility and by IMCI age band
  coverage  : share of references inside the 90% interval (all non-gated clips)
  IMCI      : age-specific cut-off (<2 mo 60, 2-11 mo 50, 12-59 mo 40); FAST / NOT FAST / RECOUNT over the whole
              population; strict, referral and conditional sensitivity; specificity; miss rate
Stage 2 (v6): with a safety tau, NOT FAST also needs h_fast(cut-off) < tau (columns h40/h50/h60 from run_engine.ts).
usage: python -P research/scripts/eval_vep.py <engine.csv> [out.json] [tau|-] [all|dev|test]
"""
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref.stats import accuracy, proportion  # noqa: E402

ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))


TAU = None


def calls(d):
    rec = d.decision != "ok"
    fast = ~rec & (d.rr - d.hw90 >= d.imci_thr)
    notfast = ~rec & (d.rr + d.hw90 < d.imci_thr)
    if TAU is not None:
        h = np.choose((d.imci_thr.values // 10 - 4).astype(int), [d.h40.values, d.h50.values, d.h60.values])
        notfast = notfast & (h < TAU)
    return np.where(fast, "fast", np.where(notfast, "notfast", "recount"))


def imci(d):
    pos = d.fast_ref == 1
    out = {}
    for lab, m in (("pos", pos), ("neg", ~pos)):
        out[lab] = dict(n=int(m.sum()), **{k: float((d.call[m] == k).mean()) for k in ("fast", "notfast", "recount")})
    out["sens_strict"] = proportion(d, lambda x: (x.call == "fast") & (x.fast_ref == 1), lambda x: x.fast_ref == 1)
    out["sens_referral"] = proportion(d, lambda x: (x.call != "notfast") & (x.fast_ref == 1), lambda x: x.fast_ref == 1)
    out["sens_cond"] = proportion(d, lambda x: (x.call == "fast") & (x.fast_ref == 1),
                                  lambda x: (x.call != "recount") & (x.fast_ref == 1))
    out["spec_cond"] = proportion(d, lambda x: (x.call == "notfast") & (x.fast_ref == 0),
                                  lambda x: (x.call != "recount") & (x.fast_ref == 0))
    out["spec_strict"] = proportion(d, lambda x: (x.call == "notfast") & (x.fast_ref == 0), lambda x: x.fast_ref == 0)
    out["miss"] = out["pos"]["notfast"]
    out["recount_all"] = float((d.call == "recount").mean())
    return out


def short(a):
    return {k: (round(v, 3) if isinstance(v, float) else [round(x, 2) for x in v] if isinstance(v, list) else v)
            for k, v in a.items()}


def main(path, out=None, tau="-", subset="all"):
    global TAU
    TAU = None if tau in ("-", None) else float(tau)
    e = pd.read_csv(path)
    idx = pd.read_csv(os.path.join(ROOT, "data", "vep", "index.csv"))
    d = idx.merge(e, on="key", how="inner")
    assert len(d) == len(e), "unmatched keys"
    if subset != "all":
        dev = d.facility.str.startswith("Institute")
        d = d[dev if subset == "dev" else ~dev].reset_index(drop=True)
    print("subset", subset, "tau", TAU)
    d["call"] = calls(d)
    d["ok"] = d.decision == "ok"
    d["band"] = np.where(d.age_m < 2, "<2 mo", np.where(d.age_m < 12, "2-11 mo", "12-59 mo"))
    res = dict(n=len(d), n_children=int(d.subject.nunique()))
    res["all"] = accuracy(d, "rr", "ref")
    res["accepted_share"] = proportion(d, lambda x: x.ok, lambda x: x.ref > -1)
    res["accepted"] = accuracy(d[d.ok], "rr", "ref")
    ins = (d.ref >= d.rr - d.hw90) & (d.ref <= d.rr + d.hw90)
    res["cov90_all"] = float(ins.mean())
    res["cov90_accepted"] = float(ins[d.ok].mean())
    res["octave"] = d.octave.value_counts().to_dict()
    res["by_facility"] = {f: dict(n=len(g), mae=float((g.rr - g.ref).abs().mean()), accepted=float(g.ok.mean()),
                                  mae_acc=float((g.rr - g.ref)[g.ok].abs().mean()) if g.ok.any() else None)
                          for f, g in d.groupby("facility")}
    res["by_band"] = {b: dict(n=len(g), mae=float((g.rr - g.ref).abs().mean()), accepted=float(g.ok.mean()),
                              mae_acc=float((g.rr - g.ref)[g.ok].abs().mean()) if g.ok.any() else None,
                              n_fast=int(g.fast_ref.sum())) for b, g in d.groupby("band")}
    res["by_ref_rate"] = {str(b): dict(n=len(g), mae=float((g.rr - g.ref).abs().mean()), accepted=float(g.ok.mean()),
                                       bias=float((g.rr - g.ref).mean()))
                          for b, g in d.groupby(pd.cut(d.ref, [0, 40, 50, 60, 200], right=False), observed=True)}
    res["imci"] = imci(d)
    # fixed cut-offs as in the AIR-400 analysis
    res["fixed_cutoffs"] = {}
    for thr in (40, 50, 60):
        dd = d.assign(imci_thr=thr, fast_ref=(d.ref >= thr).astype(int))
        dd["call"] = calls(dd)
        res["fixed_cutoffs"][thr] = imci(dd)
    print("VEP n", res["n"], "children", res["n_children"])
    print("all     ", short({k: res["all"][k] for k in ("mae", "mae_ci", "medae", "within2", "within5", "bias", "loa")}))
    print("accepted", round(res["accepted_share"]["value"], 3),
          short({k: res["accepted"][k] for k in ("mae", "mae_ci", "within2", "bias", "loa")}))
    print("cov90 all", round(res["cov90_all"], 3), "accepted", round(res["cov90_accepted"], 3), "octave", res["octave"])
    for k, v in res["by_facility"].items():
        print("  facility", k, short(v))
    for k, v in res["by_band"].items():
        print("  band", k, short(v))
    for k, v in res["by_ref_rate"].items():
        print("  ref", k, short(v))
    m = res["imci"]
    print("IMCI age-specific: pos", m["pos"], "\n   neg", m["neg"])
    for k in ("sens_strict", "sens_referral", "sens_cond", "spec_cond", "spec_strict"):
        print("  ", k, round(m[k]["value"], 3), [round(x, 3) for x in m[k]["ci"]], f"{m[k]['num']}/{m[k]['den']}")
    for thr, m in res["fixed_cutoffs"].items():
        print(f"  thr {thr}: pos n {m['pos']['n']} fast {m['pos']['fast']:.2f} miss {m['miss']:.3f} rec "
              f"{m['pos']['recount']:.2f} | sens cond {m['sens_cond']['value']:.3f} spec cond "
              f"{m['spec_cond']['value']:.3f} | recount all {m['recount_all']:.2f}")
    d.drop(columns=["path"]).to_csv(path.replace(".csv", "_scored.csv" if subset == "all" else f"_{subset}_scored.csv"),
                                    index=False)
    if out and out != "-":
        json.dump(res, open(out, "w"), indent=1, default=float)


if __name__ == "__main__":
    main(*sys.argv[1:])
