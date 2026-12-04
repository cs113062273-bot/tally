<p align="center"><img src="brand/tally-logo.svg" height="64" alt="Tally"></p>

**Tally estimates a child's breathing rate from video and makes uncertain counts reviewable.**

**Rescue** uses separate model-weighted image regions and local rhythm evidence to flag breaths that may be missing
from both the hand tally and AI event list. Quality Rescue locates problems in recordings that were withheld.
Try either workflow under **Try a Rescue case**. [Fixed-budget results and acceptance record](results/RESCUE_UPGRADE.md) · [Annotated-video and decision follow-up](results/RESCUE_CLINICAL_FOLLOWUP.md)

The WHO IMCI assessment uses a one-minute breath count to check for fast breathing in children with cough or difficult
breathing. Across studies, a median of 39% of manual counts by non-physician health workers fell within ±2 breaths/min
of a reference (Khan et al. 2022). Tally estimates a rate on the device while an operator counts, or lets the operator
replay a recording. Agreement below the cut-off on the same observation calls for a fresh minute.

| | Result |
|---|---|
| Sleeping infants (AIR-400, 395 clips, 17 infants, strictly nested CV) | mean error **1.47** breaths/min (95% CI 0.99–2.02); 82% within ±2 |
| Initial frozen external evaluation (VEP, 332 children aged 0–59 months, 3 facilities) | mean error **6.6** (5.2–8.0), median 1.1; 63% within ±2; 137 children were subsequently used for development |
| Held-out clinics (195 children) | mean error **4.67** breaths/min (95% CI 3.44–6.03) |
| Fast breathing missed, held-out clinics (195 children, rule frozen before scoring) | **7.1%** (3/42), down from 19.0% with the stage-1 rule |
| 90% ranges that contained the expert count, held-out clinics | **91%** |
| Recount requested by the archived v6 rule, held-out clinics | **65.1%** (127/195) |
| Unresolved without a manual tally, replay of the same predictions before the motion check | **95.9%** (187/195) |

Everything runs in the browser without uploads, accounts or per-count charges. The reproduction guide distinguishes metrics
recomputed from prediction rows, archived statistical summaries, and the app policy replay.

**Release: v6 retained.** The v7 candidate improved clinic-development MAE from 9.313 to 5.631, but increased
AIR 1× MAE by 0.311, beyond the pre-specified 0.3 limit. It was rejected without changing the limit or scoring
VEP-test again. Complete comparison and parity diagnosis: [release decision](docs/RELEASE_DECISION.md).
[Model card](docs/MODEL_CARD.md) · [reproduction guide](docs/REPRODUCING.md) · [release checklist](submission/RELEASE_CHECKLIST.md).

## Try it

```
cd web
npm ci
npm run dev        # open the printed URL in a current desktop browser
```

Open the [public app](https://cs113062273-bot.github.io/tally/) and select **Try the sample**. The training clip plays and Tally starts analysing it using the example age of **2–11 mo**.
The bundled videos animate the chest and belly of a generated training mannequin. The same body and camera angle show
steady breathing, clear fast breathing, faint chest motion, a rate close to the cut-off, and shallow breathing with
camera shake. Each result shows the interval-based reference and the number of scheduled events in the first minute.
The faint-motion and shake videos use the same authored breath times and chest amplitude.
The [training clip generator](research/scripts/make_training_clip.py) and adjacent sample JSON files record the
rendering parameters and the scheduled breath times for each case. **Camera shake** now triggers **Movement obscured
the count**. The same signal check runs when you open the clip as a regular video file and when you use the camera.
Select **Recount by hand** to play the analysed minute, slow it down, and mark breaths directly on
the timeline. After the clip finishes, **Compare with estimate** shows your tally alongside the automated result.
When movement obscures the count, **Save manual tally** keeps your tally while the rate, range and motion trace stay hidden.
With a local recording, **Count by hand alongside Tally** plays the measured segment while the worker analyses its
own copy of the same video stream. With a live camera, mark breaths during the same capture window. The estimate
and trace stay hidden until the manual count is ready to compare. The live stream has no replay.
Use **Count by hand only** to record a tally independently of the estimate. For video review, **Motion** and **Frame edge**
show measured displacement in an approximately two-second window, updated every half second on a common RMS scale.
**Reliability** shows whole-clip model weights. The five-second signal timeline links video, waveform, events,
brightness, frame jumps and edge motion. **Compare** runs the same worker on both members of a synthetic pair.
Under **Regional traces**, mark the chest and belly to compare local model-supported signals with the frame edge.

[Desktop release results and acceptance evidence](docs/DESKTOP_RELEASE.md).

For a saved blind tally and a usable one-minute recording, **Rescue** aligns AI and hand-marked breaths, prioritizes disputed time windows, and exports a trail of operator decisions. [Rescue method and controlled evaluation](docs/RESCUE.md).
Clips of 20–59 seconds can show a rate when the motion and quality checks pass. A full minute is required to apply an age cut-off.
The visibility check withholds the estimate when most frames are very dark or essentially flat.
Use **Breaths are hard to see** to record an unresolved manual review. Agreement on a low reading from the same
recording prompts a fresh observation.
An elevated reading for an infant under 2 months prompts another full minute of new observation and manual counting.
[WHO young-infant chart booklet](https://www.who.int/publications/i/item/9789241516365).

On the 195 archived clinic results, the manual-confirmation rule held all 60 automated below-cut-off calls for
manual review. These include the three historical misses and 57 below-cut-off reference cases, bringing the
unresolved total to 187/195 when no manual tally is available. Reproduce from `web` with
`npx tsx scripts/audit_review_policy.ts`. This replay measures review workload before manual input and predates the
frame-based [motion check](results/motion_guard/README.md).

## How it works

![Architecture](docs/architecture.svg)

1. **Sample** the video at 10 frames/s, gray, long side 320 px.
2. **Measure motion** in hundreds of overlapping 16-px blocks (~2,500 motion/intensity signals at 320×180): Lucas–Kanade displacement (x, y) and intensity change
   against the median frame of each 10-s window; windows overlap by half.
3. **Clean** the signals: remove codec keyframe jumps, drop impulsive signals, band-pass 0.12–1.5 Hz, whiten, pool
   each block with its neighbours.
4. **Score each block** with a gradient-boosted model on rate- and position-agnostic features (peak sharpness,
   neighbour agreement, impulsiveness, harmonic structure).
5. **Count**: the 32 most reliable blocks form one waveform. A 3-class model checks half / as detected / double the
   rate against the waveform's own rhythm. Rate = 60 (n − 1) / (t_last − t_first), the same definition as the
   annotated reference.
6. **Range**: a difficulty model reads signal quality; Mondrian conformal calibration (separately for slow, middle and
   fast predicted rates) turns it into a 90% range.
7. **Decide** at the IMCI age cut-off (60/50/40 per minute): **fast** if the whole range is at or above it;
   **not fast** if the whole range is below it *and* the consensus spectrum shows no strong rhythm above the cut-off
   (the safety rule). A range that straddles the cut-off or extends more than 35% of the estimated rate on either side
   also triggers **count again**.

Engine: [web/src/engine](web/src/engine) (dsp.ts, analysis.ts, estimator.ts, stream.ts, worker.ts), no runtime
dependencies. Python reference: [research/tally_ref](research/tally_ref). Accuracy claims use TypeScript outputs;
front-end numerical differences and tracker settings can change discrete candidate choices. Close parity on
spot checks is not a guarantee across all videos; see the release decision.

## Evaluation

**Statistics, everywhere:** mean absolute error pooled over clips, with a 95% CI from a child-level cluster bootstrap
(4,000 draws, seed 0); the six-fold average is reported alongside. Decisions are reported over **every** clip,
recounts included: missed (fast breathing called "not fast"), called fast, recount, and specificity among committed
calls. Paired comparisons use the bootstrap of the difference plus a Wilcoxon (children) or exact McNemar (calls) test.
Code: [research/tally_ref/stats.py](research/tally_ref/stats.py); every headline number is written by
[research/scripts/final_numbers.py](research/scripts/final_numbers.py) to `results/final_numbers.json`.

### 1. AIR-400, sleeping infants

AIR-400 (Song et al., WACV 2026): 395 one-minute videos of 17 sleeping infants with annotated breaths. The six
published subject-disjoint folds. **Strictly nested**: for each test fold, the block model, the octave arbiter, the
difficulty model and the conformal quantiles are fitted without it, including inside the stacked steps
([exp_nested.py](research/scripts/exp_nested.py) writes the fold models; the shipped TypeScript engine scores every clip
with them). The non-nested version gave 1.60; strict nesting changes it to 1.47, within the confidence interval.
Reference: annotated breaths inside the analysed minute.

To test fast breathing, every clip is also played at 0.6×, 1.5× and 2× with breath times scaled (up to 86/min); a
clip and its copies share a fold.

| Speed | Mean annotated rate | Mean error (95% CI) | Fold average | Median | Within ±2 |
|---|---|---|---|---|---|
| 0.6× | 14.0 | 2.87 (1.42–4.44) | 2.90 | 0.23 | 80% |
| 1× | 23.2 | **1.47** (0.99–2.02) | 1.58 | 0.36 | 82% |
| 1.5× | 34.9 | 2.52 (1.54–3.87) | 2.61 | 0.51 | 76% |
| 2× | 46.5 | 4.04 (2.17–6.61) | 4.28 | 0.71 | 69% |
| Predict the training mean (1×, pooled across clips) | | 3.95 | | | |

Decisions over all 1,580 clip-speeds (out-of-fold), shipped rule (v6) vs. the stage-1 rule (v5.1):

| Cut-off | Above | Missed v5.1 → v6 | Called fast v5.1 → v6 | Recount, all clips v5.1 → v6 | Specificity of committed calls (v6) |
|---|---|---|---|---|---|
| ≥ 40/min | 371 | 0.5% → **0.3%** | 47% → 72% | 34% → 58% | 96.1% |
| ≥ 50/min | 106 | 6.6% → **5.7%** | 26% → 43% | 29% → 55% | 98.6% |
| ≥ 60/min | 46 | 4.3% → **2.2%** | 11% → 35% | 24% → 51% | 99.7% |

The difficulty score ranks errors well: keeping the 60% of 1× clips it is most sure of gives a mean error of 0.38.
The v6 calibration widens ranges for slow-looking counts on purpose, so on sleeping infants Tally gives a reading on
only 33% of 1× clips (v5.1: 79%). Coverage of the 90% range: 98.0% at 1×, 91.8% over all speeds.

### 2. VEP, clinic video (external validation)

VEP (Khan AM et al., Mendeley Data doi:10.17632/72dd3rkttf.2, CC BY 4.0; BMC Res Notes 2026): one-minute videos of
332 children aged 0–59 months at a Dhaka teaching hospital, a sub-district health complex and community clinics in
Zakiganj, each counted on video by an expert panel. Protocol and every deviation:
[results/vep/PROTOCOL.md](results/vep/PROTOCOL.md).

**Stage 1** (v5.1, rule committed in 1ddaf8f before any VEP clip was scored; all 332 clips): mean error 6.59
(5.21–8.01), median 1.06, 63% within ±2, bias −4.6. By site: community clinics 3.0, sub-district complex 6.6, teaching
hospital 9.3. By expert rate: below 40/min 2.3; 40–49 6.4; 50–59 9.8; ≥ 60 26.1 (Tally locks onto slow body sway).
At the IMCI age cut-off, 84 children breathing fast: 1 called fast, 12 missed, 71 recount.

**Stage 2.** After stage 1 we split VEP by site *before* changing anything: Dhaka (137) for development, the two
Zakiganj sites (195) held out. A retrained model was rejected (AIR error 1.42 → 1.88). The selection criterion for a
new decision rule was written down first; 78 candidates were scored on AIR + VEP-dev; the chosen one (VEP-weighted
calibration, gate 0.35, safety τ = 0.6) was committed (2507bb1) and then run once on VEP-test.
Both sites were excluded from fitting, rule selection and calibration. Stage 1 had scored the entire dataset, and the subsequent
failure review examined three eventual VEP-test clips. See the [dated protocol](results/vep/PROTOCOL.md).

| VEP-test, 195 children, every clip | Stage 1 | Stage 2 |
|---|---|---|
| Fast breathing (42): fast / missed / recount | 1 / 8 / 33 | 8 / 3 / 31 |
| Not fast (153): not fast / recount / fast | 114 / 39 / 0 | 57 / 96 / 0 |
| Missed fast breathing | 19.0% | **7.1%** (McNemar p = 0.06) |
| Fast breathing called fast | 2.4% | **19.0%** (p = 0.016) |
| Fast breathing not missed (fast or recount) | 81.0% | **92.9%** |
| "Fast" calls that were right | 1/1 | 8/8 |
| 90% range contained the expert count | 83.1% | **91.3%** |
| Recount, all clips | 36.9% | 65.1% |

The rate estimator is unchanged (mean error 4.67, 3.44–6.03, from the canonical v6 test rows). The pre-registered miss target of ≤ 5% was **not met**
(7.1%).

**Manual-confirmation replay.** Before the frame-based motion check, replaying the 195 archived estimates without a manual
tally yielded 8 elevated estimates and 187 unresolved cases. All 60 historical below-cut-off calls required a manual tally,
including the three misses. Shared visual errors remain possible. For example,
an expert rate of 69.5/min was missed historically, and a manual tally of 31–35 would still agree with that low automated
range. The [policy replay](results/vep/review_policy.json) records all three cases and uses no human tallies.

**Workflow timing.** On one synthetic recording in Chrome, simultaneous review took 60.17 s compared with 88.76 s
sequentially. Both paths produced the same unrounded estimate and range. The scripted comparison measures software waiting.
[Desktop browser results](results/browser_review_policy/desktop.json) · [Human reader pilot protocol](docs/READER_PILOT.md).

**Browser transfer.** Six previously scored VEP files were decoded and analysed in Chrome. Each supplied 600 frames.
All three historical misses remained unresolved without a manual tally. Estimates and intervals could differ from the
archive. One expert count of 69.5/min still yielded about 30.5/min in the browser. [Selected cases](results/browser_review_policy/vep_import.json).

### 3. The benchmark authors' networks

The AIR-400 authors' code ([github.com/michaelwwan/air-400](https://github.com/michaelwwan/air-400), MIT) re-run on the
same six folds and scored on the same clips: [research/scripts/score_baselines.py](research/scripts/score_baselines.py)
→ `results/baselines.json`. EfficientPhys + Farnebäck flow is trained at batch size 1 for 5 epochs (published: 4 and 15)
because the published setting does not fit a 6 GB laptop GPU; Coarse2Fine flow needs a C++ build of pyflow and is not
reproduced. Matched and unmatched settings: [docs/BASELINE_FAIRNESS.md](docs/BASELINE_FAIRNESS.md).

| Reference (341 clips) | Tally | EfficientPhys (re-run) | Tally − EfficientPhys, 95% CI |
|---|---|---|---|
| Annotated breaths in the analysed minute (primary) | 1.26 | 5.77 | −4.51 [−7.84, −1.88], Wilcoxon p = 0.003 |
| Official FFT of the label wave | 5.81 | 4.20 | +1.62 [−0.64, +4.56], n.s. |

The re-run's fold average against its loader's dumped reference is 4.03 (published 4.22); against the reconstructed
common `gt_fft` reference it is 4.14. Whole-clip annotations give Tally 1.25; the analysed-minute primary gives 1.26.
Each method does better on the
reference it was trained for, so this is not a general claim of beating the state of the art.

### Capture robustness (paired TypeScript study)

One clip selected by ID from each of the 17 AIR subjects, nine clean/low-light/noise/shake conditions, both frozen
version rules: 306 predictions. This is a synthetic perturbation study, not a live clinical test or a 395-clip
robustness evaluation. At 1.5 px RMS camera shake, MAE was **41.43 (v6) / 13.75 (v7)**; v7's gate-accepted MAE
was still **15.55** (14 accepted, including 5 errors >10/min). Large accepted errors therefore remain unresolved.
The candidate remains rejected by its pre-specified AIR criterion.

[Complete table and denominators](results/robustness_ts/REPORT.md) · [paired bootstrap and integrity](results/robustness_ts/summary.json)
· [figure](docs/figures/robustness.png). “Gate recount” here is the interval-width gate, before age-specific triage.

### What each part contributed (AIR-400, 1×, same folds and reference)

| Version | Change | Mean error |
|---|---|---|
| Whole-frame brightness | baseline | 7.8 |
| Whole-frame Farnebäck flow | baseline | 6.7 |
| v1 | block Lucas–Kanade, SNR selection | 5.87 |
| v2 | window-anchored flow, whitening, keyframe-jump removal, impulsiveness filter, pooling | 5.3 |
| v3 | learned block reliability, breath count on the fused waveform | 2.26 |
| v4 | span-based count (same definition as the reference) | 1.72 |
| v5 | rate augmentation + octave arbiter (works at 10–86/min) | 1.67 fold avg. (1.58 strictly nested) |

v1–v4 are Python cross-validation runs without strict nesting (results/runs).

**Which reference.** AIR-400's official reference is the peak frequency of the label waveform; it disagrees with the
annotated breaths by more than 2/min on 155 of 395 clips, on 82 of them by close to double. Tally is scored against the
breath marks; both columns are in [results/clips.csv](results/clips.csv).

### Candidate credibility and periodic motion

The [threshold study](results/v7/threshold_study/README.md) separates estimation, waveform credibility and threshold
decisions. Its [protocol](research/v7/THRESHOLD_PROTOCOL.md) covers the frozen v7 block-weight replay, independent
development split and new motion perturbations. Prediction, candidate and calibration tables allow the main results to
be recomputed without the videos.
The [raw-frame check](results/raw_frame_check/README.md) reruns the entire 202-row disjoint research split from images.

## Reproduce

Python 3.11, Node 20, free tools only. Data: AIR-400 release; VEP from Mendeley Data (CC BY 4.0).

```
python research/scripts/build_index.py            # AIR clip list, folds, both references
python research/scripts/cache_frames.py           # 10 Hz gray frames
python research/scripts/build_analysis.py         # stage-1 analysis cache
sh research/scripts/build_rate_sets.sh            # time-scaled copies
python research/scripts/exp_rate.py --band b15 --aug
python research/scripts/exp_octave.py results/runs/rate_b15_aug_oct.csv
python research/scripts/exp_nested.py             # strictly nested evaluation (TALLY_WORKERS=3 on 16 GB RAM)
python research/scripts/export_v5.py              # deployment models (web/src/engine/models.json)
python research/scripts/build_vep.py              # VEP index + frame cache
sh web/scripts/eval_vep.sh                        # TS engine on VEP (KEYS=/OUT= for subsets)
python research/scripts/exp_safety.py; python research/scripts/exp_rule6.py; python research/scripts/freeze_rule6.py
python research/scripts/eval_vep.py results/vep/v6test/engine.csv out.json 0.6 test
python research/scripts/final_numbers.py          # every headline number
python research/scripts/export_evidence.py        # Evidence page data
```

## Who benefits, and who could be harmed

Children assessed by community health workers benefit if a more consistent count leads to fewer missed pneumonia
cases and fewer unnecessary antibiotics. Health workers get a second opinion that costs nothing. Harm is possible if
a count is wrong and trusted: a false "not fast" can delay treatment. Tally reduces this with calibrated ranges, a
safety rule and a recount signal, and still missed 3 of 42 fast-breathing children on held-out clinic video. Very
fast breathing (≥ 60/min) in moving, awake children remains its weakest case. Tally is research software, not a
certified medical device, and should support, not replace, the IMCI assessment.

## Limitations

- Two datasets; the clinic video comes from one country. Other skin tones, clothing, lighting and phones are not established.
- Above 60/min on clinic video the rate is usually far too low; the safety rule turns most of these into recounts, not
  correct calls.
- The historical v6 rule requested a recount for 127 of 195 clinic clips. The pre-motion-check replay left 187 unresolved without a manual tally.
- The clinical evaluation measures the automated decision. Operator time, completion and accuracy after manual review require a reader study.
- Motion can still produce an incorrect rate with a narrow range. The [motion check study](results/motion_guard/README.md)
  observed one remaining false elevation in the fixed perturbation screen, caused by localized movement.
- Automated camera checks use synthetic phantoms on a desktop browser. Physical device and reader performance remain unmeasured.

## Data, licences and attribution

See [DATA_AND_LICENSES.md](DATA_AND_LICENSES.md). The MIT licence covers this code only; it does not grant any right to
redistribute dataset videos. The repository ships no infant video; the public samples are synthetic.

- AIR-400 dataset and baseline code from Song et al., WACV 2026. The authors license the code under MIT. [AIR-400 repository](https://github.com/michaelwwan/air-400)
- VEP dataset: Khan AM et al., Mendeley Data doi:10.17632/72dd3rkttf.2 (CC BY 4.0); data note doi:10.1186/s13104-026-07677-x.
- Health-worker counting accuracy: Khan et al., J Glob Health 2022;12:04037. Pneumonia burden: WHO fact sheet (2022).
- Fonts: Bricolage Grotesque, Inter, IBM Plex Mono (SIL OFL). Libraries: React and Vite (MIT), TypeScript (Apache-2.0); NumPy,
  SciPy, scikit-learn, pandas, OpenCV (BSD/Apache).

AI tools: Claude (Anthropic) and Codex (OpenAI) assisted with code, debugging, evaluation tooling and writing.
OpenAI ImageGen produced the synthetic training mannequin still. The demo uses local Kokoro narration.

## Licence

MIT (code). See [LICENSE](LICENSE).
