# VEP external validation protocol

## Stage 1: frozen v5.1 (done 2026-11-19, primary external result)
- Rule frozen in commit 1ddaf8f (`results/frozen_rule.json`) before any VEP clip was scored.
- Engine: `web/src/engine/models.json`, trained on all AIR-400 folds. Scored with `web/scripts/eval_vep.sh`, and
  summarised with `research/scripts/eval_vep.py` into `results/vep/summary.json`.
- This result is reported unchanged, whatever later versions achieve.

## Failure analysis after stage 1 (disclosed)
After seeing the stage-1 summary, the per-clip errors of the 25 worst fast-breathing clips (all three sites) and
block-level diagnostics of 7 clips were inspected. Three of those 7 were from the Zakiganj sites:
VEP_100-5371, 100-5682 and 100-5293. Hypotheses formed:
(1) slow, spatially coherent body or camera sway dominates when fast breathing has a small amplitude;
(2) the learned block weighting and consensus favour slow, large-amplitude blocks, even when most blocks peak at the
true fast rate;
(3) AIR-400 has no real breathing above 60/min, and 2× time compression doubles the motion amplitude, which is
unlike real fast, shallow breathing.

## Stage 2: development / held-out split (fixed now, before any stage-2 change is tested)
- **VEP-dev**: Institute of Child & Mother Health, Dhaka (137 clips). It may be used freely to develop and select v6
  changes, and to calibrate.
- **VEP-test**: Zakiganj Upazila Health Complex + Zakiganj Community Clinics (195 clips). Scored **once**, with the
  final v6 engine and rule, after they have been committed. No per-clip inspection before then.
- AIR-400 cross-validation must not get worse by more than 0.3 breaths/min pooled MAE at 1×. Otherwise the change is
  reported but not shipped.
- Reported for VEP-test: pooled MAE with a child-level bootstrap CI; FAST / NOT FAST / RECOUNT at the IMCI age
  cut-off over all clips; strict, referral and conditional sensitivity; specificity; miss rate. Stage 1 is
  re-reported on the same 195 clips for a paired comparison.

## Stage 2 log
- v6a (block model + arbiter retrained on AIR + VEP-dev, VEP weight 4): VEP-dev MAE 9.3 -> 8.4, but AIR 1x MAE
  1.42 -> 1.88 (worse than the 0.3 limit) and >= 60/min errors unchanged. Rejected (results/runs/v6_v6a.log).
- Diagnostics (results/vep/dev_diag.log): common-mode motion removal has negligible effect; the true rate is among
  the top-3 consensus peaks in 80-97% of VEP-dev clips below 60/min; the difficulty model inflates uncertainty for
  fast rates per se (peak-count feature acts as a rate prior).

## Stage 2 decision-rule search (criterion written before any candidate was evaluated)
Candidates: conformal calibration set {AIR only, AIR + VEP-dev (cross-fitted over VEP-dev folds)} x quality gate
G {0.25, 0.35} x hidden-fast safety rule {none; NOT FAST only if h_fast(T) < tau, tau in 0.15..0.6, on the learned
or uniform consensus}. Evaluated on AIR (four speeds, cut-offs 40/50/60) and VEP-dev (IMCI age cut-off).
Selection: among candidates with miss rate <= 5% on VEP-dev AND <= 5% at every AIR cut-off, and specificity among
committed calls >= 95% on both, choose the highest VEP-dev strict sensitivity; ties -> lowest VEP-dev recount rate.
If none qualifies, choose the lowest worst-case miss rate and report the shortfall.

## Stage 2 selection result (2026-11-19, before VEP-test was scored)
- 26 of 78 candidates met the criterion (results/runs/rule6.json). Chosen: calibration "mixw", gate 0.35, safety
  tau 0.6 on the learned consensus. Cross-fitted: VEP-dev miss 2.4%, strict sensitivity 9.5% (4/42), recount 63%;
  worst AIR miss 4.7% (50/min); specificity among committed calls >= 96%.
- Cost, reported up front: on AIR-400 the recount share rises from 27% (v5.1) to 57%, because intervals at low
  predicted rates widen once VEP-dev residuals are in the calibration set.
- Frozen in results/frozen_rule6.json (research/scripts/freeze_rule6.py). The TS engine reproduces the Python safety
  feature on VEP-dev to within 1e-4 (results/vep/v6dev/).

## Stage 2 result on VEP-test (scored once, 2026-11-19, engine and rule at commit 2507bb1)
195 clips (195 children), IMCI age cut-off, every clip counted. Paired with stage 1 on the same clips
(results/vep/stage2_paired.json, research/scripts/vep_paired.py).
| | stage 1 (v5.1) | stage 2 (v6) |
|---|---|---|
| fast breathing (42): FAST / NOT FAST (miss) / RECOUNT | 1 / 8 / 33 | 8 / 3 / 31 |
| not fast (153): NOT FAST / RECOUNT / FAST | 114 / 39 / 0 | 57 / 96 / 0 |
| miss rate | 19.0% | 7.1% (McNemar p = 0.06) |
| strict sensitivity | 2.4% | 19.0% (p = 0.016) |
| referral sensitivity (not called NOT FAST) | 81.0% | 92.9% |
| specificity among committed calls | 100% | 100% |
| 90% interval coverage | 83.1% | 91.3% |
| recount, all clips | 36.9% | 65.1% |
Rate estimates are unchanged (MAE 4.68, 95% CI 3.44-6.03); only the interval and decision rule changed.
The pre-specified miss target of 5% was not met on VEP-test (7.1%, 3/42). The price of the lower miss rate is a
recount for about two in three clips.

## v7 protocol (written 2026-11-20, before the final v7 stack is fitted or evaluated)
Status of the data: VEP-test was scored once with v6 (above). Any v7 result on VEP-test is an **exploratory
evaluation** (the split is no longer untouched by the research process); no independent child dataset with a breath
reference was found (PROJECT_LOG). VEP-test is not read by any v7 development script and will be scored once, after
the v7 engine and rule are committed, and reported as exploratory.

Architecture chosen on AIR + VEP-dev cross-fitted development rows (research/v7/, results/v7/compare_h1w.json):
analysis with per-segment camera stabilisation + global motion compensation (stab, gmc); block-reliability HGB trained
on AIR (4 speeds) + VEP-dev; a hypothesis pool (top-32 / top-128 / raw-prominence consensus peaks, half, double, breath
count; merged within 4 %) scored by a pairwise HGB ranker on scale-free hypothesis features + clip activity context.
Development evidence (not final numbers): pairwise ranker vs v6a on VEP-dev MAE -2.57 [-4.55, -0.83] (cluster
bootstrap, p 0.001), AIR 1x -0.16 [-0.58, 0.21]. Rejected after testing: more hypotheses (block-peak histogram
modes), principal-component removal, per-hypothesis window/contiguity features (no significant gain; simpler kept),
pointwise selector, arbiter-only context.

Final evaluation (fixed now):
1. Strict nesting as exp_nested.py: for outer fold k, every learned stage (block model, ranker, difficulty, conformal)
   is fitted without fold k; the ranker and difficulty model are trained on inner out-of-fold rows whose block weights
   come from block models that excluded both k and the inner fold.
2. Decision rule: same family and same selection criterion as stage 2 (miss <= 5 % on VEP-dev and at every AIR
   cut-off, specificity among committed calls >= 95 %, then highest VEP-dev strict sensitivity, ties -> lowest
   recount). Candidates: calibration {mix, mixw} x gate {0.25, 0.35, 0.5} x tau {none, 0.15 ... 0.6}.
3. Acceptance of v7 over v6 (both measured with the TypeScript engine on identical clips and folds): VEP-dev MAE lower
   with the paired cluster-bootstrap 95 % CI excluding 0; AIR 1x MAE not worse than v6 by more than 0.3; AIR all-speed
   MAE not worse by more than 0.3; recount rate at the chosen rule not higher than v6's on VEP-dev. If v7 fails, v6
   stays shipped and v7 is reported as a negative result.

### v7 amendment 1 (2026-11-20, after the first strictly nested run; VEP-test still unread)
The first nested run (stab + ungated GMC, results/v7/nested_v7s/outer.csv) gave VEP-dev MAE 6.12 but AIR 1x 2.28
(cross-fitted development rows: 1.72). The loss sits in AIR fold 5 (block-stage MAE 7.39 vs 2.90 on the v6 analysis):
those cameras are still (spread 0.01 px), and GMC subtracted the median block motion, which on an infant filling the
frame is partly the breathing itself (top-block amplitude -45 %). Change: GMC now runs only in segments where the
stabiliser found camera motion (the same 0.3 px gate), so on a still camera the v7 analysis is identical to v6. No new
parameter. Caches rebuilt as v7u; the strictly nested evaluation is rerun unchanged otherwise. This is a second
development iteration on AIR + VEP-dev and is reported as such.

### v7 run record (2026-11-20; VEP-test still unread)
Strictly nested v7u build (research/v7/build_v7.py, TALLY_VARIANT=v7u), out-of-fold rows in
results/v7/outer_nested_v7u.csv. Python reference engine: AIR 1x MAE 1.64, AIR all speeds 2.89, VEP-dev 6.25.
Rule search (rule_v7.py, unchanged family and criterion): 32 of 42 candidates qualify; chosen mixw, gate 0.5,
tau 0.6 (results/v7/rule_v7.json).
Reproducibility: the first run was interrupted in outer fold 5 (worker pool killed when the session ended) and
resumed from the cached per-(k, j) stage tables. Re-running from the cached tables is bit-identical (checked twice,
cmp). Stage tables computed in memory and then re-read from CSV can differ in the last float digit (pandas' default
CSV parser does not round-trip every float), which flipped the ranker's choice on 8 of 1717 fold-5 rows (fold MAE
5.09 in memory vs 4.85 from the tables). The cached-table run is the canonical one; outer folds 0-4 differ from the
first run's printed values (e.g. fold 3: 2.81 vs 3.08) for the same reason. No parameter was changed between runs.
TS port: the first TS evaluation failed because the TS analysis did not export logamp / ych / xch (the hypothesis
parity test had fed the Python features directly). Fixed in web/src/engine/analysis.ts; spot check on 5 VEP-dev
clips matches the Python rows to within the stab=2 vs stab=1 tracker difference.

### Final v7 TypeScript acceptance (2026-11-20)

All original TS shards were recovered without repeating inference. Four AIR speeds each contain 395 unique
clips, and VEP-dev contains 137; canonical keys, folds, finite outputs and source/model freshness passed.
`results/engine_eval_v7/integrity.json` records the audit; `results/v7/compare_ts.json` contains the comparison.
The shell merge had joined records when a shard lacked a final newline; each shard is now parsed separately.

AIR 1x MAE: v6 1.467437, v7 1.778613, increase **0.311175**, exceeding the pre-specified 0.3 limit.
AIR all-speed MAE: 2.723918 -> 2.926409. VEP-dev MAE: 9.312945 -> 5.630663,
paired delta -3.682282, child-bootstrap 95% CI [-5.958495,-1.712154]; Wilcoxon p=0.062043.
VEP-dev recount 57.664% -> 43.066%, miss 4/42 -> 3/42, strict FAST 0/42 -> 19/42.

**Decision provenance correction (2026-12-01).** The left column of that historical comparison came from the
v5.1 stage-1 rule. Recomputing v6's rule out of fold gives 86/137 recounts, 1/42 misses and 4/42 fast calls.
Replaying the separately frozen clinic interval on Dhaka gives 90/137 recounts. The paired development comparison
and the AIR release gate use the cross-fitted v6 rule. [Reproduction](../v7/HYBRID_REPORT.md).

**v7 is rejected; v6 remains shipped. No acceptance criterion is changed and no v7 VEP-test run is performed.**

Parity diagnosis reproduced the largest VEP discrepancy by changing tracker resolution within Python:
VEP_100-4807 gives 85.401770 with stab=1 and 11.825990 with stab=2, agreeing with TS stab=2.
For two targeted clips, Python estimates from exactly the TS analysis have zero rate difference and <1e-12
interval difference. Still-camera numerical differences can nevertheless flip the selected candidate
(AIR_125_S04_024: Python ~26.096, TS ~51.543), so the earlier camera-shift parity check does not imply
end-to-end rate parity. Detailed evidence: `docs/RELEASE_DECISION.md` and `results/v7/parity_*.json`.
