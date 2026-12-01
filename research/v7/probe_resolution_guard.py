"""Check if tracker agreement rejects v7's false elevated estimates under periodic shake."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import sys
import tempfile
import zlib

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from eval_hybrid import DISAGREE, load_development, routed, score_policy
from probe_tracker import RES, ROOT, run
from exp_robust import CONDS, degrade


OUT = RES / "v7" / "hybrid_resolution_guard.json"
CACHE = Path(os.environ.get("TALLY_CACHE", ROOT.parent / "data/cache")).resolve()


def cases():
    clinic = routed(load_development()).query("domain == 'vep'").copy()
    clinic["threshold"] = clinic.imci_thr.astype(int)
    clinic["call"] = score_policy(clinic, clinic.threshold.to_numpy())["protect_below"]
    clinic = clinic[clinic.route_v7 & (clinic.call == "fast") & (clinic.age_m >= 2) & (clinic.ref >= clinic.threshold)]
    stress = pd.read_csv(RES / "robustness_ts/rows.csv")
    stress = stress[stress.version.eq("v7") & stress.cond.isin(["shake1.5", "shake4"])]
    stress = stress[stress.cam.ge(.3) & (stress.ref < 40) & stress.decision.eq("ok") & (stress.rr - stress.hw90 >= 40)]
    stress = stress.rename(columns={"rr": "rr7", "hw90": "hw907"}).assign(threshold=40)
    if len(stress) != 8 or len(clinic) != 15:
        raise ValueError("Unexpected probe cohort")
    return pd.concat([clinic.assign(cond="clinic"), stress]).sort_values(["cond", "key"])


def evaluate(task):
    row, check = task
    if row.cond == "clinic":
        _, _, full = run((row, 1, CACHE / "vep320"))
    else:
        index, (kind, value) = next((i, (kind, value)) for i, (kind, value) in enumerate(CONDS)
                                    if f"{kind}{value:g}" == row.cond)
        raw = np.load(CACHE / "g320" / f"{row.key}.npy")
        frames = raw.astype(np.float32) / (257 if raw.dtype == np.uint16 else 1)
        seed = zlib.crc32(f"{row.key}:{index}".encode())
        degraded = degrade(frames, kind, value, np.random.default_rng(seed)).astype(np.float32)
        with tempfile.TemporaryDirectory(prefix="tally-shake-guard-") as tmp:
            np.save(Path(tmp) / f"{row.key}.npy", degraded)
            if check:
                _, _, half = run((row, 2, Path(tmp)))
                np.testing.assert_allclose([half["rr"], half["hw90"]], [row.rr7, row.hw907], atol=1e-7, rtol=0)
            _, _, full = run((row, 1, Path(tmp)))
    retains = full["rr"] >= row.threshold and abs(full["rr"] - row.rr7) <= DISAGREE
    return {"key": row.key, "condition": row.cond, "reference": row.ref, "threshold": row.threshold, "half_rate": row.rr7,
            "full_rate": full["rr"], "full_half_width": full["hw90"], "full_ms": full["ms"], "retains": bool(retains),
            "archived_perturbation_reproduced": check}


def main():
    tasks = list(cases().itertuples(index=False))
    first_stress = next(i for i, row in enumerate(tasks) if row.cond != "clinic")
    with ThreadPoolExecutor(max_workers=2) as executor:
        rows = list(executor.map(evaluate, [(row, i == first_stress) for i, row in enumerate(tasks)]))
    counts = {}
    for name in ("clinic", "shake1.5", "shake4"):
        subset = [row for row in rows if row["condition"] == name]
        counts[name] = {"n": len(subset), "retained": sum(row["retains"] for row in subset)}
    result = {"scope": "Selected development positives and false elevated estimates at AIR 40/min under two synthetic shake conditions.",
              "required_agreement_breaths_per_minute": DISAGREE, "counts": counts, "cases": rows}
    OUT.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(counts, flush=True)


if __name__ == "__main__":
    main()
