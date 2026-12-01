"""Diagnostic: does removing the top principal components of the block signals (shared sway) expose the true rate on
clips whose hypothesis pool misses it? Prints the rank of the reference among residual-consensus peaks."""
import sys, os, numpy as np, pandas as pd
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from tally_ref import pipeline
from tally_ref.core import FS
from tally_ref.data import CACHE
FN = pipeline.FEAT_NAMES

def spectra(X, fb):
    T = len(X)
    Xw = (X - X.mean(0)) * np.hanning(T)[:, None]
    n = 1 << int(np.ceil(np.log2(T * 4)))
    P = np.abs(np.fft.rfft(Xw, n, axis=0)) ** 2
    f = np.fft.rfftfreq(n, 1 / FS)
    P = np.stack([np.interp(fb, f, P[:, j]) for j in range(P.shape[1])], 1)
    return P / (P.sum(0) + 1e-12)

def resid_peaks(a, w, k, nb=128):
    o = np.argsort(-w, kind="stable")[:nb]
    X = a.X[:, o].astype(float); X = (X - X.mean(0)) / (X.std(0) + 1e-9)
    if k:
        U, s, Vt = np.linalg.svd(X, full_matrices=False)
        X = X - (U[:, :k] * s[:k]) @ Vt[:k]
    P = spectra(X, a.fb)
    prom = P.max(0) / (P.mean(0) + 1e-12)
    c = (P * (w[o] * prom)).sum(1)
    ci = np.where(a.inner, c, 0)
    lm = np.flatnonzero((ci[1:-1] > ci[:-2]) & (ci[1:-1] >= ci[2:])) + 1
    lm = lm[np.argsort(-ci[lm])]
    return a.fb[lm] * 60

if __name__ == "__main__":
    run = sys.argv[1]
    C = pd.read_csv(f"results/v7/cands_{run}.csv"); d = pd.read_csv(f"results/v7/runs/{run}.csv")
    C = C.merge(d[["key", "tag", "ref", "domain"]], on=["key", "tag"])
    C["y"] = np.abs(60 * C.f - C.ref) < np.maximum(1.5, .06 * C.ref)
    g = C.groupby(["key", "tag", "ref", "domain"]).y.max().reset_index()
    g = g[(~g.y) & (g.domain == sys.argv[2] if len(sys.argv) > 2 else ~g.y)]
    out = []
    for r in g.itertuples():
        a = pipeline.load(os.path.join(CACHE, f"ana_{r.tag}", r.key + ".npz"))
        w = np.load(f"results/v7/w/{run}/{r.tag}/{r.key}.npy").astype(float)
        row = dict(key=r.key, ref=r.ref)
        for k in (0, 1, 2, 3):
            pk = resid_peaks(a, w, k)
            hit = [i for i, f in enumerate(pk[:6]) if abs(f - r.ref) < max(1.5, .06 * r.ref)]
            row[f"k{k}"] = hit[0] if hit else -1
            row[f"k{k}_top"] = round(pk[0], 1)
        out.append(row)
    R = pd.DataFrame(out)
    print(R.to_string())
    for k in (0, 1, 2, 3):
        print(k, "top1", int((R[f"k{k}"] == 0).sum()), "top3", int(((R[f"k{k}"] >= 0) & (R[f"k{k}"] < 3)).sum()), "of", len(R))
