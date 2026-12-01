"""Camera-shake tracking and removal with plain array math (ported 1:1 to web/src/engine/stab.ts).

track(f): per-frame global translation of frame t relative to a reference = median of the first 10 s.
  Inverse-compositional Lucas-Kanade for a translation with bias/gain compensation, on frames smoothed by a
  separable [1 4 6 4 1]/16 kernel, coarse (half resolution) then fine, warm-started from the previous frame.
shift(img, dx, dy): dst(x, y) = img(x + dx, y + dy), separable Keys cubic (a = -0.5), edge pixels replicated.
"""
import numpy as np

K5 = np.array([1, 4, 6, 4, 1], float) / 16.0
MARGIN = 6


def smooth(img):
    p = np.pad(img, 2, mode="edge")
    h = sum(K5[k] * p[:, k:k + img.shape[1]] for k in range(5))
    return sum(K5[k] * h[k:k + img.shape[0], :] for k in range(5))


def down2(img):
    H, W = img.shape[0] // 2 * 2, img.shape[1] // 2 * 2
    x = img[:H, :W]
    return 0.25 * (x[0::2, 0::2] + x[1::2, 0::2] + x[0::2, 1::2] + x[1::2, 1::2])


def cubic_w(t):
    a = -0.5
    x = np.array([1 + t, t, 1 - t, 2 - t])
    w = np.where(x <= 1, (a + 2) * x ** 3 - (a + 3) * x ** 2 + 1, a * x ** 3 - 5 * a * x ** 2 + 8 * a * x - 4 * a)
    return w


def shift(img, dx, dy):
    H, W = img.shape
    ix, iy = int(np.floor(dx)), int(np.floor(dy))
    wx, wy = cubic_w(dx - ix), cubic_w(dy - iy)
    xs = np.clip(np.arange(W)[None, :] + ix + np.arange(-1, 3)[:, None], 0, W - 1)   # (4, W)
    ys = np.clip(np.arange(H)[None, :] + iy + np.arange(-1, 3)[:, None], 0, H - 1)   # (4, H)
    h = sum(wx[k] * img[:, xs[k]] for k in range(4))
    return sum(wy[k] * h[ys[k], :] for k in range(4))


class _Level:
    def __init__(self, R):
        self.R = R
        gy, gx = np.gradient(R)
        m = np.zeros_like(R, bool)
        m[MARGIN:-MARGIN, MARGIN:-MARGIN] = True
        self.m = m
        # unknowns: dx, dy, gain-1, bias  (I(x+d) ~ (1+g) R + b)
        J = np.stack([gx[m], gy[m], R[m], np.ones(m.sum())], 1)
        self.J = J
        self.Hinv = np.linalg.inv(J.T @ J + 1e-6 * np.eye(4))


def _solve(lev, I, d, iters, eps):
    for _ in range(iters):
        Iw = shift(I, d[0], d[1])
        e = (Iw - lev.R)[lev.m]
        delta = lev.Hinv @ (lev.J.T @ e)
        d = d - delta[:2]
        if np.abs(delta[:2]).max() < eps:
            break
    return d


def track(f, max_shift=40.0, iters=20, eps=1e-3, half=False):
    """half=True (shipped, stab=2): the pyramid runs at 1/4 and 1/2 resolution and the result is doubled
    (about 4x less work; accuracy ~0.02 px)."""
    T = f.shape[0]
    R = smooth(np.median(f[: min(T, 100)], axis=0).astype(np.float64))
    k = 2.0 if half else 1.0
    if half:
        R = down2(R)
    fine, coarse = _Level(R), _Level(down2(R))
    sh = np.zeros((T, 2))
    d = np.zeros(2)
    for t in range(T):
        I = smooth(f[t].astype(np.float64))
        if half:
            I = down2(I)
        dc = _solve(coarse, down2(I), d / (2 * k), iters, eps / (2 * k)) * 2
        d1 = _solve(fine, I, dc, iters, eps / k) * k
        if not np.all(np.isfinite(d1)) or np.abs(d1).max() > max_shift:
            d1 = np.zeros(2)
        sh[t] = d1
        d = d1
    return sh


def warp(f, sh):
    out = np.empty(f.shape, np.float32)
    for t in range(f.shape[0]):
        out[t] = shift(f[t].astype(np.float64), sh[t, 0], sh[t, 1])
    return out
