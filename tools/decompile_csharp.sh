#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
GAME_DATA_DIR="${GAME_DATA_DIR:-/run/media/kommit/DATA/SteamLibrary/steamapps/common/レイジングループ/ragingloop_Data}"
MANAGED_DIR="$GAME_DATA_DIR/Managed"
DLL_PATH="$MANAGED_DIR/Assembly-CSharp.dll"
OUT_DIR="$ROOT_DIR/reference_csharp"
TOOLS_DIR="$ROOT_DIR/.tools/ilspycmd"

if [ ! -f "$DLL_PATH" ]; then
  echo "Error: Assembly-CSharp.dll not found at $DLL_PATH" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

if command -v ilspycmd >/dev/null 2>&1; then
  ILSPY_CMD=(ilspycmd)
else
  ILSPY_DLL="$(find "$TOOLS_DIR" -name 'ilspycmd.dll' 2>/dev/null | head -n 1 || true)"
  if [ -z "$ILSPY_DLL" ]; then
    echo "Error: ilspycmd not found in PATH or $TOOLS_DIR." >&2
    echo "Download ilspycmd nupkg and extract into $TOOLS_DIR first." >&2
    exit 1
  fi
  # Pick matching installed runtime roll-forward so .NET 8/9/10 runtime works without SDK
  ILSPY_CMD=(dotnet --roll-forward Major "$ILSPY_DLL")
fi

echo "Decompiling $DLL_PATH -> $OUT_DIR ..."
"${ILSPY_CMD[@]}" -p -o "$OUT_DIR" -r "$MANAGED_DIR" "$DLL_PATH"
echo "Done. Generated $(find "$OUT_DIR" -name '*.cs' | wc -l) C# files."
