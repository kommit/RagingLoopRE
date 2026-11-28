#!/usr/bin/env python3
"""
M0 Asset Extractor for Raging Loop (Unity 2018.3.10f1, SerializedFile v17).

Extracts from proprietary Steam installation into git-ignored `assets_extracted/`:
1. All 112 TextAssets (`script/*`, `script_en/*`, etc.) via `globalgamemanagers` ResourceManager
2. `audio_manifest.json` for all 21,575 AudioClips (`voice/*`, `sound/*`) with exact byte offsets,
   sizes, durations, sample counts, FMOD FSB5 loop points, and Vorbis setup CRC32s
3. `vorbis_headers.json` containing pre-extracted Vorbis setup packet bytes and mode_blockflag
   tables for the 24 CRC32s used in `resources.resource` (enabling zero-transcode Ogg streaming)
4. Embedded TTF fonts (`mgenplus-1p-regular.ttf`, `neythal-regular.ttf`)
5. Symlink `assets_extracted/streaming` -> Steam `StreamingAssets`
"""

from __future__ import annotations

import base64
import json
import os
import struct
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = ROOT_DIR / "assets_extracted"

FSB5_FREQUENCIES = {
    1: 8000,
    2: 11000,
    3: 11025,
    4: 16000,
    5: 22050,
    6: 24000,
    7: 32000,
    8: 44100,
    9: 48000,
}


class BitReader:
    """LSB-first Vorbis bitpack reader to extract mode_blockflag from Vorbis setup packet."""

    def __init__(self, data: bytes):
        self.data = data
        self.bit_pos = 0
        self.total_bits = len(data) * 8

    def read_bits(self, n: int) -> int:
        if self.bit_pos + n > self.total_bits:
            raise EOFError("Unexpected end of Vorbis setup packet")
        val = 0
        for i in range(n):
            byte_idx = (self.bit_pos + i) >> 3
            bit_idx = (self.bit_pos + i) & 7
            if self.data[byte_idx] & (1 << bit_idx):
                val |= 1 << i
        self.bit_pos += n
        return val


def ilog(x: int) -> int:
    ret = 0
    while x > 0:
        ret += 1
        x >>= 1
    return ret


def parse_vorbis_mode_blockflags(setup_packet: bytes) -> list[int]:
    """
    Parse the end or full structure of a Vorbis setup header (\x05vorbis...) to extract
    `vorbis_mode_blockflag` for exact Ogg granulepos calculation.
    Note: Vorbis setup header ends with:
      - mode_count_minus_1 (6 bits)
      - for each mode:
          blockflag (1 bit), windowtype (16 bits == 0), transformtype (16 bits == 0), mapping (8 bits)
      - framing_flag (1 bit == 1)
      - zero padding to byte boundary!
    Scanning from the end is deterministic and fast because windowtype==0 and transformtype==0
    give 32 consecutive zero bits per mode right before mapping(8) + framing(1)!
    """
    assert setup_packet[:7] == b"\x05vorbis", "Invalid Vorbis setup header magic"
    total_bits = len(setup_packet) * 8

    # Find the highest set bit in the final byte(s) — that's the framing_flag = 1!
    last_set_bit = -1
    for bpos in range(total_bits - 1, 56, -1):
        if setup_packet[bpos >> 3] & (1 << (bpos & 7)):
            # Verify all bits after bpos in the last byte are 0 (padding)
            last_set_bit = bpos
            break
    if last_set_bit < 0:
        raise ValueError("No framing bit found in Vorbis setup header")

    def get_bits_at(bit_offset: int, n: int) -> int:
        val = 0
        for i in range(n):
            bp = bit_offset + i
            if setup_packet[bp >> 3] & (1 << (bp & 7)):
                val |= 1 << i
        return val

    # Each mode entry is 1 + 16 + 16 + 8 = 41 bits.
    # Before the modes is 6-bit (mode_count - 1).
    for mode_count in range(1, 65):
        modes_start = last_set_bit - 41 * mode_count
        count_start = modes_start - 6
        if count_start < 56:
            break
        if get_bits_at(count_start, 6) + 1 != mode_count:
            continue
        valid = True
        blockflags: list[int] = []
        for m in range(mode_count):
            m_off = modes_start + m * 41
            bf = get_bits_at(m_off, 1)
            win = get_bits_at(m_off + 1, 16)
            tr = get_bits_at(m_off + 17, 16)
            mp = get_bits_at(m_off + 33, 8)
            if win != 0 or tr != 0 or mp >= 16:
                valid = False
                break
            blockflags.append(bf)
        if valid:
            return blockflags

    raise ValueError("Could not parse mode_blockflags from Vorbis setup packet")


def parse_serialized_file(path: Path) -> tuple[bytes, dict[int, tuple[int, int, int]]]:
    data = path.read_bytes()
    meta_size, file_size, version, data_offset = struct.unpack(">IIII", data[:16])
    if version != 17:
        raise ValueError(f"Expected SerializedFile v17, got v{version} in {path}")
    pos = 20
    end_str = data.index(b"\x00", pos)
    pos = end_str + 1
    _target_platform, enable_type_tree = struct.unpack("<iB", data[pos : pos + 5])
    pos += 5
    type_count = struct.unpack("<i", data[pos : pos + 4])[0]
    pos += 4
    types: list[int] = []
    for _ in range(type_count):
        class_id = struct.unpack("<i", data[pos : pos + 4])[0]
        pos += 7  # class_id(4) + is_stripped(1) + script_type_idx(2)
        if class_id == 114:
            pos += 16
        pos += 16  # oldTypeHash
        if enable_type_tree:
            nodes_count, str_buf_size = struct.unpack("<ii", data[pos : pos + 8])
            pos += 8 + nodes_count * 24 + str_buf_size
        types.append(class_id)

    obj_count = struct.unpack("<i", data[pos : pos + 4])[0]
    pos += 4
    objs: dict[int, tuple[int, int, int]] = {}
    for _ in range(obj_count):
        pos = (pos + 3) & ~3
        path_id, byte_start, byte_size, type_id = struct.unpack("<qIIi", data[pos : pos + 20])
        pos += 20
        objs[path_id] = (data_offset + byte_start, byte_size, types[type_id])
    return data, objs


def read_aligned_string(buf: bytes, pos: int) -> tuple[str, int]:
    slen = struct.unpack("<i", buf[pos : pos + 4])[0]
    pos += 4
    s = buf[pos : pos + slen].decode("utf-8", errors="replace")
    pos = (pos + slen + 3) & ~3
    return s, pos


def parse_resource_manager(ggm_data: bytes, ggm_objs: dict[int, tuple[int, int, int]]) -> dict[int, list[str]]:
    """Return mapping of pathID (in fileID==5 resources.assets) -> list of virtual resource paths."""
    pid_to_paths: dict[int, list[str]] = {}
    for _pid, (off, sz, cid) in ggm_objs.items():
        if cid != 147:
            continue
        buf = ggm_data[off : off + sz]
        count = struct.unpack("<i", buf[:4])[0]
        pos = 4
        for _ in range(count):
            vpath, pos = read_aligned_string(buf, pos)
            file_id, target_pid = struct.unpack("<iq", buf[pos : pos + 12])
            pos += 12
            if file_id == 5:
                pid_to_paths.setdefault(target_pid, []).append(vpath)
    return pid_to_paths


def parse_fsb5_header(res_fp, offset: int) -> dict:
    res_fp.seek(offset)
    hdr = res_fp.read(512)
    magic, version, num_samples, shdr_size, name_size, data_size, mode = struct.unpack("<4s6I", hdr[:28])
    if magic != b"FSB5" or mode != 15:
        raise ValueError(f"Invalid FSB5 Vorbis header at {offset}: magic={magic!r} mode={mode}")
    if 60 + shdr_size <= len(hdr):
        shdr = hdr[60 : 60 + shdr_size]
    else:
        res_fp.seek(offset + 60)
        shdr = res_fp.read(shdr_size)

    val = struct.unpack("<Q", shdr[:8])[0]
    next_chunk = val & 1
    freq_idx = (val >> 1) & 0xF
    ch_bits = (val >> 5) & 0x3
    data_off = ((val >> 7) & 0x7FFFFFF) * 16
    pcm_samples = (val >> 34) & 0x3FFFFFFF

    channels_map = {0: 1, 1: 2, 2: 6, 3: 8}
    channels = channels_map.get(ch_bits, 1)
    frequency = FSB5_FREQUENCIES.get(freq_idx, 44100)

    loop_start = None
    loop_end = None
    vorbis_crc32 = None
    cpos = 8
    while next_chunk and cpos + 4 <= len(shdr):
        chdr = struct.unpack("<I", shdr[cpos : cpos + 4])[0]
        cpos += 4
        next_chunk = chdr & 1
        csz = (chdr >> 1) & 0xFFFFFF
        ctyp = (chdr >> 25) & 0x7F
        cdata = shdr[cpos : cpos + csz]
        cpos += csz
        if ctyp == 1 and len(cdata) >= 4:  # CHANNELS override
            channels = cdata[0]
        elif ctyp == 2 and len(cdata) >= 4:  # FREQUENCY override
            frequency = struct.unpack("<I", cdata[:4])[0]
        elif ctyp == 3 and len(cdata) >= 8:  # LOOP
            loop_start, loop_end = struct.unpack("<II", cdata[:8])
        elif ctyp == 11 and len(cdata) >= 4:  # VORBISDATA
            vorbis_crc32 = struct.unpack("<I", cdata[:4])[0]

    audio_data_offset = offset + 60 + shdr_size + name_size + data_off
    audio_data_size = data_size - data_off
    return {
        "samples": pcm_samples,
        "fsbChannels": channels,
        "fsbFrequency": frequency,
        "loopStart": loop_start,
        "loopEnd": loop_end,
        "vorbisCrc32": vorbis_crc32,
        "packetsOffset": audio_data_offset,
        "packetsSize": audio_data_size,
    }


def main() -> None:
    game_data_dir = os.environ.get("GAME_DATA_DIR")
    if not game_data_dir:
        sys.exit("Set GAME_DATA_DIR to your Steam installation's ragingloop_Data directory")
    game_data = Path(game_data_dir)
    if not game_data.exists():
        print(f"Error: Steam game data directory not found: {game_data}", file=sys.stderr)
        sys.exit(1)

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    scripts_out = OUT_DIR / "scripts"
    fonts_out = OUT_DIR / "fonts"
    scripts_out.mkdir(parents=True, exist_ok=True)
    fonts_out.mkdir(parents=True, exist_ok=True)

    print("1. Parsing globalgamemanagers & resources.assets ...")
    ggm_data, ggm_objs = parse_serialized_file(game_data / "globalgamemanagers")
    res_data, res_objs = parse_serialized_file(game_data / "resources.assets")
    pid_to_paths = parse_resource_manager(ggm_data, ggm_objs)

    # Extract TextAssets (class 49)
    text_count = 0
    for pid, (off, sz, cid) in sorted(res_objs.items()):
        if cid != 49:
            continue
        buf = res_data[off : off + sz]
        name, pos = read_aligned_string(buf, 0)
        blen = struct.unpack("<i", buf[pos : pos + 4])[0]
        raw_bytes = buf[pos + 4 : pos + 4 + blen]
        vpaths = pid_to_paths.get(pid, [f"unmapped/{name}"])
        for vp in vpaths:
            dest = scripts_out / vp
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(raw_bytes)
        text_count += 1
    print(f"   Extracted {text_count} TextAssets into {scripts_out}")

    # Extract Fonts (class 128)
    font_count = 0
    for pid, (off, sz, cid) in sorted(res_objs.items()):
        if cid != 128:
            continue
        buf = res_data[off : off + sz]
        name, pos = read_aligned_string(buf, 0)
        # Locate embedded TTF/OTF data: after 64-byte font metadata header in Unity 2018.3
        font_data_len = struct.unpack("<i", buf[pos + 64 : pos + 68])[0]
        font_bytes = buf[pos + 68 : pos + 68 + font_data_len]
        ext = ".otf" if font_bytes[:4] == b"OTTO" else ".ttf"
        dest = fonts_out / f"{name}{ext}"
        dest.write_bytes(font_bytes)
        font_count += 1
        print(f"   Extracted font {dest.name} ({len(font_bytes):,} bytes)")

    # Extract AudioClip manifest (class 83) + inspect FSB5 headers
    print("2. Building audio_manifest.json from 21,575 AudioClips + FSB5 headers ...")
    audio_clips: dict[str, dict] = {}
    used_crcs: set[int] = set()
    res_stream_path = game_data / "resources.resource"
    with res_stream_path.open("rb") as res_fp:
        for pid, (off, sz, cid) in sorted(res_objs.items()):
            if cid != 83:
                continue
            buf = res_data[off : off + sz]
            name, pos = read_aligned_string(buf, 0)
            load_type, channels, frequency, bits_per_sample, length = struct.unpack(
                "<iiiif", buf[pos : pos + 20]
            )
            pos += 20
            pos += 4  # isTrackerFormat + align4
            pos += 8  # subsoundIndex(4) + flags(3) + align4
            source, pos = read_aligned_string(buf, pos)
            m_offset, m_size, comp_fmt = struct.unpack("<QQi", buf[pos : pos + 20])
            fsb_info = parse_fsb5_header(res_fp, m_offset)
            if fsb_info["vorbisCrc32"] is not None:
                used_crcs.add(fsb_info["vorbisCrc32"])

            vpaths = pid_to_paths.get(pid, [f"unmapped/{name}"])
            entry = {
                "name": name,
                "offset": m_offset,
                "size": m_size,
                "packetsOffset": fsb_info["packetsOffset"],
                "packetsSize": fsb_info["packetsSize"],
                "duration": round(length, 6),
                "channels": channels,
                "frequency": frequency,
                "samples": fsb_info["samples"],
                "vorbisCrc32": fsb_info["vorbisCrc32"],
            }
            if fsb_info["loopStart"] is not None:
                entry["loopStart"] = fsb_info["loopStart"]
                entry["loopEnd"] = fsb_info["loopEnd"]
            for vp in vpaths:
                audio_clips[vp] = entry

    manifest_path = OUT_DIR / "audio_manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "version": 1,
                "resourceFile": str(res_stream_path),
                "totalClips": len(audio_clips),
                "clips": audio_clips,
            },
            ensure_ascii=False,
            separators=(",", ":"),
        ),
        encoding="utf-8",
    )
    print(f"   Wrote {len(audio_clips):,} clips to {manifest_path} ({manifest_path.stat().st_size:,} bytes)")

    # Export Vorbis setup headers for the used CRC32s
    tools_vorbis = ROOT_DIR / ".tools"
    if (tools_vorbis / "vorbis_headers.py").exists():
        sys.path.insert(0, str(tools_vorbis))
        import vorbis_headers  # type: ignore

        vh_export: dict[str, dict] = {}
        missing_crcs = []
        for crc in sorted(used_crcs):
            setup_bytes = vorbis_headers.lookup.get(crc)
            if setup_bytes is None:
                missing_crcs.append(hex(crc))
                continue
            blockflags = parse_vorbis_mode_blockflags(setup_bytes)
            vh_export[str(crc)] = {
                "crcHex": hex(crc),
                "blockflags": blockflags,
                "setupBase64": base64.b64encode(setup_bytes).decode("ascii"),
            }
        if missing_crcs:
            raise RuntimeError(f"Missing Vorbis setup headers for CRCs: {missing_crcs}")
        vh_path = OUT_DIR / "vorbis_headers.json"
        vh_path.write_text(json.dumps(vh_export, indent=2), encoding="utf-8")
        print(f"   Exported {len(vh_export)} Vorbis codebook setup headers to {vh_path}")

    # Create symlink to StreamingAssets
    streaming_link = OUT_DIR / "streaming"
    streaming_target = game_data / "StreamingAssets"
    if streaming_link.is_symlink() or streaming_link.exists():
        streaming_link.unlink()
    streaming_link.symlink_to(streaming_target)
    print(f"3. Linked {streaming_link} -> {streaming_target}")
    print("All M0 assets extracted successfully!")


if __name__ == "__main__":
    main()
