# Final desktop validation

## Local inspection when the full recording is withheld

Quality Rescue can now point to up to two separate 12-second windows with repeated local motion. The screen checks light, detail and frame jumps, removes frame-edge translation, expansion and rotation from the regional flow, and asks multiple image regions to support a common rhythm. It returns to the original video for playback. It preserves the full-recording quality decision and makes no breath marks. Recordings rejected for darkness, flat imagery, inadequate footage or matched camera motion cannot emit these cues.

In the original 119 annotated AIR recordings, 39 met the requirements for full Event Rescue. Of the other 80, 76 had a signal-quality rejection and four were short. The local screen found an inspectable window in **14/80**, all from the quality-rejected group. For all 14, the highest-ranked window agreed within 6/min of the local annotated cadence. **25/26** windows agreed overall, with at least three annotated marks in every scored window. Full Event Rescue or localized inspection was available on **53/119** recordings. The counts for each workflow are reported separately.

On 34 later recordings, 20 still lacked full Event Rescue. The screen suggested a segment in **2/20**, and all four suggested windows agreed with the local annotation cadence. Recording selection is by sorted clip order within subjects, and the datasets may include subjects used to develop v6. The evidence measures local cadence agreement with the whole-minute decision held fixed. [AIR paper and annotations](https://github.com/michaelwwan/air-400) · [Window results](rescue_local_inspection.json)

A local desktop browser check used four screen-positive AIR clips. Their cached frames were encoded as H.264 at 10 Hz for browser playback. All four opened Quality Rescue, played a selected window and preserved the withheld full recording. This check confirms the interaction on those inputs. The roster-level rates come from the analytical replay.

## A new observation and a second count

A linked retake carries the age group and a summary of the preceding attempt. Original and follow-up tallies remain separate. The report records the earlier decision and the current one. The existing quality, half-rate, interval and neonatal rules still apply. A linked full-minute recording asks for its own hand tally before closing. Recounting a recording that already required a new minute preserves that requirement.

The controlled comparison uses five pairs of independently rendered one-minute observations. The five scenarios span rapid breathing, a rate close to the threshold, a below-threshold rate and a young infant. Four conditions are evaluated on each pair, with dim light, a blocked view, periodic camera displacement or a scripted half-count. The unchanged retake and guided retake both cost one extra 60-second capture. A same-minute recount reuses the first footage and has no new capture cost. Each available hand count is scripted, including timing variation and omissions. Every completion is scored against the reference of the minute being assessed.

| Stage across the same 20 trajectories | AI estimates available | Correct completion | Wrong completion | Still open |
| --- | ---: | ---: | ---: | ---: |
| First attempt | 5 | 0 | 0 | 20 |
| Recount the first footage | 5 | 0 | 0 | 20 |
| Capture a new minute under the original conditions | 5 | 0 | 0 | 20 |
| Correct capture but keep the original counting behavior | 20 | 0 | 0 | 20 |
| Correct capture and count the second minute | 20 | 8 | 0 | 12 |

The eight closures came from the two rapid-breathing pairs across all four conditions. The other three pairs stayed open under the near-threshold, discordant-tally or young-infant rules. A controlled Chrome camera run also exercised two full minutes. The first was withheld in dim light. After the lighting recovered, the new minute closed only after a scripted blinded tally of 73 breaths. It took 132.1 seconds from opening the camera through the confirmed result and report. This times the scripted workflow. The 20 trajectories and the camera test supply no estimate of an operator's time or accuracy benefit. [Per-attempt replay results](observation_retake.json)

## Reproduction

Run Python commands from the repo root and Node commands from `web/`. Use the AIR footage and caches described in [the annotated-video follow-up](RESCUE_CLINICAL_FOLLOWUP.md). The human-reader protocol remains in [the study record](../docs/READER_PILOT.md). The pilot was waived.

```text
python -P research/scripts/eval_rescue_sequences.py air-inspection scratch/inspection --clips-per-subject 7
python -P research/scripts/eval_rescue_sequences.py air-inspection scratch/inspection-reserve --skip-per-subject 7 --clips-per-subject 2
python -P research/scripts/summarize_air_inspection.py scratch/inspection/signals.json scratch/inspection-reserve/signals.json results/rescue_local_inspection.json --app web/src/data/final-inspection.json
python -P research/scripts/make_retake_pairs.py scratch/retakes
npx --no-install tsx scripts/eval_observation_retake.ts ../scratch/retakes/pairs.json ../results/observation_retake.json
node scripts/check_live_retake.mjs ../scratch/retakes/pairs.json
```
