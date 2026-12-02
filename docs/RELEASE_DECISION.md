# Release decision: retain v6

Decision on 2026-11-20, after the final v7 TypeScript evaluation. The shipped
`web/src/engine/models.json` is identical to `results/models_v6_shipped.json`.
Rollback: tag `v6`, commit `0dd0445`. The browser fixes and reporting updates do
not change the estimator, calibration or clinical decision rule.
Those historical identifiers refer to the private research repository. The
public snapshot deliberately contains one fresh commit and no historical tags;
`results/models_v6_shipped.json` preserves the model backup in either copy.
The v7 exporter also refuses `--shipped` when the acceptance result is absent
or rejected; `results/release_guard.json` records that this safeguard preserved v6.

## Pre-specified acceptance

Source: `results/vep/PROTOCOL.md`, v7 item 3. Both versions were scored with the
TypeScript engine on identical clips; AIR uses subject-disjoint outer-fold
models and v7 VEP-dev uses the same strict nesting.

| Metric | v6 | v7 candidate | Criterion |
|---|---:|---:|---|
| AIR 1× pooled MAE, 395 clips | 1.467437 | 1.778613 | Increase ≤0.3: **FAIL**, +0.311175 |
| AIR all-speed pooled MAE, 1,580 clip-speeds | 2.723918 | 2.926409 | Increase ≤0.3: PASS |
| VEP-dev pooled MAE, 137 children | 9.312945 | 5.630663 | Paired CI excludes zero: PASS |
| VEP-dev recount share | 62.774% | 43.066% | No increase: PASS |

VEP-dev paired ΔMAE = −3.682282, child-bootstrap 95% CI [−5.958495,
−1.712154]. The per-child Wilcoxon p is 0.062043; it does not support a
claim of significance under that different test. Of 42 fast-breathing children,
v6 called 4 FAST / 1 NOT FAST / 37 RECOUNT. v7 called 19 / 3 / 20.
The v6 decisions use out-of-fold intervals recomputed by `research/v7/compare_ts.py`.
The historical 57.664% counts came from the stage-1 v5.1 decisions stored alongside the shared rates.
Committed specificity was 97.8% for v6 and 100% for v7 on this development set.

The change fails one required criterion. The limit was not rounded, widened,
or replaced by a confidence-interval criterion after observing the result.
VEP-dev is development evidence, not an independent external validation.
The requested v7 targets (MAE <3, miss <5%, recount <40%) were also not met.
**No v7 VEP-test evaluation was performed.** The historical v6 VEP-test result
remains unchanged; there is no reason to spend another test evaluation on an
ineligible candidate.

## Result integrity

`research/v7/merge_engine.py` reads every original shard separately. Older
shards lacked a final newline, so shell concatenation joined adjacent records.
The repair repeats no inference. All four AIR speeds have exactly 395 unique
keys and VEP-dev exactly 137. Scale, finite outputs, canonical fold mapping,
and source/model freshness passed; see `results/engine_eval_v7/integrity.json`.
`compare_ts.py` writes the full paired accuracy and triage comparison.

## Python / TypeScript diagnosis

The 137 VEP-dev predictions differ by >0.5/min in 26 cases. These are not
interchangeable engines; the research caches use stab=1 and float16 spectra
and waveforms, whereas deployment uses stab=2 and float32 analysis.

Two targeted cases isolate the stages without fitting any model:

| Case | Python stab=1 fresh | Python stab=2 fresh | TypeScript stab=2 |
|---|---:|---:|---:|
| VEP_100-4807, moving camera | 85.401770 | 11.825990 | 11.825990 |
| AIR_125_S04_024, still camera | 26.095878 | 26.095878 | 51.542641 |

For **both** cases, feeding exactly the TypeScript analysis into Python gives
the identical final rate (difference 0); half-width differences are <1e-12
and block-weight differences <6e-16. This isolates the model port from the
front end. On VEP_100-4807 the large difference is reproduced entirely by
changing tracker resolution, even within Python. Its deployed wrong rate has
a wide 90% half-width of 83.716/min and is a recount.

On the still AIR clip, both tracker settings use raw segments. Maximum
waveform difference is only 1.29e-6, but near-degenerate spectral peaks and
discrete tree thresholds change features and the final hypothesis. Float16
cache quantisation alone does not explain this case: fresh Python and its
quantised analysis both choose ~26.096. This is front-end numerical/candidate
instability, not a calibration-only difference. It remains a limitation;
small camera-spread agreement does **not** imply rate parity. The earlier
“within 0.02 px” spot-check claim must not be generalized to all clips.

There is also a feature-definition difference in ties: Python's default
NumPy `argsort` is unstable, whereas JS sorting is stable. Re-ranking the
stored prominence on the still AIR case changed 984 rank features and block
weights by up to 0.0192, but left the 51.543/min prediction unchanged. This
probe does not reproduce the original float64 pre-rounding ranks and does
not establish that tie ordering caused the observed rate discrepancy.
The difference is disclosed rather than silently changing the frozen feature
definition or rebuilding otherwise-valid nested experiments.

Artifacts: `results/v7/parity_air_still.json`, `parity_vep_moving.json`, and
`parity_initial.csv`, plus `parity_tie_order.json`; reproduction: `diagnose_parity.ts` and
`diagnose_parity.py`. The diagnostics do not justify replacing deployed
results with the more favourable Python results.

## Remaining clinical and reliability limits

The completed paired TS study (2026-11-21) uses one preselected clip per all
17 AIR subjects, nine conditions, both versions: 306 predictions. All conditions
have exactly the same paired cohort, and clean v7 predictions reproduce the
original evaluation exactly. At shake RMS 0.5 / 1.5 / 4 px, v6 MAE is
32.46 / 41.43 / 40.54, versus v7 4.29 / 13.75 / 13.77. However, v7 accepts 14/17
at each of the two stronger shake levels, with accepted MAE 15.55 / 16.53 and
5 accepted errors >10/min in each. The old ~40/min shake problem is reduced,
not solved. These are synthetic perturbations, not live camera validation.
Full accuracy/coverage/recount/accepted-error table and descriptive paired
intervals: `results/robustness_ts/REPORT.md` and `summary.json`.

The retained v6 estimator can confidently count periodic camera/body sway as
breathing. The subsequently released [motion check](../results/motion_guard/README.md)
withholds the reading when the emitted waveform matches periodic displacement around the frame margins.
Fast shallow breathing can still be missed even
when the reported range is narrow. These failure modes are disclosed in the
Evidence page and model card. The paired synthetic perturbation study is in
`results/robustness_ts/`; it is separate from real clinical validation.

The app remains a research prototype. Browser checks cover software behavior.
Prospective reader accuracy and operator time remain unmeasured.

The [subsequent motion-routing study](../results/v7/HYBRID_REPORT.md) replays the paired development predictions,
checks periodic-shake failures and runs a separate TypeScript research prototype.
The [ranker and waveform ablation](../results/v7/RANKER_ABLATION_REPORT.md) compares contextual and full pairwise
features, clinical costs, local waveforms and flow divergence. It quantifies four recovered candidates on seven
targeted TypeScript failures and traces the remaining shake risk.
