"""The complete Tally estimator as shipped: analysis -> learned block reliability -> consensus ->
breath count -> difficulty model -> conformal interval -> decision. Mirrors web/src/engine."""
from __future__ import annotations

import json

import numpy as np
import pandas as pd

from . import decide as D
from . import octave, pipeline
from .core import Params

QUALITY = ["q_sharp", "q_wmax", "q_wmean", "q_nstrong", "q_npk", "q_ibicv", "q_agree", "q_support", "q_h2",
           "q_h05", "q_jumps"]
ARB_FEATS = [f"{t}_{f}" for t in octave.TAGS for f in octave.FEATS + ["dac"]] + ["q_agree", "q_sharp"]
DIFF_V5 = QUALITY + ["arb_p", "arb_switch"]


def quality_features(a: pipeline.Analysis, w: np.ndarray, topk: int = 32) -> dict:
    cons, order, ww, C, wave, pk, rr_top, rc = D.candidates(a, w, topk, True)
    ibi = np.diff(pk) / 10.0
    top = C.iloc[0] if len(C) else None
    q = dict(q_sharp=float(top.cons_sharp) if top is not None else 0.0,
             q_wmax=float(ww.max()), q_wmean=float(ww.mean()), q_nstrong=float((w > 0.5).sum()),
             q_npk=len(pk), q_ibicv=float(ibi.std() / ibi.mean()) if len(ibi) > 2 else 1.0,
             q_agree=float(abs(rc - rr_top) / rr_top) if np.isfinite(rc) else 1.0,
             q_support=float(top.support) if top is not None else 0.0,
             q_h2=float(top.h2) if top is not None else 0.0, q_h05=float(top.h05) if top is not None else 0.0,
             q_jumps=a.n_jumps)
    return dict(cons=cons, order=order, ww=ww, wave=wave, pk=pk, rr_peak=rr_top, rr_count=rc, q=q)


# ------------------------------------------------------------------ model (de)serialisation
def export_hgb(m) -> dict:
    trees = []
    for it in m._predictors:
        nodes = it[0].nodes
        trees.append([[int(n["feature_idx"]), float(n["num_threshold"]), int(n["left"]), int(n["right"]),
                       int(n["is_leaf"]), float(n["value"]), int(n["missing_go_to_left"])] for n in nodes])
    return dict(baseline=float(np.ravel(m._baseline_prediction)[0]), trees=trees)


def export_hgb_multi(m) -> dict:
    """Multi-class HGB: one tree list per class; raw scores -> softmax."""
    ncls = len(m.classes_)
    base = np.ravel(m._baseline_prediction)
    per = [[] for _ in range(ncls)]
    for it in m._predictors:
        for c in range(ncls):
            nodes = it[c].nodes
            per[c].append([[int(n["feature_idx"]), float(n["num_threshold"]), int(n["left"]), int(n["right"]),
                            int(n["is_leaf"]), float(n["value"]), int(n["missing_go_to_left"])] for n in nodes])
    return dict(classes=[int(c) for c in m.classes_], baselines=[float(b) for b in base], trees=per)


def hgb_multi_proba(model: dict, x: np.ndarray) -> np.ndarray:
    raw = np.array([hgb_raw(dict(baseline=b, trees=t), x[None])[0]
                    for b, t in zip(model["baselines"], model["trees"])])
    e = np.exp(raw - raw.max())
    p = np.zeros(3)
    p[model["classes"]] = e / e.sum()
    return p


_TREES: dict = {}


def hgb_raw(model: dict, X: np.ndarray) -> np.ndarray:
    """Vectorised tree walk (same result as the scalar walk in hgb_raw_slow / the TS engine)."""
    X = np.asarray(X, float)
    out = np.full(len(X), model["baseline"])
    rows = np.arange(len(X))
    for tree in model["trees"]:
        c = _TREES.get(id(tree))
        if c is None or c[0] is not tree:
            c = _TREES[id(tree)] = (tree, np.array(tree, float))  # keep the list alive so its id is not reused
        t = c[1]
        k = np.zeros(len(X), int)
        while True:
            leaf = t[k, 4] > 0
            if leaf.all():
                break
            f = t[k, 0].astype(int)
            v = X[rows, f]
            go_left = np.where(np.isnan(v), t[k, 6] > 0, v <= t[k, 1])
            k = np.where(leaf, k, np.where(go_left, t[k, 2], t[k, 3]).astype(int))
        out += t[k, 5]
    return out


def hgb_raw_slow(model: dict, X: np.ndarray) -> np.ndarray:
    out = np.full(len(X), model["baseline"])
    for tree in model["trees"]:
        for i in range(len(X)):
            k = 0
            while not tree[k][4]:
                f, thr, l, r, _, _, ml = tree[k]
                v = X[i, f]
                k = (l if ml else r) if np.isnan(v) else (l if v <= thr else r)
            out[i] += tree[k][5]
    return out


def arbitrate(a, w, r, models):
    """Octave arbitration (v5). Returns (rr, f_chosen, extra q features, octave features)."""
    oc = octave.candidates(a, w, r["order"], r["ww"], r["rr_peak"] / 60, r["cons"])
    for t in octave.TAGS:
        oc[f"{t}_dac"] = oc[f"{t}_ac"] - oc["one_ac"]
    feat = dict(oc, q_agree=r["q"]["q_agree"], q_sharp=r["q"]["q_sharp"])
    x = np.array([feat[k] for k in models["arbiter"]["features"]], float)
    p = hgb_multi_proba(models["arbiter"], x)
    tags = list(octave.TAGS)
    for j, t in enumerate(tags):
        if oc[f"{t}_valid"] == 0:
            p[j] = 0
    j = int(np.argmax(p))
    t = tags[j]
    rc = oc[f"{t}_rc"]
    f = octave.TAGS[t] * r["rr_peak"] / 60
    rr = rc if np.isfinite(rc) else f * 60
    return float(rr), f, dict(arb_p=float(p.max()), arb_switch=int(j != 1)), oc


def rank_pool(a, w, models):
    import os, sys
    sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "v7"))
    import cands as CA
    C = CA.add_relative(pd.DataFrame(CA.pool(a, w)).assign(key="", tag=""))
    X = C[models["ranker"]["features"]].to_numpy(np.float64)
    n = len(C)
    if n > 1:
        I, J = np.meshgrid(np.arange(n), np.arange(n), indexing="ij")
        m = I != J
        pr = 1 / (1 + np.exp(-hgb_raw(models["ranker"], X[I[m]] - X[J[m]])))
        sc = pd.Series(pr).groupby(I[m]).mean().values
    else:
        sc = np.zeros(1)
    jb = int(np.argmax(sc))
    srt = np.sort(sc)[::-1]
    h = C.iloc[jb]
    rr = float(h.rc32) if np.isfinite(h.rc32) else float(h.f * 60)
    extra = dict(sel_p=float(sc[jb]), sel_margin=float(sc[jb] - srt[1]) if n > 1 else float(sc[jb]), n_hyp=n, cam=float(a.cam),
                 act_med=h.act_med, act_p90=h.act_p90, agree32=h.agree32, cv32=h.cv32, ac32=h.ac32, h32=h.h32,
                 share_w=h.share_w, n_src=h.n_src, sel_f=float(h.f))
    o32 = np.argsort(-w, kind="stable")[:32]
    wave = pipeline.fused_wave(a, o32, np.maximum(w[o32], 0) + 1e-12, h.f * 60)
    _, peaks = pipeline.count_rate(wave, h.f * 60)
    return rr, extra, wave, peaks


def predict(frames: np.ndarray, models: dict, p: Params | None = None) -> dict:
    p = p or Params(**{k: (tuple(v) if k == "band" else v) for k, v in models["params"].items() if k != "fs"})
    a = pipeline.analyze(frames, p)
    return predict_analysis(a, models)


def predict_analysis(a: pipeline.Analysis, models: dict) -> dict:
    """Estimate from an existing analysis, so front-end and model parity can be isolated."""
    F = D.block_frame(a)
    X = F[models["block"]["features"]].to_numpy(np.float64)
    w = 1 / (1 + np.exp(-hgb_raw(models["block"], X)))
    r = quality_features(a, w)
    rr = r["rr_count"] if np.isfinite(r["rr_count"]) else r["rr_peak"]
    q = dict(r["q"])
    wave, peaks = r["wave"], r["pk"]
    if "ranker" in models:  # v7: hypothesis pool + pairwise ranker (mirrors web/src/engine/hypotheses.ts)
        rr, extra, wave, peaks = rank_pool(a, w, models)
        q.update(extra)
    elif "arbiter" in models:
        rr, f, extra, _ = arbitrate(a, w, r, models)
        q.update(extra)
        if extra["arb_switch"]:
            wave = pipeline.fused_wave(a, r["order"], r["ww"], f * 60)
            _, peaks = pipeline.count_rate(wave, f * 60)
    qx = np.array([[q[k] for k in models["difficulty"]["features"]]], float)
    scale = float(np.exp(hgb_raw(models["difficulty"], qx)[0]))
    qs = models["conformal"]
    if "mondrian" in models:  # frozen v5.1 rule: per-bin quantiles on the predicted rate
        mb = models["mondrian"]
        b = int(sum(rr >= e for e in mb["edges"]))
        qs = {k: v[b] for k, v in mb["q"].items()}
    hw = {k: v * scale for k, v in qs.items()}
    ok = hw["90"] <= models["gate"] * rr if "gate" in models else hw["90"] <= models["abstain_hw90"]
    ci = np.where(a.inner, r["cons"], 0)  # v6 hidden-fast evidence: max consensus at f >= T/60 over overall max
    h_fast = {T: float(ci[a.fb >= T / 60].max() / (ci.max() + 1e-12)) for T in (40, 50, 60)}
    return dict(rr=float(rr), rr_peak=r["rr_peak"], rr_count=r["rr_count"], scale=scale, hw=hw, q=q, ok=bool(ok),
                h_fast=h_fast, tau=models.get("safety", {}).get("tau"), order=r["order"], weights=w, wave=wave, peaks=peaks, analysis=a)


def load_models(path: str) -> dict:
    return json.load(open(path))
