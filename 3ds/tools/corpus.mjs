import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as core from '../../web/packages/core/dist/index.js';

export { core };
export const extracted = fileURLToPath(new URL('../../web/assets_extracted/', import.meta.url));
export const local = fileURLToPath(new URL('../local/', import.meta.url));
export const scriptDir = path.join(extracted, 'scripts/script');
export const read = (name) => fs.readFileSync(path.join(scriptDir, name), 'utf8');
const scripts = new Map();
export function loadScript(name) {
  if (!scripts.has(name)) scripts.set(name, core.parseScenarioScript(name, read(name)));
  return scripts.get(name);
}
export function dialogueText(script, { legacy = false } = {}) {
  const dialogues = new Map();
  let text = [], active = false, branched = false;
  for (const node of script.lines) {
    if (node.type === 'text') text.push(node.raw);
    if (node.name === 'MesSta') {
      text = [];
      active = true;
      branched = false;
    }
    if (active && (/^(Jump|If|Else|EndIf)/.test(node.name ?? '') ||
        (legacy && node.name === 'L'))) branched = true;
    if (node.name === 'MesEnd') {
      if (!branched)
        dialogues.set(node.lineIndex, core.parseRichText(text.join('@n'), { language: 'ja' }).plainText);
      text = [];
      active = false;
      branched = false;
    }
  }
  return dialogues;
}
export function scenarioNames() {
  return fs.readdirSync(scriptDir)
    .filter((s) => /^(scenario|extra|gameover)|^(chart_unlock|test)$/.test(s));
}
export const chart = new core.ChartEngine({
  language: 'ja',
  charts: core.CHART_IDS.map((id) => core.parseChartTable(id, read(id.toLowerCase()))),
  clists: core.CLIST_IDS.map((id) => core.parseChartLabelList(read(id))),
  saveWhitelist: core.parseSaveWhitelist(read('save_whitelist')),
});
export function newVm(globalState = core.createDefaultGlobalState('ja')) {
  return new core.ScenarioVM({
    loadScript, globalState, chartPointMap: chart.chartPointMap, saveWhitelistMap: chart.saveWhitelistMap,
  });
}
