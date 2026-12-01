"""Subject-isolated ranker and signal-source ablation on cached development analysis."""

import argparse
from concurrent.futures import ProcessPoolExecutor
import json
from pathlib import Path
import pickle
import sys

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent), str(HERE.parent / "scripts")]
import cands
from cands_sel import pairs, train_mask
from deformation import proposed_waves
from exp_rule6 import EDGES, stats, wq
from harness import rows
from tally_ref.data import CACHE
from tally_ref.pipeline import consensus, load
from tally_ref.decide import hgb


ROOT = HERE.parents[1]
OUT = ROOT / "results/v7/ranker_ablation.json"
WORK = Path(CACHE) / "ranker_ablation"
QUALITY = ["source_local", "source_deformation", "wave_ac", "wave_cv", "wave_agree", "deform_power"]
MODES = {
    "delta_binary": ("delta", "binary", 0),
    "context_binary": ("context", "binary", 0),
    "full_binary": ("full", "binary", 0),
    "full_absolute": ("full", "absolute", 0),
    "full_clinical": ("full", "clinical", 0),
    "full_local": ("full", "absolute", 1),
    "full_deformation": ("full", "absolute", 2),
    "full_deformation_clinical": ("full", "clinical", 2),
}


def collect_candidates(analysis, key, tag):
    prominence = np.maximum(analysis.feats[:, cands.I_PP], 0)
    weights = .25 + .75 * prominence / max(prominence.max(), 1e-12)
    base = cands.pool(analysis, weights, key, tag)
    raw = np.where(analysis.inner, consensus(analysis, weights)[0], 0)
    high = {f"h{cutoff}": float(raw[analysis.fb >= cutoff / 60].max() / max(raw.max(), 1e-12))
            for cutoff in (40, 50, 60)}
    ctx = {name: base[0][name] for name in cands.CTX}
    proposals = []
    for h in base:
        r = h["rc32"] if np.isfinite(h["rc32"]) else 60 * h["f"]
        proposals.append(dict(h, source=0, rate=r, wave_ac=h["ac32"], wave_cv=h["cv32"],
                              wave_agree=h["agree32"], deform_power=0.))
        if np.isfinite(h["rc"]):
            proposals.append(dict(h, source=1, rate=h["rc"], wave_ac=h["ac_h"], wave_cv=h["cv"],
                                  wave_agree=h["agree"], deform_power=0.))
    for h in proposed_waves(analysis):
        proposals.append(dict(key=key, tag=tag, ratio0=h["f"] / base[0]["f"], **ctx, **h))
    return [dict(h, **high, source_local=float(h["source"] == 1), source_deformation=float(h["source"] == 2))
            for h in proposals]


def clip(job):
    key, tag = job
    return collect_candidates(load(str(Path(CACHE) / f"ana_{tag}" / f"{key}.npz")), key, tag)


def candidate_table(data, workers):
    path = WORK / "candidates.pkl"
    if path.exists():
        return pd.read_pickle(path)
    jobs = list(data[["key", "tag"]].itertuples(index=False, name=None))
    proposals = []
    with ProcessPoolExecutor(max_workers=workers) as pool:
        for i, value in enumerate(pool.map(clip, jobs, chunksize=4), 1):
            proposals.extend(value)
            if i % 200 == 0:
                print(f"Candidate sets {i}/{len(jobs)}", flush=True)
    table = pd.DataFrame(proposals)
    table.to_pickle(path)
    return table


def representation(table, left, right, mode, use_sources):
    candidate = cands.HYP + (QUALITY if use_sources else [])
    if mode == "delta":
        candidate += cands.REL + cands.CTX
    values = table[candidate].to_numpy(dtype=np.float32)
    diff = values[left] - values[right]
    if mode == "delta":
        return diff, candidate
    context = table[cands.CTX].to_numpy(dtype=np.float32)[left]
    names = [f"d:{name}" for name in candidate] + [f"c:{name}" for name in cands.CTX]
    if mode == "context":
        return np.column_stack([diff, context]), names
    absolute = table[candidate + cands.REL].to_numpy(dtype=np.float32)
    names += [f"{side}:{name}" for side in ("l", "r") for name in candidate + cands.REL]
    return np.column_stack([diff, context, absolute[left], absolute[right]]), names


def targets(c, kind):
    if kind == "binary":
        return (np.abs(60 * c.f - c.ref) >= np.maximum(1.5, .06 * c.ref)).astype(float).to_numpy()
    error = (c.rate - c.ref).abs()
    if kind == "clinical":
        pos = c.ref >= c.imci_thr
        call = c.rate >= c.imci_thr
        error += c.domain.eq("vep") * (15 * (pos & ~call) + 10 * (~pos & call))
    return error.to_numpy()


def choose(table, left, right, prob):
    p = np.bincount(left, weights=prob, minlength=len(table))
    den = np.bincount(left, minlength=len(table))
    table = table.assign(score=p / np.maximum(den, 1))
    return table.loc[table.groupby("gid").score.idxmax()].copy()


def prepare(raw, data, largest_source):
    c = raw[raw.source <= largest_source].merge(data, on=["key", "tag"], validate="many_to_one")
    c = cands.add_relative(c)
    c["gid"] = c.groupby(["key", "tag"], sort=True).ngroup()
    return c.sort_values("gid", kind="stable").reset_index(drop=True)


def calibrate(prediction, calibration):
    error = (calibration.rate - calibration.ref).abs().to_numpy()
    is_vep = calibration.domain.eq("vep").to_numpy()
    weights = np.where(is_vep, (~is_vep).sum() / max(is_vep.sum(), 1), 1.)
    cb = np.digitize(calibration.rate, EDGES)
    pooled = wq(error, weights, .9)
    q90 = [wq(error[cb == b], weights[cb == b], .9) if (cb == b).sum() >= 5 else pooled
           for b in range(len(EDGES) + 1)]
    prediction["hw90"] = np.asarray(q90)[np.digitize(prediction.rate, EDGES)]
    return q90


def decisions(d, cutoff):
    accepted = d.hw90.to_numpy() <= .5 * d.rate.to_numpy()
    h = d[["h40", "h50", "h60"]].to_numpy()[np.arange(len(d)), (np.asarray(cutoff) // 10 - 4).astype(int)]
    fast = accepted & (d.rate - d.hw90 >= cutoff)
    below = accepted & (d.rate + d.hw90 < cutoff) & (h < .6)
    return np.where(fast, "fast", np.where(below, "notfast", "recount"))


def metrics(d):
    error = (d.rate - d.ref).abs()
    return dict(n=len(d), mae=float(error.mean()), recall_at_1_within_5=float((error <= 5).mean()),
                pool_recall_within_5=float(d.pool_hit.mean()), coverage90=float((error <= d.hw90).mean()),
                large_errors=int((error > 10).sum()))


def fit_mode(raw, data, name, mode, loss, source):
    table = prepare(raw, data, source)
    pool_hit = ((table.rate - table.ref).abs() <= 5).groupby(table.gid).any()
    left, right = pairs(table)
    cost = targets(table, loss)
    labels = (cost[left] < cost[right]).astype(np.int8)
    eligible = train_mask(table).to_numpy()[left] & (cost[left] != cost[right])
    pair_fold = table.fold.to_numpy()[left]
    predictions = []
    models = []
    for held in range(6):
        cal = (held + 1) % 6
        train = eligible & (pair_fold != held) & (pair_fold != cal)
        fit_x, feats = representation(table, left[train], right[train], mode, source > 0)
        model = hgb(max_iter=100, max_leaf_nodes=15).fit(fit_x, labels[train])
        del fit_x
        selected = []
        for fold in (held, cal):
            mask = pair_fold == fold
            x, _ = representation(table, left[mask], right[mask], mode, source > 0)
            picked = choose(table, left[mask], right[mask], model.predict_proba(x)[:, 1])
            selected.append(picked[picked.fold == fold].copy())
        prediction, calibration = selected
        q90 = calibrate(prediction, calibration)
        prediction["pool_hit"] = prediction.gid.map(pool_hit)
        predictions.append(prediction)
        models.append({"ranker": model, "features": feats, "q90": q90, "source": source, "mode": mode})
    out = pd.concat(predictions, ignore_index=True)
    air, vep = (out[out.domain.eq(d)] for d in ("air", "vep"))
    assert len(out) == len(data) and not out.duplicated(["key", "tag"]).any()
    cutoff = vep.imci_thr.to_numpy(dtype=int)
    call = decisions(vep, cutoff)
    vep_fast = vep.ref >= cutoff
    result = dict(air_1x=metrics(air[air.scale.eq(1)]), air_all=metrics(air), vep_dev=metrics(vep),
                  vep_60plus=metrics(vep[vep.ref.ge(60)]),
                  air_decisions={str(t): stats(decisions(air, np.full(len(air), t)), air.ref >= t) for t in (40, 50, 60)},
                  clinic_decisions=stats(call, vep_fast),
                  direct_correct_fast=int(((call == "fast") & vep_fast & (vep.age_m >= 2)).sum()),
                  direct_false_fast=int(((call == "fast") & ~vep_fast & (vep.age_m >= 2)).sum()))
    with (WORK / f"{name}.pkl").open("wb") as f:
        pickle.dump(models, f)
    out[["key", "tag", "subject", "fold", "domain", "scale", "ref", "rate", "hw90", "source", "pool_hit"]].to_csv(
        WORK / f"{name}.csv", index=False)
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--collect-only", action="store_true")
    args = parser.parse_args()
    WORK.mkdir(parents=True, exist_ok=True)
    data = rows("v7u")
    assert len(data) == 1717 and data.groupby("subject").fold.nunique().eq(1).all()
    raw = candidate_table(data, args.workers)
    if args.collect_only:
        return
    output = {}
    for name, opts in MODES.items():
        output[name] = fit_mode(raw, data, name, *opts)
        print(name, {s: round(output[name][s]["mae"], 4) for s in ("air_1x", "vep_dev", "vep_60plus")}, flush=True)
    OUT.write_text(json.dumps({"scope": "Matched development ablation with fixed label-free block weights.",
                               "results": output}, indent=2, allow_nan=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
