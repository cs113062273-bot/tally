# Motion check for uploaded video and camera input

Tally compares the final v6 waveform with four optical-flow references at the frame margins. The references measure horizontal translation, vertical translation, radial expansion and rotation. For each reference, the check measures displacement in a narrow band around the emitted rate. It compares ten-second overlapping windows and measures how much of the estimated waveform the reference predicts in a left-out window.

The rule in [`motionGuard.ts`](../../web/src/engine/motionGuard.ts) uses a strong match on one reference or weaker but highly consistent matches on multiple references. Its inputs are the final estimated waveform and rate, the frame-derived displacement, and the analyser settings. The app shows the refusal before any automated rate, range, trace or threshold result becomes visible. A manual tally can be saved separately.

## Evaluation design

- Two exploratory screens reuse the 56 and 48 paired AIR recordings from the earlier [threshold study](../v7/threshold_study/README.md). The motion rule was refined using those screens.
- The fixed holdout uses eight AIR subjects and their third lexicographic clip. The recorded rates and fixed injected disturbances use the same input frames in both conditions. Held-out disturbance settings are translations at 0.53 and 1.32 Hz, rotation at 0.96 Hz, zoom at 1.10 Hz and localized movement at 1.03 Hz. The motion thresholds were frozen before scoring these cases. Subjects may also appear in the exploratory screens and AIR model development.
- All 137 Dhaka development clips were processed from frames with the production v6 model. The comparison uses the same frame-derived point estimate and interval for the old and new displays. The v6 rate weights are frozen. The 195-child site holdout was reserved from this motion-check evaluation.
- A separate desktop Chrome check imports ordinary synthetic files without sample metadata. It pairs the same shallow breathing with and without camera shake, and uses a clear fast-breathing clip as a positive control. Scripted interaction verifies the manual workflow.

## Fixed holdout at the 50/min cut-off

| Condition | Clips | False elevations before | False elevations after | Withheld for motion |
|---|---:|---:|---:|---:|
| Clean | 8 | 0 | 0 | 0 |
| Translation, 0.53 Hz | 8 | 0 | 0 | 8 |
| Translation, 1.32 Hz | 8 | 8 | 0 | 8 |
| Rotation, 0.96 Hz | 8 | 0 | 0 | 8 |
| Zoom, 1.10 Hz | 8 | 8 | 0 | 8 |
| Local movement, 1.03 Hz | 8 | 2 | 1 | 4 |
| **Total** | **48** | **18** | **1** | **36** |

Across the two exploratory screens at 50/min, false elevations went from 47 to zero. No clean clip was withheld in any
of the three screens. These are paired perturbation tests. The high withholding rate under deliberately applied motion
and the remaining local-movement false alert are part of the result.

## Dhaka development clips

The check withheld 6 of 137 estimates. The display retained all four correct direct elevations among the 42 children
whose expert counts reached the age cut-off. The one false direct elevation among 95 children below the cut-off also
remained. The largest difference from the archived v6 output was below 0.000000000001/min for both rate and interval
half-width. These clips test the display change on development recordings.

On desktop Chrome, the ordinary upload rejected the shake fixture, retained the manual tally and kept the automated
value hidden. The clear fast fixture returned 76/min and the paired shallow fixture returned 30/min. The same shake
fixture on the synthetic webcam completed in 66.4 seconds and withheld the result. These are automated desktop checks.
The sequential and alongside scripted workflows also produced identical full-precision worker outputs under concurrent
benchmark load.
[Test output](browser.json).

The [predictions](predictions.csv) report previous and new display outcomes. The [peripheral measurements](matches.csv) show the numerical inputs to the check. The [summary](summary.json) includes every tested cut-off. The cohort identifiers in the published tables are study aliases.

From the repository root, run `python -P research/v7/motion_guard_study.py verify` after installing the web dependencies to recompute the decisions from the published tables. To rerun from frames, run the same script with `stress`, `confirm`, `holdout` and `clinic`, then with `summarize`. Directions for preparing the research frame caches are in the [repository README](../../README.md#reproduce). From `web`, run `node scripts/check_motion_review.mjs` against a running build. Use `--camera` for the synthetic webcam path.
