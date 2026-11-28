import {
  parseRichText,
  type CommandLineNode,
  type CompareOperator,
  type LimitedChoiceSpec,
  type ParsedRichText,
  type ParsedScenarioScript,
} from '../parser/index.js';
import {
  BACKLOG_CAPACITY,
  GLOBAL_FLAGS,
  LOCALIZED_STRINGS,
  LOCAL_FLAGS,
  PLATFORM_CMP_P,
  cloneSessionState,
  createDefaultSessionState,
  createEmptyBustSlot,
  hasReadLine,
  markLineRead,
  recordLabelVisit,
  type BacklogEntry,
  type GlobalState,
  type SessionState,
  type StageSnapshot,
} from '../state/index.js';

export type ScriptLoader = (scriptName: string) => ParsedScenarioScript;

export interface ChoiceKeyBadge {
  keyId: number;
  held: boolean;
}

export interface EvaluatedChoiceOption {
  index: number;
  rawText: string;
  displayText: string;
  conditionRaw: string;
  locked: boolean;
  hasDoneBadge: boolean;
  keyBadges: ChoiceKeyBadge[];
}

export type VmEffect =
  | { type: 'bgm_play'; bgmId: number }
  | { type: 'bgm_stop' }
  | { type: 'bgm_fade_out'; durationFrames: number }
  | { type: 'bgm_fade_in'; durationFrames: number }
  | { type: 'se_play'; seId: number }
  | { type: 'sound_effect'; target: string; effectGroup: number }
  | { type: 'quake_once'; intensity: number }
  | { type: 'quake_start'; intensity: number }
  | { type: 'quake_stop' }
  | { type: 'vibrate' }
  | { type: 'trophy_unlock'; trophyId: number }
  | { type: 'auto_save_requested' }
  | { type: 'bust_enter'; slot: number; charId: number; fadeFrames: number; direction: number; moveFrames: number }
  | { type: 'bust_exit'; slot: number; fadeFrames: number; direction: number; moveFrames: number }
  | { type: 'tween_move'; slot: number; durationFrames: number; x: number; y: number }
  | { type: 'tween_fade'; slot: number; durationFrames: number; alpha: number }
  | { type: 'tween_rotate'; slot: number; durationFrames: number; angleY: number };

export type VmYieldEvent =
  | {
      kind: 'dialogue';
      scriptName: string;
      startLineIndex: number;
      endLineIndex: number;
      speaker: string;
      displaySpeaker: string;
      speakerColorIndex: number;
      rawText: string;
      richText: ParsedRichText;
      voiceId: string | null;
      charaChannel: string | null;
      voiceEffect: number;
      alreadyRead: boolean;
      windowStyle: number;
      messageType: number;
      baseColorIndex: number;
      secretBox: boolean;
      autoSaveTriggered: boolean;
      effects: VmEffect[];
    }
  | {
      kind: 'choice';
      scriptName: string;
      lineIndex: number;
      limited: boolean;
      options: EvaluatedChoiceOption[];
      effects: VmEffect[];
    }
  | {
      kind: 'wait';
      waitKind: 'wait' | 'wipe_out' | 'wipe_in';
      durationUnits: number;
      durationSeconds: number;
      colorType?: number;
      effects: VmEffect[];
    }
  | {
      kind: 'movie';
      movieName: string;
      effects: VmEffect[];
    }
  | {
      kind: 'credits';
      scriptName: string;
      lineIndex: number;
      effects: VmEffect[];
    }
  | {
      kind: 'bonus';
      bonusScript: string;
      speed: number;
      voiceId: string;
      charaChannel: string;
      effects: VmEffect[];
    }
  | {
      kind: 'auto_mode';
      enabled: boolean;
      effects: VmEffect[];
    }
  | {
      kind: 'end';
      destination: 'title' | 'endlist';
      scriptName: string;
      lineIndex: number;
      effects: VmEffect[];
    };

export interface ScenarioVmOptions {
  loadScript: ScriptLoader;
  globalState: GlobalState;
  sessionState?: SessionState;
  chartPointMap?: ReadonlyMap<string, string>;
  saveWhitelistMap?: ReadonlyMap<string, string>;
  maxStepsPerTurn?: number;
}

/**
 * Exact 1:1 port of `MainScene.Key(SpriteBase btn, string str)` for `#SelectLimited`.
 */
export function evaluateChoiceCondition(
  conditionRaw: string,
  globalFlags: ReadonlySet<number>,
): { locked: boolean; hasDoneBadge: boolean; keyBadges: ChoiceKeyBadge[] } {
  if (!conditionRaw || conditionRaw === '-1') {
    return { locked: false, hasDoneBadge: false, keyBadges: [] };
  }

  const tokens = conditionRaw.split('&');
  let locked = false;
  let hasDoneBadge = false;
  let earlyDoneUnlocked = false;

  for (const token of tokens) {
    if (token.startsWith('d')) {
      const flagNum = Number.parseInt(token.slice(1), 10);
      if (!Number.isNaN(flagNum) && globalFlags.has(flagNum)) {
        hasDoneBadge = true;
        earlyDoneUnlocked = true;
        break;
      }
    }
    if (token.startsWith('f')) {
      const flagNum = Number.parseInt(token.slice(1), 10);
      if (!Number.isNaN(flagNum) && !globalFlags.has(flagNum)) {
        locked = true;
        break;
      }
    }
  }

  if (earlyDoneUnlocked) {
    // In `MainScene.Key()`, returning early on `d<N>` skips drawing `f` badges and returns `false` (unlocked)
    return { locked: false, hasDoneBadge: true, keyBadges: [] };
  }

  const keyBadges: ChoiceKeyBadge[] = [];
  for (const token of tokens) {
    if (token.startsWith('f')) {
      const flagNum = Number.parseInt(token.slice(1), 10);
      if (!Number.isNaN(flagNum) && flagNum < 100) {
        keyBadges.push({
          keyId: flagNum,
          held: globalFlags.has(flagNum),
        });
      }
    }
  }

  return { locked, hasDoneBadge, keyBadges };
}

export function formatChoiceText(rawText: string, language: 'ja' | 'en'): string {
  if (language === 'en') {
    return rawText.replace(/@s/g, ' ').replace(/@c/g, ',');
  }
  return rawText.replace(/@s/g, '\u3000');
}

function compareRegister(cmp: number, op: CompareOperator, rhs: number): boolean {
  switch (op) {
    case '==':
      return cmp === rhs;
    case '>=':
      return cmp >= rhs;
    case '<=':
      return cmp <= rhs;
  }
}

/**
 * Exact 1:1 port of `MainScene.FindLine(bool f)` for `#If` (`allowElse = true`) and `#Else` (`allowElse = false`).
 */
export function findMatchingBranchLine(
  script: ParsedScenarioScript,
  currentIndex: number,
  allowElse: boolean,
): number {
  let depth = 0;
  let idx = currentIndex + 1;
  while (idx < script.lines.length) {
    const node = script.lines[idx];
    if (node.type === 'command') {
      const name = node.name;
      if (depth === 0 && (name === 'EndIf' || (name === 'Else' && allowElse))) {
        return idx;
      }
      if (name === 'If') {
        depth++;
      } else if (name === 'EndIf') {
        depth--;
      }
    }
    idx++;
  }
  throw new Error(
    `Unmatched #If/#Else starting at ${script.scriptName}:${currentIndex + 1} (reached EOF without #EndIf)`,
  );
}

/**
 * Pure TypeScript step-based VM replicating `MainScene.Operate()` with zero DOM/Timer/Audio dependencies.
 */
export class ScenarioVM {
  private readonly loadScriptFn: ScriptLoader;
  public globalState: GlobalState;
  public sessionState: SessionState;
  private chartPointMap?: ReadonlyMap<string, string>;
  private saveWhitelistMap?: ReadonlyMap<string, string>;
  private readonly maxStepsPerTurn: number;

  private currentScript: ParsedScenarioScript | null = null;
  private awaitingChoice: EvaluatedChoiceOption[] | null = null;
  private activeDialogueLines: string[] = [];
  private activeDialogueStartLine = 0;
  private activeVoiceId: string | null = null;
  private activeCharaChannel: string | null = null;
  private activeAlreadyRead = false;
  private ended = false;

  constructor(options: ScenarioVmOptions) {
    this.loadScriptFn = options.loadScript;
    this.globalState = options.globalState;
    this.sessionState = options.sessionState ?? createDefaultSessionState();
    this.chartPointMap = options.chartPointMap;
    this.saveWhitelistMap = options.saveWhitelistMap;
    this.maxStepsPerTurn = options.maxStepsPerTurn ?? 500_000;

    if (this.sessionState.scriptName) {
      this.currentScript = this.loadScriptFn(this.sessionState.scriptName);
    }
  }

  public setChartLookupMaps(
    chartPointMap: ReadonlyMap<string, string>,
    saveWhitelistMap: ReadonlyMap<string, string>,
  ): void {
    this.chartPointMap = chartPointMap;
    this.saveWhitelistMap = saveWhitelistMap;
  }

  public isEnded(): boolean {
    return this.ended;
  }

  public isWaitingForChoice(): boolean {
    return this.awaitingChoice !== null;
  }

  /**
   * Start a fresh playthrough or jump to `(scriptName, label)` resetting `SessionState` (`MainScene.StartMain(..., isLoad: false)`).
   */
  public startNewSession(scriptName: string, label = '', fromBadEnd = false): void {
    this.sessionState = createDefaultSessionState(scriptName, 0);
    this.sessionState.fromBadEnd = fromBadEnd;
    this.awaitingChoice = null;
    this.activeDialogueLines = [];
    this.ended = false;
    this.jumpInternal(scriptName, label, true);
  }

  /**
   * Restore from an existing `SessionState` snapshot (`MainScene.Load()`).
   * Positions cursor right before `lastDialogueLineIndex` (or `lineIndex` for `#Select`) so the next `step()`
   * cleanly re-emits the saved dialogue or choice!
   */
  public loadSession(savedSession: SessionState): void {
    this.sessionState = cloneSessionState(savedSession);
    this.currentScript = this.loadScriptFn(this.sessionState.scriptName);
    this.awaitingChoice = null;
    this.activeDialogueLines = [];
    this.ended = false;

    const resumeTarget = this.sessionState.lastDialogueLineIndex;
    // Restore `#MesName` / `#MesColor` immediately preceding `#MesSta` since `#MesEnd` clears `speaker`
    if (
      resumeTarget > 0 &&
      resumeTarget < this.currentScript.lines.length &&
      this.currentScript.lines[resumeTarget]?.type === 'command' &&
      this.currentScript.lines[resumeTarget].name === 'MesSta'
    ) {
      for (let i = resumeTarget - 1; i >= Math.max(0, resumeTarget - 20); i--) {
        const prev = this.currentScript.lines[i];
        if (!prev || prev.type !== 'command') continue;
        if (prev.name === 'MesEnd' || prev.name === 'L' || prev.name === 'Select' || prev.name === 'SelectLimited') {
          break;
        }
        if (prev.payload.kind === 'MesName') {
          this.sessionState.stage.messageWindow.speaker = prev.payload.speaker;
          this.sessionState.stage.messageWindow.speakerColorIndex = prev.payload.colorIndex;
          break;
        }
      }
    }
    this.sessionState.lineIndex = resumeTarget > 0 ? resumeTarget - 1 : -1;
  }

  /**
   * Build a clean save-slot snapshot at the current yield boundary (`MainScene.Save()` + `SaveData.SaveSlot()`).
   */
  public captureSaveSlot(slot: number, dateString?: string): SessionState {
    const snap = cloneSessionState(this.sessionState);
    snap.slot = slot;
    snap.lineIndex = this.sessionState.lastDialogueLineIndex;
    snap.savedAt =
      dateString ??
      new Date().toISOString().slice(0, 16).replace('T', ' ').replace(/-/g, '/');

    const strings = LOCALIZED_STRINGS[this.globalState.language];
    if (slot >= 0 && slot < this.globalState.slotMeta.length) {
      this.globalState.slotMeta[slot] = {
        slot,
        active: true,
        lastChartLabel: snap.lastChartLabel || strings.otherChapter,
        lastSaveLabel: snap.lastSaveLabel || strings.otherRoute,
        lastMes: snap.lastMesPreview,
        dateString: snap.savedAt,
        scriptName: snap.scriptName,
      };
    }
    return snap;
  }

  /**
   * Supply player's choice index `0..N-1` after a `choice` yield event.
   */
  public choose(optionIndex: number): void {
    if (!this.awaitingChoice) {
      throw new Error('ScenarioVM.choose() called when VM is not waiting at a #Select/#SelectLimited');
    }
    const chosen = this.awaitingChoice[optionIndex];
    if (!chosen) {
      throw new Error(`Choice index ${optionIndex} out of range (0..${this.awaitingChoice.length - 1})`);
    }
    if (chosen.locked) {
      throw new Error(`Choice index ${optionIndex} ("${chosen.displayText}") is locked by missing key/flag`);
    }
    this.sessionState.cmpRegister = optionIndex;
    this.awaitingChoice = null;
  }

  /**
   * Advance the VM until the next blocking boundary (`dialogue`, `choice`, `wait`, `movie`, `credits`, `bonus`, `end`).
   */
  public step(options: { skipAnimations?: boolean } = {}): VmYieldEvent {
    if (this.awaitingChoice) {
      throw new Error('Cannot call step() while waiting for choose(optionIndex)');
    }
    if (!this.currentScript) {
      throw new Error('No scenario script loaded in ScenarioVM');
    }
    if (this.ended) {
      return {
        kind: 'end',
        destination: this.sessionState.fromBadEnd ? 'endlist' : 'title',
        scriptName: this.sessionState.scriptName,
        lineIndex: this.sessionState.lineIndex,
        effects: [],
      };
    }

    const skipAnimations = options.skipAnimations ?? false;
    const effects: VmEffect[] = [];

    // Match `MainScene.Operate()` lines 523-530: sync `LocalFlag[1026]` with `!Common.Activate`
    if (this.globalState.settings.activate) {
      this.sessionState.localFlags.delete(LOCAL_FLAGS.DEACTIVATED);
    } else {
      this.sessionState.localFlags.add(LOCAL_FLAGS.DEACTIVATED);
    }

    let steps = 0;
    this.sessionState.lineIndex++;

    while (this.currentScript && this.sessionState.lineIndex < this.currentScript.lines.length) {
      if (++steps > this.maxStepsPerTurn) {
        throw new Error(
          `ScenarioVM exceeded maxStepsPerTurn (${this.maxStepsPerTurn}) at ${this.sessionState.scriptName}:${this.sessionState.lineIndex + 1}`,
        );
      }

      const lineNode = this.currentScript.lines[this.sessionState.lineIndex];

      if (lineNode.type === 'text') {
        // Note: empty lines outside `#MesSta..#MesEnd` (e.g. trailing newline at EOF) are ignored if not in dialogue,
        // or accumulated into `sb` just like `MainScene.Operate()` (`sb.Append(str); sb.Append("@n");`).
        this.activeDialogueLines.push(lineNode.raw);
        this.sessionState.lineIndex++;
        continue;
      }

      const yieldEvent = this.executeCommand(lineNode, effects, skipAnimations);
      if (yieldEvent) {
        return yieldEvent;
      }

      this.sessionState.lineIndex++;
    }

    // Reached EOF without explicit `#End()`
    this.ended = true;
    this.sessionState.stage.slots[0] = createEmptyBustSlot(0);
    return {
      kind: 'end',
      destination: this.sessionState.fromBadEnd ? 'endlist' : 'title',
      scriptName: this.sessionState.scriptName,
      lineIndex: this.sessionState.lineIndex,
      effects,
    };
  }

  /**
   * Fast-forward execution up to the next `#Select` / `#SelectLimited` / `#End` (`MainScene.DoChapterSkip()`).
   */
  public skipToNextChoiceOrEnd(): { stoppedAt: 'choice' | 'end'; lineIndex: number } {
    if (!this.currentScript) {
      throw new Error('No scenario script loaded');
    }
    this.awaitingChoice = null;
    this.activeDialogueLines = [];

    let steps = 0;
    while (this.currentScript && this.sessionState.lineIndex + 1 < this.currentScript.lines.length) {
      if (++steps > this.maxStepsPerTurn) {
        throw new Error(`skipToNextChoiceOrEnd exceeded ${this.maxStepsPerTurn} steps`);
      }
      const nextIdx = this.sessionState.lineIndex + 1;
      const nextNode = this.currentScript.lines[nextIdx];

      if (nextNode.type === 'command') {
        if (nextNode.name === 'Select' || nextNode.name === 'SelectLimited') {
          this.sessionState.lastDialogueLineIndex = nextIdx;
          this.sessionState.lastMesPreview =
            LOCALIZED_STRINGS[this.globalState.language].afterChapterSkipMes;
          // Position right before `#Select` so the next `step()` yields `choice`!
          this.sessionState.lineIndex = nextIdx - 1;
          return { stoppedAt: 'choice', lineIndex: nextIdx };
        }
        if (nextNode.name === 'End') {
          this.sessionState.lastDialogueLineIndex = nextIdx;
          this.sessionState.lineIndex = nextIdx - 1;
          return { stoppedAt: 'end', lineIndex: nextIdx };
        }
      }

      this.sessionState.lineIndex = nextIdx;
      if (nextNode.type === 'command') {
        this.executeCommandInChapterSkip(nextNode);
      }
    }

    return { stoppedAt: 'end', lineIndex: this.sessionState.lineIndex };
  }

  private jumpInternal(targetScriptName: string, label: string, isInitialJump = false): void {
    recordLabelVisit(
      this.globalState,
      this.sessionState,
      label,
      this.chartPointMap,
      this.saveWhitelistMap,
    );

    if (!this.currentScript || this.currentScript.scriptName !== targetScriptName) {
      this.currentScript = this.loadScriptFn(targetScriptName);
    }
    this.sessionState.scriptName = targetScriptName;

    const labelLine = label ? this.currentScript.labels.get(label) : undefined;
    if (label && labelLine === undefined) {
      throw new Error(`Dangling jump target label "${label}" in script "${targetScriptName}"`);
    }
    const targetIdx = labelLine ?? 0;

    if (isInitialJump) {
      // Initial `StartMain` sets `Index = targetIdx` and `Operate()` immediately increments `Index++`
      // unless `targetIdx === 0` where line 0 is `#L(...)`. Setting `targetIdx - 1` ensures line `targetIdx` (`#L(...)`) executes cleanly!
      this.sessionState.lineIndex = targetIdx - 1;
      this.sessionState.lastDialogueLineIndex = targetIdx;
    } else {
      // Inside `step()` loop, `lineIndex++` happens right after `executeCommand` returns `null`,
      // or in `MainScene.Jump` `Index = LabelList[label]` followed by `Index++` at bottom of `while(true)`!
      // Wait: if `Index = LabelList[label]`, `MainScene.Jump` ALREADY called `PutLabel(label)`!
      // Setting `lineIndex = targetIdx - 1` lets the `#L(label)` line itself execute (setting `autoSavePending = true`),
      // which matches `PutLabel` + `autoSave = true` cleanly!
      this.sessionState.lineIndex = targetIdx - 1;
    }
  }

  private updateLastMesPreview(plainText: string): void {
    let cleaned = plainText;
    if (this.globalState.language === 'en') {
      cleaned = cleaned.replace(/[\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    } else {
      cleaned = cleaned.replace(/[\s\r\n\u3000]+/g, '');
    }
    this.sessionState.lastMesPreview = cleaned.slice(0, 15);
  }

  private executeCommand(
    node: CommandLineNode,
    effects: VmEffect[],
    skipAnimations: boolean,
  ): VmYieldEvent | null {
    const p = node.payload;
    const stage: StageSnapshot = this.sessionState.stage;
    const lang = this.globalState.language;

    switch (p.kind) {
      case 'L':
        recordLabelVisit(
          this.globalState,
          this.sessionState,
          p.label,
          this.chartPointMap,
          this.saveWhitelistMap,
        );
        this.sessionState.autoSavePending = true;
        return null;

      case 'data':
        this.sessionState.date = p.date;
        return null;

      case 'Save':
        this.sessionState.autoSavePending = true;
        return null;

      case 'Jump':
        this.jumpInternal(this.sessionState.scriptName, p.label);
        return null;

      case 'JumpC':
        if (this.sessionState.cmpRegister === p.value) {
          this.jumpInternal(this.sessionState.scriptName, p.label);
        }
        return null;

      case 'JumpF':
        this.jumpInternal(p.scriptName, p.label);
        return null;

      case 'If':
        if (!compareRegister(this.sessionState.cmpRegister, p.operator, p.value)) {
          this.sessionState.lineIndex = findMatchingBranchLine(
            this.currentScript!,
            this.sessionState.lineIndex,
            true,
          );
        }
        return null;

      case 'Else':
        this.sessionState.lineIndex = findMatchingBranchLine(
          this.currentScript!,
          this.sessionState.lineIndex,
          false,
        );
        return null;

      case 'EndIf':
      case 'ImgFace':
      case 'Flash':
      case 'Analytics':
      case 'Ret':
        return null;

      // CRITICAL C# TRUTH (`MainScene.cs` lines 1229-1266):
      // `#FlagCON` / `#FlagCOFF` / `#CmpC` -> `FlagType.Global` (`globalState.globalFlags`)
      // `#FlagSON` / `#FlagSOFF` / `#CmpS` -> `FlagType.Local` (`sessionState.localFlags`)
      case 'FlagCON':
        this.globalState.globalFlags.add(p.flagId);
        this.checkAllEndingsCompletionFlag();
        return null;

      case 'FlagCOFF':
        this.globalState.globalFlags.delete(p.flagId);
        return null;

      case 'CmpC':
        this.sessionState.cmpRegister = this.globalState.globalFlags.has(p.flagId) ? 1 : 0;
        return null;

      case 'FlagSON':
        this.sessionState.localFlags.add(p.flagId);
        return null;

      case 'FlagSOFF':
        this.sessionState.localFlags.delete(p.flagId);
        return null;

      case 'CmpS':
        this.sessionState.cmpRegister = this.sessionState.localFlags.has(p.flagId) ? 1 : 0;
        return null;

      case 'CmpP':
        this.sessionState.cmpRegister = PLATFORM_CMP_P;
        return null;

      case 'MesName':
        stage.messageWindow.speaker = p.speaker;
        stage.messageWindow.speakerColorIndex = p.colorIndex;
        return null;

      case 'MesColor':
        stage.messageWindow.baseColorIndex = p.colorIndex;
        return null;

      case 'MesType':
        stage.messageWindow.messageType = p.messageType;
        if (p.messageType === 0) {
          // Note: `MainScene.cs` line 1074 hides messageBox until next `#MesWin(0)` or `#MesType(1)`
        }
        return null;

      case 'MesWin':
        stage.messageWindow.windowStyle = p.windowStyle;
        if (p.windowStyle === 1 || p.windowStyle === 3) {
          stage.messageWindow.secretBox = true;
        } else if (p.windowStyle === 0 || p.windowStyle === 2) {
          stage.messageWindow.secretBox = false;
        }
        return null;

      case 'MesSta': {
        this.activeDialogueStartLine = this.sessionState.lineIndex;
        this.sessionState.lastDialogueLineIndex = this.sessionState.lineIndex;
        const wasRead =
          this.globalState.settings.allSkip ||
          hasReadLine(this.globalState, this.sessionState.scriptName, this.sessionState.lineIndex);
        this.activeAlreadyRead = wasRead;
        markLineRead(this.globalState, this.sessionState.scriptName, this.sessionState.lineIndex);
        this.activeVoiceId = p.voiceId;
        this.activeCharaChannel = p.charaChannel;
        this.activeDialogueLines = [];
        return null;
      }

      case 'MesEnd': {
        const rawText = this.activeDialogueLines.join('@n');
        this.activeDialogueLines = [];
        const richText = parseRichText(rawText, { language: lang });
        const rawSpeaker = stage.messageWindow.speaker;
        const displaySpeaker = rawSpeaker
          ? parseRichText(rawSpeaker, { language: lang }).plainText
          : '';
        const speakerColorIndex = stage.messageWindow.speakerColorIndex;

        this.updateLastMesPreview(richText.plainText);

        if (richText.plainText.trim().length > 0) {
          const backlogEntry: BacklogEntry = {
            speaker: displaySpeaker,
            speakerColorIndex,
            text: richText.plainText,
            rawText,
            voiceId: this.activeVoiceId,
            charaChannel: this.activeCharaChannel,
            voiceEffect: stage.soundEffect.voiceGroup,
          };
          const prevEntry = this.sessionState.backlog[this.sessionState.backlog.length - 1];
          const isDuplicateResume =
            prevEntry !== undefined &&
            prevEntry.speaker === backlogEntry.speaker &&
            prevEntry.rawText === backlogEntry.rawText &&
            prevEntry.voiceId === backlogEntry.voiceId;

          if (!isDuplicateResume) {
            this.sessionState.backlog.push(backlogEntry);
            if (this.sessionState.backlog.length > BACKLOG_CAPACITY) {
              this.sessionState.backlog.shift();
            }
          }
        }

        // In `MainScene.cs` line 603: `charaName = string.Empty;` after `MesEnd`
        stage.messageWindow.speaker = '';

        const autoSaveTriggered = this.sessionState.autoSavePending;
        if (autoSaveTriggered) {
          this.sessionState.autoSavePending = false;
          effects.push({ type: 'auto_save_requested' });
        }

        const event: VmYieldEvent = {
          kind: 'dialogue',
          scriptName: this.sessionState.scriptName,
          startLineIndex: this.activeDialogueStartLine,
          endLineIndex: this.sessionState.lineIndex,
          speaker: rawSpeaker,
          displaySpeaker,
          speakerColorIndex,
          rawText,
          richText,
          voiceId: this.activeVoiceId,
          charaChannel: this.activeCharaChannel,
          voiceEffect: stage.soundEffect.voiceGroup,
          alreadyRead: this.activeAlreadyRead,
          windowStyle: stage.messageWindow.windowStyle,
          messageType: stage.messageWindow.messageType,
          baseColorIndex: stage.messageWindow.baseColorIndex,
          secretBox: stage.messageWindow.secretBox,
          autoSaveTriggered,
          effects,
        };
        this.activeVoiceId = null;
        this.activeCharaChannel = null;
        return event;
      }

      case 'Select': {
        this.sessionState.lastDialogueLineIndex = this.sessionState.lineIndex;
        const evaluated: EvaluatedChoiceOption[] = p.options.map((optText, idx) => ({
          index: idx,
          rawText: optText,
          displayText: formatChoiceText(optText, lang),
          conditionRaw: '-1',
          locked: false,
          hasDoneBadge: false,
          keyBadges: [],
        }));
        this.awaitingChoice = evaluated;
        return {
          kind: 'choice',
          scriptName: this.sessionState.scriptName,
          lineIndex: this.sessionState.lineIndex,
          limited: false,
          options: evaluated,
          effects,
        };
      }

      case 'SelectLimited': {
        this.sessionState.lastDialogueLineIndex = this.sessionState.lineIndex;
        const evaluated: EvaluatedChoiceOption[] = p.choices.map((spec: LimitedChoiceSpec, idx: number) => {
          const cond = evaluateChoiceCondition(spec.conditionRaw, this.globalState.globalFlags);
          return {
            index: idx,
            rawText: spec.text,
            displayText: formatChoiceText(spec.text, lang),
            conditionRaw: spec.conditionRaw,
            locked: cond.locked,
            hasDoneBadge: cond.hasDoneBadge,
            keyBadges: cond.keyBadges,
          };
        });
        this.awaitingChoice = evaluated;
        return {
          kind: 'choice',
          scriptName: this.sessionState.scriptName,
          lineIndex: this.sessionState.lineIndex,
          limited: true,
          options: evaluated,
          effects,
        };
      }

      case 'BgColor':
        stage.bgColor = [p.r, p.g, p.b];
        return null;

      case 'ImgBack':
        stage.bgResourceId = p.bgId;
        return null;

      case 'ImgBackOff':
        stage.bgResourceId = null;
        return null;

      case 'WipeOut':
        stage.wipe = { state: 'out', colorType: p.colorType, durationFrames: p.duration };
        if (skipAnimations || p.duration <= 0) {
          return null;
        }
        return {
          kind: 'wait',
          waitKind: 'wipe_out',
          durationUnits: p.duration,
          durationSeconds: p.duration * 0.1,
          colorType: p.colorType,
          effects,
        };

      case 'WipeIn':
        stage.wipe = { state: 'clear', colorType: p.colorType, durationFrames: p.duration };
        if (skipAnimations || p.duration <= 0) {
          return null;
        }
        return {
          kind: 'wait',
          waitKind: 'wipe_in',
          durationUnits: p.duration,
          durationSeconds: p.duration * 0.1,
          colorType: p.colorType,
          effects,
        };

      case 'Wait':
        stage.messageWindow.speaker = '';
        if (skipAnimations || p.duration <= 0) {
          return null;
        }
        return {
          kind: 'wait',
          waitKind: 'wait',
          durationUnits: p.duration,
          durationSeconds: p.duration * 0.1,
          effects,
        };

      case 'ImgBustAdv': {
        const slotObj = createEmptyBustSlot(p.slot);
        slotObj.active = true;
        slotObj.kind = 'bust';
        slotObj.charId = p.charId;
        slotObj.x = p.x;
        slotObj.y = p.y;
        slotObj.transition = { fadeFrames: p.fade, direction: p.direction, moveFrames: p.time };
        stage.slots[p.slot] = slotObj;
        effects.push({
          type: 'bust_enter',
          slot: p.slot,
          charId: p.charId,
          fadeFrames: p.fade,
          direction: p.direction,
          moveFrames: p.time,
        });
        return null;
      }

      case 'ImgBustXY': {
        const slotObj = createEmptyBustSlot(p.slot);
        slotObj.active = true;
        slotObj.kind = 'bust';
        slotObj.charId = p.charId;
        slotObj.x = p.x;
        slotObj.y = p.y;
        slotObj.rotation = p.rotation;
        stage.slots[p.slot] = slotObj;
        return null;
      }

      case 'ImgBust': {
        const slotObj = createEmptyBustSlot(p.slot);
        slotObj.active = true;
        slotObj.kind = 'bust';
        slotObj.charId = p.charId;
        slotObj.x = p.x;
        slotObj.y = 0;
        slotObj.yAuto = true;
        slotObj.rotation = p.rotation;
        stage.slots[p.slot] = slotObj;
        return null;
      }

      case 'ImgBustOff':
        stage.slots[p.slot] = createEmptyBustSlot(p.slot);
        return null;

      case 'ImgBustOffAdv':
        stage.slots[p.slot] = createEmptyBustSlot(p.slot);
        effects.push({
          type: 'bust_exit',
          slot: p.slot,
          fadeFrames: p.fade,
          direction: p.direction,
          moveFrames: p.time,
        });
        return null;

      case 'ImgScale':
        if (stage.slots[p.slot]?.active) {
          stage.slots[p.slot].scalePercent = p.scalePercent;
        }
        return null;

      case 'ImgAlpha':
        if (stage.slots[p.slot]?.active) {
          stage.slots[p.slot].alphaPercent = p.alphaPercent;
        }
        return null;

      case 'ImgFaceAdv':
        if (stage.slots[p.slot]?.active) {
          stage.slots[p.slot].face = {
            brow: p.brow,
            eye: p.eye,
            mouth: p.mouth,
            faceColor: p.faceColor,
            shutEye: p.shutEye,
          };
        }
        return null;

      case 'ImgItem':
        if (stage.slots[p.slot]?.active && p.itemSlot >= 0 && p.itemSlot < stage.slots[p.slot].items.length) {
          stage.slots[p.slot].items[p.itemSlot] = p.visible !== 0;
        }
        return null;

      case 'ImgAnim':
        if (stage.slots[p.slot]?.active) {
          stage.slots[p.slot].anim = {
            animType: p.animType,
            vector: p.vector,
            speed: p.speed,
            velocity: p.velocity,
          };
        }
        return null;

      case 'MoveTo':
        if (p.slot >= 0 && p.slot < stage.slots.length && stage.slots[p.slot]?.active) {
          stage.slots[p.slot].x = p.x;
          stage.slots[p.slot].y = p.y;
        }
        effects.push({ type: 'tween_move', slot: p.slot, durationFrames: p.duration, x: p.x, y: p.y });
        return null;

      case 'FadeTo':
        if (p.slot >= 0 && p.slot < stage.slots.length && stage.slots[p.slot]?.active) {
          stage.slots[p.slot].alphaPercent = Math.round(p.alpha * 100);
        }
        effects.push({ type: 'tween_fade', slot: p.slot, durationFrames: p.duration, alpha: p.alpha });
        return null;

      case 'RotateTo':
        if (p.slot >= 0 && p.slot < stage.slots.length && stage.slots[p.slot]?.active) {
          stage.slots[p.slot].rotation = p.angleY;
        }
        effects.push({ type: 'tween_rotate', slot: p.slot, durationFrames: p.duration, angleY: p.angleY });
        return null;

      case 'LayerTo':
        if (p.slot >= 0 && p.slot < stage.slots.length && stage.slots[p.slot]?.active) {
          stage.slots[p.slot].zOrderOverride = p.zOrder;
        }
        return null;

      case 'SpriteStudioOn': {
        const slotObj = createEmptyBustSlot(p.slot);
        slotObj.active = true;
        slotObj.kind = 'spritestudio';
        slotObj.spriteStudioId = p.ssId;
        stage.slots[p.slot] = slotObj;
        return null;
      }

      case 'SpriteStudioOff':
        if (stage.slots[p.slot]?.kind === 'spritestudio') {
          stage.slots[p.slot] = createEmptyBustSlot(p.slot);
        }
        return null;

      case 'Quake':
        effects.push({ type: 'quake_once', intensity: p.intensity });
        return null;

      case 'QuakeStart':
        stage.quake.continuousIntensity = p.intensity;
        effects.push({ type: 'quake_start', intensity: p.intensity });
        return null;

      case 'QuakeStop':
        stage.quake.continuousIntensity = 0;
        effects.push({ type: 'quake_stop' });
        return null;

      case 'Vib':
        if (this.globalState.settings.vibration) {
          effects.push({ type: 'vibrate' });
        }
        return null;

      case 'Se':
        effects.push({ type: 'se_play', seId: p.seId });
        return null;

      case 'Bgm': {
        const targetBgm = p.bgmId ?? stage.bgmId;
        if (targetBgm !== null) {
          stage.bgmId = targetBgm;
          stage.bgmPlaying = true;
          stage.bgmVolumeMultiplier = 1;
          effects.push({ type: 'bgm_play', bgmId: targetBgm });
        }
        return null;
      }

      case 'BgmStop':
        stage.bgmPlaying = false;
        effects.push({ type: 'bgm_stop' });
        return null;

      case 'BgmOut':
        stage.bgmPlaying = false;
        stage.bgmVolumeMultiplier = 0;
        effects.push({ type: 'bgm_fade_out', durationFrames: p.duration });
        return null;

      case 'BgmIn':
        stage.bgmPlaying = stage.bgmId !== null;
        stage.bgmVolumeMultiplier = 1;
        effects.push({ type: 'bgm_fade_in', durationFrames: p.duration });
        return null;

      case 'SoundEffect':
        if (p.target === 'BGM') stage.soundEffect.bgmGroup = p.effectGroup;
        else if (p.target === 'SE') stage.soundEffect.seGroup = p.effectGroup;
        else if (p.target === 'Voice') stage.soundEffect.voiceGroup = p.effectGroup;
        effects.push({ type: 'sound_effect', target: p.target, effectGroup: p.effectGroup });
        return null;

      case 'Trophy':
        this.globalState.unlockedTrophies.add(p.trophyId);
        effects.push({ type: 'trophy_unlock', trophyId: p.trophyId });
        return null;

      case 'Movie':
        stage.bgmPlaying = false;
        return {
          kind: 'movie',
          movieName: p.movieName,
          effects,
        };

      case 'Staff':
        return {
          kind: 'credits',
          scriptName: this.sessionState.scriptName,
          lineIndex: this.sessionState.lineIndex,
          effects,
        };

      case 'Bonus':
        if (p.bonusScript) {
          this.globalState.unlockedBonuses.add(p.bonusScript);
        }
        return {
          kind: 'bonus',
          bonusScript: p.bonusScript,
          speed: p.speed,
          voiceId: p.voiceId,
          charaChannel: p.charaChannel,
          effects,
        };

      case 'FlagMesAuto':
        this.sessionState.autoModeLocked = p.enabled;
        return {
          kind: 'auto_mode',
          enabled: p.enabled,
          effects,
        };

      case 'End':
        this.ended = true;
        stage.slots[0] = createEmptyBustSlot(0);
        return {
          kind: 'end',
          destination: this.sessionState.fromBadEnd ? 'endlist' : 'title',
          scriptName: this.sessionState.scriptName,
          lineIndex: this.sessionState.lineIndex,
          effects,
        };
    }
  }

  /**
   * Subset state mutator matching `MainScene.DoChapterSkip()` (`chapterSkip == true` branch in `Operate()`).
   */
  private executeCommandInChapterSkip(node: CommandLineNode): void {
    const p = node.payload;
    switch (p.kind) {
      case 'L':
      case 'data':
      case 'Jump':
      case 'JumpC':
      case 'JumpF':
      case 'If':
      case 'Else':
      case 'EndIf':
      case 'FlagCON':
      case 'FlagCOFF':
      case 'CmpC':
      case 'FlagSON':
      case 'FlagSOFF':
      case 'CmpS':
      case 'CmpP':
      case 'BgColor':
      case 'ImgBack':
      case 'ImgBackOff':
      case 'ImgBustAdv':
      case 'ImgBustXY':
      case 'ImgBust':
      case 'ImgBustOff':
      case 'ImgBustOffAdv':
      case 'ImgScale':
      case 'ImgAlpha':
      case 'ImgFaceAdv':
      case 'ImgItem':
      case 'ImgAnim':
      case 'SpriteStudioOn':
      case 'SpriteStudioOff':
      case 'QuakeStart':
      case 'QuakeStop':
      case 'Bgm':
      case 'BgmStop':
      case 'BgmOut':
      case 'BgmIn':
      case 'MesColor':
      case 'MesType':
      case 'MesWin':
      case 'MesName':
      case 'Trophy':
        this.executeCommand(node, [], true);
        break;
      case 'MesSta':
        markLineRead(this.globalState, this.sessionState.scriptName, this.sessionState.lineIndex);
        break;
      default:
        break;
    }
  }

  /**
   * Match `EndlistScene.cs` lines 40-50: when all 30 endings (`27..56`) are unlocked, set Flag 57.
   */
  private checkAllEndingsCompletionFlag(): void {
    let count = 0;
    for (let f = 27; f < 57; f++) {
      if (this.globalState.globalFlags.has(f)) {
        count++;
      }
    }
    if (count >= 30) {
      this.globalState.globalFlags.add(GLOBAL_FLAGS.ALL_ENDINGS_COMPLETE);
    }
  }
}
