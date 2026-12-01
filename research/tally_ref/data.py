"""AIR-125 / AIR-400 data access, reference respiration rates and the published CV folds.

Ground truth follows the WACV 2026 AIR-400 evaluation code exactly
(processors/post_processor.py in github.com/michaelwwan/air-400):
smoothness-prior detrend (lambda=100), 1st-order Butterworth band-pass
0.3-1.0 Hz (filtfilt), periodogram with nfft = next pow2, argmax in band.
"""
from __future__ import annotations

import glob
import os
from dataclasses import dataclass

import h5py
import numpy as np
import scipy.signal as sps
from scipy import sparse
from scipy.sparse.linalg import spsolve

ROOT = os.environ.get(
    "TALLY_DATA",
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "data", "air400", "extracted"),
)
CACHE = os.environ.get(
    "TALLY_CACHE",
    os.path.join(os.path.dirname(__file__), "..", "..", "..", "data", "cache"),
)

INFANT_BAND = (0.3, 1.0)  # Hz, as in the AIR-400 code (18-60 breaths/min)


@dataclass
class Clip:
    key: str          # e.g. AIR_125_S01_001
    dataset: str      # AIR_125 | AIR_400
    subject: str      # AIR_125_S01
    video: str        # path to mp4
    label: str        # path to hdf5
    fps: float
    n_label: int
    n_video: int = 0


def _label_path(dataset: str, subj_dir: str, stem: str) -> str:
    if dataset == "AIR_400":
        return os.path.join(subj_dir, "out", stem + ".hdf5")
    return os.path.join(subj_dir, stem + ".hdf5")


def list_clips(root: str = ROOT, require_video: bool = True) -> list[Clip]:
    import cv2

    clips: list[Clip] = []
    for dataset in ("AIR_125", "AIR_400"):
        for subj_dir in sorted(glob.glob(os.path.join(root, dataset, "S*"))):
            sid = os.path.basename(subj_dir)
            labels = sorted(glob.glob(os.path.join(subj_dir, "out" if dataset == "AIR_400" else "", "*.hdf5")))
            for lab in labels:
                stem = os.path.splitext(os.path.basename(lab))[0]
                vid = os.path.join(subj_dir, stem + ".mp4")
                if require_video and not os.path.exists(vid):
                    continue
                with h5py.File(lab, "r") as h:
                    n = h["respiration"].shape[0]
                fps, nv = 0.0, 0
                if os.path.exists(vid):
                    cap = cv2.VideoCapture(vid)
                    fps = float(cap.get(cv2.CAP_PROP_FPS))
                    nv = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
                    cap.release()
                clips.append(Clip(f"{dataset}_{sid}_{stem}", dataset, f"{dataset}_{sid}", vid, lab, fps, n, nv))
    return clips


def published_folds(n_folds: int = 6, seed: int = 100) -> list[list[str]]:
    """Reproduce handle_cross_validation() of the AIR-400 code (CV_MODE train-test).

    main() calls set_random_seeds(100) and then shuffles the sorted subject list
    [AIR_125_S01..S08] + [AIR_400_S01..S10] with np.random.shuffle; folds are
    consecutive slices of 3 subjects (last fold takes the remainder).
    """
    subjects = [f"AIR_125_S{i:02d}" for i in range(1, 9)] + [f"AIR_400_S{i:02d}" for i in range(1, 11)]
    np.random.seed(seed)
    np.random.shuffle(subjects)
    size = len(subjects) // n_folds
    folds = [subjects[i * size:(i + 1) * size] for i in range(n_folds - 1)]
    folds.append(subjects[(n_folds - 1) * size:])
    return folds


# ---------------------------------------------------------------- reference RR
def detrend_smoothness_prior(x: np.ndarray, lam: float = 100.0) -> np.ndarray:
    """Tarvainen et al. 2002 smoothness-priors detrending (sparse, equivalent to the dense AIR-400 code)."""
    n = x.shape[0]
    if n < 3:
        return x
    e = np.ones(n)
    D = sparse.spdiags([e, -2 * e, e], [0, 1, 2], n - 2, n)
    A = sparse.eye(n) + lam ** 2 * (D.T @ D)
    trend = spsolve(A.tocsc(), x)
    return x - trend


def air400_fft_rr(sig: np.ndarray, fs: float, band=INFANT_BAND) -> float:
    """RR exactly as the AIR-400 post-processor computes it (eval_method='FFT')."""
    x = detrend_smoothness_prior(np.asarray(sig, float), 100.0)
    b, a = sps.butter(1, [band[0] / (0.5 * fs), band[1] / (0.5 * fs)], btype="bandpass")
    x = sps.filtfilt(b, a, x)
    nfft = 2 ** int(np.ceil(np.log2(len(x))))
    f, p = sps.periodogram(x, fs=fs, nfft=nfft, detrend=False)
    m = (f >= band[0]) & (f <= band[1])
    return float(f[m][np.argmax(p[m])] * 60.0)


def annotation_rr(impulse: np.ndarray, fs: float) -> float:
    """Breath-count reference: 60 / mean interval between annotated exhalation onsets."""
    idx = np.flatnonzero(np.asarray(impulse) > 0.5)
    if len(idx) < 2:
        return float("nan")
    return float(60.0 / (np.mean(np.diff(idx)) / fs))


def load_label(clip: Clip) -> tuple[np.ndarray, np.ndarray]:
    """Return (respiration waveform, impulse train of annotated exhalation onsets).

    AIR_400 files store only the waveform (unit impulses convolved with a Gaussian,
    sigma = 4 frames); impulses are recovered as its local maxima.

    Both are returned on the video's frame grid: like the official AIR-400 loader
    (base_dataset._resample_ppg), labels are stretched to the video frame count. This matters
    for AIR_400_S07, whose labels are 10 Hz (600 samples) while the video is 15 fps (902 frames).
    """
    with h5py.File(clip.label, "r") as h:
        resp = np.asarray(h["respiration"], float)
        imp_raw = np.asarray(h["impulse"], float) if "impulse" in h else None
    if imp_raw is not None:
        idx = np.flatnonzero(imp_raw > 0.5)
    else:
        idx, _ = sps.find_peaks(resp, height=0.5 * 0.0997, distance=3)
    n_out = clip.n_video if clip.n_video > 0 else len(resp)
    scale = n_out / len(resp)
    resp_v = np.interp(np.linspace(1, len(resp), n_out), np.arange(1, len(resp) + 1), resp)
    imp = np.zeros(n_out)
    imp[np.clip(np.round(idx * scale).astype(int), 0, n_out - 1)] = 1.0
    return resp_v, imp


def chunked_len(n: int, chunk: int = 180) -> int:
    """AIR-400 evaluation drops the trailing partial 180-frame chunk."""
    return (n // chunk) * chunk
