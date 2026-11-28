import { useEffect, useState } from 'react';
import {
  EXTRA_SCRIPTS,
  GLOBAL_FLAGS,
  LOCALIZED_STRINGS,
  type ArasujiEntry,
  type CreditOrBonusLine,
  type GalleryEntry,
  type GameLanguage,
  type GlobalState,
  type KeylistEntry,
  type ResourceRegistryData,
} from '@ragingloop/core';
import { getImageUrl, getMovieUrl } from '../services/gameAssetClient.js';

/* ============================================================================
 * 1. Title Screen (`TitleScene.cs`)
 * ========================================================================== */
export interface TitleScreenProps {
  globalState: GlobalState;
  hasAutoSave: boolean;
  onStartOrOpenChart: () => void;
  onContinueAutoSave: () => void;
  onOpenLoad: () => void;
  onOpenOptions: () => void;
  onOpenExtra: () => void;
  onOpenEndlist: () => void;
  onOpenGallery: () => void;
  onSwitchLanguage: (lang: GameLanguage) => void;
}

export function TitleScreen(props: TitleScreenProps) {
  const {
    globalState,
    hasAutoSave,
    onStartOrOpenChart,
    onContinueAutoSave,
    onOpenLoad,
    onOpenOptions,
    onOpenExtra,
    onOpenEndlist,
    onOpenGallery,
    onSwitchLanguage,
  } = props;

  const lang = globalState.language;
  const gameCleared = globalState.globalFlags.has(GLOBAL_FLAGS.GAME_CLEAR);
  const tutorialRead =
    (globalState.readLabels.get(LOCALIZED_STRINGS[lang].chartEntryLabels[0]) ?? 0) > 0;

  let keyCount = 0;
  for (let k = 1; k <= 20; k++) {
    if (globalState.globalFlags.has(k)) keyCount++;
  }
  let endingCount = 0;
  for (let e = 27; e <= 56; e++) {
    if (globalState.globalFlags.has(e)) endingCount++;
  }

  return (
    <section className="title-screen" aria-label="标题画面">
      <img
        src={getImageUrl('background/bg_001', lang)}
        alt=""
        className="title-bg-img"
      />
      <div className="title-mist-layer" aria-hidden="true" />
      <div className="title-vignette" aria-hidden="true" />

      <header className="title-topbar">
        <div className="title-progress-summary">
          <span>KEYS {keyCount}/20</span>
          <span>ENDINGS {endingCount}/30</span>
          {globalState.globalFlags.has(GLOBAL_FLAGS.SECRET_MODE) && (
            <span className="tag-revelation">暴露模式开启中</span>
          )}
        </div>
        <div className="lang-switcher" role="group" aria-label="语言切换">
          <button
            type="button"
            className={`lang-btn ${lang === 'ja' ? 'is-active' : ''}`}
            onClick={() => onSwitchLanguage('ja')}
          >
            简体中文
          </button>
          <button
            type="button"
            className={`lang-btn ${lang === 'en' ? 'is-active' : ''}`}
            onClick={() => onSwitchLanguage('en')}
          >
            English
          </button>
        </div>
      </header>

      <div className="title-hero">
        <p className="title-sub">{lang === 'en' ? 'FEAST OF THE YOMI-PURGE' : '藤良村 · 休水黄泉忌之宴'}</p>
        <h1 className="title-main">{lang === 'en' ? 'RAGING LOOP' : '人狼村之谜'}</h1>
        <p className="title-roman">REI-JIN-G-LU-P</p>
      </div>

      <nav className="title-menu-bar" aria-label="主菜单">
        {hasAutoSave && (
          <button type="button" className="title-btn is-primary" onClick={onContinueAutoSave}>
            {lang === 'en' ? 'Continue Auto-Save' : '继续上次进度'}
          </button>
        )}
        <button type="button" className="title-btn is-primary" onClick={onStartOrOpenChart}>
          {lang === 'en'
            ? tutorialRead
              ? 'Read / Scenario Chart'
              : 'New Game'
            : tutorialRead
              ? '阅读 / 剧本路线图'
              : '开始新游戏'}
        </button>
        <button type="button" className="title-btn" onClick={onOpenLoad}>
          {lang === 'en' ? 'Load Data' : '读取存档'}
        </button>
        <button
          type="button"
          className="title-btn"
          disabled={!gameCleared}
          title={!gameCleared ? '通关本篇真结局后解锁番外与声优感言' : undefined}
          onClick={onOpenExtra}
        >
          {lang === 'en' ? 'Extra & Voice Bonus' : '番外与特典'}
          {!gameCleared && ' 🔒'}
        </button>
        <button type="button" className="title-btn" onClick={onOpenEndlist}>
          {lang === 'en' ? 'End List' : '结局列表'}
        </button>
        <button type="button" className="title-btn" onClick={onOpenGallery}>
          {lang === 'en' ? 'Gallery' : '事件画廊'}
        </button>
        <button type="button" className="title-btn" onClick={onOpenOptions}>
          {lang === 'en' ? 'Options' : '系统设置'}
        </button>
      </nav>

      <footer className="title-footer">
        (C) 2015-2019 KEMCO / dwango · Web Engine Port (@ragingloop/core + PixiJS v8)
      </footer>
    </section>
  );
}

/* ============================================================================
 * 2. Keylist Dictionary (`KeylistScene.cs`)
 * ========================================================================== */
export function KeylistModal(props: {
  keylist: readonly KeylistEntry[];
  globalState: GlobalState;
  onClose: () => void;
}) {
  const { keylist, globalState, onClose } = props;
  const firstUnlocked = keylist.find((k) => globalState.globalFlags.has(k.id))?.id ?? 1;
  const [selectedId, setSelectedId] = useState<number>(firstUnlocked);

  const activeEntry = keylist.find((k) => k.id === selectedId) ?? keylist[0];
  const activeUnlocked = activeEntry ? globalState.globalFlags.has(activeEntry.id) : false;

  return (
    <div className="modal-overlay" role="dialog" aria-label="钥匙列表 Key List">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回
          </button>
          <h2 className="modal-heading">KEY LIST · 关键情报词典</h2>
        </div>
      </header>

      <div className="split-pane-layout">
        <div className="split-list-pane">
          {keylist.map((item) => {
            const held = globalState.globalFlags.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                className={`list-row-btn ${selectedId === item.id ? 'is-selected' : ''} ${
                  held ? 'is-unlocked' : 'is-locked'
                }`}
                onClick={() => setSelectedId(item.id)}
              >
                <span className="key-num-pill">KEY {String(item.id).padStart(2, '0')}</span>
                <span className="list-row-title">{held ? item.title : '🔒 尚未取得该钥匙'}</span>
              </button>
            );
          })}
        </div>

        <div className="split-detail-pane">
          {activeEntry && activeUnlocked ? (
            <div className="detail-card">
              <div className="detail-eyebrow">KEY {String(activeEntry.id).padStart(2, '0')}</div>
              <h3 className="detail-title">{activeEntry.title}</h3>
              <div className="detail-lines">
                {activeEntry.bodyLines.map((ln, idx) => (
                  <p key={idx}>{ln || '\u00A0'}</p>
                ))}
              </div>
            </div>
          ) : (
            <div className="empty-hint">
              该钥匙尚未解锁。推进不同分歧或经历轮回死亡后将自动记录关键情报。
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. Gallery (`GalleryScene.cs`)
 * ========================================================================== */
export function GalleryModal(props: {
  gallery: readonly GalleryEntry[];
  resourceRegistry: ResourceRegistryData;
  globalState: GlobalState;
  onClose: () => void;
  onSwitchToEndlist: () => void;
}) {
  const { gallery, resourceRegistry, globalState, onClose, onSwitchToEndlist } = props;
  const [page, setPage] = useState(0);
  const [lightboxBgPath, setLightboxBgPath] = useState<string | null>(null);

  const pageSize = 12;
  const totalPages = Math.ceil(gallery.length / pageSize);
  const pageItems = gallery.slice(page * pageSize, (page + 1) * pageSize);
  const unlockedCount = gallery.filter((g) => globalState.globalFlags.has(g.flagId)).length;

  return (
    <div className="modal-overlay" role="dialog" aria-label="画廊 Gallery">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回
          </button>
          <h2 className="modal-heading">
            GALLERY · 事件画廊 ({unlockedCount}/{gallery.length})
          </h2>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onSwitchToEndlist}>
            切换至结局列表
          </button>
        </div>
      </header>

      <div className="gallery-grid">
        {pageItems.map((item) => {
          const unlocked = globalState.globalFlags.has(item.flagId);
          const fullBgPath = resourceRegistry.backgrounds.get(item.bgResourceId) ?? '';
          return (
            <button
              key={item.index}
              type="button"
              disabled={!unlocked}
              className={`gallery-thumb-card ${unlocked ? 'is-unlocked' : 'is-locked'}`}
              onClick={() => {
                if (unlocked && fullBgPath) {
                  setLightboxBgPath(fullBgPath);
                }
              }}
            >
              {unlocked ? (
                <img
                  src={getImageUrl(item.thumbnailPath, globalState.language)}
                  alt={`CG #${item.index}`}
                  loading="lazy"
                />
              ) : (
                <div className="gallery-locked-placeholder">
                  <span>NO.{String(item.index).padStart(2, '0')}</span>
                  <span>LOCKED</span>
                </div>
              )}
            </button>
          );
        })}
      </div>

      <footer className="pagination-bar">
        {Array.from({ length: totalPages }, (_, idx) => (
          <button
            key={idx}
            type="button"
            className={`page-dot-btn ${page === idx ? 'is-active' : ''}`}
            onClick={() => setPage(idx)}
          >
            P.{idx + 1}
          </button>
        ))}
      </footer>

      {lightboxBgPath && (
        <div className="cg-lightbox" onClick={() => setLightboxBgPath(null)}>
          <img
            src={getImageUrl(lightboxBgPath, globalState.language)}
            alt="Full Event CG"
            className="cg-lightbox-img"
          />
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 4. Endlist (`EndlistScene.cs`)
 * ========================================================================== */
export function EndlistModal(props: {
  globalState: GlobalState;
  onClose: () => void;
  onSwitchToGallery: () => void;
  onLaunchEndingScript: (gameoverLabel: string) => void;
}) {
  const { globalState, onClose, onSwitchToGallery, onLaunchEndingScript } = props;
  const lang = globalState.language;
  const strings = LOCALIZED_STRINGS[lang];
  const mediaUnlocked = globalState.globalFlags.has(GLOBAL_FLAGS.MEDIA_PLAYER_UNLOCK);

  const mainEnds = [
    { flag: GLOBAL_FLAGS.MAIN_END_1, thumb: 'thumb/endTmb_01', label: strings.endHintLabels[0], title: 'END 01' },
    { flag: GLOBAL_FLAGS.MAIN_END_2, thumb: 'thumb/endTmb_02', label: strings.endHintLabels[1], title: 'END 02' },
    { flag: GLOBAL_FLAGS.MAIN_END_3, thumb: 'thumb/endTmb_03', label: strings.endHintLabels[2], title: 'END 03' },
    {
      flag: GLOBAL_FLAGS.MAIN_END_4,
      thumb: mediaUnlocked ? 'thumb/endTmb_04b' : 'thumb/endTmb_04a',
      label: strings.endHintLabels[3],
      title: 'END 04 · TRUE',
    },
  ];

  const specialEnds = [
    { flag: GLOBAL_FLAGS.SPECIAL_END_1, thumb: 'thumb/end_sp_1', label: strings.specialEndLabels[0], title: 'SP 01' },
    { flag: GLOBAL_FLAGS.SPECIAL_END_2, thumb: 'thumb/end_sp_2', label: strings.specialEndLabels[1], title: 'SP 02' },
  ];

  return (
    <div className="modal-overlay" role="dialog" aria-label="结局列表 End List">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回
          </button>
          <h2 className="modal-heading">END LIST · 结局与绵羊剧场</h2>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn-secondary" onClick={onSwitchToGallery}>
            切换至画廊
          </button>
        </div>
      </header>

      <div className="endlist-body">
        <div className="endlist-main-row">
          {mainEnds.map((e) => {
            const unlocked = globalState.globalFlags.has(e.flag);
            return (
              <button
                key={e.flag}
                type="button"
                disabled={!unlocked}
                className={`end-main-card ${unlocked ? 'is-unlocked' : 'is-locked'}`}
                onClick={() => onLaunchEndingScript(e.label)}
              >
                {unlocked ? (
                  <img src={getImageUrl(e.thumb, lang)} alt={e.title} />
                ) : (
                  <div className="end-locked-box">{e.title} · 未达成</div>
                )}
                <span className="end-card-caption">{e.title}</span>
              </button>
            );
          })}

          <div className="endlist-sp-col">
            {specialEnds.map((sp) => {
              const unlocked = globalState.globalFlags.has(sp.flag);
              return (
                <button
                  key={sp.flag}
                  type="button"
                  disabled={!unlocked}
                  className={`end-sp-card ${unlocked ? 'is-unlocked' : 'is-locked'}`}
                  onClick={() => onLaunchEndingScript(sp.label)}
                >
                  {unlocked ? (
                    <img src={getImageUrl(sp.thumb, lang)} alt={sp.title} />
                  ) : (
                    <span>{sp.title} 🔒</span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div className="endlist-bad-heading">坏结局与绵羊提示角（BAD END HINTS 01–27）</div>
        <div className="endlist-bad-grid">
          {Array.from({ length: GLOBAL_FLAGS.BAD_END_COUNT }, (_, idx) => {
            const num = idx + 1;
            const flagId = GLOBAL_FLAGS.BAD_END_BASE + num;
            const unlocked = globalState.globalFlags.has(flagId);
            return (
              <button
                key={num}
                type="button"
                disabled={!unlocked}
                className={`bad-end-tile ${unlocked ? 'is-unlocked' : 'is-locked'}`}
                onClick={() => onLaunchEndingScript(strings.badHintLabels[idx])}
              >
                <span className="bad-end-num">#{String(num).padStart(2, '0')}</span>
                <span className="bad-end-state">{unlocked ? '绵羊提示' : '？？？'}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* ============================================================================
 * 5. Extra Stories & Voice Cast Bonus (`ExtraScene.cs` + `BonusScene.cs`)
 * ========================================================================== */
const BONUS_CAST_ITEMS: ReadonlyArray<{ id: string; chara: string; label: string }> = [
  { id: 'bonus01', chara: '1', label: '01 · 房石阳明（CV: 荒井智）' },
  { id: 'bonus02', chara: '2', label: '02 · 狼爷爷（CV: 小泽直树）' },
  { id: 'bonus03', chara: '3', label: '03 · 卷岛宽造（CV: 松原一真）' },
  { id: 'bonus04', chara: '4', label: '04 · 芹泽千枝实（CV: 北泽志稳）' },
  { id: 'bonus05', chara: '5', label: '05 · 回末李花子（CV: 冈村海那实）' },
  { id: 'bonus06', chara: '6', label: '06 · 卷岛春（CV: 仮屋美希）' },
  { id: 'bonus07', chara: '7', label: '07 · 织部泰长（CV: 松本恭平）' },
  { id: 'bonus08', chara: '8', label: '08 · 酿田近望（CV: 生田奈奈）' },
  { id: 'bonus09', chara: '9', label: '09 · 织部义次（CV: 鸭野孝升）' },
  { id: 'bonus10', chara: '10', label: '10 · 织部香织（CV: 植木由美子）' },
  { id: 'bonus11', chara: '11', label: '11 · 桥本雄大（CV: 百濑晃人）' },
  { id: 'bonus12', chara: '12', label: '12 · 室匠（CV: 齐藤拓哉）' },
  { id: 'bonus13', chara: '13', label: '13 · 山胁多惠（CV: 鲷弓坊）' },
  { id: 'bonus14', chara: '14', label: '14 · 能里清之介（CV: 胜畑伸之介）' },
  { id: 'bonus15', chara: '15', label: '15 · 咩子（CV: 南美穗）' },
  { id: 'bonus16', chara: '16', label: '16 · 马宫久子（CV: 岩本悠花）' },
  { id: 'bonus17', chara: '17', label: '17 · 美佐峰美辻/绵羊（CV: 清水真梨菜）' },
  { id: 'bonus19', chara: '19', label: '19 · 申奈明神（伪）（CV: 大高祯行）' },
  { id: 'bonus20', chara: '19', label: '20 · 民警（CV: 酒见正太郎）' },
  { id: 'bonus21', chara: '0', label: '21 · 日口庄治（CV: 小岛芳纪）' },
  { id: 'bonus22', chara: '0', label: '22 · 迷路的少年（CV: 小泽实里）' },
  { id: 'bonus23', chara: '0', label: '23 · 黑色的孩子（CV: 针替望）' },
  { id: 'bonus24', chara: '0', label: '24 · 女店主（CV: 川田弘子）' },
  { id: 'bonus25', chara: '0', label: '25 · 招待员（CV: 东乡诗绘里）' },
  { id: 'bonus26', chara: '0', label: '26 · 民警的妻子（CV: 古市规子）' },
  { id: 'bonus27', chara: '0', label: '27 · 卷岛富子（CV: 近藤亚希）' },
  { id: 'bonus28', chara: '0', label: '28 · 教会上司（CV: 稻月琴海）' },
  { id: 'bonus29', chara: '0', label: '29 · D-LU-PS（CV: 奏濑伊知子）' },
  { id: 'bonus30', chara: '0', label: '30 · 主题歌歌手特典' },
];

export function ExtraAndBonusModal(props: {
  globalState: GlobalState;
  onClose: () => void;
  onStartExtraStory: (scriptName: string) => void;
  onPlayBonusTrack: (bonusId: string, speed: number, voiceId: string, chara: string) => void;
}) {
  const { globalState, onClose, onStartExtraStory, onPlayBonusTrack } = props;
  const [tab, setTab] = useState<'extra' | 'bonus'>('extra');
  const [selectedExtraIdx, setSelectedExtraIdx] = useState(0);

  const strings = LOCALIZED_STRINGS[globalState.language];
  const gameCleared = globalState.globalFlags.has(GLOBAL_FLAGS.GAME_CLEAR);
  const mediaUnlocked =
    gameCleared || globalState.globalFlags.has(GLOBAL_FLAGS.MEDIA_PLAYER_UNLOCK);

  return (
    <div className="modal-overlay" role="dialog" aria-label="番外与声优特典 Extra & Bonus">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回
          </button>
          <h2 className="modal-heading">EXTRA &amp; VOICE BONUS · 番外短篇与声优感言</h2>
        </div>

        <div className="modal-actions">
          <button
            type="button"
            className={`btn-secondary ${tab === 'extra' ? 'is-active-tab' : ''}`}
            onClick={() => setTab('extra')}
          >
            5篇番外故事
          </button>
          <button
            type="button"
            className={`btn-secondary ${tab === 'bonus' ? 'is-active-tab' : ''}`}
            onClick={() => setTab('bonus')}
          >
            声优感言特典 (29)
          </button>
        </div>
      </header>

      {tab === 'extra' ? (
        <div className="split-pane-layout">
          <div className="split-list-pane">
            {EXTRA_SCRIPTS.map((scriptName, idx) => (
              <button
                key={scriptName}
                type="button"
                className={`list-row-btn ${selectedExtraIdx === idx ? 'is-selected' : ''} is-unlocked`}
                onClick={() => setSelectedExtraIdx(idx)}
              >
                <span className="key-num-pill">EX 0{idx + 1}</span>
                <span className="list-row-title">{strings.extraTitles[idx]}</span>
              </button>
            ))}
          </div>

          <div className="split-detail-pane">
            <div className="detail-card">
              <div className="detail-eyebrow">EXTRA STORY 0{selectedExtraIdx + 1}</div>
              <h3 className="detail-title">{strings.extraTitles[selectedExtraIdx]}</h3>
              <div className="detail-lines">
                {strings.extraBodies[selectedExtraIdx].split('@n').map((ln, i) => (
                  <p key={i}>{ln || '\u00A0'}</p>
                ))}
              </div>
              <div style={{ marginTop: '1.5rem' }}>
                <button
                  type="button"
                  className="btn-accent"
                  onClick={() => onStartExtraStory(EXTRA_SCRIPTS[selectedExtraIdx])}
                >
                  开始阅读本篇番外
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="bonus-grid">
          {BONUS_CAST_ITEMS.map((item) => {
            const unlocked = mediaUnlocked || globalState.unlockedBonuses.has(item.id);
            return (
              <button
                key={item.id}
                type="button"
                disabled={!unlocked}
                className={`bonus-track-btn ${unlocked ? 'is-unlocked' : 'is-locked'}`}
                onClick={() => onPlayBonusTrack(item.id, 24, item.id, item.chara)}
              >
                <span>{unlocked ? `🎙 ${item.label}` : `🔒 ${item.id.toUpperCase()}`}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ============================================================================
 * 6. Story Summary (`SummaryScene.cs` / `arasuji`)
 * ========================================================================== */
export function SummaryModal(props: {
  arasuji: readonly ArasujiEntry[];
  language: GameLanguage;
  onClose: () => void;
}) {
  const { arasuji, language, onClose } = props;
  const [chapter, setChapter] = useState(1);
  const rows = arasuji.filter((a) => a.chapter === chapter);

  return (
    <div className="modal-overlay" role="dialog" aria-label="章节脉络 Summary">
      <header className="modal-topbar">
        <div className="modal-title-group">
          <button type="button" className="btn-ghost" onClick={onClose}>
            ← 返回
          </button>
          <h2 className="modal-heading">SUMMARY · 轮回人物动向表</h2>
        </div>
      </header>

      <div className="pagination-bar" style={{ borderBottom: '1px solid var(--mist-border)' }}>
        {Array.from({ length: 12 }, (_, idx) => (
          <button
            key={idx + 1}
            type="button"
            className={`page-dot-btn ${chapter === idx + 1 ? 'is-active' : ''}`}
            onClick={() => setChapter(idx + 1)}
          >
            CH.{idx + 1}
          </button>
        ))}
      </div>

      <div className="summary-scroll">
        {rows.map((r) => (
          <div key={r.id} className="summary-row">
            <span className="summary-sec">#{String(r.section).padStart(2, '0')}</span>
            <div className="summary-icons">
              {r.characters.map((ch, idx) =>
                ch ? (
                  <img
                    key={idx}
                    src={getImageUrl(`ui/ch_ic_${ch}`, language)}
                    alt={ch}
                    className="summary-chara-icon"
                  />
                ) : null,
              )}
            </div>
            {r.loopTop && (
              <div className="summary-loops">
                <img src={getImageUrl(`ui/ch_lg_${r.loopTop}`, language)} alt={r.loopTop} />
                {r.loopBottom && (
                  <img src={getImageUrl(`ui/ch_lg_${r.loopBottom}`, language)} alt={r.loopBottom} />
                )}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============================================================================
 * 7. Cinematic Overlays: Movie (`#Movie`), Credits (`#Staff`), Bonus (`#Bonus`)
 * ========================================================================== */
export function MovieOverlay(props: {
  movieName: string;
  language: GameLanguage;
  onFinished: () => void;
}) {
  const { movieName, language, onFinished } = props;
  const src = getMovieUrl(movieName, language);

  return (
    <div className="cinematic-overlay" role="dialog" aria-label={`视频播放 ${movieName}`}>
      <video
        src={src}
        autoPlay
        playsInline
        className="cinematic-video"
        onEnded={onFinished}
        onError={onFinished}
      />
      <button type="button" className="cinematic-skip-btn" onClick={onFinished}>
        跳过影片 SKIP ▸
      </button>
    </div>
  );
}

export function CreditsOrBonusOverlay(props: {
  mode: 'credits' | 'bonus';
  lines: readonly CreditOrBonusLine[];
  baseSpeedPxPerSec: number;
  onFinished: () => void;
}) {
  const { mode, lines, baseSpeedPxPerSec, onFinished } = props;
  const [fast, setFast] = useState(false);
  const [offsetY, setOffsetY] = useState(0);

  const totalHeight = lines.length * 46 + 720;

  useEffect(() => {
    let last = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const mult = fast ? 4 : 1;
      setOffsetY((prev) => {
        const next = prev + baseSpeedPxPerSec * mult * dt;
        if (next >= totalHeight) {
          onFinished();
          return totalHeight;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [baseSpeedPxPerSec, fast, totalHeight, onFinished]);

  return (
    <div
      className="cinematic-overlay credits-roll"
      onClick={() => {
        if (mode === 'credits') setFast((f) => !f);
      }}
    >
      <div
        className="credits-inner"
        style={{
          transform: `translateY(${680 - offsetY}px)`,
        }}
      >
        {lines.map((ln) => (
          <div
            key={ln.lineIndex}
            className={`credit-line kind-${ln.kind} ${mode === 'bonus' ? 'align-left' : ''}`}
          >
            {ln.text || '\u00A0'}
          </div>
        ))}
      </div>

      <div className="cinematic-controls" onClick={(e) => e.stopPropagation()}>
        {mode === 'credits' && (
          <button type="button" className="cinematic-skip-btn" onClick={() => setFast((f) => !f)}>
            {fast ? '4× 加速中' : '点击 4× 加速'}
          </button>
        )}
        <button type="button" className="cinematic-skip-btn" onClick={onFinished}>
          结束返回 ▸
        </button>
      </div>
    </div>
  );
}
