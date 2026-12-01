"""Compare decision rules on cached analyses, with the published 6 folds.

Rules:
  prom      : weight = spatially pooled whitened prominence (hand-designed)
  learned   : weight = P(block peak within 1.5/min of truth) from a model trained on the
              other 5 folds only (leave-one-fold-out; test fold never seen)
Learned features are rate- and position-agnostic on purpose (no peak frequency, no x/y),
so the model cannot memorise this dataset's typical rates or camera geometry.
"""
import argparse
import os
import sys

import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingClassifier

HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, ".."))
from tally_ref import pipeline  # noqa: E402
from tally_ref.data import CACHE, air400_fft_rr  # noqa: E402
from tally_ref.evaluate import fmt, summary  # noqa: E402

RES = os.path.join(HERE, "..", "..", "results")
FN = pipeline.FEAT_NAMES
USE = ["prom", "prom_pool", "imp", "logamp_rel", "ch_u", "ch_v", "ch_i", "nb_agree", "harm_ratio",
       "sub_ratio", "rank_pool"]


def block_table(tag, clips):
    rows = []
    for _, r in clips.iterrows():
        a = pipeline.load(os.path.join(CACHE, f"ana_{tag}", r.key + ".npz"))
        F = pd.DataFrame(a.feats, columns=FN)
        F["logamp_rel"] = F.logamp - F.logamp.median()
        # keep the 400 most prominent (pooled) signals per clip: the rest never matter
        F = F.nlargest(400, "prom_pool")
        F["idx"] = F.index
        F["key"] = r.key
        F["fold"] = r.fold
        F["y"] = (np.abs(F.peak_hz * 60 - r.gt_ann) < 1.5).astype(int)
        rows.append(F)
    return pd.concat(rows, ignore_index=True)


def decide(tag, clips, weight_fn, topk, pooled=True):
    out = []
    for _, r in clips.iterrows():
        a = pipeline.load(os.path.join(CACHE, f"ana_{tag}", r.key + ".npz"))
        w = weight_fn(r, a)
        cons, order, ww = pipeline.consensus(a, w, topk, pooled)
        rr = pipeline.peak_of(a, cons)
        wave = pipeline.fused_wave(a, order, ww, rr)
        rc, pk = pipeline.count_rate(wave, rr)
        ci = np.where(a.inner, cons, 0)
        # AIR-400 protocol: waveform stretched to the native frame grid, official post-processor
        nv = int(r.n_eval)
        wv = np.interp(np.linspace(0, len(wave) - 1, int(round(len(wave) / 10 * r.fps))), np.arange(len(wave)), wave)[:nv]
        proto = air400_fft_rr(wv, round(r.fps))
        # same, but our breath times rendered exactly like the reference label (Gaussian pulse
        # train, sigma = 4 label samples, stretched to the video length)
        nl = int(r.n_label)
        imp = np.zeros(nl)
        imp[np.clip(np.round(pk / len(wave) * nl).astype(int), 0, nl - 1)] = 1
        g = np.exp(-0.5 * (np.arange(-16, 17) / 4.0) ** 2) / (4.0 * np.sqrt(2 * np.pi))
        lab = np.convolve(imp, g, mode="same")
        nvid = int(round(len(wave) / 10 * r.fps))
        lab = np.interp(np.linspace(1, nl, nvid), np.arange(1, nl + 1), lab)[:nv]
        proto_pulse = air400_fft_rr(lab, round(r.fps)) if len(pk) >= 2 else proto
        out.append(dict(key=r.key, pred=rr, c_count=rc, proto=proto, proto_pulse=proto_pulse, cons_peak=float(ci.max() / (ci.mean() + 1e-9)),
                        wmax=float(ww.max()), wmean=float(ww.mean())))
    return pd.DataFrame(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", default="base")
    ap.add_argument("--topk", type=int, default=32)
    a = ap.parse_args()
    clips = pd.read_csv(os.path.join(RES, "clips.csv"))
    print("building block table ...", flush=True)
    B = block_table(a.tag, clips)
    print("blocks", len(B), "pos rate %.3f" % B.y.mean(), flush=True)

    # hand-designed rule
    d0 = decide(a.tag, clips, lambda r, an: an.feats[:, FN.index("prom_pool")], a.topk)
    d0 = clips.merge(d0, on="key")
    print("[prom]    " + fmt(summary(d0, "pred", "gt_ann")))

    # learned rule, leave-one-fold-out
    models = {}
    for k in sorted(clips.fold.unique()):
        tr = B[B.fold != k]
        m = HistGradientBoostingClassifier(max_iter=200, learning_rate=0.05, max_leaf_nodes=15,
                                           l2_regularization=1.0, random_state=0)
        m.fit(tr[USE], tr.y)
        models[k] = m

    def wl(r, an):
        F = pd.DataFrame(an.feats, columns=FN)
        F["logamp_rel"] = F.logamp - F.logamp.median()
        return models[r.fold].predict_proba(F[USE])[:, 1]

    d1 = clips.merge(decide(a.tag, clips, wl, a.topk), on="key")
    print("[learned] " + fmt(summary(d1, "pred", "gt_ann")))
    d1.to_csv(os.path.join(RES, "runs", f"decide_learned_{a.tag}.csv"), index=False)
    d0.to_csv(os.path.join(RES, "runs", f"decide_prom_{a.tag}.csv"), index=False)
    for name, d in (("prom", d0), ("learned", d1)):
        print(f"[{name} AIR-400 protocol vs gt_fft] " + fmt(summary(d, "proto", "gt_fft")))
        print(f"[{name} AIR-400 protocol, pulse-rendered vs gt_fft] " + fmt(summary(d, "proto_pulse", "gt_fft")))
        dd = d.dropna(subset=["c_count"])
        print(f"[{name} count] " + fmt(summary(dd, "c_count", "gt_ann")))


if __name__ == "__main__":
    main()
