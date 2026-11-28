"""Build cropped PICA textures and a 16px bitmap font from local inputs."""
import json
from pathlib import Path
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont

plan, output, work, tex3ds = (Path(x) for x in sys.argv[1:])
data = json.loads(plan.read_text())
output.mkdir(parents=True, exist_ok=True)
work.mkdir(parents=True, exist_ok=True)


def convert(paths, name, format, atlas=False):
    args = [str(tex3ds), "-f", format, "-z", "auto"]
    if atlas:
        args += ["--atlas", "--border", "edge"]
    subprocess.run(args + ["-o", str(output / (name + ".t3x"))] + [str(p) for p in paths],
                   check=True, stdout=subprocess.DEVNULL)


rows = []
parts = []
for key, filename in data["images"].items():
    image = Image.open(filename).convert("RGBA")
    x = y = 0
    if key.startswith("b"):
        image = image.resize((400, 225), Image.Resampling.LANCZOS)
        name = "bg" + key[1:]
        png = work / (name + ".png")
        image.save(png)
        convert([png], name, "rgb565")
        rows.append((key, name, 0, x, y, 400, 225))
        continue

    # Resize first so the cropped offsets still use the same anchor as the Web.
    w, h = (max(1, round(v * 5 / 16)) for v in image.size)
    image = image.resize((w, h), Image.Resampling.LANCZOS)
    bounds = image.getchannel("A").getbbox()
    if bounds:
        x, y, _, _ = bounds
        image = image.crop(bounds)
    else:
        image = Image.new("RGBA", (1, 1))
    png = work / (key + ".png")
    image.save(png)
    parts.append((key, png, x, y, image.width, image.height))

# Separate power-of-two atlases keep each scene's loaded texture set bounded.
for base in range(0, len(parts), 8):
    group = parts[base:base + 8]
    name = f"bust{base // 8}"
    convert([p[1] for p in group], name, "rgba4", atlas=True)
    for index, (key, _, x, y, w, h) in enumerate(group):
        rows.append((key, name, index, x, y, w, h))

(output / "images.tsv").write_text(
    "".join("\t".join(map(str, row)) + "\n" for row in rows), encoding="utf-8")

font_path = data["font"]
font = ImageFont.truetype(font_path, 16)
cmap = TTFont(font_path).getBestCmap()
glyphs = sorted(set(data["text"]) - {"\n", "\r", "\t"})
missing = [c for c in glyphs if ord(c) not in cmap]
if missing:
    raise ValueError(f"Missing font glyphs: {missing!r}")
cell = 20
cols = 50
atlas = Image.new("RGBA", (1024, 512))
draw = ImageDraw.Draw(atlas)
glyph_rows = []
for i, char in enumerate(glyphs):
    x, y = i % cols * cell, i // cols * cell
    if y + cell > 512:
        raise ValueError("Font exceeds one sheet")
    width = max(1, round(font.getlength(char)))
    draw.text((x + 1, y + 16), char, font=font, fill=(255, 255, 255, 255), anchor="ls")
    glyph_rows.append(f"{ord(char)}\t{x}\t{y}\t{width}\n")
atlas.save(work / "font.png")
convert([work / "font.png"], "font", "la4")
(output / "font.tsv").write_text("".join(glyph_rows), encoding="ascii")
print(f"{len(rows)} texture entries, {len(glyphs)} glyphs at 16px")
