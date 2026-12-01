"""Paired cluster-bootstrap comparison of v7 candidates against the h1w arbiter (v6-equivalent estimator).
usage: python -P research/v7/compare.py   -> results/v7/compare.json"""
import json, os, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, HERE); sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from tally_ref import stats
import cands_sel as S
from cands import HYP, REL, CTX, WIN
RES = os.path.join(HERE, "..", "..", "results")
run = sys.argv[1] if len(sys.argv) > 1 else "h1w"
d, C = S.load(run, "nohist")
base = d[["key", "tag", "subject", "domain", "scale", "ref", "rr"]].rename(columns={"rr": "h1w_arb"})
v6 = pd.read_csv(os.path.join(RES, "runs", "v6_v6a.csv"))[["key", "scale", "domain", "rr"]].rename(columns={"rr": "v6a"})
base = base.merge(v6, on=["key", "scale", "domain"], how="left")
# arbiter + activity context (act_med, act_p90), AIR+VEP training
sys.argv = [sys.argv[0], os.path.join(RES, "v7", "runs", run + ".csv")]
cx = pd.read_csv(os.path.join(RES, "v7", "context_h0_base.csv"))
dd = d.merge(cx, on=["key", "tag"], how="left")
from exp_octave import arb_features, clf, TAG_LIST
from export_v5 import arb_labels
from tally_ref import octave
X = pd.concat([arb_features(dd), dd[["act_med", "act_p90"]]], axis=1); y = arb_labels(dd)
R = np.stack([dd[f"{t}_rc"].where(np.isfinite(dd[f"{t}_rc"]), c * dd.rr_peak).values for t, c in octave.TAGS.items()], 1)
P = np.zeros((len(dd), 3))
for k in range(6):
    tr, te = (dd.fold != k).values, (dd.fold == k).values
    m = clf().fit(X[tr], y[tr]); P[np.ix_(te, m.classes_)] = m.predict_proba(X[te])
for j, t in enumerate(TAG_LIST):
    P[dd[f"{t}_valid"].values == 0, j] = 0
base["arb_ctx"] = R[np.arange(len(dd)), P.argmax(1)]
for nm, fn, F in (("pt", S.pointwise, HYP + REL + CTX), ("pw", S.pairwise, HYP + REL + CTX), ("pw_win", S.pairwise, HYP + REL + CTX + WIN)):
    b = S.pick(C, fn(C, F))[["key", "tag", "rate"]].rename(columns={"rate": nm})
    base = base.merge(b, on=["key", "tag"], how="left")
base.to_csv(os.path.join(RES, "v7", f"compare_{run}.csv"), index=False)
out = {}
for dom, m in (("vep_dev", base.domain == "vep"), ("air_1x", (base.domain == "air") & (base.scale == 1)), ("air_all", base.domain == "air")):
    g = base[m]
    for c in ("v6a", "h1w_arb", "arb_ctx", "pt", "pw", "pw_win"):
        e = (g[c] - g.ref).abs()
        out[f"{dom}/{c}/mae"] = round(float(e.mean()), 3)
    for c in ("arb_ctx", "pt", "pw", "pw_win"):
        p = stats.paired(g, c, "v6a")
        out[f"{dom}/{c}_vs_v6a"] = p
        print(dom, c, "vs v6a", p)
json.dump(out, open(os.path.join(RES, "v7", f"compare_{run}.json"), "w"), indent=1, default=float)
for k, v in out.items():
    if k.endswith("/mae"): print(k, v)
