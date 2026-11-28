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
