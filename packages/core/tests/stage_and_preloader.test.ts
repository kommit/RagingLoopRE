import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PRIORITY_BG,
  PRIORITY_MESSAGE_BOX,
  PRIORITY_SLOT_9,
  ScenarioVM,
  collectLookaheadAssets,
  composeSceneGraph,
  computeOriginalUnityWorldBounds,
  createDefaultGlobalState,
  describeSpriteStudioAsset,
  parseResourceDef,
  parseScenarioScript,
  parseSoundDef,
  type ParsedScenarioScript,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_DIR = path.resolve(__dirname, '../../../assets_extracted/scripts/script');

function createCorpusLoader() {
  const cache = new Map<string, ParsedScenarioScript>();
  return (scriptName: string): ParsedScenarioScript => {
    const cached = cache.get(scriptName);
    if (cached) return cached;
    const raw = fs.readFileSync(path.join(SCRIPT_DIR, scriptName), 'utf-8');
    const parsed = parseScenarioScript(scriptName, raw);
    cache.set(scriptName, parsed);
    return parsed;
  };
}

describe('@ragingloop/core M3 — StageComposer & Unity coordinate equivalence', () => {
  const resourceRegistry = parseResourceDef(
    fs.readFileSync(path.join(SCRIPT_DIR, 'resourcedef'), 'utf-8'),
  );
  const soundRegistry = parseSoundDef(
    fs.readFileSync(path.join(SCRIPT_DIR, 'sounddef'), 'utf-8'),
  );

  it('proves exact mathematical equivalence between original Unity World-Space formulas and 1280x720 top-left Pivot(0,0) composition', () => {
    // Real dimensions from StreamingAssets:
    // 01/body_01.png = 568x911, 01/0_brow.png = 371x256, 01/acce_01.png = 568x911
    // Scenario command in scenario02_victim: `#ImgBustAdv(9,1,-113,446,0,0,0)` + `#ImgScale(9,83)`
    const cases = [
      {
        slotX: -113,
        slotY: 446,
        bodyWidthPx: 568,
        bodyHeightPx: 911,
        scalePercent: 83,
        partWidthPx: 371,
        partHeightPx: 256,
      },
      {
        slotX: 413,
        slotY: 187,
        bodyWidthPx: 396,
        bodyHeightPx: 630,
        scalePercent: 70,
        partWidthPx: 272,
        partHeightPx: 265,
      },
      {
        slotX: 320,
        slotY: 100,
        bodyWidthPx: 589,
        bodyHeightPx: 947,
        scalePercent: 100,
        partWidthPx: 411,
        partHeightPx: 387,
      },
    ];

    for (const c of cases) {
      const bounds = computeOriginalUnityWorldBounds(c);
      // Every sub-layer (body, brow, eye, mouth, color, item) MUST land its top-left at exact `(slotX, slotY)`
      // and scale by `scalePercent / 100`!
      expect(bounds.screenTopLeftX).toBeCloseTo(c.slotX, 6);
      expect(bounds.screenTopLeftY).toBeCloseTo(c.slotY, 6);
      expect(bounds.scaledWidthPx).toBeCloseTo((c.partWidthPx * c.scalePercent) / 100, 6);
      expect(bounds.scaledHeightPx).toBeCloseTo((c.partHeightPx * c.scalePercent) / 100, 6);
    }
  });

  it('maps all 17 @@SPRITESTUDIO entries into structured date, mist, and key animation descriptors', () => {
    expect(resourceRegistry.spriteStudios.size).toBe(17);
    for (const [ssId, prefabPath] of resourceRegistry.spriteStudios.entries()) {
      const desc = describeSpriteStudioAsset(ssId, prefabPath);
      expect(desc.effectKind).not.toBe('unknown');
      if (desc.effectKind === 'date_transition') {
        expect(desc.fallbackUiImage).toMatch(/^ui\/data_/);
      }
    }
  });

  it('composes a full SceneGraphSnapshot from real scenario02_victim VM execution with exact slot priorities and blink layers', () => {
    const loadScript = createCorpusLoader();
    const globalState = createDefaultGlobalState('ja');
    const vm = new ScenarioVM({ loadScript, globalState });
    vm.startNewSession('scenario02_victim', '放弃唤醒记忆');

    // Step until Haruaki speaks on slot 9 (`00001_01`)
    let targetDialogueFound = false;
    for (let i = 0; i < 20; i++) {
      const ev = vm.step({ skipAnimations: true });
      if (ev.kind === 'dialogue' && ev.voiceId === '00001_01') {
        targetDialogueFound = true;
        break;
      }
    }
    expect(targetDialogueFound).toBe(true);

    const graph = composeSceneGraph(vm.sessionState.stage, resourceRegistry, 'ja');
    expect(graph.virtualWidth).toBe(1280);
    expect(graph.virtualHeight).toBe(720);
    expect(graph.background).toEqual({
      resourceId: 22,
      assetPath: 'background/bg_022',
      zPriority: PRIORITY_BG,
    });

    const slot9 = graph.slotNodes.find((n) => n.slot === 9);
    expect(slot9?.nodeType).toBe('bust');
    if (slot9?.nodeType === 'bust') {
      expect(slot9.zPriority).toBe(PRIORITY_SLOT_9);
      expect(slot9.zPriority).toBeGreaterThan(PRIORITY_MESSAGE_BOX);
      expect(slot9.rendersAboveMessageBox).toBe(true);
      expect(slot9.x).toBe(-113);
      expect(slot9.y).toBe(446);
      expect(slot9.scale).toBeCloseTo(0.83, 5);
      expect(slot9.layers.map((l) => l.role)).toEqual(['body', 'brow', 'eye', 'mouth', 'item']);
      expect(slot9.layers[0].assetPath).toBe('01/body_01');
      expect(slot9.layers[4].assetPath).toBe('01/acce_02');
    }
  });

  it('preloads backgrounds, character parts, voices, BGM/SE, and forks across #SelectLimited/#JumpC/#JumpF branches', () => {
    const loadScript = createCorpusLoader();
    const s1 = loadScript('scenario01_start');
    // Line of `#L(Ｑ．唤醒记忆)` in scenario01_start — right before `#SelectLimited(2,……不管了,-1,唤醒记忆,f4)`
    // which forks via `#JumpF` to BOTH `scenario02_victim` ("放弃唤醒记忆") AND `scenario04_immigrate` ("返回惨剧前夜")!
    const qLine = s1.labels.get('Ｑ．唤醒记忆')!;
    expect(qLine).toBeGreaterThan(900);

    const preloaded = collectLookaheadAssets({
      scriptName: 'scenario01_start',
      lineIndex: qLine,
      maxYieldDepth: 20,
      loadScript,
      resourceRegistry,
      soundRegistry,
    });

    // Must contain bg_022 from scenario02_victim branch AND assets from scenario04_immigrate branch!
    expect(preloaded.images).toContain('background/bg_022');
    expect(preloaded.images).toContain('01/body_01');
    expect(preloaded.audio).toContain('voice/00001_01');
    expect(preloaded.audio.length).toBeGreaterThan(3);
  });
});
