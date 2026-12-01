"""Download the Bangladesh paediatric video expert panel (VEP) dataset (CC BY 4.0) from Mendeley Data.
Khan AM et al., "Video Dataset for Respiratory Rate Counting in Children", Mendeley Data v2,
doi:10.17632/72dd3rkttf.2. Files go to data/vep/ (outside the repo), mirroring the dataset's folder tree.
usage: python research/scripts/fetch_vep.py
"""
import json
import os
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor

API = "https://data.mendeley.com/public-api/datasets/72dd3rkttf"
VER = 2
OUT = os.path.join(os.path.dirname(__file__), "..", "..", "..", "data", "vep")
UA = {"User-Agent": "Mozilla/5.0 (research download)"}


def get(url):
    for i in range(5):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
                return json.load(r)
        except Exception as e:  # noqa: BLE001
            print("retry", url, e, file=sys.stderr)
            time.sleep(2 * (i + 1))
    raise RuntimeError(url)


def main():
    folders = get(f"{API}/folders/{VER}")
    by_id = {f["id"]: f for f in folders}

    def path_of(fid):
        parts = []
        while fid in by_id:
            parts.append(by_id[fid]["name"])
            fid = by_id[fid].get("parent_id")
        return os.path.join(*reversed(parts)) if parts else ""

    ids = ["root"] + [f["id"] for f in folders]
    with ThreadPoolExecutor(8) as ex:
        listings = list(ex.map(lambda fid: (fid, get(f"{API}/files?folder_id={fid}&version={VER}")), ids))
    manifest, todo = [], []
    for fid, files in listings:
        for f in files:
            cd = f.get("content_details", {})
            rel = os.path.join(path_of(fid) if fid != "root" else "", f["filename"])
            manifest.append(dict(path=rel, size=cd.get("size"), sha256=cd.get("sha256_hash")))
            dst = os.path.join(OUT, rel)
            if not (os.path.exists(dst) and os.path.getsize(dst) == cd.get("size")):
                todo.append((cd["download_url"], dst))

    def fetch(job):
        url, dst = job
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        for i in range(5):
            try:
                with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=300) as r,                         open(dst + ".part", "wb") as fo:
                    while chunk := r.read(1 << 20):
                        fo.write(chunk)
                os.replace(dst + ".part", dst)
                return dst
            except Exception as e:  # noqa: BLE001
                print("retry", dst, e, file=sys.stderr, flush=True)
                time.sleep(3 * (i + 1))
        return None

    print("files", len(manifest), "to download", len(todo), flush=True)
    with ThreadPoolExecutor(6) as ex:
        for i, r in enumerate(ex.map(fetch, todo)):
            print(i + 1, r, flush=True)
    json.dump(manifest, open(os.path.join(OUT, "manifest.json"), "w"), indent=1)
    print("done", len(manifest), "files", sum(m["size"] or 0 for m in manifest) / 1e9, "GB")


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    main()
