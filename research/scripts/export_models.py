"""Train the deployment models and export them for the browser engine.

block model     : trained on ALL consensus-reference clips (same recipe as the CV experiment)
difficulty model: trained on all out-of-fold errors from the CV experiment (runs/v4_*.csv)
conformal q     : cross-fitted - for each fold j, difficulty model fitted on folds != j scores fold j;
                  q_level = conformal quantile of the pooled scores
Writes web/src/engine/models.json and results/models_card.json.
"""
import json
import os
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import decide as D  # noqa: E402
from tally_ref import pipeline  # noqa: E402
from tally_ref.core import Params  # noqa: E402
from tally_ref.data import CACHE  # noqa: E402
from tally_ref.deploy import QUALITY, export_hgb  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
OUT = os.path.join(HERE, "..", "..", "web", "src", "engine", "models.json")


def reg():
    return HistGradientBoostingRegressor(max_iter=200, learning_rate=0.05, max_leaf_nodes=7,
                                         l2_regularization=1.0, random_state=0)


def cq(scores, alpha):
    n = len(scores)
    return float(np.sort(scores)[min(n, int(np.ceil((n + 1) * (1 - alpha)))) - 1])


def main(run="v4_base_k32_consensus"):
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    clips["consensus"] = (clips.gt_ann - clips.gt_fft).abs() <= 2
    rows = []
    for _, r in clips[clips.consensus].iterrows():
        F = D.block_frame(pipeline.load(os.path.join(CACHE, "ana_base", r.key + ".npz"))).nlargest(400, "prom_pool")
        F["y"] = (np.abs(F.peak_hz * 60 - r.gt_ann) < 1.5).astype(int)
        rows.append(F)
    B = pd.concat(rows, ignore_index=True)
    bm = D.hgb().fit(B[D.BLOCK_USE], B.y)

    d = pd.read_csv(os.path.join(RES, "runs", run + ".csv"))
    d["pred"] = d["count"].fillna(d.peak)
    d["t"] = np.log((d.pred - d.gt_ann).abs() + 0.5)
    scores = []
    for j in sorted(d.fold.unique()):
        m = reg().fit(d[d.fold != j][QUALITY], d[d.fold != j].t)
        dj = d[d.fold == j]
        scores.append((dj.pred - dj.gt_ann).abs().values / np.exp(m.predict(dj[QUALITY])))
    scores = np.concatenate(scores)
    dm = reg().fit(d[QUALITY], d.t)
    p = Params()
    models = dict(
        version="tally-1.0",
        params=dict(cell=p.cell, bcells=p.bcells, blur=p.blur, seg=p.seg, hop=p.hop, band=list(p.band),
                    nfft=p.nfft, topk=p.topk, reg=p.reg, edge=p.edge, jump_z=p.jump_z, imp_max=p.imp_max,
                    pool=p.pool, fs=10.0),
        block=dict(features=D.BLOCK_USE, **export_hgb(bm)),
        difficulty=dict(features=QUALITY, **export_hgb(dm)),
        conformal={"80": cq(scores, 0.2), "90": cq(scores, 0.1), "95": cq(scores, 0.05)},
        abstain_hw90=4.0,
    )
    json.dump(models, open(OUT, "w"), separators=(",", ":"))
    card = dict(block_train_blocks=int(len(B)), block_train_clips=int(clips.consensus.sum()),
                difficulty_train_clips=int(len(d)), conformal=models["conformal"],
                size_kb=round(os.path.getsize(OUT) / 1024, 1))
    json.dump(card, open(os.path.join(RES, "models_card.json"), "w"), indent=1)
    print(card)


def export_folds(run="v4_base_k32_consensus"):
    """Leave-one-fold-out model sets (for evaluating the shipped JS engine itself): everything used
    for fold k - block model, difficulty model, conformal quantiles - is fitted without fold k."""
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    clips["consensus"] = (clips.gt_ann - clips.gt_fft).abs() <= 2
    rows = []
    for _, r in clips[clips.consensus].iterrows():
        F = D.block_frame(pipeline.load(os.path.join(CACHE, "ana_base", r.key + ".npz"))).nlargest(400, "prom_pool")
        F["y"] = (np.abs(F.peak_hz * 60 - r.gt_ann) < 1.5).astype(int)
        F["fold"] = r.fold
        rows.append(F)
    B = pd.concat(rows, ignore_index=True)
    d = pd.read_csv(os.path.join(RES, "runs", run + ".csv"))
    d["pred"] = d["count"].fillna(d.peak)
    d["t"] = np.log((d.pred - d.gt_ann).abs() + 0.5)
    folds = sorted(d.fold.unique())
    out_dir = os.path.join(RES, "fold_models")
    os.makedirs(out_dir, exist_ok=True)
    base = json.load(open(OUT))
    for k in folds:
        bm = D.hgb().fit(B[B.fold != k][D.BLOCK_USE], B[B.fold != k].y)
        scores = []
        for j in folds:
            if j == k:
                continue
            fit = d[(d.fold != k) & (d.fold != j)]
            m = reg().fit(fit[QUALITY], fit.t)
            dj = d[d.fold == j]
            scores.append((dj.pred - dj.gt_ann).abs().values / np.exp(m.predict(dj[QUALITY])))
        scores = np.concatenate(scores)
        dm = reg().fit(d[d.fold != k][QUALITY], d[d.fold != k].t)
        mk = dict(base, block=dict(features=D.BLOCK_USE, **export_hgb(bm)),
                  difficulty=dict(features=QUALITY, **export_hgb(dm)),
                  conformal={"80": cq(scores, 0.2), "90": cq(scores, 0.1), "95": cq(scores, 0.05)})
        json.dump(mk, open(os.path.join(out_dir, f"models_fold{k}.json"), "w"), separators=(",", ":"))
        print("fold", k, mk["conformal"])


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--folds":
        export_folds(*sys.argv[2:])
    else:
        main(*sys.argv[1:])
