"""Score the shipped TS engine (v5, leave-one-fold-out models) at every time scale.
Inputs: results/engine_eval_v5/pred_s{scale}_*.csv, references from the rate study (60 / mean annotated interval
inside each scaled window). Writes results/engine_eval_v5.json and results/rate_study.json (for the web page)."""
import glob
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref.evaluate import cluster_bootstrap_ci, fmt, summary  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
clips = pd.read_csv(os.path.join(RES, "clips.csv"))
refs = pd.read_csv(os.path.join(RES, "runs", "rate_b15_aug_oct.csv"))[["key", "scale", "ref"]]
P = []
for f in glob.glob(os.path.join(RES, "engine_eval_v5", "pred_s*_*.csv")):
    P.append(pd.read_csv(f))
P = pd.concat(P).rename(columns={"scale": "dscale"}).rename(columns={"tscale": "scale"})
d = P.merge(refs, on=["key", "scale"]).merge(clips[["key", "subject", "fold", "gt_ann", "gt_fft"]], on="key")
d["consensus"] = (d.gt_ann - d.gt_fft).abs() <= 2
d["ok"] = d.decision == "ok"
d["err"] = d.rr - d.ref
d["ae"] = d.err.abs()
out, rate = {"n": int(len(d))}, {"scales": []}
for s, g in d.groupby("scale"):
    st = summary(g, "rr", "ref")
    st["mae_ci"] = list(cluster_bootstrap_ci(g, "rr", "ref"))
    acc = g[g.ok]
    sa = summary(acc, "rr", "ref")
    row = dict(scale=float(s), ref_mean=float(g.ref.mean()), ref_min=float(g.ref.min()), ref_max=float(g.ref.max()),
               all=st, accepted=sa, accept=float(g.ok.mean()),
               cov={L: float((g.ae <= g["hw" + L]).mean()) for L in ("80", "90", "95")},
               halved=float((g.rr / g.ref < 0.65).mean()), halved_acc=float((acc.rr / acc.ref < 0.65).mean()),
               doubled=float((g.rr / g.ref > 1.5).mean()), doubled_acc=float((acc.rr / acc.ref > 1.5).mean()),
               consensus=summary(g[g.consensus], "rr", "ref"))
    out[f"x{s:g}"] = row
    rate["scales"].append(row)
    print(f"x{s:g}: {fmt(st)}\n      accepted {100 * g.ok.mean():.0f}%: {fmt(sa)} | cov90 {row['cov']['90']:.3f}")
a = d[d.ok]
imci = []
for thr in (40, 50, 60):
    tp = ((a.rr >= thr) & (a.ref >= thr)).sum(); fn = ((a.rr < thr) & (a.ref >= thr)).sum()
    tn = ((a.rr < thr) & (a.ref < thr)).sum(); fp = ((a.rr >= thr) & (a.ref < thr)).sum()
    pos = d.ref >= thr
    imci.append(dict(thr=thr, positives=int(pos.sum()), negatives=int((~pos).sum()),
                     sens=float(tp / max(tp + fn, 1)), spec=float(tn / max(tn + fp, 1)),
                     tp=int(tp), fn=int(fn), tn=int(tn), fp=int(fp),
                     recount_pos=float(1 - d[pos].ok.mean()), recount_neg=float(1 - d[~pos].ok.mean())))
    print(f"fast >= {thr}: sens {imci[-1]['sens']:.3f} spec {imci[-1]['spec']:.3f} (TP {tp} FN {fn} TN {tn} FP {fp}) "
          f"recount pos {imci[-1]['recount_pos']:.2f} neg {imci[-1]['recount_neg']:.2f}")
rate["imci"] = imci
rate["all_scales"] = dict(mae=float(d.ae.mean()), accept=float(d.ok.mean()), acc_mae=float(a.ae.mean()),
                          cov90=float((d.ae <= d.hw90).mean()), acc_halved=float((a.rr / a.ref < 0.65).mean()))
rate["points"] = [dict(r=round(r.ref, 1), e=round(r.rr, 1), ok=bool(r.ok), s=float(r.scale)) for r in d.itertuples()]
json.dump(out, open(os.path.join(RES, "engine_eval_v5.json"), "w"), indent=1, default=float)
json.dump(rate, open(os.path.join(RES, "rate_study.json"), "w"), separators=(",", ":"), default=float)
d.to_csv(os.path.join(RES, "engine_eval_v5_all.csv"), index=False)
