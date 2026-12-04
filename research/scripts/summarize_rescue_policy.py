"""Summarize the full assessment policy separately from oracle point counts."""
import argparse
from collections import Counter
import json
from pathlib import Path


STATES = ('correct-completion', 'wrong-completion', 'appropriate-repeat', 'potentially-unnecessary-repeat', 'pending-or-recount')


def aggregate(trials):
    stages = {}
    for stage in ('previous', 'immediate', 'after'):
        counts = Counter(t['policy'][stage] for t in trials)
        stages[stage] = {s: counts[s] for s in STATES}
        assert sum(stages[stage].values()) == len(trials)
    wrong = [t for t in trials if t['policy']['finalPointWrong']]
    result = dict(trials=len(trials), point_wrong_after=len(wrong), policy=stages,
                point_wrong_final_policy=dict(Counter(t['policy']['after'] for t in wrong)),
                half_pattern=sum(t['policy']['halfRate'] is not None for t in trials))
    if trials and 'releasedPolicy' in trials[0]:
        released = Counter(t['releasedPolicy']['after'] for t in trials)
        result['new_queue'] = {s: released[s] for s in STATES}
        result['new_queue_wrong_point'] = sum(t['releasedPolicy']['finalPointWrong'] for t in trials)
        result['new_queue_wrong_point_disposition'] = dict(Counter(t['releasedPolicy']['after'] for t in trials
                                                                    if t['releasedPolicy']['finalPointWrong']))
        result['located_errors_12s'] = {name: sum(t['stats'][name + ':12']['found'] for t in trials)
                                       for name in ('all-signal-types', 'release-followup')}
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('trials', type=Path)
    parser.add_argument('report', type=Path)
    args = parser.parse_args()
    trials = json.loads(args.trials.read_text(encoding='utf-8'))['trials']
    results = {}
    for split in sorted({trial['split'] for trial in trials}):
        rows = [t for t in trials if t['split'] == split]
        results[split] = dict(all=aggregate(rows), half_rate=aggregate([t for t in rows if t['kind'] == 'half-rate']),
                              clean=aggregate([t for t in rows if t['kind'] == 'clean']))
    report = dict(scope='Scripted oracle event actions under the 12-second budget using the production assessment and edit functions. Repeat outcomes are not completed diagnoses.',
                  repeat_rule='A repeat is appropriate when the point side is wrong, the residual count error is over two, AI and point sides conflict, or the existing same-observation low-result policy mandates a second minute.',
                  results=results)
    args.report.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    for split, summary in results.items():
        print(split, summary['all'])


if __name__ == '__main__':
    main()
