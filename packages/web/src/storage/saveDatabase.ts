import { openDB, type IDBPDatabase } from 'idb';
import {
  AUTO_SAVE_SLOT,
  SAVE_SLOT_COUNT,
  createDefaultGlobalState,
  deserializeGlobalState,
  deserializeSessionState,
  serializeGlobalState,
  serializeSessionState,
  type GameLanguage,
  type GlobalState,
  type SessionState,
} from '@ragingloop/core';

const DB_NAME = 'ragingloop-web-db';
const DB_VERSION = 1;
const STORE_COMMON = 'common';
const STORE_SLOTS = 'slots';
const GLOBAL_KEY = 'global_v1';

export interface ExportedSaveBundleV1 {
  magic: 'RAGINGLOOP_WEB_SAVE';
  schemaVersion: 1;
  exportedAt: string;
  globalJson: string;
  slotsJson: Record<string, string>;
}

export class SaveDatabase {
  private dbPromise: Promise<IDBPDatabase | null> | null = null;
  private readonly memoryCommon = new Map<string, string>();
  private readonly memorySlots = new Map<number, string>();

  private getDb(): Promise<IDBPDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (!this.dbPromise) {
      this.dbPromise = openDB(DB_NAME, DB_VERSION, {
        upgrade(db) {
          if (!db.objectStoreNames.contains(STORE_COMMON)) {
            db.createObjectStore(STORE_COMMON);
          }
          if (!db.objectStoreNames.contains(STORE_SLOTS)) {
            db.createObjectStore(STORE_SLOTS);
          }
        },
      }).catch(() => null);
    }
    return this.dbPromise;
  }

  public async loadGlobalState(defaultLang: GameLanguage = 'ja'): Promise<GlobalState> {
    const db = await this.getDb();
    const raw = db
      ? ((await db.get(STORE_COMMON, GLOBAL_KEY)) as string | undefined)
      : this.memoryCommon.get(GLOBAL_KEY);
    if (!raw) {
      return createDefaultGlobalState(defaultLang);
    }
    try {
      return deserializeGlobalState(raw);
    } catch {
      return createDefaultGlobalState(defaultLang);
    }
  }

  public async saveGlobalState(globalState: GlobalState): Promise<void> {
    const json = serializeGlobalState(globalState);
    const db = await this.getDb();
    if (db) {
      await db.put(STORE_COMMON, json, GLOBAL_KEY);
    } else {
      this.memoryCommon.set(GLOBAL_KEY, json);
    }
  }

  public async saveSlot(
    slot: number,
    sessionSnapshot: SessionState,
    globalState: GlobalState,
  ): Promise<void> {
    const sessionJson = serializeSessionState(sessionSnapshot);
    const db = await this.getDb();
    if (db) {
      await db.put(STORE_SLOTS, sessionJson, slot);
    } else {
      this.memorySlots.set(slot, sessionJson);
    }
    await this.saveGlobalState(globalState);
  }

  public async loadSlot(slot: number): Promise<SessionState | null> {
    const db = await this.getDb();
    const raw = db
      ? ((await db.get(STORE_SLOTS, slot)) as string | undefined)
      : this.memorySlots.get(slot);
    if (!raw) return null;
    try {
      return deserializeSessionState(raw);
    } catch {
      return null;
    }
  }

  public async hasAutoSave(): Promise<boolean> {
    const slot = await this.loadSlot(AUTO_SAVE_SLOT);
    return slot !== null;
  }

  public async deleteSlot(slot: number, globalState: GlobalState): Promise<void> {
    const db = await this.getDb();
    if (db) {
      await db.delete(STORE_SLOTS, slot);
    } else {
      this.memorySlots.delete(slot);
    }
    if (globalState.slotMeta[slot]) {
      globalState.slotMeta[slot] = {
        slot,
        active: false,
        lastChartLabel: '',
        lastSaveLabel: '',
        lastMes: '',
        dateString: '',
        scriptName: '',
      };
    }
    await this.saveGlobalState(globalState);
  }

  public async resetAllData(lang: GameLanguage): Promise<GlobalState> {
    const db = await this.getDb();
    if (db) {
      await db.clear(STORE_COMMON);
      await db.clear(STORE_SLOTS);
    } else {
      this.memoryCommon.clear();
      this.memorySlots.clear();
    }
    const fresh = createDefaultGlobalState(lang);
    await this.saveGlobalState(fresh);
    return fresh;
  }

  public async exportBundleJson(currentGlobalState: GlobalState): Promise<string> {
    const globalJson = serializeGlobalState(currentGlobalState);
    const slotsJson: Record<string, string> = {};
    const db = await this.getDb();

    for (let slot = 0; slot < SAVE_SLOT_COUNT; slot++) {
      const raw = db
        ? ((await db.get(STORE_SLOTS, slot)) as string | undefined)
        : this.memorySlots.get(slot);
      if (raw) {
        slotsJson[String(slot)] = raw;
      }
    }

    const bundle: ExportedSaveBundleV1 = {
      magic: 'RAGINGLOOP_WEB_SAVE',
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      globalJson,
      slotsJson,
    };
    return JSON.stringify(bundle, null, 2);
  }

  public async importBundleJson(bundleText: string): Promise<{
    globalState: GlobalState;
    importedSlotCount: number;
  }> {
    const parsed = JSON.parse(bundleText) as Partial<ExportedSaveBundleV1>;
    if (
      !parsed ||
      parsed.magic !== 'RAGINGLOOP_WEB_SAVE' ||
      typeof parsed.globalJson !== 'string' ||
      !parsed.slotsJson ||
      typeof parsed.slotsJson !== 'object'
    ) {
      throw new Error('无效的存档文件格式（缺少 RAGINGLOOP_WEB_SAVE 标识）');
    }

    const globalState = deserializeGlobalState(parsed.globalJson);
    const validatedSlots: Array<[number, string]> = [];

    for (const [slotKey, slotRaw] of Object.entries(parsed.slotsJson)) {
      const slotNum = Number.parseInt(slotKey, 10);
      if (Number.isNaN(slotNum) || slotNum < 0 || slotNum >= SAVE_SLOT_COUNT) continue;
      if (typeof slotRaw !== 'string') continue;
      // Validate deserialization before writing
      deserializeSessionState(slotRaw);
      validatedSlots.push([slotNum, slotRaw]);
    }

    const db = await this.getDb();
    if (db) {
      await db.clear(STORE_SLOTS);
      for (const [slotNum, slotRaw] of validatedSlots) {
        await db.put(STORE_SLOTS, slotRaw, slotNum);
      }
    } else {
      this.memorySlots.clear();
      for (const [slotNum, slotRaw] of validatedSlots) {
        this.memorySlots.set(slotNum, slotRaw);
      }
    }
    await this.saveGlobalState(globalState);

    return {
      globalState,
      importedSlotCount: validatedSlots.length,
    };
  }
}
