# Tally v6 model card

## Intended task and users

Research on contactless respiratory-rate estimation from visible chest and
abdominal motion, with an age-specific fast-breathing flag and a recount
option. Intended for researchers and supervised demonstrations. No
prospective clinical deployment or medical-device certification is claimed.
The age-based decision interface covers children aged 0–59 months.

## Model and execution

Deterministic, local TypeScript processing in a Web Worker: 10 Hz grayscale
frames at long side 320 pixels; overlapping 10-second Lucas–Kanade blocks;
compression-jump removal; 0.12–1.5 Hz band-pass; spectral whitening and spatial
pooling; HGB block reliability; half/one/double octave arbitration; span-based
breath counting; a difficulty model; Mondrian conformal intervals with
predicted-rate edges [20,32,45]. Recount width gate 0.35×rate, hidden-fast
evidence threshold 0.6. No image, video, audio or inference is sent to a server.
Age selectors use completed months (under 2, 2–11, 12–59) so exactly 12 months
clearly belongs to the 40/min band. This clarifies the WHO “up to” age wording;
no numerical threshold or evaluation rule was changed. Reference:
[WHO IMCI chart booklet](https://cdn.who.int/media/docs/default-source/mca-documents/child/imci-integrated-management-of-childhood-illness/imci-in-service-training/imci-chart-booklet.pdf).
The v7 stabiliser and pairwise selector are experimental and are **not active
in the retained v6 model**.

## Data and evaluation lineage

- AIR-400: 395 available clips, 17 infants, six published subject-disjoint
  folds. Five clips of one unavailable subject are missing. Four speeds are
  derived from the same videos; 1,580 clip-speeds are not 1,580 independent
  children. Reference: annotated inter-breath intervals within the analysed
  window. The official FFT reference is also reported because it disagrees
  with manual annotations in part of the data.
- VEP: 332 children, ages 0–59 months, three facilities in Bangladesh. Stage 1
  froze the AIR-trained engine/rule before scoring VEP. Stage 2 used 137 Dhaka
  children for rule selection and calibration, retaining 195 Zakiganj children
  for a once-scored v6 test. Failure analysis after stage 1 included three
  eventual test clips; the protocol discloses this prior exposure. The v7
  experiments also trained on VEP-dev. It is no longer independent data.
- Primary statistics: pooled clip MAE, 4,000-draw subject-cluster bootstrap,
  seed 0. Fold averages are secondary. Every clinical decision denominator
  includes recounts; committed specificity excludes recounts by definition.
- Accuracy runs use the actual TypeScript engine on reference-preprocessed
  grayscale caches. Browser decoding/Canvas capture can change input pixels
  and intervals; these are not prospective tests of every phone/camera pipeline.

## Retained v6 results

Authoritative numbers: `results/final_numbers.json`.

| Evaluation | Result |
|---|---|
| AIR 1×, all 395 clips | MAE 1.467/min, 95% CI 0.989–2.022; 82.3% within ±2 |
| AIR four speeds, all 1,580 rows | MAE 2.724/min |
| VEP stage 1, 332 children | MAE 6.59/min (5.21–8.01), median 1.06 |
| VEP-test v6, 195 children | MAE 4.67/min (3.44–6.03) |
| VEP-test fast children | 8 FAST / 3 NOT FAST / 31 RECOUNT, out of 42 |
| VEP-test all children | 65.1% recount; 91.3% interval coverage |
| Archived VEP-test replay under the manual-confirmation rule, before the motion check | 8 elevated estimates and 187 unresolved (95.9%) |

The 5% missed-fast-breathing target was not met (3/42 = 7.1%). A recount is
not a correct positive diagnosis. Range coverage is empirical on these sets,
not a guarantee for new devices, sites, children or motion conditions.

The current app requires a full-minute manual tally inside the automated range for a below-cut-off
result. It prompts a fresh full-minute manual observation after an elevated reading in infants under
2 months. [WHO young-infant chart booklet](https://www.who.int/publications/i/item/9789241516365).
The replay holds all three historical misses for review. For all three, a low integer tally could also
agree with the incorrect estimate because both counts use the same visible motion. The
[policy replay](../results/vep/review_policy.json) quantifies these scenarios without observed human tallies.

The v7 candidate improved VEP-dev but failed the pre-specified AIR regression
limit. See `RELEASE_DECISION.md`; no exploratory v7 test result is claimed.

## Known failures and use boundaries

- Motion at respiratory frequencies can produce a wrong, narrow range. The
  [motion check](../results/motion_guard/README.md) withholds rates and ranges when the estimated rhythm strongly
  matches displacement around frame margins. Motion confined to the subject can still escape this check.
- Fast, shallow breathing above 60/min on awake clinic video often yields a
  much lower rate. The current band also excludes fundamentals above 90/min.
- Crying, talking, occlusion, dim lighting, compression, low frame rate and
  unusual clothing can break the measurement. No subgroup performance by
  skin tone, sex, clothing or phone model is established.
- AIR contains sleeping infants; clinic data come from one country. The
  model is not validated for diagnosis, treatment, emergency monitoring or
  ruling out pneumonia. Fast breathing is only one part of an assessment.
- Frequent recounts can increase workload. Agreement can occur when both measurement methods follow
  the wrong movement. Interpret both counts within the full clinical assessment.
- Automated camera tests use synthetic phantoms through a virtual webcam. Reader accuracy and elapsed
  time with human operators remain unmeasured.

## Baseline, licence and attribution

EfficientPhys was re-run on 341 common clips with the authors' code. The
smaller batch and shorter schedule are documented in `BASELINE_FAIRNESS.md`.
Each method favours its own reference; there is no general SOTA claim.
MIT covers Tally code only. AIR video redistribution terms are unresolved;
no real-person video is in the public snapshot. Model parameters are
research/education artifacts, with the AIR attribution and non-commercial
restriction retained pending clarification. See `DATA_AND_LICENSES.md`.
