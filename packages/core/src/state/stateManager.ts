import {
  BACKLOG_CAPACITY,
  GLOBAL_FLAGS,
  ITEM_SLOT_COUNT,
  SAVE_SLOT_COUNT,
  STAGE_SLOT_COUNT,
} from './gameConstants.js';

export type GameLanguage = 'ja' | 'en';

export interface UserSettings {
  /** 0..4 (default 2; in OptionScene, UI slider index = 4 - messageSpeed) */
  messageSpeed: number;
  /** 0..4 (default 2) */
  autoSpeed: number;
  /** 0..4 (default 2 -> volume = 0.25 * bgmVolume) */
  bgmVolume: number;
  /** 0..4 (default 2 -> volume = 0.25 * seVolume) */
  seVolume: number;
  /** Per-character channel ID -> 0..4 (default 2) */
  voiceVolume: Record<number, number>;
  /** Message box opacity 0..4 (default 2 -> alpha = 0.25 * opacity, or scaled in Web UI) */
  opacity: number;
  vibration: boolean;
  buttonHide: boolean;
  allSkip: boolean;
  systemSound: boolean;
  rubyMode: boolean;
  activate: boolean;
}

export interface SaveSlotMeta {
  slot: number;
  active: boolean;
  lastChartLabel: string;
  lastSaveLabel: string;
  lastMes: string;
  dateString: string;
  scriptName: string;
}

/**
 * Global cross-save persistent state (1:1 with `SaveData.CommonData` + `SaveData.Flag` / `ReadLabel` / `ReadChapter`).
 * Note: In `MainScene.cs`, `#FlagCON` / `#FlagCOFF` / `#CmpC` operate on `FlagType.Global` (`globalFlags`)!
 */
export interface GlobalState {
  saveVersion: number;
  language: GameLanguage;
  settings: UserSettings;
  /** Sparse set of true `FlagType.Global` (`#FlagCON` / `#CmpC`) integer IDs */
  globalFlags: Set<number>;
  /** Label name -> read status (`0` = unread, `1` = read normal, `2` = read in secret/revelation mode) */
  readLabels: Map<string, 1 | 2>;
  /** Script name -> Set of read `#MesSta` line indices */
  readLines: Map<string, Set<number>>;
  unlockedBonuses: Set<string>;
  unlockedTrophies: Set<number>;
  slotMeta: SaveSlotMeta[];
}

export interface BustSlotState {
  slot: number;
  active: boolean;
  kind: 'none' | 'bust' | 'spritestudio';
  charId: number | null;
  spriteStudioId: number | null;
  x: number;
  y: number;
  yAuto: boolean;
  rotation: number;
  scalePercent: number;
  alphaPercent: number;
  zOrderOverride: number | null;
  face: {
    brow: number;
    eye: number;
    mouth: number;
    faceColor: number;
    shutEye: number;
  } | null;
  /** 10 item sub-slots (1-based `itemSlot` in `#ImgItem(slot, itemSlot, visible)` stored at `[itemSlot]`) */
  items: boolean[];
  anim: {
    animType: number;
    vector: number;
    speed: number;
    velocity: number;
  } | null;
  transition: {
    fadeFrames: number;
    direction: number;
    moveFrames: number;
  } | null;
}

export interface StageSnapshot {
  bgColor: [number, number, number];
  bgResourceId: number | null;
  wipe: {
    state: 'clear' | 'out' | 'in';
    colorType: number;
    durationFrames: number;
  };
  bgmId: number | null;
  bgmPlaying: boolean;
  bgmVolumeMultiplier: number;
  soundEffect: {
    bgmGroup: number;
    seGroup: number;
    voiceGroup: number;
  };
  quake: {
    continuousIntensity: number; // 0 = off, >0 from #QuakeStart
  };
  messageWindow: {
    /** -1 = hidden, 0/2 = normal (`x00`), 1/3 = secret/revelation (`x00_back`) */
    windowStyle: number;
    /** 0 = bottom window, 1 = fullscreen monologue */
    messageType: number;
    /** 0..3 index into MESSAGE_BASE_COLORS_RGB */
    baseColorIndex: number;
    speaker: string;
    speakerColorIndex: number;
    secretBox: boolean;
  };
  slots: BustSlotState[];
}

export interface BacklogEntry {
  speaker: string;
  speakerColorIndex: number;
  text: string;
  rawText: string;
  voiceId: string | null;
  charaChannel: string | null;
  voiceEffect: number;
}

/**
 * Single playthrough / save-slot state (1:1 with `SaveData.SlotData`).
 * Note: In `MainScene.cs`, `#FlagSON` / `#FlagSOFF` / `#CmpS` operate on `FlagType.Local` (`localFlags`)!
 */
export interface SessionState {
  slot: number;
  scriptName: string;
  lineIndex: number;
  lastDialogueLineIndex: number;
  lastChartLabel: string;
  lastSaveLabel: string;
  lastMesPreview: string;
  date: string;
  savedAt: string;
  fromBadEnd: boolean;
  autoModeLocked: boolean;
  autoSavePending: boolean;
  cmpRegister: number;
  /** Sparse set of true `FlagType.Local` (`#FlagSON` / `#CmpS`) integer IDs */
  localFlags: Set<number>;
  stage: StageSnapshot;
  backlog: BacklogEntry[];
}

export interface SerializedGlobalStateV1 {
  saveVersion: number;
  language: GameLanguage;
  settings: UserSettings;
  globalFlags: number[];
  readLabels: Array<[string, 1 | 2]>;
  readLines: Record<string, number[]>;
  unlockedBonuses: string[];
  unlockedTrophies: number[];
  slotMeta: SaveSlotMeta[];
}

export interface SerializedSessionStateV1 {
  saveVersion: number;
  slot: number;
  scriptName: string;
  lineIndex: number;
  lastDialogueLineIndex: number;
  lastChartLabel: string;
  lastSaveLabel: string;
  lastMesPreview: string;
  date: string;
  savedAt: string;
  fromBadEnd: boolean;
  autoModeLocked: boolean;
  autoSavePending: boolean;
  cmpRegister: number;
  localFlags: number[];
  stage: StageSnapshot;
  backlog: BacklogEntry[];
}

export const CURRENT_SAVE_SCHEMA_VERSION = 1;

export function createDefaultSettings(): UserSettings {
  return {
    messageSpeed: 2,
    autoSpeed: 2,
    bgmVolume: 2,
    seVolume: 2,
    voiceVolume: {},
    opacity: 3, // slightly higher default legibility while keeping 0..4 scale
    vibration: true,
    buttonHide: false,
    allSkip: false,
    systemSound: true,
    rubyMode: true,
    activate: true,
  };
}

export function createEmptySlotMeta(slot: number): SaveSlotMeta {
  return {
    slot,
    active: false,
    lastChartLabel: '',
    lastSaveLabel: '',
    lastMes: '',
    dateString: '',
    scriptName: '',
  };
}

export function createDefaultGlobalState(language: GameLanguage = 'ja'): GlobalState {
  return {
    saveVersion: CURRENT_SAVE_SCHEMA_VERSION,
    language,
    settings: createDefaultSettings(),
    globalFlags: new Set<number>(),
    readLabels: new Map<string, 1 | 2>(),
    readLines: new Map<string, Set<number>>(),
    unlockedBonuses: new Set<string>(),
    unlockedTrophies: new Set<number>(),
    slotMeta: Array.from({ length: SAVE_SLOT_COUNT }, (_, idx) => createEmptySlotMeta(idx)),
  };
}

export function createEmptyBustSlot(slot: number): BustSlotState {
  return {
    slot,
    active: false,
    kind: 'none',
    charId: null,
    spriteStudioId: null,
    x: 0,
    y: 0,
    yAuto: false,
    rotation: 0,
    scalePercent: 100,
    alphaPercent: 100,
    zOrderOverride: null,
    face: null,
    items: Array.from({ length: ITEM_SLOT_COUNT + 1 }, () => false),
    anim: null,
    transition: null,
  };
}

export function createDefaultStageSnapshot(): StageSnapshot {
  return {
    bgColor: [0, 0, 0],
    bgResourceId: null,
    wipe: {
      state: 'clear',
      colorType: 0,
      durationFrames: 0,
    },
    bgmId: null,
    bgmPlaying: false,
    bgmVolumeMultiplier: 1,
    soundEffect: {
      bgmGroup: -1,
      seGroup: -1,
      voiceGroup: -1,
    },
    quake: {
      continuousIntensity: 0,
    },
    messageWindow: {
      windowStyle: 0,
      messageType: 0,
      baseColorIndex: 0,
      speaker: '',
      speakerColorIndex: 0,
      secretBox: false,
    },
    slots: Array.from({ length: STAGE_SLOT_COUNT }, (_, slot) => createEmptyBustSlot(slot)),
  };
}

export function createDefaultSessionState(scriptName = '', lineIndex = 0): SessionState {
  return {
    slot: 0,
    scriptName,
    lineIndex,
    lastDialogueLineIndex: lineIndex,
    lastChartLabel: '',
    lastSaveLabel: '',
    lastMesPreview: '',
    date: 'none',
    savedAt: '',
    fromBadEnd: false,
    autoModeLocked: false,
    autoSavePending: false,
    cmpRegister: 0,
    localFlags: new Set<number>(),
    stage: createDefaultStageSnapshot(),
    backlog: [],
  };
}

export function cloneStageSnapshot(stage: StageSnapshot): StageSnapshot {
  return {
    bgColor: [...stage.bgColor] as [number, number, number],
    bgResourceId: stage.bgResourceId,
    wipe: { ...stage.wipe },
    bgmId: stage.bgmId,
    bgmPlaying: stage.bgmPlaying,
    bgmVolumeMultiplier: stage.bgmVolumeMultiplier,
    soundEffect: { ...stage.soundEffect },
    quake: { ...stage.quake },
    messageWindow: { ...stage.messageWindow },
    slots: stage.slots.map((s) => ({
      ...s,
      face: s.face ? { ...s.face } : null,
      items: [...s.items],
      anim: s.anim ? { ...s.anim } : null,
      transition: s.transition ? { ...s.transition } : null,
    })),
  };
}

export function cloneSessionState(session: SessionState): SessionState {
  return {
    ...session,
    localFlags: new Set(session.localFlags),
    stage: cloneStageSnapshot(session.stage),
    backlog: session.backlog.map((b) => ({ ...b })),
  };
}

export function serializeGlobalState(state: GlobalState): string {
  const readLinesObj: Record<string, number[]> = {};
  for (const [script, lineSet] of state.readLines.entries()) {
    if (lineSet.size > 0) {
      readLinesObj[script] = Array.from(lineSet).sort((a, b) => a - b);
    }
  }
  const payload: SerializedGlobalStateV1 = {
    saveVersion: CURRENT_SAVE_SCHEMA_VERSION,
    language: state.language,
    settings: {
      ...state.settings,
      voiceVolume: { ...state.settings.voiceVolume },
    },
    globalFlags: Array.from(state.globalFlags).sort((a, b) => a - b),
    readLabels: Array.from(state.readLabels.entries()),
    readLines: readLinesObj,
    unlockedBonuses: Array.from(state.unlockedBonuses).sort(),
    unlockedTrophies: Array.from(state.unlockedTrophies).sort((a, b) => a - b),
    slotMeta: state.slotMeta.map((m) => ({ ...m })),
  };
  return JSON.stringify(payload);
}

export function deserializeGlobalState(json: string): GlobalState {
  const parsed = JSON.parse(json) as Partial<SerializedGlobalStateV1>;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid GlobalState JSON payload');
  }
  const base = createDefaultGlobalState(parsed.language === 'en' ? 'en' : 'ja');
  base.saveVersion = CURRENT_SAVE_SCHEMA_VERSION;
  if (parsed.settings) {
    base.settings = {
      ...base.settings,
      ...parsed.settings,
      voiceVolume: { ...(parsed.settings.voiceVolume ?? {}) },
    };
  }
  if (Array.isArray(parsed.globalFlags)) {
    for (const f of parsed.globalFlags) {
      if (typeof f === 'number') base.globalFlags.add(f);
    }
  }
  if (Array.isArray(parsed.readLabels)) {
    for (const entry of parsed.readLabels) {
      if (Array.isArray(entry) && typeof entry[0] === 'string' && (entry[1] === 1 || entry[1] === 2)) {
        base.readLabels.set(entry[0], entry[1]);
      }
    }
  }
  if (parsed.readLines && typeof parsed.readLines === 'object') {
    for (const [script, arr] of Object.entries(parsed.readLines)) {
      if (Array.isArray(arr)) {
        base.readLines.set(script, new Set(arr.filter((n): n is number => typeof n === 'number')));
      }
    }
  }
  if (Array.isArray(parsed.unlockedBonuses)) {
    for (const b of parsed.unlockedBonuses) {
      if (typeof b === 'string') base.unlockedBonuses.add(b);
    }
  }
  if (Array.isArray(parsed.unlockedTrophies)) {
    for (const t of parsed.unlockedTrophies) {
      if (typeof t === 'number') base.unlockedTrophies.add(t);
    }
  }
  if (Array.isArray(parsed.slotMeta)) {
    for (let i = 0; i < Math.min(SAVE_SLOT_COUNT, parsed.slotMeta.length); i++) {
      if (parsed.slotMeta[i]) {
        base.slotMeta[i] = { ...base.slotMeta[i], ...parsed.slotMeta[i], slot: i };
      }
    }
  }
  return base;
}

export function serializeSessionState(session: SessionState): string {
  const payload: SerializedSessionStateV1 = {
    saveVersion: CURRENT_SAVE_SCHEMA_VERSION,
    slot: session.slot,
    scriptName: session.scriptName,
    lineIndex: session.lineIndex,
    lastDialogueLineIndex: session.lastDialogueLineIndex,
    lastChartLabel: session.lastChartLabel,
    lastSaveLabel: session.lastSaveLabel,
    lastMesPreview: session.lastMesPreview,
    date: session.date,
    savedAt: session.savedAt,
    fromBadEnd: session.fromBadEnd,
    autoModeLocked: session.autoModeLocked,
    autoSavePending: session.autoSavePending,
    cmpRegister: session.cmpRegister,
    localFlags: Array.from(session.localFlags).sort((a, b) => a - b),
    stage: cloneStageSnapshot(session.stage),
    backlog: session.backlog.slice(-BACKLOG_CAPACITY),
  };
  return JSON.stringify(payload);
}

export function deserializeSessionState(json: string): SessionState {
  const parsed = JSON.parse(json) as Partial<SerializedSessionStateV1>;
  if (!parsed || typeof parsed !== 'object' || typeof parsed.scriptName !== 'string') {
    throw new Error('Invalid SessionState JSON payload');
  }
  const base = createDefaultSessionState(parsed.scriptName, parsed.lineIndex ?? 0);
  base.slot = parsed.slot ?? 0;
  base.lastDialogueLineIndex = parsed.lastDialogueLineIndex ?? base.lineIndex;
  base.lastChartLabel = parsed.lastChartLabel ?? '';
  base.lastSaveLabel = parsed.lastSaveLabel ?? '';
  base.lastMesPreview = parsed.lastMesPreview ?? '';
  base.date = parsed.date ?? 'none';
  base.savedAt = parsed.savedAt ?? '';
  base.fromBadEnd = Boolean(parsed.fromBadEnd);
  base.autoModeLocked = Boolean(parsed.autoModeLocked);
  base.autoSavePending = Boolean(parsed.autoSavePending);
  base.cmpRegister = parsed.cmpRegister ?? 0;
  if (Array.isArray(parsed.localFlags)) {
    for (const f of parsed.localFlags) {
      if (typeof f === 'number') base.localFlags.add(f);
    }
  }
  if (parsed.stage) {
    base.stage = cloneStageSnapshot({
      ...base.stage,
      ...parsed.stage,
      slots: Array.isArray(parsed.stage.slots)
        ? parsed.stage.slots.map((s, idx) => ({
            ...createEmptyBustSlot(idx),
            ...s,
            items: Array.isArray(s.items)
              ? s.items
              : Array.from({ length: ITEM_SLOT_COUNT + 1 }, () => false),
          }))
        : base.stage.slots,
    });
  }
  if (Array.isArray(parsed.backlog)) {
    base.backlog = parsed.backlog.slice(-BACKLOG_CAPACITY);
  }
  return base;
}

/**
 * Helper predicates matching `SaveData.cs` (`IsSecretMode`, `GetFlag`, `PutLabel`, `HasRead`).
 */
export function isSecretMode(globalState: GlobalState): boolean {
  return globalState.globalFlags.has(GLOBAL_FLAGS.SECRET_MODE);
}

export function isGameCleared(globalState: GlobalState): boolean {
  return globalState.globalFlags.has(GLOBAL_FLAGS.GAME_CLEAR);
}

export function recordLabelVisit(
  globalState: GlobalState,
  sessionState: SessionState,
  label: string,
  chartPointMap?: ReadonlyMap<string, string>,
  saveWhitelistMap?: ReadonlyMap<string, string>,
): void {
  if (!label) return;
  if (chartPointMap?.has(label)) {
    sessionState.lastChartLabel = label;
  }
  if (saveWhitelistMap?.has(label)) {
    sessionState.lastSaveLabel = label;
  }
  const nextVal: 1 | 2 = isSecretMode(globalState) ? 2 : 1;
  const prevVal = globalState.readLabels.get(label) ?? 0;
  // Match `SaveData.PutLabel`: never downgrade `2` (read in secret mode) back to `1`!
  if (!(prevVal === 2 && nextVal === 1)) {
    globalState.readLabels.set(label, nextVal);
  }
}

export function hasReadLine(globalState: GlobalState, scriptName: string, lineIndex: number): boolean {
  return globalState.readLines.get(scriptName)?.has(lineIndex) ?? false;
}

export function markLineRead(globalState: GlobalState, scriptName: string, lineIndex: number): void {
  let set = globalState.readLines.get(scriptName);
  if (!set) {
    set = new Set<number>();
    globalState.readLines.set(scriptName, set);
  }
  set.add(lineIndex);
}
