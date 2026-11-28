import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { chart, core, extracted, loadScript, read } from './corpus.mjs';

export const bonusDir = path.join(extracted, 'scripts/script_en');
export const bonusFiles = fs.readdirSync(bonusDir).filter((name) => /^bonus\d+$/.test(name)).sort();
const strings = core.LOCALIZED_STRINGS.ja;
const flags = core.GLOBAL_FLAGS;

export function frontendRows() {
  const rows = [...chart.chartsById.keys()].map((id, index) =>
    ['chart', id, strings.chartTitles[index], strings.chartEntryLabels[index]]);
  for (const [id, graph] of chart.chartsById)
    for (const [r, row] of graph.rows.entries())
      for (const [c, node] of row.entries())
        if (node.next > 0 && node.next <= 5 && node.label)
          rows.push(['edge', id, node.label, [r, c, node.next, +(node.option === 'blank')].join(' ')]);
  const hint = (flag, title, label) => {
    assert(loadScript('gameover').labels.has(label), 'Missing ending hint ' + label);
    rows.push(['ending', flag, title, label]);
  };
  strings.endHintLabels.forEach((label, i) => hint(flags.MAIN_END_1 + i, 'END 0' + (i + 1), label));
  strings.specialEndLabels.forEach((label, i) => hint(flags.SPECIAL_END_1 + i, 'SP 0' + (i + 1), label));
  strings.badHintLabels.forEach((label, i) =>
    hint(flags.BAD_END_BASE + i + 1, 'BAD END ' + String(i + 1).padStart(2, '0'), label));
  core.EXTRA_SCRIPTS.forEach((script, i) => rows.push(['extra', script, strings.extraTitles[i]]));
  for (const name of bonusFiles) rows.push(['bonus', name, '声优感言 ' + name.slice(5)]);
  for (const { index, flagId, bgResourceId } of core.parseGallery(read('gallery')))
    rows.push(['gallery', flagId, 'CG ' + index, bgResourceId]);
  for (const { id, title, rawBody } of core.parseKeylist(read('keylist'), 'ja'))
    rows.push(['key', id, core.parseRichText(title).plainText, core.parseRichText(rawBody).plainText]);
  return rows;
}

export function writeFrontend(dir, clips) {
  const rows = frontendRows();
  fs.writeFileSync(path.join(dir, 'frontend.tsv'), rows.map((row) => row.map((cell) =>
    String(cell).replace(/\t/g, ' ').replace(/\r?\n/g, '\\n')).join('\t')).join('\n') + '\n');
  const texts = path.join(dir, 'cinema');
  fs.mkdirSync(texts);
  for (const name of ['credit', ...bonusFiles]) {
    if (name !== 'credit') assert(clips.has('voice/' + name), 'Missing bonus voice ' + name);
    const raw = name === 'credit' ? read(name) : fs.readFileSync(path.join(bonusDir, name), 'utf8');
    const lines = core.parseCreditOrBonus(raw).map(({ text }) => text);
    fs.writeFileSync(path.join(texts, name), lines.join('\n') + '\n');
  }
}
