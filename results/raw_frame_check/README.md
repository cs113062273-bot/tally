# Raw-frame check of the disjoint research split

This run rebuilds the complete fixed evaluation split directly from decoded video frames. The split contains
22 Dhaka development children and 45 AIR clips at four speeds, for 202 frame-analysis runs. AIR folds 0 and 1
fit the block model, folds 2 and 3 fit the two candidate heads, fold 4 calibrates the outputs, and fold 5 supplies
the evaluation. The TypeScript engine ran the frame analysis and both frozen heads. It used the symmetric
intervals and the fixed camera routing rule from the [previous threshold study](../v7/threshold_study/README.md).

| Fixed split | Archived v6 | Raw-frame candidate | Raw-frame routed candidate |
|---|---:|---:|---:|
| AIR 1× MAE, 45 clips | 2.602 | 7.759 | 2.602 |
| AIR all-speed MAE, 180 clip-speeds | 3.948 | 5.754 | 3.946 |
| Dhaka MAE, 22 children | 5.055 | 3.556 | 4.543 |
| Correct direct elevations, Dhaka | 2/6 | 4/6 | 4/6 |
| False direct elevations, Dhaka | 0/16 | 0/16 | 0/16 |

The directed motion route preserves native-speed AIR performance in this split. Its paired Dhaka MAE difference
is −0.51/min with a 95% percentile interval of −3.96 to +3.09/min. The smaller clinic result is too imprecise to
establish the paired improvement required for model release. The plain candidate also has large AIR regressions.
This reevaluation covers the disjoint split. The wider AIR comparison in the preceding study used cached signals.
The 195-child holdout remained reserved.

[Per-clip predictions](independent_raw.csv) and [aggregate results](independent_raw.json) use the existing study aliases.
For the raw check, prepare the ordinary threshold study dependencies, fitted heads and frame caches. From the repo
root run `python -P research/v7/threshold_inputs.py independent_raw` then
`python -P research/v7/raw_candidate_eval.py independent_raw`.
