"""Arbiter variants on fixed block-stage rows (a harness run CSV). Cross-fitted by fold over both domains.
usage: python -P research/v7/arb_study.py results/v7/runs/h0_base.csv"""
import sys, os
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from exp_octave import arb_features, clf, TAG_LIST
from export_v5 import arb_labels
from tally_ref import octave

def run(d, train, wv=1.0, extra=None, restrict=None):
    X = arb_features(d)
    if extra is not None:
        X = pd.concat([X, extra], axis=1)
    y = arb_labels(d)
    R = np.stack([d[f"{t}_rc"].where(np.isfinite(d[f"{t}_rc"]), c * d.rr_peak).values for t, c in octave.TAGS.items()], 1)
    w = np.where(d.domain == "vep", wv, 1.0)
    P = np.zeros((len(d), 3))
    for k in range(6):
        tr, te = (train & (d.fold != k)).values, (d.fold == k).values
        m = clf().fit(X[tr], y[tr], sample_weight=w[tr])
        P[np.ix_(te, m.classes_)] = m.predict_proba(X[te])
    for j, t in enumerate(TAG_LIST):
        P[d[f"{t}_valid"].values == 0, j] = 0
    if restrict is not None:
        P = P * restrict
    ch = P.argmax(1)
    return R[np.arange(len(d)), ch]

def report(name, d, rr):
    e = (rr - d.ref).abs()
    out = [name]
    for dom, m in (("air1x", (d.domain == "air") & (d.scale == 1)), ("air_all", d.domain == "air"), ("vep", d.domain == "vep"),
                   ("vep>=50", (d.domain == "vep") & (d.ref >= 50))):
        out.append(f"{dom} {e[m].mean():.2f}")
    print(" | ".join(out))

d = pd.read_csv(sys.argv[1])
air = d.domain == "air"
report("AIR-only arbiter", d, run(d, air))
report("AIR+VEP arbiter", d, run(d, pd.Series(True, index=d.index)))
report("AIR+VEP arbiter, VEP w5", d, run(d, pd.Series(True, index=d.index), 5.0))
# no half option (keep detected or double)
nohalf = np.array([[0, 1, 1]] * len(d))
report("AIR-only, no half", d, run(d, air, restrict=nohalf))
report("AIR+VEP, no half", d, run(d, pd.Series(True, index=d.index), restrict=nohalf))

# rate-free activity context (results/v7/context_<run>.csv)
cpath = os.path.join(HERE, "..", "..", "results", "v7", "context_" + os.path.basename(sys.argv[1]))
if os.path.exists(cpath):
    c = pd.read_csv(cpath)
    cx = d[["key", "tag"]].merge(c, on=["key", "tag"], how="left")
    for cols in (["act_med", "act_p90"], ["act_med", "act_p90", "imp_med"], ["act_med", "act_p90", "imp_med", "jumps", "cam"]):
        ex = cx[cols].reset_index(drop=True); ex.index = d.index
        report(f"AIR-only +ctx {'/'.join(cols)}", d, run(d, air, extra=ex))
        report(f"AIR+VEP +ctx {'/'.join(cols)}", d, run(d, pd.Series(True, index=d.index), extra=ex))
