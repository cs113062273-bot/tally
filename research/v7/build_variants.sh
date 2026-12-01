#!/bin/sh
# Motion-analysis caches for the v7 ablation (AIR-400 + VEP-dev only; VEP-test is never analysed here).
#   v7g : global motion compensation on block displacements (gmc=1)
#   v7s : per-segment gated frame stabilisation + gmc (stab=1 gmc=1)
# On a still camera v7s equals v7g, so v7g is built only where it can differ (VEP-dev) and at 1x for AIR.
cd "$(dirname "$0")/../.."
W=${W:-6}
B="python -P research/scripts/build_analysis.py --workers $W"
$B --tag vep_v7g --src vep320 --keys results/v7/vep_dev_keys.txt --param gmc=1
$B --tag vep_v7s --src vep320 --keys results/v7/vep_dev_keys.txt --param gmc=1 --param stab=1
$B --tag v7s_s1 --param gmc=1 --param stab=1
for s in 0.6 1.5 2; do $B --tag v7s_s$s --scale $s --param gmc=1 --param stab=1; done
$B --tag v7g_s1 --param gmc=1
echo ALL-DONE
