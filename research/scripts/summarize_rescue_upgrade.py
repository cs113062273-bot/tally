"""Summarize fixed-budget oracle localization and generate its desk-review figure."""

import argparse
import json
from pathlib import Path

import matplotlib

matplotlib.use('Agg')
import matplotlib.pyplot as plt


def summarize(rows, stats_key):
    totals = sum(row['errors'] for row in rows)
    strategies = {}
    for key in rows[0][stats_key]:
        stats = [row[stats_key][key] for row in rows]
        found = sum(row['found'] for row in stats)
        seconds = sum(row['seconds'] for row in stats)
        strategies[key] = dict(found=found, share=round(found / totals, 5) if totals else None,
            mean_seconds=round(seconds / len(rows), 4), findings_per_second=round(found / seconds, 5) if seconds else None,
            count_mae=round(sum(row['error'] for row in stats) / len(rows), 4))
        if 'wrong' in stats[0]:
            strategies[key]['wrong_side'] = sum(row['wrong'] for row in stats)
    return dict(trials=len(rows), errors=totals, strategies=strategies)


def summarize_synthetic(source):
    trials = source['trials']
    reports = {}
    for split in sorted({trial['split'] for trial in trials}):
        rows = [trial for trial in trials if trial['split'] == split]
        outcomes = summarize(rows, 'stats')
        kinds = {row['kind'] for row in rows}
        outcomes['by_error'] = {kind: summarize([row for row in rows if row['kind'] == kind], 'stats') for kind in sorted(kinds)}
        clean = [row for row in rows if row['kind'] == 'clean']
        outcomes['clean'] = {'trials': len(clean), 'any_observed_shared_alert': sum(row['alerts'] > 0 for row in clean),
            'any_previous_review': sum(row['stats']['rescue:12']['seconds'] > 0 for row in clean),
            'any_new_review': sum(row['stats']['all-signal-types:12']['seconds'] > 0 for row in clean)}
        outcomes['fixtures'] = sorted({row['fixture'] for row in rows})
        reports[split] = outcomes
    return reports


def plot(reports, budgets, path):
    labels = {'raw': 'Original hand tally', 'sequential': 'Sequential', 'random': 'Random', 'low-quality': 'Lowest quality',
        'rescue': 'Previous Rescue', 'shared-only': 'Shared misses only', 'full': 'New Rescue', 'complete': 'Full playback'}
    styles = {'full': ('#0b806f', '-'), 'rescue': ('#435686', '-'), 'shared-only': ('#92591c', '--'),
        'random': ('#645c85', ':'), 'sequential': ('#7c6772', ':'), 'low-quality': ('#737e86', ':'),
        'complete': ('#333d46', '--'), 'raw': ('#a97e55', '-.')}
    fig, axes = plt.subplots(1, 2, sharey=True, figsize=(10.4, 4.65), layout='constrained')
    for axis, split, title in zip(axes, ('historical', 'reserved-recordings'), ('Historical recordings', 'Reserved synthetic recordings')):
        for strategy, label in labels.items():
            color, style = styles[strategy]
            axis.plot(budgets, [100 * reports[split]['strategies'][f'{strategy}:{budget}']['share'] for budget in budgets],
                marker='o', markersize=2.7, color=color, linestyle=style, label=label, linewidth=2.2 if strategy == 'full' else 1.25)
        axis.set(title=title, xlabel='Maximum seconds of footage reviewed', ylim=(-2, 103), xticks=[5, 12, 20, 30, 60])
        axis.grid(alpha=.22)
    axes[0].set_ylabel('Injected errors localized (%)')
    handles, names = axes[1].get_legend_handles_labels()
    fig.legend(handles, names, frameon=False, loc='outside lower center', ncol=4, fontsize=8)
    fig.savefig(path, dpi=170)
    plt.close(fig)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('synthetic', type=Path)
    parser.add_argument('--air', type=Path)
    parser.add_argument('--app', type=Path)
    parser.add_argument('--out', type=Path, default=Path(__file__).resolve().parents[2] / 'results')
    args = parser.parse_args()
    if args.app and not args.air:
        parser.error('--app requires --air')
    source = json.loads(args.synthetic.read_text(encoding='utf-8'))
    reports = summarize_synthetic(source)
    out = dict(scope='Oracle localization of injected errors within the same inspected video ticks. Simulations and AIR are separate.',
        budgets=source['budgets'], synthetic=reports)
    if args.air:
        air = json.loads(args.air.read_text(encoding='utf-8'))
        trials = [trial for row in air['rows'] for trial in row.get('rescue', [])]
        if trials:
            out['air'] = dict(n_recordings=air['clips'], eligible_recordings=sum(bool(row.get('rescue')) for row in air['rows']),
                by_error={kind: summarize([row for row in trials if row['kind'] == kind], 'results') for kind in ('manual', 'shared')})
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / 'rescue_fixed_budget.json').write_text(json.dumps(out, separators=(',', ':'), allow_nan=False) + '\n', encoding='utf-8')
    plot(reports, source['budgets'], args.out / 'rescue_fixed_budget.png')
    if args.app:
        historical = reports['historical']
        shared = historical['by_error']['shared-misses']
        air = out['air']['by_error']['shared']
        app_summary = dict(trials=historical['trials'], budget=12, errors=historical['errors'],
            located=historical['strategies']['all-signal-types:12']['found'], previous=historical['strategies']['rescue:12']['found'],
            sharedLocated=shared['strategies']['all-signal-types:12']['found'], previousShared=shared['strategies']['rescue:12']['found'],
            sharedErrors=shared['errors'], airLocated=air['strategies']['full:12']['found'], airErrors=air['errors'])
        args.app.write_text(json.dumps(app_summary, indent=2) + '\n', encoding='utf-8')
    for split, report in reports.items():
        print(split, report['trials'], report['strategies']['rescue:12'], report['strategies']['full:12'],
            report['by_error']['shared-misses']['strategies']['full:12'])


if __name__ == '__main__':
    main()
