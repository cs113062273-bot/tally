"""v7 decision-rule search on the strictly nested out-of-fold rows (results/v7/nested/outer.csv).
Same rule family and the same pre-registered criterion as stage 2 (results/vep/PROTOCOL.md, v7 protocol):
  RECOUNT if hw90 > G * rr; FAST if rr - hw90 >= T; NOT FAST if rr + hw90 < T and h_fast(T) < tau; else RECOUNT.
Candidates: calibration {mix, mixw} x G {0.25, 0.35, 0.5} x tau {none, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6}.
Selection: miss <= 5 % on VEP-dev and at every AIR cut-off, specificity among committed calls >= 95 % on both;
then highest VEP-dev strict sensitivity, ties -> lowest VEP-dev recount. VEP-test is not loaded.
usage: python -P research/v7/rule_v7.py -> results/v7/rule_v7.json"""
import itertools, json, os
import numpy as np, pandas as pd
HERE = os.path.dirname(__file__)
RES = os.path.join(HERE, "..", "..", "results")
TAUS = [None, 0.15, 0.2, 0.3, 0.4, 0.5, 0.6]


def decide(d, hw, T, G, tau):
    T = np.broadcast_to(np.asarray(T, float), (len(d),))
    lo, hi = d.rr.values - hw, d.rr.values + hw
    rec = hw > G * d.rr.values
    fast = ~rec & (lo >= T)
    H = d[["hL40", "hL50", "hL60"]].values
    h = H[np.arange(len(d)), np.clip((T // 10 - 4).astype(int), 0, 2)]
    notfast = ~rec & (hi < T) & ((h < tau) if tau is not None else True)
    return np.where(fast, "fast", np.where(notfast, "notfast", "recount"))


def stats(dec, pos):
    neg = ~pos
    cn = neg & (dec != "recount")
    return dict(n_pos=int(pos.sum()), miss=float((dec[pos] == "notfast").mean()) if pos.any() else 0.0,
                strict=float((dec[pos] == "fast").mean()) if pos.any() else 0.0,
                spec_c=float((dec[cn] == "notfast").mean()) if cn.any() else 1.0,
                rec_pos=float((dec[pos] == "recount").mean()) if pos.any() else 0.0,
                rec_all=float((dec == "recount").mean()))


def evaluate(d, cal, G, tau):
    A, V = d[d.domain == "air"], d[d.domain == "vep"]
    r = dict(cal=cal, G=G, tau=tau)
    for nm, g in (("air", A), ("vep", V)):
        r[f"cov90_{nm}"] = float(((g.rr - g.ref).abs() <= g[f"hw90_{cal}"]).mean())
    for T in (40, 50, 60):
        r[f"air{T}"] = stats(decide(A, A[f"hw90_{cal}"].values, T, G, tau), (A.ref >= T).values)
    r["vep"] = stats(decide(V, V[f"hw90_{cal}"].values, V.imci_thr.values, G, tau), (V.ref >= V.imci_thr).values)
    r["miss_max"] = max([r[f"air{T}"]["miss"] for T in (40, 50, 60)] + [r["vep"]["miss"]])
    r["spec_min"] = min([r[f"air{T}"]["spec_c"] for T in (40, 50, 60)] + [r["vep"]["spec_c"]])
    return r


def main():
    d = pd.read_csv(os.path.join(RES, "v7", "nested", "outer.csv"))
    dev = set(open(os.path.join(RES, "v7", "vep_dev_keys.txt")).read().split())
    assert set(d[d.domain == "vep"].key) <= dev, "non-dev VEP clip in the development rows"
    res = [evaluate(d, cal, G, tau) for cal, G, tau in itertools.product(("mix", "mixw"), (0.25, 0.35, 0.5), TAUS)]
    flat = pd.DataFrame([dict(cal=r["cal"], G=r["G"], tau=r["tau"], cov_air=r["cov90_air"], cov_vep=r["cov90_vep"],
                              miss_max=r["miss_max"], spec_min=r["spec_min"], vep_miss=r["vep"]["miss"],
                              vep_strict=r["vep"]["strict"], vep_rec=r["vep"]["rec_all"],
                              air_miss=max(r[f"air{T}"]["miss"] for T in (40, 50, 60)),
                              air_rec=np.mean([r[f"air{T}"]["rec_all"] for T in (40, 50, 60)])) for r in res])
    pd.set_option("display.width", 200)
    print(flat.round(3).to_string())
    ok = flat[(flat.miss_max <= 0.05) & (flat.spec_min >= 0.95)]
    print("\nqualifying:", len(ok))
    best = (ok.sort_values(["vep_strict", "vep_rec"], ascending=[False, True]) if len(ok)
            else flat.sort_values(["miss_max", "vep_strict", "vep_rec"], ascending=[True, False, True])).index[0]
    print("CHOSEN:", flat.loc[best].to_dict())
    json.dump(dict(chosen=res[best], all=res, qualifying=int(len(ok))), open(os.path.join(RES, "v7", "rule_v7.json"), "w"),
              indent=1, default=float)


if __name__ == "__main__":
    main()
