import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chart, core, loadScript, local, scriptDir } from './corpus.mjs';

const full = process.argv.includes('--full');
const output = full ? path.join(local, 'full') : local;
const dest = path.join(output, 'chapters');
fs.mkdirSync(dest, { recursive: true });
const opDef = fs.readFileSync(new URL('../core/ops.def', import.meta.url), 'utf8');
const ops = new Map([...opDef.matchAll(/^OP\((\w+), "([^"]*)"\)/gm)]
  .map(([, name, schema], index) => [name, { index, schema }]));
const names = fs.readdirSync(scriptDir).filter((s) => /^(scenario|extra|gameover)|^(chart_unlock|test)$/.test(s));
const corpus = new Map(names.map((name) => [name, loadScript(name)]));
const gaps = new Map();
const counts = new Map();
const sizes = [];
const digest = crypto.createHash('sha256');

const u32 = (n) => {
  assert(Number.isInteger(n) && n >= -0x80000000 && n <= 0x7fffffff, String(n));
  const buffer = Buffer.allocUnsafe(4);
  buffer.writeInt32LE(n);
  return buffer;
};

for (const [name, script] of corpus) {
  const strings = [], index = new Map();
  const intern = (s) => {
    assert.equal(typeof s, 'string');
    if (!index.has(s)) {
      index.set(s, strings.length);
      strings.push(Buffer.from(s));
    }
    return index.get(s);
  };
  const dialogues = new Map();
  let text = [], active = false, branched = false;
  for (const node of script.lines) {
    if (node.type === 'text') text.push(node.raw);
    if (node.name === 'MesSta') {
      text = [];
      active = true;
      branched = false;
    }
    // A label alone doesn't change which text lines execute. Keep the legacy
    // sample export identical because its chapter hash identifies saved games.
    if (active && (/^(Jump|If|Else|EndIf)/.test(node.name ?? '') ||
        (!full && node.name === 'L'))) branched = true;
    if (node.name === 'MesEnd') {
      if (!branched)
        dialogues.set(node.lineIndex, core.parseRichText(text.join('@n'), { language: 'ja' }).plainText);
      text = [];
      active = false;
      branched = false;
    }
  }

  function operands(node) {
    const p = node.payload;
    const line = node.lineIndex;
    const target = (targetName, label) => {
      const result = corpus.get(targetName)?.labels.get(label);
      if (result === undefined) throw new Error(`${name}:${line + 1} invalid target ${targetName}:${label}`);
      return result;
    };
    switch (p.kind) {
      case 'L': return [p.label, +chart.chartPointMap.has(p.label), +chart.saveWhitelistMap.has(p.label)];
      case 'Jump': return [target(name, p.label)];
      case 'JumpC': return [p.value, target(name, p.label)];
      case 'JumpF':
        target(p.scriptName, p.label);
        return [p.scriptName, p.label];
      case 'If': return [['==', '>=', '<='].indexOf(p.operator), p.value,
        core.findMatchingBranchLine(script, line, true)];
      case 'Else': return [core.findMatchingBranchLine(script, line, false)];
      case 'Select': return p.options.flatMap((o) => [core.formatChoiceText(o, 'ja'), '-1']);
      case 'SelectLimited': return p.choices.flatMap((o) => [
        core.formatChoiceText(o.text, 'ja'), o.conditionRaw]);
      case 'MesName': return [core.parseRichText(p.speaker, { language: 'ja' }).plainText, p.colorIndex];
      case 'MesSta': return [p.voiceId ?? '', p.charaChannel ?? ''];
      case 'MesEnd':
        if (!dialogues.has(line)) throw new Error(`${name}:${line + 1} unmatched MesEnd`);
        return [dialogues.get(line)];
      case 'Analytics':
      case 'ImgFace':
      case 'Flash':
      case 'Ret': return [];
      case 'FlagMesAuto': return [+p.enabled];
      case 'Bgm': return [p.bgmId ?? -1];
      default: return Object.values(p).slice(1);
    }
  }
  const instructions = script.lines.map((node) => {
    if (node.type === 'text') return Buffer.of(ops.get('Text').index);
    let op = node.name;
    counts.set(op, (counts.get(op) ?? 0) + 1);
    let args;
    if (!ops.has(op) || (!full && ops.get(op).index > ops.get('Unsupported').index) ||
        (op === 'MesEnd' && !dialogues.has(node.lineIndex))) {
      const unsupported = op === 'MesEnd' ? 'MesEnd (non-linear text)' : op;
      if (full) throw new Error(`${name}:${node.lineIndex + 1} unsupported #${unsupported}`);
      gaps.set(unsupported, (gaps.get(unsupported) ?? 0) + 1);
      args = [unsupported];
      op = 'Unsupported';
    } else {
      args = operands(node);
    }
    const { index, schema } = ops.get(op);
    if (schema === '*') {
      assert(args.length > 0 && args.length % 2 === 0 && args.length <= 64);
      return Buffer.concat([Buffer.of(index, args.length / 2), ...args.map((s) => u32(intern(s)))]);
    }
    assert.equal(args.length, schema.length, `${name}:${node.lineIndex + 1} ${op}`);
    return Buffer.concat([Buffer.of(index), ...args.map((arg, i) =>
      u32(schema[i] === 's' ? intern(arg) : arg))]);
  });
  const labels = [...script.labels].flatMap(([label, line]) => [u32(intern(label)), u32(line)]);
  let offset = 0;
  const offsets = strings.map((s) => { const start = offset; offset += s.length; return u32(start); });
  const body = Buffer.concat([Buffer.from('RLC1'), u32(instructions.length), u32(strings.length),
    u32(labels.length / 2), u32(offset), ...offsets, ...labels, ...strings, ...instructions]);
  fs.writeFileSync(path.join(dest, name + '.rlc'), body);
  digest.update(name).update(body);
  sizes.push([name, body.length]);
}
const graph = chart.chartsById.get('C02_01');
const chartRows = [[12, 0], [13, 0], [15, 0]].map(([row, col]) => {
  const node = graph.rows[row][col];
  assert(node.label && node.script);
  return ['C02_01', row, col, node.script, node.label, ...node.keyBadges.flatMap((b) => [b.kind, b.keyId])].join('\t');
}).join('\n') + '\n';
fs.writeFileSync(path.join(dest, 'chart.tsv'), chartRows);
fs.writeFileSync(path.join(dest, 'content.id'), digest.update(chartRows).digest('hex') + '\n');
const report = {
  chapters: sizes.sort((a, b) => b[1] - a[1]),
  unsupported: Object.fromEntries([...gaps].sort()),
  commands: Object.fromEntries([...counts].sort()),
  ...(full ? {} : { executed: JSON.parse(fs.readFileSync(path.join(local, 'route.json'), 'utf8')).ops }),
};
fs.writeFileSync(path.join(output, 'coverage.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`${sizes.length} chapters, ${counts.size} command kinds, largest ${sizes[0].join(': ')} bytes, gaps ${gaps.size}`);
