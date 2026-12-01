#!/bin/sh
# Analyses for the rate study: time scales x two analysis bands.
cd "$(dirname "$0")/../.."
P="python -P research/scripts/build_analysis.py --workers 14"
$P --tag b15_s0.6 --scale 0.6
$P --tag b15_s1.5 --scale 1.5
$P --tag b15_s2 --scale 2
$P --tag b30_s1 --param "band=(0.12,3.0)"
$P --tag b30_s0.6 --scale 0.6 --param "band=(0.12,3.0)"
$P --tag b30_s1.5 --scale 1.5 --param "band=(0.12,3.0)"
$P --tag b30_s2 --scale 2 --param "band=(0.12,3.0)"
