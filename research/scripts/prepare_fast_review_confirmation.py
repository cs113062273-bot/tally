"""Create a local, disjoint Dhaka roster for the corroborated review hint."""
import csv
import json
from pathlib import Path
import sys


ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT.parent / 'data' / 'vep'


def main(out):
    fit = json.loads((ROOT / 'results/tally_frontend_dhaka.json').read_text(encoding='utf-8'))['cases']
    archive = json.loads((ROOT / 'results/rescue_clinical_sequences.json').read_text(encoding='utf-8'))['rows']
    fit_ids = {clip['id'] for clip in fit}
    keys = set((DATA / 'keys_dev.txt').read_text(encoding='utf-8').splitlines())
    with (DATA / 'index.csv').open(newline='', encoding='utf-8') as fh:
        reference = sorted((clip for clip in csv.DictReader(fh) if clip['key'] in keys), key=lambda clip: clip['key'])
    assert len(reference) == len(archive) == 137
    jobs, rows = [], []
    for ref, gate in zip(reference, archive, strict=True):
        assert float(ref['ref']) == gate['ref'] and int(ref['imci_thr']) == gate['cutoff']
        if gate['id'] in fit_ids:
            continue
        jobs.append(dict(id=gate['id'], key=ref['key'], ref=gate['ref'], threshold=gate['cutoff']))
        rows.append(dict(row=len(jobs), ref=gate['ref'], threshold=gate['cutoff'], rr=gate['v6'], gate=gate['gate'], duration=60))
    assert len(jobs) == 96
    out.mkdir(parents=True, exist_ok=True)
    (out / 'jobs.json').write_text(json.dumps(jobs), encoding='utf-8')
    (out / 'clin-0.jsonl').write_text(''.join(json.dumps(row) + '\n' for row in rows), encoding='utf-8')


if __name__ == '__main__':
    main(Path(sys.argv[1]))
