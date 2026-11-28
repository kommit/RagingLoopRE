import { useRef, useState } from 'react';
import {
  AUTO_SAVE_SLOT,
  LOCALIZED_STRINGS,
  type GlobalState,
  type SaveSlotMeta,
} from '@ragingloop/core';

export interface SaveLoadModalProps {
  mode: 'save' | 'load';
  globalState: GlobalState;
  saveWhitelistMap: ReadonlyMap<string, string>;
  onClose: () => void;
  onSaveToSlot: (slot: number) => Promise<void>;
  onLoadFromSlot: (slot: number) => Promise<void>;
  onDeleteSlot: (slot: number) => Promise<void>;
  onExportJson: () => Promise<void>;
  onImportJsonFile: (file: File) => Promise<void>;
}

export function SaveLoadModal(props: SaveLoadModalProps) {
  const {
    mode,
    globalState,
    saveWhitelistMap,
    onClose,
    onSaveToSlot,
    onLoadFromSlot,
    onDeleteSlot,
    onExportJson,
    onImportJsonFile,
  } = props;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<{
    action: 'save' | 'load' | 'delete';
    slot: number;
  } | null>(null);

  const strings = LOCALIZED_STRINGS[globalState.language];

  // Order matching `SaveLoadScene.cs`: Slot 20 (Auto Save) first, then Slots 1..19!
  const orderedSlots: number[] = [
    AUTO_SAVE_SLOT,
    ...Array.from({ length: 19 }, (_, idx) => idx + 1),
  ];

  const handleSlotClick = (slot: number, meta: SaveSlotMeta) => {
    if (mode === 'save') {
      if (slot === AUTO_SAVE_SLOT) return; // Auto-save slot is read-only for manual save
      setConfirmTarget({ action: 'save', slot });
    } else if (meta.active) {
      setConfirmTarget({ action: 'load', slot });
    }
  };

  return (
    <div
      className="modal-overlay saveload-modal"
      role="dialog"
      aria-label={mode === 'save' ? '保存进度 Save' : '读取进度 Load'}
    >
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回
          </button>
          <h2 className="modal-heading">
            {mode === 'save' ? 'SAVE DATA · 记录进度' : 'LOAD DATA · 读取进度'}
          </h2>
        </div>

        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={() => void onExportJson()}>
            ⬇ 导出全部存档 JSON
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => fileInputRef.current?.click()}
          >
            ⬆ 导入存档 JSON
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="application/json,.json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) {
                void onImportJsonFile(f);
              }
              e.currentTarget.value = '';
            }}
          />
        </div>
      </header>

      <div className="slots-grid">
        {orderedSlots.map((slotNum) => {
          const meta = globalState.slotMeta[slotNum] ?? {
            slot: slotNum,
            active: false,
            lastChartLabel: '',
            lastSaveLabel: '',
            lastMes: '',
            dateString: '',
            scriptName: '',
          };
          const isAuto = slotNum === AUTO_SAVE_SLOT;
          const chapterTitle =
            (meta.lastSaveLabel && saveWhitelistMap.get(meta.lastSaveLabel)) ||
            strings.otherRoute;
          const routeLabel =
            meta.lastSaveLabel && saveWhitelistMap.has(meta.lastSaveLabel)
              ? meta.lastSaveLabel
              : meta.lastChartLabel || strings.otherChapter;

          const disabled =
            (mode === 'save' && isAuto) || (mode === 'load' && !meta.active);

          return (
            <div
              key={slotNum}
              className={`save-slot-card ${meta.active ? 'is-filled' : 'is-empty'} ${
                isAuto ? 'is-auto' : ''
              }`}
            >
              <button
                type="button"
                disabled={disabled}
                className="save-slot-main"
                onClick={() => handleSlotClick(slotNum, meta)}
              >
                <div className="slot-badge">
                  {isAuto ? 'AUTO' : `NO.${String(slotNum).padStart(2, '0')}`}
                </div>
                {meta.active ? (
                  <div className="slot-details">
                    <div className="slot-meta-row">
                      <span className="slot-chapter">{chapterTitle}</span>
                      <span className="slot-date">{meta.dateString}</span>
                    </div>
                    <div className="slot-route">{routeLabel}</div>
                    <div className="slot-preview">{meta.lastMes}……</div>
                  </div>
                ) : (
                  <div className="slot-empty-label">
                    {isAuto ? 'AUTO SAVE — 暂无自动记录' : 'NO DATA — 空白存档槽'}
                  </div>
                )}
              </button>

              {meta.active && !isAuto && (
                <button
                  type="button"
                  className="slot-delete-btn"
                  title="删除该槽位存档"
                  onClick={() => setConfirmTarget({ action: 'delete', slot: slotNum })}
                >
                  ✕
                </button>
              )}
            </div>
          );
        })}
      </div>

      {confirmTarget && (
        <div className="confirm-backdrop" onClick={() => setConfirmTarget(null)}>
          <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
            <h3>
              {confirmTarget.action === 'save'
                ? globalState.slotMeta[confirmTarget.slot]?.active
                  ? '覆盖进度数据'
                  : '记录进度数据'
                : confirmTarget.action === 'load'
                  ? '读取进度数据'
                  : '删除存档槽'}
            </h3>
            <p>
              {confirmTarget.action === 'save'
                ? `确定要将当前进度写入槽位 NO.${String(confirmTarget.slot).padStart(2, '0')} 吗？`
                : confirmTarget.action === 'load'
                  ? `确定要读取 ${
                      confirmTarget.slot === AUTO_SAVE_SLOT
                        ? 'AUTO 自动记录'
                        : `槽位 NO.${String(confirmTarget.slot).padStart(2, '0')}`
                    } 吗？未保存的当前会话进度将被替换。`
                  : `确定要清空槽位 NO.${String(confirmTarget.slot).padStart(2, '0')} 吗？`}
            </p>
            <div className="confirm-buttons">
              <button
                type="button"
                className="btn-accent"
                onClick={async () => {
                  const target = confirmTarget;
                  setConfirmTarget(null);
                  if (target.action === 'save') {
                    await onSaveToSlot(target.slot);
                  } else if (target.action === 'load') {
                    await onLoadFromSlot(target.slot);
                  } else {
                    await onDeleteSlot(target.slot);
                  }
                }}
              >
                确认
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setConfirmTarget(null)}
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
