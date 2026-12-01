"""Publication figures from completed results only; no fitting or inference."""
import json
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
import numpy as np

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'docs/figures'


def bars(ax, labels, values, lows, highs, colors):
    x = np.arange(len(labels))
    ax.bar(x, values, color=colors, width=.6)
    ax.errorbar(x, values, yerr=[np.array(values)-lows, np.array(highs)-values], fmt='none', color='#172d34', capsize=4)
    for i, v in enumerate(values):
        ax.text(i, highs[i] + .10, f'{v:.2f}', ha='center', fontsize=11, fontweight='bold')
    ax.set_xticks(x, labels)
    ax.set_ylabel('Pooled MAE (breaths/min)')
    ax.spines[['top', 'right']].set_visible(False)
    ax.grid(axis='y', alpha=.15); ax.set_axisbelow(True)


def main():
    f = json.loads((ROOT / 'results/final_numbers.json').read_text(encoding='utf-8'))
    r = f['v7_development']
    plt.rcParams.update({'font.family': 'DejaVu Sans', 'font.size': 11})
    fig, axs = plt.subplots(1, 3, figsize=(12, 4.8), constrained_layout=True)
    for ax, key, title in zip(axs, ['air_1x', 'air_all', 'vep_dev'], ['AIR 1× · 395 clips', 'AIR 4 speeds · 1,580 rows', 'VEP-dev · 137 children']):
        metrics = [r[key][v] for v in ('v6', 'v7')]
        bars(ax, ['v6 retained', 'v7 candidate'], [m['mae'] for m in metrics],
             [m['mae_ci'][0] for m in metrics], [m['mae_ci'][1] for m in metrics], ['#74848b', '#2a45c4'])
        ax.set_title(title)
        if key == 'air_1x':
            ax.axhline(metrics[0]['mae'] + .3, linestyle='--', color='#a54129', linewidth=1)
            ax.text(.04, .96, 'Release limit: v6 + 0.3\nv7 increase: +0.311 → FAIL', transform=ax.transAxes,
                    va='top', fontsize=10, color='#a54129')
        if key == 'vep_dev':
            ax.text(.04, .96, 'Development evidence\nnot an independent test', transform=ax.transAxes, va='top', fontsize=10)
        ax.set_ylim(0, max(m['mae_ci'][1] for m in metrics) * 1.34)
    fig.suptitle('v7 improved clinic development error but failed the pre-specified release criterion\nTypeScript engines · 95% child-cluster bootstrap intervals', fontsize=13)
    fig.savefig(OUT / 'v7-acceptance.png', dpi=180)
    plt.close(fig)

    b = f['baselines']
    fig, axs = plt.subplots(1, 2, figsize=(11, 5), constrained_layout=True)
    for ax, ref, title in zip(axs, ['ref_win', 'gt_fft'], ['Annotated breaths in the analysed minute', 'Common reconstructed official FFT reference']):
        m = b['methods'][ref]
        metrics = [m[v] for v in ('Tally', 'EfficientPhys')]
        bars(ax, ['Tally v6', 'EfficientPhys re-run'], [v['mae'] for v in metrics],
             [v['mae_ci'][0] for v in metrics], [v['mae_ci'][1] for v in metrics], ['#2a45c4', '#a86208'])
        ax.set_title(title, fontsize=11)
        p = m['EfficientPhys']['paired_vs_tally']
        ax.text(.03, .96, f"Paired Δ (Tally − EfficientPhys): {p['delta']:+.2f}\n95% CI [{p['delta_ci'][0]:+.2f}, {p['delta_ci'][1]:+.2f}]",
                transform=ax.transAxes, va='top', fontsize=10)
        ax.set_ylim(0, max(v['mae_ci'][1] for v in metrics) * 1.32)
    fig.suptitle('Baseline comparison depends on the reference · 341 common clips / 15 subjects\nRe-run batch 1 / 5 epochs; published batch 4 / 15 epochs · no general SOTA claim', fontsize=12)
    fig.savefig(OUT / 'baseline-reference.png', dpi=180)
    plt.close(fig)
    print('Wrote v7-acceptance.png and baseline-reference.png from final_numbers.json')


if __name__ == '__main__':
    main()
