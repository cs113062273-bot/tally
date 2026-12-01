"""Paired comparison with the AIR-400 authors' own networks, re-run with their code on the same six folds.

Input: per-clip dumps written by the official pipeline (data/sota/out/pred_<name>.csv, TALLY_DUMP hook):
  config name, clip id (e.g. S01_001), dataset, fps, predicted RR, official reference RR (FFT of the label wave).
Tally rows: 1x speed, shipped TS engine with strictly nested fold models (results/engine_eval_v5n_all.csv).
Three references: annotated breaths in Tally's analysed 60-s window (Tally's primary), annotated breaths over the
whole clip (what the baseline sees), and the official FFT reference.
Paired MAE difference with a child-level cluster bootstrap and a Wilcoxon signed-rank test over children.
usage: python -P research/scripts/score_baselines.py effphys=EfficientPhys [deepphys=DeepPhys]
       -> results/baselines.json, results/runs/baselines_clips.csv
"""
import json
import os
import sys

import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref.stats import accuracy, paired  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))


def main(*specs):
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    nested = os.path.join(RES, "engine_eval_v5n_all.csv")
    t = pd.read_csv(nested if os.path.exists(nested) else os.path.join(RES, "engine_eval_v5_all.csv"))
    t = t[t.scale == 1][["key", "rr", "ref"]].rename(columns={"rr": "tally", "ref": "ref_win"})
    d = clips.merge(t, on="key")
    names = []
    for spec in specs:
        tag, label = spec.split("=")
        p = pd.read_csv(os.path.join(ROOT, "data", "sota", "out", f"pred_{tag}.csv"), header=None,
                        names=["cfg", "clip", "dataset", "fps", "pred", "ref_off"])
        # the official loader zero-pads every clip number (S01_001); Tally keys keep AIR-400's own file names (S01_1)
        sub, num = p["clip"].str.rsplit("_", n=1).str[0], p["clip"].str.rsplit("_", n=1).str[1].astype(int)
        p["key"] = p["dataset"] + "_" + sub + "_" + num.map(lambda n: f"{n:03d}").where(p["dataset"] == "AIR_125",
                                                                                     num.astype(str))
        p = p.drop_duplicates("key", keep="last")[["key", "pred", "ref_off"]].rename(
            columns={"pred": tag, "ref_off": f"{tag}_ref"})
        d = d.merge(p, on="key", how="left")
        names.append((tag, label))
    have = d.dropna(subset=[t for t, _ in names])
    out = dict(n_clips=int(len(have)), n_all=int(len(d)), tally_source="nested" if os.path.exists(nested) else "engine",
               methods={})
    for ref in ("ref_win", "gt_ann", "gt_fft"):
        x = have.assign(ref=have[ref])
        out["methods"][ref] = {"Tally": accuracy(x, "tally")}
        for tag, label in names:
            out["methods"][ref][label] = accuracy(x, tag)
            out["methods"][ref][label]["paired_vs_tally"] = paired(x, "tally", tag)
    have.to_csv(os.path.join(RES, "runs", "baselines_clips.csv"), index=False)
    json.dump(out, open(os.path.join(RES, "baselines.json"), "w"), indent=1, default=float)
    for ref, m in out["methods"].items():
        print("reference", ref, "clips", out["n_clips"])
        for k, v in m.items():
            pv = v.get("paired_vs_tally")
            print(f"  {k:14s} MAE {v['mae']:5.2f} [{v['mae_ci'][0]:.2f}, {v['mae_ci'][1]:.2f}] fold-avg {v['mae_fold']:.2f}"
                  f" within2 {v['within2']:.2f}" + (f" | Tally - {k}: {pv['delta']:+.2f} [{pv['delta_ci'][0]:+.2f}, "
                                                    f"{pv['delta_ci'][1]:+.2f}] p_boot {pv['p_boot']:.4f} wilcoxon "
                                                    f"{pv['wilcoxon_p']}" if pv else ""))


if __name__ == "__main__":
    main(*sys.argv[1:])
