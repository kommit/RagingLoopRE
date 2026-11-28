"""Extract the non-empty Unity 2018.3 Texture2D images from the local game."""
import json
from pathlib import Path
import re
import struct
import sys

from PIL import Image

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "web/tools"))
from extract_assets import parse_serialized_file, read_aligned_string

game, output = (Path(arg) for arg in sys.argv[1:])
output.mkdir(parents=True, exist_ok=True)
report = {"images": [], "emptyFontTextures": []}
serialized = sorted(set(game.glob("*.assets")) | {
    path for path in game.glob("level*") if re.fullmatch(r"level\d+", path.name)
})
for asset in serialized:
    data, objects = parse_serialized_file(asset)
    if not data[20:].startswith(b"2018.3.10f1\x00"):
        raise ValueError(f"Unexpected Unity texture layout: {asset.name}")
    for pid, (offset, size, class_id) in sorted(objects.items()):
        if class_id != 28:
            continue
        obj = data[offset:offset + size]
        name, fields = read_aligned_string(obj, 0)
        width, height, length, format_id, mips = struct.unpack_from("<5I", obj, fields + 8)
        record = {"container": asset.name, "pathId": pid, "name": name,
                  "width": width, "height": height, "format": format_id}
        if width == height == length == 0 and name == "Font Texture":
            report["emptyFontTextures"].append(record)
            continue
        images, dimension = struct.unpack_from("<2I", obj, fields + 36)
        if not (1 <= width <= 8192 and 1 <= height <= 8192 and mips == images == 1 and dimension == 2):
            raise ValueError(f"Unsupported image layout: {record}")
        inline, = struct.unpack_from("<I", obj, fields + 76)
        payload = fields + 80
        if inline:
            pixels = obj[payload:payload + inline]
        else:
            stream_offset, stream_size = struct.unpack_from("<2I", obj, payload)
            stream_name, _ = read_aligned_string(obj, payload + 8)
            if Path(stream_name).name != stream_name:
                raise ValueError(f"Invalid texture resource path: {stream_name}")
            with (game / stream_name).open("rb") as source:
                source.seek(stream_offset)
                pixels = source.read(stream_size)
            record["stream"] = stream_name
            record["offset"] = stream_offset
        if len(pixels) != length:
            raise ValueError(f"Short texture payload: {record}")
        if format_id == 4 and length == width * height * 4:
            image = Image.frombytes("RGBA", (width, height), pixels)
        elif format_id in (10, 12) and length == ((width + 3) // 4) * ((height + 3) // 4) * (8 if format_id == 10 else 16):
            image = Image.frombytes("RGBA", (width, height), pixels, "bcn",
                                    (1, "DXT1") if format_id == 10 else (3, "DXT5"))
        else:
            raise ValueError(f"Unsupported texture format or length: {record}")
        relative = asset.name + "-" + str(pid) + ".png"
        image.transpose(Image.Transpose.FLIP_TOP_BOTTOM).save(output / relative)
        report["images"].append({**record, "file": relative})
if not report["images"]:
    raise ValueError("No embedded game images found")
(output / "index.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
