import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chart, core, loadScript, local, newVm } from './corpus.mjs';

const trace = [];
const media = [];
const summary = [];
const ops = new Set();
let saves = new Map();
let vm = newVm();
let event;
let sample = false;
let progress;
let stepCount = 0;
const sorted = (set) => [...set].sort((a, b) => a - b);
const mark = (note) => summary.push({ note, step: stepCount, script: vm.sessionState.scriptName,
  line: vm.sessionState.lineIndex + 1, label: vm.sessionState.lastChartLabel });

function watchCommands() {
  // Observe the real dispatcher during recording. Its results still come from step().
  const original = vm.executeCommand;
  vm.executeCommand = function (node, ...args) {
    ops.add(node.name);
    return original.call(this, node, ...args);
  };
}
watchCommands();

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

function step() {
  event = vm.step();
  stepCount++;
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
    default:
      throw new Error('Unexpected stop ' + event.kind);
  }
  trace.push(['step', JSON.stringify([event.kind, s.scriptName, s.lineIndex + 1,
    s.lastDialogueLineIndex + 1, s.lastChartLabel, s.lastSaveLabel, s.date, s.cmpRegister,
    +s.autoSavePending, sorted(g.globalFlags), sorted(s.localFlags), sorted(g.unlockedTrophies),
    [...g.readLabels].sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
    [...g.readLines.values()].reduce((sum, lines) => sum + lines.size, 0), detail, effects,
    stageProjection(s.stage)])]);
  if (sample) media.push({ script: s.scriptName, line: s.lineIndex + 1, stage: s.stage,
    text: event.kind === 'dialogue' ? [event.displaySpeaker, event.richText.plainText] :
      event.kind === 'choice' ? event.options.map((o) => o.displayText) : [],
    voice: event.voiceId, effects: event.effects });
  // Keep the stage snapshot independent of later TS mutations.
  if (sample) media.at(-1).stage = core.cloneStageSnapshot(s.stage);
  return event;
}

function reach(script, line, selected = new Map()) {
  for (let i = 0; i < 10_000; i++) {
    step();
    if (vm.sessionState.scriptName === script && vm.sessionState.lineIndex + 1 === line) return;
    if (event.kind === 'choice') {
      const at = vm.sessionState.lineIndex + 1;
      assert(selected.has(at), 'Unexpected choice at ' + at);
      choose(selected.get(at));
    }
    assert.notEqual(event.kind, 'end');
  }
  throw new Error(`Did not reach ${script}:${line}`);
}
function choose(index, locked = false) {
  if (locked) assert.throws(() => vm.choose(index), /locked/);
  else vm.choose(index);
  trace.push([locked ? 'locked' : 'choose', index]);
}
function save(slot) {
  saves.set(slot, core.serializeSessionState(vm.captureSaveSlot(slot, '2000/01/01 00:00')));
  trace.push(['save', slot]);
}
function load(slot) {
  vm.loadSession(core.deserializeSessionState(saves.get(slot)));
  trace.push(['load', slot]);
}
function restart() {
  vm = newVm(core.deserializeGlobalState(core.serializeGlobalState(vm.globalState)));
  watchCommands();
  trace.push(['restart']);
}
function chartJump(id, row, col) {
  const jump = chart.activateNode(id, row, col, vm.globalState, vm.sessionState);
  assert.equal(jump.action, 'jump_scenario');
  vm.startNewSession(jump.scriptName, jump.label);
  trace.push(['chart', id, row, col]);
}

const chapter = 'scenario02_victim';
const entry = core.LOCALIZED_STRINGS.ja.chartEntryLabels[1];
vm.startNewSession('scenario01_start', entry);
trace.push(['start', 'scenario01_start', entry]);
reach(chapter, 12917, new Map([[1026, 0], [3833, 0]]));
assert.equal(event.voiceId, '00414_04');
mark('由零钥匙新档生成的台词检查点');
trace.push(['checkpoint']);
progress = { global: JSON.parse(core.serializeGlobalState(vm.globalState)),
  session: JSON.parse(core.serializeSessionState(vm.captureSaveSlot(0, '2000/01/01 00:00'))) };
sample = true;
save(0);
load(0);
step();
assert.equal(event.alreadyRead, true);
const voiced = event.voiceId;
assert.equal(voiced, '00414_04');
reach(chapter, 13964, new Map([[12976, 0]]));
assert.equal(event.options[1].locked, true);
mark('第二项需要 KEY/02');
choose(1, true);
save(1);
load(1);
step();
assert.equal(event.options[1].locked, true);
choose(0);
reach(chapter, 14645);
assert.match(event.richText.plainText, /BAD END\/No\.2/);
assert(vm.globalState.globalFlags.has(2));
mark('坏结局 No.2 已取得 KEY/02');
reach(chapter, 14651);
choose(0);
reach('gameover', 210);
mark('跨章播放坏结局提示');
restart();
load(0);
step();
assert.equal(event.voiceId, voiced);
assert.equal(event.alreadyRead, true);
assert(vm.globalState.globalFlags.has(2));
load(1);
step();
assert.deepEqual(event.options.map((x) => x.locked), [false, false]);
mark('旧选择槽按当前 C 状态重新计算锁');
chartJump('C02_01', 13, 0);
assert.equal(vm.sessionState.localFlags.size, 0);
reach(chapter, 13964);
assert.deepEqual(event.options.map((x) => x.locked), [false, false]);
mark('流程图 C02_01 [13,0] 回跳后第二项可选');
choose(1);
reach(chapter, 14721);
assert.equal(event.voiceId, '00417_04');
mark('已走入解锁路线');
assert.equal(loadScript(chapter).labels.get('Ｑ．是否追寻惨叫声') + 1, 13953);

const outputs = {
  'trace.tsv': trace.map((row) => row.join('\t')).join('\n') + '\n',
  'media.json': JSON.stringify(media),
  'route.json': JSON.stringify({ stepCount, summary, ops: [...ops].sort(), progress }, null, 2) + '\n',
};
fs.mkdirSync(local, { recursive: true });
for (const [name, data] of Object.entries(outputs)) {
  const file = path.join(local, name);
  if (process.argv.includes('--verify')) assert.equal(fs.readFileSync(file, 'utf8'), data, name);
  else fs.writeFileSync(file, data);
}
console.log(`${stepCount} ordinary TS step() stops, ${media.length} sample stops, ${ops.size} command kinds`);
for (const { note, script, line } of summary) console.log(`${script}:${line} ${note}`);
