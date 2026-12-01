"""v7 final stack, strictly nested (protocol: results/vep/PROTOCOL.md, "v7 protocol").

Data: AIR-400 (4 speeds, published folds) + VEP-dev (Dhaka, children in folds 0-5, seed 0). VEP-test is never read.
Analysis caches: stab + gmc (AIR ana_v7s_s{scale}, VEP ana_vep_v7s).
For outer fold k:
  block model        bm(k)    fitted on folds != k                  -> outer rows of fold k
  inner block models bm(k,j)  fitted on folds not in {k, j}         -> inner rows of fold j (j != k)
  ranker             fitted on inner rows; its inner out-of-fold scores (ranker fitted without k and j) feed
  difficulty + conformal (Mondrian on the predicted rate, calibration mix / mixw), cross-fitted on inner rows.
Stage outputs are cached under results/v7/nested/ so a restart resumes.
usage: python -P research/v7/build_v7.py [--workers 2]   -> results/v7/nested/outer.csv
"""
import argparse, os, pickle, sys
from concurrent.futures import ProcessPoolExecutor
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, HERE); sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from tally_ref import decide as D, pipeline
from tally_ref.data import CACHE
from tally_ref.deploy import quality_features
import harness as H
import cands as CA
import cands_sel as CS
from exp_rate import reg

RES = os.path.join(HERE, "..", "..", "results")
OUT = os.path.join(RES, "v7", os.environ.get("TALLY_NEST", "nested"))
VARIANT = os.environ.get("TALLY_VARIANT", "v7u")
EDGES = [20, 32, 45]
QUAL = ["q_sharp", "q_wmax", "q_wmean", "q_nstrong", "q_npk", "q_ibicv", "q_agree", "q_support", "q_h2", "q_h05", "q_jumps"]
SEL = ["sel_p", "sel_margin", "n_hyp", "cam", "act_med", "act_p90", "agree32", "cv32", "ac32", "h32", "share_w", "n_src"]
DIFF7 = QUAL + SEL
RANK = CA.HYP + CA.REL + CA.CTX
_BM = {}


def clip_job(args):
    key, tag, mpath = args
    if mpath not in _BM:
        _BM.clear(); _BM[mpath] = pickle.load(open(mpath, "rb"))
    bm = _BM[mpath]
    an = pipeline.load(os.path.join(CACHE, f"ana_{tag}", key + ".npz"))
    w = bm.predict_proba(D.block_frame(an)[D.BLOCK_USE])[:, 1]
    r = quality_features(an, w)
    ci = np.where(an.inner, r["cons"], 0)
    row = dict(key=key, tag=tag, rr_peak=float(r["rr_peak"]), rr_count=float(r["rr_count"]), **r["q"],
               **{f"hL{T}": float(ci[an.fb >= T / 60].max() / (ci.max() + 1e-12)) for T in (40, 50, 60)})
    wpath = mpath[:-4] + "_w"
    os.makedirs(os.path.join(wpath, tag), exist_ok=True)
    np.save(os.path.join(wpath, tag, key + ".npy"), w.astype(np.float32))
    cands = CA.clip_cands((key, tag, os.path.join(wpath, tag, key + ".npy")))
    return row, cands


def block_table(d, workers):
    p = os.path.join(OUT, "blocks.pkl")
    if os.path.exists(p):
        return pd.read_pickle(p)
    trn = d[d.consensus | (d.domain == "vep")]
    with ProcessPoolExecutor(workers) as ex:
        tabs = list(ex.map(H.block_rows, [(r.key, r.tag, r.ref, D.BLOCK_USE) for r in trn.itertuples()], chunksize=4))
    for t, f in zip(tabs, trn.fold.values):
        t["fold"] = f
    B = pd.concat(tabs, ignore_index=True)
    B.to_pickle(p)
    return B


def stage_rows(d, B, k, j, workers):
    """Rows + hypothesis table for clips of fold j scored by the block model fitted without folds {k, j}."""
    tag = f"k{k}_j{j}"
    rp, cp = os.path.join(OUT, f"rows_{tag}.csv"), os.path.join(OUT, f"cands_{tag}.csv")
    if os.path.exists(rp) and os.path.exists(cp):
        return pd.read_csv(rp), pd.read_csv(cp)
    mpath = os.path.join(OUT, f"bm_{tag}.pkl")
    if not os.path.exists(mpath):
        keep = ~B.fold.isin({k, j})
        pickle.dump(D.hgb().fit(B[keep][D.BLOCK_USE], B[keep].y), open(mpath, "wb"))
    te = d[d.fold == j]
    with ProcessPoolExecutor(workers) as ex:
        out = list(ex.map(clip_job, [(r.key, r.tag, mpath) for r in te.itertuples()], chunksize=4))
    rows = pd.DataFrame([o[0] for o in out])
    rows = te.reset_index(drop=True).merge(rows, on=["key", "tag"])
    cands = pd.DataFrame([c for o in out for c in o[1]])
    rows.to_csv(rp, index=False); cands.to_csv(cp, index=False)
    print("rows", tag, len(rows), flush=True)
    return rows, cands


def prep(rows, cands):
    C = cands.merge(rows[["key", "tag", "ref", "fold", "domain", "scale", "consensus"]], on=["key", "tag"])
    C = CA.add_relative(C.reset_index(drop=True))
    C["rate"] = CA.hyp_rate(C, "rc32")
    C["y"] = (np.abs(60 * C.f - C.ref) < np.maximum(1.5, 0.06 * C.ref)).astype(int)
    C["gid"] = C.groupby(["key", "tag"]).ngroup()
    return C.sort_values("gid", kind="stable").reset_index(drop=True)


def fit_ranker(C):
    """Historical delta-only baseline. Context and full pairs are evaluated by ranker_ablation.py."""
    X = C[RANK].values
    I, J = CS.pairs(C)
    yi, yj = C.y.values[I], C.y.values[J]
    m = CS.train_mask(C).values[I] & (yi != yj)
    return D.hgb().fit(X[I][m] - X[J][m], (yi > yj)[m].astype(int))


def apply_ranker(rk, C, rows):
    X = C[RANK].values
    I, J = CS.pairs(C)
    s = pd.Series(rk.predict_proba(X[I] - X[J])[:, 1]).groupby(I).mean()
    C = C.assign(p=0.0)
    C.loc[s.index, "p"] = s.values
    C = C.sort_values(["gid", "p"], ascending=[True, False])
    best = C.groupby("gid").head(1).set_index("gid")
    sec =C.groupby("gid").p.apply(lambda v: v.iloc[1] if len(v) > 1 else 0.0)
    best["sel_p"] = best.p
    best["sel_margin"] = best.p - sec.reindex(best.index).values
    best["n_hyp"] = C.groupby("gid").size().reindex(best.index).values
    sel = best[["key", "tag", "rate", "f"] + [c for c in SEL if c in best.columns and c not in ("cam", "act_med", "act_p90")] +
               ["cam", "act_med", "act_p90"]].rename(columns={"rate": "rr", "f": "sel_f"})
    out = rows.drop(columns=[c for c in ("rr", "cam", "act_med", "act_p90") if c in rows]).merge(sel, on=["key", "tag"], how="left")
    out["err"] = (out.rr - out.ref).abs()
    out["t"] = np.log(out.err + 0.5)
    return out


def wq(s, w, level):
    o = np.argsort(s); s, w = s[o], w[o]
    c = np.cumsum(w) / w.sum()
    n_eff = w.sum() ** 2 / (w ** 2).sum()
    lv = min(1.0, level * (1 + 1 / n_eff))
    return float(s[min(len(s) - 1, np.searchsorted(c, lv))])


def mondrian(scores, rr, isv, cal, level):
    b = np.digitize(rr, EDGES)
    w = np.ones(len(scores))
    if cal == "mixw":
        w[isv] = (~isv).sum() / max(isv.sum(), 1)
    return [wq(scores[b == i], w[b == i], level) for i in range(len(EDGES) + 1)]


def outer_fold(d, B, k, workers):
    folds = range(6)
    inner = {j: stage_rows(d, B, k, j, workers) for j in folds if j != k}
    rows_o, cands_o = stage_rows(d, B, k, k, workers)
    Ci = {j: prep(*inner[j]) for j in inner}
    # inner out-of-fold ranker outputs
    sel_inner = []
    for j in inner:
        Ctr = pd.concat([Ci[i] for i in inner if i != j], ignore_index=True)
        Ctr["gid"] = Ctr.groupby(["key", "tag"]).ngroup(); Ctr = Ctr.sort_values("gid", kind="stable").reset_index(drop=True)
        sel_inner.append(apply_ranker(fit_ranker(Ctr), Ci[j], inner[j][0]))
    I = pd.concat(sel_inner, ignore_index=True)
    # difficulty, cross-fitted on inner rows
    sc = np.zeros(len(I))
    for j in inner:
        m = I.fold == j
        dm = reg().fit(I.loc[~m, DIFF7], I.t[~m])
        sc[m.values] = np.exp(dm.predict(I.loc[m, DIFF7]))
    scores = I.err.values / sc
    isv = (I.domain == "vep").values
    q = {cal: {L: mondrian(scores, I.rr.values, isv, cal, L / 100) for L in (80, 90, 95)} for cal in ("mix", "mixw")}
    # final fold-k models on all inner rows
    Call = pd.concat(Ci.values(), ignore_index=True)
    Call["gid"] = Call.groupby(["key", "tag"]).ngroup(); Call = Call.sort_values("gid", kind="stable").reset_index(drop=True)
    rk = fit_ranker(Call)
    dm = reg().fit(I[DIFF7], I.t)
    O = apply_ranker(rk, prep(rows_o, cands_o), rows_o)
    O["dscale"] = np.exp(dm.predict(O[DIFF7]))
    b = np.digitize(O.rr.values, EDGES)
    for cal in q:
        for L in (80, 90, 95):
            O[f"hw{L}_{cal}"] = np.array(q[cal][L])[b] * O.dscale
    pickle.dump(dict(bm=pickle.load(open(os.path.join(OUT, f"bm_k{k}_j{k}.pkl"), "rb")), ranker=rk, difficulty=dm, q=q,
                     rank_feats=RANK, diff_feats=DIFF7, edges=EDGES), open(os.path.join(OUT, f"models_k{k}.pkl"), "wb"))
    I.assign(outer=k).to_csv(os.path.join(OUT, f"inner_sel_k{k}.csv"), index=False)
    print("outer", k, "MAE", round(O.err.mean(), 3), flush=True)
    return O


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--workers", type=int, default=2)
    a = ap.parse_args()
    os.makedirs(OUT, exist_ok=True)
    d = H.rows(VARIANT)
    B = block_table(d, a.workers)
    O = pd.concat([outer_fold(d, B, k, a.workers) for k in range(6)], ignore_index=True)
    O.to_csv(os.path.join(OUT, "outer.csv"), index=False)
    print(H.summary(O))


if __name__ == "__main__":
    main()
