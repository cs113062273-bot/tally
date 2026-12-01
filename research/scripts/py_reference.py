"""Python reference outputs of the deployed estimator (for TS parity).
usage: python research/scripts/py_reference.py <models.json> <keys.txt> <out.csv>"""
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import deploy  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402

MODELS = None


def work(args):
    key, models_path = args
    m = deploy.load_models(models_path)
    r = deploy.predict(np.load(os.path.join(CACHE, "g320", key + ".npy")), m)
    return dict(key=key, rr=r["rr"], rr_peak=r["rr_peak"], rr_count=r["rr_count"], hw90=r["hw"]["90"],
                scale=r["scale"], **r["q"])


if __name__ == "__main__":
    mp, kp, op = sys.argv[1:4]
    keys = [l.split(",")[0] for l in open(kp).read().split()]
    with ProcessPoolExecutor(12) as ex:
        rows = list(ex.map(work, [(k, mp) for k in keys]))
    pd.DataFrame(rows).to_csv(op, index=False)
