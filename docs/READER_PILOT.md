# Desktop reader feasibility pilot

Invite consenting adult readers. Each sees three different synthetic recordings once, using one workflow per recording.
Assign reader slots 1–6 in enrolment order before they view the clips. The script rotates and reverses the order
so that each workflow is paired twice with each recording across six readers. Use the steady, near-cut-off, and camera-motion recordings shipped with Tally. Keep the rates hidden before the trials.

- **Manual:** choose **Count by hand only** and count the full minute in the app without starting the estimator.
- **Alongside:** run the model while playing and marking the same minute. Review the original analysis after confirmation.
- **Rescue:** use the same alongside workflow, then use event disagreements and the enhanced view when the signal permits them.

Start the production preview according to the [reproduction guide](REPRODUCING.md). With Python dependencies,
desktop Chrome installed, run `node scripts/reader_pilot.mjs 1 --consented` from `web`, replacing 1 with the
participant's assigned slot. Setup can be checked with `--check-setup`. The reader can stop at any time.
Anonymous measurements are written to a local temporary JSON file after each trial. The script collects no names,
camera input or screen recordings. Review consent before including any results in a public summary.

Report elapsed wall seconds from workflow start to **Finish trial**, seconds spent replaying after the first saved tally, number of review actions,
the selected withheld reason, revisions that increased absolute count error, mean absolute count error among successful manual tallies,
and unresolved results and missed elevated cases with all initiated trials in their denominators. Reference counts are
the authored motion peaks inside the displayed minute. At the common 50/min cut-off, a below-cut-off result on
a reference count of 50 or above is a miss. Record manual tally completion separately from app decision completion.
Report early exits, timeouts and raw denominators. With a small convenience sample, show descriptive results by
workflow and clip. Synthetic recordings evaluate usability under controlled motion, with clinical effectiveness left
for a separate reader study on appropriately consented clinical material.
