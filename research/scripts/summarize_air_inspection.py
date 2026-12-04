"""Report localized inspection coverage over every retained evaluation recording."""
import argparse
from collections import Counter
import json
from pathlib import Path


def summarize(rows):
    blocked = [r for r in rows if r['gate'] != 'available' or r['seconds'] < 60]
    inspectable = [r for r in blocked if r['inspection']]
    all_windows = [window for r in inspectable for window in r['inspection']]
    reasons = Counter(r['gate'] if r['gate'] != 'available' else 'short' for r in blocked)
    by_reason = {}
    for reason in reasons:
        subset = [r for r in blocked if (r['gate'] if r['gate'] != 'available' else 'short') == reason]
        by_reason[reason] = dict(recordings=len(subset), suggested=sum(bool(r['inspection']) for r in subset),
                                 with_matching_window=sum(any(w['within6'] for w in r['inspection']) for r in subset))
    return dict(
        recordings=len(rows),
        full_event_rescue=len(rows) - len(blocked),
        outside_full_event_rescue=len(blocked),
        unavailable_by_reason=dict(reasons),
        recordings_with_local_windows=len(inspectable),
        recordings_with_at_least_one_matching_window=sum(any(w['within6'] for w in r['inspection']) for r in blocked),
        recordings_with_first_window_matching=sum(r['inspection'][0]['within6'] for r in inspectable),
        windows=len(all_windows),
        windows_with_reference=sum(w['reference'] is not None for w in all_windows),
        windows_agreeing_with_local_annotation_cadence=sum(w['within6'] for w in all_windows),
        by_reason=by_reason,
    )


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('initial', type=Path)
    parser.add_argument('later', type=Path)
    parser.add_argument('report', type=Path)
    parser.add_argument('--app', type=Path)
    args = parser.parse_args()
    initial, later = [json.loads(path.read_text(encoding='utf-8')) for path in (args.initial, args.later)]
    assert len(initial) == 119
    assert set(r['id'] for r in initial).isdisjoint(r['id'] for r in later)
    assert sum(r['gate'] == 'available' and r['seconds'] == 60 for r in initial) == 39
    report = dict(scope='Annotated AIR recordings. Later clips may share subjects with training. A match tests annotated local rhythm agreement within 6/min with at least three reference marks. This is local review evidence only.',
                  initial=summarize(initial), additional=summarize(later), rows=initial + later)
    args.report.write_text(json.dumps(report, indent=2, allow_nan=False) + '\n', encoding='utf-8')
    if args.app:
        initial = report['initial']
        fields = ('recordings', 'full_event_rescue', 'recordings_with_local_windows')
        args.app.write_text(json.dumps({name: initial[name] for name in fields}, indent=2) + '\n', encoding='utf-8')
    for key in ('initial', 'additional'):
        print(key, report[key])


if __name__ == '__main__':
    main()
