"""Tally reference pipeline (Python). Every step is simple array math so that it
can be ported 1:1 to the on-device TypeScript engine.

frames (T,H,W @ FS Hz)
  -> overlapping segments (10 s, hop 5 s); reference = segment median frame
  -> per-block Lucas-Kanade displacement (u,v) and intensity change vs reference
  -> segments stitched by per-block offset matching (no velocity integration drift)
  -> per-signal whitened spectrum (power-law background removed)
  -> block selection by whitened peak prominence -> consensus spectrum
  -> candidate rates (consensus peak, harmonic-sum peak, breath count)
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
import scipy.ndimage as ndi
import scipy.signal as sps

FS = 10.0


@dataclass
class Params:
    cell: int = 8              # px; blocks are `bcells` x `bcells` cells, stride = 1 cell
    bcells: int = 2
    blur: float = 1.5
    seg: float = 10.0          # s
    hop: float = 5.0           # s
    band: tuple = (0.12, 1.5)  # Hz (7.2-90 /min)
    nfft: int = 4096
    topk: int = 32
    reg: float = 1e-2
    edge: float = 0.03         # Hz excluded at band edges when picking peaks
    harm_w: float = 0.0        # weight of 2f in harmonic-sum spectrum
    channels: tuple = ("u", "v", "i")
    weight_pow: float = 1.0
    jump_z: float = 5.0        # robust z of global |dI| marking codec refresh frames (0 = off)
    imp_max: float = 0.6       # max share of variation in top 3% of frames (1 = off)
    pool: int = 1              # spatial pooling radius in blocks (0 = off)
    stab: int = 0              # v7 frame stabilisation (phase correlation to the clip's median frame): 0 off, 1 on
    gmc: int = 0               # v7 global motion compensation: 0 off, 1 translation (u,v,i), 2 + brightness


def to_float(frames: np.ndarray) -> np.ndarray:
    f = frames.astype(np.float32)
    if frames.dtype == np.uint16:
        f /= 257.0
    return f


# ------------------------------------------------------------------ motion field
def _cells(img: np.ndarray, c: int) -> np.ndarray:
    H, W = img.shape[-2:]
    h, w = H // c, W // c
    x = img[..., : h * c, : w * c]
    return x.reshape(*x.shape[:-2], h, c, w, c).sum(axis=(-3, -1))


def _blocks(cells: np.ndarray, m: int) -> np.ndarray:
    """Sum m x m neighbouring cells (stride 1 cell) and flatten the block grid."""
    out = 0
    h, w = cells.shape[-2:]
    for dy in range(m):
        for dx in range(m):
            out = out + cells[..., dy:h - m + 1 + dy, dx:w - m + 1 + dx]
    return out.reshape(*out.shape[:-2], -1)


def grid_shape(H: int, W: int, p: Params) -> tuple[int, int]:
    return H // p.cell - p.bcells + 1, W // p.cell - p.bcells + 1


def segment_signals(f: np.ndarray, p: Params, fs: np.ndarray | None = None, sh: np.ndarray | None = None,
                    min_spread: float = 0.3) -> dict[str, np.ndarray]:
    """Per-block displacement/intensity series, each segment referenced to its median frame.
    v7: with stabilised frames `fs` and the shift track `sh`, a segment uses `fs` when the camera moved in it
    (robust spread of its shifts >= min_spread px); on a still camera the raw frames are kept, because
    registration noise would otherwise be injected as motion."""
    T = f.shape[0]
    L = int(round(p.seg * FS))
    hop = int(round(p.hop * FS))
    if T <= L:
        starts = [0]
        L = T
    else:
        starts = list(range(0, T - L + 1, hop))
        if starts[-1] + L < T:
            starts.append(T - L)
    m, c = p.bcells, p.cell
    full = {k: None for k in p.channels}
    wsum = None
    for a in starts:
        seg = f[a:a + L]
        moved = fs is not None and camera_spread(sh[a:a + L]) >= min_spread
        if moved:
            seg = fs[a:a + L]
        R = np.median(seg, axis=0)
        gy, gx = np.gradient(R)
        sxx = _blocks(_cells(gx * gx, c), m)
        syy = _blocks(_cells(gy * gy, c), m)
        sxy = _blocks(_cells(gx * gy, c), m)
        lam = p.reg * (np.median(sxx + syy) + 1e-6)
        det = (sxx + lam) * (syy + lam) - sxy * sxy
        it = seg - R[None]
        sxt = _blocks(_cells(gx[None] * it, c), m)
        syt = _blocks(_cells(gy[None] * it, c), m)
        out = {}
        if "u" in p.channels:
            out["u"] = -((syy + lam) * sxt - sxy * syt) / det
        if "v" in p.channels:
            out["v"] = -((sxx + lam) * syt - sxy * sxt) / det
        if "i" in p.channels:
            out["i"] = _blocks(_cells(it, c), m) / float((c * m) ** 2)
        # v7: with stabilisation on, GMC runs only where the camera moved; on a still camera the median block
        # motion can be the infant's own breathing (body filling the frame), and subtracting it removes the signal
        if p.gmc and (moved or not p.stab):
            out = compensate(out, sxx + syy, gx, gy, c, m, p.gmc)
        # stitch with offset matching + triangular cross-fade
        w = np.bartlett(L + 2)[1:-1][:, None] if len(starts) > 1 else np.ones((L, 1))
        if wsum is None:
            nb = out[p.channels[0]].shape[1]
            wsum = np.zeros((T, 1))
            for k in p.channels:
                full[k] = np.zeros((T, nb))
        for k in p.channels:
            x = out[k]
            cov = wsum[a:a + L, 0] > 0
            if cov.any():
                cur = full[k][a:a + L][cov] / wsum[a:a + L][cov]
                x = x - (x[cov] - cur).mean(0, keepdims=True)
            full[k][a:a + L] += w * x
        wsum[a:a + L] += w
    return {k: full[k] / np.maximum(wsum, 1e-9) for k in p.channels}


def compensate(out: dict, tex: np.ndarray, gx: np.ndarray, gy: np.ndarray, c: int, m: int, mode: int) -> dict:
    """Remove the camera's own motion: per frame, the median displacement of the better-textured half of the
    blocks is a global translation (breathing moves a part of the picture, a hand-held camera moves all of it).
    It is subtracted from u and v, and its predicted intensity change (grad . d) from i; mode 2 also removes the
    median intensity change (auto-exposure)."""
    good = tex >= np.median(tex)
    gu = np.median(out["u"][:, good], axis=1) if "u" in out else 0.0
    gv = np.median(out["v"][:, good], axis=1) if "v" in out else 0.0
    res = dict(out)
    if "u" in out:
        res["u"] = out["u"] - gu[:, None]
    if "v" in out:
        res["v"] = out["v"] - gv[:, None]
    if "i" in out:
        area = float((c * m) ** 2)
        bx = _blocks(_cells(gx, c), m) / area
        by = _blocks(_cells(gy, c), m) / area
        i = out["i"] + np.outer(gu, bx) + np.outer(gv, by)   # it ~ -(gx u + gy v): add back the predicted change
        if mode >= 2:
            i = i - np.median(i, axis=1, keepdims=True)
        res["i"] = i
    return res


def camera_spread(sh: np.ndarray) -> float:
    """Robust spread (px) of a camera shift track: 1.4826 x median absolute deviation, worst axis."""
    return float(1.4826 * np.median(np.abs(sh - np.median(sh, 0)), 0).max())


def track_shifts(f: np.ndarray, mode: int = 1) -> np.ndarray:
    """Camera shift track (T, 2) px relative to the median of the first 10 s (tally_ref/stab.py).
    mode 1: full/half-resolution pyramid; mode 2 (shipped): half/quarter resolution."""
    from . import stab
    return stab.track(f, half=mode >= 2)


def warp_frames(f: np.ndarray, sh: np.ndarray) -> np.ndarray:
    from . import stab
    return stab.warp(f, sh)


def gross_motion(f: np.ndarray) -> np.ndarray:
    d = np.abs(np.diff(f, axis=0)).mean((1, 2))
    return np.concatenate([[0.0], d])


# ------------------------------------------------------------------ spectra
def bandpass(x: np.ndarray, band, fs=FS, order=2) -> np.ndarray:
    sos = sps.butter(order, [band[0], band[1]], btype="bandpass", fs=fs, output="sos")
    return sps.sosfiltfilt(sos, x, axis=0)


def spectra(X: np.ndarray, p: Params):
    T = X.shape[0]
    w = np.hanning(T)[:, None]
    F = np.fft.rfft((X - X.mean(0)) * w, n=p.nfft, axis=0)
    P = F.real ** 2 + F.imag ** 2
    f = np.fft.rfftfreq(p.nfft, 1 / FS)
    return f, P


def whiten(fb: np.ndarray, Pb: np.ndarray) -> np.ndarray:
    """Divide each column by its least-squares power-law fit (log P ~ a + b log f)."""
    lf = np.log(fb)
    A = np.stack([np.ones_like(lf), lf], 1)
    lp = np.log(Pb + 1e-20)
    coef, *_ = np.linalg.lstsq(A, lp, rcond=None)
    return np.exp(lp - A @ coef)


@dataclass
class Result:
    rr: float
    candidates: dict = field(default_factory=dict)
    feats: dict = field(default_factory=dict)
    f: np.ndarray | None = None
    consensus: np.ndarray | None = None
    waveform: np.ndarray | None = None
    sel: np.ndarray | None = None


def interp_peak(fb, y, k):
    if 0 < k < len(y) - 1:
        a, b, c = y[k - 1], y[k], y[k + 1]
        den = a - 2 * b + c
        d = 0.5 * (a - c) / den if den != 0 else 0.0
        return fb[k] + d * (fb[1] - fb[0])
    return fb[k]


def jump_frames(f: np.ndarray, z: float) -> np.ndarray:
    """Indices t where frame t differs abnormally from t-1 (codec refresh / global events)."""
    gm = np.abs(np.diff(f, axis=0)).mean((1, 2))
    med = np.median(gm)
    mad = np.median(np.abs(gm - med)) * 1.4826 + 1e-9
    return np.flatnonzero((gm - med) / mad > z) + 1


def remove_jumps(X: np.ndarray, J: np.ndarray) -> np.ndarray:
    if len(J) == 0:
        return X
    d = np.diff(X, axis=0, prepend=X[:1])
    d[J] = 0.0
    return np.cumsum(d, axis=0)


def impulsiveness(X: np.ndarray) -> np.ndarray:
    d = np.abs(np.diff(X, axis=0))
    k = max(1, int(0.03 * d.shape[0]))
    top = np.partition(d, d.shape[0] - k, axis=0)[-k:].sum(0)
    return top / (d.sum(0) + 1e-12)


def pool_spectra(Q: np.ndarray, gh: int, gw: int, nch: int, r: int) -> np.ndarray:
    if r <= 0:
        return Q
    F = Q.shape[0]
    q = Q.reshape(F, nch, gh, gw)
    q = ndi.uniform_filter(q, size=(1, 1, 2 * r + 1, 2 * r + 1), mode="nearest")
    return q.reshape(F, -1)


def estimate(frames: np.ndarray, p: Params = Params()) -> Result:
    f = to_float(frames)
    if p.blur > 0:
        f = ndi.gaussian_filter(f, (0, p.blur, p.blur))
    sig = segment_signals(f, p)
    X = np.concatenate([sig[c] for c in p.channels], axis=1)
    J = jump_frames(f, p.jump_z) if p.jump_z > 0 else np.array([], int)
    X = remove_jumps(X, J)
    imp = impulsiveness(X)
    X = bandpass(X - X.mean(0), p.band)
    fr, P = spectra(X, p)
    m = (fr >= p.band[0]) & (fr <= p.band[1])
    fb, Pb = fr[m], P[m]
    Q = whiten(fb, Pb)
    inner = (fb >= p.band[0] + p.edge) & (fb <= p.band[1] - p.edge)
    Qn = Q / Q.mean(0, keepdims=True)
    gh, gw = grid_shape(f.shape[1], f.shape[2], p)
    valid = imp <= p.imp_max
    Qn = Qn * valid[None]
    Qp = pool_spectra(Qn, gh, gw, len(p.channels), p.pool)
    Qp = Qp * valid[None]
    prom = Qp[inner].max(0)                      # spatially pooled whitened peak prominence
    Qn = Qp
    order = np.argsort(prom)[::-1][: p.topk]
    wts = prom[order] ** p.weight_pow
    cons = (Qn[:, order] * wts).sum(1) / wts.sum()
    ci = np.where(inner, cons, 0)
    k = int(np.argmax(ci))
    f0 = interp_peak(fb, ci, k)
    # harmonic-sum variant
    hs = ci.copy()
    if p.harm_w > 0:
        hs = ci + p.harm_w * np.interp(2 * fb, fb, cons, right=0)
    kh = int(np.argmax(np.where(inner, hs, 0)))
    fh = interp_peak(fb, hs, kh)

    # fused waveform around the consensus rate, for breath counting
    Xs = X[:, order] / (X[:, order].std(0) + 1e-9)
    lo, hi = max(p.band[0], 0.6 * f0), min(p.band[1], 1.6 * f0 + 0.05)
    Xn = bandpass(Xs, (lo, hi)) if hi > lo + 0.02 else Xs
    ref = Xn[:, 0]
    sgn = np.sign((Xn * ref[:, None]).sum(0))
    sgn[sgn == 0] = 1
    wave = (Xn * sgn * wts).sum(1) / wts.sum()
    rr_count = count_breaths(wave)

    feats = dict(prom_top=float(prom[order[0]]), prom_mean=float(prom[order].mean()),
                 cons_peak=float(ci[k]), cons_mean=float(cons[inner].mean()),
                 motion=float(np.median(gross_motion(f))), n_jumps=int(len(J)),
                 valid_frac=float(valid.mean()))
    return Result(rr=float(f0 * 60), candidates=dict(peak=float(f0 * 60), harm=float(fh * 60), count=float(rr_count)),
                  feats=feats, f=fb, consensus=cons, waveform=wave, sel=order)


def count_breaths(wave: np.ndarray) -> float:
    x = wave / (np.std(wave) + 1e-9)
    pk, _ = sps.find_peaks(x, prominence=0.6, distance=int(FS * 60 / 90))
    if len(pk) < 3:
        return float("nan")
    ibi = np.diff(pk) / FS
    return float(60.0 / np.median(ibi))
