import { useState } from 'react';
import {
  GLOBAL_FLAGS,
  type GameLanguage,
  type GlobalState,
} from '@ragingloop/core';

/* ============================================================================
 * 1. In-Game Slide-Up Menu Drawer (`MenuUI.cs` — 12 actions)
 * ========================================================================== */
export interface InGameMenuDrawerProps {
  canSkip: boolean;
  onClose: () => void;
  onAction: (
    action:
      | 'auto'
      | 'skip'
      | 'hide'
      | 'log'
      | 'chart'
      | 'keylist'
      | 'summary'
      | 'save'
      | 'load'
      | 'next_choice'
      | 'options'
      | 'title',
  ) => void;
}

export function InGameMenuDrawer(props: InGameMenuDrawerProps) {
  const { canSkip, onClose, onAction } = props;
  const [confirmAction, setConfirmAction] = useState<'next_choice' | 'title' | null>(null);

  const items: Array<{
    id: Parameters<InGameMenuDrawerProps['onAction']>[0];
    label: string;
    sub: string;
    disabled?: boolean;
  }> = [
    { id: 'auto', label: 'AUTO', sub: '自动推进' },
    { id: 'skip', label: 'SKIP', sub: '略过已读', disabled: !canSkip },
    { id: 'hide', label: 'HIDE', sub: '隐藏窗口' },
    { id: 'log', label: 'LOG', sub: '对话记录' },
    { id: 'chart', label: 'CHART', sub: '剧本路线图' },
    { id: 'keylist', label: 'KEY LIST', sub: '钥匙词典' },
    { id: 'save', label: 'SAVE', sub: '记录进度' },
    { id: 'load', label: 'LOAD', sub: '读取进度' },
    { id: 'next_choice', label: 'NEXT', sub: '跳至下一选项' },
    { id: 'summary', label: 'SUMMARY', sub: '人物动向表' },
    { id: 'options', label: 'CONFIG', sub: '系统与音量' },
    { id: 'title', label: 'TITLE', sub: '返回标题' },
  ];

  return (
    <div className="menu-drawer-backdrop" onClick={onClose}>
      <div
        className="menu-drawer-panel"
        role="dialog"
        aria-label="游戏内选单"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="menu-drawer-header">
          <span>SYSTEM MENU · 休水选单</span>
          <button type="button" className="btn-ghost" onClick={onClose}>
            关闭 ✕
          </button>
        </div>

        <div className="menu-drawer-grid">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              disabled={item.disabled}
              className="menu-tile-btn"
              onClick={() => {
                if (item.id === 'next_choice' || item.id === 'title') {
                  setConfirmAction(item.id);
                } else {
                  onAction(item.id);
                }
              }}
            >
              <span className="menu-tile-en">{item.label}</span>
              <span className="menu-tile-zh">{item.sub}</span>
            </button>
          ))}
        </div>
      </div>

      {confirmAction && (
        <div
          className="confirm-backdrop"
          onClick={(e) => {
            e.stopPropagation();
            setConfirmAction(null);
          }}
        >
          <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
            <h3>{confirmAction === 'next_choice' ? '跳转至下一个选项' : '返回标题画面'}</h3>
            <p>
              {confirmAction === 'next_choice'
                ? '确定要快进当前段落并直接停在下一个分支选项或结局前吗？'
                : '确定要结束当前阅读并返回标题画面吗？（自动存档已在最近节点生效）'}
            </p>
            <div className="confirm-buttons">
              <button
                type="button"
                className="btn-accent"
                onClick={() => {
                  const act = confirmAction;
                  setConfirmAction(null);
                  onAction(act);
                }}
              >
                确认
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setConfirmAction(null)}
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

/* ============================================================================
 * 2. Options Scene (`OptionScene.cs` — System & 18-Character Sound Config)
 * ========================================================================== */
const VOICE_CHANNELS: ReadonlyArray<{
  label: string;
  channelIds: number[];
  sampleVoice: string;
}> = [
  { label: '房石 阳明', channelIds: [1], sampleVoice: '00273_01' },
  { label: '芹泽 千枝实', channelIds: [4, 44], sampleVoice: '01724_04' },
  { label: '回末 李花子', channelIds: [5, 45], sampleVoice: '00460_05' },
  { label: '卷岛 春', channelIds: [6, 46], sampleVoice: '03684_06' },
  { label: '织部 泰长', channelIds: [7, 47], sampleVoice: '00172_07' },
  { label: '酿田 近望', channelIds: [8, 48], sampleVoice: '00173_08' },
  { label: '室 匠', channelIds: [12], sampleVoice: '00242_12' },
  { label: '织部 香织', channelIds: [10, 50], sampleVoice: '00200_10' },
  { label: '织部 义次', channelIds: [9], sampleVoice: '00272_09' },
  { label: '马宫 久子', channelIds: [16], sampleVoice: '00335_16' },
  { label: '美佐峰 美辻', channelIds: [17], sampleVoice: '00341_17' },
  { label: '桥本 雄大', channelIds: [11], sampleVoice: '00299_11' },
  { label: '能里 清之介', channelIds: [14], sampleVoice: '00249_14' },
  { label: '咩子', channelIds: [15], sampleVoice: '00353_15' },
  { label: '山胁 多惠', channelIds: [13], sampleVoice: '00238_13' },
  { label: '狼爷爷', channelIds: [2], sampleVoice: '07468_02' },
  { label: '卷岛 宽造', channelIds: [3], sampleVoice: '00008_03' },
  {
    label: '其他人物 / 绵羊',
    channelIds: [0, 18, 19, 20, 21, 22, 23, 24, 25, 26, 32, 61],
    sampleVoice: '03729_19',
  },
];

export interface OptionsModalProps {
  globalState: GlobalState;
  onUpdateGlobalState: (mutator: (draft: GlobalState) => void) => void;
  onSwitchLanguage: (lang: GameLanguage) => void;
  onAuditionVoice: (voiceId: string, charaId: number) => void;
  onAuditionSe: () => void;
  onLaunchChartUnlock: () => void;
  onResetAllData: () => Promise<void>;
  onClose: () => void;
}

export function OptionsModal(props: OptionsModalProps) {
  const {
    globalState,
    onUpdateGlobalState,
    onSwitchLanguage,
    onAuditionVoice,
    onAuditionSe,
    onLaunchChartUnlock,
    onResetAllData,
    onClose,
  } = props;

  const [tab, setTab] = useState<'system' | 'sound'>('system');
  const [confirmReset, setConfirmReset] = useState(false);

  const gameCleared = globalState.globalFlags.has(GLOBAL_FLAGS.GAME_CLEAR);
  const secretOn = globalState.globalFlags.has(GLOBAL_FLAGS.SECRET_MODE);
  const goreCensorOn = globalState.globalFlags.has(GLOBAL_FLAGS.HORROR_CENSOR);
  const effectCutOn = globalState.globalFlags.has(GLOBAL_FLAGS.EFFECT_CUT);
  const { settings } = globalState;

  const renderFiveStepBar = (
    currentLevel: number,
    onSelect: (level: number) => void,
    labels = ['0', '1', '2', '3', '4'],
  ) => (
    <div className="step-bar">
      {[0, 1, 2, 3, 4].map((lvl) => (
        <button
          key={lvl}
          type="button"
          className={`step-pip ${currentLevel === lvl ? 'is-selected' : ''} ${
            lvl <= currentLevel ? 'is-filled' : ''
          }`}
          onClick={() => onSelect(lvl)}
        >
          {labels[lvl]}
        </button>
      ))}
    </div>
  );

  return (
    <div className="modal-overlay options-modal" role="dialog" aria-label="系统与声音设置 Options">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 保存并返回
          </button>
          <h2 className="modal-heading">OPTIONS · 系统与混音设定</h2>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className={`btn-secondary ${tab === 'system' ? 'is-active-tab' : ''}`}
            onClick={() => setTab('system')}
          >
            系统设定 SYSTEM
          </button>
          <button
            type="button"
            className={`btn-secondary ${tab === 'sound' ? 'is-active-tab' : ''}`}
            onClick={() => setTab('sound')}
          >
            音量与角色语音 SOUND
          </button>
        </div>
      </header>

      <div className="options-scroll">
        {tab === 'system' ? (
          <div className="options-list">
            {gameCleared && (
              <div className="option-row is-highlight">
                <div>
                  <div className="option-title">暴露模式（REVELATION MODE）</div>
                  <div className="option-desc">追加二周目角色内心独白与幕后真相视点</div>
                </div>
                <button
                  type="button"
                  className={`toggle-pill ${secretOn ? 'is-on' : ''}`}
                  onClick={() =>
                    onUpdateGlobalState((g) => {
                      if (g.globalFlags.has(GLOBAL_FLAGS.SECRET_MODE)) {
                        g.globalFlags.delete(GLOBAL_FLAGS.SECRET_MODE);
                      } else {
                        g.globalFlags.add(GLOBAL_FLAGS.SECRET_MODE);
                      }
                    })
                  }
                >
                  {secretOn ? '开启 ON' : '关闭 OFF'}
                </button>
              </div>
            )}

            <div className="option-row">
              <div>
                <div className="option-title">剧本与界面语言</div>
                <div className="option-desc">即时切换中文汉化剧本 (`script`) 与英文剧本 (`script_en`)</div>
              </div>
              <div className="step-bar">
                <button
                  type="button"
                  className={`step-pip ${globalState.language === 'ja' ? 'is-selected' : ''}`}
                  onClick={() => onSwitchLanguage('ja')}
                >
                  简体中文
                </button>
                <button
                  type="button"
                  className={`step-pip ${globalState.language === 'en' ? 'is-selected' : ''}`}
                  onClick={() => onSwitchLanguage('en')}
                >
                  English
                </button>
              </div>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">文字显示速度</div>
                <div className="option-desc">向右更快，4 档为瞬间整句显示</div>
              </div>
              {renderFiveStepBar(
                4 - settings.messageSpeed,
                (idx) =>
                  onUpdateGlobalState((g) => {
                    g.settings.messageSpeed = 4 - idx;
                  }),
                ['慢', '较慢', '标准', '快', '瞬显'],
              )}
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">AUTO 自动推进速度</div>
                <div className="option-desc">语音播放完毕或无语音台词的等待间隔</div>
              </div>
              {renderFiveStepBar(
                4 - settings.autoSpeed,
                (idx) =>
                  onUpdateGlobalState((g) => {
                    g.settings.autoSpeed = 4 - idx;
                  }),
                ['慢', '较慢', '标准', '快', '极快'],
              )}
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">对话框背景不透明度</div>
                <div className="option-desc">调整底部消息框与姓名框的遮罩浓度</div>
              </div>
              {renderFiveStepBar(settings.opacity, (lvl) =>
                onUpdateGlobalState((g) => {
                  g.settings.opacity = lvl;
                }),
              )}
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">血腥猎奇文字表现</div>
                <div className="option-desc">关闭后，台词内的 `%hos...%hoe` 猎奇描写将替换为「×」</div>
              </div>
              <button
                type="button"
                className={`toggle-pill ${!goreCensorOn ? 'is-on' : ''}`}
                onClick={() =>
                  onUpdateGlobalState((g) => {
                    if (g.globalFlags.has(GLOBAL_FLAGS.HORROR_CENSOR)) {
                      g.globalFlags.delete(GLOBAL_FLAGS.HORROR_CENSOR);
                    } else {
                      g.globalFlags.add(GLOBAL_FLAGS.HORROR_CENSOR);
                    }
                  })
                }
              >
                {!goreCensorOn ? '正常显示 ON' : '屏蔽替换 OFF'}
              </button>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">SKIP 快进模式范围</div>
                <div className="option-desc">选择仅快进已读文本，或允许强制快进未读文本</div>
              </div>
              <button
                type="button"
                className={`toggle-pill ${settings.allSkip ? 'is-on' : ''}`}
                onClick={() =>
                  onUpdateGlobalState((g) => {
                    g.settings.allSkip = !g.settings.allSkip;
                  })
                }
              >
                {settings.allSkip ? '含未读文本' : '仅限已读'}
              </button>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">振假名注音 (Ruby)</div>
                <div className="option-desc">显示专有名词与难读汉字的上方注音</div>
              </div>
              <button
                type="button"
                className={`toggle-pill ${settings.rubyMode ? 'is-on' : ''}`}
                onClick={() =>
                  onUpdateGlobalState((g) => {
                    g.settings.rubyMode = !g.settings.rubyMode;
                  })
                }
              >
                {settings.rubyMode ? '显示 ON' : '精简 OFF'}
              </button>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">持续高负载动效精简</div>
                <div className="option-desc">减少持续浓雾与长时间屏幕晃动（对应 Flag 1027）</div>
              </div>
              <button
                type="button"
                className={`toggle-pill ${effectCutOn ? 'is-on' : ''}`}
                onClick={() =>
                  onUpdateGlobalState((g) => {
                    if (g.globalFlags.has(GLOBAL_FLAGS.EFFECT_CUT)) {
                      g.globalFlags.delete(GLOBAL_FLAGS.EFFECT_CUT);
                    } else {
                      g.globalFlags.add(GLOBAL_FLAGS.EFFECT_CUT);
                    }
                  })
                }
              >
                {effectCutOn ? '精简开启' : '完整演出'}
              </button>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">全屏沉浸显示</div>
                <div className="option-desc">切换浏览器全屏窗口模式</div>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (!document.fullscreenElement) {
                    void document.documentElement.requestFullscreen?.().catch(() => {});
                  } else {
                    void document.exitFullscreen?.().catch(() => {});
                  }
                }}
              >
                切换全屏
              </button>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">应急剧本路线图强制解锁</div>
                <div className="option-desc">运行原版内置 `chart_unlock` 路线应急恢复向导</div>
              </div>
              <button type="button" className="btn-secondary" onClick={onLaunchChartUnlock}>
                启动向导
              </button>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">初始化全部存档与系统数据</div>
                <div className="option-desc">清空全部存档槽、已读记录与全部 KEY（不可撤销）</div>
              </div>
              <button
                type="button"
                className="btn-danger"
                onClick={() => setConfirmReset(true)}
              >
                初始化数据
              </button>
            </div>
          </div>
        ) : (
          <div className="options-list">
            <div className="option-row">
              <div>
                <div className="option-title">BGM 背景音乐音量</div>
              </div>
              {renderFiveStepBar(settings.bgmVolume, (lvl) =>
                onUpdateGlobalState((g) => {
                  g.settings.bgmVolume = lvl;
                }),
              )}
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">SE 环境与演出音效音量</div>
              </div>
              {renderFiveStepBar(settings.seVolume, (lvl) => {
                onUpdateGlobalState((g) => {
                  g.settings.seVolume = lvl;
                });
                onAuditionSe();
              })}
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">界面按钮操作音效</div>
              </div>
              <button
                type="button"
                className={`toggle-pill ${settings.systemSound ? 'is-on' : ''}`}
                onClick={() =>
                  onUpdateGlobalState((g) => {
                    g.settings.systemSound = !g.settings.systemSound;
                  })
                }
              >
                {settings.systemSound ? '开启 ON' : '静音 OFF'}
              </button>
            </div>

            <div className="option-row">
              <div>
                <div className="option-title">全角色语音一键批量设置</div>
              </div>
              <div className="step-bar">
                {[
                  { label: '全员静音', val: 0 },
                  { label: '全员标准 (2)', val: 2 },
                  { label: '全员最大 (4)', val: 4 },
                ].map((preset) => (
                  <button
                    key={preset.val}
                    type="button"
                    className="step-pip"
                    onClick={() =>
                      onUpdateGlobalState((g) => {
                        for (const ch of VOICE_CHANNELS) {
                          for (const cid of ch.channelIds) {
                            g.settings.voiceVolume[cid] = preset.val;
                          }
                        }
                      })
                    }
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="options-subhead">各角色独立语音通道（点击档位即试听原声）</div>
            {VOICE_CHANNELS.map((ch) => {
              const primaryId = ch.channelIds[0];
              const curVol = settings.voiceVolume[primaryId] ?? 2;
              return (
                <div key={ch.label} className="option-row">
                  <div className="option-title">{ch.label}</div>
                  {renderFiveStepBar(curVol, (lvl) => {
                    onUpdateGlobalState((g) => {
                      for (const cid of ch.channelIds) {
                        g.settings.voiceVolume[cid] = lvl;
                      }
                    });
                    onAuditionVoice(ch.sampleVoice, primaryId);
                  })}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {confirmReset && (
        <div className="confirm-backdrop" onClick={() => setConfirmReset(false)}>
          <div className="confirm-box" onClick={(e) => e.stopPropagation()}>
            <h3>确认初始化全部数据？</h3>
            <p>所有手动/自动存档、20 把钥匙、结局与画廊解锁记录都将被永久清空。</p>
            <div className="confirm-buttons">
              <button
                type="button"
                className="btn-danger"
                onClick={async () => {
                  setConfirmReset(false);
                  await onResetAllData();
                }}
              >
                确认清空
              </button>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setConfirmReset(false)}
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
