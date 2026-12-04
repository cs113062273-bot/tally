# Tally · Breath counting from video

On one archived clinic video, the expert reference was 69.5 breaths/min. Tally counted the movement it could see and
estimated 30.5 in the browser. The app held the result for review. This is the problem Tally makes visible. A single
plausible rhythm can hide faster, smaller breaths.

Community health workers use a one-minute count in WHO IMCI assessment. Tally supplies a local estimate during that
observation and lets staff replay the same minute when the count is uncertain. A regular camera supplies the input.

Open the [public app](https://cs113062273-bot.github.io/tally/) and try the **synthetic training mannequin**. Choose
**2–11 months** and open the estimated range after analysis. It straddles 50 breaths/min. Replay the minute to
mark visible breaths, or start with **Count by hand alongside Tally**. The estimate stays hidden while you mark.
Compare steady and fast breathing with matched shallow-breathing clips recorded with and without synthetic camera
shake. The app reports the authored interval-based frequency and the number of scheduled breaths in the first minute.
On **Camera shake**, the frame-motion check withholds the automated reading. The same check runs on ordinary uploaded
videos and camera recordings. A manual tally can still be saved.

Open **Try a Rescue case** to inspect a shared omission or a withheld clip. The shared omission example masks three
breaths in both review lists. Tally analyzes the full video and uses regional motion and rhythm evidence to locate
possible missed events. The reviewer decides whether each recording supports adding the event.
[Source and run instructions](https://github.com/cs113062273-bot/tally/tree/main)

## Method

The browser samples chest and abdominal motion at 10 Hz. Overlapping Lucas–Kanade blocks track displacement and intensity.
Tally removes abrupt compression jumps, pools neighbouring signals and uses gradient-boosted trees to rank the blocks by
breathing reliability. A second stage checks for half-rate and double-rate errors before counting peaks. A calibrated
difficulty model supplies an empirical 90% range. The complete pipeline runs in a TypeScript Web Worker on the device.

A below-cut-off result requires a full-minute manual tally inside the automated range, with no strong faster rhythm.
An elevated result in infants under 2 months prompts another full minute of new observation and manual counting.

## Research contribution

The same dominant motion can defeat a human and an automated estimate. By rerunning the candidate pool, we traced
14 shared large underestimates to two failure modes. Seven had a near-correct candidate that the ranker did not select.
Seven lacked such a candidate. Local waveforms recover four of the seven missing candidates in the original TypeScript
front end. A matched ranker ablation also improved Recall@1 from 76.6% to 80.3% on the Dhaka development videos by
preserving candidate context and ranking actual count errors. Spatial flow derivatives rejected pure translation in
an analytic check and still produced serious errors on perturbed infant clips. A follow-up [threshold study](https://github.com/cs113062273-bot/tally/blob/216c82f209f6eb37f8a5f89aaf63046a99538deb/results/v7/threshold_study/README.md)
separates which waveform to count from whether a competing fast rhythm deserves attention. The earlier hybrid's loss
from 17 to eight correct direct elevations came from wider intervals. Point-estimate swaps alone retained all ten
lost cases. The follow-up reached 21/42 correct direct elevations and 4.53/min MAE on the same 137 development clips,
with 0/95 false direct elevations. The fixed motion screens still produced false alerts. The study publishes
candidate ranks, threshold calls and calibration rows for independent analysis.
The [disjoint raw-frame check](https://github.com/cs113062273-bot/tally/blob/216c82f209f6eb37f8a5f89aaf63046a99538deb/results/raw_frame_check/README.md) reproduced 4/6 correct direct elevations on 22
Dhaka clips. The routed candidate's paired MAE interval included zero, so the strength of the improvement remains uncertain.
The app uses the evaluated v6 release. [Candidate-generation report](https://github.com/cs113062273-bot/tally/blob/216c82f209f6eb37f8a5f89aaf63046a99538deb/results/v7/RANKER_ABLATION_REPORT.md).

## Evaluation

We report mean absolute error (MAE) in breaths/min for every clip, with 95% confidence intervals from resampling children.
All clinical decision denominators include unresolved results.

| Evaluation | Result |
|---|---|
| AIR-400, 395 clips from 17 sleeping infants, six subject-disjoint nested folds | MAE 1.47 (95% CI 0.99–2.02) and 82.3% within ±2. A training-mean baseline gave pooled MAE 3.95 |
| Frozen external VEP stage 1, all 332 children | MAE 6.59 (5.21–8.01). 12 of 84 fast-breathing children were called below the cut-off |
| VEP stage 2, 195 children in two sites reserved from fitting and rule selection | MAE 4.67 (3.44–6.03) and 91.3% empirical coverage for the 90% range. Historical v6 called 8 of 42 fast-breathing children fast, missed 3 and held 31 for review |
| Manual-confirmation policy replay before the motion check, same 195 predictions with no manual input | 8 elevated estimates, zero below-cut-off calls, 187 unresolved (95.9%). All three historical misses require a tally |
| Motion check, 48 preselected AIR recordings with controlled perturbations or clean counterparts | At 50/min, false elevations fell from 18 to 1. All eight clean controls were retained. The guard also retained all four correct direct elevations in the 137 Dhaka development recordings. [Evaluation](https://github.com/cs113062273-bot/tally/blob/216c82f209f6eb37f8a5f89aaf63046a99538deb/results/motion_guard/README.md) |
| Rescue, identical 12-second cap on annotated AIR | Full-queue localization rose from 150/287 to 179/287 shared omissions among eligible videos. On later videos examined after fixing the queue it rose from 47/95 to 59/95. Full-minute Event Rescue was eligible on 39/119 recordings. [Evaluation](https://github.com/cs113062273-bot/tally/blob/main/results/RESCUE_CLINICAL_FOLLOWUP.md) |
| Local inspection on the remaining AIR footage | Quality Rescue identified an inspectable segment in 14/80 recordings outside full Event Rescue. In these recordings, 25/26 suggested windows agreed within 6/min of the local annotations. Whole-minute decisions retain their original quality gate. [Final validation](https://github.com/cs113062273-bot/tally/blob/main/results/FINAL_VALIDATION.md) |
| Guided repeat observation, 20 trajectories over five synthetic pairs | An unchanged retake yielded 0 correct completions. Correcting capture and entering a new scripted hand tally yielded 8 correct, 0 wrong and 12 unresolved. Each retake added one capture minute. [Final validation](https://github.com/cs113062273-bot/tally/blob/main/results/FINAL_VALIDATION.md) |

Stage 1 preceded VEP development. Stage 2 used 137 children at the Dhaka site to choose and calibrate the rule. The two
stage-2 sites had already been scored in stage 1, and three eventual test clips were inspected in exploratory failure
analysis. The target miss rate was 5% or less. The v6 result was 7.1%, and the paired drop from 8/42 to 3/42 misses had an
exact McNemar p-value of 0.0625.

EfficientPhys was re-run on the same folds with a smaller batch and shorter schedule than the published baseline.
On the 341 common clips, Tally had lower MAE using annotated breath counts. The paired interval included zero using
the official FFT reference. We kept v6 after v7 improved VEP development MAE but exceeded the pre-specified AIR
regression limit. [Evaluation and reproduction](https://github.com/cs113062273-bot/tally/blob/216c82f209f6eb37f8a5f89aaf63046a99538deb/README.md#evaluation).

In a scripted Chrome run on the same synthetic recording, the sequential workflow took 88.76 s and the alongside
workflow took 60.17 s. The full-precision worker estimate and range matched. This measures software waiting time.
[Desktop browser workflow checks](https://github.com/cs113062273-bot/tally/blob/216c82f209f6eb37f8a5f89aaf63046a99538deb/results/browser_review_policy/desktop.json).

Rescue localization credits a known error when it falls inside the footage selected for review. The annotated AIR
replay may include model-training subjects. The paired retake evaluation uses synthetic observations and scripted
hand tallies. Participant accuracy and actual time savings remain unmeasured.

## Who benefits, and who could be harmed

Community health workers who have a camera can get a second estimate during an existing observation and replay
uncertain movement. A child could be harmed if a low estimate reassures the operator despite fast breathing. Both
methods can mistake the same motion for breathing, and all three historical misses admit a low manual tally that would
agree with the automated range. The prototype supports supervised research on breath counting.

## Limitations and another month

Periodic camera motion and fast, shallow breaths can produce large errors with a narrow range. The two VEP sites
do not establish performance in other settings. Our browser tests use synthetic footage and timed scripted actions.
Whether the workflow improves reader accuracy or saves staff time requires a participant study.

With another month, we would test motion attribution against synchronized camera references and evaluate a frozen rule
on a new site. The study would track false elevations during motion, missed fast breathing, and unresolved measurements.

## Attribution

AIR-400 and the baseline code are from Song et al. (WACV 2026). VEP is from Khan et al.,
Mendeley Data doi:10.17632/72dd3rkttf.2 (CC BY 4.0). The age cut-offs use WHO IMCI guidance.
Claude (Anthropic) and Codex (OpenAI) assisted with code, debugging, evaluation tooling and writing. OpenAI ImageGen
generated the synthetic mannequin still. The demonstration uses local Kokoro narration.
Full attribution and model terms are in [Data and licences](https://github.com/cs113062273-bot/tally/blob/216c82f209f6eb37f8a5f89aaf63046a99538deb/DATA_AND_LICENSES.md).
