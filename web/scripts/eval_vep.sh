#!/bin/sh
# External validation: score the shipped engine (src/engine/models.json, frozen rule) on every VEP clip.
# usage: [KEYS=keys.txt] [OUT=dir] sh scripts/eval_vep.sh [shards]   -> $OUT/engine.csv (default ../results/vep)
cd "$(dirname "$0")/.."
N=${1:-6}
OUT=${OUT:-../results/vep}
CACHE="${TALLY_CACHE:-../../data/cache}/vep320"
KEYS=${KEYS:-"${TALLY_DATA:-../../data}/vep/keys.txt"}
mkdir -p $OUT
awk -v n=$N -v o=$OUT '{ print > (o "/keys_" (NR % n) ".txt") }' "$KEYS"
i=0
while [ $i -lt $N ]; do
  npx tsx scripts/run_engine.ts src/engine/models.json $OUT/keys_$i.txt $OUT/pred_$i.csv "$CACHE" 1 > $OUT/log_$i.txt 2>&1 &
  i=$((i + 1))
done
wait
head -1 $OUT/pred_0.csv > $OUT/engine.csv
for f in $OUT/pred_*.csv; do tail -n +2 "$f" >> $OUT/engine.csv; echo >> $OUT/engine.csv; done
sed -i '/^$/d' $OUT/engine.csv
wc -l $OUT/engine.csv
