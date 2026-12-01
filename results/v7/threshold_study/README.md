# Which breathing waveform is worth trusting?

The expanded pool contains a rate within 5 breaths/min of the expert reference in 130 of 137 Dhaka development clips rebuilt from frames. The pairwise ranker without motion features selected a rate in that tolerance in 111 clips. Nineteen clips still had a usable candidate that it missed. The fixed camera route selected 109 within tolerance after accounting for the still-camera AIR trade-off. The 195-child VEP test set remained outside this study.

## Rate estimates and decisions

All pediatric counts below use the existing age cut-offs. An automatic elevation under two months leads to a repeat count. The direct-display column excludes those cases and includes every expert-fast child in the denominator. A below-cut-off app result still requires an independent manual tally.

| Development configuration | Dhaka MAE | Dhaka MAE at ≥60/min | Empirical 90% coverage | Direct correct elevations | False direct elevations | Unresolved without a tally |
|---|---:|---:|---:|---:|---:|---:|
| Historical v6 reference | 9.31 | 27.91 |  | 4/42 | 1/95 | 132/137 |
| Previous guarded hybrid | 6.01 | 16.57 | 90.5% | 17/42 | 0/95 | 120/137 |
| Separate rate and clinical heads, symmetric interval | 4.53 | 11.68 | 92.0% | 21/42 | 0/95 | 116/137 |
| Same heads, credibility-scaled interval | 4.53 | 11.68 | 89.1% | 21/42 | 0/95 | 116/137 |
| Same heads, signed interval | 4.53 | 11.68 | 91.2% | 20/42 | 0/95 | 117/137 |

The first separate-head row uses `no_motion/symmetric_routed` with `background_confirmed` in the CSV. The paired child bootstrap difference against v6 is −4.78/min (95% interval −7.06 to −2.73). Its clinical research call had zero below-cut-off misses before manual review. These figures come from the original 137 development children. Independent clinical performance and safety under periodic camera motion remain open.

The cached AIR comparison for this configuration gives 1.478/min at 1× and 2.770/min across four speeds, versus 1.467 and 2.724 for the archived v6. AIR uses frozen v7 block weights and TypeScript estimation on archived signal arrays. All 137 Dhaka clips were analysed end to end from saved image frames, and the unchanged v7 front end reproduced its archived estimates to within (8×10^{-15})/min. AIR cache agreement does not satisfy the raw-frame release test on all four speeds.

The fixed independent split trains the block model on AIR folds 0 and 1, trains the two heads on folds 2 and 3, calibrates on fold 4 and evaluates fold 5. Its routed scaled version gives 4.51/min and 4/6 correct direct elevations among 22 Dhaka children, with 0/16 false elevations. The AIR 1× MAE in the same split is 2.60/min on 45 clips. This is a smaller, label-disjoint check. The main frozen-block experiment excludes each clip's fold from its own block and head fitting, but the other folds' frozen block models can share label ancestry with its evaluation fold. The frozen-block results remain exploratory.

### The earlier nine-case net loss

The previous 17→8 regression consisted of ten losses and one gain. For every lost child the newer point estimate remained above the cut-off. Swapping in the newer point estimates while keeping the old widths retained all ten. Swapping in the new widths with the old rates lost all ten. Threshold-crossing intervals and the admission-width gate accounted for the losses. The hidden-fast check only applies to possible below-cut-off decisions.

### The difficult clips

| VEP-dev case | Expert reference | Nearest rate in original extended pool | Nearest with the band widened to 1.85 Hz |
|---|---:|---:|---:|
| 4703 | 74.0 | 47.45 | 82.35 |
| 4807 | 78.5 | 84.22 | 87.41 |
| 4980 | 96.5 | 47.97 | 65.74 |
| 4818 | 80.5 | 79.94 | 79.96 |

The original 1.5 Hz limit prevents a spectral centre at 96.5/min in case 4980. Extending it past the reference still yielded a maximum candidate of 65.74/min. The bandwidth alone therefore cannot explain the miss. For 4818 the 79.94/min candidate exists, ranks tenth in the motion-aware point ranker, and receives 0.401 waveform credibility. The independent threshold head sees maximum fast-candidate credibility of 0.893 at 60/min, while the old consensus score is 0.040. Competing slow candidates still make the result a recount.

## Periodic motion

The first screen used eight AIR subjects, six fixed disturbances and a paired clean clip per subject. With a 50/min cut-off, the original v7 raised eight false alerts under periodic zoom. The fixed background veto reduced that count to three. Combining the veto with candidate confirmation retained 21 correct direct elevations in Dhaka. On the first motion screen it cut 1.42 Hz translation false alerts from six to two, zoom from eight to three, and localized motion from eight to five. Rate error often remained high after changing the confidence rule.

The second screen used eight different subjects from the first screen and different perturbation frequencies. This table keeps the 50/min cut-off. The last two columns use the same ranker and clinical decision policy. The residual regression was explored after observing the geometric registration result on this set.

| Disturbance | Frozen v7 false alerts | Background-confirmed false alerts | Background-confirmed with peripheral regression | MAE before → after regression |
|---|---:|---:|---:|---:|
| Translation, 0.61 Hz | 0/8 | 0/8 | 7/8 | 15.56 → 47.51 |
| Translation, 1.24 Hz | 7/8 | 7/8 | 6/8 | 49.78 → 41.01 |
| Rotation, 1.02 Hz | 8/8 | 5/8 | 1/8 | 36.65 → 29.95 |
| Zoom, 1.18 Hz | 8/8 | 3/8 | 4/8 | 46.21 → 35.19 |
| Local motion, 1.12 Hz | 8/8 | 3/8 | 4/8 | 42.47 → 31.63 |

Corner-based geometric registration passed the controlled synthetic recovery check. On the benchmark it registered seven of eight zoom cases and still selected the camera frequency in all eight. Peripheral regression removed that frequency from five of eight zoom selections, while several newly selected rates still exceeded the clinical cut-off. Most importantly, it promoted alternative false fast rhythms after removing a slower disturbance. The useful next measurement is whether the remaining waveform retains independent respiratory support after nuisance subtraction. The earlier release criteria and these failures keep the public model at v6.

## Reproduce

- [Protocol and data partitions](../../../research/v7/THRESHOLD_PROTOCOL.md)
- Frozen models study [result summary](frozen_summary.json), [predictions](frozen_predictions.csv), [candidate scores and ranks](frozen_candidates.csv), [calibration](frozen_calibration.csv), and [the earlier hybrid counterfactual](previous_hybrid_regression.csv)
- Independent split [summary](independent_summary.json), [predictions](independent_predictions.csv), [candidate scores](independent_candidates.csv), and [calibration](independent_calibration.csv)
- Second motion screen [summary](confirmation_summary.json), [predictions](confirmation_predictions.csv), and [candidate scores](confirmation_candidates.csv)

Run `python -P research/v7/verify_threshold_tables.py` from the repository root to recompute the main measures without downloading videos. Add `--prefix independent` for the disjoint split. The tables use study IDs and omit source filenames, exact ages and image data. Age cut-offs and the under-two-month flag remain available to reproduce the direct-display policy.

To rebuild predictions, set up the research environment, AIR-400 and Dhaka frame caches described in the repository. Run `python -P research/v7/threshold_inputs.py` once for each of `cached`, `clinic`, `stress`, `diagnostic` and `independent`. Each scope can resume its output shards. Then run `python -P research/v7/threshold_study.py --frame-ablation` and `python -P research/v7/threshold_study.py --independent`. Use the input scopes `confirm`, `peripheral`, and `residual` and then run `python -P research/v7/threshold_confirmation.py` for the second motion screen. The earlier hybrid counterfactual also uses outputs from `research/v7/ranker_ablation.py`. The raw videos and working caches stay local.
