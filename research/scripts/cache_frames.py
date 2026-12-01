"""Decode every clip once into a compact grayscale cache.

Long side scaled to 320 px (area filter), grayscale, temporal box-average of
k = round(fps/10) frames, then sampled at 10 Hz. This mirrors the on-device
front end (capture -> downscale -> 10 Hz). Output: <cache>/g320/<key>.npy (T,H,W) uint16 (gray16: no rounding loss after area downscale).
"""
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from tally_ref.data import CACHE, list_clips  # noqa: E402

LONG = 320
FS_OUT = 10


def probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                          "stream=width,height", "-of", "csv=p=0", path], capture_output=True, text=True).stdout
    w, h = [int(v) for v in out.strip().split(",")[:2]]
    return w, h


def decode(args):
    key, path, fps = args
    dst = os.path.join(CACHE, "g320", key + ".npy")
    if os.path.exists(dst):
        return key, "cached"
    w, h = probe(path)
    if w >= h:
        W, H = LONG, int(round(h * LONG / w / 2)) * 2
    else:
        H, W = LONG, int(round(w * LONG / h / 2)) * 2
    k = max(1, int(round(fps / FS_OUT)))
    vf = f"format=gray16le,scale={W}:{H}:flags=area"
    if k > 1:
        vf += f",tmix=frames={k}"
    vf += f",fps={FS_OUT}"
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-an", "-vf", vf, "-f", "rawvideo",
                          "-pix_fmt", "gray16le", "-"], capture_output=True, check=True).stdout
    arr = np.frombuffer(raw, "<u2").reshape(-1, H, W)
    np.save(dst, arr)
    return key, arr.shape


def main():
    os.makedirs(os.path.join(CACHE, "g320"), exist_ok=True)
    jobs = [(c.key, c.video, c.fps) for c in list_clips()]
    with ProcessPoolExecutor(max_workers=12) as ex:
        for i, (k, s) in enumerate(ex.map(decode, jobs)):
            if i % 25 == 0:
                print(i, k, s, flush=True)
    print("done", len(jobs))


if __name__ == "__main__":
    main()
