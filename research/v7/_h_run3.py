"""v7 development harness: one cross-fit over AIR-400 (4 speeds) and VEP-dev (Dhaka site only).

Folds: AIR keeps its six published subject-disjoint folds; VEP-dev children get folds 0-5 (seeded permutation, the
same assignment as final_numbers.py). For fold k every learned stage is fitted on folds != k of the training
domains and scores fold k of both domains, so VEP-dev numbers are out-of-fold even when VEP-dev trains the model.
VEP-test (Zakiganj) is never read here.
Stages: block reliability HGB -> top-32 consensus -> breath count -> octave arbiter (cross-fitted the same way).
usage: python -P research/v7/harness.py NAME [--gmc 0|1|2] [--vep-train 0|1] [--vep-w W] [--workers N]
  -> results/v7/runs/NAME.csv and a printed summary
"""
import argparse, json, os, pickle, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from tally_ref import blockfeat7, decide as D, octave, pipeline
from tally_ref.data import CACHE
from tally_ref.deploy import quality_features
from exp_rate import breaths, ref_rate, N_FRAMES, SCALES
from exp_octave import arb_features, clf, TAG_LIST
from export_v5 import arb_labels
RES = os.path.join(HERE, "..", "..", "results")
OUT = os.path.join(RES, "v7", "runs")


def atag(domain, scale, variant):
    if domain == "vep":
        return "vep_base" if variant == "" else f"vep_{variant}"
    if variant == "":
        return "base" if scale == 1 else f"b15_s{scale:g}"
    return f"{variant}_s{scale:g}"


def rows(variant, air_variant=None):
    air_variant = variant if air_variant is None else air_variant
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    clips["consensus"] = (clips.gt_ann - clips.gt_fft).abs() <= 2
    bt = breaths()
    r = []
    for c in clips.itertuples():
        for s in SCALES:
            r.append(dict(key=c.key, subject=c.subject, fold=c.fold, domain="air", scale=s, consensus=c.consensus,
                          ref=ref_rate(bt[c.key], s, N_FRAMES), tag=atag("air", s, air_variant)))
    v = pd.read_csv(os.path.join(RES, "vep", "engine_scored.csv"))
    v = v[v.facility.str.startswith("Institute")]
    kids = sorted(v.subject.unique())
    fmap = dict(zip(kids, np.random.default_rng(0).permutation(np.arange(len(kids)) % 6)))
    for c in v.itertuples():
        r.append(dict(key=c.key, subject=c.subject, fold=fmap[c.subject], domain="vep", scale=1.0, consensus=True,
                      ref=c.ref, tag=atag("vep", 1, variant), age_m=c.age_m, imci_thr=c.imci_thr))
    return pd.DataFrame(r).dropna(subset=["ref"]).reset_index(drop=True)


def frame(an, use):
    F = D.block_frame(an)
    if len(use) > len(D.BLOCK_USE):
        F[blockfeat7.NAMES7] = blockfeat7.features(an, F.peak_hz.values)
    return F


def block_rows(args):
    key, tag, ref, use = args
    F = frame(pipeline.load(os.path.join(CACHE, f"ana_{tag}", key + ".npz")), use).nlargest(400, "prom_pool")
    F["y"] = (np.abs(F.peak_hz * 60 - ref) < max(1.5, 0.06 * ref)).astype(np.int8)
    return F[use + ["y"]].astype(np.float32)


def predict_rows(args):
    key, tag, blob, use, wdir = args
    an = pipeline.load(os.path.join(CACHE, f"ana_{tag}", key + ".npz"))
    m = pickle.loads(blob)
    w = m.predict_proba(frame(an, use)[use])[:, 1]
    if wdir:  # out-of-fold block weights, for the candidate-selector study
        os.makedirs(os.path.join(wdir, tag), exist_ok=True)
        np.save(os.path.join(wdir, tag, key + ".npy"), w.astype(np.float32))
    r = quality_features(an, w)
    rr = r["rr_count"] if np.isfinite(r["rr_count"]) else r["rr_peak"]
    oc = octave.candidates(an, w, r["order"], r["ww"], r["rr_peak"] / 60, r["cons"])
    ci = np.where(an.inner, r["cons"], 0)
    hL = {f"hL{T}": float(ci[an.fb >= T / 60].max() / (ci.max() + 1e-12)) for T in (40, 50, 60)}
    return dict(rr0=float(rr), rr_peak=float(r["rr_peak"]), rr_count=float(r["rr_count"]), **r["q"], **oc, **hL)


def arbitrate(d, train_mask):
    X = arb_features(d)
    y = arb_labels(d)
    R = np.stack([d[f"{t}_rc"].where(np.isfinite(d[f"{t}_rc"]), c * d.rr_peak).values
                  for t, c in octave.TAGS.items()], 1)
    P = np.zeros((len(d), 3))
    for k in sorted(d.fold.unique()):
        tr, te = (train_mask & (d.fold != k)).values, (d.fold == k).values
        m = clf().fit(X[tr], y[tr])
        P[np.ix_(te, m.classes_)] = m.predict_proba(X[te])
    for j, t in enumerate(TAG_LIST):
        P[d[f"{t}_valid"].values == 0, j] = 0
    ch = P.argmax(1)
    return R[np.arange(len(d)), ch], P.max(1), (ch != 1).astype(int), ch


def summary(d):
    out = {}
    for name, g in (("air_1x", d[(d.domain == "air") & (d.scale == 1)]), ("air_all", d[d.domain == "air"]),
                    ("vep_dev", d[d.domain == "vep"])):
        e = (g.rr - g.ref).abs()
        out[name] = dict(n=len(g), mae=e.mean(), medae=e.median(), within2=(e <= 2).mean(),
                         fold_mae=g.assign(e=e).groupby("fold").e.mean().mean())
    v = d[d.domain == "vep"]
    e = (v.rr - v.ref).abs()
    for lo, hi in ((0, 40), (40, 50), (50, 60), (60, 200)):
        m = (v.ref >= lo) & (v.ref < hi)
        out[f"vep_{lo}_{hi}"] = dict(n=int(m.sum()), mae=e[m].mean(), fail15=((e > 0.15 * v.ref)[m]).mean())
    ratio = v.rr / v.ref
    out["vep_halved"] = int(((ratio > 0.4) & (ratio < 0.6)).sum())
    out["vep_lt20_fast"] = int(((v.rr < 20) & (v.ref >= 40)).sum())
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("name"); ap.add_argument("--variant", default="")
    ap.add_argument("--vep-train", type=int, default=0); ap.add_argument("--vep-w", type=float, default=1.0)
    ap.add_argument("--arb-vep", type=int, default=-1, help="train arbiter on VEP-dev too (default: = vep-train)")
    ap.add_argument("--workers", type=int, default=6)
    ap.add_argument("--feats7", type=int, default=0, help="add the v7 rhythm features to the block model")
    ap.add_argument("--air-variant", default="same", help="AIR cache variant ('' = base); default = --variant")
    ap.add_argument("--save-w", type=int, default=1, help="save out-of-fold block weights (results/v7/w/NAME)")
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    d = rows(a.variant, None if a.air_variant == "same" else a.air_variant)
    use = D.BLOCK_USE + (blockfeat7.NAMES7 if a.feats7 else [])
    trn = d[d.consensus & ((d.domain == "air") | bool(a.vep_train))]
    with ProcessPoolExecutor(a.workers) as ex:
        tabs = list(ex.map(block_rows, [(r.key, r.tag, r.ref, use) for r in trn.itertuples()], chunksize=4))
    for t, r in zip(tabs, trn.itertuples()):
        t["fold"], t["w"] = r.fold, (a.vep_w if r.domain == "vep" else 1.0)
    B = pd.concat(tabs, ignore_index=True)
    preds = []
    wdir = os.path.join(RES, "v7", "w", a.name) if a.save_w else ""
    for k in range(6):
        Bk = B[B.fold != k]
        bm = D.hgb().fit(Bk[use], Bk.y, sample_weight=Bk.w)
        blob = pickle.dumps(bm)
        te = d[d.fold == k]
        with ProcessPoolExecutor(a.workers) as ex:
            o = list(ex.map(predict_rows, [(r.key, r.tag, blob, use, wdir) for r in te.itertuples()], chunksize=4))
        preds.append(pd.concat([te.reset_index(drop=True), pd.DataFrame(o)], axis=1))
        print("fold", k, flush=True)
    d = pd.concat(preds, ignore_index=True)
    arb_vep = a.vep_train if a.arb_vep < 0 else a.arb_vep
    d["rr"], d["arb_p"], d["arb_switch"], d["arb_choice"] = arbitrate(d, (d.domain == "air") | bool(arb_vep))
    d.to_csv(os.path.join(OUT, a.name + ".csv"), index=False)
    s = summary(d)
    json.dump(dict(args=vars(a), summary=s), open(os.path.join(OUT, a.name + ".json"), "w"), indent=1, default=float)
    for k, v in s.items():
        print(k, {kk: round(vv, 3) if isinstance(vv, float) else vv for kk, vv in v.items()} if isinstance(v, dict) else v)


if __name__ == "__main__":
    main()
