"""Rate study: does the estimator hold up at fast (IMCI) and slow (adult) breathing rates?

Each clip is time-scaled by s in {0.6, 1, 1.5, 2} (research/tally_ref/augment.py), giving rates ~11-90/min.
Variants:
  --band b15|b30   analysis band 0.12-1.5 Hz (v4) or 0.12-3.0 Hz (keeps the 2nd harmonic of fast breathing)
  --aug            train the block model on all scales (rate augmentation); otherwise on s=1 only
Strict leave-one-fold-out (a clip and all its scaled copies share the clip's fold). Difficulty model and
conformal quantiles are nested exactly as exp_conformal.py, fitted on every scale's out-of-fold errors.
usage: python research/scripts/exp_rate.py --band b30 --aug   -> results/runs/rate_<band>_<aug>.csv
"""
import argparse
import json
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import decide as D  # noqa: E402
from tally_ref import pipeline  # noqa: E402
from tally_ref.data import CACHE, list_clips, load_label  # noqa: E402
from tally_ref.deploy import QUALITY, quality_features  # noqa: E402
from tally_ref import octave  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
SCALES = [0.6, 1.0, 1.5, 2.0]
N_FRAMES = 600


def tag(band, s):
    if band == "b15" and s == 1.0:
        return "base"
    return f"{band}_s{s:g}"


def breaths():
    p = os.path.join(RES, "breath_times.json")
    if not os.path.exists(p):
        out = {}
        for c in list_clips():
            _, imp = load_label(c)
            fs = round(c.fps) if c.fps > 0 else 30
            out[c.key] = (np.flatnonzero(imp > 0.5) / fs).tolist()
        json.dump(out, open(p, "w"))
    return {k: np.array(v) for k, v in json.load(open(p)).items()}


def ref_rate(bt, s, n_src):
    b = bt[bt <= (n_src - 1) / 10.0] / s
    b = b[b <= (N_FRAMES - 1) / 10.0]
    return float(60.0 / np.mean(np.diff(b))) if len(b) >= 3 else np.nan


def block_rows(args):
    key, band, s, ref = args
    F = D.block_frame(pipeline.load(os.path.join(CACHE, f"ana_{tag(band, s)}", key + ".npz"))).nlargest(400, "prom_pool")
    F["y"] = (np.abs(F.peak_hz * 60 - ref) < max(1.5, 0.06 * ref)).astype(np.int8)
    return F[D.BLOCK_USE + ["y"]].astype(np.float32)


def predict_rows(args):
    key, band, s, models = args
    import pickle
    an = pipeline.load(os.path.join(CACHE, f"ana_{tag(band, s)}", key + ".npz"))
    m = pickle.loads(models)
    w = m.predict_proba(D.block_frame(an)[D.BLOCK_USE])[:, 1]
    r = quality_features(an, w)
    rr = r["rr_count"] if np.isfinite(r["rr_count"]) else r["rr_peak"]
    oc = octave.candidates(an, w, r["order"], r["ww"], r["rr_peak"] / 60, r["cons"])
    return dict(rr=float(rr), rr_peak=float(r["rr_peak"]), rr_count=float(r["rr_count"]), **r["q"], **oc)


def reg():
    return HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, max_leaf_nodes=7,
                                         l2_regularization=1.0, random_state=0)


def cq(scores, alpha):
    n = len(scores)
    return float(np.sort(scores)[min(n, int(np.ceil((n + 1) * (1 - alpha)))) - 1])


def main():
    import pickle
    ap = argparse.ArgumentParser()
    ap.add_argument("--band", default="b30", choices=["b15", "b30"])
    ap.add_argument("--aug", action="store_true")
    ap.add_argument("--workers", type=int, default=14)
    a = ap.parse_args()
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    clips["consensus"] = (clips.gt_ann - clips.gt_fft).abs() <= 2
    bt = breaths()
    rows = []
    for r in clips.itertuples():
        n_src = N_FRAMES  # g320 clips are 600 frames (60 s at 10 Hz)
        for s in SCALES:
            rows.append(dict(key=r.key, subject=r.subject, fold=r.fold, consensus=r.consensus, scale=s,
                             ref=ref_rate(bt[r.key], s, n_src)))
    d = pd.DataFrame(rows).dropna(subset=["ref"])
    train_scales = SCALES if a.aug else [1.0]
    folds = sorted(d.fold.unique())

    # ---- block tables (training rows: consensus clips only, as in v4)
    trn = d[d.consensus & d.scale.isin(train_scales)]
    with ProcessPoolExecutor(a.workers) as ex:
        tabs = list(ex.map(block_rows, [(r.key, a.band, r.scale, r.ref) for r in trn.itertuples()], chunksize=4))
    for t, f in zip(tabs, trn.fold.values):
        t["fold"] = f
    B = pd.concat(tabs, ignore_index=True)
    print("block rows", len(B), "positives", int(B.y.sum()), flush=True)

    # ---- leave-one-fold-out block models, predictions for every (clip, scale) of the held-out fold
    preds = []
    for k in folds:
        bm = D.hgb().fit(B[B.fold != k][D.BLOCK_USE], B[B.fold != k].y)
        blob = pickle.dumps(bm)
        te = d[d.fold == k]
        with ProcessPoolExecutor(a.workers) as ex:
            out = list(ex.map(predict_rows, [(r.key, a.band, r.scale, blob) for r in te.itertuples()], chunksize=4))
        preds.append(pd.concat([te.reset_index(drop=True), pd.DataFrame(out)], axis=1))
        print("fold", k, "done", flush=True)
    d = pd.concat(preds, ignore_index=True)
    d["err"] = (d.rr - d.ref).abs()
    d["t"] = np.log(d.err + 0.5)

    # ---- nested conformal (all scales pooled; scale is never a feature)
    out = []
    for k in folds:
        cal = []
        for j in folds:
            if j == k:
                continue
            fit = d[(d.fold != k) & (d.fold != j)]
            m = reg().fit(fit[QUALITY], fit.t)
            cj = d[d.fold == j]
            cal.append(cj.err.values / np.exp(m.predict(cj[QUALITY])))
        cal = np.concatenate(cal)
        m = reg().fit(d[d.fold != k][QUALITY], d[d.fold != k].t)
        te = d[d.fold == k].copy()
        sc = np.exp(m.predict(te[QUALITY]))
        for lvl, al in ((80, 0.2), (90, 0.1), (95, 0.05)):
            te[f"hw{lvl}"] = cq(cal, al) * sc
        out.append(te)
    d = pd.concat(out, ignore_index=True)
    name = f"rate_{a.band}_{'aug' if a.aug else 'noaug'}_oct"
    d.to_csv(os.path.join(RES, "runs", name + ".csv"), index=False)
    report(d, name)


def report(d, name):
    d = d.copy()
    d["ok"] = d.hw90 <= 4.0
    print(f"== {name}")
    for s, g in d.groupby("scale"):
        acc = g[g.ok]
        fold_mae = g.groupby("fold").err.mean().mean()
        print(f"  x{s:<4g} ref {g.ref.mean():5.1f} | MAE(fold) {fold_mae:5.2f} MedAE {g.err.median():4.2f} "
              f"<=2 {100 * (g.err <= 2).mean():3.0f}% | cov90 {100 * (g.err <= g.hw90).mean():4.1f}% | "
              f"accept {100 * g.ok.mean():3.0f}% MAE {acc.err.mean():4.2f} <=2 {100 * (acc.err <= 2).mean():3.0f}% | "
              f"halved {100 * (g.rr / g.ref < 0.65).mean():4.1f}% (accepted {100 * (acc.rr / acc.ref < 0.65).mean():4.1f}%)")
    a = d[d.ok]
    print(f"  all scales: MAE {d.err.mean():.2f} cov90 {100 * (d.err <= d.hw90).mean():.1f}% accept {100 * d.ok.mean():.0f}% "
          f"acc MAE {a.err.mean():.2f}")
    for thr in (40, 50, 60):
        pos = d.ref >= thr
        sens = ((a.rr >= thr) & (a.ref >= thr)).sum() / max((a.ref >= thr).sum(), 1)
        spec = ((a.rr < thr) & (a.ref < thr)).sum() / max((a.ref < thr).sum(), 1)
        print(f"  fast >= {thr}: positives {int(pos.sum())} | accepted sens {sens:.3f} spec {spec:.3f} | "
              f"recount among positives {100 * (1 - d[pos].ok.mean()):.0f}%")


if __name__ == "__main__":
    if len(sys.argv) > 2 and sys.argv[1] == "--report":
        report(pd.read_csv(sys.argv[2]), os.path.basename(sys.argv[2]))
    else:
        main()
