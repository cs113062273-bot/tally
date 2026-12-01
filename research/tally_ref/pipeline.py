"""Two-stage pipeline: expensive `analyze` (cached per clip) + cheap decision rules.

analyze(frames) -> Analysis with, per block-signal j:
  Qn[:, j]   normalised whitened spectrum on grid fb (band)
  feats[j]   descriptors used for (learned) reliability weighting
and the band-passed signals X (for breath counting / waveform display).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import scipy.ndimage as ndi
import scipy.signal as sps

from . import core
from .core import FS, Params

FEAT_NAMES = ["prom", "prom_pool", "imp", "logamp", "peak_hz", "ych", "xch", "ch_u", "ch_v", "ch_i",
              "nb_agree", "harm_ratio", "sub_ratio", "rank_pool"]


@dataclass
class Analysis:
    fb: np.ndarray        # (F,) Hz
    Qn: np.ndarray        # (F, S) whitened normalised spectra (pre-pooling, invalid zeroed)
    Qp: np.ndarray        # (F, S) spatially pooled
    feats: np.ndarray     # (S, len(FEAT_NAMES))
    X: np.ndarray         # (T, S) band-passed signals
    inner: np.ndarray     # (F,) bool
    gh: int
    gw: int
    nch: int
    n_jumps: int
    cam: float = 0.0      # v7: robust spread (px) of the camera shift track before stabilisation (0 if not run)


def analyze(frames: np.ndarray, p: Params = Params()) -> Analysis:
    f = core.to_float(frames)
    cam, fs, sh = 0.0, None, None
    if p.stab:
        sh = core.track_shifts(f, p.stab)
        cam = core.camera_spread(sh)
        fs = core.warp_frames(f, sh)
        if p.blur > 0:
            fs = ndi.gaussian_filter(fs, (0, p.blur, p.blur))
    if p.blur > 0:
        f = ndi.gaussian_filter(f, (0, p.blur, p.blur))
    sig = core.segment_signals(f, p, fs, sh)
    X = np.concatenate([sig[c] for c in p.channels], axis=1)
    J = core.jump_frames(f, p.jump_z) if p.jump_z > 0 else np.array([], int)
    X = core.remove_jumps(X, J)
    imp = core.impulsiveness(X)
    X = core.bandpass(X - X.mean(0), p.band)
    fr, P = core.spectra(X, p)
    m = (fr >= p.band[0]) & (fr <= p.band[1])
    fb, Pb = fr[m], P[m]
    Q = core.whiten(fb, Pb)
    inner = (fb >= p.band[0] + p.edge) & (fb <= p.band[1] - p.edge)
    Qn = Q / Q.mean(0, keepdims=True)
    gh, gw = core.grid_shape(f.shape[1], f.shape[2], p)
    nch = len(p.channels)
    Qp = core.pool_spectra(Qn * (imp <= p.imp_max)[None], gh, gw, nch, p.pool)

    S = Qn.shape[1]
    qi = np.where(inner[:, None], Qn, 0)
    k = qi.argmax(0)
    prom = qi.max(0)
    peak_hz = fb[k]
    qpi = np.where(inner[:, None], Qp, 0)
    prom_pool = qpi.max(0)
    amp = X.std(0)
    blk = np.arange(S) % (gh * gw)
    ch = np.arange(S) // (gh * gw)
    ych = (blk // gw) / max(gh - 1, 1)
    xch = (blk % gw) / max(gw - 1, 1)
    # neighbourhood agreement: share of 3x3 neighbours (same channel) whose peak is within 0.04 Hz
    pk = peak_hz.reshape(nch, gh, gw)
    agree = np.zeros_like(pk)
    cnt = np.zeros_like(pk)
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
                continue
            sh = np.roll(np.roll(pk, dy, 1), dx, 2)
            valid = np.ones_like(pk, bool)
            if dy == 1: valid[:, 0, :] = False
            if dy == -1: valid[:, -1, :] = False
            if dx == 1: valid[:, :, 0] = False
            if dx == -1: valid[:, :, -1] = False
            agree += (np.abs(sh - pk) < 0.04) & valid
            cnt += valid
    nb_agree = (agree / np.maximum(cnt, 1)).ravel()
    # harmonic / sub-harmonic energy relative to the peak
    def at(freqs):
        idx = np.clip(np.searchsorted(fb, freqs), 0, len(fb) - 1)
        return Qn[idx, np.arange(S)]
    harm_ratio = at(2 * peak_hz) / (prom + 1e-9) * (2 * peak_hz <= fb[-1])
    sub_ratio = at(0.5 * peak_hz) / (prom + 1e-9) * (0.5 * peak_hz >= fb[0])
    rank_pool = np.argsort(np.argsort(-prom_pool)) / S
    feats = np.stack([prom, prom_pool, imp, np.log(amp + 1e-9), peak_hz, ych, xch,
                      ch == 0, ch == 1, ch == 2, nb_agree, harm_ratio, sub_ratio, rank_pool], 1).astype(np.float32)
    return Analysis(fb, Qn.astype(np.float32), Qp.astype(np.float32), feats, X.astype(np.float32),
                    inner, gh, gw, nch, int(len(J)), cam)


# ------------------------------------------------------------------ decisions
def consensus(a: Analysis, weights: np.ndarray, topk: int = 32, pooled: bool = True) -> np.ndarray:
    Q = a.Qp if pooled else a.Qn
    order = np.argsort(-weights, kind="stable")[:topk]  # ties -> lower index first (matches TS)
    w = np.maximum(weights[order], 0) + 1e-12
    return (Q[:, order] * w).sum(1) / w.sum(), order, w


def peak_of(a: Analysis, cons: np.ndarray) -> float:
    ci = np.where(a.inner, cons, 0)
    k = int(np.argmax(ci))
    return float(core.interp_peak(a.fb, ci, k) * 60)


def fused_wave(a: Analysis, order, w, rr: float) -> np.ndarray:
    f0 = rr / 60
    Xs = a.X[:, order] / (a.X[:, order].std(0) + 1e-9)
    lo, hi = max(0.08, 0.65 * f0), min(4.0, 1.5 * f0)
    Xn = core.bandpass(Xs, (lo, hi)) if hi > lo + 0.02 else Xs
    sgn = np.sign((Xn * Xn[:, :1]).sum(0))
    sgn[sgn == 0] = 1
    return (Xn * sgn * w).sum(1) / w.sum()


def count_rate(wave: np.ndarray, rr_hint: float) -> tuple[float, np.ndarray]:
    """Breath-by-breath count on the fused waveform; minimum spacing tied to the spectral hint.

    Rate = 60 * (n - 1) / (t_last - t_first) with sub-sample (parabolic) breath times: the same
    definition as the reference (60 / mean inter-breath interval)."""
    x = wave / (np.std(wave) + 1e-9)
    dist = max(2, int(FS * 60 / max(rr_hint, 1) * 0.55))
    pk, _ = sps.find_peaks(x, prominence=0.4, distance=dist)
    if len(pk) < 3:
        return float("nan"), pk
    t = refine_peaks(x, pk) / FS
    return float(60.0 * (len(t) - 1) / (t[-1] - t[0])), pk


def refine_peaks(x: np.ndarray, pk: np.ndarray) -> np.ndarray:
    """Sub-sample peak times by parabolic interpolation (samples)."""
    out = pk.astype(float).copy()
    for i, k in enumerate(pk):
        if 0 < k < len(x) - 1:
            a, b, c = x[k - 1], x[k], x[k + 1]
            den = a - 2 * b + c
            if den != 0:
                out[i] = k + 0.5 * (a - c) / den
    return out


def count_variants(wave: np.ndarray, pk: np.ndarray) -> dict:
    if len(pk) < 3:
        return dict(c_med_ref=np.nan, c_span=np.nan, c_trim=np.nan)
    x = wave / (np.std(wave) + 1e-9)
    t = refine_peaks(x, pk) / FS
    ibi = np.diff(t)
    srt = np.sort(ibi)
    k = int(0.1 * len(srt))
    trim = srt[k:len(srt) - k] if len(srt) - 2 * k >= 1 else srt
    return dict(c_med_ref=float(60 / np.median(ibi)), c_span=float(60 * (len(t) - 1) / (t[-1] - t[0])),
                c_trim=float(60 / np.mean(trim)))


def save(a: Analysis, path: str):
    np.savez(path, fb=a.fb, Qn=a.Qn.astype(np.float16), Qp=a.Qp.astype(np.float16), feats=a.feats,
             X=a.X.astype(np.float16), inner=a.inner, meta=np.array([a.gh, a.gw, a.nch, a.n_jumps]),
             cam=np.array(a.cam))


def load(path: str) -> Analysis:
    z = np.load(path)
    gh, gw, nch, nj = [int(v) for v in z["meta"]]
    return Analysis(z["fb"], z["Qn"].astype(np.float32), z["Qp"].astype(np.float32), z["feats"],
                    z["X"].astype(np.float32), z["inner"], gh, gw, nch, nj,
                    float(z["cam"]) if "cam" in z.files else 0.0)
