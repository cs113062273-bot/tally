"""Replay frozen expert outputs, evaluate motion routing and quantify its decision trade-offs."""

import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
from compare_ts import calls, intervals, vep_dev_rows
from exp_rule6 import EDGES, wq
from final_numbers import air_rows
from tally_ref.stats import paired


ROOT = Path(__file__).resolve().parents[2]
RES = ROOT / "results"
CAM = 0.3
DISAGREE = 5.0
THRESHOLDS = (40, 50, 60)
FIELDS = ["rr", "dscale", "hw90", "ms", *[f"h{t}" for t in THRESHOLDS]]


def load_development():
    air, _ = air_rows()
    vep = vep_dev_rows()
    saved = pd.read_csv(RES / "vep/v6dev/engine.csv").set_index("key")
    if set(saved.index) != set(vep.key) or not saved.index.is_unique:
        raise ValueError("Unexpected VEP-dev v6 prediction roster")
    rates = saved.loc[vep.key, "rr"].to_numpy()
    np.testing.assert_allclose(rates, vep.rr, atol=1e-9, rtol=0)
    vep["frozen_hw90"] = saved.loc[vep.key, "hw90"].to_numpy()
    vep["frozen_ok"] = saved.loc[vep.key, "decision"].eq("ok").to_numpy()
    old = pd.concat([air, vep], ignore_index=True)
    for threshold in THRESHOLDS:
        old[f"h{threshold}"] = old[f"hL{threshold}"]
    old["hw90"] = intervals(old, "mixw")
    src7 = RES / "engine_eval_v7"
    table7 = pd.concat(
        [pd.read_csv(src7 / f"air_s{s:g}.csv").assign(domain="air") for s in (.6, 1, 1.5, 2)]
        + [pd.read_csv(src7 / "vepdev.csv").assign(domain="vep")], ignore_index=True,
    ).rename(columns={"scale": "dscale", "tscale": "scale"})
    keys = ["domain", "key", "scale"]
    m = old[keys + ["ref", "subject", "fold", "imci_thr", "age_m", "frozen_hw90", "frozen_ok"] + FIELDS].merge(
        table7[keys + FIELDS + ["decision", "cam"]], how="outer", on=keys, validate="one_to_one",
        suffixes=("6", "7"), indicator=True,
    )
    if not m["_merge"].eq("both").all() or m.groupby("domain").size().to_dict() != {"air": 1580, "vep": 137}:
        raise ValueError("Incomplete expert pairing")
    if not np.isfinite(m[[f"{k}{v}" for k in FIELDS for v in "67"] + ["cam"]]).all().all():
        raise ValueError("Invalid expert rows")
    np.testing.assert_array_equal(m.decision.eq("ok"), m.hw907 <= .5 * m.rr7)
    return m.drop(columns="_merge")


def routed(rows):
    pick = rows.cam.ge(CAM).to_numpy()
    d = rows.copy()
    d["route_v7"] = pick
    d["width_gate"] = np.where(pick, .50, .35)
    d["disagreement"] = (d.rr6 - d.rr7).abs()
    for field in FIELDS:
        d[field] = np.where(pick, d[f"{field}7"], d[f"{field}6"])
    return d


def expert(rows, version):
    d = rows[[f"{field}{version}" for field in FIELDS]].copy()
    d.columns = FIELDS
    d["decision"] = np.where(d.hw90 <= (.35 if version == 6 else .50) * d.rr, "ok", "recount")
    return d


def score_policy(d, threshold):
    e6, e7 = expert(d, 6), expert(d, 7)
    c6, c7 = calls(e6, threshold, .6), calls(e7, threshold, .6)
    branch = np.where(d.route_v7, c7, c6)
    veto = (d.disagreement.to_numpy() > DISAGREE) | (np.where(d.route_v7, c6, c7) == "fast")
    guarded = np.where((branch == "notfast") & veto, "recount", branch)
    protect_below = veto | (c6 != "notfast")
    result = {"v6": c6, "v7": c7, "routing": branch, "disagreement_veto": guarded,
              "protect_below": np.where((branch == "notfast") & protect_below, "recount", branch)}
    if "calibrated_hw90" in d:
        e = d.copy()
        e["hw90"] = e.calibrated_hw90
        e["decision"] = np.where(e.hw90 <= e.width_gate * e.rr, "ok", "recount")
        updated = calls(e, threshold, .6)
        result["recalibrated"] = updated
        result["recalibrated_protect_below"] = np.where(
            (updated == "notfast") & protect_below, "recount", updated,
        )
    return result


def decision_counts(decisions, is_fast, baseline, young=None):
    fast = decisions == "fast"
    below = decisions == "notfast"
    positive = {"fast": int((fast & is_fast).sum()), "miss": int((below & is_fast).sum()), "n": int(is_fast.sum())}
    negative = {"false_fast": int((fast & ~is_fast).sum()), "below": int((below & ~is_fast).sum()), "n": int((~is_fast).sum())}
    summary = {
        "expert_fast": positive, "expert_below": negative, "recount": int((decisions == "recount").sum()),
        "new_misses": int((below & is_fast & (baseline != "notfast")).sum()),
        "new_false_fast": int((fast & ~is_fast & (baseline != "fast")).sum()),
    }
    committed = negative["below"] + negative["false_fast"]
    summary["specificity_among_committed"] = negative["below"] / committed if committed else None
    if young is not None:
        direct = fast & ~young
        summary["ui_without_tally"] = {
            "correct_elevated": int((direct & is_fast).sum()), "false_elevated": int((direct & ~is_fast).sum()),
            "unresolved": int((~direct).sum()),
        }
    return summary


def decision_table(d, threshold, young=None):
    fast = d.ref.to_numpy() >= threshold
    table = score_policy(d, threshold)
    return {name: decision_counts(value, fast, table["v6"], young) for name, value in table.items()}


def rate_metrics(d, rate):
    error = (d[rate] - d.ref).abs()
    return {"n": len(d), "mae": float(error.mean()), "absolute_error_gt10": int((error > 10).sum())}


def development_gates(point, clinic, air):
    out = {}
    for name, counts in clinic.items():
        baseline = name in ("v6", "v7")
        expert_name = name if baseline else "routing"
        cohorts = [counts, *(air[str(t)][name] for t in THRESHOLDS)]
        delta_air = [point[s]["point"][expert_name]["mae"] - point[s]["point"]["v6"]["mae"]
                     for s in ("air_1x", "air_all")]
        out[name] = {
            "clinic_paired_mae_improvement": False if name == "v6" else
            point["vep_dev"][f"{'v7' if name == 'v7' else 'routing'}_vs_v6"]["delta_ci"][1] < 0,
            "air_mae_increase_at_most_0_3": max(delta_air) <= .3,
            "clinic_recount_no_higher": counts["recount"] <= clinic["v6"]["recount"],
            "miss_at_most_5_percent_all_thresholds": all(
                row["expert_fast"]["miss"] / row["expert_fast"]["n"] <= .05 for row in cohorts
            ),
            "committed_specificity_at_least_95_percent": all(
                row["specificity_among_committed"] is not None and row["specificity_among_committed"] >= .95
                for row in cohorts
            ),
            "clinic_no_new_misses": counts["new_misses"] == 0,
        }
    return out


def runtime_cases(d):
    # Replay the v6 cross-fitted scale calibration in the TypeScript probe.
    is_vep = d.domain.eq("vep").to_numpy()
    weights = np.where(is_vep, (~is_vep).sum() / is_vep.sum(), 1.)
    bins = np.digitize(d.rr6, EDGES)
    residual = (d.rr6 - d.ref).abs().to_numpy() / d.dscale6.to_numpy()
    fold = d.fold.to_numpy()
    quantiles = []
    for f in range(6):
        masks = [(fold != f) & (bins == b) for b in range(len(EDGES) + 1)]
        quantiles.append({str(level): [wq(residual[m], weights[m], level / 100) for m in masks]
                          for level in (80, 90, 95)})
    q90 = np.array([q["90"] for q in quantiles])
    np.testing.assert_allclose(q90[fold, bins] * d.dscale6, d.hw906, atol=1e-9, rtol=0)
    cases = []
    for key in ("AIR_125_S04_024", "VEP_100-4957", "VEP_100-4868"):
        case = d[d.key.eq(key) & d.scale.eq(1)]
        row = case.iloc[0]
        threshold = int(row.imci_thr) if row.domain == "vep" else 40
        calls_at_cutoff = score_policy(case, np.array([threshold]))
        cases.append({
            "key": key, "fold": int(row.fold), "clinic": row.domain == "vep", "threshold": threshold,
            "reference": row.ref, "camera_spread": row.cam, "route": 7 if row.route_v7 else 6,
            "rr6": row.rr6, "rr7": row.rr7, "hw906": row.hw906, "hw907": row.hw907,
            "call": calls_at_cutoff["protect_below"][0],
        })
    return {"v6_edges": EDGES, "v6_q_by_fold": quantiles, "cases": cases}


def stress_table():
    rows = pd.read_csv(RES / "robustness_ts/rows.csv").rename(columns={"scale": "dscale"})
    key = ["key", "cond", "subject", "ref", "fold"]
    left, right = [rows[rows.version.eq(v)][key + FIELDS + (["cam"] if v == "v7" else [])] for v in ("v6", "v7")]
    d = routed(left.merge(right, on=key, validate="one_to_one", suffixes=("6", "7")))
    if len(d) != 153 or d.groupby("cond").subject.nunique().ne(17).any():
        raise ValueError("Perturbation pairing is incomplete")
    out = {}
    for name, group in d.groupby("cond"):
        entry = {"route_v7": int(group.route_v7.sum()), "n": len(group)}
        for label, rate, gate in (("v6", "rr6", .35), ("v7", "rr7", .50), ("routing", "rr", group.width_gate)):
            half_width = group.hw90 if label == "routing" else group[f"hw90{label[-1]}"]
            accepted = half_width <= gate * group[rate]
            entry[label] = {**rate_metrics(group, rate), "accepted": int(accepted.sum()),
                            "accepted_error_gt10": int((accepted & ((group[rate] - group.ref).abs() > 10)).sum())}
        entry["thresholds"] = {str(t): decision_table(group, np.full(len(group), t)) for t in THRESHOLDS}
        out[name] = entry
    return out


def main():
    d = routed(load_development())
    d["rr_mean"] = (d.rr6 + d.rr7) / 2
    d["rr_maximum"] = d[["rr6", "rr7"]].max(axis=1)
    d["rr_oracle"] = np.where((d.rr6 - d.ref).abs() <= (d.rr7 - d.ref).abs(), d.rr6, d.rr7)
    d["calibrated_hw90"] = intervals(d, "mixw")
    air, vep = (d[d.domain.eq(label)] for label in ("air", "vep"))
    cohorts = {"air_1x": air[air.scale.eq(1)], "air_all": air, "vep_dev": vep, "vep_at_least_60": vep[vep.ref.ge(60)]}
    point = {}
    for name, cohort in cohorts.items():
        point[name] = {
            "route_v7": int(cohort.route_v7.sum()),
            "point": {label: rate_metrics(cohort, rate) for label, rate in
                      [("v6", "rr6"), ("v7", "rr7"), ("mean", "rr_mean"), ("maximum", "rr_maximum"),
                       ("routing", "rr"), ("oracle", "rr_oracle")]},
            "routing_vs_v6": paired(cohort, "rr", "rr6"),
            "coverage": {label: float(((cohort[rate] - cohort.ref).abs() <= cohort[width]).mean())
                         for label, rate, width in [("v6", "rr6", "hw906"), ("v7", "rr7", "hw907"),
                                                    ("routing", "rr", "hw90"), ("recalibrated", "rr", "calibrated_hw90")]},
            "median_engine_seconds_v7": float(cohort.ms7.median() / 1000),
            "median_engine_seconds_v6": float(cohort.ms6.median() / 1000),
            "median_engine_seconds_both_serial_estimate": float((cohort.ms6 + cohort.ms7).median() / 1000),
        }
    point["vep_dev"]["v7_vs_v6"] = paired(vep, "rr7", "rr6")
    td = vep.imci_thr.to_numpy()
    vep_calls = decision_table(vep, td, vep.age_m.to_numpy() < 2)
    air_calls = {str(t): decision_table(air, np.full(len(air), t)) for t in THRESHOLDS}
    c6_frozen = expert(vep, 6).assign(hw90=vep.frozen_hw90, decision=np.where(vep.frozen_ok, "ok", "recount"))
    c6_frozen = calls(c6_frozen, td, .6)
    shared = vep[(vep.rr6 < vep.ref - 10) & (vep.rr7 < vep.ref - 10)]
    policy = score_policy(vep, td)
    newly_missed = {name: vep.key[(decision == "notfast") & (vep.ref >= td) & (policy["v6"] != "notfast")].tolist()
                    for name, decision in policy.items()}
    result = {
        "scope": "Exploratory development replay of archived TypeScript outputs and paired AIR perturbations.",
        "thresholds": {"camera_spread_px": CAM, "disagreement_breaths_per_minute": DISAGREE},
        "point_estimates": point, "vep_decisions": vep_calls, "air_decisions": air_calls,
        "v6_frozen_clinic_interval_replay": decision_counts(c6_frozen, vep.ref.to_numpy() >= td, c6_frozen),
        "development_gates": development_gates(point, vep_calls, air_calls),
        "newly_missed_vep_cases": newly_missed,
        "runtime_probe": runtime_cases(d),
        "shared_underestimates_gt10_vep": {
            "n": len(shared), "expert_fast": int((shared.ref >= shared.imci_thr).sum()),
            "cases": shared[["key", "ref", "imci_thr", "rr6", "rr7", "cam"]].to_dict("records"),
        },
        "stress": stress_table(),
    }
    (RES / "v7/hybrid_eval.json").write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf-8")
    for name, r in point.items():
        print(name, {k: round(v["mae"], 4) for k, v in r["point"].items()}, r["routing_vs_v6"]["delta_ci"])
    for name, r in vep_calls.items():
        print(name, r["expert_fast"], "false fast", r["expert_below"]["false_fast"],
              "recount", r["recount"], "current UI", r["ui_without_tally"])
    for name in ("shake0.5", "shake1.5", "shake4"):
        r = result["stress"][name]
        print(name, "route v7", r["route_v7"], "accepted gross", r["routing"]["accepted_error_gt10"])


if __name__ == "__main__":
    main()
