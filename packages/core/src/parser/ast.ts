/**
 * Exhaustive command names across all Raging Loop scenario scripts (58 scenario commands)
 * plus internal engine replay commands used in `MainScene.Load()` / `DoChapterSkip()`.
 */

export const SCENARIO_COMMAND_NAMES = [
  // A. Labels, Jumps & Choices (11)
  'L',
  'data',
  'Jump',
  'JumpF',
  'JumpC',
  'Ret',
  'Select',
  'SelectLimited',
  'End',
  'Staff',
  'Save',
  // B. Flags & Conditionals (9 + Else/EndIf = 11 -> total 58 across A..E)
  'FlagCON',
  'FlagCOFF',
  'FlagSON',
  'FlagSOFF',
  'CmpC',
  'CmpS',
  'CmpP',
  'If',
  'Else',
  'EndIf',
  // C. Dialogue & Message Window (6)
  'MesName',
  'MesSta',
  'MesEnd',
  'MesWin',
  'MesType',
  'MesColor',
  // D. Backgrounds, Busts, Faces, Items & Stage Motion (17)
  'BgColor',
  'ImgBack',
  'ImgBackOff',
  'WipeOut',
  'WipeIn',
  'ImgBustAdv',
  'ImgBustOffAdv',
  'ImgBustXY',
  'ImgScale',
  'ImgAlpha',
  'ImgFaceAdv',
  'ImgItem',
  'ImgAnim',
  'MoveTo',
  'SpriteStudioOn',
  'SpriteStudioOff',
  'Quake',
  'QuakeStart',
  'QuakeStop',
  // E. Audio, Video, Wait & System (13 -> 11 + 10 + 6 + 19 + 12 = 58!)
  'Bgm',
  'BgmStop',
  'BgmOut',
  'BgmIn',
  'Se',
  'SoundEffect',
  'Movie',
  'Wait',
  'Vib',
  'Trophy',
  'Bonus',
  'Analytics',
] as const;

export const INTERNAL_COMMAND_NAMES = [
  'ImgBust',
  'ImgBustOff',
  'FlagMesAuto',
  'FadeTo',
  'RotateTo',
  'LayerTo',
  'ImgFace',
  'Flash',
] as const;

export type ScenarioCommandName = (typeof SCENARIO_COMMAND_NAMES)[number];
export type InternalCommandName = (typeof INTERNAL_COMMAND_NAMES)[number];
export type KnownCommandName = ScenarioCommandName | InternalCommandName;

export const KNOWN_COMMAND_SET: ReadonlySet<string> = new Set<string>([
  ...SCENARIO_COMMAND_NAMES,
  ...INTERNAL_COMMAND_NAMES,
]);

export type CompareOperator = '==' | '>=' | '<=';

export interface LimitedChoiceSpec {
  text: string;
  conditionRaw: string;
}

export type TypedCommandPayload =
  | { kind: 'L'; label: string }
  | { kind: 'data'; date: string }
  | { kind: 'Jump'; label: string }
  | { kind: 'JumpF'; scriptName: string; label: string }
  | { kind: 'JumpC'; value: number; label: string }
  | { kind: 'Ret'; code: number }
  | { kind: 'Select'; count: number; options: string[] }
  | { kind: 'SelectLimited'; count: number; choices: LimitedChoiceSpec[] }
  | { kind: 'End' }
  | { kind: 'Staff' }
  | { kind: 'Save' }
  | { kind: 'FlagCON'; flagId: number }
  | { kind: 'FlagCOFF'; flagId: number }
  | { kind: 'FlagSON'; flagId: number }
  | { kind: 'FlagSOFF'; flagId: number }
  | { kind: 'CmpC'; flagId: number }
  | { kind: 'CmpS'; flagId: number }
  | { kind: 'CmpP' }
  | { kind: 'If'; operator: CompareOperator; value: number }
  | { kind: 'Else' }
  | { kind: 'EndIf' }
  | { kind: 'MesName'; speaker: string; colorIndex: number }
  | { kind: 'MesSta'; voiceId: string | null; charaChannel: string | null }
  | { kind: 'MesEnd' }
  | { kind: 'MesWin'; windowStyle: number }
  | { kind: 'MesType'; messageType: number }
  | { kind: 'MesColor'; colorIndex: number }
  | { kind: 'BgColor'; r: number; g: number; b: number }
  | { kind: 'ImgBack'; bgId: number }
  | { kind: 'ImgBackOff' }
  | { kind: 'WipeOut'; colorType: number; duration: number }
  | { kind: 'WipeIn'; colorType: number; duration: number }
  | {
      kind: 'ImgBustAdv';
      slot: number;
      charId: number;
      x: number;
      y: number;
      fade: number;
      direction: number;
      time: number;
    }
  | { kind: 'ImgBustOffAdv'; slot: number; fade: number; direction: number; time: number }
  | { kind: 'ImgBustXY'; slot: number; charId: number; x: number; y: number; rotation: number }
  | { kind: 'ImgBust'; slot: number; charId: number; x: number; rotation: number }
  | { kind: 'ImgBustOff'; slot: number }
  | { kind: 'ImgScale'; slot: number; scalePercent: number }
  | { kind: 'ImgAlpha'; slot: number; alphaPercent: number }
  | {
      kind: 'ImgFaceAdv';
      slot: number;
      brow: number;
      eye: number;
      mouth: number;
      faceColor: number;
      shutEye: number;
    }
  | { kind: 'ImgItem'; slot: number; itemSlot: number; visible: number }
  | { kind: 'ImgAnim'; slot: number; animType: number; vector: number; speed: number; velocity: number }
  | { kind: 'MoveTo'; slot: number; duration: number; x: number; y: number }
  | { kind: 'FadeTo'; slot: number; duration: number; x: number; alpha: number }
  | { kind: 'RotateTo'; slot: number; duration: number; x: number; angleY: number }
  | { kind: 'LayerTo'; slot: number; zOrder: number }
  | { kind: 'SpriteStudioOn'; slot: number; ssId: number }
  | { kind: 'SpriteStudioOff'; slot: number }
  | { kind: 'Quake'; intensity: number }
  | { kind: 'QuakeStart'; intensity: number }
  | { kind: 'QuakeStop' }
  | { kind: 'Bgm'; bgmId: number | null }
  | { kind: 'BgmStop' }
  | { kind: 'BgmOut'; duration: number }
  | { kind: 'BgmIn'; duration: number }
  | { kind: 'Se'; seId: number }
  | { kind: 'SoundEffect'; target: string; effectGroup: number }
  | { kind: 'Movie'; movieName: string }
  | { kind: 'Wait'; duration: number }
  | { kind: 'Vib' }
  | { kind: 'Trophy'; trophyId: number }
  | { kind: 'Bonus'; bonusScript: string; speed: number; voiceId: string; charaChannel: string }
  | { kind: 'Analytics'; args: string[] }
  | { kind: 'FlagMesAuto'; enabled: boolean }
  | { kind: 'ImgFace'; args: string[] }
  | { kind: 'Flash'; args: string[] };

export interface CommandLineNode {
  type: 'command';
  lineIndex: number;
  raw: string;
  name: KnownCommandName;
  rawParams: string[];
  payload: TypedCommandPayload;
  trailingText?: string;
}

export interface TextLineNode {
  type: 'text';
  lineIndex: number;
  raw: string;
}

export type ScenarioLineNode = CommandLineNode | TextLineNode;

export interface DialogueBlockNode {
  type: 'dialogue';
  startLineIndex: number;
  endLineIndex: number;
  voiceId: string | null;
  charaChannel: string | null;
  rawText: string;
  textLineIndices: number[];
}

export type ScenarioBlockNode =
  | { type: 'command'; command: CommandLineNode }
  | DialogueBlockNode;

export interface ScenarioParseWarning {
  lineIndex: number;
  kind: 'missing_open_paren' | 'trailing_characters' | 'unclosed_dialogue';
  raw: string;
  detail: string;
}

export interface ParsedScenarioScript {
  scriptName: string;
  lines: ScenarioLineNode[];
  blocks: ScenarioBlockNode[];
  labels: Map<string, number>;
  labelOrder: Array<{ label: string; lineIndex: number }>;
  warnings: ScenarioParseWarning[];
}
