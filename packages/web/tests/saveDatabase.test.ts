import { describe, expect, it } from 'vitest';
import {
  AUTO_SAVE_SLOT,
  GLOBAL_FLAGS,
  createDefaultGlobalState,
  createDefaultSessionState,
} from '@ragingloop/core';
import { SaveDatabase } from '../src/storage/saveDatabase.js';

describe('@ragingloop/web M5 — SaveDatabase & JSON Import/Export roundtrip', () => {
  it('persists GlobalState + manual/auto SaveSlots and performs lossless JSON bundle export/import', async () => {
    const db1 = new SaveDatabase();
    const global1 = createDefaultGlobalState('ja');
    global1.globalFlags.add(4);
    global1.globalFlags.add(GLOBAL_FLAGS.GAME_CLEAR);
    global1.globalFlags.add(GLOBAL_FLAGS.SECRET_MODE);
    global1.readLabels.set('开端', 2);

    const autoSession = createDefaultSessionState('scenario04_immigrate', 120);
    autoSession.slot = AUTO_SAVE_SLOT;
    autoSession.lastChartLabel = '返回惨剧前夜';
    autoSession.lastSaveLabel = '返回惨剧前夜';
    autoSession.lastMesPreview = '记忆的碎片在脑海里一闪而过';
    autoSession.savedAt = '2026/11/28 18:15';
    global1.slotMeta[AUTO_SAVE_SLOT] = {
      slot: AUTO_SAVE_SLOT,
      active: true,
      lastChartLabel: autoSession.lastChartLabel,
      lastSaveLabel: autoSession.lastSaveLabel,
      lastMes: autoSession.lastMesPreview,
      dateString: autoSession.savedAt,
      scriptName: autoSession.scriptName,
    };

    const manualSession = createDefaultSessionState('scenario07_last', 500);
    manualSession.slot = 3;
    manualSession.localFlags.add(11);
    global1.slotMeta[3] = {
      slot: 3,
      active: true,
      lastChartLabel: '逃离魔窟',
      lastSaveLabel: '逃离魔窟',
      lastMes: '最后的加速',
      dateString: '2026/11/28 18:20',
      scriptName: 'scenario07_last',
    };

    await db1.saveSlot(AUTO_SAVE_SLOT, autoSession, global1);
    await db1.saveSlot(3, manualSession, global1);
    expect(await db1.hasAutoSave()).toBe(true);

    const exportedBundle = await db1.exportBundleJson(global1);
    expect(exportedBundle).toContain('RAGINGLOOP_WEB_SAVE');

    // Import into a completely fresh SaveDatabase instance
    const db2 = new SaveDatabase();
    const { globalState: restoredGlobal, importedSlotCount } =
      await db2.importBundleJson(exportedBundle);

    expect(importedSlotCount).toBe(2);
    expect(restoredGlobal.globalFlags.has(4)).toBe(true);
    expect(restoredGlobal.globalFlags.has(GLOBAL_FLAGS.GAME_CLEAR)).toBe(true);
    expect(restoredGlobal.globalFlags.has(GLOBAL_FLAGS.SECRET_MODE)).toBe(true);
    expect(restoredGlobal.readLabels.get('开端')).toBe(2);

    const restoredSlot3 = await db2.loadSlot(3);
    expect(restoredSlot3?.scriptName).toBe('scenario07_last');
    expect(restoredSlot3?.lineIndex).toBe(500);
    expect(restoredSlot3?.localFlags.has(11)).toBe(true);

    await db2.deleteSlot(3, restoredGlobal);
    expect(await db2.loadSlot(3)).toBeNull();
    expect(restoredGlobal.slotMeta[3].active).toBe(false);
  });
});
