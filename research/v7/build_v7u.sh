#!/bin/sh
# v7u caches: per-segment gated stabilisation + GMC gated to the same moving-camera segments (core.segment_signals).
# On a still camera this equals the v6 analysis. AIR-400 (4 speeds) + VEP-dev only; VEP-test is never analysed here.
cd "$(dirname "$0")/../.."
W=${W:-4}
B="python -P research/scripts/build_analysis.py --workers $W"
$B --tag vep_v7u --src vep320 --keys results/v7/vep_dev_keys.txt --param gmc=1 --param stab=1
for s in 1 0.6 1.5 2; do $B --tag v7u_s$s --scale $s --param gmc=1 --param stab=1; done
echo ALL-DONE
