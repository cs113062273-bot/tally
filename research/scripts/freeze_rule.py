"""Freeze the uncertainty + decision rule BEFORE any external data is scored.

Rule (chosen in exp_calib.py on AIR-400 out-of-fold engine rows at all four speeds; no candidate met the
pre-specified miss <= 5% criterion at every cut-off, so the one with the lowest worst-case miss among those with
acceptable coverage and recount burden was taken and the shortfall is reported):
  interval   rr +- q_L[bin] * s        s = difficulty-model scale, bin = predicted rate in [0,20,32,45,inf)
  gate       RECOUNT if hw90 > 0.25 * rr  (signal too uncertain to read at all)
  decision   at cut-off T: FAST if lo90 >= T, NOT FAST if hi90 < T, else RECOUNT (borderline)
Quantiles use ALL AIR-400 out-of-fold rows (every fold, every speed); the deployed models are trained on all folds.
Writes the rule into web/src/engine/models.json (key "mondrian", "gate") and results/frozen_rule.json.
usage: python -P research/scripts/freeze_rule.py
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
GATE = 0.25


def cq(s, level):
    s = np.sort(s)
    return float(s[min(len(s), int(np.ceil((len(s) + 1) * level))) - 1])


def main():
    d = pd.read_csv(os.path.join(TALLY, "results", "engine_eval_v5_all.csv"))
    score = (d.rr - d.ref).abs() / d.dscale
    b = np.digitize(d.rr, EDGES)
    q = {L: [] for L in ("80", "90", "95")}
    n = []
    for bi in range(len(EDGES) + 1):
        m = b == bi
        n.append(int(m.sum()))
        for L in q:
            q[L].append(cq(score[m].values, int(L) / 100))
    rule = dict(edges=EDGES, q=q, n=n, gate=GATE, source="results/engine_eval_v5_all.csv (AIR-400 OOF, 4 speeds)")
    mp = os.path.join(TALLY, "web", "src", "engine", "models.json")
    m = json.load(open(mp))
    m["mondrian"] = dict(edges=EDGES, q=q)
    m["gate"] = GATE
    json.dump(m, open(mp, "w"), separators=(",", ":"))
    head = subprocess.run(["git", "rev-parse", "--short", "HEAD"], cwd=TALLY, capture_output=True, text=True).stdout
    rule.update(frozen_at=datetime.datetime.now().isoformat(timespec="seconds"), parent_commit=head.strip(),
                external_data_scored=False)
    json.dump(rule, open(os.path.join(TALLY, "results", "frozen_rule.json"), "w"), indent=1)
    print(json.dumps(rule, indent=1))


if __name__ == "__main__":
    main()
