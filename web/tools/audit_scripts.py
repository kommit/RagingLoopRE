#!/usr/bin/env python3
"""
Static audit scanner for all extracted Raging Loop scenario scripts (`script/` and `script_en/`).
Enumerates every `#` command, parameter arity, inline `%` tag, and malformed/dirty line.
"""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRIPTS_ROOT = ROOT_DIR / "assets_extracted" / "scripts"

SCENARIO_PREFIXES = ("scenario", "extra", "gameover", "chart_unlock", "test")
STRICT_CMD_RE = re.compile(r"^#([A-Za-z_][A-Za-z0-9_]*)\((.*)\)$")
TOLERANT_CMD_RE = re.compile(r"^#([A-Za-z_][A-Za-z0-9_]*)(?:\((.*?)\)|([^()]*)\))(.*)$")


def is_scenario_file(name: str) -> bool:
    return name.startswith(SCENARIO_PREFIXES)


def main() -> None:
    for folder in ("script", "script_en"):
        base = SCRIPTS_ROOT / folder
        if not base.exists():
            print(f"Folder missing: {base}")
            continue

        cmd_counts: Counter[str] = Counter()
        cmd_arities: dict[str, set[int]] = defaultdict(set)
        dirty_lines: list[dict] = []
        pct_tags: Counter[str] = Counter()
        files = sorted(p for p in base.iterdir() if p.is_file())
        scenario_files = [p for p in files if is_scenario_file(p.name)]

        for fp in scenario_files:
            raw_text = fp.read_bytes().decode("utf-8")
            lines = [ln.rstrip("\r") for ln in (raw_text.split("\r\n") if "\r\n" in raw_text else raw_text.split("\n"))]
            for idx, line in enumerate(lines):
                stripped = line.rstrip(" ")
                if stripped.startswith("#"):
                    m_strict = STRICT_CMD_RE.match(stripped)
                    if m_strict:
                        cmd, raw_args = m_strict.group(1), m_strict.group(2)
                        arity = 0 if raw_args == "" else len(raw_args.split(","))
                        cmd_counts[cmd] += 1
                        cmd_arities[cmd].add(arity)
                    else:
                        dirty_lines.append({"file": fp.name, "line": idx + 1, "raw": line})
                else:
                    # Scan % inline tags using Message.cs rule
                    s = re.sub(r"(%dot\()(.+?)(\))", r"%dts\2%dte", line)
                    j = 0
                    while j < len(s):
                        if s[j] == "%":
                            pct_tags[s[j : j + 4]] += 1
                            j += 4
                        else:
                            j += 1

        print(f"=== {folder}: {len(files)} total files, {len(scenario_files)} scenario files ===")
        print(f"Distinct # commands: {len(cmd_counts)}")
        for cmd, cnt in sorted(cmd_counts.items()):
            print(f"  #{cmd}: count={cnt}, arities={sorted(cmd_arities[cmd])}")
        print(f"Dirty # lines ({len(dirty_lines)}):")
        for d in dirty_lines:
            print(f"  {d['file']}:{d['line']} -> {d['raw']!r}")
        print(f"Inline % tags ({len(pct_tags)}): {dict(sorted(pct_tags.items()))}")
        print()


if __name__ == "__main__":
    main()
