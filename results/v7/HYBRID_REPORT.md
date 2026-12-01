# Motion-routed v6/v7 development study

The guarded hybrid preserves AIR accuracy and identifies more fast breathing in Dhaka development videos. The batch
prototype reuses the motion track and runs the second expert only when it needs to verify a below-cut-off result.
The released clinical interface continues to use v6. The hybrid still makes false elevated calls on motion-corrupted inputs
and has yet to be evaluated on an independent pediatric cohort.

## Point estimates

Pooled MAE in breaths/min. AIR uses the same 395 clips from 17 infants at each speed. VEP-dev uses 137 children at the
Dhaka site, of whom 25 have reference rates ≥60/min. The pairing uses the archived TypeScript results. Routing chooses v7
when whole-clip camera spread reaches 0.3 px. It chooses v7 on 21 AIR 1× clips and 114 VEP-dev clips.

| Strategy | AIR 1× | AIR all speeds | VEP-dev | VEP-dev ≥60/min |
|---|---:|---:|---:|---:|
| v6 | 1.467 | 2.724 | 9.313 | 27.909 |
| v7 | 1.779 | 2.926 | 5.631 | 15.317 |
| Mean | 1.456 | 2.704 | 6.856 | 20.894 |
| Maximum | 1.609 | 2.803 | 5.087 | 13.632 |
| Motion routing | 1.443 | 2.704 | 6.007 | 16.568 |
| Better expert per clip with access to the reference | 1.157 | 2.096 | 4.804 | 13.408 |

Routing minus v6 is −3.31 breaths/min on VEP-dev (paired 95% child-bootstrap CI −5.49 to −1.41). The AIR 1×
difference is −0.025 (−0.123 to 0.027), within the original 0.3 regression limit. The high-rate subgroup improves by
11.34 (−21.62 to −2.62) and remains above the 10/min target. Even the reference-informed expert selector reaches
13.41 in that subgroup, so further gains require estimates from outside the two existing point predictions.

## Decisions and workload

The v6 baseline below uses the cross-fitted development intervals in `compare_ts.py`. Applying the separately frozen
v6 clinic intervals to Dhaka yields 90/137 recounts. The cross-fitted denominator for this paired comparison is 86/137.
The 5/min veto blocks low calls when the expert rates differ by more than 5 or the alternate rule says fast.
The stricter rule additionally requires the v6 rule to call below the cut-off. The last two columns apply the app's
age and manual-verification rules with no manual tally.

| Policy | Correct fast before review (of 42) | Missed before review (of 42) | Recount before review (of 137) | Correct elevated displays with no tally | False elevated displays with no tally |
|---|---:|---:|---:|---:|---:|
| v6 | 4 | 1 | 86 | 4 | 1 |
| v7 | 19 | 3 | 59 | 17 | 0 |
| Motion routing | 19 | 3 | 61 | 17 | 0 |
| Routing + 5/min veto | 19 | 2 | 64 | 17 | 0 |
| Routing + veto + v6 below-cut-off check | **19** | **1** | **80** | **17** | **0** |

The stricter rule introduces zero new below-cut-off misses in the development replay. It retains the original
accuracy and recount limits and clears the stage-2 development decision gates. At the AIR 50/min threshold, where v6
missed 6/106, the guarded hybrid misses 5/106. It produces one additional false elevated estimate at each simulated AIR
cut-off (40, 50 and 60/min). The age rule for infants under two months reduces 19 v7 research positives to 17 elevated
displays. The guarded hybrid leaves 120/137 unresolved without a tally, compared with 132/137 for v6. These figures
describe classifications. Operator time and reader performance remain unmeasured.

Retaining the branch intervals gives 90.5% empirical VEP-dev coverage overall and 84.0% at ≥60/min. Recalibrating the
routed error with the selected branch's difficulty scale gives 87.6% overall and brings the guarded research recount count
from 80 to 79, with the same fast and missed counts. The results favor retaining branch intervals for further testing.
Both calibrations require an independent evaluation of coverage.

## What limits further improvement

On all 17 subjects under each of the three simulated shake conditions, the hybrid chooses v7. At 1.5 px and 4 px shake,
5/14 width-accepted results in each condition still miss the reference by more than 10/min. Each condition produces four
false elevated calls at the 40/min threshold. The low-value guard preserves these positive errors. At the low-motion
AIR probe `AIR_125_S04_024`, the reference is 28.17/min and the routed v6 estimate is 47.39/min, which triggers an
elevated call at the simulated 40/min cut-off.

In 14 Dhaka cases, both point estimates are more than 10/min below the reference. Nine are fast by the age cut-off.
Re-running the actual TypeScript v7 candidate generator found a candidate within ±5/min in 7/14 cases. The closest
candidates in those seven rank second through fifth. For example, case 4868 has reference 51.5/min, selected 22.22/min,
and a second-ranked candidate of 53.03/min. The other seven lack a candidate within the tolerance. The availability
diagnostic identifies both ranking and candidate-generation failures in this selected sample.

Changing only tracker resolution in TypeScript raises case 4807 from 11.83 to 85.40/min, against 78.5/min by expert count.
It leaves case 4818 near 25.6/min (reference 80.5), case 4980 near 24.9/min (reference 96.5), and the AIR control near
51.54/min. The improvement in case 4807 is a front-end effect in the deployed language, with unchanged fold weights.

Requiring both tracker resolutions to support an elevated estimate removed 1 of 8 known false alerts under 1.5 px and
4 px simulated shake. It also removed 2 of 15 correct direct VEP-dev alerts routed to v7. Two other correct VEP-dev
alerts came from v6 and bypassed the check. The dual-resolution guard was rejected because it retained most shake
errors while suppressing correct detections. [Paired resolution check](hybrid_resolution_guard.json).

## TypeScript prototype

The real batch runner verified the measured camera spread, the selected expert's rate and interval, and the final call
against the archive replay. For a below-cut-off call, it verifies the second expert's rate and interval too. The three
cases took 8.47, 15.26 and 22.35 seconds on this desktop, excluding file decoding and browser scheduling. Case 4868
required both experts and became a recount. Cases 4957 and AIR_125_S04_024 each ran only one expert after tracking.
[Runtime results](hybrid_runtime_probe.json).

## Evidence still needed

An independent cohort needs minute-long pediatric video and a time-matched respiratory reference. Two leads have
different inputs. Cambridge's neonatal archive releases derived RGB-D signals and physiological references. The
AGH archive provides optical-flow signals and respiratory belt references from adults. Neither archive description
provides the video inputs needed for this full-engine pediatric test. [Cambridge repository](https://www.repository.cam.ac.uk/items/de013e65-ef70-42f9-9602-c04510220f76) · [AGH dataset](https://doi.org/10.58032/AGH/EGVPXQ).

CARDION's competition submission reports a distinct held-out cohort of 12 subjects for its contactless heart-rate
evaluation. Its holdout and reproducibility provide a useful evidence comparison. Tally's motion-routing results
come from development data, and the two applications measure different vital signs. [CARDION evaluation](https://devpost.com/software/cardion-contactless-heart-rate-measured-honestly).

## Reproduction

From the repository root, run the commands below. The raw-frame checks use local `g320` and `vep320` caches and
the public fold models. Set `TALLY_CACHE` to an absolute cache root when needed.

```sh
python -P research/v7/eval_hybrid.py
python -P research/v7/probe_tracker.py
python -P research/v7/probe_resolution_guard.py
cd web
node node_modules/tsx/dist/cli.mjs scripts/inspect_hybrid_hypotheses.ts
node node_modules/tsx/dist/cli.mjs scripts/probe_motion_routing.ts
```

[Protocol](../../research/v7/HYBRID_PROTOCOL.md) · [Paired replay and stress results](hybrid_eval.json) ·
[Tracker ablation](tracker_probe.json) · [Raw-frame hypothesis diagnostic](hybrid_hypothesis_probe.json).
