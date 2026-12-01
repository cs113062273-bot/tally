#!/bin/sh
# Out-of-fold TS evaluation of v7: every clip is scored by the fold model fitted without its fold
# (results/fold_models_v7, strictly nested build). AIR-400 at 4 speeds + VEP-dev. VEP-test is NOT scored here.
# usage: [N=shards] sh scripts/eval_v7.sh   -> ../results/engine_eval_v7/{air_s*,vepdev}.csv
set -eu
cd "$(dirname "$0")/.."
N=${N:-4}
O=../results/engine_eval_v7
M="../results/fold_models_v7/models_fold{k}.json"
C=${TALLY_CACHE:-../../data/cache}
run() {  # keys out cache scale
  # Remove only this run's key lists; awk appends when a file was already opened.
  for f in "$2"_k[0-9]*.txt; do [ ! -f "$f" ] || rm "$f"; done
  awk -v n=$N -v o="$2" '{ print > (o "_k" (NR % n) ".txt") }' "$1"
  i=0
  pids=""
  while [ $i -lt $N ]; do
    npx tsx scripts/run_engine.ts "$M" "$2_k$i.txt" "$2_p$i.csv" "$3" "$4" > "$2_log$i.txt" 2>&1 &
    pids="$pids $!"
    i=$((i + 1))
  done
  failed=0
  for pid in $pids; do wait "$pid" || failed=1; done
  [ "$failed" = 0 ] || { echo "Shard failed: $2; raw outputs retained" >&2; return 1; }
  # Parsing each shard separately also repairs older outputs without a final newline.
  python -P ../research/v7/merge_engine.py --partial
}
run $O/vepdev_keys.txt $O/vepdev "$C/vep320" 1
for s in 1 0.6 1.5 2; do run $O/air_keys.txt $O/air_s$s "$C/g320" $s; done
