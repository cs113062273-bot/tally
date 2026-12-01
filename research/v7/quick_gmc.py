"""Quick check of global motion compensation on a subset of AIR clips: clean and shaken (exp_robust degradations).
usage: python -P research/v7/quick_gmc.py N workers"""
import os, sys, zlib
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from tally_ref import deploy
from tally_ref.core import Params
from tally_ref.data import CACHE
from exp_robust import degrade, MODELS
RES = os.path.join(HERE, "..", "..", "results")
CONDS = [("clean", 0), ("shake", 1.5)]

def work(args):
    key, fold, ref = args
    m = deploy.load_models(os.path.join(MODELS, f"models_fold{fold}.json"))
    base = {k: (tuple(v) if k == "band" else v) for k, v in m["params"].items() if k != "fs"}
    x0 = np.load(os.path.join(CACHE, "g320", key + ".npy")).astype(np.float32) / 257.0
    rows = []
    for i, (kind, v) in enumerate(CONDS):
        rng = np.random.default_rng(zlib.crc32(f"{key}:{6 if kind=='shake' else 0}".encode()))
        x = degrade(x0, kind, v, rng).astype(np.float32)
        for g, st in ((0, 0), (1, 0), (0, 1), (1, 1)):
            r = deploy.predict(x, m, Params(**base, gmc=g, stab=st))
            rows.append(dict(key=key, ref=ref, cond=kind, gmc=g, stab=st, rr=r["rr"], hw90=r["hw"]["90"]))
    return rows

if __name__ == "__main__":
    n, wk = int(sys.argv[1]), int(sys.argv[2])
    c = pd.read_csv(os.path.join(RES, "engine_eval_v5n_all.csv")); c = c[c.scale == 1].sample(n, random_state=1)
    rows = []
    with ProcessPoolExecutor(wk) as ex:
        for o in ex.map(work, [(r.key, int(r.fold), float(r.ref)) for r in c.itertuples()]):
            rows += o
    d = pd.DataFrame(rows); d["err"] = (d.rr - d.ref).abs()
    d.to_csv(os.path.join(RES, "v7", "quick_gmc.csv"), index=False)
    print(d.groupby(["cond", "gmc", "stab"]).agg(mae=("err", "mean"), med=("err", "median"), hw=("hw90", "median")).round(2))
