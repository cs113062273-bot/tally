# Official baseline re-run: what was matched and what was not

Baseline: EfficientPhys with Farneback optical flow on the YOLOv8 body region. This is the AIR-400 paper's strongest
published body configuration. It was run with the authors' code (github.com/michaelwwan/air-400, MIT) on the same
six subject-disjoint folds Tally uses (the published folds pinned with `TALLY_FOLDS`, seed 100).

## Matched to the official configuration
- Model, loss (`psd_mse`), frame depth 10, dropout 0.2, learning rate 1e-3.
- Preprocessing: 320x180 downsample, dynamic body detection every 10 frames (YOLOv8m, confidence 0.25), Farneback
  flow, 96x96 training input, 180-frame chunks, standardised inputs, diff-normalised labels.
- Cross-validation mode `train-test`. For each test fold, the trainer holds out a random subset of the *training*
  subjects as validation and keeps the epoch with the lowest validation loss. The test fold is never used for model
  selection, in the official runs or in ours.
- Evaluation: FFT rate with the official post-processing, scored against the same reference (60 / mean inter-breath
  interval of the annotations) by `research/scripts/score_baselines.py`.

## Not matched (local compute: one RTX 3060 Laptop GPU, 6 GB)
| Setting | Official | Ours | Why |
|---|---|---|---|
| Training batch size | 4 | 1 | Batch 4 runs out of the 6 GB of GPU memory |
| Epochs | 15 | 5 | 15 epochs x 6 folds did not fit the time budget. In the completed folds the best validation epoch was 0-2, so selection stopped well before the cap |
| Inference batch size | 8 | 1 | Memory. Results do not depend on it |
| Validation subset | one random draw per fold | one random draw per fold, but a fold resumed after a crash draws again | The trainer uses Python's global RNG |
| Data | 18 subjects at publication | 17 (S08's YouTube source is private) | The subject is dropped from its pinned fold |

Two code patches were needed to run on this machine, and neither changes the model: the sampling rate arrives as a
tensor in `post_processor.py` (cast to float), and `TALLY_RESUME` skips training for a fold whose best checkpoint
already exists. A checkpoint from a run that crashed mid-fold is moved aside so that the fold retrains in full.

## How to read the comparison
- The smaller batch and shorter schedule change the optimisation and can affect performance in either direction. A Tally win over *our* re-run is not
  proof that Tally beats the published model. Tally is therefore compared with the **published per-fold numbers**
  (`results/baselines_published.json`) as well as with our re-run, and the gap to each is reported.
- Fold-level MAE against the **reference dumped by the authors' loader**, re-run vs published: [1.98, 5.74, 3.64, 2.98, 6.66, 3.18]
  vs [1.99, 7.23, 3.12, 1.34, 5.60, 6.05]; fold average 4.03 vs 4.22. The re-run reproduces the published model on
  average, though individual folds differ by up to 2.9 breaths/min (different validation draws, batch size, schedule).
- Coverage: 341 of Tally's 395 clips. S08 is private, and the official preprocessing drops some short or
  undetected clips. Paired statistics use only these 341 clips.
- Result depends on the reference (`results/baselines.json`, child-level cluster bootstrap):
  annotated breaths in Tally's analysed minute (primary, `ref_win`): Tally 1.2623 vs EfficientPhys 5.7732,
  difference -4.5109 [-7.8416, -1.8777],
  Wilcoxon p = 0.003; official FFT-of-label-wave reference Tally 5.81 vs EfficientPhys 4.20, difference +1.62
  [-0.64, +4.56], not significant. Tally is trained to count breaths, EfficientPhys to fit the FFT label, so each
  does better on its own reference. Neither result is a general claim.
- Tally does not claim to beat the state of the art in general. The claim is limited to this benchmark, these folds
  and this reference definition.

## Distinct reference columns

`results/baselines.json` retains all three scoring definitions. The earlier 1.25 Tally headline used
`gt_ann` (whole-clip annotations, Tally 1.25196 / EfficientPhys 5.76678), whereas the analysed-window primary
`ref_win` is 1.26228 / 5.77315. Both round to the same broad conclusion, but the final primary table uses **1.26**.

The official pipeline's dumped `effphys_ref` also differs from the locally reconstructed `gt_fft`
(mean absolute difference 0.616/min on the 341 common clips, largely due to sampling/window handling).
The 4.03 fold average above scores EfficientPhys against its **own dumped reference**, for comparison with the
published 4.22. The paired common-reference comparison instead uses `gt_fft` for **both** methods:
EfficientPhys pooled MAE 4.1965, fold-average 4.1368; Tally pooled MAE 5.8120. Do not mix those fold averages.
