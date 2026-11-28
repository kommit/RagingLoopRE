import { parseChartTable, type ParsedChartGraph } from './chartParser.js';
import { parseResourceDef, type ResourceRegistryData } from './resourceDefParser.js';
import { parseScenarioScript, splitCrLfLines } from './scenarioParser.js';
import { parseSoundDef, type SoundRegistryData } from './soundDefParser.js';
import type { ParsedScenarioScript } from './ast.js';

export interface ChartLabelListItem {
  scriptName: string;
  label: string;
}

export interface SaveWhitelistEntry {
  chapterTitle: string;
  label: string;
}

export interface KeylistEntry {
  id: number;
  title: string;
  rawBody: string;
  bodyLines: string[];
}

export interface GalleryEntry {
  index: number; // 1..73
  flagId: number;
  bgResourceId: number;
  thumbnailPath: string;
}

export interface ArasujiEntry {
  id: number;
  chapter: number;
  section: number;
  characters: [string, string, string, string, string, string];
  loopTop: string;
  loopBottom: string;
}

export interface CreditOrBonusLine {
  lineIndex: number;
  kind: 'header' | 'text' | 'blank';
  text: string;
}

export interface DownloadEntry {
  url: string;
  crcHex: string;
}

export function parseChartLabelList(rawContent: string): ChartLabelListItem[] {
  const items: ChartLabelListItem[] = [];
  for (const line of splitCrLfLines(rawContent)) {
    if (line.trim().length === 0) continue;
    const [scriptName, label] = line.split('\t');
    if (scriptName === undefined || label === undefined) {
      throw new Error(`Invalid clist TSV line: ${line}`);
    }
    items.push({ scriptName, label });
  }
  return items;
}

export function parseSaveWhitelist(rawContent: string): SaveWhitelistEntry[] {
  const items: SaveWhitelistEntry[] = [];
  for (const line of splitCrLfLines(rawContent)) {
    if (line.trim().length === 0) continue;
    const commaIdx = line.indexOf(',');
    if (commaIdx < 0) {
      throw new Error(`Invalid save_whitelist CSV line: ${line}`);
    }
    items.push({
      chapterTitle: line.slice(0, commaIdx),
      label: line.slice(commaIdx + 1),
    });
  }
  return items;
}

/**
 * Port of `KeylistScene.SceneStart()` supporting both `,` (`script/keylist`) and `%,` (`script_en/keylist`).
 */
export function parseKeylist(rawContent: string, language?: 'ja' | 'en'): KeylistEntry[] {
  const entries: KeylistEntry[] = [];
  const lines = splitCrLfLines(rawContent);
  const useEnDelimiter = language === 'en' || (language === undefined && rawContent.includes('%,'));

  for (const line of lines) {
    if (line.trim().length === 0) continue;
    const parts = useEnDelimiter ? line.split('%,') : line.split(',');
    if (parts.length < 3) {
      throw new Error(`Invalid keylist row: ${line}`);
    }
    const id = Number.parseInt(parts[0].trim(), 10);
    if (Number.isNaN(id)) {
      throw new Error(`Invalid key ID in keylist row: ${line}`);
    }
    const title = parts[1];
    const rawBody = useEnDelimiter ? parts.slice(2).join('%,') : parts.slice(2).join(',');
    entries.push({
      id,
      title,
      rawBody,
      bodyLines: rawBody.split('@n'),
    });
  }
  return entries;
}

export function parseGallery(rawContent: string): GalleryEntry[] {
  const entries: GalleryEntry[] = [];
  let idx = 1;
  for (const line of splitCrLfLines(rawContent)) {
    if (line.trim().length === 0) continue;
    const [flagStr, bgIdStr] = line.split(',');
    const flagId = Number.parseInt(flagStr, 10);
    const bgResourceId = Number.parseInt(bgIdStr, 10);
    if (Number.isNaN(flagId) || Number.isNaN(bgResourceId)) {
      throw new Error(`Invalid gallery CSV row: ${line}`);
    }
    const numStr = `${Math.floor(idx / 10)}${idx % 10}`;
    entries.push({
      index: idx,
      flagId,
      bgResourceId,
      thumbnailPath: `thumb/albumTmb_${numStr}`,
    });
    idx++;
  }
  return entries;
}

export function parseArasuji(rawContent: string): ArasujiEntry[] {
  const entries: ArasujiEntry[] = [];
  for (const line of splitCrLfLines(rawContent)) {
    if (line.trim().length === 0) continue;
    const cols = line.split(',');
    if (cols.length < 10) {
      throw new Error(`Invalid arasuji row: ${line}`);
    }
    const id = Number.parseInt(cols[0], 10);
    const chapter = Number.parseInt(cols[1], 10);
    const section = Number.parseInt(cols[2], 10);
    if (Number.isNaN(id) || Number.isNaN(chapter) || Number.isNaN(section)) {
      throw new Error(`Invalid numeric fields in arasuji row: ${line}`);
    }
    const [loopTop = '', loopBottom = ''] = cols[9].split(':');
    entries.push({
      id,
      chapter,
      section,
      characters: [cols[3], cols[4], cols[5], cols[6], cols[7], cols[8]],
      loopTop,
      loopBottom,
    });
  }
  return entries;
}

export function parseCreditOrBonus(rawContent: string): CreditOrBonusLine[] {
  const lines = splitCrLfLines(rawContent);
  const out: CreditOrBonusLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('//')) continue;
    if (line.startsWith('%r')) {
      out.push({ lineIndex: i, kind: 'header', text: line.slice(2) });
    } else if (line.length === 0) {
      out.push({ lineIndex: i, kind: 'blank', text: '' });
    } else {
      out.push({ lineIndex: i, kind: 'text', text: line });
    }
  }
  return out;
}

export function parseDownloadManifest(rawContent: string): DownloadEntry[] {
  const entries: DownloadEntry[] = [];
  for (const line of splitCrLfLines(rawContent)) {
    if (line.trim().length === 0) continue;
    const [url, crcHex] = line.split(',');
    if (!url || !crcHex) {
      throw new Error(`Invalid download manifest row: ${line}`);
    }
    entries.push({ url: url.trim(), crcHex: crcHex.trim() });
  }
  return entries;
}

export type ParsedGameAsset =
  | { assetKind: 'scenario'; data: ParsedScenarioScript }
  | { assetKind: 'resourcedef'; data: ResourceRegistryData }
  | { assetKind: 'sounddef'; data: SoundRegistryData }
  | { assetKind: 'chart'; data: ParsedChartGraph }
  | { assetKind: 'clist'; data: ChartLabelListItem[] }
  | { assetKind: 'save_whitelist'; data: SaveWhitelistEntry[] }
  | { assetKind: 'keylist'; data: KeylistEntry[] }
  | { assetKind: 'gallery'; data: GalleryEntry[] }
  | { assetKind: 'arasuji'; data: ArasujiEntry[] }
  | { assetKind: 'credit_or_bonus'; data: CreditOrBonusLine[] }
  | { assetKind: 'download'; data: DownloadEntry[] };

/**
 * Unified dispatcher capable of parsing any of the 111 business TextAssets under `script/` and `script_en/`.
 */
export function parseGameTextAsset(virtualPath: string, rawContent: string): ParsedGameAsset {
  const parts = virtualPath.replace(/\\/g, '/').split('/');
  const baseName = parts[parts.length - 1];
  const folder = parts.length >= 2 ? parts[parts.length - 2] : 'script';
  const language: 'ja' | 'en' = folder === 'script_en' ? 'en' : 'ja';

  if (
    baseName.startsWith('scenario') ||
    baseName.startsWith('extra') ||
    baseName.startsWith('gameover') ||
    baseName === 'chart_unlock' ||
    baseName === 'test'
  ) {
    return { assetKind: 'scenario', data: parseScenarioScript(baseName, rawContent) };
  }
  if (baseName === 'resourcedef') {
    return { assetKind: 'resourcedef', data: parseResourceDef(rawContent) };
  }
  if (baseName === 'sounddef') {
    return { assetKind: 'sounddef', data: parseSoundDef(rawContent) };
  }
  if (/^c0[0-7]_01$/i.test(baseName)) {
    return { assetKind: 'chart', data: parseChartTable(baseName.toUpperCase(), rawContent) };
  }
  if (/^clist0[0-7]$/i.test(baseName)) {
    return { assetKind: 'clist', data: parseChartLabelList(rawContent) };
  }
  if (baseName === 'save_whitelist') {
    return { assetKind: 'save_whitelist', data: parseSaveWhitelist(rawContent) };
  }
  if (baseName === 'keylist') {
    return { assetKind: 'keylist', data: parseKeylist(rawContent, language) };
  }
  if (baseName === 'gallery') {
    return { assetKind: 'gallery', data: parseGallery(rawContent) };
  }
  if (baseName === 'arasuji') {
    return { assetKind: 'arasuji', data: parseArasuji(rawContent) };
  }
  if (baseName === 'credit' || /^bonus\d+$/i.test(baseName)) {
    return { assetKind: 'credit_or_bonus', data: parseCreditOrBonus(rawContent) };
  }
  if (baseName === 'download') {
    return { assetKind: 'download', data: parseDownloadManifest(rawContent) };
  }

  throw new Error(`Unrecognized game TextAsset virtual path: "${virtualPath}"`);
}
