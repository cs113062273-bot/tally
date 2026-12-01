"""External validation set: VEP (Khan AM et al., Mendeley Data doi:10.17632/72dd3rkttf.2, CC BY 4.0).

332 ~60 s videos of children 0-59 months (Bangladesh, 3 facilities), chest/abdomen exposed. Reference: video expert
panel count (two reviewers, adjudicated when they differ by > 2). Writes
  data/vep/index.csv               key, path, facility, age_m, sex, ref, flags
  data/cache/vep320/<key>.npy      same front end as cache_frames.py (long side 320, gray16, box-avg to 10 Hz)
The dataset is used only for evaluation: nothing here is trained, tuned or calibrated on it.
usage: python -P research/scripts/build_vep.py [workers]
"""
import os
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
VEP = os.path.join(ROOT, "data", "vep")
OUT = os.path.join(ROOT, "data", "cache", "vep320")
LONG, FS = 320, 10


def decode(args):
    key, path = args
    dst = os.path.join(OUT, key + ".npy")
    if os.path.exists(dst):
        return key, "cached"
    pr = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                         "stream=width,height,r_frame_rate", "-of", "csv=p=0", path], capture_output=True, text=True)
    w, h, r = pr.stdout.strip().split(",")[:3]
    w, h = int(w), int(h)
    num, den = map(float, r.split("/"))
    fps = num / den
    W, H = (LONG, int(round(h * LONG / w / 2)) * 2) if w >= h else (int(round(w * LONG / h / 2)) * 2, LONG)
    k = max(1, int(round(fps / FS)))
    vf = f"format=gray16le,scale={W}:{H}:flags=area" + (f",tmix=frames={k}" if k > 1 else "") + f",fps={FS}"
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-an", "-vf", vf, "-f", "rawvideo",
                          "-pix_fmt", "gray16le", "-"], capture_output=True, check=True).stdout
    arr = np.frombuffer(raw, "<u2").reshape(-1, H, W)
    np.save(dst, arr)
    return key, arr.shape


def main(workers=6):
    meta = pd.read_stata(os.path.join(VEP, "Stata File", "Data Respiratory Rate Counting from Video Recording.dta"))
    paths = {}
    for dp, _, fs in os.walk(os.path.join(VEP, "Video Files")):
        for f in fs:
            if f.lower().endswith(".mp4"):
                paths[os.path.splitext(f)[0]] = os.path.join(dp, f)
    rows = []
    for r in meta.itertuples():
        p = paths.get(r.filename)
        if p is None:
            print("missing video", r.filename)
            continue
        rows.append(dict(key=f"VEP_{r.filename}", filename=r.filename, child_id=int(r.child_id), path=p,
                         facility=str(r.facility_code), age_m=int(r.age), sex=str(r.sex), ref=float(r.respiratory_rate),
                         duration=float(r.video_duration), cough_obs=str(r.cough_observed),
                         diff_breath_obs=str(r.diff_breath_observed)))
    idx = pd.DataFrame(rows)
    # one child per video in this release; keep child_id as the cluster for bootstrap CIs
    idx["subject"] = "VEP_" + idx.child_id.astype(str)
    # WHO IMCI fast-breathing cut-off by age: <2 months 60, 2-11 months 50, 12-59 months 40
    idx["imci_thr"] = np.where(idx.age_m < 2, 60, np.where(idx.age_m < 12, 50, 40))
    idx["fast_ref"] = (idx.ref >= idx.imci_thr).astype(int)
    idx.to_csv(os.path.join(VEP, "index.csv"), index=False)
    print(len(idx), "videos;", idx.subject.nunique(), "children; fast by IMCI:", int(idx.fast_ref.sum()))
    os.makedirs(OUT, exist_ok=True)
    with ProcessPoolExecutor(max_workers=int(workers)) as ex:
        for i, (k, s) in enumerate(ex.map(decode, list(zip(idx.key, idx.path)))):
            if i % 25 == 0:
                print(i, k, s, flush=True)
    with open(os.path.join(VEP, "keys.txt"), "w") as f:
        f.write("\n".join(idx.key))
    print("done")


if __name__ == "__main__":
    main(*sys.argv[1:])
