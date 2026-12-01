"""Stage 1 (v5.1) vs stage 2 (v6) on the same VEP-test clips: decision tables and exact McNemar tests.
usage: python -P research/scripts/vep_paired.py -> results/vep/stage2_paired.json
"""
import json
import os

import pandas as pd
from scipy.stats import binomtest

RES = os.path.join(os.path.dirname(__file__), "..", "..", "results", "vep")


def main():
    a = pd.read_csv(os.path.join(RES, "engine_test_scored.csv"))[["key", "fast_ref", "call", "ok", "hw90", "rr", "ref"]]
    b = pd.read_csv(os.path.join(RES, "v6test", "engine_test_scored.csv"))[["key", "call", "ok", "hw90"]]
    d = a.merge(b, on="key", suffixes=("_s1", "_s2"))
    out = dict(n=len(d))
    for lab, m in (("pos", d.fast_ref == 1), ("neg", d.fast_ref == 0)):
        out[lab] = pd.crosstab(d.call_s1[m], d.call_s2[m]).to_dict()
    for name, ev in (("miss", lambda c: c == "notfast"), ("strict", lambda c: c == "fast")):
        p = d[d.fast_ref == 1]
        x1, x2 = ev(p.call_s1), ev(p.call_s2)
        b10, b01 = int((x1 & ~x2).sum()), int((~x1 & x2).sum())
        out[name] = dict(s1=int(x1.sum()), s2=int(x2.sum()), n=len(p), discordant=[b10, b01],
                         mcnemar_p=binomtest(b10, b10 + b01).pvalue if b10 + b01 else 1.0)
    cov = lambda hw: float(((d.rr - d.ref).abs() <= hw).mean())
    out["cov90"] = dict(s1=cov(d.hw90_s1), s2=cov(d.hw90_s2))
    out["recount_all"] = dict(s1=float((d.call_s1 == "recount").mean()), s2=float((d.call_s2 == "recount").mean()))
    json.dump(out, open(os.path.join(RES, "stage2_paired.json"), "w"), indent=1, default=str)
    print(json.dumps(out, indent=1, default=str))


if __name__ == "__main__":
    main()
