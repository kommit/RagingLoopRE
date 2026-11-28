import {
  KNOWN_COMMAND_SET,
  type CommandLineNode,
  type CompareOperator,
  type DialogueBlockNode,
  type KnownCommandName,
  type LimitedChoiceSpec,
  type ParsedScenarioScript,
  type ScenarioBlockNode,
  type ScenarioLineNode,
  type ScenarioParseWarning,
  type TypedCommandPayload,
} from './ast.js';

export function splitCrLfLines(rawContent: string): string[] {
  const hasCrLf = rawContent.includes('\r\n');
  const rawLines = hasCrLf ? rawContent.split('\r\n') : rawContent.split('\n');
  return rawLines.map((line) => line.replace(/\r+$/g, ''));
}

function parseIntStrict(raw: string, commandName: string, lineIndex: number): number {
  const trimmed = raw.trim();
  const parsed = Number.parseInt(trimmed, 10);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid integer parameter "${raw}" in #${commandName} at line ${lineIndex + 1}`);
  }
  return parsed;
}

function parseIntOptional(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function normalizeCompareOperator(raw: string, lineIndex: number): CompareOperator {
  if (raw === '0' || raw === '==') return '==';
  if (raw === '1' || raw === '>=') return '>=';
  if (raw === '2' || raw === '<=') return '<=';
  throw new Error(`Unknown #If operator "${raw}" at line ${lineIndex + 1}`);
}

function buildCommandPayload(
  name: KnownCommandName,
  params: string[],
  lineIndex: number,
): TypedCommandPayload {
  switch (name) {
    case 'L':
      return { kind: 'L', label: params[0] ?? '' };
    case 'data':
      return { kind: 'data', date: (params[0] ?? '').trim() };
    case 'Jump':
      return { kind: 'Jump', label: params[0] ?? '' };
    case 'JumpF':
      return { kind: 'JumpF', scriptName: params[0] ?? '', label: params[1] ?? '' };
    case 'JumpC':
      return {
        kind: 'JumpC',
        value: parseIntStrict(params[0] ?? '', name, lineIndex),
        label: params[1] ?? '',
      };
    case 'Ret':
      return { kind: 'Ret', code: parseIntOptional(params[0], 0) };
    case 'Select': {
      const count = parseIntStrict(params[0] ?? '', name, lineIndex);
      const options = params.slice(1, 1 + count);
      return { kind: 'Select', count, options };
    }
    case 'SelectLimited': {
      const count = parseIntStrict(params[0] ?? '', name, lineIndex);
      const choices: LimitedChoiceSpec[] = [];
      for (let i = 0; i < count; i++) {
        choices.push({
          text: params[1 + i * 2] ?? '',
          conditionRaw: params[1 + i * 2 + 1] ?? '-1',
        });
      }
      return { kind: 'SelectLimited', count, choices };
    }
    case 'End':
      return { kind: 'End' };
    case 'Staff':
      return { kind: 'Staff' };
    case 'Save':
      return { kind: 'Save' };
    case 'FlagCON':
      return { kind: 'FlagCON', flagId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'FlagCOFF':
      return { kind: 'FlagCOFF', flagId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'FlagSON':
      return { kind: 'FlagSON', flagId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'FlagSOFF':
      return { kind: 'FlagSOFF', flagId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'CmpC':
      return { kind: 'CmpC', flagId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'CmpS':
      return { kind: 'CmpS', flagId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'CmpP':
      return { kind: 'CmpP' };
    case 'If':
      return {
        kind: 'If',
        operator: normalizeCompareOperator(params[0] ?? '', lineIndex),
        value: parseIntStrict(params[1] ?? '', name, lineIndex),
      };
    case 'Else':
      return { kind: 'Else' };
    case 'EndIf':
      return { kind: 'EndIf' };
    case 'MesName':
      return {
        kind: 'MesName',
        speaker: params[0] ?? '',
        colorIndex: params.length >= 2 ? parseIntOptional(params[1], 0) : 0,
      };
    case 'MesSta':
      if (params.length >= 2 && params[0] !== '') {
        return {
          kind: 'MesSta',
          voiceId: params[0],
          charaChannel: params[1] ?? '18',
        };
      }
      return { kind: 'MesSta', voiceId: null, charaChannel: null };
    case 'MesEnd':
      return { kind: 'MesEnd' };
    case 'MesWin':
      return { kind: 'MesWin', windowStyle: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'MesType':
      return { kind: 'MesType', messageType: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'MesColor':
      return { kind: 'MesColor', colorIndex: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'BgColor':
      return {
        kind: 'BgColor',
        r: parseIntStrict(params[0] ?? '', name, lineIndex),
        g: parseIntStrict(params[1] ?? '', name, lineIndex),
        b: parseIntStrict(params[2] ?? '', name, lineIndex),
      };
    case 'ImgBack':
      return { kind: 'ImgBack', bgId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'ImgBackOff':
      return { kind: 'ImgBackOff' };
    case 'WipeOut':
      return {
        kind: 'WipeOut',
        colorType: parseIntStrict(params[0] ?? '', name, lineIndex),
        duration: parseIntOptional(params[1], 10),
      };
    case 'WipeIn':
      return {
        kind: 'WipeIn',
        colorType: parseIntStrict(params[0] ?? '', name, lineIndex),
        duration: parseIntOptional(params[1], 10),
      };
    case 'ImgBustAdv':
      return {
        kind: 'ImgBustAdv',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        charId: parseIntStrict(params[1] ?? '', name, lineIndex),
        x: parseIntStrict(params[2] ?? '', name, lineIndex),
        y: parseIntStrict(params[3] ?? '', name, lineIndex),
        fade: parseIntStrict(params[4] ?? '', name, lineIndex),
        direction: parseIntStrict(params[5] ?? '', name, lineIndex),
        time: parseIntStrict(params[6] ?? '', name, lineIndex),
      };
    case 'ImgBustOffAdv':
      return {
        kind: 'ImgBustOffAdv',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        fade: parseIntStrict(params[1] ?? '', name, lineIndex),
        direction: parseIntStrict(params[2] ?? '', name, lineIndex),
        time: parseIntStrict(params[3] ?? '', name, lineIndex),
      };
    case 'ImgBustXY':
      return {
        kind: 'ImgBustXY',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        charId: parseIntStrict(params[1] ?? '', name, lineIndex),
        x: parseIntStrict(params[2] ?? '', name, lineIndex),
        y: parseIntStrict(params[3] ?? '', name, lineIndex),
        rotation: parseIntStrict(params[4] ?? '', name, lineIndex),
      };
    case 'ImgBust':
      return {
        kind: 'ImgBust',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        charId: parseIntStrict(params[1] ?? '', name, lineIndex),
        x: parseIntStrict(params[2] ?? '', name, lineIndex),
        rotation: parseIntStrict(params[3] ?? '', name, lineIndex),
      };
    case 'ImgBustOff':
      return { kind: 'ImgBustOff', slot: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'ImgScale':
      return {
        kind: 'ImgScale',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        scalePercent: parseIntStrict(params[1] ?? '', name, lineIndex),
      };
    case 'ImgAlpha':
      return {
        kind: 'ImgAlpha',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        alphaPercent: parseIntStrict(params[1] ?? '', name, lineIndex),
      };
    case 'ImgFaceAdv':
      return {
        kind: 'ImgFaceAdv',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        brow: parseIntStrict(params[1] ?? '', name, lineIndex),
        eye: parseIntStrict(params[2] ?? '', name, lineIndex),
        mouth: parseIntStrict(params[3] ?? '', name, lineIndex),
        faceColor: parseIntStrict(params[4] ?? '', name, lineIndex),
        shutEye: parseIntStrict(params[5] ?? '', name, lineIndex),
      };
    case 'ImgItem':
      return {
        kind: 'ImgItem',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        itemSlot: parseIntStrict(params[1] ?? '', name, lineIndex),
        visible: parseIntStrict(params[2] ?? '', name, lineIndex),
      };
    case 'ImgAnim':
      return {
        kind: 'ImgAnim',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        animType: parseIntStrict(params[1] ?? '', name, lineIndex),
        vector: parseIntStrict(params[2] ?? '', name, lineIndex),
        speed: parseIntStrict(params[3] ?? '', name, lineIndex),
        velocity: parseIntStrict(params[4] ?? '', name, lineIndex),
      };
    case 'MoveTo':
      return {
        kind: 'MoveTo',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        duration: parseIntStrict(params[1] ?? '', name, lineIndex),
        x: parseIntStrict(params[2] ?? '', name, lineIndex),
        y: parseIntStrict(params[3] ?? '', name, lineIndex),
      };
    case 'FadeTo':
      return {
        kind: 'FadeTo',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        duration: parseIntStrict(params[1] ?? '', name, lineIndex),
        x: parseIntStrict(params[2] ?? '', name, lineIndex),
        alpha: parseIntStrict(params[3] ?? '', name, lineIndex),
      };
    case 'RotateTo':
      return {
        kind: 'RotateTo',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        duration: parseIntStrict(params[1] ?? '', name, lineIndex),
        x: parseIntStrict(params[2] ?? '', name, lineIndex),
        angleY: parseIntStrict(params[3] ?? '', name, lineIndex),
      };
    case 'LayerTo':
      return {
        kind: 'LayerTo',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        zOrder: parseIntStrict(params[1] ?? '', name, lineIndex),
      };
    case 'SpriteStudioOn':
      return {
        kind: 'SpriteStudioOn',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
        ssId: parseIntStrict(params[1] ?? '', name, lineIndex),
      };
    case 'SpriteStudioOff':
      return {
        kind: 'SpriteStudioOff',
        slot: parseIntStrict(params[0] ?? '', name, lineIndex),
      };
    case 'Quake':
      return { kind: 'Quake', intensity: parseIntOptional(params[0], 0) };
    case 'QuakeStart':
      return { kind: 'QuakeStart', intensity: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'QuakeStop':
      return { kind: 'QuakeStop' };
    case 'Bgm':
      return {
        kind: 'Bgm',
        bgmId: params[0] !== undefined && params[0].trim() !== '' ? parseIntStrict(params[0], name, lineIndex) : null,
      };
    case 'BgmStop':
      return { kind: 'BgmStop' };
    case 'BgmOut':
      return { kind: 'BgmOut', duration: parseIntOptional(params[0], 20) };
    case 'BgmIn':
      return { kind: 'BgmIn', duration: parseIntOptional(params[0], 20) };
    case 'Se':
      return { kind: 'Se', seId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'SoundEffect':
      return {
        kind: 'SoundEffect',
        target: params[0] ?? '',
        effectGroup: parseIntStrict(params[1] ?? '', name, lineIndex),
      };
    case 'Movie':
      return { kind: 'Movie', movieName: (params[0] ?? '').trim() };
    case 'Wait':
      return { kind: 'Wait', duration: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'Vib':
      return { kind: 'Vib' };
    case 'Trophy':
      return { kind: 'Trophy', trophyId: parseIntStrict(params[0] ?? '', name, lineIndex) };
    case 'Bonus':
      return {
        kind: 'Bonus',
        bonusScript: params[0] ?? '',
        speed: parseIntOptional(params[1], 50),
        voiceId: params[2] ?? '',
        charaChannel: params[3] ?? '0',
      };
    case 'Analytics':
      return { kind: 'Analytics', args: params };
    case 'FlagMesAuto':
      return { kind: 'FlagMesAuto', enabled: params[0] === '1' };
    case 'ImgFace':
      return { kind: 'ImgFace', args: params };
    case 'Flash':
      return { kind: 'Flash', args: params };
  }
}

/**
 * Parse a single `#` command line using C# `MainScene.Program` rules (`IndexOf('(')` .. `LastIndexOf(')')`)
 * plus deterministic recovery for missing opening parenthesis (e.g. `#MesName房石@s阳明)`).
 */
export function parseCommandLine(
  rawLine: string,
  lineIndex: number,
  warnings?: ScenarioParseWarning[],
): CommandLineNode {
  const afterHash = rawLine.slice(1);
  const openIdx = afterHash.indexOf('(');
  const closeIdx = afterHash.lastIndexOf(')');

  let cmdNameRaw: string;
  let paramStr: string;
  let trailing = '';

  if (openIdx >= 0 && closeIdx > openIdx) {
    cmdNameRaw = afterHash.slice(0, openIdx).trim();
    paramStr = afterHash.slice(openIdx + 1, closeIdx);
    const tail = afterHash.slice(closeIdx + 1).trim();
    if (tail.length > 0) {
      trailing = tail;
      warnings?.push({
        lineIndex,
        kind: 'trailing_characters',
        raw: rawLine,
        detail: `Ignored trailing text "${tail}" after ')'`,
      });
    }
  } else if (openIdx < 0 && closeIdx > 0) {
    // Recover missing '(' such as `#MesName房石@s阳明)` by matching longest known command prefix
    let matchedName: string | null = null;
    for (const candidate of KNOWN_COMMAND_SET) {
      if (afterHash.startsWith(candidate)) {
        if (!matchedName || candidate.length > matchedName.length) {
          matchedName = candidate;
        }
      }
    }
    if (!matchedName) {
      throw new Error(`Malformed command without '(' at line ${lineIndex + 1}: ${rawLine}`);
    }
    cmdNameRaw = matchedName;
    paramStr = afterHash.slice(matchedName.length, closeIdx);
    const tail = afterHash.slice(closeIdx + 1).trim();
    if (tail.length > 0) {
      trailing = tail;
    }
    warnings?.push({
      lineIndex,
      kind: 'missing_open_paren',
      raw: rawLine,
      detail: `Recovered missing '(' for #${cmdNameRaw}(${paramStr})`,
    });
  } else {
    throw new Error(`Malformed '#' command syntax at line ${lineIndex + 1}: ${rawLine}`);
  }

  if (!KNOWN_COMMAND_SET.has(cmdNameRaw)) {
    throw new Error(`Unknown scenario command "#${cmdNameRaw}" at line ${lineIndex + 1}: ${rawLine}`);
  }

  const name = cmdNameRaw as KnownCommandName;
  // Match C# `text2.Split(',')` behavior: `"" -> [""]`, but for 0-arg commands normalize empty `[""]` -> `[]`
  const rawParams = paramStr === '' ? [] : paramStr.split(',');
  const payload = buildCommandPayload(name, rawParams, lineIndex);

  const node: CommandLineNode = {
    type: 'command',
    lineIndex,
    raw: rawLine,
    name,
    rawParams,
    payload,
  };
  if (trailing.length > 0) {
    node.trailingText = trailing;
  }
  return node;
}

/**
 * Parse a complete scenario DSL file (`scenario*`, `extra*`, `gameover*`, `chart_unlock`, `test`).
 * Preserves 1:1 `lineIndex` alignment with raw lines (`Script.Data`) and builds structured `blocks`.
 */
export function parseScenarioScript(scriptName: string, rawContent: string): ParsedScenarioScript {
  const rawLines = splitCrLfLines(rawContent);
  const lines: ScenarioLineNode[] = [];
  const blocks: ScenarioBlockNode[] = [];
  const labels = new Map<string, number>();
  const labelOrder: Array<{ label: string; lineIndex: number }> = [];
  const warnings: ScenarioParseWarning[] = [];

  let activeDialogue: {
    startLineIndex: number;
    voiceId: string | null;
    charaChannel: string | null;
    textLines: string[];
    textLineIndices: number[];
  } | null = null;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i];
    if (rawLine.startsWith('#')) {
      const cmdNode = parseCommandLine(rawLine, i, warnings);
      lines.push(cmdNode);

      if (cmdNode.payload.kind === 'L') {
        labels.set(cmdNode.payload.label, i);
        labelOrder.push({ label: cmdNode.payload.label, lineIndex: i });
      }

      if (cmdNode.payload.kind === 'MesSta') {
        if (activeDialogue) {
          warnings.push({
            lineIndex: activeDialogue.startLineIndex,
            kind: 'unclosed_dialogue',
            raw: rawLines[activeDialogue.startLineIndex],
            detail: 'Nested #MesSta encountered before #MesEnd',
          });
        }
        activeDialogue = {
          startLineIndex: i,
          voiceId: cmdNode.payload.voiceId,
          charaChannel: cmdNode.payload.charaChannel,
          textLines: [],
          textLineIndices: [],
        };
      } else if (cmdNode.payload.kind === 'MesEnd') {
        if (activeDialogue) {
          // Match MainScene.Operate: each text line had `sb.Append(str); sb.Append("@n");`
          // Note: trailing `@n` is preserved or joined by `@n`
          const dialogueBlock: DialogueBlockNode = {
            type: 'dialogue',
            startLineIndex: activeDialogue.startLineIndex,
            endLineIndex: i,
            voiceId: activeDialogue.voiceId,
            charaChannel: activeDialogue.charaChannel,
            rawText: activeDialogue.textLines.join('@n'),
            textLineIndices: activeDialogue.textLineIndices,
          };
          blocks.push(dialogueBlock);
          activeDialogue = null;
        } else {
          blocks.push({ type: 'command', command: cmdNode });
        }
      } else {
        blocks.push({ type: 'command', command: cmdNode });
      }
    } else {
      const textNode: ScenarioLineNode = {
        type: 'text',
        lineIndex: i,
        raw: rawLine,
      };
      lines.push(textNode);
      if (activeDialogue) {
        activeDialogue.textLines.push(rawLine);
        activeDialogue.textLineIndices.push(i);
      }
    }
  }

  if (activeDialogue) {
    warnings.push({
      lineIndex: activeDialogue.startLineIndex,
      kind: 'unclosed_dialogue',
      raw: rawLines[activeDialogue.startLineIndex],
      detail: 'Reached EOF before #MesEnd',
    });
  }

  return {
    scriptName,
    lines,
    blocks,
    labels,
    labelOrder,
    warnings,
  };
}
