"""Build cropped PICA textures and bitmap font pages from local inputs."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import struct
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont

plan, output, work, tex3ds = (Path(x) for x in sys.argv[1:])
data = json.loads(plan.read_text())
full = bool(data.get("full"))
output.mkdir(parents=True, exist_ok=True)
work.mkdir(parents=True, exist_ok=True)


def convert(paths, name, texture_format, atlas=False):
    args = [str(tex3ds), "-f", texture_format, "-z", "auto"]
    if atlas:
        args += ["--atlas", "--border", "edge"]
    subprocess.run(args + ["-o", str(output / (name + ".t3x"))] + [str(p) for p in paths],
                   check=True, stdout=subprocess.DEVNULL)


def images(pool):
    rows = []
    groups = {}
    tasks = []
    backgrounds = set(data.get("backgroundKeys", []))
    untrimmed = set(data.get("untrimmedKeys", []))
    for key, filename in data["images"].items():
        with Image.open(filename) as src:
            image = src.convert("RGBA")
        if key in backgrounds or (not full and key.startswith("b")):
            image = image.resize((400, 225), Image.Resampling.LANCZOS)
            name = "bg" + key[1:]
            png = work / (name + ".png")
            image.save(png)
            tasks.append(pool.submit(convert, [png], name, "rgb565"))
            rows.append((key, name, 0, 0, 0, 400, 225))
            continue

        # Resize first so the crop offsets still use the original anchor.
        ratio = min(5 / 16, 1022 / max(image.size))
        w, h = (max(1, round(v * ratio)) for v in image.size)
        image = image.resize((w, h), Image.Resampling.LANCZOS)
        bounds = image.getchannel("A").getbbox()
        if key in untrimmed:
            x = y = 0
        elif bounds:
            x, y, _, _ = bounds
            image = image.crop(bounds)
        else:
            x = y = 0
            image = Image.new("RGBA", (1, 1))
        png = work / (key + ".png")
        image.save(png)
        group = str(Path(filename).parent) if full else ""
        groups.setdefault(group, []).append((key, png, x, y, image.width, image.height))

    sheet = 0
    for parts in groups.values():
        group = []
        pixels = 0

        def emit(group, sheet):
            name = f"bust{sheet}"
            tasks.append(pool.submit(convert, [p[1] for p in group], name, "rgba4", atlas=True))
            for index, (key, _, x, y, w, h) in enumerate(group):
                rows.append((key, name, index, x, y, w, h))

        for part in parts:
            area = (part[4] + 2) * (part[5] + 2)
            if group and (len(group) == 8 or (full and pixels + area > 200000)):
                emit(group, sheet)
                sheet += 1
                group = []
                pixels = 0
            group.append(part)
            pixels += area
        if group:
            emit(group, sheet)
            sheet += 1

    for task in tasks:
        task.result()
    return rows


def font_pages(display=False):
    size = 14 if full and not display else 16
    font_path = data["displayFont" if display else "font"]
    faces = []
    fallbacks = [] if display else data.get("fallbackFonts", [])
    for filename, index in [(font_path, 0), *fallbacks]:
        with TTFont(filename, fontNumber=index) as source:
            chars = source.getBestCmap()
        faces.append((filename, ImageFont.truetype(filename, size, index=index), chars))
    glyphs = ([chr(cp) for cp in sorted(faces[0][2]) if chr(cp).isprintable()] if display
              else sorted(set(data["text"]) - {"\n", "\r", "\t"}))
    missing = [c for c in glyphs if not any(ord(c) in chars for _, _, chars in faces)]
    if missing:
        details = {f"U+{ord(c):04X} {c}": data.get("glyphLocations", {}).get(c) for c in missing}
        raise ValueError(f"Missing font glyphs: {details}")
    cell = 32 if display else 20
    cols, rows = 1024 // cell, 512 // cell
    page_count = (len(glyphs) + cols * rows - 1) // (cols * rows)
    if not full and page_count > 1:
        raise ValueError("Font exceeds one sample sheet")
    glyph_rows = []
    fallback = {}
    for page in range(page_count):
        atlas = Image.new("RGBA", (1024, 512))
        draw = ImageDraw.Draw(atlas)
        for i, char in enumerate(glyphs[page * cols * rows:(page + 1) * cols * rows]):
            x, y = i % cols * cell, i // cols * cell
            for face, (filename, font, chars) in enumerate(faces):
                if ord(char) in chars:
                    break
            if face:
                fallback.setdefault(Path(filename).name, []).append(f"U+{ord(char):04X}")
            width = max(1, round(font.getlength(char)))
            if width > cell:
                raise ValueError(f"Glyph advance exceeds cell: {char!r}")
            left, top, right, bottom = font.getbbox(char, anchor="ls")
            px = min(max(1, -left), cell - right)
            baseline = min(max(20 if display else size, -top), cell - bottom)
            if px + left < 0 or baseline + top < 0:
                raise ValueError(f"Glyph bounds exceed cell: {char!r}")
            draw.text((x + px, y + baseline), char, font=font, fill=(255, 255, 255, 255), anchor="ls")
            prefix = f"{ord(char)}\t{page}\t" if full else f"{ord(char)}\t"
            glyph_rows.append(f"{prefix}{x}\t{y}\t{width}\n")
        name = f"font-display-{page}" if display else f"font14-{page}" if full else "font"
        atlas.save(work / (name + ".png"))
        convert([work / (name + ".png")], name, "la4")
    index = "font-display.tsv" if display else "font14-pages.tsv" if full else "font.tsv"
    (output / index).write_text("".join(glyph_rows), encoding="ascii")
    return len(glyphs), page_count, fallback


def validate_textures(rows):
    # Tex3DSi_Header and Tex3DSi_SubTexture in citro3d/source/tex3ds.c.
    formats = {3: 16, 4: 16, 9: 8}  # RGB565, RGBA4, LA4
    sheets = {}
    for file in output.glob("*.t3x"):
        with file.open("rb") as binary:
            count, geometry, pixel_format, mips = struct.unpack("<HBBB", binary.read(5))
            width = 8 << (geometry & 7)
            height = 8 << ((geometry >> 3) & 7)
            if not count or width > 1024 or height > 1024 or geometry & 0xc0 or mips:
                raise ValueError(f"Invalid texture header: {file.name}")
            entries = []
            for _ in range(count):
                w, h, *uv = struct.unpack("<6H", binary.read(12))
                if not w or not h or max(w, h, *uv) > 1024:
                    raise ValueError(f"Invalid texture coordinates: {file.name}")
                entries.append((w, h))
            if len(binary.read(4)) != 4:
                raise ValueError(f"Missing texture payload: {file.name}")
        sheets[file.stem] = (entries, width * height * formats[pixel_format] // 8)
    for key, name, index, _, _, w, h in rows:
        if sheets[name][0][index] != (w, h):
            raise ValueError(f"Atlas entry differs from resized crop: {key}")
    return {name: size for name, (_, size) in sheets.items()}


glyph_count, page_count, fallback = font_pages()
if data.get("fontOnly"):
    print(f"{glyph_count} glyphs at 14px in {page_count} page(s)")
    sys.exit(0)

with ThreadPoolExecutor(max_workers=min(6, os.cpu_count() or 1) if full else 1) as executor:
    rows = images(executor)
(output / "images.tsv").write_text(
    "".join("\t".join(map(str, row)) + "\n" for row in rows), encoding="utf-8")
if full:
    display_glyphs, display_pages, _ = font_pages(display=True)
    sheets = validate_textures(rows)
    (output / "texture-report.json").write_text(json.dumps({
        "imageCount": len(rows), "sheets": len(sheets), "glyphs": glyph_count, "fontPages": page_count,
        "displayFontGlyphs": display_glyphs, "displayFontPages": display_pages, "displayFontCellPx": 32,
        "fallbackGlyphs": fallback, "linearBytesBySheet": sheets,
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"{len(rows)} texture entries, {glyph_count} glyphs at {14 if full else 16}px in {page_count} page(s)")
