/**
 * Authentic Raging Loop engine constants derived from `MainScene.cs`, `SaveData.cs`,
 * `StrList.cs`, `TitleScene.cs`, `OptionScene.cs`, `EndlistScene.cs`, and `GalleryScene.cs`.
 */

export const VIRTUAL_WIDTH = 1280;
export const VIRTUAL_HEIGHT = 720;

export const STAGE_SLOT_COUNT = 10; // slots 0..9 (slot 9 renders above message window!)
export const ITEM_SLOT_COUNT = 10; // item sub-slots 0..9 (1-based index in #ImgItem)
export const BACKLOG_CAPACITY = 50;

export const SAVE_SLOT_COUNT = 22; // 1..19 manual slots, 20 auto-save, 21 system common
export const AUTO_SAVE_SLOT = 20;
export const SYSTEM_SAVE_SLOT = 21;

export const PLATFORM_CMP_P = 100; // `MainScene.CMP_P = 100`

/** Global (`C` / `SaveData.Flag`) special system flag IDs */
export const GLOBAL_FLAGS = {
  /** Keys 1..20 are stored directly at Global Flag 1..20 */
  KEY_MIN: 1,
  KEY_MAX: 20,
  /** Main ending hints 1..4: Global Flags 27..30 */
  MAIN_END_1: 27,
  MAIN_END_2: 28,
  MAIN_END_3: 29,
  MAIN_END_4: 30,
  /** Bad end hints 1..27 ("Sheep Corner"): Global Flags 31..57 (30 + 1..27) */
  BAD_END_BASE: 30,
  BAD_END_COUNT: 27,
  /** Extra all-30-endings completion flag */
  ALL_ENDINGS_COMPLETE: 57,
  /** Horror censoring ON (`true` = censor `%hos...%hoe` into `×`, `false` = show raw text) */
  HORROR_CENSOR: 70,
  /** Game Clear flag: unlocks Extra stories, Revelation Mode option, and secret chart badges */
  GAME_CLEAR: 71,
  /** Media Player / Bonus voice comments unlocked on Ending 4 */
  MEDIA_PLAYER_UNLOCK: 75,
  /** Special endings 1 & 2 on EndlistScene */
  SPECIAL_END_1: 150,
  SPECIAL_END_2: 151,
  /** Gallery CGs: Global Flags 160..232 (73 items) */
  GALLERY_MIN: 160,
  GALLERY_MAX: 232,
  /** Revelation Mode ("暴露模式" / Secret Mode) active toggle */
  SECRET_MODE: 1025,
  /** Effect reduction / cut toggle */
  EFFECT_CUT: 1027,
} as const;

/** Local (`S` / `SaveData.Slot.LocalFlag`) special flag IDs */
export const LOCAL_FLAGS = {
  /** Set to `!Common.Activate` at start of `MainScene.Operate()` */
  DEACTIVATED: 1026,
} as const;

export const START_SCRIPT = 'scenario01_start';

export const CHART_IDS = [
  'C00_01',
  'C01_01',
  'C02_01',
  'C03_01',
  'C04_01',
  'C05_01',
  'C06_01',
  'C07_01',
] as const;

export const CLIST_IDS = [
  'clist00',
  'clist01',
  'clist02',
  'clist03',
  'clist04',
  'clist05',
  'clist06',
  'clist07',
] as const;

export const EXTRA_SCRIPTS = [
  'extra01_haruchie',
  'extra02_kiyorika',
  'extra03_hisayasu',
  'extra04_chikaharu',
  'extra05_mitsuji',
] as const;

/** Speaker nameplate RGB palette from `MainScene.Operate()` (`array[0..11]`) */
export const SPEAKER_COLORS_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [255, 255, 255],
  [223, 162, 3],
  [188, 255, 71],
  [249, 225, 62],
  [169, 246, 238],
  [235, 198, 209],
  [103, 160, 177],
  [198, 178, 177],
  [191, 162, 225],
  [254, 105, 180],
  [251, 111, 92],
  [255, 0, 0],
];

/** Base dialogue text RGB palette from `MainScene.Operate()` (`array2[0..3]`) */
export const MESSAGE_BASE_COLORS_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [255, 255, 255], // 0: white
  [255, 0, 0], // 1: red
  [0, 255, 255], // 2: cyan
  [128, 128, 128], // 3: gray
];

/** Wipe transition RGB palette (`WipeIn` / `WipeOut` `colorType 0..4`) */
export const WIPE_COLORS_RGB: ReadonlyArray<readonly [number, number, number]> = [
  [0, 0, 0], // 0: black
  [255, 255, 255], // 1: white
  [255, 0, 0], // 2: red
  [0, 255, 0], // 3: green
  [0, 0, 255], // 4: blue
];

/** Localized system tables matching `StrList.cs` */
export const LOCALIZED_STRINGS = {
  ja: {
    chartEntryLabels: ['教程', '开端', '放弃唤醒记忆', '明暗', '返回惨剧前夜', '黄昏的……', '必经之路', '逃离魔窟'],
    chartTitles: ['0．导入', '1．起点', '2．浓雾', '3．黄泉', '4．潜入', '5．机知', '6．暗黑', '7．神话'],
    endHintLabels: ['エンドヒント１', 'エンドヒント２', 'エンドヒント３', 'エンドヒント４'],
    specialEndLabels: ['エンドメッセージ４', 'エンドメッセージ５'],
    badHintLabels: Array.from({ length: 27 }, (_, i) => {
      const fullWidthDigits = String(i + 1).replace(/[0-9]/g, (d) =>
        String.fromCharCode(d.charCodeAt(0) + 0xfee0),
      );
      return `バッドヒント${fullWidthDigits}`;
    }),
    chartUnlockLabel: 'チャート解放開始',
    extraTitles: ['女猎人VS棕熊', '智障VS最终BOSS', '作家VS神秘的车站', '少年少女VS地狱旅馆', '绵羊VS报告书之山'],
    extraBodies: [
      '　 女猎人VS棕熊 　@n　　（幻想/喜剧风）@n@n前往辽阔的北方大地@n挑战新「神明」的试练！@n就算面对猛兽@n也要卖蠢和吐槽的@n勇者和诈骗犯的奇妙之旅！',
      '　 智障VS最终BOSS 　@n　　（喜剧/恐怖风）@n@n神经质的医生很烦恼@n对他来说，这个结局@n反而是一个新起点@n面对形象崩坏的她@n到底要怎么做',
      '　　 作家VS神秘的车站 　@n　　　　　（恐怖风）@n@n憧憬超自然现象的女记者@n终于如愿以偿了@n──在疯狂的月光的映照下@n迷失在亵渎的领域深处的她@n会在聪明的少年的帮助下得救吗',
      '　　 少年少女VS地狱旅馆 　@n　　　　　（喜剧风）@n@n「神明」和「祭司」出于无奈@n决定在山里的旅馆留宿@n不过，这间旅馆@n是足以让那个诈骗犯尖叫的@n地狱恶作剧旅馆！！',
      '　　 绵羊VS报告书之山 　　@n　　　（纪实风）@n@n梦境和现实的分界线在哪里@n站在置身事外的角度@n重新总结事件的来龙去脉@n解开剩下的谜团',
    ],
    otherRoute: '其他路线',
    otherChapter: '其他章节',
    afterChapterSkipMes: '（跳转选项后的进度数据）',
  },
  en: {
    chartEntryLabels: [
      'Tutorial',
      'Starting Point',
      "Don't Remember",
      'Light and Darkness',
      'Night Before Tragedy',
      "Twilight's...",
      'Essential',
      'Escaping the Den',
    ],
    chartTitles: [
      '0. Introduction',
      '1. Start',
      '2. Dense Mist',
      '3. Yomi',
      '4. Infiltration',
      '5. Wit',
      '6. Darkness',
      '7. Myth',
    ],
    endHintLabels: ['エンドヒント１', 'エンドヒント２', 'エンドヒント３', 'エンドヒント４'],
    specialEndLabels: ['エンドメッセージ４', 'エンドメッセージ５'],
    badHintLabels: Array.from({ length: 27 }, (_, i) => {
      const fullWidthDigits = String(i + 1).replace(/[0-9]/g, (d) =>
        String.fromCharCode(d.charCodeAt(0) + 0xfee0),
      );
      return `バッドヒント${fullWidthDigits}`;
    }),
    chartUnlockLabel: 'チャート解放開始',
    extraTitles: [
      'Huntress VS Bear',
      'Blockhead VS Final Boss',
      'Writer VS Mystery Station',
      'Boy and Girl VS Inn from Hell',
      'Sheep VS Stack of Reports',
    ],
    extraBodies: [
      '　 Huntress Vs Bear 　@n　　　(Illusion/Comedy)@n@nThe land of the great North@nbrings with it a trial: a fight@nwith a new "god!" The@nbizarre adventure of an unfunny@nhero and swindler!',
      '　 Blockhead VS Final Boss 　@n　　(Comedy/Horror)@n@nThe high-strung doctor worries.@nTo him, the end is in fact the@nbeginning of everything.@nWhat is he to do with the rampaging@nwoman destroying his image of her?',
      "　　Writer VS Mystery Station　　@n　　　　　　　(Horror)@n@nOur intrinsic journalist eventually@nfinds a mystery she didn't ask for.@nCan the wise boy save her@nfrom the heretical land illuminated@nby the light of madness?",
      '　 Boy and Girl VS Inn from Hell 　@n　　　　　　(Comedy)@n@nA "god" and "priest" are forced to seek@nan inn for the night. But what they find@nis an annoying journey through an unfair@nhell that even a certain swindler@ncouldn\'t help complain about!',
      "　　 Sheep VS Stack of Reports@n　　 (Documentary)@n@nOne's dream is another's reality.@nAn entity viewing everything from@noutside the story aims to recap@nthe incident from another viewpoint@nand tie up loose ends.",
    ],
    otherRoute: 'Other Routes',
    otherChapter: 'Other Chapters',
    afterChapterSkipMes: '(Data after skipping a choice.)',
  },
} as const;
