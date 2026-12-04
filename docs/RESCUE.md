# Tally Rescue

Tally assists pediatric respiratory assessment by locating disagreements worth replaying. The v6 estimator applies trained histogram gradient-boosted models to weight regional motion, choose among frequency candidates and estimate measurement difficulty. Rescue consumes that engine’s observed waveform and event timestamps. It compares them with a saved hand tally from the same video minute.

## Review workflow

Upload a recording or choose an example. Start the alongside workflow for a blind tally over the same minute. Rescue unlocks after the tally is saved and the worker has a usable signal. It groups unmatched events into bounded video segments and prioritizes differences that could change the side of the age cut-off. The operator can mark each proposed event as a breath, no breath, or unclear. Report preserves the original count, the reviewed count when all issues are resolved, and the chronological correction history. Unclear events or a reviewed count that crosses the cut-off call for a fresh full minute.

Sorted event lists are matched one-to-one with dynamic programming. Matching prioritizes the number of pairs and then their timing error. Two observed phases of the model waveform are available because the fused optical-flow signal can have either polarity. Rescue uses only one phase at a time, with a limit on the change in event count and a clear pairing improvement required before switching. It also bounds timing alignment to less than half a cycle. Neither phase alignment nor human edits change the v6 estimator or its saved interval.

## Controlled evaluation

The script decodes the five shipped training clips into the current v6 frame pipeline. The reference is the authored point of maximum inhalation. Timing precision, recall and F1 are reported for the original model peaks, together with F1 for the opposite waveform phase. These scores measure synchronization with a particular authored phase. One cycle can have a correctly counted breath but an incorrect phase timestamp. The camera-shake case is withheld by the production gate and excluded from the assisted-review trials.

Starting from the authored events, the trial runner introduces isolated omissions, missed bursts, duplicates, half-rate counting, shared misses, spurious motion marks, and a short omission near the age cut-off. It compares the first 12 s of sequential playback, random segments, low-quality segments and Rescue under the same 12 s cap. It also reports an exhaustive 60 s reference and a Rescue ablation without phase switching. Corrections are made by an oracle when an injected mistake falls inside the inspected time. The experiment measures the opportunity to find errors, including mistakes missed by both inputs. It does not observe a human making those corrections.

| Review strategy | Errors located out of 1,074 | Mean inspected time | Wrong side of the cut-off out of 150 |
| --- | ---: | ---: | ---: |
| First seconds of sequential review | 183 | 12.0 s | 17 |
| Random segments | 207 | 12.0 s | 17 |
| Low-quality segments first | 165 | 12.0 s | 17 |
| Rescue with original waveform phase | 483 | 8.2 s | 12 |
| Rescue with phase comparison | **563** | **7.4 s** | **12** |
| Exhaustive review | 1,074 | 60.0 s | 0 |

Before simulated review, 18 tallies fell on the wrong side of the cut-off. Rescue located all six near-cut-off omission bursts, but the twelve half-rate mistakes remained below the cut-off with the time cap. Both waveform phases were masked for the entire omitted cycles in the shared-miss scenario. Rescue located just **1 of 96** such mistakes. Full-minute observation remains important when both inputs miss the same breaths.

Run `npx --no-install tsx scripts/eval_rescue.ts ../results/rescue_budget.json` from `web` with FFmpeg on the path. The **[results](../results/rescue_budget.json)** include overall and per-scenario results. Run `node scripts/check_rescue.mjs` against a built local preview on port 4202 to exercise the browser workflow.
