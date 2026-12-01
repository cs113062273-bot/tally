# Preserving context, local waves and deformation in the ranker

Training and inference now support contextual and full pairwise features, ordered rate error and clinical costs.
The extended candidate pool carries the wave, peaks and emitted rate of each global, local or deformation proposal.
The released interface uses v6. The evaluated new rankers still trade away either AIR accuracy, correct
direct alerts or robustness to shake.

## Matched ablation

AIR's 17 infants and Dhaka's 137 children retain their original subject folds. For every evaluated fold, a different
fold is reserved for interval calibration. All rows were generated from the same cached signals and fixed, label-free
pooled-prominence weights. This comparison isolates the ranker and candidate sources. The archived v7 block model
has a separate evaluation and is used only for the raw TypeScript candidate-availability check below.

All MAEs are pooled in breaths/min. Recall@1 counts selected rates within ±5/min of the reference.

| Representation, objective and candidate pool | AIR 1× MAE | Dhaka MAE | Dhaka ≥60/min MAE | Dhaka Recall@1 | Dhaka candidate coverage |
|---|---:|---:|---:|---:|---:|
| Delta, binary, global | 3.045 | 6.853 | 17.534 | 76.6% | 88.3% |
| Delta plus context, binary, global | 2.636 | 7.234 | 19.963 | 75.9% | 88.3% |
| Full pair, binary, global | 3.032 | 7.402 | 20.591 | 75.2% | 88.3% |
| Full pair, absolute error, global | 2.756 | **5.140** | 13.320 | **80.3%** | 88.3% |
| Full pair, clinical cost, global | 2.739 | 5.639 | 13.397 | 77.4% | 88.3% |
| Full pair, absolute error, global and local | 2.830 | 5.161 | 14.033 | 78.1% | 94.9% |
| Full pair, absolute error, all sources | 2.834 | 5.588 | 13.322 | 77.4% | 95.6% |
| Full pair, clinical cost, all sources | 2.910 | 5.606 | **13.160** | 75.9% | 95.6% |

The full representation keeps the left and right candidate features, differences and per-clip context. Within-clip
maximum offsets remain informative in the absolute candidate columns. Adding context under the binary objective
lowers AIR error and raises Dhaka error. Holding the global pool and full representation fixed, changing the objective
from a binary hit to ordered absolute error lowers Dhaka MAE from 7.402 to 5.140. The clinical-cost variant adds
15 breaths/min to a wrong below-cut-off point estimate and 10 to a false elevated one. It raises overall Dhaka MAE
relative to absolute error for the same global pool. The two full-deformation variants raise Recall@1 at ≥60/min
from 64% to 68%.

Python and TypeScript compared 36 held-fold score vectors from the context, full absolute-error and full
deformation clinical-cost models. Maximum probability difference was 2.3×10⁻¹⁶. [Fitted-ranker parity](ranker_port.json).

## Real TypeScript signal recovery

Of the seven VEP-dev clips whose frozen v7 candidate pools lacked any estimate within ±5/min, local waveforms recover
four candidates. The reference values are 35.5, 80.5, 65.5 and 76/min. The 80.5/min clip also has a deformation
candidate at 79.91/min. The prior positive control remains in the expanded pool. These are availability results.
They measure whether a near-correct rate reaches the ranker. [Eight-case TypeScript check](candidate_source_probe.json).

The selected rate, peaks and wave move together in the engine. Each candidate waveform was independently recounted
in the probe. The analytic positive control recovers a 73.2/min expansion in the presence of common translation.

## Shake and the release decision

The centered derivatives cancel constant displacement across the grid. They also preserve nonrespiratory deformation
and can amplify spatially varying tracking errors. On the same 17 AIR subjects and perturbation seeds, adding
deformation proposals to the full absolute-error ranker **increased** shake MAE from 21.84 to 24.57 at 1.5 px and
from 25.24 to 26.89 at 4 px. Width-accepted errors above 10/min changed from 7/9 to 8/9 at 1.5 px and from 8/9
to 8/8 at 4 px. The matched Python stress comparison uses a different degree of tracker downsampling and a different
calibration model from the archived TypeScript shake evaluation. [Matched shake replay](ranker_ablation_shake.json).

The fixed 0.3 px routing gate can preserve more AIR accuracy. With the full absolute-error ranker as the moving
expert, it reaches 1.471 AIR 1× MAE and 5.300 Dhaka MAE. The guarded replay keeps the single historical miss and
directly displays eight correct elevated readings. The preceding hybrid directly displayed 17. The modeled
workload advantage therefore shrinks despite the improvement in point accuracy. The new rankers stay in research.
[Guarded routing replay](ranker_ablation_routing.json).

## Reproduce

Prepare the authorised AIR and Dhaka caches as described in the [reproduction guide](../../docs/REPRODUCING.md).
Run with Python dependencies and the web package installed.

```sh
python -P research/v7/ranker_ablation.py --workers 2
python -P research/v7/stress_ranker_ablation.py --workers 2
python -P research/v7/eval_ranker_routing.py
python -P research/v7/check_ranker_port.py
cd web
node node_modules/tsx/dist/cli.mjs scripts/check_candidate_sources.ts
```

[Protocol](../../research/v7/ABLATION_PROTOCOL.md) · [Ablation results](ranker_ablation.json).
