#!/usr/bin/env python3
"""Create short, PICA200-ready movie clips from local Steam media."""

import argparse
from array import array
from pathlib import Path
import re
import struct
import subprocess
import sys

PROFILES = {"small": (256, 144, 15), "large": (320, 180, 20)}
RATE = 32000
SCAN_RATE = 5


def ffmpeg(*args):
    return subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", *args])


def motion_start(source, duration):
    stats = ffmpeg("-i", str(source), "-an", "-vf",
                   f"fps={SCAN_RATE},scale=160:90,signalstats,metadata=print:key=lavfi.signalstats.YDIF:file=-",
                   "-f", "null", "-")
    motion = [float(value) for value in re.findall(rb"YDIF=([0-9.]+)", stats)]
    span = duration * SCAN_RATE
    if len(motion) < span:
        raise ValueError(f"{source.name} is shorter than the requested excerpt")
    # Prefer a sustained high-motion section, based on changes in frame luminance.
    sums = [0.0]
    for value in motion:
        sums.append(sums[-1] + value)
    first = max(range(len(motion) - span + 1), key=lambda i: sums[i + span] - sums[i])
    return first / SCAN_RATE


def tiled_indices(width, height):
    # The GPU stores each 8x8 tile in Morton order, then proceeds left to right.
    intra = [((i & 1) | ((i >> 1) & 2) | ((i >> 2) & 4),
              ((i >> 1) & 1) | ((i >> 2) & 2) | ((i >> 3) & 4)) for i in range(64)]
    return [min(y + dy, height - 1) * width + x + dx
            for y in range(0, height, 8) for x in range(0, width, 8) for dx, dy in intra]


def encode(source, destination, duration, profile, start):
    width, height, fps = profile
    frames = duration * fps
    pcm_bytes = duration * RATE * 4
    if start is None:
        start = motion_start(source, duration)
    args = ("-ss", str(start), "-i", str(source))
    video = ffmpeg(*args, "-map", "0:v:0", "-an", "-vf",
                   f"fps={fps},scale={width}:{height}:flags=lanczos",
                   "-frames:v", str(frames), "-c:v", "rawvideo", "-pix_fmt", "rgb565le",
                   "-threads:v", "1", "-f", "rawvideo", "-")
    audio = ffmpeg(*args, "-map", "0:a:0", "-vn", "-af", f"aresample={RATE}:async=1:first_pts=0,apad",
                   "-t", str(duration), "-ac", "2", "-c:a", "pcm_s16le", "-f", "s16le", "-")
    stride = width * height * 2
    if len(video) != frames * stride or len(audio) != pcm_bytes:
        raise ValueError(f"{source.name} has incomplete video or audio in the requested excerpt")

    indices = tiled_indices(width, height)
    temp = destination.with_suffix(".tmp")
    with temp.open("wb") as output:
        output.write(struct.pack("<4s4I", b"RLM1", width, height, fps, frames))
        for i in range(0, len(video), stride):
            pixels = memoryview(video)[i:i + stride].cast("H")
            tiled = array("H", (pixels[j] for j in indices))
            output.write(tiled.tobytes())
        output.write(audio)
    temp.replace(destination)
    print(f"{source.name} {start:.2f}s–{start + duration:.2f}s → "
          f"{width}×{height} @ {fps} fps, {destination.stat().st_size:,} bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="directory containing OP.mp4, ED.mp4 and LOOP.mp4")
    parser.add_argument("output", type=Path, help="destination for OP.rlm, ED.rlm and LOOP.rlm")
    parser.add_argument("--profile", choices=PROFILES, default="small")
    parser.add_argument("--seconds", type=int, choices=range(1, 13), default=6)
    parser.add_argument("--start", type=float, help="common start override in seconds")
    args = parser.parse_args()
    if sys.byteorder != "little":
        parser.error("the encoder needs a little-endian host")
    if args.start is not None and (not 0 <= args.start < float("inf")):
        parser.error("--start must be finite and nonnegative")
    sources = [args.source / f"{name}.mp4" for name in ("OP", "ED", "LOOP")]
    for source in sources:
        if not source.is_file():
            parser.error(f"missing source: {source}")
    args.output.mkdir(parents=True, exist_ok=True)
    for source in sources:
        encode(source, args.output / f"{source.stem}.rlm", args.seconds, PROFILES[args.profile], args.start)


if __name__ == "__main__":
    main()
