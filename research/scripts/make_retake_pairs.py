"""Render independent first and second observations with fixed authored references."""
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys


PAIRS = (
    ('rapid-infant', 'm2_12', 76, 52101),
    ('rapid-child', 'y1_5', 66, 52203),
    ('near-threshold', 'm2_12', 51, 52303),
    ('below-threshold', 'm2_12', 33, 52433),
    ('rapid-young-infant', 'u2m', 75, 52511),
)


def main(out):
    out.mkdir(parents=True, exist_ok=True)
    renderer = Path(__file__).with_name('make_phantom.py').resolve()

    def render(item):
        name, band, rate, code = item
        pair = {'id': name, 'band': band}
        for label, seed in (('first', code), ('second', code + 19)):
            stem = out / f'{name}-{label}'
            subprocess.run([sys.executable, str(renderer), str(stem.with_suffix('.mp4')), '--seed', str(seed),
                            '--size', '640x360', '--rate', str(rate), '--light', '1.0'], check=True)
            pair[label] = str(stem)
        return pair

    with ThreadPoolExecutor(max_workers=3) as executor:
        pairs = list(executor.map(render, PAIRS))
    (out / 'pairs.json').write_text(json.dumps(pairs, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve())
