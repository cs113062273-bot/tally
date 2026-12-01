"""Export the v7 engine models (strictly nested build -> TypeScript).

  results/fold_models_v7/models_fold{k}.json  fold-k models (no fold-k labels anywhere): out-of-fold TS evaluation
  web/src/engine/models.json                  shipped model: block model on all development data, ranker on the
                                              out-of-fold hypothesis tables, difficulty on the out-of-fold
                                              selections, conformal quantiles cross-fitted on those rows
Rule (calibration, gate, tau) from results/v7/rule_v7.json. TS runs stab=2 (half-resolution tracker, the shipped
setting; within 0.02 px of the stab=1 research caches).
usage: python -P research/v7/export_v7.py [--shipped]"""
import argparse, json, os, pickle, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, HERE); sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from tally_ref import decide as D
from tally_ref.core import Params
from tally_ref.deploy import export_hgb
from exp_rate import reg
import build_v7 as BV

RES = os.path.join(HERE, "..", "..", "results")
NEST = os.path.join(RES, "v7", "nested")
FOLD_OUT = os.path.join(RES, "fold_models_v7")
SHIP = os.path.join(HERE, "..", "..", "web", "src", "engine", "models.json")


def params():
    p = Params()
    return dict(cell=p.cell, bcells=p.bcells, blur=p.blur, seg=p.seg, hop=p.hop, band=list(p.band), nfft=p.nfft,
                topk=p.topk, reg=p.reg, edge=p.edge, jump_z=p.jump_z, imp_max=p.imp_max, pool=p.pool, fs=10.0,
                gmc=1, stab=2)


def pack(bm, rk, dm, q, rule, version):
    qc = q[rule["cal"]]
    return dict(version=version, params=params(),
                block=dict(features=D.BLOCK_USE, **export_hgb(bm)),
                ranker=dict(features=BV.RANK, **export_hgb(rk)),
                difficulty=dict(features=BV.DIFF7, **export_hgb(dm)),
                conformal={str(L): float(np.median(qc[L])) for L in (80, 90, 95)}, abstain_hw90=4.0,
                mondrian=dict(edges=BV.EDGES, q={str(L): [float(v) for v in qc[L]] for L in (80, 90, 95)}),
                gate=rule["G"], **(dict(safety=dict(tau=rule["tau"])) if rule["tau"] is not None else {}))


def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--shipped", action="store_true")
    a = ap.parse_args()
    if a.shipped:
        acceptance = os.path.join(RES, "v7", "compare_ts.json")
        integrity = os.path.join(RES, "engine_eval_v7", "integrity.json")
        if not os.path.exists(acceptance) or not json.load(open(acceptance)).get("accept_v7", False):
            ap.error("v7 has not passed the pre-specified TypeScript acceptance test; retain v6")
        if not os.path.exists(integrity) or not json.load(open(integrity)).get("complete", False):
            ap.error("complete, validated TypeScript evaluation is required before shipping")
    rule = json.load(open(os.path.join(RES, "v7", "rule_v7.json")))["chosen"]
    os.makedirs(FOLD_OUT, exist_ok=True)
    for k in range(6):
        m = pickle.load(open(os.path.join(NEST, f"models_k{k}.pkl"), "rb"))
        json.dump(pack(m["bm"], m["ranker"], m["difficulty"], m["q"], rule, f"v7-fold{k}"),
                  open(os.path.join(FOLD_OUT, f"models_fold{k}.json"), "w"), separators=(",", ":"))
    print("fold models ->", FOLD_OUT, rule["cal"], rule["G"], rule["tau"])
    if not a.shipped:
        return
    B = pd.read_pickle(os.path.join(NEST, "blocks.pkl"))
    bm = D.hgb().fit(B[D.BLOCK_USE], B.y)
    rows = pd.concat([pd.read_csv(os.path.join(NEST, f"rows_k{k}_j{k}.csv")) for k in range(6)], ignore_index=True)
    cands = pd.concat([pd.read_csv(os.path.join(NEST, f"cands_k{k}_j{k}.csv")) for k in range(6)], ignore_index=True)
    rk = BV.fit_ranker(BV.prep(rows, cands))
    O = pd.read_csv(os.path.join(NEST, "outer.csv"))
    dm = reg().fit(O[BV.DIFF7], O.t)
    sc = np.zeros(len(O))
    for k in range(6):
        te = (O.fold == k).values
        sc[te] = np.exp(reg().fit(O.loc[~te, BV.DIFF7], O.t[~te]).predict(O.loc[te, BV.DIFF7]))
    isv = (O.domain == "vep").values
    q = {cal: {L: BV.mondrian(O.err.values / sc, O.rr.values, isv, cal, L / 100) for L in (80, 90, 95)} for cal in ("mix", "mixw")}
    json.dump(pack(bm, rk, dm, q, rule, "v7"), open(SHIP, "w"), separators=(",", ":"))
    pickle.dump(dict(bm=bm, ranker=rk, difficulty=dm, q=q, rule=rule), open(os.path.join(NEST, "models_shipped.pkl"), "wb"))
    print("shipped ->", SHIP)


if __name__ == "__main__":
    main()
