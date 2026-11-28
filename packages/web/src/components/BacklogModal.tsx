import { useEffect, useRef } from 'react';
import {
  SPEAKER_COLORS_RGB,
  rgbToHex,
  type BacklogEntry,
  type GameLanguage,
} from '@ragingloop/core';
import { getImageUrl } from '../services/gameAssetClient.js';

export interface BacklogModalProps {
  entries: readonly BacklogEntry[];
  currentDate: string;
  language: GameLanguage;
  onReplayVoice: (voiceId: string, charaChannel: string | null, voiceEffect: number) => void;
  onClose: () => void;
}

export function BacklogModal(props: BacklogModalProps) {
  const { entries, currentDate, language, onReplayVoice, onClose } = props;
  const listEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'instant' as ScrollBehavior });
  }, []);

  const dateBadgeName =
    currentDate && currentDate !== 'none'
      ? `ui/data_${currentDate === 'other' ? 'other' : currentDate.replace(/d$/i, '')}`
      : null;

  const visibleEntries = entries.filter((entry) => entry.text.trim().length > 0);

  return (
    <div className="modal-overlay backlog-modal" role="dialog" aria-label="对话历史记录 Backlog">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回舞台 (ESC)
          </button>
          <h2 className="modal-heading">BACKLOG · 文本履历</h2>
        </div>
      </header>

      <div className="backlog-layout">
        {dateBadgeName && (
          <aside className="backlog-date-aside">
            <img
              src={getImageUrl(dateBadgeName, language)}
              alt={currentDate}
              className="backlog-date-crest"
              onError={(e) => {
                (e.currentTarget as HTMLImageElement).style.display = 'none';
              }}
            />
          </aside>
        )}

        <div className="backlog-scroll">
          {visibleEntries.length === 0 ? (
            <div className="empty-hint">暂无已读台词记录。推进剧情后可在此回顾并重播单句语音。</div>
          ) : (
            visibleEntries.map((entry, idx) => {
              const speakerColor = rgbToHex(
                SPEAKER_COLORS_RGB[entry.speakerColorIndex] ?? SPEAKER_COLORS_RGB[0],
              );
              return (
                <article key={idx} className="backlog-item">
                  <div className="backlog-item-head">
                    <span className="backlog-speaker" style={{ color: speakerColor }}>
                      {entry.speaker || '　'}
                    </span>
                    {entry.voiceId && (
                      <button
                        type="button"
                        className="btn-voice-replay"
                        onClick={() =>
                          onReplayVoice(entry.voiceId!, entry.charaChannel, entry.voiceEffect)
                        }
                      >
                        🔊 重播语音
                      </button>
                    )}
                  </div>
                  <div className="backlog-text">{entry.text}</div>
                </article>
              );
            })
          )}
          <div ref={listEndRef} />
        </div>
      </div>
    </div>
  );
}
