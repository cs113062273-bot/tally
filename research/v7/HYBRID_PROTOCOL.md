# v6/v7 motion routing and tracker ablation

## Scope

This is a development experiment prompted by a previously reported result. AIR and the Dhaka development children
have already informed model development. Keep the 195-child VEP stage-2 test outside all analyses here. The released
engine and its clinical display policy remain v6 during the experiment.

## Motion routing

Pair the archived TypeScript predictions on AIR's `(key, speed)` and Dhaka's `key`. Use the same reference and subject
folds as the original v7 comparison. At whole-clip v7 camera spread ≥0.3 px, route to v7. Otherwise route to v6.
This borrows the existing numerical threshold from v7's per-segment stabilizer, while applying it at a different time scale.
Compare both experts, their arithmetic mean, their maximum, and the routed estimate. Report paired child-cluster intervals
and the 60+/min Dhaka subgroup. The mean and maximum are point-estimate controls.

Compare the original expert intervals with a routed interval recalibrated using weighted Mondrian bins on the selected
expert's difficulty scale. Calibration excludes the evaluated fold's residuals. The archived out-of-fold models for
other folds may have fitted on the evaluated fold, so this routing calibration is exploratory, without strict nested
calibration or an external coverage guarantee. Keep branch-specific width gates (v6 0.35, v7 0.5) and the hidden-fast
threshold (0.6). Evaluate the proposed 5/min disagreement veto on below-cut-off calls, and a stricter version that also
requires the v6 rule to commit below the cut-off. This final condition ensures the candidate cannot add below-cut-off calls
relative to v6 before human review. It does not guarantee fewer false elevated estimates.

Report unconditional decision counts, newly introduced misses and false elevated estimates on Dhaka and at all three AIR
thresholds. Replay what a user would see without a tally, including the young-infant repeat prompt. Evaluate the same
archived expert-interval policies on the existing 17-subject paired AIR perturbations. Report whether routing avoids any of
the higher-shake failures. Keep the perturbed rows out of calibration and parameter selection.

Compare against the original v7 accuracy and recount criteria and the stage-2 decision targets. Additionally record whether
the candidate introduces a newly missed fast child relative to v6. A useful clinical candidate should materially increase
correct elevated estimates and limit false elevated estimates under shake. These development gates do not authorize release.

## Tracker ablation

Re-run the TypeScript engine with the same v7 fold model and only the tracker resolution changed (`params.stab` 2 → 1).
Use VEP-dev 4807 (prior cross-language tracker discrepancy), 4818 and 4980 (prior shared underestimates), 4957 (v7 improvement
control), and AIR_125_S04_024 (known AIR regression). This is a diagnostic sample chosen from known outcomes. Reproduce
the archived TypeScript output for 4807 and the AIR control at stab=2 before interpreting stab=1. Report rate, range,
camera spread and elapsed engine time. The size of this sample precludes a model selection or accuracy claim.

## Hypothesis availability

For every VEP-dev case on which both expert estimates underestimate the reference by more than 10/min,
rerun the archived TypeScript v7 fold model and inspect the hypothesis pool before ranking. Report whether a
count within ±5/min of the reference exists in the pool and, if so, its rank under the existing selector.
Check the selected estimate against its archive. Use the existing 4957 recovery as a positive control.
This separates selection failures from missing candidates within the implemented pool. The diagnostic subset
is conditioned on failure and does not estimate performance in children generally.

## Engine feasibility

Run the branch-interval policy with the v6 below-cut-off check on cached frames. Check an AIR still-camera regression,
VEP-dev 4957 (recovered by v7), and VEP-dev 4868 (new low call under the simple disagreement veto).
Reuse one motion track in v7 analysis. Defer the second estimator unless the primary call is below the cut-off.
Verify the computed motion, rate, interval and final pre-review call against the archive replay and record wall time.
This is a batch runtime proof of concept. Browser scheduling, duration and user-visible effects require separate tests.

## Check whether two tracker resolutions reject misleading elevated results

Test every correctly elevated direct display routed to v7 by the branch-interval policy on VEP-dev, and every false elevated call
at 40/min under the archived 1.5 px and 4 px AIR shake conditions. The 40/min cut-off is the lowest pediatric threshold.
For this diagnostic screen, keep an elevated call only when the full-resolution tracker estimate is also at or above
the cut-off and within 5/min of the half-resolution estimate. Rebuild the affected AIR frames from the frozen perturbation
seed and verify one perturbed stab=2 result against the archive. Measure retention and false-alert rejection separately.
Cases whose displayed warning came from v6 bypass this guard.
This screen uses selected cases and cannot establish performance after applying the guard to all independent videos.
