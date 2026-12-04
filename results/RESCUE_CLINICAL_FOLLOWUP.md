# Rescue clinical follow-up

Tally now checks for a half-rate conflict as soon as a full-minute hand tally is saved. It also aligns nearby image peaks to the hand marks on either side of a long gap. If an existing AI-only mark already covers that time, the review queue keeps the same mark and adds the local evidence. When no candidate could change the side of the age cut-off, the queue can play up to four seconds of stable-rhythm gaps first. It skips low-visibility or disturbed windows. A timing gap is marked for inspection and requires a reviewer to confirm an observed breath before it enters the tally.

## Annotated footage

The baseline for a release comparison is the full `54f9f6e` queue, including rhythm-only inspection. The earlier 12/39 AIR result used an ablation limited to image-supported proposals. Using the full previous queue gives 27/39 on those same six eligible recordings. The experiment keeps both numbers in the artifact and uses the same footage, injected timestamps and at-most-12-second budget for each queue.

The first set is the first available clip in sorted order from each of 17 AIR subjects. The second and third sets contain the next two and fourth/fifth clips per subject. The sixth and seventh clips were used after fixing the four-second rule. These recordings may share subjects with v6 training. Available clips shorter than 60 seconds are recorded for the diagnostic protocol and fail the actual product's full-minute Event Rescue requirement. In every group, the analysis publishes coverage over all roster clips and both manual-only and shared omission counts. [AIR dataset and annotation method](https://openaccess.thecvf.com/content/WACV2026/html/Song_Overcoming_Small_Data_Limitations_in_Video-Based_Infant_Respiration_Estimation_WACV_2026_paper.html) · [Per-clip replay](rescue_air_followup.json)

The historical image-supported method missed 27 timestamps. In the deterministic diagnosis, 20 had a nearby rhythm candidate without enough independent image or visibility evidence, four had coverage in a suggested window beyond the first 12 seconds, two showed irregular local timing, and one lacked a distinct enlarged manual gap. These are observable failure signatures for the ablation. The same script records whether each timestamp is covered by the new queue.

| AIR sample | Diagnostic eligible / all | Shared omissions, previous → updated | Manual-only omissions, previous → updated |
| --- | ---: | ---: | ---: |
| First clips | 6/17 | 27 → 31 / 39 | 25 → 31 / 39 |
| Next two clips | 12/34 | 43 → 51 / 79 | 46 → 54 / 79 |
| Fourth and fifth clips | 11/34 | 33 → 38 / 74 | 31 → 41 / 74 |
| Sixth and seventh clips, fixed queue | 14/34 | 47 → 59 / 95 | 51 → 69 / 95 |
| All clips | 43/119 | 150 → 179 / 287 | 153 → 195 / 287 |

The full-minute product rules admit 39/119 recordings, or 39/106 among full-length clips. The updated queue found 179/263 shared omissions among eligible full-minute recordings and 179/727 when all roster clips contribute to the denominator. On the frozen clips the paired subject bootstrap interval for the conditional change was +1.6 to +24.5 percentage points. Local phase alone found 153/287 shared omissions. Adding the bounded rhythm preview increased the result to 179/287. Unconditionally putting rhythm gaps first found 232/287 in an exploratory analysis. The release preserves the age-threshold priority and uses the bounded route. There were zero extra promoted rhythm or visually supported suggestions on the 43 clean hand-tally controls.

## Half-rate and the decision actually shown

The replay invokes `assessmentState` and `rescueOutcome`, including the original safety rules. A scripted operator can only make reference-guided edits from footage in the review budget. The expected-repeat criterion uses the wrong threshold side, a residual error greater than two breaths, a disagreement across the age threshold, or the existing requirement to reobserve an apparently low estimate from the same recording. An incomplete or recount state stays separate from a repeat. The categories measure the behavior of the software under a scripted replay. [Policy code](../web/scripts/rescue_policy_replay.ts) · [Policy and counts](rescue_safety_policy.json)

| Historical 150 synthetic trials after a 12-second review | Count |
| --- | ---: |
| Correct completion | 30 |
| Wrong completion | 0 |
| Appropriate new observation | 84 |
| Potentially unnecessary new observation | 6 |
| Pending or needs a recount | 30 |

All 12 residual wrong-side point counts led to a new observation under the full policy. On these historical trials the full queue still found 691/1,074 errors. On the four separately generated videos it found 1,223/1,968 versus 1,208/1,968 in the previous queue. The half-rate reason can now appear before opening the Rescue tab and after a saved full-minute camera tally.

## Faster-motion candidates

The native-video study fits the prior logistic ranking procedure on the same 41 Dhaka development children. It then applies the frozen model to native frames from the other two VEP sites. The screen looks for a high candidate at least 10/min above v6 and seeks support in two separate 10-second clips. Within each clip, it checks agreement of regional signals and rejects dominant motion at the frame edge. The existing duration and visibility/motion requirements remain in force. The browser-oriented alternative measures comparable persistent regional support from the exact v6 frontend. Both are evaluated over all 195 replayed recordings.

The other sites are disjoint from the 41 classifier-fit children. They have already been used for earlier VEP evaluation. The clip reference can check rate agreement and whether a prompt was issued on a below-threshold recording. It cannot tell whether a particular 10-second interval contains genuine faster breaths. An alert here is a suggested inspection, distinct from the clinical readout and from observed reader performance.

The 195 recordings contained 42 above-threshold references and 153 below. Twelve of the 42 were below the cut-off in the v6 point estimate and passed the duration and frame-quality checks for a possible review prompt. The native ranker alone selected a competing high candidate in 10 of those 12 and in 2/153 below-threshold recordings. Five of those ten selected rates were within 5/min of the clip reference. Requiring localized multichannel support retained 2/12 opportunities and 0/153 below-threshold prompts. One retained candidate was within 5/min. The two retained examples identify inspectable 10-second intervals, with no event annotations to verify their timing. [Native candidate results](fast_review_native.json)

| Regional browser screen | VEP targeted misses prompted | VEP below-threshold prompts | Other Dhaka children targeted misses prompted | Other Dhaka children below-threshold prompts |
| --- | ---: | ---: | ---: | ---: |
| Two matching windows | 8/12 | 7/153 | 3/5 | 3/81 |
| Three windows, 5/min above the cut-off and 16/min above v6 | 5/12 | 0/153 | 1/5 | 0/81 |

The stricter rule was chosen after examining the two-site replay. Its subsequent check used the 96 Dhaka children outside the original 41-child model screen. This retrospectively selected subset contains 15 age-threshold positives and excludes reference rates of 60/min or more. One of the five suitable underestimates was flagged. With that limited confirmed yield and no localized clinical event labels, both candidate screens remain research outputs. The deployed estimate and calibrated interval continue to use v6. [Browser replay](fast_review_browser.json) · [Separate Dhaka confirmation](fast_review_dhaka_confirmation.json)

## Reproduction

Run the Python commands from the repository root and the Node commands from `web/`. Paths named `scratch` stay local. The renderer and AIR/VEP caches have the same requirements as [the previous evaluation](RESCUE_UPGRADE.md).

```text
python -P research/scripts/eval_rescue_sequences.py air-signals scratch/air
python -P research/scripts/eval_rescue_sequences.py air-signals scratch/air-45 --skip-per-subject 3 --clips-per-subject 2
python -P research/scripts/eval_rescue_sequences.py air-signals scratch/air-67 --skip-per-subject 5 --clips-per-subject 2
npx --no-install tsx scripts/eval_air_rescue.ts ../scratch/air/signals.json ../results/rescue_air_followup.json ../scratch/air-45/signals.json ../scratch/air-67/signals.json
python -P research/scripts/make_rescue_holdout.py scratch/rescue
npx --no-install tsx scripts/eval_rescue.ts - ../scratch/rescue/trials.json ../scratch/rescue/fixtures.json
python -P research/scripts/summarize_rescue_policy.py scratch/rescue/trials.json results/rescue_safety_policy.json
python -P research/scripts/eval_release.py ../data/cache/vep320 scratch/vep
python research/scripts/eval_fast_review.py scratch/vep
npx --no-install tsx scripts/eval_fast_review_windows.ts ../scratch/vep ../../data/cache/ana_vep_base ../results/fast_review_browser.json ../../data/cache/vep320
python -P research/scripts/prepare_fast_review_confirmation.py scratch/dhaka-confirm
npx --no-install tsx scripts/eval_fast_review_windows.ts ../scratch/dhaka-confirm ../../data/cache/ana_vep_base ../results/fast_review_dhaka_confirmation.json ../../data/cache/vep320
```

The previously waived human pilot remains unmeasured. Timing injection, a scripted oracle and desktop browser tests address different questions from whether operators count better. [Reader protocol](../docs/READER_PILOT.md)
