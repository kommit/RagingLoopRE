import { useMemo, useRef, useState } from 'react';
import {
  type ChartEngine,
  type EvaluatedChartCell,
  type GlobalState,
  type SessionState,
} from '@ragingloop/core';

export interface ScenarioChartModalProps {
  chartEngine: ChartEngine;
  globalState: GlobalState;
  sessionState: SessionState;
  fromTitle: boolean;
  onClose: () => void;
  onJumpToScenario: (scriptName: string, label: string) => void;
  onOpenSaveLoad: (mode: 'save' | 'load') => void;
}

const NODE_WIDTH = 270;
const NODE_HEIGHT = 96;
const COL_STRIDE = 370;
const ROW_STRIDE = 180;

export function ScenarioChartModal(props: ScenarioChartModalProps) {
  const {
    chartEngine,
    globalState,
    sessionState,
    fromTitle,
    onClose,
    onJumpToScenario,
    onOpenSaveLoad,
  } = props;

  const macro = useMemo(
    () => chartEngine.getMacroOverview(globalState, sessionState),
    [chartEngine, globalState, sessionState],
  );

  const initialChartId = useMemo(() => {
    const activeChap = macro.chapters.find((c) => c.isCurrentChapter);
    return activeChap?.chartId ?? 'C00_01';
  }, [macro]);

  const [selectedChartId, setSelectedChartId] = useState<string>(initialChartId);
  const [zoom, setZoom] = useState(0.86);
  const [pan, setPan] = useState({ x: 60, y: 36 });
  const [pendingJump, setPendingJump] = useState<{
    scriptName: string;
    label: string;
    date: string;
  } | null>(null);

  const dragRef = useRef<{
    dragging: boolean;
    startClientX: number;
    startClientY: number;
    origPanX: number;
    origPanY: number;
  }>({
    dragging: false,
    startClientX: 0,
    startClientY: 0,
    origPanX: 0,
    origPanY: 0,
  });

  const detail = useMemo(
    () => chartEngine.getDetailChart(selectedChartId, globalState, sessionState),
    [chartEngine, selectedChartId, globalState, sessionState],
  );

  const handleSelectMacroChapter = (chartId: string) => {
    setSelectedChartId(chartId);
    setPan({ x: 60, y: 36 });
  };

  const handleCellClick = (cell: EvaluatedChartCell) => {
    if (!cell.clickable) return;
    if (cell.option === 'prev' || cell.option === 'next') {
      if (cell.targetChartId) {
        handleSelectMacroChapter(cell.targetChartId);
      }
      return;
    }
    setPendingJump({
      scriptName: cell.scriptName,
      label: cell.label,
      date: cell.date,
    });
  };

  const centerOnCurrentNode = () => {
    const nowCell = detail.rows.flat().find((c) => c.isCurrentPosition);
    if (nowCell) {
      setPan({
        x: 340 - nowCell.pixelX * zoom,
        y: 220 - nowCell.pixelY * zoom,
      });
    } else {
      setPan({ x: 60, y: 36 });
    }
  };

  const renderConnectorLines = () => {
    const paths: React.ReactNode[] = [];
    for (const row of detail.rows) {
      for (const cell of row) {
        if (!cell.showConnector || cell.connectorType <= 0) continue;
        const startX = cell.pixelX + NODE_WIDTH / 2;
        const startY = cell.pixelY + NODE_HEIGHT;
        const endY = cell.pixelY + ROW_STRIDE;
        const midY = startY + (ROW_STRIDE - NODE_HEIGHT) / 2;

        // Vertical drop (`connectorType`: 1 = vertical, 2 = horizontal+down, 3 = corner down, 4 = T-branch, 5 = vertical+right)
        if (cell.connectorType === 1 || cell.connectorType === 4 || cell.connectorType === 5) {
          paths.push(
            <line
              key={`v-${cell.row}-${cell.col}`}
              x1={startX}
              y1={startY}
              x2={startX}
              y2={endY}
              stroke="rgba(185, 200, 224, 0.55)"
              strokeWidth={3}
            />,
          );
        }
        if (cell.connectorType === 2 || cell.connectorType === 4 || cell.connectorType === 5) {
          paths.push(
            <path
              key={`h-${cell.row}-${cell.col}`}
              d={`M ${startX} ${cell.option === 'blank' ? midY : startY} L ${startX} ${midY} L ${
                startX + COL_STRIDE
              } ${midY}`}
              fill="none"
              stroke="rgba(185, 200, 224, 0.55)"
              strokeWidth={3}
            />,
          );
        }
        if (cell.connectorType === 3) {
          paths.push(
            <path
              key={`c3-${cell.row}-${cell.col}`}
              d={`M ${startX} ${midY} L ${startX} ${endY}`}
              fill="none"
              stroke="rgba(185, 200, 224, 0.55)"
              strokeWidth={3}
            />,
          );
        }
      }
    }
    return paths;
  };

  return (
    <div className="modal-overlay chart-modal" role="dialog" aria-label="剧本路线图 Scenario Chart">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回
          </button>
          <h2 className="modal-heading">SCENARIO CHART · {detail.title}</h2>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setZoom((z) => Math.max(0.45, +(z - 0.12).toFixed(2)))}
          >
            缩小 -
          </button>
          <span className="zoom-readout">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setZoom((z) => Math.min(1.5, +(z + 0.12).toFixed(2)))}
          >
            放大 +
          </button>
          <button type="button" className="btn-secondary" onClick={centerOnCurrentNode}>
            定位当前
          </button>
          {!fromTitle && (
            <button
              type="button"
              className="btn-accent"
              onClick={() => onOpenSaveLoad('save')}
            >
              SAVE 记录
            </button>
          )}
          <button
            type="button"
            className="btn-secondary"
            onClick={() => onOpenSaveLoad('load')}
          >
            LOAD 读取
          </button>
        </div>
      </header>

      <div className="chart-workspace">
        {/* Left Sidebar: 8 Macro Route Chapters (`ChartSelectScene`) */}
        <aside className="chart-macro-sidebar" aria-label="大章路线选择">
          <div className="sidebar-caption">路线总览</div>
          {macro.chapters.map((chap) => (
            <button
              key={chap.chartId}
              type="button"
              disabled={!chap.unlocked}
              className={`macro-route-btn ${
                selectedChartId === chap.chartId ? 'is-selected' : ''
              } ${chap.isCurrentChapter ? 'is-now' : ''}`}
              onClick={() => handleSelectMacroChapter(chap.chartId)}
            >
              <span className="macro-route-title">
                {chap.unlocked ? chap.title : `${chap.index}．？？？`}
              </span>
              {chap.isCurrentChapter && <span className="now-dot">NOW</span>}
            </button>
          ))}
        </aside>

        {/* Right Canvas: Draggable & Zoomable Detail Tree (`ChartDetailScene`) */}
        <div
          className="chart-viewport"
          onWheel={(e) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.08 : -0.08;
            setZoom((z) => Math.max(0.45, Math.min(1.5, +(z + delta).toFixed(2))));
          }}
          onPointerDown={(e) => {
            if ((e.target as HTMLElement).closest('button')) return;
            dragRef.current = {
              dragging: true,
              startClientX: e.clientX,
              startClientY: e.clientY,
              origPanX: pan.x,
              origPanY: pan.y,
            };
          }}
          onPointerMove={(e) => {
            if (!dragRef.current.dragging) return;
            setPan({
              x: dragRef.current.origPanX + (e.clientX - dragRef.current.startClientX),
              y: dragRef.current.origPanY + (e.clientY - dragRef.current.startClientY),
            });
          }}
          onPointerUp={() => {
            dragRef.current.dragging = false;
          }}
          onPointerLeave={() => {
            dragRef.current.dragging = false;
          }}
        >
          <div
            className="chart-canvas"
            style={{
              width: Math.max(900, detail.widthPx + 120),
              height: Math.max(600, detail.heightPx + 120),
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: '0 0',
            }}
          >
            <svg
              className="chart-svg-lines"
              width={Math.max(900, detail.widthPx + 120)}
              height={Math.max(600, detail.heightPx + 120)}
            >
              {renderConnectorLines()}
            </svg>

            {detail.rows.flat().map((cell) => {
              const key = `${cell.row}-${cell.col}`;
              return (
                <div key={key}>
                  {cell.visible && (
                    <button
                      type="button"
                      className={`chart-node node-${cell.option} ${
                        cell.isCurrentPosition ? 'is-current' : ''
                      }`}
                      style={{
                        left: cell.pixelX,
                        top: cell.pixelY,
                        width: NODE_WIDTH,
                        height: NODE_HEIGHT,
                      }}
                      onClick={() => handleCellClick(cell)}
                    >
                      <div className="chart-node-top">
                        <span className="chart-node-date">
                          {cell.option === 'prev'
                            ? '▲ 上一章路线'
                            : cell.option === 'next'
                              ? '▼ 下一章路线'
                              : cell.date}
                        </span>
                        {cell.isCurrentPosition && <span className="chart-now-badge">当前位置</span>}
                        {cell.secretStatus === 'unread_secret' && (
                          <span className="chart-secret-badge is-unread" title="含有未读暴露模式剧情">
                            暴露未读
                          </span>
                        )}
                        {cell.secretStatus === 'read_secret' && (
                          <span className="chart-secret-badge is-read" title="已读暴露模式剧情">
                            暴露已读
                          </span>
                        )}
                      </div>

                      <div className="chart-node-label">{cell.label}</div>

                      {cell.badges.length > 0 && (
                        <div className="chart-node-badges">
                          {cell.badges.map((b, idx) => (
                            <span
                              key={`${b.kind}-${b.keyId}-${idx}`}
                              className={`chart-badge badge-${b.kind} ${
                                b.held ? 'is-held' : 'is-locked'
                              }`}
                            >
                              {b.kind === 'key' ? '🗝' : b.held ? '🔓' : '🔒'}
                              {String(b.keyId).padStart(2, '0')}
                            </span>
                          ))}
                        </div>
                      )}
                    </button>
                  )}

                  {cell.showMysteryChildBox && (
                    <div
                      className="chart-mystery-node"
                      style={{
                        left: cell.pixelX + NODE_WIDTH / 2 - 48,
                        top: cell.pixelY + ROW_STRIDE,
                      }}
                    >
                      ？？？
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Node Jump Confirmation Dialog */}
      {pendingJump && (
        <div className="confirm-backdrop" onClick={() => setPendingJump(null)}>
          <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
            <h3>跳转至章节节点</h3>
            <p>
              确定要空降至 <strong>「{pendingJump.label}」</strong>
              {pendingJump.date ? `（${pendingJump.date}）` : ''} 吗？
            </p>
            <p className="confirm-sub">
              已获得的全部 KEY、暴露模式开关与跨周目已读记录将完整保留。
            </p>
            <div className="confirm-buttons">
              <button
                type="button"
                className="btn-accent"
                onClick={() => {
                  const target = pendingJump;
                  setPendingJump(null);
                  onJumpToScenario(target.scriptName, target.label);
                }}
              >
                确认跳转
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setPendingJump(null)}
              >
                取消
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
