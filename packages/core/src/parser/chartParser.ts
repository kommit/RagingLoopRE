import { splitCrLfLines } from './scenarioParser.js';

export type ChartNodeOption = 'normal' | 'select' | 'end' | 'prev' | 'next' | 'blank';

export interface ChartKeyBadge {
  kind: 'key' | 'lock';
  keyId: number;
}

export interface ChartNodeData {
  row: number;
  col: number;
  date: string;
  script: string;
  label: string;
  rawKeySpec: string;
  keyBadges: ChartKeyBadge[];
  option: ChartNodeOption;
  next: number;
  secret: number;
  targetChartId?: string;
  downRow?: number;
  downCol?: number;
}

export interface ParsedChartGraph {
  chartId: string;
  rows: ChartNodeData[][];
}

export function parseChartKeySpec(spec: string): ChartKeyBadge[] {
  if (!spec || spec === '-1' || spec.length % 3 !== 0) {
    return [];
  }
  const badges: ChartKeyBadge[] = [];
  for (let i = 0; i < spec.length / 3; i++) {
    const token = spec.slice(i * 3, i * 3 + 3);
    const prefix = token[0];
    const num = Number.parseInt(token.slice(1, 3), 10);
    if (!Number.isNaN(num)) {
      if (prefix === 'K') {
        badges.push({ kind: 'key', keyId: num });
      } else if (prefix === 'L') {
        badges.push({ kind: 'lock', keyId: num });
      }
    }
  }
  return badges;
}

/**
 * Exact 1:1 port of `ChartDetailScene.loadCSVScript()` (`c00_01` ~ `c07_01`).
 */
export function parseChartTable(chartId: string, rawContent: string): ParsedChartGraph {
  const lines = splitCrLfLines(rawContent);
  const rows: ChartNodeData[][] = [];
  let rowCount = 0;

  for (const line of lines) {
    if (line.length === 0) continue;
    const cells = line.split(',');
    const currentRow: ChartNodeData[] = [];
    let colIdx = 0;
    let isNodeRow = false;

    for (const cell of cells) {
      const fields = cell.split('|');
      const node: ChartNodeData = {
        row: rowCount,
        col: colIdx,
        date: '',
        script: '',
        label: '',
        rawKeySpec: '',
        keyBadges: [],
        option: 'blank',
        next: 0,
        secret: 0,
      };

      if (fields.length === 7) {
        node.date = fields[0];
        node.script = fields[1];
        node.label = fields[2];
        node.rawKeySpec = fields[3];
        node.keyBadges = parseChartKeySpec(fields[3]);
        node.option = fields[4] as ChartNodeOption;
        node.next = Number.parseInt(fields[5], 10) || 0;
        node.secret = Number.parseInt(fields[6], 10) || 0;

        if (rowCount > 1 && rows[rowCount - 1]?.[colIdx]) {
          rows[rowCount - 1][colIdx].downRow = rowCount;
          rows[rowCount - 1][colIdx].downCol = colIdx;
        }
        isNodeRow = true;
      } else if (fields.length === 1 && !isNodeRow && rowCount > 0) {
        // Connector-only even line: updates `next` line type on previous node row!
        if (fields[0] !== '') {
          const prevNode = rows[rowCount - 1]?.[colIdx];
          if (prevNode) {
            prevNode.next = Number.parseInt(fields[0], 10) || 0;
            if (rowCount >= 1 && colIdx >= 1 && prevNode.option === 'blank') {
              const leftNeighbor = rows[rowCount - 1]?.[colIdx - 1];
              if (leftNeighbor) {
                prevNode.label = leftNeighbor.label;
              }
            }
          }
        }
      } else if (fields.length === 4) {
        // `prev|C00_01|scenario01_start|教程` or `next|C02_01|scenario02_victim|放弃唤醒记忆`
        node.option = fields[0] as ChartNodeOption;
        node.targetChartId = fields[1];
        node.script = fields[1]; // Note: C# stores `C02_01` in `chartNode.script` for prev/next navigation!
        node.date = fields[2]; // Store target scenario name in `date` or preserve cleanly:
        node.label = fields[3];
        isNodeRow = true;
        if (rowCount >= 1 && rows[rowCount - 1]?.[colIdx]) {
          rows[rowCount - 1][colIdx].downRow = rowCount;
          rows[rowCount - 1][colIdx].downCol = colIdx;
        }
      } else if (fields.length === 1 && isNodeRow) {
        node.option = 'blank';
      }

      currentRow.push(node);
      colIdx++;
    }

    if (isNodeRow) {
      rows.push(currentRow);
      rowCount++;
    }
  }

  return {
    chartId,
    rows,
  };
}
