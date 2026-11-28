const sorted = (set) => [...set].sort((a, b) => a - b);

function stageProjection(stage) {
  return [stage.bgResourceId ?? -1, ...stage.bgColor, stage.wipe.state === 'out' ? 1 : 0,
    stage.wipe.colorType, stage.wipe.durationFrames, stage.bgmId ?? -1, +stage.bgmPlaying,
    stage.bgmVolumeMultiplier, stage.soundEffect.bgmGroup, stage.soundEffect.seGroup,
    stage.soundEffect.voiceGroup, stage.quake.continuousIntensity,
    stage.messageWindow.windowStyle, stage.messageWindow.messageType, stage.messageWindow.baseColorIndex,
    +stage.messageWindow.secretBox, stage.slots.filter((s) => s.active).map((s) => [
      s.slot, s.kind, s.charId ?? -1, s.spriteStudioId ?? -1, s.x, s.y, +s.yAuto, s.rotation,
      s.scalePercent, s.alphaPercent, s.zOrderOverride ?? -1,
      s.face ? Object.values(s.face) : [], s.items.reduce((mask, item, i) => mask | (+item << i), 0),
      s.anim ? Object.values(s.anim) : [],
    ])];
}

export function traceSnapshot(vm, event, fullLabels = true) {
  const s = vm.sessionState;
  const g = vm.globalState;
  const effects = event.effects.map((effect) => Object.values(effect));
  let detail;
  switch (event.kind) {
    case 'dialogue':
      detail = [event.displaySpeaker, event.richText.plainText, event.voiceId ?? '',
        event.charaChannel ?? '', +event.alreadyRead, event.speakerColorIndex, event.voiceEffect];
      break;
    case 'choice':
      detail = [+event.limited, event.options.map((o) => [o.displayText, o.conditionRaw,
        +o.locked, +o.hasDoneBadge, o.keyBadges.map((b) => [b.keyId, +b.held])])];
      break;
    case 'wait':
      detail = [event.waitKind, event.durationUnits, event.colorType ?? -1];
      break;
    case 'end':
      detail = [event.destination];
      break;
    case 'movie':
      detail = [event.movieName];
      break;
    case 'credits':
      detail = [];
      break;
    case 'bonus':
      detail = [event.bonusScript, event.speed, event.voiceId, event.charaChannel];
      break;
    case 'auto_mode':
      detail = [+event.enabled];
      break;
    default:
      throw new Error('Unexpected stop ' + event.kind);
  }
  return JSON.stringify([event.kind, s.scriptName, s.lineIndex + 1,
    s.lastDialogueLineIndex + 1, s.lastChartLabel, s.lastSaveLabel, s.date, s.cmpRegister,
    +s.autoSavePending, sorted(g.globalFlags), sorted(s.localFlags), sorted(g.unlockedTrophies),
    fullLabels || event.kind === 'choice' || event.kind === 'end'
      ? [...g.readLabels].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))) : [],
    [...g.readLines.values()].reduce((sum, lines) => sum + lines.size, 0), detail, effects,
    stageProjection(s.stage), [...g.unlockedBonuses].sort(), +s.autoModeLocked, +s.fromBadEnd]);
}
