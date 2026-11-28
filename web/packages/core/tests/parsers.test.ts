import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  SCENARIO_COMMAND_NAMES,
  parseCommandLine,
  parseGameTextAsset,
  parseKeylist,
  parseRichText,
  parseScenarioScript,
  renderCensoredCharacter,
  type ScenarioParseWarning,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXTRACTED_SCRIPTS_DIR = path.resolve(__dirname, '../../../assets_extracted/scripts');

describe('@ragingloop/core parsers — unit tests', () => {
  it('recovers all 4 known dirty command syntax forms without throwing', () => {
    const warnings: ScenarioParseWarning[] = [];

    const missingParen = parseCommandLine('#MesName房石@s阳明)', 0, warnings);
    expect(missingParen.payload).toEqual({
      kind: 'MesName',
      speaker: '房石@s阳明',
      colorIndex: 0,
    });

    const trailingPeriod = parseCommandLine('#MesEnd()。', 1, warnings);
    expect(trailingPeriod.payload).toEqual({ kind: 'MesEnd' });
    expect(trailingPeriod.trailingText).toBe('。');

    const trailingJp = parseCommandLine('#WipeIn(0,10)しかし。', 2, warnings);
    expect(trailingJp.payload).toEqual({ kind: 'WipeIn', colorType: 0, duration: 10 });
    expect(trailingJp.trailingText).toBe('しかし。');

    const trailingDe = parseCommandLine('#MesSta()的', 3, warnings);
    expect(trailingDe.payload).toEqual({ kind: 'MesSta', voiceId: null, charaChannel: null });
    expect(trailingDe.trailingText).toBe('的');

    expect(warnings).toHaveLength(4);
  });

  it('parses dialogue blocks, inline rich-text tags (%dot, %rbs, %hos, %co1), and dirty %dot', () => {
    const script = [
      '#L(テスト)',
      '#MesName(房石@s阳明)',
      '#MesSta(00001_01,1)',
      '「%rbs巻島{まきしま}%rbe春、%co1KEY%coeと%dot(真相)を見ろ」',
      '%hos恐怖文字%hoe',
      '#MesEnd()',
    ].join('\r\n');

    const parsed = parseScenarioScript('unit_test', script);
    expect(parsed.labels.get('テスト')).toBe(0);
    const dialogueBlocks = parsed.blocks.filter((b) => b.type === 'dialogue');
    expect(dialogueBlocks).toHaveLength(1);
    expect(dialogueBlocks[0].voiceId).toBe('00001_01');
    expect(dialogueBlocks[0].charaChannel).toBe('1');

    const rt = parseRichText(dialogueBlocks[0].rawText, { language: 'ja' });
    expect(rt.warnings).toHaveLength(0);
    expect(rt.plainText).toBe('「巻島春、KEYと真相を見ろ」\n恐怖文字');

    const rubyNode = rt.nodes.find((n) => n.type === 'ruby');
    expect(rubyNode).toEqual({
      type: 'ruby',
      baseText: '巻島',
      rubyText: 'まきしま',
      bracketKind: 'brace',
      color: null,
      horror: false,
      shake: false,
    });

    const redNode = rt.nodes.find((n) => n.type === 'text' && n.text === 'KEY');
    expect(redNode?.type === 'text' && redNode.color).toBe('1');

    const dotNode = rt.nodes.find((n) => n.type === 'text' && n.text === '真相');
    expect(dotNode?.type === 'text' && dotNode.emphasisDot).toBe(true);

    const horrorNode = rt.nodes.find((n) => n.type === 'text' && n.text === '恐怖文字');
    expect(horrorNode?.type === 'text' && horrorNode.horror).toBe(true);
    expect(renderCensoredCharacter('恐', true, true)).toBe('×');
    expect(renderCensoredCharacter('(', true, true)).toBe('(');

    // Dirty Chinese %dot recovery
    const dirtyRt = parseRichText('好想%dot(直接给大家一个痛快呀）', { language: 'ja' });
    expect(dirtyRt.warnings).toHaveLength(1);
    expect(dirtyRt.plainText).toBe('好想直接给大家一个痛快呀');
  });

  it('parses both script/keylist (comma) and script_en/keylist (%, delimiter)', () => {
    const zh = parseKeylist('1,真正的邪恶,第一行@n第二行', 'ja');
    expect(zh[0]).toEqual({
      id: 1,
      title: '真正的邪恶',
      rawBody: '第一行@n第二行',
      bodyLines: ['第一行', '第二行'],
    });

    const en = parseKeylist('1%,True Evil%,First line, with comma@nSecond line', 'en');
    expect(en[0]).toEqual({
      id: 1,
      title: 'True Evil',
      rawBody: 'First line, with comma@nSecond line',
      bodyLines: ['First line, with comma', 'Second line'],
    });
  });
});

describe('@ragingloop/core parsers — full 111 business files corpus verification', () => {
  it('parses 100% of all 111 files in script/ (41) and script_en/ (70) with 0 errors, 0 unknown commands, and 100% 58-command AST coverage', () => {
    expect(fs.existsSync(EXTRACTED_SCRIPTS_DIR)).toBe(true);

    const scriptFiles = fs
      .readdirSync(path.join(EXTRACTED_SCRIPTS_DIR, 'script'))
      .sort()
      .map((f) => `script/${f}`);
    const scriptEnFiles = fs
      .readdirSync(path.join(EXTRACTED_SCRIPTS_DIR, 'script_en'))
      .sort()
      .map((f) => `script_en/${f}`);

    expect(scriptFiles).toHaveLength(41);
    expect(scriptEnFiles).toHaveLength(70);

    const allFiles = [...scriptFiles, ...scriptEnFiles];
    expect(allFiles).toHaveLength(111);

    const seenCommands = new Set<string>();
    const assetKindCounts = new Map<string, number>();
    let totalDialogueBlocks = 0;
    let unknownInlineWarnings = 0;

    for (const vpath of allFiles) {
      const fullPath = path.join(EXTRACTED_SCRIPTS_DIR, vpath);
      const rawContent = fs.readFileSync(fullPath, 'utf-8');
      const parsed = parseGameTextAsset(vpath, rawContent);
      assetKindCounts.set(parsed.assetKind, (assetKindCounts.get(parsed.assetKind) ?? 0) + 1);

      if (parsed.assetKind === 'scenario') {
        const lang = vpath.startsWith('script_en/') ? 'en' : 'ja';
        for (const line of parsed.data.lines) {
          if (line.type === 'command') {
            seenCommands.add(line.name);
          }
        }
        for (const block of parsed.data.blocks) {
          if (block.type === 'dialogue') {
            totalDialogueBlocks++;
            const rt = parseRichText(block.rawText, { language: lang });
            for (const w of rt.warnings) {
              if (w.kind !== 'malformed_dot') {
                unknownInlineWarnings++;
              }
            }
          }
        }
      }
    }

    expect(unknownInlineWarnings).toBe(0);
    expect(totalDialogueBlocks).toBeGreaterThan(79000);

    // Every single one of the 58 scenario commands must be exercised by the corpus
    expect(SCENARIO_COMMAND_NAMES).toHaveLength(58);
    for (const cmd of SCENARIO_COMMAND_NAMES) {
      expect(seenCommands.has(cmd), `Expected command #${cmd} to be covered`).toBe(true);
    }
    expect(seenCommands.size).toBe(58);

    // Verify all auxiliary table counts across both languages
    expect(assetKindCounts.get('scenario')).toBe(34); // 17 * 2
    expect(assetKindCounts.get('resourcedef')).toBe(2);
    expect(assetKindCounts.get('sounddef')).toBe(2);
    expect(assetKindCounts.get('chart')).toBe(16); // 8 * 2
    expect(assetKindCounts.get('clist')).toBe(16); // 8 * 2
    expect(assetKindCounts.get('save_whitelist')).toBe(2);
    expect(assetKindCounts.get('keylist')).toBe(2);
    expect(assetKindCounts.get('gallery')).toBe(2);
    expect(assetKindCounts.get('arasuji')).toBe(2);
    expect(assetKindCounts.get('credit_or_bonus')).toBe(31); // 2 credits + 29 bonus
    expect(assetKindCounts.get('download')).toBe(2);
  });
});
