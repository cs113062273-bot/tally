"""Render the four fixed reserved synthetic recordings for the Rescue benchmark."""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import sys


FIXTURES = (
    ('paced-37', 37, 8071, 1.0),
    ('near-51', 51, 1933, .83),
    ('fast-68', 68, 68113, 1.05),
    ('near-49', 49, 9919, .73),
)


def main(out):
    out.mkdir(parents=True, exist_ok=True)
    renderer = Path(__file__).with_name('make_phantom.py').resolve()

    def render(item):
        name, rate, seed, light = item
        stem = out / name
        subprocess.run([sys.executable, str(renderer), str(stem.with_suffix('.mp4')), '--rate', str(rate), '--seed', str(seed),
                        '--light', str(light), '--size', '640x360'], check=True)
        return {'id': name, 'path': str(stem)}

    with ThreadPoolExecutor(max_workers=3) as executor:
        fixtures = list(executor.map(render, FIXTURES))
    (out / 'fixtures.json').write_text(json.dumps(fixtures, indent=2) + '\n', encoding='utf-8')


if __name__ == '__main__':
    main(Path(sys.argv[1]).resolve())
