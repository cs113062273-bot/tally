"""Targeted TypeScript tracker-resolution ablation on cached AIR and VEP-dev frames."""

from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from compare_ts import vep_dev_rows


ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / "results"
OUT = RES / "v7" / "tracker_probe.json"
VEP_KEYS = ["VEP_100-4807", "VEP_100-4818", "VEP_100-4980", "VEP_100-4957"]
AIR_KEY = "AIR_125_S04_024"


def run(task):
    row, stab, cache = task
    model_path = RES / "fold_models_v7" / f"models_fold{row.fold}.json"
    model = json.loads(model_path.read_text(encoding="utf-8"))
    if model["params"]["stab"] != 2:
        raise ValueError(f"Unexpected tracker configuration in {model_path.name}")
    model["params"]["stab"] = stab
    with tempfile.TemporaryDirectory(prefix="tally-tracker-") as tmp:
        work = Path(tmp)
        (work / "model.json").write_text(json.dumps(model), encoding="utf-8")
        (work / "keys.txt").write_text(f"{row.key}\n", encoding="utf-8")
        subprocess.run(
            ["node", "node_modules/tsx/dist/cli.mjs", "scripts/run_engine.ts", str(work / "model.json"),
             str(work / "keys.txt"), str(work / "rows.csv"), str(cache), "1"],
            cwd=ROOT / "web", check=True,
        )
        estimate = pd.read_csv(work / "rows.csv").iloc[0]
    return row.key, str(stab), {k: estimate[k].item() for k in ("rr", "hw90", "cam", "ms")}


def main():
    vep = vep_dev_rows().set_index("key").loc[VEP_KEYS][["ref", "fold"]]
    air = pd.read_csv(RES / "engine_eval_v5n_all.csv").query("scale == 1").set_index("key").loc[[AIR_KEY], ["ref", "fold"]]
    archive = RES / "engine_eval_v7"
    estimates = pd.concat([pd.read_csv(archive / "vepdev.csv"), pd.read_csv(archive / "air_s1.csv")]).set_index("key")
    cache = Path(os.environ.get("TALLY_CACHE", ROOT.parent / "data" / "cache")).resolve()
    cohort = pd.concat([vep, air])
    cases = {k: {"reference": row.ref, "fold": int(row.fold), "archived_stab2": {
        field: estimates.loc[k, field].item() for field in ("rr", "hw90", "cam", "ms")
    }} for k, row in cohort.iterrows()}
    tasks = [(row, stab, cache / ("vep320" if row.key in VEP_KEYS else "g320"))
             for row in cohort.reset_index().itertuples(index=False)
             for stab in ((2, 1) if row.key in (VEP_KEYS[0], AIR_KEY) else (1,))]
    with ThreadPoolExecutor(max_workers=2) as executor:
        for key, stab, estimate in executor.map(run, tasks):
            if stab == "2":
                for field in ("rr", "hw90", "cam"):
                    if not np.isclose(estimate[field], cases[key]["archived_stab2"][field], rtol=0, atol=1e-7):
                        raise ValueError(f"Current stab=2 differs from archive on {key} ({field})")
            cases[key][f"rerun_stab{stab}"] = estimate
    result = {
        "scope": "Targeted ablation on five previously studied cases. No VEP-test cases.",
        "only_change": "v7 params.stab (2 to 1) with the same TypeScript engine and fold model",
        "cases": cases,
    }
    OUT.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(OUT.name)


if __name__ == "__main__":
    main()
