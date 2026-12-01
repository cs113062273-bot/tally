# Paired TypeScript capture stress study

17 clips, one per AIR subject, all nine conditions, both frozen version rules (306 predictions).
The clip-ID subset was fixed without looking at errors. Synthetic perturbations of real frames;
this is not a prospective clinical validation or a full 395-clip robustness evaluation.

Recount below means the interval-width gate, before age-specific threshold/hidden-fast checks.
Accepted MAE is conditional on passing that gate; compare its acceptance denominator too.

| Condition | MAE v6 / v7 | Within ±2 v6 / v7 | Coverage90 v6 / v7 | Gate recount v6 / v7 | Accepted MAE (n), v6 / v7 |
|---|---|---|---|---|---|
| clean | 2.37 / 2.29 | 70.6% / 64.7% | 100.0% / 100.0% | 70.6% / 23.5% | 0.88 (5) / 1.35 (13) |
| dark0.25 | 4.93 / 2.79 | 58.8% / 70.6% | 100.0% / 100.0% | 88.2% / 47.1% | 0.30 (2) / 0.69 (9) |
| dark0.1 | 6.13 / 7.40 | 52.9% / 52.9% | 82.4% / 94.1% | 82.4% / 58.8% | 4.55 (3) / 4.62 (7) |
| dark0.04 | 11.34 / 10.60 | 58.8% / 47.1% | 70.6% / 88.2% | 70.6% / 70.6% | 26.45 (5) / 11.71 (5) |
| noise3 | 3.41 / 2.82 | 70.6% / 70.6% | 100.0% / 100.0% | 76.5% / 29.4% | 0.44 (4) / 1.21 (12) |
| noise8 | 5.49 / 6.34 | 58.8% / 64.7% | 88.2% / 94.1% | 88.2% / 58.8% | 0.75 (2) / 5.31 (7) |
| shake0.5 | 32.46 / 4.29 | 5.9% / 58.8% | 52.9% / 94.1% | 52.9% / 35.3% | 55.47 (8) / 2.99 (11) |
| shake1.5 | 41.43 / 13.75 | 0.0% / 52.9% | 29.4% / 70.6% | 29.4% / 17.6% | 52.23 (12) / 15.55 (14) |
| shake4 | 40.54 / 13.77 | 0.0% / 52.9% | 23.5% / 70.6% | 35.3% / 17.6% | 53.11 (11) / 16.53 (14) |

## Accepted large errors

| Condition | v6 accepted error >10/min | v7 accepted error >10/min |
|---|---|---|
| clean | 0 / 5 | 0 / 13 |
| dark0.25 | 0 / 2 | 0 / 9 |
| dark0.1 | 1 / 3 | 1 / 7 |
| dark0.04 | 4 / 5 | 2 / 5 |
| noise3 | 0 / 4 | 0 / 12 |
| noise8 | 0 / 2 | 1 / 7 |
| shake0.5 | 8 / 8 | 1 / 11 |
| shake1.5 | 12 / 12 | 5 / 14 |
| shake4 | 11 / 11 | 5 / 14 |

Paired bootstrap intervals are in `summary.json`. They are descriptive, with no multiplicity correction.
The retained release remains v6 because v7 failed its independent, pre-specified acceptance criterion.
A synthetic improvement is not grounds for changing that criterion. Both versions can make large errors.
