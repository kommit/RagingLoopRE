import type {
  ChartLabelListItem,
  ChartNodeData,
  ChartNodeOption,
  ParsedChartGraph,
  SaveWhitelistEntry,
} from '../parser/index.js';
import {
  CHART_IDS,
  LOCALIZED_STRINGS,
  createDefaultSessionState,
  isGameCleared,
  type GameLanguage,
  type GlobalState,
  type SessionState,
} from '../state/index.js';

export interface MacroChartChapterNode {
  index: number; // 0..7
  chartId: string; // 'C00_01'..'C07_01'
  title: string; // e.g. '0．导入'
  entryLabel: string; // e.g. '教程'
  unlocked: boolean;
  isCurrentChapter: boolean;
  gridX: number;
  gridY: number;
}

export interface MacroChartEdge {
  fromIndex: number;
  toIndex: number;
  unlocked: boolean;
}

export interface MacroChartOverview {
  chapters: MacroChartChapterNode[];
  edges: MacroChartEdge[];
}

export interface EvaluatedChartBadge {
  kind: 'key' | 'lock';
  keyId: number;
  held: boolean;
}

export interface EvaluatedChartCell {
  row: number;
  col: number;
  pixelX: number;
  pixelY: number;
  option: ChartNodeOption;
  date: string;
  scriptName: string;
  label: string;
  targetChartId?: string;
  visible: boolean;
  clickable: boolean;
  isCurrentPosition: boolean;
  connectorType: number; // 0..5 (`chrt_line01`..`05`)
  showConnector: boolean;
  showMysteryChildBox: boolean; // `chrt_element05` ("?") when child exists & is unread
  secretStatus: 'none' | 'unread_secret' | 'read_secret';
  badges: EvaluatedChartBadge[];
}

export interface EvaluatedDetailChart {
  chartId: string;
  title: string;
  rows: EvaluatedChartCell[][];
  widthPx: number;
  heightPx: number;
}

export type ChartNodeActionResult =
  | { action: 'switch_chart'; targetChartId: string }
  | {
      action: 'jump_scenario';
      scriptName: string;
      label: string;
      freshSession: SessionState;
    };

export interface ChartEngineInit {
  language: GameLanguage;
  charts: ParsedChartGraph[];
  clists: ChartLabelListItem[][]; // 8 arrays for clist00..clist07
  saveWhitelist: SaveWhitelistEntry[];
}

const MACRO_LAYOUT: ReadonlyArray<{ x: number; y: number }> = [
  { x: 100, y: 105 }, // C00_01
  { x: 100, y: 230 }, // C01_01
  { x: 100, y: 355 }, // C02_01
  { x: 100, y: 480 }, // C03_01
  { x: 480, y: 355 }, // C04_01
  { x: 480, y: 480 }, // C05_01
  { x: 860, y: 480 }, // C06_01
  { x: 860, y: 605 }, // C07_01
];

const MACRO_EDGES: ReadonlyArray<[number, number]> = [
  [0, 1],
  [1, 2],
  [2, 3],
  [1, 4],
  [4, 5],
  [4, 6],
  [6, 7],
];

/**
 * 1:1 TypeScript port of `ChartSelectScene` & `ChartDetailScene`.
 */
export class ChartEngine {
  public readonly language: GameLanguage;
  public readonly chartsById: Map<string, ParsedChartGraph> = new Map();
  /** Maps every `#L` label to its macro chapter entry label (`ChartSelectScene.CurrentPoint`) */
  public readonly chartPointMap: Map<string, string> = new Map();
  /** Maps save-whitelisted `#L` labels to their display chapter title (`ChartSelectScene.SaveWhiteList`) */
  public readonly saveWhitelistMap: Map<string, string> = new Map();

  constructor(init: ChartEngineInit) {
    this.language = init.language;
    const strings = LOCALIZED_STRINGS[this.language];

    for (const chart of init.charts) {
      this.chartsById.set(chart.chartId.toUpperCase(), chart);
    }

    init.clists.forEach((items, chapterIdx) => {
      const entryLabel = strings.chartEntryLabels[chapterIdx] ?? '';
      for (const item of items) {
        this.chartPointMap.set(item.label, entryLabel);
      }
    });

    for (const item of init.saveWhitelist) {
      this.saveWhitelistMap.set(item.label, item.chapterTitle);
    }
  }

  /**
   * Build the 8-chapter route overview (`ChartSelectScene.createChart()`).
   */
  public getMacroOverview(globalState: GlobalState, sessionState: SessionState): MacroChartOverview {
    const strings = LOCALIZED_STRINGS[this.language];
    const currentEntryLabel = this.chartPointMap.get(sessionState.lastChartLabel) ?? '';

    const chapters: MacroChartChapterNode[] = CHART_IDS.map((chartId, idx) => {
      const entryLabel = strings.chartEntryLabels[idx];
      const unlocked = idx === 0 || (globalState.readLabels.get(entryLabel) ?? 0) > 0;
      const pos = MACRO_LAYOUT[idx];
      return {
        index: idx,
        chartId,
        title: strings.chartTitles[idx],
        entryLabel,
        unlocked,
        isCurrentChapter: unlocked && currentEntryLabel === entryLabel,
        gridX: pos.x,
        gridY: pos.y,
      };
    });

    const edges: MacroChartEdge[] = MACRO_EDGES.map(([fromIndex, toIndex]) => ({
      fromIndex,
      toIndex,
      unlocked: chapters[fromIndex].unlocked && chapters[toIndex].unlocked,
    }));

    return { chapters, edges };
  }

  /**
   * Evaluate node visibility, connector lines, `?` mystery boxes, `K`/`L` badges, and Revelation Mode badges
   * for a detail chapter chart (`ChartDetailScene.createChart()`).
   */
  public getDetailChart(
    chartId: string,
    globalState: GlobalState,
    sessionState: SessionState,
  ): EvaluatedDetailChart {
    const normalizedId = chartId.toUpperCase();
    const graph = this.chartsById.get(normalizedId);
    if (!graph) {
      throw new Error(`Unknown chart ID "${chartId}"`);
    }

    const strings = LOCALIZED_STRINGS[this.language];
    const chartIdx = CHART_IDS.indexOf(normalizedId as (typeof CHART_IDS)[number]);
    const title = chartIdx >= 0 ? strings.chartTitles[chartIdx] : normalizedId;
    const gameCleared = isGameCleared(globalState);

    let maxWidth = 0;
    const evaluatedRows: EvaluatedChartCell[][] = graph.rows.map((rowNodes, rIdx) => {
      const rowWidth = rowNodes.length * 370;
      if (rowWidth > maxWidth) maxWidth = rowWidth;

      return rowNodes.map((node: ChartNodeData, cIdx: number) => {
        const px = cIdx * 370;
        const py = rIdx * 180;

        // `ChartDetailScene.cs` line 168: `if (item2.label == null || SaveData.GetLabel(item2.label) != 0) flag = false;`
        // where `flag == false` means UNLOCKED / READ (`!flag`)!
        const labelReadLevel = node.label ? (globalState.readLabels.get(node.label) ?? 0) : 0;
        const isUnlocked = node.option !== 'blank' && node.script !== '' && labelReadLevel > 0;

        const downNode =
          node.downRow !== undefined && node.downCol !== undefined
            ? graph.rows[node.downRow]?.[node.downCol]
            : undefined;
        const downReadLevel = downNode?.label ? (globalState.readLabels.get(downNode.label) ?? 0) : 0;

        // `ChartDetailScene.cs` line 176:
        // `if (((!flag && item2.next != 0) || item2.next == 2 || item2.next == 3 || item2.next == 4) && (!flag || SaveData.GetLabel(item2.label) != 0))`
        const hasLabelRead = labelReadLevel > 0;
        const showConnector =
          node.next > 0 &&
          node.next <= 5 &&
          ((isUnlocked && node.next !== 0) ||
            ((node.next === 2 || node.next === 3 || node.next === 4) && hasLabelRead));

        // `ChartDetailScene.cs` line 369: `if (c != null && c.label != null && SaveData.GetLabel(c.label) == 0)` -> show `?` box!
        const showMysteryChildBox =
          showConnector && Boolean(downNode && downNode.label && downReadLevel === 0);

        let secretStatus: 'none' | 'unread_secret' | 'read_secret' = 'none';
        if (isUnlocked && node.secret === 1 && gameCleared) {
          secretStatus = labelReadLevel === 2 ? 'read_secret' : 'unread_secret';
        }

        const badges: EvaluatedChartBadge[] = isUnlocked
          ? node.keyBadges.map((b) => ({
              kind: b.kind,
              keyId: b.keyId,
              held: globalState.globalFlags.has(b.keyId),
            }))
          : [];

        return {
          row: rIdx,
          col: cIdx,
          pixelX: px,
          pixelY: py,
          option: node.option,
          date: node.option === 'prev' || node.option === 'next' ? '' : node.date,
          scriptName:
            node.option === 'prev' || node.option === 'next' ? node.date : node.script,
          label: node.label,
          targetChartId: node.targetChartId,
          visible: isUnlocked,
          clickable: isUnlocked,
          isCurrentPosition:
            isUnlocked &&
            node.option !== 'prev' &&
            node.option !== 'next' &&
            Boolean(node.label) &&
            node.label === sessionState.lastChartLabel,
          connectorType: node.next,
          showConnector,
          showMysteryChildBox,
          secretStatus,
          badges,
        };
      });
    });

    return {
      chartId: normalizedId,
      title,
      rows: evaluatedRows,
      widthPx: maxWidth,
      heightPx: graph.rows.length * 180,
    };
  }

  /**
   * Execute a click on an unlocked chart node (`ChartDetailScene.elementNode.OnClicked`).
   * Note: `GlobalState` (`C` flags: keys 1..20, Revelation Mode 1025, gallery/ending flags) is 100% preserved,
   * while `SessionState` (`SlotData` / `S` local flags) is cleanly reset via `createDefaultSessionState`!
   */
  public activateNode(
    chartId: string,
    row: number,
    col: number,
    globalState: GlobalState,
    currentSession: SessionState,
  ): ChartNodeActionResult {
    const detail = this.getDetailChart(chartId, globalState, currentSession);
    const cell = detail.rows[row]?.[col];
    if (!cell || !cell.clickable) {
      throw new Error(`Chart node at ${chartId}[${row},${col}] is locked or not clickable`);
    }

    if (cell.option === 'prev' || cell.option === 'next') {
      if (!cell.targetChartId) {
        throw new Error(`Missing targetChartId on ${cell.option} node at ${chartId}[${row},${col}]`);
      }
      return { action: 'switch_chart', targetChartId: cell.targetChartId.toUpperCase() };
    }

    const freshSession = createDefaultSessionState(cell.scriptName, 0);
    freshSession.lastChartLabel = cell.label;
    if (this.saveWhitelistMap.has(cell.label)) {
      freshSession.lastSaveLabel = cell.label;
    }
    return {
      action: 'jump_scenario',
      scriptName: cell.scriptName,
      label: cell.label,
      freshSession,
    };
  }
}
