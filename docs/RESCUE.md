# Tally Rescue

This note describes the Event Rescue baseline at `cc53424`. The release now includes shared-miss detection and Quality Rescue. [Current methods and evaluation](../results/RESCUE_UPGRADE.md)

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

## Motion enhancement and capture

**Enhance** pairs the original recording with a canvas driven by the same playback time. The worker estimates translation, expansion and rotation from frame margins. The enhanced view can compensate for those components and amplify the remaining measured optical displacement where the trained block model supports it. The display caps the gain at 2× and the per-pixel displacement at six analysis pixels. Withheld recordings offer stabilization only. The estimator and Rescue continue using their original measurements and timestamps.

An offline pixel replay sent the same renderer's output through v6 against authored breath events. On the four usable synthetic recordings, 2× preserved the original best-phase F1 and did not add unmatched events in that phase. At 3×, the calm recording newly triggered the motion gate, so the control is limited to 2×. Stabilizing the supplied shake recording left it motion-rejected, so this display is evidence for inspection only. [Pixel replay](../results/rescue_motion_events.json) · [Optical motion magnification background](https://people.csail.mit.edu/celiu/motionmag/motionmag.html).

**Capture** checks the aligned chest-and-belly guide from actual preview frames before counting and during capture. It reports sustained low light, low detail, frame-wide movement, strong local activity and interruptions. These cues use intensity gradients and frame differences, with no claim to anatomically recognize the chest or diagnose the cause of blur. The measurement sampler still requires a contiguous observed minute and rejects long gaps. The browser test uses a video track that changes lighting, detail and motion and then stops supplying frames, including a return to clear framing after each condition.

## Event decoder and fast-breathing investigation

Regional fusion groups trained-model-supported signals by image location. The event decoder estimates time-varying cadence from overlapping short-time spectra, then searches measured peaks for a temporally consistent sequence with gaps allowed. The phase-aware candidate removes periodic margin components first. Tests compare each method, a median consensus, and fixed routing between the original, recovered and decoded signals. These candidates publish individual events or point estimates for research. They have no independently calibrated intervals.

| Fixed candidate | Dhaka point MAE, 137 children | Point MAE at 60/min or higher, 25 children | Mean emitted-event F1, annotated AIR clips |
| --- | ---: | ---: | ---: |
| v6 | 10.09/min | 30.04/min | 0.416 |
| Regional fusion | 11.51/min | 35.28/min | 0.417 |
| Phase-aware residual | 10.02/min | 30.47/min | 0.416 |
| Event sequence | 11.66/min | 34.10/min | 0.406 |
| Estimator consensus | 12.14/min | 36.26/min | — |
| Fixed adaptive route | 10.62/min | 30.98/min | — |

The Dhaka development replay takes exactly the first 600 cached frames per clip. Its window differs from earlier archived batch results. Of 42 children at or above the age cut-off, 21 had a v6 point estimate below it. A candidate within 5/min of the expert rate existed for 14 of those 21 cases. Seven lacked such a candidate, and 11 estimates were near half the reference rate. The signal-quality gate withheld 25 of 42 fast cases. These are overlapping diagnostics, based on point estimates and evidence gates. They are distinct from visible prompts. AIR contributes one annotated recording per available subject, 17 recordings and 415 events. AIR is a diagnostic set here because production v6 may have used those subjects during training.

For the 34 unresolved fast cases in the separate 195-child retrospective release replay, the existing outcome table records 15 quality refusals, 16 threshold or competing-rhythm cases, and three independent-tally requests. New methods were evaluated on Dhaka and AIR, with the 195-child cohort excluded from candidate selection. The new decoder and routing variants stay in research because the fast-subgroup results fell short of v6. [Released appraisal](DESKTOP_RELEASE.md) · [Dhaka results](../results/rescue_clinical_sequences.json) · [AIR events](../results/rescue_air_sequences.json).

## Desktop release verification

| Checklist | Implementation and evidence |
| --- | --- |
| 30–31 | Phase-aware one-to-one event alignment, prioritized replay windows, individual confirmation and change history after the hand tally. |
| 32–33 | Side-by-side motion view with model-region overlay, capped gain and stabilization. Capture coach tested through a synthetic camera with each fault and its recovery. |
| 34–35 | Fixed comparison of regional fusion, residual motion removal, short-time spectra, event decoding, consensus and adaptive routing. Separate Dhaka fast-subgroup errors and retrospective outcome breakdown. |
| 36–38 | Error localization under the same viewing budget, fixed synthetic inputs, one annotated recording per AIR subject, and a benchmark against sequential, random and quality-prioritized viewing. |
| 39 | The consented-reader runner and counterbalanced protocol are ready. Reader observations are a separate evidence requirement. |
| 40–41 | Capture, Analyze, Rescue and Report share the recording. Use Shallow breathing for original/enhanced footage, model evidence and a reviewed tally in one session. Use Camera shake to inspect why stabilization alone cannot restore a reading. |
| 42 | A versioned worker caches the app, model and bundled training footage after the first connected visit. Uploaded videos stay local and outside the app cache. The Playwright check reloads offline, reads a cached video byte range, runs the model, enhances the frame, verifies the hand tally and exports the review. |

To reproduce, use `python -P research/scripts/eval_rescue_sequences.py clinical <scratch>` and `python -P research/scripts/eval_rescue_sequences.py air <scratch>` with the prepared frame caches. For motion replay run `npx --no-install tsx scripts/eval_event_research.ts synthetic ../results/rescue_motion_events.json` from `web`. Run `node scripts/check_capture_coach.mjs` and `node scripts/check_offline_review.mjs` against a production preview. [Reader protocol](READER_PILOT.md).
