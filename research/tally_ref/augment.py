"""Rate augmentation by time-scaling: a clip played s times faster breathes s times faster."""
import numpy as np


def time_scale(frames: np.ndarray, s: float, max_len: int | None = None) -> np.ndarray:
    """Resample frames at source positions k*s (linear blend). Output float32 gray 0..255."""
    n = len(frames)
    t = np.arange(0, (n - 1) / s + 1e-9, 1.0) * s
    if max_len is not None:
        t = t[:max_len]
    i0 = np.floor(t).astype(int)
    i1 = np.minimum(i0 + 1, n - 1)
    a = (t - i0)[:, None, None].astype(np.float32)
    f = frames.astype(np.float32)
    if frames.dtype == np.uint16:
        f /= 257.0
    return (1 - a) * f[i0] + a * f[i1]


def scaled_breaths(bt: np.ndarray, n_frames: int, s: float, n_out: int, fs: float = 10.0) -> np.ndarray:
    """Breath times (s) inside the scaled clip window."""
    b = bt[bt <= (n_frames - 1) / fs] / s
    return b[b <= (n_out - 1) / fs]
