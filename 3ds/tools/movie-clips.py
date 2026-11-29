#!/usr/bin/env python3
"""Create PICA200-ready short or full-length movies from local Steam media."""

import argparse
from array import array
from pathlib import Path
import re
import struct
import subprocess
import sys

try:
    import numpy as np
except ImportError:
    np = None

PROFILES = {"small": (256, 144, 15), "large": (320, 180, 20)}
RATE = 32000
SCAN_RATE = 5


def ffmpeg(*args):
    return subprocess.check_output(["ffmpeg", "-nostdin", "-v", "error", *args])


def read_exact(stream, size):
    chunks = bytearray()
    while len(chunks) < size:
        piece = stream.read(size - len(chunks))
        if not piece:
            break
        chunks.extend(piece)
    return bytes(chunks)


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


def encode(source, destination, duration, profile, start, full=False):
    width, height, fps = profile
    if full:
        start = 0.0
        args = ("-i", str(source))
        limit = ()
    else:
        if start is None:
            start = motion_start(source, duration)
        args = ("-ss", str(start), "-i", str(source))
        limit = ("-frames:v", str(duration * fps))

    raw_stride = width * height * 2
    indices = tiled_indices(width, height)
    np_indices = np.asarray(indices, dtype=np.int32) if np is not None else None
    temp = destination.with_suffix(".tmp")
    frames = 0
    with temp.open("wb") as output:
        output.write(b"\0" * 20)
        proc = subprocess.Popen(
            ["ffmpeg", "-nostdin", "-v", "error", *args, "-map", "0:v:0", "-an",
             "-vf", f"fps={fps},scale={width}:{height}:flags=lanczos", *limit,
             "-c:v", "rawvideo", "-pix_fmt", "rgb565le", "-threads:v", "1", "-f", "rawvideo", "-"],
            stdout=subprocess.PIPE)
        try:
            assert proc.stdout is not None
            while True:
                chunk = read_exact(proc.stdout, raw_stride)
                if not chunk:
                    break
                if len(chunk) != raw_stride:
                    raise ValueError(f"{source.name} ended with a partial video frame")
                if np_indices is not None:
                    output.write(np.frombuffer(chunk, dtype="<u2")[np_indices].tobytes())
                else:
                    pixels = memoryview(chunk).cast("H")
                    output.write(array("H", (pixels[j] for j in indices)).tobytes())
                frames += 1
        finally:
            proc.stdout.close()
            if proc.wait() != 0:
                raise subprocess.CalledProcessError(proc.returncode, proc.args)

        if not frames or frames > 10 * 60 * fps or (not full and frames != duration * fps):
            raise ValueError(f"{source.name} produced unexpected frame count: {frames}")
        total_samples = frames * RATE // fps
        pcm_bytes = total_samples * 4
        audio = ffmpeg(*args, "-map", "0:a:0", "-vn",
                       "-af", f"aresample={RATE}:async=1:first_pts=0,apad,atrim=end_sample={total_samples}",
                       "-ac", "2", "-c:a", "pcm_s16le", "-f", "s16le", "-")
        if len(audio) != pcm_bytes:
            raise ValueError(f"{source.name} produced {len(audio)} audio bytes, expected {pcm_bytes}")
        output.write(audio)
        output.seek(0)
        output.write(struct.pack("<4s4I", b"RLM1", width, height, fps, frames))

    expected_bytes = 20 + frames * len(indices) * 2 + pcm_bytes
    if temp.stat().st_size != expected_bytes:
        raise ValueError(f"{source.name} size mismatch: {temp.stat().st_size} != {expected_bytes}")
    temp.replace(destination)
    span = f"full ({frames / fps:.2f}s, {frames} frames)" if full else f"{start:.2f}s–{start + duration:.2f}s"
    print(f"{source.name} {span} → {width}×{height} @ {fps} fps, {destination.stat().st_size:,} bytes")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="directory containing OP.mp4, ED.mp4 and LOOP.mp4")
    parser.add_argument("output", type=Path, help="destination for OP.rlm, ED.rlm and LOOP.rlm")
    parser.add_argument("--profile", choices=PROFILES, default="small")
    parser.add_argument("--full", action="store_true", help="encode full-length movies instead of excerpts")
    parser.add_argument("--seconds", type=int, choices=range(1, 13), default=6)
    parser.add_argument("--start", type=float, help="common start override in seconds")
    args = parser.parse_args()
    if sys.byteorder != "little":
        parser.error("the encoder needs a little-endian host")
    if args.full and args.start is not None:
        parser.error("--start cannot be combined with --full")
    if args.start is not None and (not 0 <= args.start < float("inf")):
        parser.error("--start must be finite and nonnegative")
    sources = [args.source / f"{name}.mp4" for name in ("OP", "ED", "LOOP")]
    for source in sources:
        if not source.is_file():
            parser.error(f"missing source: {source}")
    args.output.mkdir(parents=True, exist_ok=True)
    for source in sources:
        encode(source, args.output / f"{source.stem}.rlm", args.seconds, PROFILES[args.profile], args.start, args.full)


if __name__ == "__main__":
    main()
