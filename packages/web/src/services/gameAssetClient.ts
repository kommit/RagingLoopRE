import {
  CHART_IDS,
  CLIST_IDS,
  ChartEngine,
  parseArasuji,
  parseChartLabelList,
  parseChartTable,
  parseCreditOrBonus,
  parseGallery,
  parseKeylist,
  parseResourceDef,
  parseSaveWhitelist,
  parseScenarioScript,
  parseSoundDef,
  type ArasujiEntry,
  type CreditOrBonusLine,
  type GalleryEntry,
  type GameLanguage,
  type KeylistEntry,
  type ParsedScenarioScript,
  type ResourceRegistryData,
  type SaveWhitelistEntry,
  type SoundRegistryData,
} from '@ragingloop/core';

export interface LoadedGameMetadata {
  language: GameLanguage;
  resourceRegistry: ResourceRegistryData;
  soundRegistry: SoundRegistryData;
  chartEngine: ChartEngine;
  keylist: KeylistEntry[];
  gallery: GalleryEntry[];
  saveWhitelist: SaveWhitelistEntry[];
  arasuji: ArasujiEntry[];
  credits: CreditOrBonusLine[];
}

export class GameAssetClient {
  private readonly scenarioCache = new Map<string, ParsedScenarioScript>();
  private readonly rawTextCache = new Map<string, string>();
  private readonly metadataCache = new Map<GameLanguage, LoadedGameMetadata>();

  public async fetchTextAsset(lang: GameLanguage, name: string): Promise<string> {
    const key = `${lang}:${name}`;
    const cached = this.rawTextCache.get(key);
    if (cached !== undefined) return cached;

    const res = await fetch(`/api/scripts/${lang}/${encodeURIComponent(name)}`);
    if (!res.ok) {
      throw new Error(`Failed to load TextAsset "${name}" (${lang}): HTTP ${res.status}`);
    }
    const text = await res.text();
    this.rawTextCache.set(key, text);
    return text;
  }

  public async preloadScenario(lang: GameLanguage, scriptName: string): Promise<ParsedScenarioScript> {
    const key = `${lang}:${scriptName}`;
    const cached = this.scenarioCache.get(key);
    if (cached) return cached;

    const raw = await this.fetchTextAsset(lang, scriptName);
    const parsed = parseScenarioScript(scriptName, raw);
    this.scenarioCache.set(key, parsed);
    return parsed;
  }

  /**
   * Preload all main & extra scenario scripts for instant synchronous `ScenarioVM` cross-file `#JumpF` execution!
   */
  public async preloadCoreScenarios(
    lang: GameLanguage,
    onProgress?: (loaded: number, total: number, currentName: string) => void,
  ): Promise<void> {
    const scripts = [
      'scenario01_start',
      'scenario02_victim',
      'scenario03_chiemi',
      'scenario04_immigrate',
      'scenario05_rikako',
      'scenario06_haru',
      'scenario07_last',
      'scenario08_bad',
      'gameover',
      'gameover_sp',
      'chart_unlock',
      'extra01_haruchie',
      'extra02_kiyorika',
      'extra03_hisayasu',
      'extra04_chikaharu',
      'extra05_mitsuji',
    ];
    let done = 0;
    await Promise.all(
      scripts.map(async (name) => {
        await this.preloadScenario(lang, name);
        done++;
        onProgress?.(done, scripts.length, name);
      }),
    );
  }

  public getCachedScenario(lang: GameLanguage, scriptName: string): ParsedScenarioScript {
    const cached = this.scenarioCache.get(`${lang}:${scriptName}`);
    if (!cached) {
      throw new Error(`Scenario "${scriptName}" (${lang}) was not preloaded before VM execution`);
    }
    return cached;
  }

  public async loadMetadata(lang: GameLanguage): Promise<LoadedGameMetadata> {
    const cached = this.metadataCache.get(lang);
    if (cached) return cached;

    const [
      resDefRaw,
      soundDefRaw,
      keylistRaw,
      galleryRaw,
      whitelistRaw,
      arasujiRaw,
      creditRaw,
      chartRaws,
      clistRaws,
    ] = await Promise.all([
      this.fetchTextAsset(lang, 'resourcedef'),
      this.fetchTextAsset(lang, 'sounddef'),
      this.fetchTextAsset(lang, 'keylist'),
      this.fetchTextAsset(lang, 'gallery'),
      this.fetchTextAsset(lang, 'save_whitelist'),
      this.fetchTextAsset(lang, 'arasuji'),
      this.fetchTextAsset(lang, 'credit'),
      Promise.all(CHART_IDS.map((cid) => this.fetchTextAsset(lang, cid.toLowerCase()))),
      Promise.all(CLIST_IDS.map((cname) => this.fetchTextAsset(lang, cname))),
    ]);

    const resourceRegistry = parseResourceDef(resDefRaw);
    const soundRegistry = parseSoundDef(soundDefRaw);
    const charts = CHART_IDS.map((cid, idx) => parseChartTable(cid, chartRaws[idx]));
    const clists = clistRaws.map((raw) => parseChartLabelList(raw));
    const saveWhitelist = parseSaveWhitelist(whitelistRaw);

    const chartEngine = new ChartEngine({
      language: lang,
      charts,
      clists,
      saveWhitelist,
    });

    const meta: LoadedGameMetadata = {
      language: lang,
      resourceRegistry,
      soundRegistry,
      chartEngine,
      keylist: parseKeylist(keylistRaw, lang),
      gallery: parseGallery(galleryRaw),
      saveWhitelist,
      arasuji: parseArasuji(arasujiRaw),
      credits: parseCreditOrBonus(creditRaw),
    };

    this.metadataCache.set(lang, meta);
    return meta;
  }

  public async loadBonusLines(bonusName: string): Promise<CreditOrBonusLine[]> {
    const raw = await this.fetchTextAsset('en', bonusName);
    return parseCreditOrBonus(raw);
  }
}

export function getImageUrl(assetPath: string, lang: GameLanguage): string {
  return `/api/image?path=${encodeURIComponent(assetPath)}&lang=${encodeURIComponent(lang)}`;
}

export function getMovieUrl(movieName: string, lang: GameLanguage): string {
  const prefix = lang === 'en' ? 'EN/Movies' : 'Movies';
  return `/api/streaming/${prefix}/${encodeURIComponent(movieName)}.mp4`;
}
