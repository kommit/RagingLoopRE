import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { local, newVm } from './corpus.mjs';
import { traceSnapshot } from './snapshot.mjs';

const vm = newVm();
const script = 'gameover';
const label = 'ムービー選択';
const trace = [['start', script, label]];
vm.startNewSession(script, label);
function step() {
  const event = vm.step();
  trace.push(['step', traceSnapshot(vm, event)]);
  return event;
}

assert.equal(step().kind, 'dialogue');
trace.push(['checkpoint']);
let menu = step();
for (const [choice, movieName] of ['OP', 'ED', 'LOOP'].entries()) {
  assert.equal(menu.kind, 'choice');
  vm.choose(choice);
  trace.push(['choose', choice]);
  let movie;
  do movie = step(); while (movie.kind === 'wait');
  assert.equal(movie.kind, 'movie');
  assert.equal(movie.movieName, movieName);
  const returned = step();
  assert.equal(returned.kind, 'dialogue');
  assert.equal(vm.sessionState.scriptName, script);
  assert.equal(vm.sessionState.lineIndex + 1, 6763);
  menu = step();
}
assert.equal(menu.kind, 'choice');
const dir = path.join(local, 'movies');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'trace.tsv'), trace.map((row) => row.join('\t')).join('\n') + '\n');
