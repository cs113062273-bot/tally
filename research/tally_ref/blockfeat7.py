"""v7 block features: is a block's signal a steady rhythm (breathing) or aperiodic movement (sway, fidgeting)?

All are rate-free and computed from the cached band-passed signals a.X and whitened spectra a.Qn:
  ac_pk   normalised autocorrelation of the block signal at its own spectral peak period (rhythm -> high)
  ac_2pk  ... at twice that period (a true rhythm repeats; a half-rate artefact does not)
  stab    |peak(first half) - peak(second half)| / peak  (a steady rhythm keeps its rate through the minute)
  conc    share of whitened in-band energy within +-0.04 Hz of the peak (narrowband -> high)
  lowpow  raw in-band power below 0.3 Hz over power near the peak (body sway is slow and broadband)
"""
import numpy as np

from .core import FS

NAMES7 = ["ac_pk", "ac_2pk", "stab", "conc", "lowpow"]


def _acf(X, maxlag):
    T = X.shape[0]
    Xc = X - X.mean(0)
    F = np.fft.rfft(Xc, n=2 * T, axis=0)
    r = np.fft.irfft(np.abs(F) ** 2, axis=0)[: maxlag + 2]
    n = (T - np.arange(maxlag + 2))[:, None]
    r = r / n
    return r / (r[:1] + 1e-12)


def _at(r, lag):
    l0 = np.clip(np.floor(lag).astype(int), 1, r.shape[0] - 2)
    fr = np.clip(lag - l0, 0, 1)
    cols = np.arange(r.shape[1])
    return (1 - fr) * r[l0, cols] + fr * r[l0 + 1, cols]


def _half_peaks(X, band, nfft=2048):
    T = X.shape[0] // 2
    out = []
    for h in (X[:T], X[T:2 * T]):
        h = (h - h.mean(0)) * np.hanning(T)[:, None]
        P = np.abs(np.fft.rfft(h, n=nfft, axis=0)) ** 2
        f = np.fft.rfftfreq(nfft, 1 / FS)
        m = (f >= band[0]) & (f <= band[1])
        out.append(f[m][P[m].argmax(0)])
    return out


def features(a, peak_hz):
    X = a.X.astype(np.float64)
    pk = np.maximum(peak_hz, 0.05)
    maxlag = int(np.ceil(2 * FS / a.fb[0])) + 2
    r = _acf(X, maxlag)
    ac_pk = _at(r, FS / pk)
    ac_2pk = _at(r, np.minimum(2 * FS / pk, maxlag))
    band = (float(a.fb[0]), float(a.fb[-1]))
    f1, f2 = _half_peaks(X, band)
    stab = np.abs(f1 - f2) / pk
    qi = np.where(a.inner[:, None], a.Qn, 0).astype(np.float64)
    near = np.abs(a.fb[:, None] - pk[None]) <= 0.04
    conc = (qi * near).sum(0) / (qi.sum(0) + 1e-12)
    Xc = X - X.mean(0)
    P = np.abs(np.fft.rfft(Xc, n=4096, axis=0)) ** 2
    f = np.fft.rfftfreq(4096, 1 / FS)
    low = P[(f >= band[0]) & (f < 0.3)].sum(0)
    nearp = (np.abs(f[:, None] - pk[None]) <= 0.04)
    lowpow = np.log((low + 1e-12) / ((P * nearp).sum(0) + 1e-12))
    return np.stack([ac_pk, ac_2pk, stab, conc, lowpow], 1).astype(np.float32)
