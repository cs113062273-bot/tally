# Tally · Breath counting from video

Community health workers count a child's breaths for one minute during WHO IMCI assessment. Quick, shallow movements,
crying and camera motion can make the count hard to judge. Tally makes a second count available on the device while the
operator counts, and lets them revisit the same recording if the two readings disagree.

Try the synthetic clip. Choose **2–11 months**, start the analysis and open the 90% range.
It crosses 50 breaths/min. Replay the minute to mark individual breaths, or start in **Count by hand alongside Tally**.
The automatic estimate and trace stay hidden while the operator marks breaths.

## Method

The browser samples chest and abdominal motion at 10 Hz. Overlapping Lucas–Kanade blocks track displacement and intensity.
Tally removes abrupt compression jumps, pools neighbouring signals and uses gradient-boosted trees to rank the blocks by
breathing reliability. A second stage checks for half-rate and double-rate errors before counting peaks. A calibrated
difficulty model supplies an empirical 90% range. The complete pipeline runs in a TypeScript Web Worker on the device.

A below-cut-off result requires a full-minute manual tally inside the automated range, with no strong faster rhythm.
An elevated result in infants under 2 months prompts another full minute of new observation and manual counting.

## Evaluation

We report mean absolute error (MAE) in breaths/min for every clip, with 95% confidence intervals from resampling children.
All clinical decision denominators include unresolved results.

| Evaluation | Result |
|---|---|
| AIR-400, 395 clips from 17 sleeping infants, six subject-disjoint nested folds | MAE 1.47 (95% CI 0.99–2.02) and 82.3% within ±2. A training-mean baseline gave pooled MAE 3.95 |
| Frozen external VEP stage 1, all 332 children | MAE 6.59 (5.21–8.01). 12 of 84 fast-breathing children were called below the cut-off |
| VEP stage 2, 195 children in two sites reserved from fitting and rule selection | MAE 4.67 (3.44–6.03) and 91.3% empirical coverage for the 90% range. Historical v6 called 8 of 42 fast-breathing children fast, missed 3 and held 31 for review |
| Current app, replay of the same 195 predictions with no manual input | 8 elevated estimates, zero below-cut-off calls, 187 unresolved (95.9%). All three historical misses now require a tally |

Stage 1 preceded VEP development. Stage 2 used 137 children at the Dhaka site to choose and calibrate the rule. The two
stage-2 sites had already been scored in stage 1, and three eventual test clips were inspected in exploratory failure
analysis. The target miss rate was 5% or less. The v6 result was 7.1%, and the paired drop from 8/42 to 3/42 misses had an
exact McNemar p-value of 0.0625.

EfficientPhys was re-run on the same folds with a smaller batch and shorter schedule than the published baseline.
On the 341 common clips, Tally had lower MAE using annotated breath counts. The paired interval included zero using
the official FFT reference. We kept v6 after v7 improved VEP development MAE but exceeded the pre-specified AIR
regression limit. [Evaluation and reproduction](../README.md#evaluation).

In a scripted Chrome run on the same synthetic recording, the sequential workflow took 88.76 s and the alongside
workflow took 60.17 s. The full-precision worker estimate and range matched. This measures software waiting time.
[Desktop browser workflow checks](../results/browser_review_policy/desktop.json).

## Who benefits, and who could be harmed

Community health workers who have a camera can get a second estimate during an existing observation and replay
uncertain movement. A child could be harmed if a low estimate reassures the operator despite fast breathing. Both
methods can mistake the same motion for breathing, and all three historical misses admit a low manual tally that would
agree with the automated range. The prototype supports supervised research on breath counting.

## Limitations and another month

Periodic camera motion and fast, shallow breaths can produce large errors with a narrow range. The two VEP sites
do not establish performance in other settings. Our browser tests use synthetic footage and timed scripted actions.
Whether the workflow improves reader accuracy or saves staff time requires a participant study.

With another month, we would compare pure manual counting, sequential review and simultaneous counting on the same
clip set with counterbalanced readers, then evaluate the frozen system on a new site. We would record time to a
committed result, count error, missed fast breathing and unresolved measurements.

## Attribution

AIR-400 and the baseline code are from Song et al. (WACV 2026). VEP is from Khan et al.,
Mendeley Data doi:10.17632/72dd3rkttf.2 (CC BY 4.0). The age cut-offs use WHO IMCI guidance.
Claude (Anthropic) and Codex (OpenAI) assisted with code, debugging, evaluation tooling and writing.
Full attribution and model terms are in [Data and licences](../DATA_AND_LICENSES.md).
