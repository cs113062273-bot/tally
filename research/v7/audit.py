"""v7 audit: leakage, nesting, data versions. Prints PASS/FAIL per check and writes results/v7/audit.json.
  1 VEP-test isolation   no VEP-test key in any v7 development artifact (runs, nested rows/candidates, weights)
  2 subject-disjoint      every subject (AIR) / child (VEP-dev) sits in exactly one fold
  3 fold map              the VEP-dev fold map equals the one used by v6 (final_numbers / exp_rule6, seed 0)
  4 nesting               refitting bm(k, j) on folds not in {k, j} reproduces the saved model's predictions exactly,
                          and the outer rows of fold k were scored by bm(k, k) (no fold-k labels)
  5 cache provenance      file counts per analysis cache and build commands (caches store no parameters)
usage: python -P research/v7/audit.py"""
import glob, json, os, pickle, sys
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
sys.path.insert(0, os.path.join(HERE, "..")); sys.path.insert(0, HERE); sys.path.insert(0, os.path.join(HERE, "..", "scripts"))
from tally_ref import decide as D
from tally_ref.data import CACHE
import harness as H

RES = os.path.join(HERE, "..", "..", "results")
NEST = os.path.join(RES, "v7", "nested")
out = {}


def check(name, ok, detail):
    out[name] = dict(ok=bool(ok), detail=detail)
    print(("PASS " if ok else "FAIL ") + name, detail)


v = pd.read_csv(os.path.join(RES, "vep", "engine_scored.csv"))
test = set(v[~v.facility.str.startswith("Institute")].key)
dev = set(v[v.facility.str.startswith("Institute")].key)
# 1 -------------------------------------------------------------------------------------------------------------
hits = {}
for p in glob.glob(os.path.join(RES, "v7", "**", "*.csv"), recursive=True):
    try:
        k = pd.read_csv(p, usecols=["key"]).key
    except (ValueError, KeyError):
        continue
    n = int(k.isin(test).sum())
    if n:
        hits[os.path.relpath(p, RES)] = n
wfiles = [os.path.basename(f)[:-4] for f in glob.glob(os.path.join(RES, "v7", "**", "VEP_*.npy"), recursive=True)]
nw = sum(f in test for f in wfiles)
vcache = [os.path.basename(f)[:-4] for t in ("vep_v7u", "vep_v7s", "vep_v7g") for f in glob.glob(os.path.join(CACHE, f"ana_{t}", "*.npz"))]
check("1_vep_test_isolation", not hits and nw == 0 and not (set(vcache) & test),
      dict(csv_hits=hits, weight_files_from_test=nw, v7_caches_with_test_clips=len(set(vcache) & test),
           n_test=len(test), n_dev=len(dev)))
# 2 -------------------------------------------------------------------------------------------------------------
d = H.rows("v7u")
per = d.groupby("subject").fold.nunique()
check("2_subject_disjoint", (per == 1).all(), dict(subjects=int(len(per)), multi_fold=int((per > 1).sum())))
# 3 -------------------------------------------------------------------------------------------------------------
vd = v[v.facility.str.startswith("Institute")]
kids = sorted(vd.subject.unique())
fmap = dict(zip(kids, np.random.default_rng(0).permutation(np.arange(len(kids)) % 6)))
dv = d[d.domain == "vep"]
check("3_vep_fold_map", (dv.subject.map(fmap) == dv.fold).all(), dict(n=int(len(dv))))
# 4 -------------------------------------------------------------------------------------------------------------
B = pd.read_pickle(os.path.join(NEST, "blocks.pkl"))
probe = B.sample(2000, random_state=0)[D.BLOCK_USE]
res = {}
for k, j in ((0, 1), (3, 5), (2, 2)):
    m = pickle.load(open(os.path.join(NEST, f"bm_k{k}_j{j}.pkl"), "rb"))
    keep = ~B.fold.isin({k, j})
    r = D.hgb().fit(B[keep][D.BLOCK_USE], B[keep].y)
    res[f"k{k}_j{j}"] = float(np.abs(m.predict_proba(probe)[:, 1] - r.predict_proba(probe)[:, 1]).max())
outer_ok = all(set(pd.read_csv(os.path.join(NEST, f"rows_k{k}_j{k}.csv")).fold) == {k} for k in range(6))
inner_ok = all(set(pd.read_csv(os.path.join(NEST, f"rows_k{k}_j{j}.csv")).fold) == {j}
               for k in range(6) for j in range(6) if j != k)
check("4_nesting", max(res.values()) == 0 and outer_ok and inner_ok, dict(refit_maxdiff=res, outer_rows_fold_k_only=outer_ok,
                                                                     inner_rows_fold_j_only=inner_ok))
# 5 -------------------------------------------------------------------------------------------------------------
caches = {t: len(glob.glob(os.path.join(CACHE, f"ana_{t}", "*.npz")))
          for t in ("v7u_s0.6", "v7u_s1", "v7u_s1.5", "v7u_s2", "vep_v7u", "base", "vep_base")}
need = {"v7u_s0.6": 395, "v7u_s1": 395, "v7u_s1.5": 395, "v7u_s2": 395, "vep_v7u": 137}
check("5_cache_complete", all(caches[t] == n for t, n in need.items()),
      dict(counts=caches, built_by="research/v7/build_v7u.sh (gmc=1 stab=1, GMC only on moving segments); TS ships stab=2 (half-resolution "
                                     "tracker, <= 0.02 px from stab=1 on the parity clips)"))
json.dump(out, open(os.path.join(RES, "v7", "audit.json"), "w"), indent=1, default=str)
print("ALL PASS" if all(v["ok"] for v in out.values()) else "SOME CHECKS FAILED")
