import type {
  ParsedScenarioScript,
  ResourceRegistryData,
  SoundRegistryData,
} from '../parser/index.js';
import { findMatchingBranchLine, type ScriptLoader } from '../vm/index.js';

export interface LookaheadAssets {
  /** StreamingAssets image paths without extension (e.g. `background/bg_022`, `01/body_01`, `01/1_eye`) */
  images: string[];
  /** Audio manifest virtual paths (lowercase normalized, e.g. `voice/00001_01`, `sound/bgm001`, `sound/se22`) */
  audio: string[];
  /** SpriteStudio control prefab paths (e.g. `ss/n_date/day_move_0511_Control`) */
  spriteStudios: string[];
  /** Movie base names (e.g. `OP`, `ED`, `LOOP`) */
  movies: string[];
}

export interface LookaheadOptions {
  scriptName: string;
  lineIndex: number;
  /** Maximum number of blocking yield points (dialogues / waits / choices) to scan ahead per branch (default 12) */
  maxYieldDepth?: number;
  /** Maximum total AST lines inspected across all branches (default 1500) */
  maxScannedLines?: number;
  loadScript: ScriptLoader;
  resourceRegistry: ResourceRegistryData;
  soundRegistry: SoundRegistryData;
}

interface BranchCursor {
  scriptName: string;
  lineIndex: number;
  yieldDepth: number;
  /** Track `slot -> charId` along this branch so `#ImgFaceAdv` / `#ImgItem` resolve the right character's parts! */
  slotCharIds: Array<number | null>;
}

/**
 * Multi-branch non-mutating static lookahead preloader for `@ragingloop/core`.
 * Scans up to `maxYieldDepth` steps ahead from `(scriptName, lineIndex)`, automatically splitting across
 * `#Select`, `#SelectLimited`, `#JumpC`, and `#If/#Else` branches to eliminate network/decode stalls on user clicks.
 */
export function collectLookaheadAssets(
  options: LookaheadOptions,
  initialSlotCharIds: ReadonlyArray<number | null> = [],
): LookaheadAssets {
  const maxYieldDepth = options.maxYieldDepth ?? 12;
  const maxScannedLines = options.maxScannedLines ?? 1500;
  const { loadScript, resourceRegistry, soundRegistry } = options;

  const images = new Set<string>();
  const audio = new Set<string>();
  const spriteStudios = new Set<string>();
  const movies = new Set<string>();

  const bestDepthAtSite = new Map<string, number>();
  const queue: BranchCursor[] = [
    {
      scriptName: options.scriptName,
      lineIndex: Math.max(0, options.lineIndex),
      yieldDepth: 0,
      slotCharIds: Array.from({ length: 10 }, (_, idx) => initialSlotCharIds[idx] ?? null),
    },
  ];

  const scriptCache = new Map<string, ParsedScenarioScript>();
  const getScript = (name: string): ParsedScenarioScript | null => {
    if (!name) return null;
    const cached = scriptCache.get(name);
    if (cached) return cached;
    try {
      const loaded = loadScript(name);
      scriptCache.set(name, loaded);
      return loaded;
    } catch {
      return null;
    }
  };

  let scannedCount = 0;

  while (queue.length > 0 && scannedCount < maxScannedLines) {
    const cursor = queue.shift()!;
    const script = getScript(cursor.scriptName);
    if (!script) continue;

    let idx = cursor.lineIndex;
    let depth = cursor.yieldDepth;
    const slotChars = [...cursor.slotCharIds];

    while (idx < script.lines.length && depth < maxYieldDepth && scannedCount < maxScannedLines) {
      const visitKey = `${cursor.scriptName}:${idx}`;
      const prevBest = bestDepthAtSite.get(visitKey);
      if (prevBest !== undefined && prevBest <= depth) {
        break;
      }
      bestDepthAtSite.set(visitKey, depth);
      scannedCount++;

      const node = script.lines[idx];
      if (node.type === 'text') {
        idx++;
        continue;
      }

      const p = node.payload;
      switch (p.kind) {
        case 'ImgBack': {
          const bg = resourceRegistry.backgrounds.get(p.bgId);
          if (bg) images.add(bg);
          break;
        }
        case 'ImgBustAdv':
        case 'ImgBustXY':
        case 'ImgBust': {
          slotChars[p.slot] = p.charId;
          const body = resourceRegistry.characters.get(p.charId);
          if (body) images.add(body);
          break;
        }
        case 'ImgBustOff':
        case 'ImgBustOffAdv': {
          slotChars[p.slot] = null;
          break;
        }
        case 'ImgFaceAdv': {
          const charId = slotChars[p.slot];
          if (charId !== null && charId !== undefined) {
            const brow = resourceRegistry.brows.get(charId)?.[p.brow];
            if (brow) images.add(brow);
            const eye = resourceRegistry.eyes.get(charId)?.[p.eye];
            if (eye) images.add(eye);
            if (p.shutEye >= 0) {
              const shut = resourceRegistry.eyes.get(charId)?.[p.shutEye];
              if (shut) images.add(shut);
            }
            const mouth = resourceRegistry.mouths.get(charId)?.[p.mouth];
            if (mouth) images.add(mouth);
            const col = resourceRegistry.colors.get(charId)?.[p.faceColor];
            if (col) images.add(col);
          }
          break;
        }
        case 'ImgItem': {
          if (p.visible !== 0) {
            const charId = slotChars[p.slot];
            if (charId !== null && charId !== undefined) {
              const item = resourceRegistry.items.get(charId)?.[p.itemSlot - 1];
              if (item) images.add(item);
            }
          }
          break;
        }
        case 'SpriteStudioOn': {
          slotChars[p.slot] = null;
          const ss = resourceRegistry.spriteStudios.get(p.ssId);
          if (ss) spriteStudios.add(ss);
          break;
        }
        case 'MesSta': {
          if (p.voiceId) {
            audio.add(`voice/${p.voiceId.toLowerCase()}`);
          }
          break;
        }
        case 'MesEnd': {
          depth++;
          break;
        }
        case 'Bgm': {
          if (p.bgmId !== null) {
            const entry = soundRegistry.bgm.get(p.bgmId);
            if (entry) audio.add(entry.normalizedResourcePath);
          }
          break;
        }
        case 'Se': {
          const entry = soundRegistry.se.get(p.seId);
          if (entry) audio.add(entry.normalizedResourcePath);
          break;
        }
        case 'Movie': {
          if (p.movieName) movies.add(p.movieName);
          depth++;
          break;
        }
        case 'Bonus': {
          if (p.voiceId) {
            audio.add(`voice/${p.voiceId.toLowerCase()}`);
          }
          depth++;
          break;
        }
        case 'Wait':
        case 'WipeIn':
        case 'WipeOut': {
          if (p.duration > 0) depth++;
          break;
        }
        case 'Select':
        case 'SelectLimited': {
          // Choice counts as 1 yield boundary; continue scanning subsequent `#JumpC` / `#If` lines
          // with slightly reduced remaining depth so EVERY branch's opening resources are preloaded!
          depth++;
          break;
        }
        case 'Jump': {
          const targetIdx = script.labels.get(p.label);
          if (targetIdx !== undefined) {
            idx = targetIdx;
            continue;
          }
          idx = script.lines.length;
          continue;
        }
        case 'JumpF': {
          const targetScript = getScript(p.scriptName);
          const targetIdx = targetScript?.labels.get(p.label) ?? 0;
          if (targetScript) {
            queue.push({
              scriptName: p.scriptName,
              lineIndex: targetIdx,
              yieldDepth: depth,
              slotCharIds: [...slotChars],
            });
          }
          idx = script.lines.length;
          continue;
        }
        case 'JumpC': {
          // Fork: enqueue jump target branch AND continue fallthrough branch!
          const targetIdx = script.labels.get(p.label);
          if (targetIdx !== undefined) {
            queue.push({
              scriptName: cursor.scriptName,
              lineIndex: targetIdx,
              yieldDepth: depth,
              slotCharIds: [...slotChars],
            });
          }
          break;
        }
        case 'If': {
          // Fork: enqueue `#Else` / `#EndIf` false branch so both true & false paths are preloaded!
          try {
            const altIdx = findMatchingBranchLine(script, idx, true);
            queue.push({
              scriptName: cursor.scriptName,
              lineIndex: altIdx + 1,
              yieldDepth: depth,
              slotCharIds: [...slotChars],
            });
          } catch {
            // Ignore malformed branch bounds during best-effort preload
          }
          break;
        }
        case 'Else': {
          // True branch finishes at matching `#EndIf`
          try {
            const endIfIdx = findMatchingBranchLine(script, idx, false);
            idx = endIfIdx + 1;
            continue;
          } catch {
            // Fall through
          }
          break;
        }
        case 'End':
          idx = script.lines.length;
          continue;
        default:
          break;
      }

      idx++;
    }
  }

  return {
    images: Array.from(images),
    audio: Array.from(audio),
    spriteStudios: Array.from(spriteStudios),
    movies: Array.from(movies),
  };
}
