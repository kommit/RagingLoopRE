import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AUTO_SAVE_SLOT,
  LOCALIZED_STRINGS,
  ScenarioVM,
  collectLookaheadAssets,
  composeSceneGraph,
  createDefaultGlobalState,
  createDefaultSessionState,
  type CreditOrBonusLine,
  type EvaluatedChoiceOption,
  type GameLanguage,
  type GlobalState,
  type ParsedRichText,
  type VmEffect,
  type VmYieldEvent,
} from '@ragingloop/core';
import { AudioEngine } from './audio/AudioEngine.js';
import { BacklogModal } from './components/BacklogModal.js';
import { DialogueLayer, type PlaySpeedMode } from './components/DialogueLayer.js';
import { InGameMenuDrawer, OptionsModal } from './components/OptionsAndMenu.js';
import { SaveLoadModal } from './components/SaveLoadModal.js';
import { ScenarioChartModal } from './components/ScenarioChartModal.js';
import {
  CreditsOrBonusOverlay,
  EndlistModal,
  ExtraAndBonusModal,
  GalleryModal,
  KeylistModal,
  MovieOverlay,
  SummaryModal,
  TitleScreen,
} from './components/SubScenes.js';
import { GameAssetClient, type LoadedGameMetadata } from './services/gameAssetClient.js';
import { PixiStageRenderer } from './stage/PixiStageRenderer.js';
import { SaveDatabase } from './storage/saveDatabase.js';

type BaseScene = 'title' | 'main';
type OverlayPanel =
  | { kind: 'menu' }
  | { kind: 'chart'; fromTitle: boolean }
  | { kind: 'backlog' }
  | { kind: 'saveload'; mode: 'save' | 'load' }
  | { kind: 'keylist' }
  | { kind: 'gallery' }
  | { kind: 'endlist' }
  | { kind: 'extra' }
  | { kind: 'summary' }
  | { kind: 'options' };

type ActiveCinematic =
  | { kind: 'movie'; movieName: string }
  | { kind: 'credits'; lines: CreditOrBonusLine[] }
  | { kind: 'bonus'; lines: CreditOrBonusLine[]; speed: number; resumeVmAfter: boolean };

interface ActiveDialogueState {
  speaker: string;
  displaySpeaker: string;
  speakerColorIndex: number;
  richText: ParsedRichText;
  alreadyRead: boolean;
  windowStyle: number;
  messageType: number;
  baseColorIndex: number;
  secretBox: boolean;
}

export function App() {
  const pixiHostRef = useRef<HTMLDivElement | null>(null);
  const rendererRef = useRef<PixiStageRenderer | null>(null);
  const audioRef = useRef<AudioEngine>(new AudioEngine());
  const clientRef = useRef<GameAssetClient>(new GameAssetClient());
  const saveDbRef = useRef<SaveDatabase>(new SaveDatabase());
  const vmRef = useRef<ScenarioVM | null>(null);

  const [bootProgress, setBootProgress] = useState<{
    ready: boolean;
    message: string;
  }>({ ready: false, message: '正在连接休水村档案与流式音频索引…' });

  const [globalState, setGlobalState] = useState<GlobalState>(() =>
    createDefaultGlobalState('ja'),
  );
  const globalStateRef = useRef<GlobalState>(globalState);
  globalStateRef.current = globalState;

  const [metadata, setMetadata] = useState<LoadedGameMetadata | null>(null);
  const metadataRef = useRef<LoadedGameMetadata | null>(null);
  metadataRef.current = metadata;

  const [baseScene, setBaseScene] = useState<BaseScene>('title');
  const [overlayStack, setOverlayStack] = useState<OverlayPanel[]>([]);
  const [cinematic, setCinematic] = useState<ActiveCinematic | null>(null);

  const [dialogueState, setDialogueState] = useState<ActiveDialogueState | null>(null);
  const [choiceState, setChoiceState] = useState<{
    limited: boolean;
    options: EvaluatedChoiceOption[];
  } | null>(null);

  const [speedMode, setSpeedMode] = useState<PlaySpeedMode>('normal');
  const speedModeRef = useRef<PlaySpeedMode>('normal');
  speedModeRef.current = speedMode;

  const [uiHidden, setUiHidden] = useState(false);
  const [hasAutoSave, setHasAutoSave] = useState(false);
  const [autoSaveToastVisible, setAutoSaveToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [skipTypewriterSignal, setSkipTypewriterSignal] = useState(0);
  const [, setRenderTick] = useState(0);

  const waitTimerRef = useRef<number | null>(null);
  const autoAdvanceTimerRef = useRef<number | null>(null);
  const typewriterDoneRef = useRef(true);
  const voiceReadyForAutoRef = useRef(true);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    window.setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 2400);
  }, []);

  const clearPendingTimers = useCallback(() => {
    if (waitTimerRef.current !== null) {
      window.clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
    }
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  }, []);

  const pushOverlay = useCallback((panel: OverlayPanel) => {
    setSpeedMode('normal');
    setOverlayStack((prev) => [...prev, panel]);
  }, []);

  const popOverlay = useCallback(() => {
    setOverlayStack((prev) => prev.slice(0, -1));
  }, []);

  const replaceTopOverlay = useCallback((panel: OverlayPanel) => {
    setOverlayStack((prev) => [...prev.slice(0, -1), panel]);
  }, []);

  const refreshAutoSaveFlag = useCallback(async () => {
    const exists = await saveDbRef.current.hasAutoSave();
    setHasAutoSave(exists || Boolean(globalStateRef.current.slotMeta[AUTO_SAVE_SLOT]?.active));
  }, []);

  const dispatchEffects = useCallback((effects: readonly VmEffect[], isSkipping: boolean) => {
    const audio = audioRef.current;
    const renderer = rendererRef.current;
    renderer?.applyVmEffects(effects);

    for (const eff of effects) {
      switch (eff.type) {
        case 'bgm_play':
          void audio.playBgm(eff.bgmId);
          break;
        case 'bgm_stop':
          audio.stopBgm();
          break;
        case 'bgm_fade_out':
          audio.fadeOutBgm(eff.durationFrames);
          break;
        case 'bgm_fade_in':
          audio.fadeInBgm(eff.durationFrames);
          break;
        case 'se_play':
          if (!isSkipping) {
            void audio.playSe(eff.seId);
          }
          break;
        case 'sound_effect':
          audio.setSoundEffect(eff.target, eff.effectGroup);
          break;
        default:
          break;
      }
    }
  }, []);

  const syncStageAndPreload = useCallback(async (animateTransitions: boolean) => {
    const vm = vmRef.current;
    const meta = metadataRef.current;
    const renderer = rendererRef.current;
    if (!vm || !meta || !renderer) return;

    const lang = globalStateRef.current.language;
    const graph = composeSceneGraph(vm.sessionState.stage, meta.resourceRegistry, lang);
    renderer.setUiOptions({
      opacitySetting: globalStateRef.current.settings.opacity,
      hidden: false,
      hasSpeaker: Boolean(vm.sessionState.stage.messageWindow.speaker),
    });
    await renderer.applySceneGraph(graph, { animateTransitions });

    // Trigger LookaheadPreloader in background
    const slotCharIds = vm.sessionState.stage.slots.map((s) =>
      s.active && s.kind === 'bust' ? s.charId : null,
    );
    const lookahead = collectLookaheadAssets(
      {
        scriptName: vm.sessionState.scriptName,
        lineIndex: vm.sessionState.lineIndex,
        maxYieldDepth: 10,
        loadScript: (name) => clientRef.current.getCachedScenario(lang, name),
        resourceRegistry: meta.resourceRegistry,
        soundRegistry: meta.soundRegistry,
      },
      slotCharIds,
    );
    renderer.preloadImages(lookahead.images, lang);
    audioRef.current.preloadClips(lookahead.audio);
  }, []);

  const stepVmForwardRef = useRef<() => Promise<void>>(async () => {});

  const tryScheduleAutoOrSkipAdvance = useCallback(() => {
    clearPendingTimers();
    if (overlayStack.length > 0 || cinematic !== null) return;

    const mode = speedModeRef.current;
    const vm = vmRef.current;
    if (!vm || vm.isWaitingForChoice() || vm.isEnded()) return;

    if (mode === 'skip') {
      const canContinueSkip =
        globalStateRef.current.settings.allSkip || Boolean(dialogueState?.alreadyRead);
      if (!canContinueSkip) {
        setSpeedMode('normal');
        return;
      }
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        void stepVmForwardRef.current();
      }, 28);
      return;
    }

    if (mode === 'auto' && typewriterDoneRef.current && voiceReadyForAutoRef.current) {
      const textLen = dialogueState?.richText.plainText.length ?? 10;
      const autoSpeed = globalStateRef.current.settings.autoSpeed;
      const delayMs = 450 + (autoSpeed + 1) * 28 * Math.min(textLen, 45);
      autoAdvanceTimerRef.current = window.setTimeout(() => {
        if (speedModeRef.current === 'auto') {
          void stepVmForwardRef.current();
        }
      }, delayMs);
    }
  }, [cinematic, clearPendingTimers, dialogueState, overlayStack.length]);

  const handleVmEvent = useCallback(
    async (ev: VmYieldEvent, skipping: boolean) => {
      const vm = vmRef.current;
      if (!vm) return;

      dispatchEffects(ev.effects, skipping);

      switch (ev.kind) {
        case 'dialogue': {
          await syncStageAndPreload(!skipping);
          rendererRef.current?.setUiOptions({
            opacitySetting: globalStateRef.current.settings.opacity,
            hidden: false,
            hasSpeaker: Boolean(ev.displaySpeaker),
          });
          setChoiceState(null);
          typewriterDoneRef.current = false;
          setDialogueState({
            speaker: ev.speaker,
            displaySpeaker: ev.displaySpeaker,
            speakerColorIndex: ev.speakerColorIndex,
            richText: ev.richText,
            alreadyRead: ev.alreadyRead,
            windowStyle: ev.windowStyle,
            messageType: ev.messageType,
            baseColorIndex: ev.baseColorIndex,
            secretBox: ev.secretBox,
          });

          if (ev.autoSaveTriggered) {
            const snap = vm.captureSaveSlot(AUTO_SAVE_SLOT);
            await saveDbRef.current.saveSlot(AUTO_SAVE_SLOT, snap, globalStateRef.current);
            setHasAutoSave(true);
            setAutoSaveToastVisible(true);
            window.setTimeout(() => setAutoSaveToastVisible(false), 1800);
          } else {
            void saveDbRef.current.saveGlobalState(globalStateRef.current);
          }

          if (!ev.alreadyRead && !globalStateRef.current.settings.allSkip && speedModeRef.current === 'skip') {
            setSpeedMode('normal');
          }

          if (ev.voiceId && (!skipping || !ev.alreadyRead)) {
            voiceReadyForAutoRef.current = false;
            void audioRef.current.playVoice(ev.voiceId, ev.charaChannel, () => {
              voiceReadyForAutoRef.current = true;
              tryScheduleAutoOrSkipAdvance();
            });
          } else {
            audioRef.current.stopVoice();
            voiceReadyForAutoRef.current = true;
          }

          setRenderTick((n) => n + 1);
          if (speedModeRef.current === 'skip') {
            tryScheduleAutoOrSkipAdvance();
          }
          break;
        }

        case 'choice': {
          setSpeedMode('normal');
          audioRef.current.stopVoice();
          setChoiceState({
            limited: ev.limited,
            options: ev.options,
          });
          await syncStageAndPreload(false);
          void saveDbRef.current.saveGlobalState(globalStateRef.current);
          setRenderTick((n) => n + 1);
          break;
        }

        case 'wait': {
          if (ev.waitKind === 'wipe_out') {
            rendererRef.current?.triggerWipeTransition('out', ev.colorType ?? 0, ev.durationUnits);
          } else if (ev.waitKind === 'wipe_in') {
            rendererRef.current?.triggerWipeTransition('in', ev.colorType ?? 0, ev.durationUnits);
          }
          await syncStageAndPreload(true);
          const waitMs = skipping ? 16 : Math.max(40, ev.durationSeconds * 1000);
          waitTimerRef.current = window.setTimeout(() => {
            waitTimerRef.current = null;
            void stepVmForwardRef.current();
          }, waitMs);
          break;
        }

        case 'movie': {
          setSpeedMode('normal');
          audioRef.current.stopBgm();
          audioRef.current.stopVoice();
          setCinematic({ kind: 'movie', movieName: ev.movieName });
          break;
        }

        case 'credits': {
          setSpeedMode('normal');
          const credits = metadataRef.current?.credits ?? [];
          setCinematic({ kind: 'credits', lines: credits });
          break;
        }

        case 'bonus': {
          setSpeedMode('normal');
          await saveDbRef.current.saveGlobalState(globalStateRef.current);
          const bonusLines = await clientRef.current.loadBonusLines(ev.bonusScript);
          setCinematic({
            kind: 'bonus',
            lines: bonusLines,
            speed: Math.max(24, ev.speed * 2),
            resumeVmAfter: true,
          });
          if (ev.voiceId) {
            void audioRef.current.playVoice(ev.voiceId, ev.charaChannel);
          }
          break;
        }

        case 'auto_mode': {
          setSpeedMode(ev.enabled ? 'auto' : 'normal');
          void stepVmForwardRef.current();
          break;
        }

        case 'end': {
          setSpeedMode('normal');
          audioRef.current.stopVoice();
          await saveDbRef.current.saveGlobalState(globalStateRef.current);
          setDialogueState(null);
          setChoiceState(null);
          setBaseScene('title');
          void audioRef.current.playBgm(17);
          if (ev.destination === 'endlist') {
            setOverlayStack([{ kind: 'endlist' }]);
          } else {
            setOverlayStack([]);
          }
          setRenderTick((n) => n + 1);
          break;
        }
      }
    },
    [dispatchEffects, syncStageAndPreload, tryScheduleAutoOrSkipAdvance],
  );

  const stepVmForward = useCallback(async () => {
    clearPendingTimers();
    const vm = vmRef.current;
    if (!vm || vm.isWaitingForChoice()) return;

    const isSkipping = speedModeRef.current === 'skip';
    const ev = vm.step({ skipAnimations: isSkipping });
    await handleVmEvent(ev, isSkipping);
  }, [clearPendingTimers, handleVmEvent]);

  stepVmForwardRef.current = stepVmForward;

  // Boot sequence: load IndexedDB GlobalState, load Metadata & Scenarios, mount PixiJS stage
  useEffect(() => {
    let cancelled = false;
    const renderer = new PixiStageRenderer();
    rendererRef.current = renderer;

    (async () => {
      const savedGlobal = await saveDbRef.current.loadGlobalState('ja');
      if (cancelled) return;
      setGlobalState(savedGlobal);
      globalStateRef.current = savedGlobal;

      const lang = savedGlobal.language;
      setBootProgress({ ready: false, message: '正在解析资源定义与剧情拓扑表…' });
      const meta = await clientRef.current.loadMetadata(lang);
      if (cancelled) return;
      setMetadata(meta);
      metadataRef.current = meta;
      audioRef.current.setRegistries(meta.soundRegistry, savedGlobal.settings);

      await clientRef.current.preloadCoreScenarios(lang, (loaded, total, name) => {
        if (!cancelled) {
          setBootProgress({
            ready: false,
            message: `正在装载剧本模块 (${loaded}/${total}) · ${name}…`,
          });
        }
      });
      if (cancelled) return;

      if (pixiHostRef.current) {
        await renderer.mount(pixiHostRef.current, {
          getLipSyncLevel: () => audioRef.current.getVoiceLipSyncLevel(),
        });
      }

      const vm = new ScenarioVM({
        loadScript: (name) => clientRef.current.getCachedScenario(globalStateRef.current.language, name),
        globalState: savedGlobal,
        chartPointMap: meta.chartEngine.chartPointMap,
        saveWhitelistMap: meta.chartEngine.saveWhitelistMap,
      });
      vmRef.current = vm;

      await refreshAutoSaveFlag();
      setBootProgress({ ready: true, message: '' });
    })();

    return () => {
      cancelled = true;
      clearPendingTimers();
      renderer.destroy();
    };
  }, [clearPendingTimers, refreshAutoSaveFlag]);

  // Trigger Auto/Skip scheduling whenever speedMode changes
  useEffect(() => {
    if (baseScene === 'main') {
      tryScheduleAutoOrSkipAdvance();
    }
  }, [speedMode, baseScene, tryScheduleAutoOrSkipAdvance]);

  // Global keyboard shortcuts (`Escape`, `Space`/`Enter`, `Control` quick-skip)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!bootProgress.ready) return;
      if (e.key === 'Escape') {
        if (cinematic) return;
        if (overlayStack.length > 0) {
          e.preventDefault();
          popOverlay();
          return;
        }
        if (baseScene === 'main') {
          e.preventDefault();
          if (speedModeRef.current !== 'normal') {
            setSpeedMode('normal');
          } else {
            setUiHidden((h) => {
              const next = !h;
              rendererRef.current?.setUiOptions({
                opacitySetting: globalStateRef.current.settings.opacity,
                hidden: next,
                hasSpeaker: Boolean(dialogueState?.displaySpeaker),
              });
              return next;
            });
          }
        }
      } else if (
        (e.key === 'Enter' || e.key === ' ') &&
        baseScene === 'main' &&
        overlayStack.length === 0 &&
        !cinematic &&
        !choiceState
      ) {
        const activeTag = document.activeElement?.tagName;
        if (activeTag === 'BUTTON' || activeTag === 'INPUT') return;
        e.preventDefault();
        if (uiHidden) {
          setUiHidden(false);
          rendererRef.current?.setUiOptions({
            opacitySetting: globalStateRef.current.settings.opacity,
            hidden: false,
            hasSpeaker: Boolean(dialogueState?.displaySpeaker),
          });
          return;
        }
        if (!typewriterDoneRef.current) {
          setSkipTypewriterSignal((s) => s + 1);
        } else {
          void stepVmForward();
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    baseScene,
    bootProgress.ready,
    choiceState,
    cinematic,
    dialogueState?.displaySpeaker,
    overlayStack.length,
    popOverlay,
    stepVmForward,
    uiHidden,
  ]);

  const startScenarioSession = useCallback(
    async (scriptName: string, label: string, fromBadEnd = false) => {
      clearPendingTimers();
      audioRef.current.unlockFromGesture();
      audioRef.current.stopBgm();
      audioRef.current.stopVoice();

      const vm = vmRef.current;
      const meta = metadataRef.current;
      if (!vm || !meta) return;

      await clientRef.current.preloadScenario(globalStateRef.current.language, scriptName);
      vm.setChartLookupMaps(meta.chartEngine.chartPointMap, meta.chartEngine.saveWhitelistMap);
      vm.startNewSession(scriptName, label, fromBadEnd);

      setOverlayStack([]);
      setUiHidden(false);
      setSpeedMode('normal');
      setBaseScene('main');
      await stepVmForward();
    },
    [clearPendingTimers, stepVmForward],
  );

  const handleLoadSlot = useCallback(
    async (slot: number) => {
      const savedSession = await saveDbRef.current.loadSlot(slot);
      if (!savedSession) {
        showToast('未找到该槽位的有效存档数据');
        return;
      }
      clearPendingTimers();
      audioRef.current.unlockFromGesture();
      audioRef.current.stopBgm();
      audioRef.current.stopVoice();

      const vm = vmRef.current;
      const meta = metadataRef.current;
      if (!vm || !meta) return;

      await clientRef.current.preloadScenario(
        globalStateRef.current.language,
        savedSession.scriptName,
      );
      vm.setChartLookupMaps(meta.chartEngine.chartPointMap, meta.chartEngine.saveWhitelistMap);
      vm.loadSession(savedSession);

      // Restore stage BGM if saved session had active BGM
      if (savedSession.stage.bgmPlaying && savedSession.stage.bgmId !== null) {
        void audioRef.current.playBgm(savedSession.stage.bgmId);
      }

      setOverlayStack([]);
      setUiHidden(false);
      setSpeedMode('normal');
      setBaseScene('main');
      showToast('已读取进度数据');
      await stepVmForward();
    },
    [clearPendingTimers, showToast, stepVmForward],
  );

  const handleSaveSlot = useCallback(
    async (slot: number) => {
      const vm = vmRef.current;
      if (!vm) return;
      const snap = vm.captureSaveSlot(slot);
      await saveDbRef.current.saveSlot(slot, snap, globalStateRef.current);
      setRenderTick((n) => n + 1);
      showToast(`已记录进度至槽位 NO.${String(slot).padStart(2, '0')}`);
    },
    [showToast],
  );

  const handleSwitchLanguage = useCallback(
    async (nextLang: GameLanguage) => {
      if (nextLang === globalStateRef.current.language) return;
      setBootProgress({ ready: false, message: `正在切换语言资源 (${nextLang.toUpperCase()})…` });
      const meta = await clientRef.current.loadMetadata(nextLang);
      await clientRef.current.preloadCoreScenarios(nextLang);

      globalStateRef.current.language = nextLang;
      await saveDbRef.current.saveGlobalState(globalStateRef.current);

      setMetadata(meta);
      metadataRef.current = meta;
      audioRef.current.setRegistries(meta.soundRegistry, globalStateRef.current.settings);
      vmRef.current?.setChartLookupMaps(
        meta.chartEngine.chartPointMap,
        meta.chartEngine.saveWhitelistMap,
      );
      setGlobalState({ ...globalStateRef.current });
      setBootProgress({ ready: true, message: '' });
      showToast(nextLang === 'en' ? 'Switched to English scripts' : '已切换为简体中文剧本');
    },
    [showToast],
  );

  const updateGlobalState = useCallback((mutator: (draft: GlobalState) => void) => {
    mutator(globalStateRef.current);
    audioRef.current.updateSettings(globalStateRef.current.settings);
    rendererRef.current?.setUiOptions({
      opacitySetting: globalStateRef.current.settings.opacity,
      hidden: uiHidden,
      hasSpeaker: Boolean(dialogueState?.displaySpeaker),
    });
    void saveDbRef.current.saveGlobalState(globalStateRef.current);
    setGlobalState({ ...globalStateRef.current });
  }, [dialogueState?.displaySpeaker, uiHidden]);

  const handleExportSavesJson = useCallback(async () => {
    const json = await saveDbRef.current.exportBundleJson(globalStateRef.current);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `ragingloop-saves-${stamp}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('存档 JSON 已导出下载');
  }, [showToast]);

  const handleImportSavesJson = useCallback(
    async (file: File) => {
      try {
        const text = await file.text();
        const { globalState: importedGlobal, importedSlotCount } =
          await saveDbRef.current.importBundleJson(text);
        const targetLang = importedGlobal.language;
        const meta = await clientRef.current.loadMetadata(targetLang);
        await clientRef.current.preloadCoreScenarios(targetLang);

        globalStateRef.current = importedGlobal;
        if (vmRef.current) {
          vmRef.current.globalState = importedGlobal;
          vmRef.current.setChartLookupMaps(
            meta.chartEngine.chartPointMap,
            meta.chartEngine.saveWhitelistMap,
          );
        }
        setMetadata(meta);
        metadataRef.current = meta;
        audioRef.current.setRegistries(meta.soundRegistry, importedGlobal.settings);
        setGlobalState({ ...importedGlobal });
        await refreshAutoSaveFlag();
        showToast(`成功导入全局进度与 ${importedSlotCount} 个存档槽！`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '导入存档失败：JSON 格式错误');
      }
    },
    [refreshAutoSaveFlag, showToast],
  );

  const topOverlay = overlayStack[overlayStack.length - 1] ?? null;
  const activeSession = vmRef.current?.sessionState ?? createDefaultSessionState();
  const canSkipCurrent = Boolean(
    dialogueState?.alreadyRead || globalState.settings.allSkip,
  );

  return (
    <div
      className="viewport-root"
      onClick={() => audioRef.current.unlockFromGesture()}
      onContextMenu={(e) => {
        e.preventDefault();
        if (overlayStack.length > 0) {
          popOverlay();
        } else if (baseScene === 'main' && !cinematic) {
          pushOverlay({ kind: 'menu' });
        }
      }}
    >
      <div className="stage-frame">
        {/* Persistent PixiJS v8 1280×720 Stage Canvas */}
        <div
          ref={pixiHostRef}
          className="pixi-host"
          style={{ visibility: baseScene === 'main' ? 'visible' : 'hidden' }}
        />

        {/* Boot Loader */}
        {!bootProgress.ready && (
          <div className="boot-screen">
            <div className="boot-spinner" />
            <p className="boot-text">{bootProgress.message}</p>
          </div>
        )}

        {/* Title Screen */}
        {bootProgress.ready && baseScene === 'title' && (
          <TitleScreen
            globalState={globalState}
            hasAutoSave={hasAutoSave}
            onContinueAutoSave={() => void handleLoadSlot(AUTO_SAVE_SLOT)}
            onStartOrOpenChart={() => {
              const entryLabel = LOCALIZED_STRINGS[globalState.language].chartEntryLabels[0];
              const tutorialSeen = (globalState.readLabels.get(entryLabel) ?? 0) > 0;
              if (tutorialSeen) {
                pushOverlay({ kind: 'chart', fromTitle: true });
              } else {
                void startScenarioSession('scenario01_start', entryLabel, false);
              }
            }}
            onOpenLoad={() => pushOverlay({ kind: 'saveload', mode: 'load' })}
            onOpenOptions={() => pushOverlay({ kind: 'options' })}
            onOpenExtra={() => pushOverlay({ kind: 'extra' })}
            onOpenEndlist={() => pushOverlay({ kind: 'endlist' })}
            onOpenGallery={() => pushOverlay({ kind: 'gallery' })}
            onSwitchLanguage={(lang) => void handleSwitchLanguage(lang)}
          />
        )}

        {/* Main Gameplay Dialogue & Choice HUD */}
        {bootProgress.ready && baseScene === 'main' && !cinematic && (
          <DialogueLayer
            dialogue={dialogueState}
            choice={choiceState}
            globalState={globalState}
            speedMode={speedMode}
            uiHidden={uiHidden}
            autoSaveToastVisible={autoSaveToastVisible}
            skipTypewriterSignal={skipTypewriterSignal}
            onTypewriterComplete={() => {
              typewriterDoneRef.current = true;
              tryScheduleAutoOrSkipAdvance();
            }}
            onAdvanceOrComplete={() => {
              if (speedModeRef.current !== 'normal') {
                setSpeedMode('normal');
                return;
              }
              void stepVmForward();
            }}
            onChooseOption={(idx) => {
              const vm = vmRef.current;
              if (!vm) return;
              vm.choose(idx);
              setChoiceState(null);
              void stepVmForward();
            }}
            onToggleAuto={() =>
              setSpeedMode((m) => (m === 'auto' ? 'normal' : 'auto'))
            }
            onToggleSkip={() => {
              if (!canSkipCurrent && speedMode !== 'skip') return;
              if (speedMode !== 'skip') {
                audioRef.current.stopVoice();
                audioRef.current.stopAllSe();
                setSpeedMode('skip');
              } else {
                setSpeedMode('normal');
              }
            }}
            onToggleHide={() => {
              setSpeedMode('normal');
              setUiHidden((h) => {
                const next = !h;
                rendererRef.current?.setUiOptions({
                  opacitySetting: globalStateRef.current.settings.opacity,
                  hidden: next,
                  hasSpeaker: Boolean(dialogueState?.displaySpeaker),
                });
                return next;
              });
            }}
            onOpenMenu={() => pushOverlay({ kind: 'menu' })}
            onOpenChart={() => pushOverlay({ kind: 'chart', fromTitle: false })}
            onOpenBacklog={() => pushOverlay({ kind: 'backlog' })}
          />
        )}

        {/* Screen Stack Overlays */}
        {bootProgress.ready && metadata && topOverlay?.kind === 'menu' && (
          <InGameMenuDrawer
            canSkip={canSkipCurrent}
            onClose={popOverlay}
            onAction={(act) => {
              popOverlay();
              switch (act) {
                case 'auto':
                  setSpeedMode('auto');
                  break;
                case 'skip':
                  if (canSkipCurrent) {
                    audioRef.current.stopVoice();
                    setSpeedMode('skip');
                  }
                  break;
                case 'hide':
                  setUiHidden(true);
                  rendererRef.current?.setUiOptions({
                    opacitySetting: globalStateRef.current.settings.opacity,
                    hidden: true,
                    hasSpeaker: Boolean(dialogueState?.displaySpeaker),
                  });
                  break;
                case 'log':
                  pushOverlay({ kind: 'backlog' });
                  break;
                case 'chart':
                  pushOverlay({ kind: 'chart', fromTitle: false });
                  break;
                case 'keylist':
                  pushOverlay({ kind: 'keylist' });
                  break;
                case 'summary':
                  pushOverlay({ kind: 'summary' });
                  break;
                case 'save':
                  pushOverlay({ kind: 'saveload', mode: 'save' });
                  break;
                case 'load':
                  pushOverlay({ kind: 'saveload', mode: 'load' });
                  break;
                case 'options':
                  pushOverlay({ kind: 'options' });
                  break;
                case 'next_choice': {
                  const vm = vmRef.current;
                  if (vm) {
                    audioRef.current.stopVoice();
                    vm.skipToNextChoiceOrEnd();
                    void stepVmForward();
                  }
                  break;
                }
                case 'title':
                  clearPendingTimers();
                  audioRef.current.stopVoice();
                  void audioRef.current.playBgm(17);
                  void saveDbRef.current.saveGlobalState(globalStateRef.current);
                  setBaseScene('title');
                  setOverlayStack([]);
                  break;
              }
            }}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'chart' && (
          <ScenarioChartModal
            chartEngine={metadata.chartEngine}
            globalState={globalState}
            sessionState={activeSession}
            fromTitle={topOverlay.fromTitle}
            onClose={popOverlay}
            onJumpToScenario={(scriptName, label) => {
              void startScenarioSession(scriptName, label, false);
            }}
            onOpenSaveLoad={(mode) => pushOverlay({ kind: 'saveload', mode })}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'backlog' && (
          <BacklogModal
            entries={activeSession.backlog}
            currentDate={activeSession.date}
            language={globalState.language}
            onReplayVoice={(voiceId, charaChannel, voiceEffect) => {
              audioRef.current.setSoundEffect('Voice', voiceEffect);
              void audioRef.current.playVoice(voiceId, charaChannel);
            }}
            onClose={popOverlay}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'saveload' && (
          <SaveLoadModal
            mode={topOverlay.mode}
            globalState={globalState}
            saveWhitelistMap={metadata.chartEngine.saveWhitelistMap}
            onClose={popOverlay}
            onSaveToSlot={handleSaveSlot}
            onLoadFromSlot={handleLoadSlot}
            onDeleteSlot={async (slot) => {
              await saveDbRef.current.deleteSlot(slot, globalStateRef.current);
              setGlobalState({ ...globalStateRef.current });
              showToast(`已删除槽位 NO.${String(slot).padStart(2, '0')}`);
            }}
            onExportJson={handleExportSavesJson}
            onImportJsonFile={handleImportSavesJson}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'keylist' && (
          <KeylistModal
            keylist={metadata.keylist}
            globalState={globalState}
            onClose={popOverlay}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'gallery' && (
          <GalleryModal
            gallery={metadata.gallery}
            resourceRegistry={metadata.resourceRegistry}
            globalState={globalState}
            onClose={popOverlay}
            onSwitchToEndlist={() => replaceTopOverlay({ kind: 'endlist' })}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'endlist' && (
          <EndlistModal
            globalState={globalState}
            onClose={popOverlay}
            onSwitchToGallery={() => replaceTopOverlay({ kind: 'gallery' })}
            onLaunchEndingScript={(label) => {
              void startScenarioSession('gameover', label, true);
            }}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'extra' && (
          <ExtraAndBonusModal
            globalState={globalState}
            onClose={popOverlay}
            onStartExtraStory={(scriptName) => {
              void startScenarioSession(scriptName, '', false);
            }}
            onPlayBonusTrack={async (bonusId, speed, voiceId, chara) => {
              const lines = await clientRef.current.loadBonusLines(bonusId);
              setCinematic({
                kind: 'bonus',
                lines,
                speed: speed * 2,
                resumeVmAfter: false,
              });
              void audioRef.current.playVoice(voiceId, chara);
            }}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'summary' && (
          <SummaryModal
            arasuji={metadata.arasuji}
            language={globalState.language}
            onClose={popOverlay}
          />
        )}

        {bootProgress.ready && metadata && topOverlay?.kind === 'options' && (
          <OptionsModal
            globalState={globalState}
            onUpdateGlobalState={updateGlobalState}
            onSwitchLanguage={(lang) => void handleSwitchLanguage(lang)}
            onAuditionVoice={(voiceId, charaId) => {
              void audioRef.current.playVoice(voiceId, String(charaId));
            }}
            onAuditionSe={() => {
              void audioRef.current.playSe(15);
            }}
            onLaunchChartUnlock={() => {
              const unlockLabel = LOCALIZED_STRINGS[globalState.language].chartUnlockLabel;
              void startScenarioSession('chart_unlock', unlockLabel, false);
            }}
            onResetAllData={async () => {
              clearPendingTimers();
              audioRef.current.stopVoice();
              audioRef.current.stopBgm();
              const fresh = await saveDbRef.current.resetAllData(globalStateRef.current.language);
              globalStateRef.current = fresh;
              if (vmRef.current) {
                vmRef.current.globalState = fresh;
              }
              setGlobalState({ ...fresh });
              setHasAutoSave(false);
              setOverlayStack([]);
              setBaseScene('title');
              showToast('已初始化全部进度与设定');
            }}
            onClose={popOverlay}
          />
        )}

        {/* Cinematic Overlays (`#Movie`, `#Staff`, `#Bonus`) */}
        {cinematic?.kind === 'movie' && (
          <MovieOverlay
            movieName={cinematic.movieName}
            language={globalState.language}
            onFinished={() => {
              setCinematic(null);
              void stepVmForward();
            }}
          />
        )}

        {cinematic?.kind === 'credits' && (
          <CreditsOrBonusOverlay
            mode="credits"
            lines={cinematic.lines}
            baseSpeedPxPerSec={72}
            onFinished={() => {
              setCinematic(null);
              void stepVmForward();
            }}
          />
        )}

        {cinematic?.kind === 'bonus' && (
          <CreditsOrBonusOverlay
            mode="bonus"
            lines={cinematic.lines}
            baseSpeedPxPerSec={cinematic.speed}
            onFinished={() => {
              const shouldResume = cinematic.resumeVmAfter;
              audioRef.current.stopVoice();
              setCinematic(null);
              if (shouldResume) {
                void stepVmForward();
              }
            }}
          />
        )}

        {/* Toast Notification (`Game.ShowToast`) */}
        {toastMessage && <div className="toast-banner">{toastMessage}</div>}
      </div>
    </div>
  );
}
