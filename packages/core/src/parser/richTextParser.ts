/**
 * Rich-text AST & parser matching `Message.cs` (`Mes()` & `Script()`).
 */

export type InlineColorCode = '0' | '1'; // '0' = white, '1' = red, 'e' resets to baseColor
export type RubyBracketKind = 'paren' | 'brace' | 'bracket';

export type RichTextNode =
  | {
      type: 'text';
      text: string;
      color: InlineColorCode | null;
      horror: boolean;
      emphasisDot: boolean;
      shake: boolean;
    }
  | {
      type: 'ruby';
      baseText: string;
      rubyText: string;
      bracketKind: RubyBracketKind;
      color: InlineColorCode | null;
      horror: boolean;
      shake: boolean;
    }
  | {
      type: 'newline';
    }
  | {
      type: 'wait';
      units: number;
      frames: number;
    }
  | {
      type: 'speed';
      speed: number | 'reset';
    };

export interface RichTextWarning {
  kind: 'malformed_dot' | 'unknown_inline_tag' | 'truncated_inline_tag';
  raw: string;
  position: number;
}

export interface ParsedRichText {
  nodes: RichTextNode[];
  plainText: string;
  warnings: RichTextWarning[];
}

export interface RichTextParseOptions {
  language?: 'ja' | 'en';
  recoverDirtyDot?: boolean;
}

const DOT_SKIP_PUNCTUATION = new Set([
  '。',
  '、',
  '？',
  '！',
  '…',
  '（',
  '）',
  '「',
  '」',
  '『',
  '』',
  ' ',
  '\u3000',
]);

const HORROR_KEEP_BRACKETS = new Set(['(', ')', '{', '}', '[', ']']);

/**
 * Port of `StrList.changeENText` for English smart quotes.
 */
export function applyEnglishSmartQuotes(input: string): string {
  let text = input;
  // Convert paired single quotes when bounded like StrList.changeENText, remaining "'" -> "’"
  text = text.replace(/(^|@n|"| |"%...| %...)'([^']*)'(?=@n|"|,|\.| |%...@n|%..."|%... |%...\.|$)/g, '$1‘$2’');
  text = text.replace(/'/g, '’');
  // Convert paired double quotes to curly quotes, remaining '"' -> '”'
  text = text.replace(/"([^"]*)"/g, '“$1”');
  text = text.replace(/"/g, '”');
  return text;
}

function normalizeDotTags(raw: string, recoverDirtyDot: boolean, warnings: RichTextWarning[]): string {
  // 1. Standard C# regex: (%dot\()(.+?)(\)) -> %dts...%dte
  let out = raw.replace(/%dot\((.+?)\)/g, '%dts$1%dte');

  if (!recoverDirtyDot || !out.includes('%dot')) {
    return out;
  }

  // 2. Recover known Chinese localization typos:
  // Case A: `%dot(text）` (full-width closing paren)
  out = out.replace(/%dot\(([^)\n）]+)）/g, (match, inner: string, offset: number) => {
    warnings.push({ kind: 'malformed_dot', raw: match, position: offset });
    return `%dts${inner}%dte`;
  });

  // Case B: `%dot彻底(风化的木制鸟居)` -> `%dot` before prefix + `(inner)`
  out = out.replace(/%dot([^()\n）]+)\(([^()\n）]+)\)/g, (match, prefix: string, inner: string, offset: number) => {
    warnings.push({ kind: 'malformed_dot', raw: match, position: offset });
    return `%dts${prefix}${inner}%dte`;
  });

  // Case C: `%dot既然无法通过科学证明)` -> missing opening `(`
  out = out.replace(/%dot([^()\n）]+)\)/g, (match, inner: string, offset: number) => {
    warnings.push({ kind: 'malformed_dot', raw: match, position: offset });
    return `%dts${inner}%dte`;
  });

  // Case D: `%dot(你这恶究竟能贯彻至何时` -> missing closing `)` before end of line
  out = out.replace(/%dot\(([^()\n）]+)$/gm, (match, inner: string, offset: number) => {
    warnings.push({ kind: 'malformed_dot', raw: match, position: offset });
    return `%dts${inner}%dte`;
  });

  return out;
}

export function parseRichText(rawMessage: string, options: RichTextParseOptions = {}): ParsedRichText {
  const lang = options.language ?? 'ja';
  const recoverDirtyDot = options.recoverDirtyDot ?? true;
  const warnings: RichTextWarning[] = [];

  let message = rawMessage;
  if (lang === 'en') {
    message = applyEnglishSmartQuotes(message);
  }
  message = normalizeDotTags(message, recoverDirtyDot, warnings);
  message = message.replace(/@s/g, lang === 'en' ? ' ' : '\u3000');

  const lines = message.split('@n');
  const nodes: RichTextNode[] = [];
  const plainLines: string[] = [];

  let color: InlineColorCode | null = null;
  let horror = false;
  let dot = false;
  let shake = false;
  let inRuby = false;
  let yomiMode: 0 | 1 | 2 | 3 = 0;
  let rubyBase = '';
  let rubyYomi = '';
  let rubyBracketKind: RubyBracketKind = 'brace';

  const appendTextChar = (ch: string) => {
    const effectiveDot = dot && !DOT_SKIP_PUNCTUATION.has(ch);
    const prev = nodes[nodes.length - 1];
    if (
      prev &&
      prev.type === 'text' &&
      prev.color === color &&
      prev.horror === horror &&
      prev.emphasisDot === effectiveDot &&
      prev.shake === shake
    ) {
      prev.text += ch;
    } else {
      nodes.push({
        type: 'text',
        text: ch,
        color,
        horror,
        emphasisDot: effectiveDot,
        shake,
      });
    }
  };

  const flushRuby = () => {
    if (!inRuby) return;
    if (rubyBase.length > 0 || rubyYomi.length > 0) {
      nodes.push({
        type: 'ruby',
        baseText: rubyBase,
        rubyText: rubyYomi,
        bracketKind: rubyBracketKind,
        color,
        horror,
        shake,
      });
    }
    inRuby = false;
    yomiMode = 0;
    rubyBase = '';
    rubyYomi = '';
    rubyBracketKind = 'brace';
  };

  const applyInlineCommand = (body: string, arg: string, rawTag: string, pos: number) => {
    switch (body) {
      case 'ho':
        if (arg === 's') horror = true;
        else if (arg === 'e') horror = false;
        else warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
        break;
      case 'co':
        if (arg === '0' || arg === '1') color = arg;
        else if (arg === 'e') color = null;
        else warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
        break;
      case 'wt': {
        const units = Number.parseInt(arg, 10);
        if (!Number.isNaN(units)) {
          nodes.push({ type: 'wait', units, frames: units * 30 });
        } else {
          warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
        }
        break;
      }
      case 'sp':
        if (arg === 'e') {
          nodes.push({ type: 'speed', speed: 'reset' });
        } else {
          const sp = Number.parseInt(arg, 10);
          if (!Number.isNaN(sp)) {
            nodes.push({ type: 'speed', speed: sp });
          } else {
            warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
          }
        }
        break;
      case 'qu':
        if (arg === 'e' || arg === '0') {
          shake = false;
        } else {
          const q = Number.parseInt(arg, 10);
          if (!Number.isNaN(q)) shake = q !== 0;
          else warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
        }
        break;
      case 'dt':
        if (arg === 's') dot = true;
        else if (arg === 'e') dot = false;
        else warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
        break;
      case 'rb':
        if (arg === 's') {
          flushRuby();
          inRuby = true;
          yomiMode = 0;
          rubyBase = '';
          rubyYomi = '';
          rubyBracketKind = 'brace';
        } else if (arg === 'e') {
          flushRuby();
        } else {
          warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
        }
        break;
      default:
        warnings.push({ kind: 'unknown_inline_tag', raw: rawTag, position: pos });
        break;
    }
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    let line = lines[lineIdx];
    if (line.length === 0 && lines.length > 1 && lineIdx < lines.length - 1) {
      line = '\u3000';
    }
    let plainLine = '';

    for (let j = 0; j < line.length; j++) {
      const ch = line[j];
      if (ch === '%') {
        if (j + 3 < line.length) {
          const body = line.slice(j + 1, j + 3);
          const arg = line[j + 3];
          applyInlineCommand(body, arg, line.slice(j, j + 4), j);
          j += 3;
          continue;
        } else {
          warnings.push({ kind: 'truncated_inline_tag', raw: line.slice(j), position: j });
        }
      }

      if (inRuby && (ch === '(' || ch === '{' || ch === '[')) {
        if (ch === '(') {
          yomiMode = 1;
          rubyBracketKind = 'paren';
        } else if (ch === '{') {
          yomiMode = 2;
          rubyBracketKind = 'brace';
        } else {
          yomiMode = 3;
          rubyBracketKind = 'bracket';
        }
        continue;
      }

      if (
        inRuby &&
        ((ch === ')' && yomiMode === 1) || (ch === '}' && yomiMode === 2) || (ch === ']' && yomiMode === 3))
      ) {
        yomiMode = 0;
        continue;
      }

      if (yomiMode >= 1) {
        rubyYomi += ch;
        continue;
      }

      plainLine += ch;
      if (inRuby) {
        rubyBase += ch;
      } else {
        appendTextChar(ch);
      }
    }

    flushRuby();
    plainLines.push(plainLine);
    if (lineIdx < lines.length - 1) {
      nodes.push({ type: 'newline' });
    }
  }

  return {
    nodes,
    plainText: plainLines.join('\n'),
    warnings,
  };
}

/**
 * Format rich text plain string with optional horror censoring (`GlobalFlag[70]` in `Message.cs`).
 */
export function renderCensoredCharacter(ch: string, isHorrorSpan: boolean, horrorCensorEnabled: boolean): string {
  if (isHorrorSpan && horrorCensorEnabled && !HORROR_KEEP_BRACKETS.has(ch)) {
    return '×';
  }
  return ch;
}
