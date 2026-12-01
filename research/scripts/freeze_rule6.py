"""Freeze the stage-2 (v6) decision rule before VEP-test is scored.

Chosen by the pre-registered criterion in results/vep/PROTOCOL.md (exp_rule6.py -> results/runs/rule6.json):
  calibration  "mixw": AIR-400 out-of-fold rows (4 speeds) + VEP-dev rows, VEP-dev weighted to half the total weight,
               symmetric Mondrian bins on predicted rate [20, 32, 45], weighted quantile with finite-sample correction
  gate         RECOUNT if hw90 > 0.35 * rr
  safety       NOT FAST only if h_fast(T) < 0.6, where h_fast(T) = max of the learned consensus spectrum at
               f >= T/60 (inner band) divided by its overall max (inner band)
  decision     FAST if lo90 >= T; NOT FAST if hi90 < T and the safety condition holds; else RECOUNT
Deployed quantiles use all rows (no cross-fitting). Block, arbiter and difficulty models are unchanged from v5.
Writes web/src/engine/models.json (mondrian, gate, safety, version) and results/frozen_rule6.json.
usage: python -P research/scripts/freeze_rule6.py
"""
import datetime
import json
import os
import subprocess

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
TALLY = os.path.abspath(os.path.join(HERE, "..", ".."))
EDGES = [20, 32, 45]
GATE = 0.35
TAU = 0.6


def wq(s, w, level):
    o = np.argsort(s)
    s, w = s[o], w[o]
    c = np.cumsum(w) / w.sum()
    n_eff = w.sum() ** 2 / (w ** 2).sum()
    lv = min(1.0, level * (1 + 1 / n_eff))
    return float(s[min(len(s) - 1, np.searchsorted(c, lv))])


def main():
    air = pd.read_csv(os.path.join(TALLY, "results", "engine_eval_v5_all.csv"))
    vep = pd.read_csv(os.path.join(TALLY, "results", "vep", "engine_scored.csv"))
    vep = vep[vep.facility.str.startswith("Institute")]
    rr = np.r_[air.rr.values, vep.rr.values]
    s = np.r_[((air.rr - air.ref).abs() / air.dscale).values, ((vep.rr - vep.ref).abs() / vep.scale).values]
    w = np.r_[np.ones(len(air)), np.full(len(vep), len(air) / len(vep))]
    b = np.digitize(rr, EDGES)
    q = {L: [] for L in ("80", "90", "95")}
    n_air, n_vep = [], []
    for bi in range(len(EDGES) + 1):
        m = b == bi
        n_air.append(int(m[:len(air)].sum()))
        n_vep.append(int(m[len(air):].sum()))
        for L in q:
            q[L].append(wq(s[m], w[m], int(L) / 100))
    mp = os.path.join(TALLY, "web", "src", "engine", "models.json")
    m = json.load(open(mp))
    m["mondrian"] = dict(edges=EDGES, q=q)
    m["gate"] = GATE
    m["safety"] = dict(tau=TAU)
    m["version"] = "v6"
    json.dump(m, open(mp, "w"), separators=(",", ":"))
    head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=TALLY, capture_output=True, text=True).stdout
    rule = dict(edges=EDGES, q=q, n_air=n_air, n_vep_dev=n_vep, gate=GATE, safety_tau=TAU, calibration="mixw",
                selection="results/runs/rule6.json", frozen_at=datetime.datetime.now().isoformat(timespec="seconds"),
                parent_commit=head.strip(), vep_test_scored=False)
    json.dump(rule, open(os.path.join(TALLY, "results", "frozen_rule6.json"), "w"), indent=1)
    print(json.dumps(rule, indent=1))


if __name__ == "__main__":
    main()
