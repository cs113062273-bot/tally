"""Synthetic breathing phantom: a procedurally textured 'blanket over a torso' that rises and falls with a
known, slightly irregular breathing pattern. No real person; free to publish. Used as the public demo sample and
for controlled robustness tests (lighting, sensor noise, camera shake).

usage: python research/scripts/make_phantom.py <out.mp4> [--rate 44] [--seconds 62] [--seed 1]
       [--light 1.0] [--noise 1.5] [--shake 0.0] [--fps 30] [--size 960x540]
Writes <out>.json with the exact breath times and the reference rate (60 / mean inter-breath interval).
"""
import argparse
import json
import subprocess

import cv2
import numpy as np


def texture(h, w, rng):
    """Colour plaid blanket (BGR float 0..1) with woven micro-texture and a soft cot sheet around it."""
    yy, xx = np.mgrid[0:h, 0:w].astype(np.float32)
    weave = 0.025 * np.sin(xx * 1.3) * np.sin(yy * 1.1)
    n = np.zeros((h, w), np.float32)
    for scale, amp in ((64, 0.04), (12, 0.025), (3, 0.03)):
        g = rng.standard_normal((h // scale + 2, w // scale + 2)).astype(np.float32)
        n += amp * cv2.resize(g, (w, h), interpolation=cv2.INTER_CUBIC)
    base = np.array([0.80, 0.86, 0.93], np.float32)        # cream
    band1 = np.array([0.50, 0.55, 0.88], np.float32)       # dusty rose
    band2 = np.array([0.78, 0.66, 0.50], np.float32)       # soft blue
    sx = (np.sin(xx * 2 * np.pi / 90) > 0.55).astype(np.float32)
    sy = (np.sin(yy * 2 * np.pi / 90) > 0.55).astype(np.float32)
    tx = (np.abs(np.sin(xx * 2 * np.pi / 90 + 1.1)) > 0.985).astype(np.float32)
    ty = (np.abs(np.sin(yy * 2 * np.pi / 90 + 1.1)) > 0.985).astype(np.float32)
    img = np.ones((h, w, 3), np.float32) * base
    img = img * (1 - 0.55 * sx[..., None]) + band1 * 0.55 * sx[..., None]
    img = img * (1 - 0.55 * sy[..., None]) + band1 * 0.55 * sy[..., None]
    img = img * (1 - 0.6 * np.maximum(tx, ty)[..., None]) + band2 * 0.6 * np.maximum(tx, ty)[..., None]
    img *= (1 + weave + n)[..., None]
    return np.clip(img, 0, 1)


def breath_times(rate, seconds, rng, cv=0.08):
    t, out = rng.uniform(0, 60 / rate), []
    while t < seconds:
        out.append(t)
        t += (60 / rate) * max(0.6, 1 + cv * rng.standard_normal())
    return np.array(out)


def waveform(t, bt):
    """Each breath: smooth rise (inhale, 40% of the cycle) and slower fall."""
    y = np.zeros_like(t)
    for i in range(len(bt)):
        t0 = bt[i]
        period = (bt[i + 1] - t0) if i + 1 < len(bt) else (bt[i] - bt[i - 1])
        u = (t - t0) / period
        m = (u >= 0) & (u < 1)
        up = m & (u < 0.4)
        dn = m & (u >= 0.4)
        y[up] = 0.5 - 0.5 * np.cos(np.pi * u[up] / 0.4)
        y[dn] = 0.5 + 0.5 * np.cos(np.pi * (u[dn] - 0.4) / 0.6)
    return y


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--rate", type=float, default=44)
    ap.add_argument("--seconds", type=float, default=62)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--light", type=float, default=1.0)
    ap.add_argument("--noise", type=float, default=1.5)
    ap.add_argument("--shake", type=float, default=0.0, help="hand-held shake amplitude, px at 960 wide")
    ap.add_argument("--fps", type=int, default=30)
    ap.add_argument("--size", default="960x540")
    a = ap.parse_args()
    W, H = map(int, a.size.split("x"))
    rng = np.random.default_rng(a.seed)
    tex = texture(H + 80, W + 80, rng)
    bt = breath_times(a.rate, a.seconds + 2, rng)
    n = int(a.seconds * a.fps)
    t = np.arange(n) / a.fps
    y = waveform(t, bt)
    yy, xx = np.mgrid[0:H + 80, 0:W + 80].astype(np.float32)
    cx, cy, rx, ry = (W + 80) * 0.52, (H + 80) * 0.55, W * 0.26, H * 0.30
    torso = np.clip(1 - ((xx - cx) / rx) ** 2 - ((yy - cy) / ry) ** 2, 0, 1) ** 1.6  # smooth dome height profile (zero slope at the rim)
    gy, gx = np.gradient(torso)
    edge = np.clip(1 - ((xx - cx) / (rx * 1.45)) ** 2 - ((yy - cy) / (ry * 1.5)) ** 2, 0, 1)
    vign = 0.82 + 0.18 * np.clip(edge * 2, 0, 1)
    proc = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24", "-s", f"{W}x{H}",
                             "-r", str(a.fps), "-i", "-", "-an", "-c:v", "libx264", "-preset", "medium", "-crf", "23",
                             "-pix_fmt", "yuv420p", "-movflags", "+faststart", a.out], stdin=subprocess.PIPE)
    sx = sy = 0.0
    for k in range(n):
        amp = 3.2 * y[k]  # chest/belly rise, px at the dome centre
        dy = -amp * torso
        dx = 0.25 * amp * torso * (xx - cx) / rx  # slight lateral expansion
        if a.shake > 0:
            sx = 0.9 * sx + a.shake * 0.45 * rng.standard_normal() + a.shake * 0.3 * np.sin(2 * np.pi * 1.7 * t[k])
            sy = 0.9 * sy + a.shake * 0.45 * rng.standard_normal() + a.shake * 0.3 * np.cos(2 * np.pi * 1.3 * t[k])
        mapx = (xx - dx + sx).astype(np.float32)
        mapy = (yy - dy + sy).astype(np.float32)
        img = cv2.remap(tex, mapx, mapy, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
        h_t = torso * (1 + 0.08 * y[k])  # dome grows a little with each breath
        lit = 0.9 + 30 * (1 + 0.08 * y[k]) * (0.3 * gx + 0.8 * gy) + 0.06 * h_t
        f = img * (np.clip(lit, 0.55, 1.15) * vign)[..., None]
        f = f[40:40 + H, 40:40 + W]
        rgb = f * 235 * a.light + 10 * a.light
        rgb += a.noise * rng.standard_normal(rgb.shape).astype(np.float32) * (1 + 2 * (a.light < 0.5))
        proc.stdin.write(np.clip(rgb, 0, 255).astype(np.uint8).tobytes())
    proc.stdin.close()
    proc.wait()
    inside = bt[(bt >= 0) & (bt <= a.seconds)]
    ref = 60 / np.mean(np.diff(inside[inside <= min(a.seconds, 60)]))
    meta = dict(rate_nominal=a.rate, ref=float(ref), breath_times=inside.round(3).tolist(), seconds=a.seconds,
                fps=a.fps, light=a.light, noise=a.noise, shake=a.shake, seed=a.seed, synthetic=True)
    json.dump(meta, open(a.out.rsplit(".", 1)[0] + ".json", "w"), indent=1)
    print(a.out, "ref", round(ref, 2))


if __name__ == "__main__":
    main()
