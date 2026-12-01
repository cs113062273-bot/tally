"""VEP-dev ONLY (Institute of Child & Mother Health): is the reference rate recoverable from the motion signals?
For every dev clip: v5.1 estimate; share of blocks whose spectral peak lies within 0.05 Hz of the reference;
consensus peak with uniform weights over all blocks; consensus peak after removing common-mode motion (per-frame
median of u and v over blocks); and whether the reference is among the top-3 consensus peaks.
usage: python -P research/scripts/vep_dev_diag.py [workers] -> results/vep/dev_diag.csv
"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import core, deploy, pipeline  # noqa: E402

ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
MODELS = os.path.join(HERE, "..", "..", "web", "src", "engine", "models.json")
_cm = {"on": False}
_seg = core.segment_signals


def seg_cm(f, p):
    sig = _seg(f, p)
    if _cm["on"]:
        for c in ("u", "v"):
            sig[c] = sig[c] - np.median(sig[c], 1, keepdims=True)
    return sig


core.segment_signals = seg_cm


def top_peaks(a, cons, n=3):
    ci = np.where(a.inner, cons, 0)
    pk = [i for i in range(1, len(ci) - 1) if ci[i] >= ci[i - 1] and ci[i] > ci[i + 1]]
    pk = sorted(pk, key=lambda i: -ci[i])[:n]
    return [float(a.fb[i] * 60) for i in pk]


def work(args):
    key, ref = args
    m = deploy.load_models(MODELS)
    fr = np.load(os.path.join(ROOT, "data", "cache", "vep320", key + ".npy"))
    out = dict(key=key, ref=ref)
    for tag, cm in (("base", False), ("cm", True)):
        _cm["on"] = cm
        r = deploy.predict(fr, m)
        a = r["analysis"]
        pk = a.feats[:, 4]
        uni, _, _ = pipeline.consensus(a, np.ones(a.Qn.shape[1]), topk=a.Qn.shape[1])
        lw = r["weights"]
        cons, _, _ = pipeline.consensus(a, lw, topk=32)
        out.update({f"{tag}_rr": r["rr"], f"{tag}_hw90": r["hw"]["90"], f"{tag}_ok": r["ok"],
                    f"{tag}_at_ref": float((np.abs(pk - ref / 60) < 0.05).mean()),
                    f"{tag}_uni_peak": top_peaks(a, uni, 1)[0] if top_peaks(a, uni, 1) else np.nan,
                    f"{tag}_ref_in_top3": any(abs(x - ref) < 4 for x in top_peaks(a, cons, 3)),
                    f"{tag}_uni_ref_in_top3": any(abs(x - ref) < 4 for x in top_peaks(a, uni, 3))})
    return out


def main(workers=6):
    idx = pd.read_csv(os.path.join(ROOT, "data", "vep", "index.csv"))
    dev = idx[idx.facility.str.startswith("Institute")]
    with ProcessPoolExecutor(int(workers)) as ex:
        rows = list(ex.map(work, list(zip(dev.key, dev.ref)), chunksize=2))
    d = pd.DataFrame(rows).merge(dev[["key", "age_m"]], on="key")
    d.to_csv(os.path.join(HERE, "..", "..", "results", "vep", "dev_diag.csv"), index=False)
    d["band"] = pd.cut(d.ref, [0, 40, 50, 60, 200], right=False)
    for t in ("base", "cm"):
        d[f"{t}_ae"] = (d[f"{t}_rr"] - d.ref).abs()
        d[f"{t}_uni_ae"] = (d[f"{t}_uni_peak"] - d.ref).abs()
    cols = ["base_ae", "cm_ae", "base_uni_ae", "cm_uni_ae", "base_at_ref", "cm_at_ref", "base_ref_in_top3",
            "cm_ref_in_top3", "base_uni_ref_in_top3", "cm_uni_ref_in_top3", "base_ok", "cm_ok"]
    print(d.groupby("band", observed=True)[cols].mean().round(2).T.to_string())
    print("all", d[cols].mean().round(2).to_dict())


if __name__ == "__main__":
    main(*sys.argv[1:])
