"""Dump Python reference for the TS hypothesis/ranker parity test (web/scripts/parity_hyp.ts).
usage: python -P research/v7/parity_hyp.py OUTDIR key:tag [key:tag ...]"""
import json, os, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, HERE)
from tally_ref import pipeline
from tally_ref.data import CACHE
from tally_ref.deploy import export_hgb
import cands as CA, build_v7 as BV

out = sys.argv[1]; os.makedirs(out, exist_ok=True)
d = pd.read_csv("results/v7/runs/h1w.csv"); c = pd.read_csv("results/v7/cands_h1w.csv")
c = c[~((c.src_hist == 1) & (c.n_src == 1))]
rk = BV.fit_ranker(BV.prep(d[d.fold != 0], c.merge(d[d.fold != 0][["key", "tag"]])))
json.dump(dict(features=BV.RANK, **export_hgb(rk)), open(os.path.join(out, "ranker.json"), "w"))
for kt in sys.argv[2:]:
    key, tag = kt.split(":")
    a = pipeline.load(os.path.join(CACHE, f"ana_{tag}", key + ".npz"))
    w = np.load(f"results/v7/w/h1w/{tag}/{key}.npy").astype(np.float64)
    wp = os.path.join(out, key + "_w.npy"); np.save(wp, w)
    H = pd.DataFrame(CA.clip_cands((key, tag, wp)))
    H = CA.add_relative(H)
    C = H.assign(ref=0.0, fold=0, domain="air", scale=1.0, consensus=True)
    C["rate"] = CA.hyp_rate(C, "rc32"); C["y"] = 0; C["gid"] = 0
    X = C[BV.RANK].values
    n = len(C)
    sc = [float(np.mean([rk.predict_proba((X[i] - X[j])[None])[0, 1] for j in range(n) if j != i])) if n > 1 else 0.0 for i in range(n)]
    for nm, arr in (("X", a.X.T), ("Qp", a.Qp.T), ("feats", a.feats.T)):
        np.ascontiguousarray(arr, dtype=np.float64).tofile(os.path.join(out, f"{key}_{nm}.f64"))
    w.tofile(os.path.join(out, f"{key}_w.f64"))
    meta = dict(key=key, T=a.X.shape[0], S=a.X.shape[1], F=len(a.fb), gh=a.gh, gw=a.gw, nch=a.nch, nJumps=int(a.n_jumps),
                cam=float(a.cam), fb=a.fb.tolist(), inner=a.inner.astype(int).tolist(), feat_names=pipeline.FEAT_NAMES,
                hyps=json.loads(H.to_json(orient="records")), scores=sc)
    json.dump(meta, open(os.path.join(out, key + ".json"), "w"))
    print(key, n, "hyps")
