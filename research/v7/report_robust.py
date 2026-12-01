"""Audit and report the completed paired TS capture study, without repeating inference.

python -P research/v7/report_robust.py
"""
import json
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'results/robustness_ts'
ORDER = ['clean', 'dark0.25', 'dark0.1', 'dark0.04', 'noise3', 'noise8', 'shake0.5', 'shake1.5', 'shake4']


def main():
    summary = json.loads((OUT / 'summary.json').read_text(encoding='utf-8'))
    d = pd.read_csv(OUT / 'rows.csv')
    subset = pd.read_csv(OUT / 'subset.csv')
    assert summary['complete'] and len(d) == 306, 'Wait for the paired study to finish'
    assert len(subset) == subset.subject.nunique() == 17
    assert not d.duplicated(['key', 'cond', 'version']).any()
    assert set(d.cond) == set(ORDER) and set(d.version) == {'v6', 'v7'}
    assert np.isfinite(d[['rr', 'ref', 'hw90', 'scale', 'h40', 'h50', 'h60']]).all().all()
    original = pd.read_csv(ROOT / 'results/engine_eval_v7/air_s1.csv')
    clean = d[(d.cond == 'clean') & (d.version == 'v7')].merge(original[['key', 'rr']], on='key', validate='one_to_one')
    assert len(clean) == 17 and np.max(abs(clean.rr_x - clean.rr_y)) < 1e-7
    d['ae'] = abs(d.rr - d.ref)
    expected = set(subset.key)
    records = []
    rng = np.random.default_rng(0)
    indices = rng.integers(0, 17, (4000, 17))
    for cond in ORDER:
        by_version = {}
        for version in ('v6', 'v7'):
            g = d[(d.cond == cond) & (d.version == version)].sort_values('key')
            assert len(g) == 17 and set(g.key) == expected
            by_version[version] = g
        delta = by_version['v7'].ae.values - by_version['v6'].ae.values
        records.append({'condition': cond, 'n_pairs': 17, 'delta_mae_v7_minus_v6': float(delta.mean()),
                        'paired_bootstrap95': np.percentile(delta[indices].mean(1), [2.5, 97.5]).tolist()})
    summary['integrity'] = {'all_conditions_paired_on_same_17_subjects': True,
                            'unique_clip_condition_version': True, 'finite_outputs': True,
                            'clean_v7_reproduces_original_engine_rows': True}
    summary['paired'] = records
    summary['paired_statistics'] = 'descriptive, 4000 paired subject bootstrap draws, seed 0; no multiple-comparison adjustment'
    (OUT / 'summary.json').write_text(json.dumps(summary, indent=2) + '\n', encoding='utf-8', newline='\n')

    lines = ['# Paired TypeScript capture stress study', '',
             '17 clips, one per AIR subject, all nine conditions, both frozen version rules (306 predictions).',
             'The clip-ID subset was fixed without looking at errors. Synthetic perturbations of real frames;',
             'this is not a prospective clinical validation or a full 395-clip robustness evaluation.', '',
             'Recount below means the interval-width gate, before age-specific threshold/hidden-fast checks.',
             'Accepted MAE is conditional on passing that gate; compare its acceptance denominator too.', '',
             '| Condition | MAE v6 / v7 | Within ±2 v6 / v7 | Coverage90 v6 / v7 | Gate recount v6 / v7 | Accepted MAE (n), v6 / v7 |',
             '|---|---|---|---|---|---|']
    metrics = {(r['version'], r['cond']): r for r in summary['metrics']}
    def accepted(r):
        return f"{r['accepted_mae']:.2f} ({r['accepted_n']})" if r['accepted_n'] else 'n/a (0)'
    for cond in ORDER:
        a, b = metrics['v6', cond], metrics['v7', cond]
        lines.append(f"| {cond} | {a['mae']:.2f} / {b['mae']:.2f} | {a['within2']:.1%} / {b['within2']:.1%} | "
                     f"{a['coverage90']:.1%} / {b['coverage90']:.1%} | {a['gate_recount']:.1%} / {b['gate_recount']:.1%} | "
                     f"{accepted(a)} / {accepted(b)} |")
    lines += ['', '## Accepted large errors', '',
              '| Condition | v6 accepted error >10/min | v7 accepted error >10/min |', '|---|---|---|']
    for cond in ORDER:
        a, b = metrics['v6', cond], metrics['v7', cond]
        lines.append(f"| {cond} | {a['confident_error_gt10_n']} / {a['accepted_n']} | {b['confident_error_gt10_n']} / {b['accepted_n']} |")
    lines += ['', 'Paired bootstrap intervals are in `summary.json`. They are descriptive, with no multiplicity correction.',
              'The retained release remains v6 because v7 failed its independent, pre-specified acceptance criterion.',
              'A synthetic improvement is not grounds for changing that criterion. Both versions can make large errors.', '']
    (OUT / 'REPORT.md').write_text('\n'.join(lines), encoding='utf-8', newline='\n')

    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 10})
    fig, axs = plt.subplots(3, 1, figsize=(12, 10), sharex=True, constrained_layout=True)
    x = np.arange(len(ORDER))
    for version, offset, color in [('v6', -.18, '#74848b'), ('v7', .18, '#2a45c4')]:
        rs = [metrics[version, c] for c in ORDER]
        for ax, field, label in zip(axs, ['mae', 'coverage90', 'gate_recount'], ['MAE (breaths/min)', '90% range coverage', 'Interval-width gate recount']):
            y = [r[field] for r in rs]
            ax.bar(x + offset, y, .34, color=color, label=version)
            ax.set_ylabel(label); ax.spines[['top', 'right']].set_visible(False)
            ax.grid(axis='y', alpha=.18); ax.set_axisbelow(True)
    axs[0].legend(frameon=False)
    axs[1].axhline(.9, color='#aa5f00', linestyle='--', linewidth=1)
    axs[1].set_ylim(0, 1.05); axs[2].set_ylim(0, 1.05)
    axs[2].set_xticks(x, ['Clean', 'Dark .25', 'Dark .1', 'Dark .04', 'Noise 3', 'Noise 8', 'Shake .5px', 'Shake 1.5px', 'Shake 4px'])
    fig.suptitle('Tally capture stress study · 17 paired subjects · synthetic perturbations\nv7 is experimental; v6 retained after the pre-specified acceptance test', fontsize=13)
    fig.savefig(ROOT / 'docs/figures/robustness.png', dpi=180)
    plt.close(fig)
    print('PASS paired robustness integrity; report and figure written')
    print(pd.DataFrame(records).round(3).to_string(index=False))


if __name__ == '__main__':
    main()
