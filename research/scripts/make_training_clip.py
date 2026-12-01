"""Animate a generated training mannequin with known, modest chest and abdominal motion."""

import argparse
import json
from pathlib import Path
import subprocess

import cv2
import numpy as np

from make_phantom import breath_times, waveform


W, H, FPS, SECONDS = 960, 540, 30, 62


def motion_field():
    y, x = np.mgrid[:H, :W].astype(np.float32)
    chest = np.exp(-.5 * (((x / W - .31) / .123) ** 2 + ((y / H - .33) / .145) ** 2))
    belly = np.exp(-.5 * (((x / W - .54) / .145) ** 2 + ((y / H - .45) / .135) ** 2))
    # The chest and belly lift away from the mat. Arms and background stay stable.
    lift = np.clip(.78 * chest + .96 * belly, 0, 1.15)
    spread = (x / W - .43) * (chest + belly)
    shade = .012 * (np.roll(lift, 9, axis=0) - np.roll(lift, -9, axis=0))
    return x, y, lift, spread, shade


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("image", type=Path)
    parser.add_argument("video", type=Path)
    parser.add_argument("--rate", type=float, default=54.)
    parser.add_argument("--amplitude", type=float, default=6.5)
    parser.add_argument("--shake", type=float, default=0., help="Camera translation amplitude in output pixels")
    parser.add_argument("--shake-hz", type=float, default=1.18)
    parser.add_argument("--crf", type=int, default=19)
    args = parser.parse_args()
    cv2.setNumThreads(1)
    image = cv2.imread(str(args.image))
    if image is None:
        raise ValueError(f"Cannot read {args.image.name}")
    image = cv2.resize(image, (W, H), interpolation=cv2.INTER_AREA)
    x, y, lift, spread, shade = motion_field()
    times = breath_times(args.rate, SECONDS + 2, np.random.default_rng(17), cv=.035)
    t = np.arange(SECONDS * FPS) / FPS
    amplitude = (args.amplitude * waveform(t, times)).astype(np.float32)
    encoding = [
        "ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "bgr24",
        "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-", "-an", "-c:v", "libx264",
        "-crf", str(args.crf), "-preset", "fast", "-threads", "3", "-pix_fmt", "yuv420p",
        "-movflags", "+faststart", str(args.video),
    ]
    with subprocess.Popen(encoding, stdin=subprocess.PIPE) as process:
        for seconds, gain in zip(t, amplitude, strict=True):
            frame = cv2.remap(image, (x - 2.6 * spread * gain).astype(np.float32), (y + lift * gain).astype(np.float32),
                              cv2.INTER_LINEAR, borderMode=cv2.BORDER_REFLECT)
            frame = np.clip(frame * (1 + shade[:, :, None] * gain), 0, 255).astype(np.uint8)
            if args.shake:
                phase = 2 * np.pi * args.shake_hz * seconds
                # The same breath trace can be rendered with and without this field-wide disturbance.
                camera = np.array([[1., 0., args.shake * np.sin(phase)],
                                   [0., 1., .6 * args.shake * np.sin(phase + .8)]], dtype=np.float32)
                frame = cv2.warpAffine(frame, camera, (W, H), borderMode=cv2.BORDER_REFLECT)
            process.stdin.write(frame.tobytes())
        process.stdin.close()
        if process.wait():
            raise RuntimeError("FFmpeg did not finish encoding the training clip")
    inside = times[times < 60]
    reference = float(60 / np.mean(np.diff(inside)))
    args.video.with_suffix(".json").write_text(json.dumps({
        "synthetic": True, "kind": "generated training mannequin", "ref": reference,
        "rate_nominal": args.rate, "breath_times": times[times <= SECONDS].round(4).tolist(),
        "seconds": SECONDS, "fps": FPS, "amplitude_pixels": args.amplitude,
        "event_count_first_minute": int(inside.size),
        "camera_motion": {"amplitude_pixels": args.shake, "frequency_hz": args.shake_hz} if args.shake else None,
    }, indent=2) + "\n", encoding="utf-8")
    print(f"Synthetic reference: {reference:.3f} breaths/min")


if __name__ == "__main__":
    main()
