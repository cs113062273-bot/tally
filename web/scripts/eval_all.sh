#!/bin/sh
# Score the shipped engine on all clips at every time scale with leave-one-fold-out v5 models.
cd "$(dirname "$0")/.."
for s in 1 0.6 1.5 2; do
  for i in 0 1 2 3 4 5 6 7 8 9; do
    npx tsx scripts/run_engine.ts "../results/fold_models_v5/models_fold{k}.json" ../results/engine_eval/keys_$i.txt \
      ../results/engine_eval_v5/pred_s${s}_$i.csv - $s > ../results/engine_eval_v5/log_s${s}_$i.txt 2>&1 &
  done
  wait
done
