import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  CHART_IDS,
  CLIST_IDS,
  EXTRA_SCRIPTS,
  GLOBAL_FLAGS,
  LOCALIZED_STRINGS,
  PLATFORM_CMP_P,
  ChartEngine,
  ScenarioVM,
  createDefaultGlobalState,
  deserializeGlobalState,
  deserializeSessionState,
  parseChartLabelList,
  parseChartTable,
  parseSaveWhitelist,
  parseScenarioScript,
  serializeGlobalState,
  serializeSessionState,
  type ParsedScenarioScript,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_DIR = path.resolve(__dirname, '../../../assets_extracted/scripts/script');

function createCorpusLoader(baseDir = SCRIPT_DIR) {
  const cache = new Map<string, ParsedScenarioScript>();
  return (scriptName: string): ParsedScenarioScript => {
    const cached = cache.get(scriptName);
    if (cached) return cached;
    const raw = fs.readFileSync(path.join(baseDir, scriptName), 'utf-8');
    const parsed = parseScenarioScript(scriptName, raw);
    cache.set(scriptName, parsed);
    return parsed;
  };
}

function createCorpusChartEngine(baseDir = SCRIPT_DIR): ChartEngine {
  const charts = CHART_IDS.map((cid) =>
    parseChartTable(cid, fs.readFileSync(path.join(baseDir, cid.toLowerCase()), 'utf-8')),
  );
  const clists = CLIST_IDS.map((cname) =>
    parseChartLabelList(fs.readFileSync(path.join(baseDir, cname), 'utf-8')),
  );
  const saveWhitelist = parseSaveWhitelist(
    fs.readFileSync(path.join(baseDir, 'save_whitelist'), 'utf-8'),
  );
  return new ChartEngine({
    language: 'ja',
    charts,
    clists,
    saveWhitelist,
  });
}

describe('@ragingloop/core VM, State & ChartEngine — unit tests', () => {
  it('handles nested #If/#Else/#EndIf, Global C flags vs Local S flags, #CmpP, #JumpC, and #JumpF', () => {
    const scripts: Record<string, ParsedScenarioScript> = {
      s1: parseScenarioScript(
        's1',
        [
          '#L(start)',
          '#FlagCON(4)',
          '#FlagSON(11)',
          '#CmpP()',
          '#If(==,100)',
          '#CmpC(4)',
          '#If(==,1)',
          '#CmpS(99)',
          '#If(==,1)',
          '#MesName()',
          '#MesSta()',
          'WRONG_BRANCH',
          '#MesEnd()',
          '#Else()',
          '#JumpF(s2,target_label)',
          '#EndIf()',
          '#EndIf()',
          '#EndIf()',
          '#End()',
        ].join('\r\n'),
      ),
      s2: parseScenarioScript(
        's2',
        [
          '#L(other)',
          '#End()',
          '#L(target_label)',
          '#MesName(房石@s阳明)',
          '#MesSta(00001_01,1)',
          '跨文件跳转成功！',
          '#MesEnd()',
          '#SelectLimited(2,普通选项,-1,需要钥匙4,f4)',
          '#JumpC(0,picked_0)',
          '#JumpC(1,picked_1)',
          '#L(picked_0)',
          '#End()',
          '#L(picked_1)',
          '#Staff()',
          '#Bonus(bonus01,25,bonus01,1)',
          '#FlagCON(71)',
          '#End()',
        ].join('\r\n'),
      ),
    };

    const globalState = createDefaultGlobalState('ja');
    const vm = new ScenarioVM({
      loadScript: (name) => scripts[name],
      globalState,
    });
    vm.startNewSession('s1', 'start');

    const ev1 = vm.step({ skipAnimations: true });
    expect(ev1.kind).toBe('dialogue');
    if (ev1.kind === 'dialogue') {
      expect(ev1.scriptName).toBe('s2');
      expect(ev1.displaySpeaker).toBe('房石　阳明');
      expect(ev1.richText.plainText).toBe('跨文件跳转成功！');
      expect(ev1.alreadyRead).toBe(false);
    }

    // Verify Global vs Local flag separation
    expect(globalState.globalFlags.has(4)).toBe(true);
    expect(vm.sessionState.localFlags.has(11)).toBe(true);
    expect(PLATFORM_CMP_P).toBe(100);

    // Save & roundtrip deserialize at dialogue boundary
    const savedSlot = vm.captureSaveSlot(1, '2026/11/28 17:30');
    const globalJson = serializeGlobalState(globalState);
    const sessionJson = serializeSessionState(savedSlot);

    const restoredGlobal = deserializeGlobalState(globalJson);
    const restoredSession = deserializeSessionState(sessionJson);
    expect(restoredGlobal.globalFlags.has(4)).toBe(true);
    expect(restoredSession.localFlags.has(11)).toBe(true);

    // Verify restoring session into VM re-emits the saved dialogue with `alreadyRead: true`
    const vmReloaded = new ScenarioVM({
      loadScript: (name) => scripts[name],
      globalState: restoredGlobal,
    });
    vmReloaded.loadSession(restoredSession);
    const evReloaded = vmReloaded.step({ skipAnimations: true });
    expect(evReloaded.kind).toBe('dialogue');
    if (evReloaded.kind === 'dialogue') {
      expect(evReloaded.alreadyRead).toBe(true);
      expect(evReloaded.richText.plainText).toBe('跨文件跳转成功！');
    }

    // Next step yields #SelectLimited with option 1 unlocked because Global Flag 4 is ON!
    const ev2 = vm.step({ skipAnimations: true });
    expect(ev2.kind).toBe('choice');
    if (ev2.kind === 'choice') {
      expect(ev2.limited).toBe(true);
      expect(ev2.options[1].locked).toBe(false);
      expect(ev2.options[1].keyBadges).toEqual([{ keyId: 4, held: true }]);
    }
    vm.choose(1);

    // Resumable #Staff -> #Bonus -> #FlagCON(71) -> #End
    const ev3 = vm.step({ skipAnimations: true });
    expect(ev3.kind).toBe('credits');

    const ev4 = vm.step({ skipAnimations: true });
    expect(ev4.kind).toBe('bonus');
    expect(globalState.unlockedBonuses.has('bonus01')).toBe(true);

    const ev5 = vm.step({ skipAnimations: true });
    expect(ev5.kind).toBe('end');
    expect(globalState.globalFlags.has(GLOBAL_FLAGS.GAME_CLEAR)).toBe(true);
  });

  it('evaluates ChartEngine locks, mystery child indicators, Revelation Mode read levels, and clean session reset on jump', () => {
    const chartEngine = createCorpusChartEngine();
    const globalState = createDefaultGlobalState('ja');
    const loadScript = createCorpusLoader();
    const vm = new ScenarioVM({
      loadScript,
      globalState,
      chartPointMap: chartEngine.chartPointMap,
      saveWhitelistMap: chartEngine.saveWhitelistMap,
    });

    // Play opening of scenario01_start from `教程`, exit tutorial (option 4), and reach `Ｑ．唤醒记忆`!
    vm.startNewSession('scenario01_start', LOCALIZED_STRINGS.ja.chartEntryLabels[0]);
    vm.sessionState.localFlags.add(777); // temporary session S-flag

    let limitedChoiceReached = false;
    for (let i = 0; i < 500; i++) {
      const ev = vm.step({ skipAnimations: true });
      if (ev.kind === 'choice') {
        if (!ev.limited) {
          // Tutorial menu (`チュートリアル選択`): pick option 4 ("５．退出教程（进入正篇！）")
          expect(ev.options).toHaveLength(5);
          vm.choose(4);
          continue;
        }
        limitedChoiceReached = true;
        // Without Key 4, option 1 ("唤醒记忆", f4) MUST be locked!
        expect(ev.options[0].locked).toBe(false);
        expect(ev.options[1].locked).toBe(true);
        expect(ev.options[1].keyBadges).toEqual([{ keyId: 4, held: false }]);
        break;
      }
    }
    expect(limitedChoiceReached).toBe(true);

    // Check Macro Chart: C00_01 and C01_01 should be unlocked now!
    const macro = chartEngine.getMacroOverview(globalState, vm.sessionState);
    expect(macro.chapters[0].unlocked).toBe(true);
    expect(macro.chapters[1].unlocked).toBe(true);
    expect(macro.chapters[1].isCurrentChapter).toBe(true);

    // Check C01_01 Detail Chart: `Ｑ．唤醒记忆` should show L04 as locked (`held: false`) and mystery `?` children!
    const detailBefore = chartEngine.getDetailChart('C01_01', globalState, vm.sessionState);
    const selectCell = detailBefore.rows.flat().find((c) => c.label === 'Ｑ．唤醒记忆');
    expect(selectCell?.visible).toBe(true);
    expect(selectCell?.showMysteryChildBox).toBe(true);
    expect(selectCell?.badges).toEqual([{ kind: 'lock', keyId: 4, held: false }]);

    // Now grant Key 4 + Game Clear + Revelation Mode in GlobalState, jump via ChartEngine, and verify:
    // 1. GlobalState flags (Key 4, 71, 1025) are preserved!
    // 2. SessionState local flag (777) is wiped clean!
    globalState.globalFlags.add(4);
    globalState.globalFlags.add(GLOBAL_FLAGS.GAME_CLEAR);
    globalState.globalFlags.add(GLOBAL_FLAGS.SECRET_MODE);

    const jumpRes = chartEngine.activateNode(
      'C01_01',
      selectCell!.row,
      selectCell!.col,
      globalState,
      vm.sessionState,
    );
    expect(jumpRes.action).toBe('jump_scenario');
    if (jumpRes.action === 'jump_scenario') {
      vm.startNewSession(jumpRes.scriptName, jumpRes.label);
      expect(vm.sessionState.localFlags.has(777)).toBe(false);
      expect(globalState.globalFlags.has(4)).toBe(true);

      // Step once so `#L(Ｑ．唤醒记忆)` executes in Secret Mode -> read level 2!
      const afterJumpEv = vm.step({ skipAnimations: true });
      expect(afterJumpEv.kind).toBe('dialogue');
      expect(globalState.readLabels.get('Ｑ．唤醒记忆')).toBe(2);

      // Turning off Secret Mode never downgrades read level 2 -> 1!
      globalState.globalFlags.delete(GLOBAL_FLAGS.SECRET_MODE);
      vm.startNewSession(jumpRes.scriptName, jumpRes.label);
      vm.step({ skipAnimations: true });
      expect(globalState.readLabels.get('Ｑ．唤醒记忆')).toBe(2);
    }
  });
});

describe('@ragingloop/core automated headless playthrough & fuzz verification', () => {
  it('organically unlocks all 20 Keys and reaches scenario07_last True Ending from a fresh 0-key save, plus plays all 5 Extra stories and audits 100% of jump labels', () => {
    const loadScript = createCorpusLoader();
    const chartEngine = createCorpusChartEngine();

    // 1. Static cross-script & intra-script label integrity audit across ALL 17 scenario files!
    const scenarioNames = fs
      .readdirSync(SCRIPT_DIR)
      .filter(
        (f) =>
          f.startsWith('scenario') ||
          f.startsWith('extra') ||
          f.startsWith('gameover') ||
          f === 'chart_unlock' ||
          f === 'test',
      )
      .sort();

    for (const sName of scenarioNames) {
      const parsed = loadScript(sName);
      for (const line of parsed.lines) {
        if (line.type !== 'command') continue;
        if (line.payload.kind === 'Jump' || line.payload.kind === 'JumpC') {
          const targetLabel = line.payload.label;
          expect(
            parsed.labels.has(targetLabel),
            `Dangling #${line.name}(${targetLabel}) in ${sName}:${line.lineIndex + 1}`,
          ).toBe(true);
        } else if (line.payload.kind === 'JumpF') {
          const targetScript = loadScript(line.payload.scriptName);
          expect(
            targetScript.labels.has(line.payload.label),
            `Dangling #JumpF(${line.payload.scriptName},${line.payload.label}) in ${sName}:${line.lineIndex + 1}`,
          ).toBe(true);
        }
      }
    }

    // 2. Organic 0-Key-to-True-Ending Playthrough Bot!
    // Starts with ZERO pre-granted keys (`createDefaultGlobalState('ja')`) and uses Scenario Chart jumps
    // + chapter skip (`skipToNextChoiceOrEnd`) to systematically explore every unlocked choice across the game,
    // re-visiting previously locked `SelectLimited` nodes via Chart jumps whenever new Keys (1..20) are earned!
    const globalState = createDefaultGlobalState('ja');
    const visitedScripts = new Set<string>();
    const exhaustedOptions = new Set<string>(); // `${script}:${line}#${optIndex}`
    // Record a full `SessionState` snapshot at every encountered choice site `(scriptName, lineIndex)`
    // so when new keys are acquired, we restore that exact checkpoint (`loadSession`) and test save/load across all ~97 choices!
    const discoveredChoiceNodes = new Map<
      string,
      {
        scriptName: string;
        lineIndex: number;
        savedSession: ReturnType<ScenarioVM['captureSaveSlot']>;
      }
    >();

    const vm = new ScenarioVM({
      loadScript,
      globalState,
      chartPointMap: chartEngine.chartPointMap,
      saveWhitelistMap: chartEngine.saveWhitelistMap,
    });

    vm.startNewSession('scenario01_start', LOCALIZED_STRINGS.ja.chartEntryLabels[1]);

    let episodes = 0;
    let totalChoicesMade = 0;

    const findPendingChoiceNodeWithUnexploredUnlockedOption = (): {
      savedSession: ReturnType<ScenarioVM['captureSaveSlot']>;
      targetSiteKey: string;
      targetOptionIndex: number;
    } | null => {
      for (const [siteKey, info] of discoveredChoiceNodes.entries()) {
        const script = loadScript(info.scriptName);
        const node = script.lines[info.lineIndex];
        if (!node || node.type !== 'command') continue;
        if (node.payload.kind === 'Select') {
          for (let idx = 0; idx < node.payload.count; idx++) {
            if (!exhaustedOptions.has(`${siteKey}#${idx}`)) {
              return {
                savedSession: info.savedSession,
                targetSiteKey: siteKey,
                targetOptionIndex: idx,
              };
            }
          }
        } else if (node.payload.kind === 'SelectLimited') {
          for (let idx = 0; idx < node.payload.choices.length; idx++) {
            if (exhaustedOptions.has(`${siteKey}#${idx}`)) continue;
            const cond = node.payload.choices[idx].conditionRaw;
            const tokens = cond === '-1' ? [] : cond.split('&');
            let unlocked = true;
            for (const tk of tokens) {
              if (tk.startsWith('d') && globalState.globalFlags.has(Number.parseInt(tk.slice(1), 10))) {
                unlocked = true;
                break;
              }
              if (tk.startsWith('f') && !globalState.globalFlags.has(Number.parseInt(tk.slice(1), 10))) {
                unlocked = false;
                break;
              }
            }
            if (unlocked) {
              return {
                savedSession: info.savedSession,
                targetSiteKey: siteKey,
                targetOptionIndex: idx,
              };
            }
          }
        }
      }
      return null;
    };

    let targetOverride: { siteKey: string; optionIndex: number } | null = null;
    let resumeAtSavedChoice = false;

    while (episodes < 500) {
      episodes++;
      let hopsInEpisode = 0;

      while (!vm.isEnded()) {
        hopsInEpisode++;
        let stoppedAtEnd = false;
        if (!resumeAtSavedChoice) {
          const skipRes = vm.skipToNextChoiceOrEnd();
          stoppedAtEnd = skipRes.stoppedAt === 'end';
          visitedScripts.add(vm.sessionState.scriptName);
        }
        resumeAtSavedChoice = false;

        const ev = vm.step({ skipAnimations: true });
        visitedScripts.add(vm.sessionState.scriptName);

        if (stoppedAtEnd || ev.kind === 'end' || hopsInEpisode >= 60) {
          break;
        }

        if (ev.kind === 'choice') {
          totalChoicesMade++;
          const siteKey = `${ev.scriptName}:${ev.lineIndex}`;
          if (ev.scriptName !== 'gameover' && !discoveredChoiceNodes.has(siteKey)) {
            discoveredChoiceNodes.set(siteKey, {
              scriptName: ev.scriptName,
              lineIndex: ev.lineIndex,
              savedSession: vm.captureSaveSlot(0),
            });
          }

          // When inside `gameover` ("需要提示吗？"), always pick option 1 ("否") so we finish/loop cleanly
          if (ev.scriptName === 'gameover') {
            const pickNo = ev.options.length > 1 && !ev.options[1].locked ? 1 : 0;
            vm.choose(pickNo);
            break;
          }
          const unlocked = ev.options.filter((o) => !o.locked);
          expect(unlocked.length).toBeGreaterThan(0);

          let chosenIdx: number | undefined;
          if (targetOverride && targetOverride.siteKey === siteKey) {
            if (!ev.options[targetOverride.optionIndex]?.locked) {
              chosenIdx = targetOverride.optionIndex;
            }
            targetOverride = null;
          }

          if (chosenIdx === undefined) {
            // Prioritize unexplored key-gated options first, then any unexplored unlocked option!
            const unexploredKeyOpt = unlocked.find(
              (o) => o.conditionRaw.includes('f') && !exhaustedOptions.has(`${siteKey}#${o.index}`),
            );
            const unexploredAny = unlocked.find(
              (o) => !exhaustedOptions.has(`${siteKey}#${o.index}`),
            );
            chosenIdx = (unexploredKeyOpt ?? unexploredAny ?? unlocked[unlocked.length - 1]).index;
          }

          exhaustedOptions.add(`${siteKey}#${chosenIdx}`);
          vm.choose(chosenIdx);

          // If we looped back to `scenario01_start` (`ふりだし直前`), break episode to pick next unexplored chart node cleanly!
          if (ev.scriptName === 'gameover') {
            break;
          }
        }
      }

      const nextTarget = findPendingChoiceNodeWithUnexploredUnlockedOption();
      if (!nextTarget) {
        break;
      }
      targetOverride = {
        siteKey: nextTarget.targetSiteKey,
        optionIndex: nextTarget.targetOptionIndex,
      };
      vm.loadSession(nextTarget.savedSession);
      resumeAtSavedChoice = true;
    }

    // Verify ALL 20 Keys (`1..20`) were earned organically from gameplay without pre-setting a single flag!
    const earnedKeys: number[] = [];
    for (let k = 1; k <= 20; k++) {
      if (globalState.globalFlags.has(k)) {
        earnedKeys.push(k);
      }
    }
    expect(earnedKeys).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20,
    ]);

    // Verify ALL 8 main scenario files + True Ending (`GLOBAL_FLAGS.GAME_CLEAR = 71`) were reached!
    expect(visitedScripts.has('scenario01_start')).toBe(true);
    expect(visitedScripts.has('scenario02_victim')).toBe(true);
    expect(visitedScripts.has('scenario03_chiemi')).toBe(true);
    expect(visitedScripts.has('scenario04_immigrate')).toBe(true);
    expect(visitedScripts.has('scenario05_rikako')).toBe(true);
    expect(visitedScripts.has('scenario06_haru')).toBe(true);
    expect(visitedScripts.has('scenario07_last')).toBe(true);
    expect(visitedScripts.has('scenario08_bad')).toBe(true);
    expect(globalState.globalFlags.has(GLOBAL_FLAGS.GAME_CLEAR)).toBe(true);
    expect(totalChoicesMade).toBeGreaterThan(90);

    // 3. Play through all 5 Extra side stories end-to-end using full `vm.step()`!
    for (const extraScript of EXTRA_SCRIPTS) {
      const extraVm = new ScenarioVM({ loadScript, globalState });
      extraVm.startNewSession(extraScript, '');
      let steps = 0;
      while (!extraVm.isEnded()) {
        if (++steps > 20_000) {
          throw new Error(`Extra script ${extraScript} did not terminate within 20,000 yields`);
        }
        const ev = extraVm.step({ skipAnimations: true });
        if (ev.kind === 'choice') {
          extraVm.choose(0);
        }
      }
      expect(extraVm.isEnded()).toBe(true);
    }
  });
});
