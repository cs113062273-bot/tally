"""Label-free spatial deformation candidates from band-passed block displacement."""

import numpy as np

from cands import ac_at, local_peaks
from tally_ref import core, pipeline


def divergence(a):
    if a.nch < 2 or min(a.gh, a.gw) < 3:
        return np.empty((len(a.X), 0))
    flow = a.X[:, :2 * a.gh * a.gw].reshape(len(a.X), 2, a.gh, a.gw).astype(np.float64)
    u, v = flow[:, 0], flow[:, 1]
    return ((u[:, 1:-1, 2:] - u[:, 1:-1, :-2]) + (v[:, 2:, 1:-1] - v[:, :-2, 1:-1])) / 2


def proposed_waves(a):
    grid = divergence(a)
    if not grid.size:
        return []
    t, gh, gw = grid.shape
    y, x = np.indices((gh, gw))
    signals = grid.reshape(t, -1)
    sd = signals.std(axis=0)
    valid = sd > 1e-8
    if not valid.any():
        return []
    signals = signals[:, valid]
    signals = (signals - signals.mean(0)) / (sd[valid] + 1e-9)
    nfft = 1 << int(np.ceil(np.log2(t * 4)))
    freq = np.fft.rfftfreq(nfft, 1 / core.FS)
    bins = np.clip(np.rint(a.fb / freq[1]).astype(int), 0, len(freq) - 1)
    power = np.abs(np.fft.rfft(signals * np.hanning(t)[:, None], nfft, axis=0)[bins]) ** 2
    power[~a.inner] = 0
    power /= power.sum(0) + 1e-12
    quadrants = (2 * (y >= gh / 2) + (x >= gw / 2)).ravel()[valid]
    selections = [np.ones(len(quadrants), bool), *(quadrants == q for q in range(4))]
    centers = []
    for subset in selections:
        if not subset.any():
            continue
        for f in local_peaks(a.fb, a.inner, power[:, subset].mean(1), 2 if subset.all() else 1)[0]:
            if not any(abs(f - old) < .04 * old for old, _ in centers):
                centers.append((f, subset))
    result = []
    for f, subset in centers:
        k = int(np.abs(a.fb - f).argmin())
        concentration = power[k]
        ix = np.flatnonzero(subset)
        ix = ix[np.argsort(-concentration[ix], kind="stable")[:12]]
        if concentration[ix[0]] <= 1e-12:
            continue
        narrow = core.bandpass(signals[:, ix], (max(.08, .65 * f), min(4., 1.5 * f)))
        sign = np.where((narrow * narrow[:, :1]).sum(0) < 0, -1, 1)
        wave = np.average(narrow * sign, weights=concentration[ix], axis=1)
        rr, peaks = pipeline.count_rate(wave, 60 * f)
        ibi = np.diff(peaks)
        result.append(dict(f=f, rate=rr if np.isfinite(rr) else 60 * f, source=2, wave_ac=float(ac_at(wave, f)),
                           wave_cv=float(ibi.std() / ibi.mean()) if len(ibi) > 2 else 1.,
                           wave_agree=float(abs(rr - 60 * f) / (60 * f)) if np.isfinite(rr) else 1.,
                           deform_power=float(np.mean(concentration[ix]))))
    return result
