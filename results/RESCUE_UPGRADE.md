# Tally Rescue evaluation

Tally uses fitted histogram gradient-boosted models to weight motion regions and rank candidate rates. Rescue then compares two marked event lists against local rhythm, disjoint image regions and an independent event sequence. A suggested breath requires an operator to inspect the original recording and confirm it. The release keeps the calibrated v6 estimate and age-based decision rules. [Engine and model description](../README.md)

## Fixed review budgets

The same event inputs are replayed at 5, 10, 12, 20, 30 and 60 seconds. A correction is credited if the hidden error timestamp falls inside the inspected footage. Reference times are used for scoring and controlled error injection. They are unavailable to the ranking algorithm. The actual seconds consumed can be below the cap. “Complete” is the contiguous playback reference and reaches exhaustive review at 60 seconds. This is an oracle localization experiment. [Machine-readable results](rescue_fixed_budget.json)

| Set at 12 s | Previous Rescue | New Rescue | Previous shared misses | New shared misses | Incorrect side after oracle |
| --- | ---: | ---: | ---: | ---: | ---: |
| Historical, 150 injections | 563/1,074 | 691/1,074 | 1/96 | 93/96 | 12 → 12 |
| Reserved timings on historical recordings, 148 injections | 451/844 | 525/844 | 4/64 | 60/64 | 8 → 8 |
| Four reserved synthetic recordings, 298 injections | 1,003/1,968 | 1,208/1,968 | 11/160 | 153/160 | 30 → 20 |
| AIR, six eligible annotated recordings | 0/39 shared | 12/39 shared | 0/39 | 12/39 | — |

![Localization versus footage review budget](rescue_fixed_budget.png)

In the historical trials the number of errors found per reviewed second rose from 0.504 to 0.582 and count MAE fell from 3.41 to 2.55. New Rescue used 7.92 seconds on average and located 3.34× as many errors as random review under the 12-second cap. Ranking alone localized 599/1,074. The complete release with optional rhythm and visibility inspection matched the visually supported strategy at 691/1,074. In these rendered clips, gap-only localization matched the result, so the component study does not establish incremental localization from regions or local spectra. They are used to distinguish visible support from timing alone. The 32 clean reserved injections raised no visually supported shared-miss alerts. Ordinary list differences still prompted review on 23/32 with both releases. Across both reserved conditions, the benchmark included shifted and jittered hand marks, unaltered hand lists, AI-only false peaks and mixed mistakes. The AI-only trials had zero oracle count changes and used an average 6.1–7.2 seconds of review.

The 12 residual historical threshold errors all came from simulated half-rate counts. Under this segment policy, the 12-second budget left too many missed events to recover those decisions. The product detects that pattern and requests a fresh observation. The 75% overall historical localization and ≤6/150 point-decision targets remain unmet. Across the annotated AIR roster, only six of seventeen recordings passed the release gate for this event replay. For hand-only omissions, the new ordering located 25/39 versus 26/39 with the previous ordering. The diagnostic test is small and the production models may have seen these subjects during training. Dhaka data supply clip-level rates and do not supply event timestamps. [AIR timing and replay](rescue_air_sequences.json)

## Fast and shallow breathing

The native-video screen used the 25 Dhaka development children with reference ≥60/min plus 16 systematically sampled comparison children. The four input configurations compare 320/480/640-pixel analysis and native 10/20 Hz schedules. Candidate channels include pyramidal LK, local deformation, quadrature phase, local intensity and fusion. Across the five per-channel peaks, a candidate within ±5/min was present for 22/25 at 320/10, 23/25 at 480/10, 23/25 at 640/10 and 22/25 at 320/20. A high candidate recall can also reflect unrelated motion, so the separate ranking step uses persistence and frame-edge dominance.

On the 25 rapid cases, out-of-fold candidate selection reduced point MAE from 30.04 to 11.97/min and threshold false lows from 16 to 5. The conservative experimental route gave 30.04/min and 16 false lows. On the 16 comparison children, point MAE was 1.59/min for v6 and 2.07/min for the selector. Retaining v6 preserves its 90% interval calibration and refuses release of a new point estimator without independent evaluation. Of the 15 rapid v6 errors over 5/min, seven showed a half-rate signature, nine had an unselected archived near-reference candidate, and 14 had no near-reference candidate passing the persistence and background screen. These signatures overlap. A clip reference alone cannot establish exact respiratory phase, whether a movement represents a breath, or which stage lost a given event. [Per-case native signal audit](tally_frontend_dhaka.json) · [Previous 137-child development audit](rescue_clinical_sequences.json)

Phase is consequential for event timing. In three rendered recordings, inversion moved the legacy event F1 from zero to ≥0.98 with ground-truth phase selection. Published AIR annotations showed mean emitted F1 of 0.416 for v6, 0.417 for regional decoding, and 0.406 for the local sequence developer model. That supports using the alternative tracks to propose inspectable segments and retaining abstention when those tracks cannot supply evidence. [AIR event metrics](rescue_air_sequences.json)

## Acceptance crosswalk

| Item | Evidence and disposition |
| --- | --- |
| 43 · Shared misses | Deployed gap detection with per-region signed peaks, local spectral concentration, decoder agreement, and visibility checks. Shared recovery measured on historical and reserved rendered clips and diagnostic AIR. |
| 44 · Ranking | Ordered by threshold relevance and usable candidates per second. Windows meet at most at a boundary. Duplicate confirmations resolve to one counted breath. Half-rate and ambiguous reviews can request a new minute. |
| 45 · Quality Rescue | Withheld clips expose time-indexed visibility and interference, the original footage, a diagnostic spectrum when available, stabilization where supported, and a fresh observation or whole-clip manual option. |
| 46 · Capture loop | Controlled webcam measured low light, low detail, camera movement, local movement, and interruption. Cues took 0.32–0.85 s and recovery took 0.10–0.82 s. Stable preview false alerts were 0/16 sampled checks. Synthetic full-minute visibility and movement pairs verify a withheld-to-available retake. [Capture timings](rescue_capture_coach.json) |
| 47 · Assessment state | A single state computes the displayed decision, count used, freshness requirement and report. Withheld readings and the below-cut-off and young-infant safeguards remain enforced. |
| 48 · Edit log | Stable source marks, add/remove/move/undo, reviewed timestamp list and counts, unchanged original marks and estimate. |
| 49 · Rapid-rate failure | Documented Dhaka native-video signatures and the limits of attributing failures without breath timing. |
| 50 · Native signal extraction | Comparison by resolution, sampling, LK, deformation, phase and intensity. The audit includes processing time, source buffer size and motion strength. |
| 51 · Candidate ranking | Out-of-fold logistic ranking supplied a development result. Conservative routing and independent clinical generalization do not support replacing the calibrated release engine. |
| 52 · Event decoding | Compared regional tracks, residuals, signed phases and local path decoding. Missing-event proposals retain a no-evidence state. |
| 53 · Fixed budgets | Full budget curve, exact inspected ticks, count MAE, relative error localization, error categories and clean controls. |
| 54 · Annotated video | AIR replay on real annotated footage with simulated omissions. Subject overlap with v6 is possible. |
| 55 · Reader effects | Prior voluntary six-reader pilot was waived. Controlled software and oracle tests measure localization and workflow. Operator benefit remains unmeasured. [Reader protocol](../docs/READER_PILOT.md) |
| 56 · Integrated Rescue | Original/enhanced video, common time cursor, original and reviewed marks, pending queue, timed playback, slow playback, assessment and audit export. |
| 57 · Enhancement | Stabilization reduced edge motion on the shake fixture from 0.852 to 0.483 px RMS and kept the estimate withheld. On shallow breathing, local 2× raised local RMS from 0.091 to 0.163 px and kept the phase-adjusted event F1 at 0.983. Global 2× added more edge motion. Local 3× triggered a motion rejection on the calm recording, so the app retains its local 2× review limit. [Motion experiments](rescue_motion_upgrade.json) |
| 58 · Five cases | Manual omission, shared omission, age-threshold crossing, camera motion, and an obscured view all invoke the released worker and UI. Injected omissions are labeled examples. |
| 59 · Ablation | Historical baseline, evidence-specific variants, ranking only, shared misses only, full Rescue, quality-focused selection and retake pairs. |
| 60 · Release safety | Clinical rates, intervals and withheld rules stay with the frozen v6 model. Reviewed counts follow the same age policy with explicit unresolved and fresh-observation states. The 195-child replay remains retrospective. |
| 61 · Desktop release | State regression, import, simulated camera, blind tally, five cases, offline use and report tests are wired into the Pages release. The deployment exposes its exact Git SHA in `build-info.json`. |

Archived clinic replay still has 102/195 available estimates, 8/42 direct fast prompts, and no direct false fast prompt among 153 below-threshold references. The rest of the fast cases require review. The new review paths are not a new evaluation of the calibrated prediction interval. [Archived safety replay](vep/review_policy.json)

## Reproduce

Install the existing web and research dependencies. From the repository root, run the Python commands. Run the Node commands from `web/`. The two private research datasets require access and local caches as described in the repository. Public outputs have no local clinical file paths.

```text
python -P research/scripts/make_rescue_holdout.py scratch/rescue
npx --no-install tsx scripts/eval_rescue.ts - ../scratch/rescue/trials.json ../scratch/rescue/fixtures.json
python -P research/scripts/eval_rescue_sequences.py air scratch/air
python -P research/scripts/summarize_rescue_upgrade.py scratch/rescue/trials.json --air results/rescue_air_sequences.json --app web/src/data/rescue-study.json
python -P research/scripts/audit_fast_frontend.py --workers 4
npx --no-install tsx scripts/eval_event_research.ts synthetic ../results/rescue_motion_upgrade.json
```

[CI acceptance workflow](../.github/workflows/pages.yml) · [Public desktop build](https://cs113062273-bot.github.io/tally/)
