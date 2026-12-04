# Desktop respiratory assessment release

Tally shows the video, age cut-off, breathing trace, spectral candidates and motion evidence together. Video processing runs locally in a browser worker. An independent hand tally can run alongside the analysis over the same minute, with the rate, model events and overlays hidden until the operator saves or exits the tally.

## Release and research results

| Evaluation | Scope | Result |
| --- | --- | --- |
| Current release workflow | v6 model, first 600 cached frames at 10 Hz, visibility and motion checks, signal-quality gate and age policy. 195 Zakiganj children. | MAE **5.00/min** across all internal point estimates. 178/195 inside the nominal 90% interval. |
| Rates visible to the operator | Same replay, estimates passing all gates. | **102/195** visible, **2.16/min** MAE, 95/102 inside the interval. This error reflects a selected subset. |
| Age-based decision without a manual tally | Same replay and 42 reference fast-breathing recordings. | **8** correct direct fast prompts, **0/153** false fast prompts, and **34/42** fast-breathing recordings still unresolved. |
| Historical clinic benchmark | Same roster, archived v6 batch frame windows and older policy. | **4.67/min**, 91.3% interval coverage, 3/42 fast-breathing recordings previously called below the cut-off. |
| Historical sleeping infant benchmark | AIR-400, 395 clips, 17 infants, subject-disjoint nested evaluation. | **1.47/min**; this is a research benchmark across fold models. |

The 195-recording replay used the frozen v6 point model and the motion, visibility, quality and manual-review policy in the desktop release. The current release's one-minute input is shorter than the archived cache windows of 60.2–60.5 s. The archive used the batch front end. Treat the two MAEs as separate protocols. Three Zakiganj clips were inspected during the earlier v5.1 failure analysis and this roster has already been evaluated. This is a retrospective release replay, with no refitting or policy tuning on that roster. [Split history](../results/vep/PROTOCOL.md) · [Aggregate output](../web/src/data/release.json).

| Outcome without an operator | Total | Reference fast | Reference below |
| --- | ---: | ---: | ---: |
| Direct fast prompt | 8 | 8 | 0 |
| Independent tally needed | 53 | 3 | 50 |
| Range crosses threshold or competing fast rhythm | 41 | 16 | 25 |
| Estimate withheld for weak signal | 85 | 15 | 70 |
| Estimate withheld for motion | 8 | 0 | 8 |
| Visibility refusal, new-minute rule or short input | 0 | 0 | 0 |

No manual observations were included in the replay. There were **zero completed manual assessments** in these data. The scripted browser checks exercise the interface and its same-minute workflow. Actual operator errors, time savings and comprehension were not measured.

In a scripted run on one synthetic recording, the sequential software workflow took 110.39 s and the alongside workflow took 60.45 s, with identical full-precision worker results. The test script supplied the marks. This measures overlapping analysis and playback time in the software.

## Motion separation and fast candidates

The deployed guard compares the emitted waveform to horizontal, vertical, radial and tangential margin references. It uses phase consistency, narrow-band motion amplitude and residual prediction error across overlapping windows. The release UI shows those measurements alongside the time-aligned trace. It also shows the shipped arbiter's candidates, relative spectral power, weighted spatial support and model score. Anatomical region markers are placed by the operator. Their traces use independent display scales.

For signal recovery, we evaluated a separate research route that attempts phase-based nuisance removal only on recordings rejected by the unchanged guard. It constructs an in-phase and quadrature reference from sustained periodic margin motion, removes predicted displacement from each local signal, rebuilds the spectra and checks the resulting estimate against the original margin motion. The comparator, clean source clips, perturbations and 50/min reporting cut-off come from the fixed motion screen. `Accepted` means the signal-quality gate and, where applicable, the motion check passed. An accepted rate can still be inaccurate or require manual review.

| Same 48 recordings | False direct fast prompts | Estimates withheld | Rates available | MAE of available rates |
| --- | ---: | ---: | ---: | ---: |
| v6 without motion check | 18 | 5 | 43 | 29.99/min |
| v6 with the released motion check | 1 | 41 | 7 | 11.70/min |
| Research-only periodic residual route | 4 | 20 | 28 | 15.98/min |

Motion caused 36 additional refusals with the guard. On the eight clean clips, it caused zero additional refusals. All three routes returned identical clean-clip decisions and rates. Across all conditions, residual inference recovered 21 rates while adding three false prompts compared with the released guard. The prototype stays in research. [Paired source rows](../results/motion_guard/predictions.csv) · [Separation results by perturbation](../results/motion_guard/separation.json).

The wider candidate study compares local spectra, deformation, half/double rates, event spacing and model scores with phase-aware frame-edge evidence. On the fixed 22-child Dhaka development split, the motion-aware research route reduced MAE from **5.06 to 3.11/min**. In the five clips with expert reference at least 60/min, it reduced MAE from **11.66 to 5.03/min**. A separate candidate-pool audit on the same split shows one missing candidate within 5/min of the reference and three selection misses despite the pool containing a match. The missing candidate was in the fast subgroup. Selection policies and pool availability are different failure modes. The existing fixed release criteria and motion checks do not support a production replacement. [Raw-frame split](../results/raw_frame_check/README.md) · [Source/score ablation](../results/v7/RANKER_ABLATION_REPORT.md) · [Routing metrics](../results/v7/candidate_switch.json).

The EfficientPhys paired benchmark used the same 341 recordings and scoring metric in each reference comparison. Against annotated events in the analysed minute, MAE was **1.26** for Tally and **5.77** for EfficientPhys. Against the common FFT reference it was **5.81** and **4.20**, respectively. An event reference matches the intended manual count in the observed minute. EfficientPhys used batch size 1 and five epochs, compared with the published 4 and 15. [Baseline protocol and limits](BASELINE_FAIRNESS.md).

## Representative cases

| Recording or condition | Reference | Internal output or visible estimate | Visible decision |
| --- | ---: | ---: | --- |
| Steady synthetic breaths | 30.3/min | 30.2/min | Independent tally required before relying on a below-cut-off result |
| Clear fast synthetic breaths | 75.6/min | 75.6/min | Estimated fast breathing |
| Shallow synthetic breaths | 30.3/min | 30.2/min | Independent tally required |
| Near the cut-off | 54.5/min | 54.6/min, interval 42.6–66.6 | Interval crosses 50/min |
| Same shallow breaths with camera shake | 30.3/min | 70.8/min internally | Estimate withheld for matching frame-edge motion |
| AIR paired local motion | 21.2/min | 61.7/min | A false fast prompt survived the margin check |
| Very dim shallow fixture | 30.3/min | 30.3/min internally | Estimate withheld for sustained low light |
| Covered view of the shallow fixture | 30.3/min before covering | 18.3/min internally | Estimate withheld for a flat image |
| Zakiganj recording with large underestimation | 72/min | 8.9/min internally | Estimate withheld for weak signal, 90% half-width 114.5/min |

The browser displays refused values only as diagnostic signal evidence where appropriate. It does not show them as respiratory readings in the result or export. Clinical footage and frame caches are excluded from deployment.

## Reproduce

- `python -P research/scripts/eval_release.py ../data/cache/vep320 <local-working-directory>` replays the fixed registry through the same streaming estimator and display decision. The raw per-recording audit stays in the provided local directory.
- `python -P research/v7/motion_guard_study.py separation` runs the fixed nuisance-regression test. Run the same command with `summarize-separation` to regenerate the aggregate table.
- `web/scripts/check_sample_playback.mjs`, `check_short_review.mjs` and `check_live_review.mjs` cover desktop playback, ordinary file import, fail-closed scenarios, synthetic webcam, compare, manual count, and summary export. Camera permission and browser frame delivery are exercised with a synthetic webcam.

One paired desktop Chrome run on the same machine, with the same synthetic 60-second file, took 33.14 s from selection to final worker response at `ffd5957` and 33.43 s with the expanded workbench. The full-precision estimates matched. Both builds played 120 frames over a four-second review window with zero dropped frames. This is a single-case performance check.

## Acceptance crosswalk

| Review item | Release evidence |
| --- | --- |
| 01–02 · Separation and fast, shallow breathing | Fixed paired perturbation test, phase-based residual recovery, and split candidate-pool ablation above. Both proposed replacements remain research. |
| 03 · Decision evidence | Frequency table reports the shipped arbiter's eligible half, base and double candidates. Selection is highlighted alongside the final interval-based rate. Edge coherence comes from measured margin signals. |
| 04–05 · Release and baseline evaluations | Frozen 195-recording replay and historical paired EfficientPhys comparisons with both references. |
| 06–07 · Failure cases and motion trade-off | Nine case types and 48 paired motion tests above, including retained failures and withheld readings. |
| 08 · Product positioning | First screen states the measurement, motion and verification workflow, with a one-click example. |
| 09 · Human reader pilot | Waived for this release. Scripted interaction measures software behavior. The [reader protocol](READER_PILOT.md) remains available for subsequent human measurements. |
| 10–12 · Cooperation, decision and burden | Blind concurrent tally, explicit cut-off disagreement, new-minute workflow, and the full release outcome breakdown. Actual operator benefit remains unmeasured. |
| 13–14 · Desktop workspace | Clip, result, waveform, frequency evidence and quality timeline use the same view. Research metrics are on Evidence. |
| 15–16 · Temporal map and motion | Half-second overlay updates use approximately two seconds of measured flow and a fixed RMS scale. The whole-clip reliability layer stays fixed. Four frame-edge traces show motion alongside the waveform. |
| 17–19 · Frequency, regions and timeline | Actual spectrum and candidate scores, manual chest/belly markers with spectral concentration and supported block count, and seekable quality windows and events. |
| 20–21 · Comparison and design | Two supplied synthetic pairs use the same worker and a shared seek position. Desktop styling was inspected at 1440 × 900 and 1920 × 1080. |
| 22–25 · Onboarding and review | Shared result component for files and samples, age and source selection, timed progress, slow replay, keyboard marking and undo, event jumps, blind tally, and explicit failure or redo states. |
| 26 · Export | Local plain-text report with age, duration, accepted AI estimate and interval, manual tally, signal quality, decision and engine version. |
| 27–28 · Real computation and playback | Browser tests include regular files with no sample context. The worker precomputes overlays and timeline once. The paired desktop profile is above. |
| 29 · End-to-end checks | Desktop scripts exercise sample playback, ordinary files, webcam capture, overlays/seek, regional markers, comparison, manual workflows, weak input, cancellation, export, and both desktop sizes. The deployment job records the source revision in `build-info.json`. |
