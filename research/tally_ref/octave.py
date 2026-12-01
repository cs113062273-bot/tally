"""Octave candidates for a clip: half / as detected / double the consensus rate.

Per candidate c*f0 (c in 0.5, 1, 2) we measure time-domain evidence that does not depend on the absolute rate:
  ac   autocorrelation of the broadband fused waveform at one candidate period (true period -> high)
  h    consensus spectrum height relative to its maximum
  sup  share of the 64 most reliable blocks whose own peak is at the candidate
  cv   coefficient of variation of the breath intervals counted at the candidate rate
  agree |count - candidate| / candidate
"""
import numpy as np

from . import core, pipeline
from .core import FS

TAGS = {"half": 0.5, "one": 1.0, "dbl": 2.0}
FEATS = ["ac", "h", "sup", "cv", "agree", "valid"]


def broadband_wave(a, order, w):
    Xs = a.X[:, order] / (a.X[:, order].std(0) + 1e-9)
    sgn = np.sign((Xs * Xs[:, :1]).sum(0))
    sgn[sgn == 0] = 1
    return (Xs * sgn * w).sum(1) / w.sum()


def autocorr(x, lag):
    x = x - x.mean()
    if lag < 1 or lag >= len(x) - 2:
        return 0.0
    return float(np.dot(x[:-lag], x[lag:]) / (np.sqrt(np.dot(x[:-lag], x[:-lag]) * np.dot(x[lag:], x[lag:])) + 1e-12))


def candidates(a, w, order, ww, f0, cons):
    bb = broadband_wave(a, order, ww)
    ci = np.where(a.inner, cons, 0)
    top = float(ci.max()) + 1e-12
    o64 = np.argsort(-w, kind="stable")[:64]
    bp = a.feats[o64, pipeline.FEAT_NAMES.index("peak_hz")]
    bw = np.maximum(w[o64], 0) + 1e-12
    out = {}
    for tag, c in TAGS.items():
        f = c * f0
        valid = float(a.fb[0] <= f <= a.fb[-1])
        lag = int(round(FS / f)) if f > 0 else 0
        # sub-sample lag: interpolate autocorrelation between neighbouring integer lags
        lf = FS / f if f > 0 else 0.0
        l0 = int(np.floor(lf))
        ac = (1 - (lf - l0)) * autocorr(bb, l0) + (lf - l0) * autocorr(bb, l0 + 1) if valid else 0.0
        wave = pipeline.fused_wave(a, order, ww, f * 60)
        rc, pk = pipeline.count_rate(wave, f * 60)
        ibi = np.diff(pk) / FS
        out[f"{tag}_rc"] = float(rc)
        out[f"{tag}_ac"] = float(ac)
        out[f"{tag}_h"] = float(np.interp(f, a.fb, cons, left=0, right=0) / top)
        out[f"{tag}_sup"] = float(bw[np.abs(bp - f) < 0.03 * max(c, 1)].sum() / bw.sum())
        out[f"{tag}_cv"] = float(ibi.std() / ibi.mean()) if len(ibi) > 2 else 1.0
        out[f"{tag}_agree"] = float(abs(rc - f * 60) / (f * 60)) if np.isfinite(rc) else 1.0
        out[f"{tag}_valid"] = valid
        del lag
    return out
