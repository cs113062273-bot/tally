"""Bundle evaluation results for the web Evidence page -> web/src/data/evidence.json.

Headline numbers come from results/final_numbers.json (research/scripts/final_numbers.py), so the page, README and
Devpost text share one source and one statistical convention (pooled clip MAE, child-level cluster bootstrap CI).
AIR-400 clip rows: strictly nested leave-one-fold-out predictions with the shipped v6 rule applied out-of-fold
(results/runs/air_v6_rows.csv). VEP: stage 1 (frozen v5.1, all 332) and stage 2 (v6, the 195 VEP-test clips).
"""
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref.stats import accuracy  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
OUT = os.path.join(HERE, "..", "..", "web", "src", "data", "evidence.json")


def r3(x):
    if isinstance(x, dict):
        return {k: r3(v) for k, v in x.items()}
    if isinstance(x, list):
        return [r3(v) for v in x]
    return round(x, 4) if isinstance(x, float) else x


def calls_table(m):
    return dict(pos=m["pos"], neg=m["neg"], miss=m["miss"]["value"], strict=m["sens_strict"]["value"],
                referral=m["sens_referral"]["value"], spec_c=m["spec_cond"]["value"], recount=m["recount_all"])


def main():
    fn = json.load(open(os.path.join(RES, "final_numbers.json")))
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    rows = pd.read_csv(os.path.join(RES, "runs", "air_v6_rows.csv"))
    # reference: annotated breaths inside the analysed 60-s window (same as every other table)
    d = clips.drop(columns=["subject", "fold"]).merge(rows[rows.scale == 1], on="key")
    d["consensus"] = (d.gt_ann - d.gt_fft).abs() <= 2
    d["u"] = d.dscale  # difficulty-model uncertainty score (out-of-fold)
    d["err"] = d.rr - d.ref
    names = {s: f"{'A' if s.startswith('AIR_125') else 'B'}{s[-2:]}" for s in sorted(d.subject.unique())}
    a1 = fn["air"]["v6"]["1"]
    out = dict(
        n_clips=int(len(d)), n_subjects=int(d.subject.nunique()), air_source=fn["air_source"],
        all=a1["all"], consensus=accuracy(d[d.consensus]), accepted=a1["accepted"],  # same rows as final_numbers
        accept_rate=float(d.ok.mean()), cov90=a1["cov90"],
        constant_baseline=float(pd.concat([(g.ref - d[d.fold != f].ref.mean()).abs() for f, g in d.groupby("fold")]).mean()),
        clips=[dict(k=r.key, s=names[r.subject], ref=round(r.ref, 2), fft=round(r.gt_fft, 2), rr=round(r.rr, 2),
                    hw=round(r.hw90, 2), ok=bool(r.ok), c=bool(r.consensus), u=round(r.u, 4)) for r in d.itertuples()],
        subjects=[dict(s=names[s], n=int(len(g)), mae=float(g.err.abs().mean()),
                       cov90=float((g.err.abs() <= g.hw90).mean()), accept=float(g.ok.mean()))
                  for s, g in d.groupby("subject")],
    )
    # rules on AIR-400 (all four speeds, out-of-fold)
    out["rules"] = {name: dict(
        scales={s: dict(mae=v["all"]["mae"], accept=v["accept_share"], acc_mae=v["accepted"]["mae"], cov90=v["cov90"])
                for s, v in fn["air"][name].items() if s != "all_speeds"},
        imci={T: calls_table(m) for T, m in fn["air_imci"][name].items()}) for name in ("v51", "v6")}
    allr = pd.read_csv(os.path.join(RES, "runs", "air_v6_rows.csv"))
    out["rate_points"] = [dict(r=round(r.ref, 1), e=round(r.rr, 1), ok=bool(r.ok), s=float(r.scale)) for r in allr.itertuples()]
    out["rate_scales"] = {f"{s:g}": dict(ref_mean=float(g.ref.mean()), ref_min=float(g.ref.min()), ref_max=float(g.ref.max()))
                          for s, g in allr.groupby("scale")}
    # VEP
    s1 = fn["vep_stage1_all"]
    out["vep"] = dict(
        n=s1["n"], facilities=3,
        stage1=dict(all={k: s1["all"][k] for k in ("mae", "mae_ci", "medae", "within2", "within5", "bias")},
                    accepted_share=s1["accepted_share"]["value"], by_ref_rate=s1["by_ref_rate"],
                    by_facility=s1["by_facility"], imci=calls_table_vep(s1["imci"])),
        test=dict(n=fn["vep_stage2_test"]["n"],
                  all={k: fn["vep_stage2_test"]["all"][k] for k in ("mae", "mae_ci", "medae", "within2")},
                  s1=dict(imci=calls_table_vep(fn["vep_stage1_test"]["imci"]), cov90=fn["vep_paired"]["cov90"]["s1"]),
                  s2=dict(imci=calls_table_vep(fn["vep_stage2_test"]["imci"]), cov90=fn["vep_paired"]["cov90"]["s2"],
                          acc_mae=fn["vep_stage2_test"]["accepted"]["mae"],
                          accepted_share=fn["vep_stage2_test"]["accepted_share"]["value"]),
                  paired=fn["vep_paired"]),
    )
    t = pd.read_csv(os.path.join(RES, "vep", "v6test", "engine_test_scored.csv"))
    with open(os.path.join(RES, "vep", "review_policy.json"), encoding="utf-8") as policy:
        out["vep"]["review_policy"] = json.load(policy)
    with open(os.path.join(RES, "browser_review_policy", "desktop.json"), encoding="utf-8") as workflow:
        timing = json.load(workflow)["recorded_video"]
        out["workflow_check"] = {k: timing[k] for k in ("sequential_seconds", "alongside_seconds")}
    short = {f: ("Upazila Health Complex" if "Upazila" in f else "Community Clinic" if "Community" in f else f)
             for f in t.facility.unique()}
    out["vep"]["points"] = [dict(r=round(r.ref, 1), e=round(r.rr, 1), ok=r.call != "recount", s=1, t=short[r.facility])
                            for r in t.itertuples()]
    if "baselines" in fn:
        out["baselines"] = fn["baselines"]
    if "v7_development" in fn:
        out["v7_development"] = fn["v7_development"]
        out["release"] = fn["release"]
    if "robustness_ts" in fn:
        out["robustness_ts"] = fn["robustness_ts"]
    json.dump(r3(out), open(OUT, "w"), separators=(",", ":"), default=float)
    print({k: v for k, v in out.items() if k not in ("clips", "subjects", "rate_points", "vep", "rules")})


def calls_table_vep(m):
    return dict(pos=m["pos"], neg=m["neg"], miss=m["miss"], strict=m["sens_strict"]["value"],
                referral=m["sens_referral"]["value"], spec_c=m["spec_cond"]["value"], recount=m["recount_all"],
                strict_n=[m["sens_strict"]["num"], m["sens_strict"]["den"]])


if __name__ == "__main__":
    main()
