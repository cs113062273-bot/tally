"""Clip-level activity context (rate-free) for the octave arbiter: is the child still (sleep) or moving (awake)?
  act_med  median block log-amplitude (overall movement)       act_p90  90th percentile
  imp_med  median impulsiveness (jerky movement)                 jumps    codec/global jump frames
usage: python -P research/v7/context_feats.py run.csv -> results/v7/context_<variant>.csv (key, tag)"""
import os, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import pipeline
from tally_ref.data import CACHE
from tally_ref.pipeline import FEAT_NAMES

def feats(an):
    la = an.feats[:, FEAT_NAMES.index("logamp")]
    imp = an.feats[:, FEAT_NAMES.index("imp")]
    return dict(act_med=float(np.median(la)), act_p90=float(np.percentile(la, 90)), imp_med=float(np.median(imp)),
                jumps=an.n_jumps, cam=an.cam)

if __name__ == "__main__":
    d = pd.read_csv(sys.argv[1])
    out = os.path.join(HERE, "..", "..", "results", "v7", "context_" + os.path.basename(sys.argv[1]))
    rows = [dict(key=r.key, tag=r.tag, **feats(pipeline.load(os.path.join(CACHE, f"ana_{r.tag}", r.key + ".npz"))))
            for r in d[["key", "tag"]].drop_duplicates().itertuples()]
    pd.DataFrame(rows).to_csv(out, index=False)
    print(out, len(rows))
