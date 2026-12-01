"""Clinical decision analysis over the whole population (recounts included).

Every clip at every speed is classified against a fast-breathing cut-off thr into
  FAST, NOT FAST or RECOUNT, and cross-tabulated against the reference (ref >= thr).
Policies
  fixed      : RECOUNT if hw90 > 4/min (v5 as shipped); else FAST if rr >= thr
  interval   : FAST if rr - hw >= thr, NOT FAST if rr + hw < thr, else RECOUNT   (hw at level L)
  gated      : interval rule, plus RECOUNT whenever hw90 > G * rr (quality gate, relative)
Reported per policy and cut-off: share of positives called FAST / NOT FAST / RECOUNT (the miss rate is NOT FAST
among positives), the same for negatives, conditional sensitivity/specificity, and two whole-population views:
  strict sensitivity  = FAST / all positives                (recount counted as a miss)
  referral sensitivity= (FAST + RECOUNT) / all positives    (recount leads to a recount or referral, not a miss)
usage: python research/scripts/exp_decision.py <csv with rr, hw80, hw90, hw95, ref, subject>
"""
import json
import os
import sys

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref.stats import proportion  # noqa: E402

THRS = (40, 50, 60)


def decide(d, policy, thr, level="90", gate=None):
    hw = d[f"hw{level}"]
    if policy == "fixed":
        rec = d.hw90 > 4.0
        fast = (~rec) & (d.rr >= thr)
    else:
        fast = d.rr - hw >= thr
        notfast = d.rr + hw < thr
        rec = ~(fast | notfast)
        if gate is not None:
            g = d.hw90 > gate * d.rr
            rec = rec | g
            fast = fast & ~g
    out = np.where(rec, "recount", np.where(fast, "fast", "notfast"))
    return pd.Series(out, index=d.index)


def table(d, dec, thr):
    pos = d.ref >= thr
    r = {}
    for lab, m in (("pos", pos), ("neg", ~pos)):
        n = int(m.sum())
        r[lab] = dict(n=n, **{k: float((dec[m] == k).mean()) if n else 0.0 for k in ("fast", "notfast", "recount")})
    dd = d.assign(dec=dec.values, pos=pos.values)
    r["sens_cond"] = proportion(dd, lambda x: (x.dec == "fast") & x.pos, lambda x: (x.dec != "recount") & x.pos)
    r["spec_cond"] = proportion(dd, lambda x: (x.dec == "notfast") & ~x.pos, lambda x: (x.dec != "recount") & ~x.pos)
    r["sens_strict"] = proportion(dd, lambda x: (x.dec == "fast") & x.pos, lambda x: x.pos)
    r["sens_referral"] = proportion(dd, lambda x: (x.dec != "notfast") & x.pos, lambda x: x.pos)
    r["spec_strict"] = proportion(dd, lambda x: (x.dec == "notfast") & ~x.pos, lambda x: ~x.pos)
    r["miss"] = r["pos"]["notfast"]
    r["recount_all"] = float((dec == "recount").mean())
    return r


def main(path, out=None):
    d = pd.read_csv(path)
    if "ref" not in d:
        d["ref"] = d.gt_ann
    pols = [("fixed", "90", None)] + [("interval", L, None) for L in ("80", "90", "95")] + \
           [("gated", L, G) for L in ("80", "90") for G in (0.15, 0.25)]
    res = []
    for pol, L, G in pols:
        for thr in THRS:
            t = table(d, decide(d, pol, thr, L, G), thr)
            res.append(dict(policy=pol, level=L, gate=G, thr=thr, **{k: v for k, v in t.items()}))
            print(f"{pol:8s} L{L} G{G} thr{thr}: pos n={t['pos']['n']:4d} FAST {t['pos']['fast']:.2f} "
                  f"NOT {t['pos']['notfast']:.2f} REC {t['pos']['recount']:.2f} | neg FAST {t['neg']['fast']:.3f} "
                  f"REC {t['neg']['recount']:.2f} | sens cond {t['sens_cond']['value']:.3f} strict "
                  f"{t['sens_strict']['value']:.3f} referral {t['sens_referral']['value']:.3f} | spec cond "
                  f"{t['spec_cond']['value']:.3f} | recount all {t['recount_all']:.2f}")
    if out:
        json.dump(res, open(out, "w"), indent=1, default=float)


if __name__ == "__main__":
    main(*sys.argv[1:])
