"""v7 candidate selector: a wider hypothesis pool than half / one / double of one consensus peak.

Group B failures on VEP-dev (see diag_vep.py): blocks at the true rate exist but the top-32 consensus locks onto slow
body sway. The pool here takes peaks from several consensus spectra (top-32 / top-128 by learned reliability, top-64
by raw pooled prominence) plus the octave relations of the main peak and the breath count. Each hypothesis f gets its
own block subset (blocks whose own spectral peak sits at f, an adaptive ROI) and its own fused waveform, so time-domain
evidence (autocorrelation, breath-interval regularity, count agreement) is measured per hypothesis.
Every feature is scale-free (ratios, shares, correlations); no absolute rate enters the selector. Clip context
(movement amplitude, camera spread) is rate-free.

Selector: HGB "is this hypothesis within tolerance of the reference", cross-fitted by fold over AIR + VEP-dev
(same folds as harness.py); the clip's estimate is the best-scoring hypothesis.
usage: python -P research/v7/cands.py RUN [--workers N]   (RUN = a harness run saved with --save-w 1)
"""
import argparse, os, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import core, pipeline
from tally_ref.core import FS
from tally_ref.data import CACHE
from tally_ref.octave import autocorr, broadband_wave
from tally_ref.decide import hgb
FN = pipeline.FEAT_NAMES
RES = os.path.join(HERE, "..", "..", "results")
I_PK, I_PROM, I_PP, I_LA, I_Y, I_X, I_IMP = (FN.index(n) for n in ("peak_hz", "prom", "prom_pool", "logamp", "ych", "xch", "imp"))


def local_peaks(fb, inner, cons, n):
    ci = np.where(inner, cons, 0)
    lm = np.flatnonzero((ci[1:-1] > ci[:-2]) & (ci[1:-1] >= ci[2:])) + 1
    lm = lm[np.argsort(-ci[lm], kind="stable")[:n]]
    return [float(core.interp_peak(fb, ci, int(k))) for k in lm], ci


def wsum(Q, idx, w):
    w = np.maximum(w, 0) + 1e-12
    return (Q[:, idx] * w).sum(1) / w.sum()


def hyp_wave(a, idx, w, f):
    """Fused, sign-aligned waveform of blocks idx band-passed around f."""
    Xs = a.X[:, idx] / (a.X[:, idx].std(0) + 1e-9)
    lo, hi = max(0.08, 0.65 * f), min(4.0, 1.5 * f)
    Xn = core.bandpass(Xs, (lo, hi)) if hi > lo + 0.02 else Xs
    sgn = np.sign((Xn * Xn[:, :1]).sum(0)); sgn[sgn == 0] = 1
    ww = np.maximum(w, 0) + 1e-12
    return (Xn * sgn * ww).sum(1) / ww.sum(), Xn * sgn


def ac_at(x, f):
    lf = FS / f
    l0 = int(np.floor(lf))
    return (1 - (lf - l0)) * autocorr(x, l0) + (lf - l0) * autocorr(x, l0 + 1)


NWIN = 4  # half-overlapping windows over the clip
HIST = os.environ.get("TALLY_HIST", "0") == "1"  # block-peak histogram hypotheses: tested, rejected (PROTOCOL v7)


def win_spectra(Xs, fb):
    """Normalised periodograms (on fb) of the block-averaged signal in NWIN half-overlapping windows."""
    T = len(Xs); L = 2 * T // (NWIN + 1)
    out = []
    for i in range(NWIN):
        x = Xs[i * L // 2: i * L // 2 + L]
        x = (x - x.mean()) * np.hanning(len(x))
        n = 1 << int(np.ceil(np.log2(len(x) * 8)))
        P = np.abs(np.fft.rfft(x, n)) ** 2
        P = np.interp(fb, np.fft.rfftfreq(n, 1 / FS), P)
        out.append(P / (P.max() + 1e-12))
    return np.array(out)


def win_feats(fb, inner, Pw, f):
    """Per-window: relative power at f (+-4 %) and whether f is that window's peak."""
    m = np.abs(fb - f) < 0.04 * f
    if not m.any():
        m = np.abs(fb - f) == np.abs(fb - f).min()
    rel = np.array([P[m].max() for P in Pw])
    pk = np.array([abs(fb[np.argmax(np.where(inner, P, 0))] - f) < 0.06 * f for P in Pw])
    return dict(win_min=float(rel.min()), win_mean=float(rel.mean()), win_pk=float(pk.mean()))


def contiguity(a, idx):
    """Share of supporting blocks with a 4-neighbour (same channel) also supporting."""
    G = a.gh * a.gw
    sset = set(int(i) for i in idx)
    n = 0
    for i in idx:
        c, b = divmod(int(i), G); y, x = divmod(b, a.gw)
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            yy, xx = y + dy, x + dx
            if 0 <= yy < a.gh and 0 <= xx < a.gw and c * G + yy * a.gw + xx in sset:
                n += 1; break
    return n / max(len(idx), 1)


def clip_cands(args):
    key, tag, wpath = args
    a = pipeline.load(os.path.join(CACHE, f"ana_{tag}", key + ".npz"))
    return pool(a, np.load(wpath).astype(float), key, tag)


def pool(a, w, key="", tag=""):
    """Hypothesis rows for analysis a with block weights w (the TS engine mirrors this: web/src/engine/hypotheses.ts)."""
    F = a.feats
    fb, inner = a.fb, a.inner
    S = len(w)
    o32 = np.argsort(-w, kind="stable")[:32]
    o128 = np.argsort(-w, kind="stable")[:128]
    op = np.argsort(-F[:, I_PP], kind="stable")[:64]
    c32 = wsum(a.Qp, o32, w[o32]); c128 = wsum(a.Qp, o128, w[o128]); cp = wsum(a.Qp, op, F[op, I_PP])
    p32, ci32 = local_peaks(fb, inner, c32, 4)
    p128, ci128 = local_peaks(fb, inner, c128, 3)
    pp, cip = local_peaks(fb, inner, cp, 3)
    f0 = p32[0]
    bb = broadband_wave(a, o32, np.maximum(w[o32], 0) + 1e-12)
    wave0 = pipeline.fused_wave(a, o32, np.maximum(w[o32], 0) + 1e-12, f0 * 60)
    rc0, _ = pipeline.count_rate(wave0, f0 * 60)
    # block-peak histogram (reliability x pooled prominence): modes catch rhythms carried by few blocks
    bins = np.arange(0.1, 1.6, 0.025)
    hh, _ = np.histogram(F[:, I_PK], bins, weights=F[:, I_PP] * w)
    hh = np.convolve(hh, [1, 2, 1], "same")
    lmh = np.flatnonzero((hh[1:-1] > hh[:-2]) & (hh[1:-1] >= hh[2:])) + 1
    ph = [float(bins[k] + 0.0125) for k in lmh[np.argsort(-hh[lmh], kind="stable")[:3]]]
    src = ([("hist", f) for f in ph] if HIST else []) + [("c32", f) for f in p32] + [("c128", f) for f in p128] + [("cp", f) for f in pp] + \
          [("half", 0.5 * f0), ("dbl", 2 * f0)] + ([("cnt", rc0 / 60)] if np.isfinite(rc0) else [])
    # merge hypotheses within 4 %
    hyps = []
    for s, f in src:
        if not (fb[0] <= f <= fb[-1]):
            continue
        for h in hyps:
            if abs(f - h["f"]) < 0.04 * h["f"]:
                h["src"].add(s)
                break
        else:
            hyps.append(dict(f=f, src={s}))
    top32, top128, topp = ci32.max() + 1e-12, ci128.max() + 1e-12, cip.max() + 1e-12
    la = F[:, I_LA]
    ctx = dict(act_med=float(np.median(la)), act_p90=float(np.percentile(la, 90)),
               imp_med=float(np.median(F[:, I_IMP])), cam=float(a.cam), jumps=float(a.n_jumps),
               wmax=float(w.max()), n_strong=float((w > 0.5).sum()), cons_sharp=float(top32 / (ci32[inner].mean() + 1e-12)))
    rows = []
    for h in hyps:
        f = h["f"]
        near = np.abs(F[:, I_PK] - f) < 0.04 * f
        n_near = int(near.sum())
        r = dict(key=key, tag=tag, f=f, n_src=len(h["src"]), **{f"src_{s}": int(s in h["src"]) for s in
                 ("c32", "c128", "cp", "half", "dbl", "cnt", "hist")}, **ctx)
        r.update(h32=float(np.interp(f, fb, c32) / top32), h128=float(np.interp(f, fb, c128) / top128),
                 hp=float(np.interp(f, fb, cp) / topp), ratio0=f / f0,
                 h32_2=float(np.interp(2 * f, fb, c32, right=0) / top32), h32_05=float(np.interp(0.5 * f, fb, c32, left=0) / top32),
                 share_n=n_near / S, share_w=float(w[near].sum() / (w.sum() + 1e-12)),
                 share_pp=float(F[near, I_PP].sum() / (F[:, I_PP].sum() + 1e-12)),
                 sup32=float(np.isin(o32, np.flatnonzero(near)).mean()),
                 ac_bb=float(ac_at(bb, f)))
        w32 = pipeline.fused_wave(a, o32, np.maximum(w[o32], 0) + 1e-12, f * 60)
        rc32, pk32 = pipeline.count_rate(w32, f * 60)
        ibi32 = np.diff(pk32) / FS
        r.update(**{k + "_32": v for k, v in win_feats(fb, inner, win_spectra(w32, fb), f).items()})
        r.update(rc32=float(rc32), ac32=float(ac_at(w32, f)),
                 cv32=float(ibi32.std() / ibi32.mean()) if len(ibi32) > 2 else 1.0,
                 agree32=float(abs(rc32 - f * 60) / (f * 60)) if np.isfinite(rc32) else 1.0)
        if n_near >= 3:
            idx = np.flatnonzero(near)
            idx = idx[np.argsort(-(w[idx] * F[idx, I_PP]), kind="stable")[:32]]
            wv, Xa = hyp_wave(a, idx, w[idx], f)
            rc, pk = pipeline.count_rate(wv, f * 60)
            ibi = np.diff(pk) / FS
            C = np.corrcoef(Xa.T) if len(idx) > 1 else np.ones((1, 1))
            r.update(w_med=float(np.median(w[idx])), w_max=float(w[idx].max()), la_rel=float(np.median(la[idx]) - np.median(la)),
                     prom_med=float(np.median(F[idx, I_PROM])), imp_h=float(np.median(F[idx, I_IMP])),
                     sp_y=float(F[idx, I_Y].std()), sp_x=float(F[idx, I_X].std()),
                     coh=float(C[np.triu_indices(len(idx), 1)].mean()) if len(idx) > 1 else 0.0,
                     ac_h=float(ac_at(wv, f)), ac_h2=float(ac_at(wv, f / 2)) if f / 2 > 0.05 else 0.0,
                     cv=float(ibi.std() / ibi.mean()) if len(ibi) > 2 else 1.0,
                     agree=float(abs(rc - f * 60) / (f * 60)) if np.isfinite(rc) else 1.0, rc=float(rc),
                     contig=contiguity(a, np.flatnonzero(near)), **{k + "_h": v for k, v in win_feats(fb, inner, win_spectra(wv, fb), f).items()})
        else:
            r.update(w_med=0.0, w_max=0.0, la_rel=0.0, prom_med=0.0, imp_h=0.0, sp_y=0.0, sp_x=0.0, coh=0.0,
                     ac_h=0.0, ac_h2=0.0, cv=1.0, agree=1.0, rc=np.nan, contig=0.0, win_min_h=0.0, win_mean_h=0.0, win_pk_h=0.0)
        rows.append(r)
    return rows


CTX = ["act_med", "act_p90", "imp_med", "cam", "jumps", "wmax", "n_strong", "cons_sharp"]
HYP = ["n_src", "src_c32", "src_c128", "src_cp", "src_half", "src_dbl", "src_cnt", "h32", "h128", "hp", "ratio0",
       "h32_2", "h32_05", "share_n", "share_w", "share_pp", "sup32", "ac_bb", "w_med", "w_max", "la_rel", "prom_med",
       "imp_h", "sp_y", "sp_x", "coh", "ac_h", "ac_h2", "cv", "agree", "ac32", "cv32", "agree32"]
WIN = ["win_min_32", "win_mean_32", "win_pk_32", "win_min_h", "win_mean_h", "win_pk_h", "contig"]


RELC = ("h32", "h128", "hp", "share_w", "share_pp", "ac_h", "ac_bb", "coh", "w_med", "win_mean_32", "win_min_h", "ac32")


def add_relative(C):
    """Within-clip ranks/differences so the selector compares hypotheses of the same clip."""
    g = C.groupby(["key", "tag"])
    for c in RELC:
        C[f"{c}_d"] = C[c] - g[c].transform("max")
    return C


REL = [f"{c}_d" for c in RELC]


def hyp_rate(C, mode="rc32"):
    if mode == "f":
        return 60 * C.f
    if mode == "rc32":
        return np.where(np.isfinite(C.rc32), C.rc32, 60 * C.f)
    if mode == "rc32a":
        return np.where(np.isfinite(C.rc32) & (C.agree32 < 0.15), C.rc32, 60 * C.f)
    ok = np.isfinite(C.rc) & (C.agree < 0.1)
    return np.where(ok, C.rc, 60 * C.f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run"); ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args()
    d = pd.read_csv(os.path.join(RES, "v7", "runs", a.run + ".csv"))
    cpath = os.path.join(RES, "v7", "cands_" + a.run + ".csv")
    if not os.path.exists(cpath):
        wdir = os.path.join(RES, "v7", "w", a.run)
        jobs = [(r.key, r.tag, os.path.join(wdir, r.tag, r.key + ".npy")) for r in d[["key", "tag"]].drop_duplicates().itertuples()]
        with ProcessPoolExecutor(a.workers) as ex:
            out = [x for rs in ex.map(clip_cands, jobs, chunksize=4) for x in rs]
        pd.DataFrame(out).to_csv(cpath, index=False)
    C = pd.read_csv(cpath)
    C = C.merge(d[["key", "tag", "ref", "fold", "domain", "scale", "consensus", "rr"]], on=["key", "tag"])
    C = add_relative(C)
    C["rate"] = hyp_rate(C)
    C["y"] = (np.abs(60 * C.f - C.ref) < np.maximum(1.5, 0.06 * C.ref)).astype(int)
    report(C, d, a.run)


def select(C, feats, train):
    P = np.zeros(len(C))
    for k in range(6):
        tr = (train & (C.fold != k)).values
        te = (C.fold == k).values
        m = hgb().fit(C.loc[tr, feats], C.y[tr])
        P[te] = m.predict_proba(C.loc[te, feats])[:, 1]
    C = C.assign(p=P)
    best = C.loc[C.groupby(["key", "tag"]).p.idxmax()]
    return best


def summarize(name, best):
    out = [name]
    e = (best.rate - best.ref).abs()
    for dom, m in (("air1x", (best.domain == "air") & (best.scale == 1)), ("air_all", best.domain == "air"),
                   ("vep", best.domain == "vep"), ("vep>=50", (best.domain == "vep") & (best.ref >= 50))):
        out.append(f"{dom} {e[m].mean():.2f}")
    v = best[best.domain == "vep"]
    out.append(f"vep_fail15 {((v.rate - v.ref).abs() > 0.15 * v.ref).mean():.3f}")
    print(" | ".join(out), flush=True)


def report(C, d, run):
    # reference points
    base = d.assign(rate=d.rr)
    summarize(f"{run} harness rr", base)
    orc = C.loc[(C.assign(e=(C.rate - C.ref).abs())).groupby(["key", "tag"]).e.idxmin()]
    summarize("oracle (best hypothesis)", orc)
    print("hypotheses per clip", C.groupby(["key", "tag"]).size().describe().round(2).to_dict())
    print("clips with any hit: air", C[C.domain == "air"].groupby(["key", "tag"]).y.max().mean().round(3),
          "vep", C[C.domain == "vep"].groupby(["key", "tag"]).y.max().mean().round(3))
    cons = (C.domain == "vep") | C.consensus
    allt = pd.Series(True, index=C.index) & cons
    airt = (C.domain == "air") & cons
    summarize("sel AIR-only HYP", select(C, HYP, airt))
    summarize("sel AIR+VEP HYP", select(C, HYP, allt))
    summarize("sel AIR+VEP HYP+REL", select(C, HYP + REL, allt))
    b = select(C, HYP + REL + CTX, allt)
    summarize("sel AIR+VEP HYP+REL+CTX", b)
    b.to_csv(os.path.join(RES, "v7", "sel_" + run + ".csv"), index=False)
    summarize("sel AIR-only HYP+REL+CTX", select(C, HYP + REL + CTX, airt))


if __name__ == "__main__":
    main()
