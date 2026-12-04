"""Fixed Dhaka development screen from native video. The 195-clip roster is never opened."""
import argparse
from concurrent.futures import ProcessPoolExecutor
import csv
import json
from pathlib import Path
import subprocess
import time

import cv2
import numpy as np
from scipy import signal
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parents[2]
VARIANTS = ((320, 10), (480, 10), (640, 10), (320, 20))


def native_frames(row):
    cap = cv2.VideoCapture(row['path'])
    fps = cap.get(cv2.CAP_PROP_FPS)
    width, height = (cap.get(prop) for prop in (cv2.CAP_PROP_FRAME_WIDTH, cv2.CAP_PROP_FRAME_HEIGHT))
    cap.release()
    fs = 20 if fps >= 20 else 10
    scale = 640 / max(width, height)
    w, h = round(width * scale), round(height * scale)
    raw = subprocess.check_output(['ffmpeg', '-nostdin', '-threads', '1', '-v', 'error', '-i', row['path'], '-an', '-t', '60',
        '-vf', f'fps={fs},scale={w}:{h}:flags=area,format=gray', '-threads', '1', '-f', 'rawvideo', 'pipe:1'])
    return np.frombuffer(raw, dtype=np.uint8).reshape(-1, h, w), fs, fps


def extract(frames, fs, edge, native_fs):
    frames = frames[::native_fs // fs]
    n, h0, w0 = frames.shape
    scale = edge / max(h0, w0)
    w, h = round(w0 * scale), round(h0 * scale)
    gx, gy = 10, 8
    xx, yy = np.meshgrid(np.linspace(.08 * w, .92 * w, gx), np.linspace(.10 * h, .90 * h, gy))
    points = np.column_stack((xx.ravel(), yy.ravel())).astype(np.float32).reshape(-1, 1, 2)
    border = np.ones((gy, gx), dtype=bool)
    border[1:-1, 1:-1] = False
    inner = ~border.ravel()
    xflow = np.zeros((n, gy, gx), np.float32)
    yflow = xflow.copy()
    raw_brightness = xflow.copy()
    phase = xflow.copy()
    # Independent quadrature projection on local horizontal and vertical texture.
    side = 12
    q = np.arange(side) * 2j * np.pi * 2 / side
    kernel = (np.exp(q[:, None]) + np.exp(q[None, :])) * np.hanning(side)[:, None] * np.hanning(side)[None, :]
    cy = np.clip(np.round(yy).astype(int) - side // 2, 0, h - side)
    cx = np.clip(np.round(xx).astype(int) - side // 2, 0, w - side)
    ix, iy = cx.ravel()[:, None, None] + np.arange(side)[None, None, :], cy.ravel()[:, None, None] + np.arange(side)[None, :, None]
    position = 0
    reference = None
    anchor = np.zeros((len(points), 2), dtype=np.float32)
    for i, frame in enumerate(frames):
        image = cv2.resize(frame, (w, h), interpolation=cv2.INTER_AREA) if edge != max(h0, w0) else frame
        if i % (4 * fs) == 0 or reference is None:
            reference = image
            position = i
            if i:
                anchor = np.column_stack((xflow[i - 1].ravel(), yflow[i - 1].ravel()))
        if i != position:
            tracked, good, _ = cv2.calcOpticalFlowPyrLK(reference, image, points, None, winSize=(19, 19), maxLevel=2)
            offset = (tracked - points).reshape(-1, 2) * good.astype(np.float32) + anchor
        else:
            offset = anchor
        xflow[i], yflow[i] = offset[:, 0].reshape(gy, gx), offset[:, 1].reshape(gy, gx)
        raw_brightness[i] = cv2.resize(image, (gx, gy), interpolation=cv2.INTER_AREA)
        phase[i] = np.angle((image[iy, ix] * kernel).sum(axis=(1, 2))).reshape(gy, gx)
    # Use the same physical coordinate scale across resolutions.
    xflow /= scale
    yflow /= scale
    # Avoid mistaking a clip-wide shift for supported local deformation.
    gx_motion = np.median(xflow[:, border], axis=1)
    gy_motion = np.median(yflow[:, border], axis=1)
    background = np.column_stack((gx_motion, gy_motion))
    brightness = raw_brightness - np.median(raw_brightness[:, border], axis=1)[:, None, None]
    divergence = np.gradient(xflow, axis=2) + np.gradient(yflow, axis=1)
    phase = np.unwrap(phase, axis=0)
    channels = {
        'lk': np.column_stack(((xflow - gx_motion[:, None, None]).reshape(n, -1)[:, inner],
                               (yflow - gy_motion[:, None, None]).reshape(n, -1)[:, inner])),
        'deformation': divergence.reshape(n, -1)[:, inner], 'phase': phase.reshape(n, -1)[:, inner],
        'intensity': brightness.reshape(n, -1)[:, inner],
    }
    # Short clips might have missing tails. Only their actual sampled frames contribute.
    width = min(n, 10 * fs)
    step = max(1, width // 2)
    taper = signal.windows.hann(width)
    bins = np.fft.rfftfreq(1024, 1 / fs) * 60
    band = (bins >= 9) & (bins <= 96)
    bins = bins[band]
    rows = {}
    background_power = []
    for start in range(0, n - width + 1, step):
        segment = signal.detrend(background[start:start + width], axis=0)
        background_power.append((abs(np.fft.rfft(segment * taper[:, None], 1024, axis=0)) ** 2)[band].mean(axis=1))
    bg = np.mean(background_power, axis=0)
    for name, track in channels.items():
        pieces = []
        for start in range(0, n - width + 1, step):
            segment = signal.detrend(track[start:start + width], axis=0)
            spectrum = (abs(np.fft.rfft(segment * taper[:, None], 1024, axis=0)) ** 2)[band]
            pieces.append(spectrum / (spectrum.sum(axis=0, keepdims=True) + 1e-9))
        stack = np.stack(pieces)
        width_support = np.mean(stack, axis=0)
        rows[name] = {'power': np.mean(np.sort(width_support, axis=1)[:, -8:], axis=1),
                      'windows': np.mean(np.sort(stack, axis=2)[:, :, -8:], axis=2)}
    rows['fusion'] = {key: np.mean([row[key] for row in rows.values()], axis=0) for key in ('power', 'windows')}
    strength = float(np.median(np.std(signal.detrend(channels['lk'], axis=0), axis=0)))
    return bins, bg, rows, strength, float(np.mean(np.std(signal.detrend(background, axis=0), axis=0))), (background_power, step / fs, width / fs)


def candidates(bins, bg, rows, windows=None):
    pool = []
    for name, data in rows.items():
        power = data['power']
        peaks = signal.find_peaks(power, distance=max(1, int(4 / np.mean(np.diff(bins)))))[0]
        for k in sorted(peaks, key=lambda index: -power[index])[:5]:
            rate = bins[k]
            tolerance = np.abs(bins - rate) < 4
            support = sum(item['power'][k] / max(1e-9, item['power'].max()) > .22 for item in rows.values())
            window_support = float(np.mean(tolerance[np.argmax(data['windows'], axis=1)]))
            bg_ratio = float(bg[k] / max(1e-9, bg.max()))
            item = dict(source=name, rate=float(rate), strength=float(power[k] / max(1e-9, power.max())),
                        spatial_support=int(support), persistence=window_support, background=bg_ratio,
                        half=float(np.interp(rate / 2, bins, power) / max(1e-9, power[k])))
            if windows is not None:
                edge, hop, length = windows
                supporting = []
                for i, nuisance in enumerate(edge):
                    local = [r['windows'][i] for channel, r in rows.items() if channel != 'fusion']
                    voices = sum(float(track[tolerance].max()) >= .82 * float(track.max()) for track in local)
                    flow = max(float(track[tolerance].max()) / max(1e-9, float(track.max())) for track in local[:2])
                    interference = float(nuisance[tolerance].max()) / max(1e-9, float(nuisance.max()))
                    if voices >= 2 and flow >= .82 and interference <= .55:
                        supporting.append(dict(start=i * hop, end=i * hop + length, channels=voices, edge_ratio=interference))
                item['windows'] = supporting
            pool.append(item)
    return pool


def analyze_one(job, with_windows=False, variants=VARIANTS):
    cv2.setNumThreads(1)
    row, archived = job
    frames, native_fs, fps = native_frames(row)
    outputs = []
    for edge, fs in variants:
        if fs > native_fs:
            continue
        start = time.perf_counter()
        bins, background, signals, motion, shake, windows = extract(frames, fs, edge, native_fs)
        outputs.append(dict(variant=f'{edge}px-{fs}Hz', candidates=candidates(bins, background, signals, windows if with_windows else None),
            seconds=time.perf_counter() - start, local_rms=motion, edge_rms=shake, decoded_frames=len(frames[::native_fs // fs]),
            source_buffer_mib=frames.nbytes / 2**20))
    return dict(id=archived['id'], ref=float(row['ref']), threshold=int(row['imci_thr']), native_fps=fps,
                v6=archived['v6'], archived_candidate=archived['candidate'], sources=outputs)


def ranking_features(row, candidate):
    c = candidate
    return [c['strength'], c['spatial_support'], c['persistence'], c['background'], min(10, c['half']),
            abs(c['rate'] - row['v6']) / 30, abs(c['rate'] / 2 - row['v6']) / 30]


def rank(rows):
    labels = []
    values = []
    groups = []
    candidates_by_row = []
    for i, row in enumerate(rows):
        variants = [source for source in row['sources'] if source['variant'] in ('320px-10Hz', '480px-10Hz', '320px-20Hz')]
        candidates_by_row.append([candidate for source in variants for candidate in source['candidates']])
        for c in candidates_by_row[-1]:
            values.append(ranking_features(row, c))
            labels.append(abs(c['rate'] - row['ref']) <= 5)
            groups.append(i)
    values, labels, groups = np.asarray(values), np.asarray(labels), np.asarray(groups)
    scores = np.zeros(len(labels))
    for train, test in GroupKFold(5).split(values, labels, groups):
        model = make_pipeline(StandardScaler(), LogisticRegression(C=.5, class_weight='balanced', max_iter=1000))
        scores[test] = model.fit(values[train], labels[train]).predict_proba(values[test])[:, 1]
    for i, row in enumerate(rows):
        selected = int(np.argmax(scores[groups == i]))
        candidate = candidates_by_row[i][selected]
        row['selected'] = candidate['rate']
        row['selected_signal'] = candidate
        row['selected_score'] = float(scores[groups == i][selected])
        row['routed'] = candidate['rate'] if scores[groups == i][selected] >= .78 and candidate['persistence'] >= .5 and candidate['background'] <= .45 else row['v6']


def summary(rows):
    metrics = {}
    for subset, group in (('all', rows), ('fast', [r for r in rows if r['ref'] >= 60]), ('under60', [r for r in rows if r['ref'] < 60])):
        metrics[subset] = {name: dict(n=len(group), mae=float(np.mean([abs(r[name] - r['ref']) for r in group])),
            within5=sum(abs(r[name] - r['ref']) <= 5 for r in group),
            false_high=sum(r[name] >= r['threshold'] > r['ref'] for r in group), false_low=sum(r[name] < r['threshold'] <= r['ref'] for r in group))
            for name in ('v6', 'selected', 'routed')}
    reports = []
    for edge, fs in VARIANTS:
        for label in ('lk', 'deformation', 'phase', 'intensity', 'fusion', 'any'):
            items = [(r, source) for r in rows for source in r['sources'] if source['variant'] == f'{edge}px-{fs}Hz']
            if not items:
                continue
            def hit(row, source):
                return any(abs(candidate['rate'] - row['ref']) <= 5 for candidate in source['candidates'] if label == 'any' or candidate['source'] == label)
            fast = [(r, s) for r, s in items if r['ref'] >= 60]
            reports.append(dict(variant=f'{edge}px-{fs}Hz', channel=label, n=len(items), hit5=sum(hit(r, s) for r, s in items),
                n_fast=len(fast), fast_hit5=sum(hit(r, s) for r, s in fast), median_compute_s=float(np.median([s['seconds'] for _, s in items])),
                median_local_rms=float(np.median([s['local_rms'] for _, s in items])), median_edge_rms=float(np.median([s['edge_rms'] for _, s in items])),
                max_source_mib=max(s['source_buffer_mib'] for _, s in items)))
    return metrics, reports


def diagnoses(rows):
    """Overlapping signatures for errors. Per-frame breathing labels are unavailable."""
    result = {}
    for row in rows:
        ref = row['ref']
        if ref < 60 or abs(ref - row['v6']) <= 5:
            continue
        by_scale = {source['variant']: [c for c in source['candidates'] if abs(c['rate'] - ref) <= 5]
                    for source in row['sources']}
        hits = [candidate for group in by_scale.values() for candidate in group]
        tags = []
        if row['archived_candidate']:
            tags.append('v6_near_reference_candidate_unselected')
        if .38 <= row['v6'] / ref <= .62:
            tags.append('v6_half_rate')
        if not hits:
            tags.append('no_near_reference_peak_in_native_screen')
        if not by_scale['320px-10Hz'] and any(by_scale.get(name) for name in ('480px-10Hz', '640px-10Hz')):
            tags.append('high_resolution_recovers_peak')
        if not by_scale['320px-10Hz'] and by_scale.get('320px-20Hz'):
            tags.append('native_20Hz_recovers_peak')
        if hits and not any(c['source'] == 'lk' for c in hits):
            tags.append('alternate_signal_needed')
        if hits and not any(c['persistence'] >= .5 and c['background'] <= .45 for c in hits):
            tags.append('candidate_fails_persistence_or_edge_check')
        result[row['id']] = dict(signatures=tags, channels=sorted({c['source'] for c in hits}))
    return dict(scope='Overlapping observable signatures. Missing clips, exact breath timing, semantics, phase cancellation and label alignment are not inferred.',
        cases=result, counts={tag: sum(tag in row['signatures'] for row in result.values())
            for tag in sorted({tag for row in result.values() for tag in row['signatures']})})


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--data', type=Path, default=ROOT.parent / 'data')
    parser.add_argument('--workers', type=int, default=4)
    args = parser.parse_args()
    with (args.data / 'vep/index.csv').open(newline='', encoding='utf-8') as fh:
        raw = list(csv.DictReader(fh))
    keys = set((args.data / 'vep/keys_dev.txt').read_text().splitlines())
    development = sorted((row for row in raw if row['key'] in keys), key=lambda row: row['key'])
    archive = json.loads((ROOT / 'results/rescue_clinical_sequences.json').read_text())['rows']
    assert len(development) == len(archive) == 137
    pairs = list(zip(development, archive, strict=True))
    fast = [(row, prior) for row, prior in pairs if float(row['ref']) >= 60]
    other = [(row, prior) for row, prior in pairs if float(row['ref']) < 60]
    chosen = fast + [other[i] for i in np.linspace(0, len(other) - 1, 16, dtype=int)]
    with ProcessPoolExecutor(max_workers=args.workers) as executor:
        records = []
        for result in executor.map(analyze_one, chosen):
            records.append(result)
            print(result['id'], len(records), '/', len(chosen), flush=True)
    rank(records)
    metrics, frontends = summary(records)
    path = ROOT / 'results/tally_frontend_dhaka.json'
    path.write_text(json.dumps(dict(scope='25 Dhaka clips at 60/min or higher and 16 systematic comparison clips from the same development roster. Subject-separated out-of-fold candidate ranking.',
        metrics=metrics, frontends=frontends, diagnoses=diagnoses(records), cases=records), indent=2, allow_nan=False) + '\n', encoding='utf-8')
    print(json.dumps(metrics, indent=2))


if __name__ == '__main__':
    main()
