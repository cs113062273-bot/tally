# Ranker, waveform and deformation ablation

Use AIR's published subject folds and the 137 Dhaka development children. Use cached v7 motion analysis and deterministic
label-free pooled prominence for block weights in the matched ablation. This isolates the proposed changes from the
published v7 block learner and permits one feature pass without exposing evaluated children to feature training.
Use only the original two expert rates and model cards for historical comparison. The Zakiganj test is outside this
experiment.

## Fixed comparisons

1. Global Top-32 outputs and legacy pairwise subtraction, with the v7 binary center-frequency hit labels.
2. Add clip context to pairwise differences. Remove relative features from the difference block because they are redundant.
3. Add both candidate vectors, including each candidate's within-clip relative features, to the context representation.
4. On identical global candidates, replace the binary labels with ordered continuous absolute errors on the emitted rate.
5. Add clinical costs of 15 breaths/min for falling below an age cut-off on a fast child, and 10 for a false elevated rate.
   The cost terms apply to the clinic rows. No absolute reference or age is supplied as a runtime feature.
6. Compare independent global and local waveforms at the existing frequency centers, using the full continuous ranker.
7. Add flow-divergence waveform candidates. Compare their raw candidate coverage as well as top-ranked recovery.
   Compare the full candidate pool under continuous and clinical costs.

For each outer fold, exclude it and its next fold (modulo six) from ranker fitting. Use the next fold only to calibrate
a simple 90% absolute-error interval in the historical predicted-rate bins. Use pooled calibration if a bin has fewer
than five observations. Apply the same interval-width and hidden-fast thresholds for development decision comparisons.
These are development-fold estimates. Use the original regression and safety targets to judge advancement, with explicit
maximum error and coverage denominators.

## Motion measurements

Take centered spatial derivatives of adjacent horizontal and vertical optical-flow signals before normalizing individual
regions. Equal translation cancels analytically. Generate candidate frequencies from a whole-grid spectrum and four
regional spectra. Fuse the local divergence signals with the largest concentration near each peak. Measure the seven
previously missing v7 cases with the frozen TypeScript block model, including which source contributed a recovered rate.
Use the existing frozen 17-child stress subset and perturbation seeds at 1.5 and 4 px for the matched Python ablation.
Track error above 10/min among width-accepted estimates and false elevated calls for every clip. Neither a mathematical
translation check nor synthetic shake is clinical validation.
