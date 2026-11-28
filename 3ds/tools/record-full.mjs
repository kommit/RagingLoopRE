import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { core, loadScript, local, newVm } from './corpus.mjs';
import { traceSnapshot } from './snapshot.mjs';

const output = path.join(local, 'full');
const tracePath = path.join(output, 'trace.tsv');
const verify = process.argv.includes('--verify');
fs.mkdirSync(output, { recursive: true });
const writer = verify ? null : fs.openSync(tracePath + '.tmp', 'w');
const hash = crypto.createHash('sha256');
const lines = [];
function flush() {
  if (!lines.length) return;
  const bytes = Buffer.from(lines.join(''));
  hash.update(bytes);
  if (writer !== null) assert.equal(fs.writeSync(writer, bytes), bytes.length);
  lines.length = 0;
}
function record(...fields) {
  lines.push(fields.join('\t') + '\n');
  if (lines.length >= 256) flush();
}

let vm = newVm();
const commands = new Set();
const counts = new Map();
const scripts = new Set();
let steps = 0;
let choices = 0;
let trueEnding = false;
let sawTrueEndingCard = false;
let mainSteps = 0;
const extraSteps = {};
const keys = Array.from({ length: 20 }, (_, i) => i + 1);

function watch() {
  const original = vm.executeCommand;
  vm.executeCommand = function (node, ...args) {
    commands.add(node.name);
    return original.call(this, node, ...args);
  };
}
function start(script, label = '', fromBadEnd = false) {
  vm.startNewSession(script, label, fromBadEnd);
  record('start', script, label, +fromBadEnd);
}
function step() {
  const event = vm.step();
  steps++;
  scripts.add(vm.sessionState.scriptName);
  counts.set(event.kind, (counts.get(event.kind) ?? 0) + 1);
  record('step-full', traceSnapshot(vm, event, false));
  return event;
}
function choose(index) {
  vm.choose(index);
  choices++;
  record('choose', index);
}
const keyCount = () => keys.filter((key) => vm.globalState.globalFlags.has(key)).length;

function playMain() {
  const checkpoints = new Map();
  const explored = new Set();
  const revisited = new Set();
  let pending = null;
  assert.equal(keyCount(), 0);
  start('scenario01_start', core.LOCALIZED_STRINGS.ja.chartEntryLabels[1]);
  record('assert-keys', 0);

  for (let episode = 0; episode < 500; episode++) {
    let override = pending?.option;
    if (pending) {
      vm.loadSession(pending.checkpoint.session);
      record('load-choice', pending.checkpoint.site);
    }
    for (let hops = 0; hops < 60;) {
      assert(steps < 1_000_000, 'Main route exceeded stop limit');
      const event = step();
      if (event.kind === 'dialogue' && event.scriptName === 'scenario07_last' &&
          event.richText.plainText.includes('END/TURE')) sawTrueEndingCard = true;
      if (event.kind === 'end') {
        if (event.scriptName === 'scenario07_last' && sawTrueEndingCard &&
            vm.globalState.globalFlags.has(core.GLOBAL_FLAGS.GAME_CLEAR)) {
          trueEnding = true;
          record('assert-end', 'scenario07_last', 'title');
          if (keyCount() === 20) return;
        }
        break;
      }
      if (event.kind !== 'choice') continue;
      hops++;
      const site = `${event.scriptName}:${event.lineIndex + 1}`;
      const unlocked = event.options.filter((option) => !option.locked);
      assert(unlocked.length, 'No selectable choice at ' + site);
      if (event.scriptName === 'gameover') {
        choose(unlocked.find((o) => o.index === 1)?.index ?? unlocked[0].index);
        break;
      }
      if (!checkpoints.has(site)) {
        checkpoints.set(site, { site, session: vm.captureSaveSlot(0, '2000/01/01 00:00'), options: event.options });
        record('save-choice', site);
      }
      const fresh = unlocked.filter((o) => !explored.has(site + '#' + o.index));
      if (override === undefined && fresh.length === 0) {
        // A repeated choice can lead somewhere new after global flags change.
        const state = site + ':' + [...vm.globalState.globalFlags].sort((a, b) => a - b).join(',');
        if (revisited.has(state)) break;
        revisited.add(state);
      }
      const index = override ?? (fresh.find((o) => o.conditionRaw.includes('f')) ?? fresh[0] ?? unlocked.at(-1)).index;
      assert(unlocked.some((o) => o.index === index), `Previously unlocked choice changed at ${site}`);
      override = undefined;
      explored.add(site + '#' + index);
      choose(index);
    }
    pending = null;
    for (const checkpoint of checkpoints.values()) {
      const next = checkpoint.options.find((o) => !explored.has(checkpoint.site + '#' + o.index) &&
        !core.evaluateChoiceCondition(o.conditionRaw, vm.globalState.globalFlags).locked);
      if (next) {
        pending = { checkpoint, option: next.index };
        break;
      }
    }
    if (!pending) break;
  }
}

try {
  watch();
  playMain();
  assert.equal(keyCount(), 20, 'Not all keys were earned');
  assert(trueEnding, 'True ending did not finish');
  for (const i of Array.from({ length: 8 }, (_, n) => n + 1))
    assert([...scripts].some((s) => s.startsWith('scenario0' + i + '_')), 'Missing main chapter ' + i);

  record('assert-keys', 20);
  mainSteps = steps;

  // Bonus comments live in a separate gallery branch of the real gameover script.
  start('gameover', 'ＭＥＳ陽明');
  let bonusSeen = false;
  for (let i = 0; i < 30; ++i) {
    const event = step();
    if (event.kind === 'bonus') {
      assert.equal(event.bonusScript, 'bonus01');
      assert(vm.globalState.unlockedBonuses.has(event.bonusScript));
      bonusSeen = true;
    }
    if (event.kind === 'choice') {
      assert(bonusSeen, 'Bonus did not yield before returning to its menu');
      break;
    }
    assert(i < 29, 'Bonus did not resume to the gallery menu');
  }
  // Exercise the ending-list return separately from the fresh main route.
  start('scenario07_last', '見ないＥ４', true);
  assert.equal(step().kind, 'wait');
  const returnToEndlist = step();
  assert.equal(returnToEndlist.kind, 'end');
  assert.equal(returnToEndlist.destination, 'endlist');
  record('assert-end', 'scenario07_last', 'endlist');

  // Round-trip earned C progress and unlocked Bonus entries before extras.
  vm = newVm(core.deserializeGlobalState(core.serializeGlobalState(vm.globalState)));
  watch();
  record('restart');
  for (const script of core.EXTRA_SCRIPTS) {
    const before = steps;
    start(script);
    for (let i = 0; i < 20_000; ++i) {
      const event = step();
      if (event.kind === 'end') {
        assert.equal(event.scriptName, script);
        extraSteps[script] = steps - before;
        record('assert-end', script, 'title');
        break;
      }
      if (event.kind === 'choice') choose(event.options.find((o) => !o.locked).index);
    }
    assert(extraSteps[script] > 0, 'Extra did not terminate: ' + script);
  }

  // Re-enter the actual memory choice after game clear, with Revelation Mode
  // selected as in the Web UI. This probe comes after the organic key checks.
  vm.globalState.globalFlags.add(core.GLOBAL_FLAGS.SECRET_MODE);
  record('secret-mode', 1);
  const entry = 'Ｑ．唤醒记忆';
  assert(loadScript('scenario01_start').labels.has(entry));
  start('scenario01_start', entry);
  let lockedChoice;
  for (let i = 0; i < 60; i++) {
    const event = step();
    if (event.kind === 'choice') { lockedChoice = event; break; }
  }
  assert(lockedChoice && !lockedChoice.options[1].locked);
  assert.equal(vm.globalState.readLabels.get(entry), 2);
  record('assert-label', entry, 2);

  assert.deepEqual([...commands].sort(), [...core.SCENARIO_COMMAND_NAMES].sort(),
    'Full replay did not exercise every scenario command kind');
  flush();
} finally {
  if (writer !== null) fs.closeSync(writer);
}
const digest = hash.digest('hex');
if (verify) {
  const savedHash = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream(tracePath)) savedHash.update(bytes);
  assert.equal(savedHash.digest('hex'), digest, 'Full TS trace changed');
} else {
  fs.renameSync(tracePath + '.tmp', tracePath);
  fs.writeFileSync(path.join(output, 'run.json'), JSON.stringify({
    keys: keyCount(), trueEnding, steps, mainSteps, extraSteps, choices,
    events: Object.fromEntries(counts), commands: [...commands].sort(), digest,
  }, null, 2) + '\n');
}
console.log(`TS full route: ${steps} stops, ${choices} choices, ${commands.size} command kinds, 20 keys, true ending and 5 extras`);
console.log(`Main: ${mainSteps}. Extras: ${JSON.stringify(extraSteps)}`);
