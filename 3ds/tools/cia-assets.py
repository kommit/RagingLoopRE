#!/usr/bin/env python3
"""Generate 3DS Home Menu icon (48x48), banner (256x128), and banner audio (<3s WAV) from local game assets."""

import argparse
import math
from pathlib import Path
import struct
import wave
from PIL import Image, ImageDraw


def make_icon(ui_sheet: Image.Image, out_path: Path):
    # High-res source is 2048x2048:
    # Werewolf + Haruaki/Chiemi/Rikako cluster sits around (60, 380, 1210, 1120)
    # Logo sits around (1300, 690, 1820, 895)
    icon = Image.new("RGBA", (48, 48), (18, 20, 30, 255))
    draw = ImageDraw.Draw(icon)
    # Subtle crimson radial/top glow
    mist = ui_sheet.crop((30, 80, 1200, 250)).resize((48, 18), Image.Resampling.LANCZOS)
    icon.alpha_composite(mist, (0, 0))
    # Crop werewolf + Rikako/Haruaki focal portrait
    art = ui_sheet.crop((140, 380, 1180, 1120)).resize((48, 35), Image.Resampling.LANCZOS)
    icon.alpha_composite(art, (0, 6))
    # Dark bottom band + crisp mini logo
    draw.rectangle((0, 35, 47, 47), fill=(12, 16, 24, 235))
    logo = ui_sheet.crop((1305, 695, 1815, 890)).resize((44, 16), Image.Resampling.LANCZOS)
    icon.alpha_composite(logo, (2, 31))
    # Clean 1px inner border for 3DS Home Menu tile framing
    draw.rectangle((0, 0, 47, 47), outline=(170, 36, 52, 255), width=1)
    icon.convert("RGBA").save(out_path)


def make_banner(ui_sheet: Image.Image, out_path: Path):
    # 3DS banner canvas is 256x128
    banner = Image.new("RGBA", (256, 128), (242, 240, 245, 255))
    mist = ui_sheet.crop((0, 74, 1800, 240)).resize((270, 28), Image.Resampling.LANCZOS)
    banner.alpha_composite(mist, (-7, 0))
    art = ui_sheet.crop((0, 380, 1235, 1128)).resize((182, 110), Image.Resampling.LANCZOS)
    banner.alpha_composite(art, (-4, 18))
    logo = ui_sheet.crop((1300, 690, 1820, 895)).resize((104, 41), Image.Resampling.LANCZOS)
    banner.alpha_composite(logo, (147, 52))
    draw = ImageDraw.Draw(banner)
    draw.rectangle((0, 122, 255, 127), fill=(18, 24, 36, 255))
    draw.rectangle((0, 0, 255, 127), outline=(150, 32, 48, 255), width=2)
    banner.save(out_path)


def make_wav(audio_dir: Path, out_path: Path):
    rate = 32000
    max_frames = int(2.4 * rate)
    fade_frames = int(0.35 * rate)
    tsv_file = audio_dir / "audio.tsv"
    bin_file = audio_dir / "audio.bin"

    if tsv_file.is_file() and bin_file.is_file():
        for line in tsv_file.read_text(encoding="utf-8").splitlines():
            cols = line.split("\t")
            if cols[0] == "se/17" and cols[4] == "pcm":
                offset, size, sample_rate, channels, total_frames = (
                    int(cols[1]), int(cols[2]), int(cols[3]), int(cols[5]), int(cols[6])
                )
                take = min(total_frames, int(1.6 * sample_rate))
                fade = min(take // 3, int(0.30 * sample_rate))
                with bin_file.open("rb") as f:
                    f.seek(offset)
                    raw = f.read(take * channels * 2)
                samples = list(struct.unpack(f"<{take * channels}h", raw))
                mono = []
                for i in range(take):
                    s = sum(samples[i * channels + ch] for ch in range(channels)) // channels
                    if i >= take - fade:
                        pos = i - (take - fade)
                        s = int(round(s * 0.5 * (1.0 + math.cos(math.pi * (pos + 1) / fade))))
                    mono.append(s)
                with wave.open(str(out_path), "wb") as w:
                    w.setnchannels(1)
                    w.setsampwidth(2)
                    w.setframerate(sample_rate)
                    w.writeframes(struct.pack(f"<{len(mono)}h", *mono))
                return

    # Fallback silent/gentle chime if audio.bin hasn't been built yet
    samples = []
    frames = int(1.2 * rate)
    for i in range(frames):
        t = i / rate
        env = math.exp(-3.2 * t) * (1.0 - math.exp(-40.0 * t))
        val = int(9000 * env * (0.65 * math.sin(2 * math.pi * 523.25 * t) + 0.35 * math.sin(2 * math.pi * 783.99 * t)))
        samples.extend((val, val))
    with wave.open(str(out_path), "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(struct.pack(f"<{len(samples)}h", *samples))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ui-sheet", type=Path, help="path to ui/n_back02.png")
    parser.add_argument("--audio-dir", type=Path, default=Path("local/full/audio"), help="path to local/full/audio directory")
    parser.add_argument("--out-dir", type=Path, help="output directory for cia-icon.png, cia-banner.png, cia-banner.wav")
    parser.add_argument("--romfs-rsf", nargs=3, metavar=("BASE_RSF", "ROMFS_DIR", "OUT_RSF"),
                        help="write an RSF copy with RomFs RootPath set to ROMFS_DIR")
    args = parser.parse_args()

    if args.romfs_rsf:
        base_rsf, romfs_dir, out_rsf = (Path(p) for p in args.romfs_rsf)
        body = base_rsf.read_text(encoding="utf-8")
        romfs_block = f'\nRomFs:\n  RootPath                : "{romfs_dir.resolve()}"\n'
        out_rsf.parent.mkdir(parents=True, exist_ok=True)
        out_rsf.write_text(body + romfs_block, encoding="utf-8")

    if args.out_dir:
        if not args.ui_sheet or not args.ui_sheet.is_file():
            parser.error(f"missing --ui-sheet: {args.ui_sheet}")
        args.out_dir.mkdir(parents=True, exist_ok=True)
        with Image.open(args.ui_sheet) as src:
            sheet = src.convert("RGBA")
            make_icon(sheet, args.out_dir / "cia-icon.png")
            make_banner(sheet, args.out_dir / "cia-banner.png")
        make_wav(args.audio_dir, args.out_dir / "cia-banner.wav")


if __name__ == "__main__":
    main()
