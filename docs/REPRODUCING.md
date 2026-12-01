# Reproducing the retained release

This project uses Python 3.11 and Node 20 or later. No paid API, GPU service or
hosting is required. The web app needs no Python or dataset download.
Install the tested research dependencies with `python -m pip install -r requirements.txt`.
The optional official baseline uses its authors' PyTorch environment separately.

## Run the product

```sh
cd web
npm ci
npm run build
npm run preview -- --host 127.0.0.1 --port 4184
```

Open the printed localhost URL. Try the synthetic samples, a local H.264 MP4
or WebM of at least 15 seconds, or the camera. Use HTTPS for a camera on
another device. Models are already included; do not run an exporter merely
to open the product. Build a public deployment from the sanitized snapshot,
which excludes ignored local infant samples and their model overrides.

The featured training clip is generated from its bundled still. From the repository root, run the following
with OpenCV, NumPy and FFmpeg installed.

```sh
python research/scripts/make_training_clip.py web/public/samples/training-mannequin.webp web/public/samples/training-mannequin.mp4
```

The same command writes the authored breath times and reference rate to the companion JSON. The older
synthetic phantoms remain available for reproducing the scripted timing and virtual camera checks.

## Inspect published evidence without raw videos

`results/final_numbers.json` contains the v6 headline results and the v7
release decision. Per-clip outputs, references and fold IDs are retained.

```sh
python -P research/v7/compare_ts.py
python -P research/v7/robust_ts.py --summarize
python -P research/v7/report_robust.py
python -P research/scripts/final_numbers.py
python -P research/scripts/export_evidence.py
```

These commands use completed predictions. `final_numbers.py` recomputes AIR from the complete nested
archive and fails if a clip-speed is missing or duplicated, a fold assignment differs, or safety features are missing.
For VEP it consolidates archived statistical summaries and checks stage-2 MAE, ±2 agreement, coverage and
decision counts against all 195 rows. `compare_ts.py` requires exactly 395 clips at each AIR speed and
137 VEP-dev clips. `robust_ts.py --summarize` reads the published 306-row archive directly.
Child bootstrap uses 4,000 draws, seed 0. The speed variants
of a child remain in the same bootstrap cluster. Bootstrap and Wilcoxon
tests answer different questions; both are reported.

From `web`, run `npx --no-install tsx scripts/audit_review_policy.ts --write` to match each historical call and
replay the current display rule on the 195 archived predictions. It writes `results/vep/review_policy.json` and
enumerates the possible agreeing integer tallies for the historical misses. Run `export_evidence.py` after that step
to refresh the web evidence bundle.

To compare sequential and simultaneous video counting, point `TALLY_URL` at the local production preview and run
`node scripts/compare_recount_time.mjs public/samples/phantom-fast.mp4` from `web`. The two browser runs use the same
clip, playback speed and scripted marks. The script checks the full-precision worker estimate and interval before
reporting elapsed time. It measures software waiting time with scripted input. [Recorded desktop results](../results/browser_review_policy/desktop.json).
From `web`, run `node scripts/check_live_review.mjs` for the synthetic webcam checks (requires FFmpeg).
Both desktop checks default to installed Chrome. Set `TALLY_BROWSER_EXE` to an installed Chromium-based browser
executable to repeat the test there. The archived `browser_release` and `browser_public_review` logs describe earlier builds.

When the source VEP files are available, run `node scripts/check_vep_import.mjs "<path to VEP Video Files>"` from
`web`. This runs six documented archived cases through browser decode and the current display rule. It checks the
full 600-frame analysis and records differences from the stored estimates. This post-hoc transfer check reuses
previously evaluated cases. [Recorded VEP browser checks](../results/browser_review_policy/vep_import.json).
The [reader pilot](READER_PILOT.md) describes a separate human workflow study.

The [ranker and waveform ablation](../results/v7/RANKER_ABLATION_REPORT.md) gives the current research rerun
commands and includes separate cached, raw-frame TypeScript, and synthetic shake checks.

## Rebuild inference or training, only when needed

Acquire AIR-400 and VEP from their authors under the terms in
`DATA_AND_LICENSES.md`. Videos and frame caches are deliberately excluded.
By default, data are in `../data/air400/extracted`, `../data/vep`, and caches
in `../data/cache`, relative to this repository. Python honours `TALLY_DATA`
and `TALLY_CACHE`; the TypeScript shell runners honour `TALLY_CACHE`.
Set it to an absolute cache-directory path when using a custom location.

Use the stage commands in README for frame preparation, v5 nesting and v6
rule calibration. Pin folds with `results/clips.csv`, and retain each subject
in one fold across all speeds. A local v6 rebuild follows historical stage
order; it must not be presented as a new untouched VEP test.

The v7 development stack has its own commands:

```sh
TALLY_VARIANT=v7u TALLY_WORKERS=2 python -P research/v7/build_v7.py --workers 2
python -P research/v7/rule_v7.py
python -P research/v7/export_v7.py
N=2 sh web/scripts/eval_v7.sh
python -P research/v7/merge_engine.py
python -P research/v7/compare_ts.py
```

Analysis caches must first be prepared by `research/v7/build_v7u.sh`; they
use stab=1, whereas deployed fold models use stab=2. The cached-table nested
run is canonical because CSV round trips can flip discrete rank choices;
see the dated protocol. Never add `--shipped` to v7 export for this release:
v7 failed acceptance. Never score VEP-test to select a development change.

On 16 GB RAM, limit heavy processes to 1–2 workers, set `OMP_NUM_THREADS=1`
and `OPENBLAS_NUM_THREADS=1`, and run training stages one at a time. Git Bash
supports the shell examples; PowerShell uses `$env:OMP_NUM_THREADS='1'`.

## Paired capture stress study

```sh
python -P research/v7/robust_ts.py --workers 2
```

This applies all nine `exp_robust.py` conditions to one deterministic clip
per AIR subject, runs both TypeScript fold engines on the same float32
frames, and resumes completed checkpoints. The subset is chosen by clip ID,
without error-based selection. No models are retrained. Output includes MAE,
within ±2, empirical range coverage, the width-gate recount share, accepted
MAE and accepted errors >10/min. This is a controlled perturbation study,
not a prospective clinical test or a full 395-clip robustness evaluation.
`report_robust.py` requires all 306 results, verifies the paired cohort and
clean-engine agreement, then writes the descriptive paired bootstrap results,
the complete comparison table and `docs/figures/robustness.png`.
`python -P research/v7/make_release_figures.py` redraws the release-decision
and baseline-reference figures directly from `final_numbers.json`.

## Baseline lineage

The completed EfficientPhys re-run is not repeated by these commands.
`results/baselines.json` and `docs/BASELINE_FAIRNESS.md` retain its exact
matched/unmatched settings and paired-reference comparisons. Ultralytics
weights and baseline checkpoints are not shipped.
