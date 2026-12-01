"""Hidden-fast-breathing safety feature: spectral evidence above the cut-off.

For each clip: the learned top-32 consensus spectrum (as shipped) and the uniform consensus (mean pooled spectrum
over all blocks). For a cut-off T: h_fast(T) = max over f >= T/60 (inner band) of cons(f) / max cons(f).
NOT FAST is then allowed only when the 90% interval lies below T AND h_fast(T) < tau.
Rows: AIR-400 at four speeds with their leave-one-fold-out v5 models (results/fold_models_v5), and VEP-dev with
the deployed models (trained on AIR only). VEP-test is not touched.
usage: python -P research/scripts/exp_safety.py [workers] -> results/runs/safety_feats.csv
"""
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
sys.path.insert(0, HERE)
from exp_rate import tag  # noqa: E402
from tally_ref import decide as D  # noqa: E402
from tally_ref import pipeline  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402
from tally_ref.deploy import hgb_raw  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
TS = (40, 50, 60)


def fast_evidence(fb, inner, cons):
    c = np.where(inner, cons, 0)
    top = c.max() + 1e-12
    return {T: float(c[fb >= T / 60].max() / top) if (fb >= T / 60).any() else 0.0 for T in TS}


def work(args):
    key, atag, mpath = args
    m = json.load(open(mpath))
    a = pipeline.load(os.path.join(CACHE, f"ana_{atag}", key + ".npz"))
    X = D.block_frame(a)[m["block"]["features"]].to_numpy(np.float64)
    w = 1 / (1 + np.exp(-hgb_raw(m["block"], X)))
    cons, _, _ = pipeline.consensus(a, w, topk=32)
    uni = a.Qp.mean(1)
    out = dict(key=key, atag=atag)
    for name, c in (("L", cons), ("U", uni)):
        for T, v in fast_evidence(a.fb, a.inner, c).items():
            out[f"h{name}{T}"] = v
    return out


def main(workers=4):
    air = pd.read_csv(os.path.join(RES, "engine_eval_v5_all.csv"))
    air["atag"] = [tag("b15", s) for s in air.scale]
    air["mpath"] = [os.path.join(RES, "fold_models_v5", f"models_fold{f}.json") for f in air.fold]
    vep = pd.read_csv(os.path.join(RES, "vep", "engine_scored.csv"))
    vep = vep[vep.facility.str.startswith("Institute")]
    vep["atag"] = "vep_base"
    vep["mpath"] = os.path.join(HERE, "..", "..", "web", "src", "engine", "models.json")
    jobs = list(zip(air.key, air.atag, air.mpath)) + list(zip(vep.key, vep.atag, vep.mpath))
    with ProcessPoolExecutor(int(workers)) as ex:
        rows = list(ex.map(work, jobs, chunksize=4))
    pd.DataFrame(rows).to_csv(os.path.join(RES, "runs", "safety_feats.csv"), index=False)
    print("done", len(rows))


if __name__ == "__main__":
    main(*sys.argv[1:])
