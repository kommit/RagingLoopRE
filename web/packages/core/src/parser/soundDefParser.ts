import { splitCrLfLines } from './scenarioParser.js';

export interface SoundEntry {
  id: number;
  category: 'BGM' | 'SE';
  sourceType: string;
  clipName: string;
  resourcePath: string;
  normalizedResourcePath: string;
}

export interface SoundRegistryData {
  bgm: Map<number, SoundEntry>;
  se: Map<number, SoundEntry>;
}

/**
 * 1:1 port of `SoundController.Awake()` (`sounddef`).
 */
export function parseSoundDef(rawContent: string): SoundRegistryData {
  const bgm = new Map<number, SoundEntry>();
  const se = new Map<number, SoundEntry>();
  const lines = splitCrLfLines(rawContent);

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith('//') || trimmed.startsWith('#')) {
      continue;
    }
    const cols = trimmed.split(',');
    if (cols.length < 4) {
      throw new Error(`Invalid sounddef row: ${line}`);
    }
    const [catRaw, sourceType, clipName, idStr] = cols;
    const id = Number.parseInt(idStr.trim(), 10);
    if (Number.isNaN(id)) {
      throw new Error(`Invalid sounddef ID in row: ${line}`);
    }
    if (catRaw !== 'BGM' && catRaw !== 'SE') {
      throw new Error(`Unknown sounddef category "${catRaw}" in row: ${line}`);
    }
    const resourcePath = `sound/${clipName}`;
    const entry: SoundEntry = {
      id,
      category: catRaw,
      sourceType,
      clipName,
      resourcePath,
      normalizedResourcePath: resourcePath.toLowerCase(),
    };
    if (catRaw === 'BGM') {
      bgm.set(id, entry);
    } else {
      se.set(id, entry);
    }
  }

  return { bgm, se };
}
