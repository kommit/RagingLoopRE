import { useEffect, useMemo, useRef, useState } from 'react';
import {
  GLOBAL_FLAGS,
  MESSAGE_BASE_COLORS_RGB,
  SPEAKER_COLORS_RGB,
  renderCensoredCharacter,
  rgbToHex,
  type EvaluatedChoiceOption,
  type GlobalState,
  type ParsedRichText,
  type RichTextNode,
} from '@ragingloop/core';

export type PlaySpeedMode = 'normal' | 'auto' | 'skip';

export interface ActiveDialogueViewProps {
  dialogue: {
    speaker: string;
    displaySpeaker: string;
    speakerColorIndex: number;
    richText: ParsedRichText;
    alreadyRead: boolean;
    windowStyle: number;
    messageType: number;
    baseColorIndex: number;
    secretBox: boolean;
  } | null;
  choice: {
    limited: boolean;
    options: EvaluatedChoiceOption[];
  } | null;
  globalState: GlobalState;
  speedMode: PlaySpeedMode;
  uiHidden: boolean;
  autoSaveToastVisible: boolean;
  onAdvanceOrComplete: () => void;
  onChooseOption: (index: number) => void;
  onToggleAuto: () => void;
  onToggleSkip: () => void;
  onToggleHide: () => void;
  onOpenMenu: () => void;
  onOpenChart: () => void;
  onOpenBacklog: () => void;
  onTypewriterComplete?: () => void;
  skipTypewriterSignal: number;
}

interface FlattenedGlyphStep {
  nodeIndex: number;
  charOffset: number;
  delayFrames: number;
}

function buildTypewriterSchedule(
  nodes: readonly RichTextNode[],
  defaultSpeedSetting: number,
): { totalGlyphs: number; cumulativeFrames: number[] } {
  // messageSpeed: 0..4 where 4 = slowest (4 frames/char), 2 = normal (2 frames/char), 0 = instant!
  // Note: in `OptionScene.cs`, `save.MessageSpeed = 4 - sliderIndex`.
  const baseFramesPerChar = Math.max(0, defaultSpeedSetting);
  let currentSpeed = baseFramesPerChar;
  let extraWaitFrames = 0;
  let runningFrames = 0;
  const cumulativeFrames: number[] = [];

  for (const node of nodes) {
    if (node.type === 'wait') {
      extraWaitFrames += node.frames;
    } else if (node.type === 'speed') {
      currentSpeed = node.speed === 'reset' ? baseFramesPerChar : node.speed;
    } else if (node.type === 'text') {
      for (let i = 0; i < node.text.length; i++) {
        runningFrames += currentSpeed + extraWaitFrames;
        extraWaitFrames = 0;
        cumulativeFrames.push(runningFrames);
      }
    } else if (node.type === 'ruby') {
      for (let i = 0; i < node.baseText.length; i++) {
        runningFrames += currentSpeed + extraWaitFrames;
        extraWaitFrames = 0;
        cumulativeFrames.push(runningFrames);
      }
    }
  }

  return {
    totalGlyphs: cumulativeFrames.length,
    cumulativeFrames,
  };
}

export function DialogueLayer(props: ActiveDialogueViewProps) {
  const {
    dialogue,
    choice,
    globalState,
    speedMode,
    uiHidden,
    autoSaveToastVisible,
    onAdvanceOrComplete,
    onChooseOption,
    onToggleAuto,
    onToggleSkip,
    onToggleHide,
    onOpenMenu,
    onOpenChart,
    onOpenBacklog,
    onTypewriterComplete,
    skipTypewriterSignal,
  } = props;

  const horrorCensor = globalState.globalFlags.has(GLOBAL_FLAGS.HORROR_CENSOR);
  const rubySetting = globalState.settings.rubyMode;

  const schedule = useMemo(() => {
    if (!dialogue) return { totalGlyphs: 0, cumulativeFrames: [] };
    return buildTypewriterSchedule(
      dialogue.richText.nodes,
      speedMode === 'skip' ? 0 : globalState.settings.messageSpeed,
    );
  }, [dialogue, globalState.settings.messageSpeed, speedMode]);

  const maxScheduleFrames =
    schedule.cumulativeFrames[schedule.cumulativeFrames.length - 1] ?? 0;
  const instantComplete =
    !dialogue || schedule.totalGlyphs === 0 || maxScheduleFrames === 0 || speedMode === 'skip';

  const [glyphProgress, setGlyphProgress] = useState<{
    forDialogue: ActiveDialogueViewProps['dialogue'];
    count: number;
  }>(() => ({
    forDialogue: dialogue,
    count: instantComplete ? schedule.totalGlyphs : 0,
  }));

  // Synchronously derive visible glyph count during render so a newly arrived `dialogue`
  // NEVER paints even 1 frame with the previous line's glyph count before `useEffect` runs.
  const visibleGlyphs =
    glyphProgress.forDialogue === dialogue
      ? instantComplete
        ? schedule.totalGlyphs
        : glyphProgress.count
      : instantComplete
        ? schedule.totalGlyphs
        : 0;

  const completedRef = useRef(false);
  const onTypewriterCompleteRef = useRef(onTypewriterComplete);
  onTypewriterCompleteRef.current = onTypewriterComplete;
  const lastSkipSignalRef = useRef(skipTypewriterSignal);

  useEffect(() => {
    if (!dialogue) {
      setGlyphProgress({ forDialogue: null, count: 0 });
      completedRef.current = true;
      return;
    }
    if (instantComplete) {
      setGlyphProgress({ forDialogue: dialogue, count: schedule.totalGlyphs });
      completedRef.current = true;
      onTypewriterCompleteRef.current?.();
      return;
    }

    setGlyphProgress({ forDialogue: dialogue, count: 0 });
    completedRef.current = false;
    const startMs = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      // A manual reveal can complete the line while this frame is pending.
      if (completedRef.current) return;

      const elapsedFrames = ((now - startMs) / 1000) * 60;
      let count = 0;
      while (
        count < schedule.cumulativeFrames.length &&
        schedule.cumulativeFrames[count] <= elapsedFrames
      ) {
        count++;
      }
      setGlyphProgress({ forDialogue: dialogue, count });
      if (count >= schedule.totalGlyphs) {
        completedRef.current = true;
        onTypewriterCompleteRef.current?.();
      } else {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [dialogue, schedule, instantComplete]);

  useEffect(() => {
    if (skipTypewriterSignal !== lastSkipSignalRef.current) {
      lastSkipSignalRef.current = skipTypewriterSignal;
      if (dialogue && !completedRef.current) {
        setGlyphProgress({ forDialogue: dialogue, count: schedule.totalGlyphs });
        completedRef.current = true;
        onTypewriterCompleteRef.current?.();
      }
    }
  }, [skipTypewriterSignal, dialogue, schedule.totalGlyphs]);

  const handleStageClick = () => {
    if (choice) return;
    if (uiHidden) {
      onToggleHide();
      return;
    }
    if (dialogue && !completedRef.current && visibleGlyphs < schedule.totalGlyphs) {
      setGlyphProgress({ forDialogue: dialogue, count: schedule.totalGlyphs });
      completedRef.current = true;
      onTypewriterCompleteRef.current?.();
      return;
    }
    onAdvanceOrComplete();
  };

  const canSkip = Boolean(dialogue?.alreadyRead || globalState.settings.allSkip);

  const speakerHex = dialogue
    ? rgbToHex(SPEAKER_COLORS_RGB[dialogue.speakerColorIndex] ?? SPEAKER_COLORS_RGB[0])
    : '#ffffff';
  const baseColorHex = dialogue
    ? rgbToHex(MESSAGE_BASE_COLORS_RGB[dialogue.baseColorIndex] ?? MESSAGE_BASE_COLORS_RGB[0])
    : '#ffffff';

  const renderRichNodes = () => {
    if (!dialogue) return null;
    let remaining = visibleGlyphs;
    const elements: React.ReactNode[] = [];

    dialogue.richText.nodes.forEach((node, idx) => {
      if (node.type === 'wait' || node.type === 'speed') {
        return;
      }
      if (remaining <= 0) return;
      if (node.type === 'newline') {
        elements.push(<br key={`br-${idx}`} />);
        return;
      }

      if (node.type === 'text') {
        const sliceLen = Math.min(remaining, node.text.length);
        remaining -= sliceLen;
        let sliceText = node.text.slice(0, sliceLen);
        if (node.horror && horrorCensor) {
          sliceText = Array.from(sliceText)
            .map((ch) => renderCensoredCharacter(ch, true, true))
            .join('');
        }

        const classes = ['rt-span'];
        if (node.emphasisDot) classes.push('rt-dot');
        if (node.horror && !horrorCensor) classes.push('rt-horror');
        if (node.shake) classes.push('rt-shake');
        if (node.color === '1') classes.push('rt-red');
        if (node.color === '0') classes.push('rt-white');

        elements.push(
          <span key={`t-${idx}`} className={classes.join(' ')}>
            {sliceText}
          </span>,
        );
        return;
      }

      if (node.type === 'ruby') {
        const sliceLen = Math.min(remaining, node.baseText.length);
        remaining -= sliceLen;
        let baseSlice = node.baseText.slice(0, sliceLen);
        if (node.horror && horrorCensor) {
          baseSlice = Array.from(baseSlice)
            .map((ch) => renderCensoredCharacter(ch, true, true))
            .join('');
        }
        // In `Message.cs` line 280: `(yomi)` (`paren`) always shows; `{yomi}`/`[yomi]` toggle with RubyMode
        const showRuby =
          sliceLen === node.baseText.length &&
          node.rubyText.length > 0 &&
          (node.bracketKind === 'paren' || rubySetting);

        const classes = ['rt-ruby'];
        if (node.color === '1') classes.push('rt-red');
        if (node.horror && !horrorCensor) classes.push('rt-horror');

        elements.push(
          <ruby key={`rb-${idx}`} className={classes.join(' ')}>
            {baseSlice}
            {showRuby && <rt>{node.rubyText}</rt>}
          </ruby>,
        );
      }
    });

    // Keep track of unused type reference warning cleanliness
    void (null as FlattenedGlyphStep | null);
    return elements;
  };

  const isFullscreenMonologue = dialogue?.messageType === 1;
  const isWindowVisible =
    !uiHidden && dialogue && (dialogue.windowStyle !== -1 || isFullscreenMonologue);

  return (
    <div className="hud-layer" onClick={handleStageClick}>
      {/* Status Indicators (Auto / Skip / AutoSave / Hide) */}
      <div className="hud-status-pills" onClick={(e) => e.stopPropagation()}>
        {speedMode === 'auto' && <span className="status-pill pill-auto">AUTO 自动推进</span>}
        {speedMode === 'skip' && <span className="status-pill pill-skip">SKIP 快进中</span>}
        {dialogue?.secretBox && !uiHidden && (
          <span className="status-pill pill-secret">暴露模式 · REVELATION</span>
        )}
        {autoSaveToastVisible && <span className="status-pill pill-save">AUTO SAVED</span>}
        {uiHidden && (
          <button type="button" className="status-pill pill-unhide" onClick={onToggleHide}>
            显示界面 (ESC / 点击)
          </button>
        )}
      </div>

      {/* Choice Modal (`#Select` & `#SelectLimited`) */}
      {!uiHidden && choice && (
        <div
          className="choice-backdrop"
          role="group"
          aria-label="剧情分支选择"
          onClick={(e) => e.stopPropagation()}
        >
          {choice.options.map((opt) => (
            <button
              key={opt.index}
              type="button"
              disabled={opt.locked}
              className={`choice-bar ${opt.locked ? 'is-locked' : ''} ${opt.hasDoneBadge ? 'is-done' : ''}`}
              onClick={() => onChooseOption(opt.index)}
            >
              <span className="choice-label">
                {opt.locked ? '🔒 条件未解锁（缺少关键 KEY）' : opt.displayText}
              </span>
              <span className="choice-badges">
                {opt.hasDoneBadge && (
                  <span className="choice-done-tag" title="已体验过的结局分支">
                    已踏破
                  </span>
                )}
                {opt.keyBadges.map((kb) => (
                  <span
                    key={kb.keyId}
                    className={`key-chip ${kb.held ? 'is-held' : 'is-missing'}`}
                  >
                    KEY {String(kb.keyId).padStart(2, '0')}
                  </span>
                ))}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Main Dialogue Window / Fullscreen Monologue */}
      {isWindowVisible && (
        <div
          className={`dialogue-region ${isFullscreenMonologue ? 'is-fullscreen' : 'is-window'} ${
            dialogue.secretBox ? 'is-secret' : ''
          }`}
          style={{ color: baseColorHex }}
        >
          {!isFullscreenMonologue && dialogue.displaySpeaker && (
            <div className="speaker-plate" style={{ color: speakerHex }}>
              {dialogue.displaySpeaker}
            </div>
          )}
          <div className="dialogue-body">
            {renderRichNodes()}
            {visibleGlyphs >= schedule.totalGlyphs && !choice && speedMode === 'normal' && (
              <span className="next-cursor" aria-hidden="true">
                ▾
              </span>
            )}
          </div>
        </div>
      )}

      {/* Bottom Control Bar (`MainScene.cs` lines 219-297) */}
      {!uiHidden && (
        <nav
          className="hud-bottom-bar"
          aria-label="游戏快捷控制栏"
          onClick={(e) => e.stopPropagation()}
        >
          <button type="button" className="hud-btn" onClick={onOpenMenu}>
            MENU 选单
          </button>
          <div className="hud-btn-group">
            <button type="button" className="hud-btn" onClick={onOpenChart}>
              CHART 路线图
            </button>
            <button type="button" className="hud-btn" onClick={onOpenBacklog}>
              LOG 记录
            </button>
            <button
              type="button"
              className={`hud-btn ${speedMode === 'auto' ? 'is-active' : ''}`}
              onClick={onToggleAuto}
            >
              AUTO 自动
            </button>
            <button
              type="button"
              disabled={!canSkip && speedMode !== 'skip'}
              className={`hud-btn ${speedMode === 'skip' ? 'is-active' : ''}`}
              onClick={onToggleSkip}
            >
              SKIP 快进
            </button>
            <button type="button" className="hud-btn" onClick={onToggleHide}>
              HIDE 隐藏
            </button>
          </div>
        </nav>
      )}
    </div>
  );
}
