"""Test the fixed camera gate with each new ranker as the moving-camera expert."""

import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ranker_ablation import WORK, MODES, decisions
from eval_hybrid import CAM, DISAGREE, RES, decision_counts, expert, load_development
from compare_ts import calls
from tally_ref.stats import paired


def joins(base, proposals, name):
    selected = pd.read_csv(WORK / f"{name}.csv")
    assert len(selected) == 1717 and not selected.duplicated(["domain", "key", "scale"]).any()
    cols = ["key", "tag", "h40", "h50", "h60"]
    selected = selected.merge(proposals[cols].drop_duplicates(["key", "tag"]), on=["key", "tag"], validate="one_to_one")
    shared = base.merge(selected[["key", "domain", "scale", "rate", "hw90", "h40", "h50", "h60"]],
                        on=["key", "domain", "scale"], validate="one_to_one")
    assert len(shared) == len(base)
    shared["v7like"] = shared.cam >= CAM
    shared["rr"] = np.where(shared.v7like, shared.rate, shared.rr6)
    shared["hw"] = np.where(shared.v7like, shared.hw90, shared.hw906)
    return shared


def classify(data, cutoff, young=None):
    baseline = calls(expert(data, 6), cutoff, .6)
    candidate = decisions(data, cutoff)
    picked = np.where(data.v7like, candidate, baseline)
    blocked = (baseline != "notfast") | (candidate == "fast") | ((data.rate - data.rr6).abs() > DISAGREE)
    guarded = np.where((picked == "notfast") & blocked, "recount", picked)
    return decision_counts(guarded, data.ref >= cutoff, baseline, young)


def main():
    base = load_development()
    proposals = pd.read_pickle(WORK / "candidates.pkl")
    result = {}
    for name in MODES:
        d = joins(base, proposals, name)
        air, vep = (d[d.domain.eq(k)] for k in ("air", "vep"))
        scopes = {"air_1x": air[air.scale.eq(1)], "air_all": air, "vep_dev": vep, "vep_60plus": vep[vep.ref.ge(60)]}
        estimates = {key: {"n": len(g), "mae": float((g.rr - g.ref).abs().mean()),
                           "coverage90": float(((g.rr - g.ref).abs() <= g.hw).mean())}
                     for key, g in scopes.items()}
        p = paired(vep, "rr", "rr6")
        v = classify(vep, vep.imci_thr.to_numpy(dtype=int), vep.age_m < 2)
        a = {str(t): classify(air, np.full(len(air), t, dtype=int)) for t in (40, 50, 60)}
        result[name] = {"estimates": estimates, "paired_vep_vs_v6": p, "vep_decisions": v, "air_decisions": a}
        print(name, {k: round(m["mae"], 4) for k, m in estimates.items()}, v["ui_without_tally"], flush=True)
    (RES / "v7/ranker_ablation_routing.json").write_text(
        json.dumps({"scope": "Development replay. v6 rate and interval from archived cross-fitting, camera gate from archived TypeScript, "
                   "new rankers from the cached Python analysis. Negative calls retain the v6 disagreement guard.", "results": result},
                   indent=2, allow_nan=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
