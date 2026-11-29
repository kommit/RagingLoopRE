import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chart, core, dialogueText, extracted, loadScript, local, read, scenarioNames } from './corpus.mjs';
import { frontendRows } from './frontend.mjs';

const codeDir = fileURLToPath(new URL('../', import.meta.url));
const streaming = path.join(extracted, 'streaming');
const fontOnly = process.argv.includes('--font-only');
const destination = path.join(local, fontOnly ? 'full/font14' : 'full/graphics');
fs.mkdirSync(path.dirname(destination), { recursive: true });
const work = fs.mkdtempSync(path.join(local, 'full-graphics-'));

function files(dir, base = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = base + entry.name;
    return entry.isDirectory() ? files(path.join(dir, entry.name), relative + '/') : [relative];
  });
}
const byPath = new Map(files(streaming).filter((name) => /\.(png|jpg|jpeg)$/i.test(name)).sort()
  .map((name, index) => [name, 'p' + index]));
const byLower = new Map();
for (const [name, id] of byPath) {
  assert(!byLower.has(name.toLowerCase()), 'Ambiguous image path: ' + name);
  byLower.set(name.toLowerCase(), id);
}
const resolve = (asset) => core.getStreamingImageCandidates(asset, 'ja').map((candidate) =>
  byLower.get(candidate.toLowerCase())).find(Boolean);

const registry = core.parseResourceDef(read('resourcedef'));
const spriteEffects = [...registry.spriteStudios].map(([id, asset]) => {
  const desc = core.describeSpriteStudioAsset(id, asset);
  const tile = desc.fallbackUiImage ? resolve(desc.fallbackUiImage) : '-';
  assert(desc.effectKind !== 'unknown' && tile, 'Missing stage effect ' + asset);
  return [id, desc.effectKind, desc.variant, tile].join('\t');
});
const missing = [];
const aliases = [];
const backgrounds = new Set();
const availableBackgrounds = new Set();
for (const [id, asset] of registry.backgrounds) {
  const key = resolve(asset);
  if (!key) {
    missing.push({ role: 'background', id, asset });
    continue;
  }
  backgrounds.add(key);
  availableBackgrounds.add(id);
  aliases.push(['b' + id, key]);
}
const partSets = [
  ['body', new Map([...registry.characters].map(([id, asset]) => [id, [asset]]))],
  ['brow', registry.brows], ['eye', registry.eyes], ['mouth', registry.mouths],
  ['color', registry.colors], ['item', registry.items],
];
const parts = [];
const bodies = new Set();
for (const [role, entries] of partSets) {
  for (const [id, assets] of entries) {
    for (const [index, asset] of assets.entries()) {
      if (!asset) continue;
      const key = resolve(asset);
      if (!key) {
        missing.push({ role, id, index, asset });
        continue;
      }
      if (role === 'body') bodies.add(id);
      parts.push([id, role, index, key]);
    }
  }
}

const unexpected = [];
const referenced = { backgrounds: new Set(), bodies: new Set(), spriteStudios: new Set() };
const glyphLocations = new Map();
function glyphs(text, location) {
  for (const c of text) {
    if (!glyphLocations.has(c) && !'\n\r\t'.includes(c)) glyphLocations.set(c, location);
  }
}
for (const name of scenarioNames()) {
  const script = loadScript(name);
  const dialogues = dialogueText(script);
  for (const node of script.lines) {
    if (node.type !== 'command') continue;
    const at = name + ':' + (node.lineIndex + 1);
    const p = node.payload;
    if (p.kind === 'ImgBack') {
      referenced.backgrounds.add(p.bgId);
      if (!availableBackgrounds.has(p.bgId)) unexpected.push([at, p.kind, p.bgId]);
    }
    if (p.kind === 'ImgBustAdv' || p.kind === 'ImgBustXY' || p.kind === 'ImgBust') {
      referenced.bodies.add(p.charId);
      if (!bodies.has(p.charId)) unexpected.push([at, p.kind, p.charId]);
    }
    if (p.kind === 'SpriteStudioOn') {
      referenced.spriteStudios.add(p.ssId);
      if (!registry.spriteStudios.has(p.ssId)) unexpected.push([at, p.kind, p.ssId]);
    }
    if (p.kind === 'MesEnd') {
      assert(dialogues.has(node.lineIndex), 'Missing display text at ' + at);
      glyphs(dialogues.get(node.lineIndex), at);
    }
    if (p.kind === 'MesName') glyphs(core.parseRichText(p.speaker).plainText, at);
    if (p.kind === 'Select')
      for (const option of p.options) glyphs(core.formatChoiceText(option, 'ja'), at);
    if (p.kind === 'SelectLimited')
      for (const option of p.choices) glyphs(core.formatChoiceText(option.text, 'ja'), at);
  }
}
for (const { bgResourceId, thumbnailPath } of core.parseGallery(read('gallery'))) {
  if (!availableBackgrounds.has(bgResourceId)) unexpected.push(['gallery', 'background', bgResourceId]);
  if (!resolve(thumbnailPath)) unexpected.push(['gallery', 'thumbnail', thumbnailPath]);
}
assert.deepEqual(unexpected, [], 'Unresolved required background, body, SpriteStudio or gallery references');
for (const graph of chart.chartsById.values())
  for (const row of graph.rows) for (const node of row) glyphs(node.label + node.date, graph.chartId);
for (const entry of core.parseSaveWhitelist(read('save_whitelist'))) glyphs(entry.chapterTitle, 'save_whitelist');
for (const entry of core.parseKeylist(read('keylist'), 'ja'))
  for (const item of [entry.title, ...entry.bodyLines]) glyphs(core.parseRichText(item).plainText, 'keylist');
for (const entry of core.parseCreditOrBonus(read('credit'))) glyphs(entry.text, 'credit');
const bonusesPath = path.join(extracted, 'scripts/script_en');
const bonuses = fs.readdirSync(bonusesPath).filter((name) => /^bonus\d+$/.test(name));
for (const name of bonuses)
  for (const entry of core.parseCreditOrBonus(fs.readFileSync(path.join(bonusesPath, name), 'utf8')))
    glyphs(entry.text, name);
glyphs(JSON.stringify(core.LOCALIZED_STRINGS.ja), 'localized UI');
for (const row of frontendRows()) glyphs(row.join(''), 'frontend data');
for (const source of fs.readdirSync(path.join(codeDir, '3ds')).filter((name) => /\.(cpp|hpp)$/.test(name))) {
  const cpp = fs.readFileSync(path.join(codeDir, '3ds', source), 'utf8');
  glyphs([...cpp].filter((c) => c.codePointAt(0) > 127).join(''), '3DS UI');
}
glyphs(Array.from({ length: 95 }, (_, i) => String.fromCharCode(i + 32)).join(''), 'ASCII UI');

try {
  const output = path.join(work, 'output');
  fs.mkdirSync(output);
  const plan = path.join(work, 'plan.json');
  const fallbackFonts = [
    [process.env.CJK_FALLBACK_FONT ?? '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
      Number(process.env.CJK_FALLBACK_INDEX ?? 2)],
    [process.env.SYMBOL_FALLBACK_FONT ?? '/usr/share/fonts/noto/NotoSansSymbols2-Regular.ttf', 0],
  ].filter(([font]) => fs.existsSync(font));
  const python = process.env.PYTHON ?? 'python3';
  const tex3ds = path.join(process.env.DEVKITPRO ?? '/opt/devkitpro', 'tools/bin/tex3ds');
  const fontPlan = {
    full: true, fontOnly, font: path.join(extracted, 'fonts/mgenplus-1p-regular.ttf'),
    displayFont: path.join(extracted, 'fonts/neythal-regular.ttf'),
    fallbackFonts, text: [...glyphLocations.keys()].join(''), glyphLocations: Object.fromEntries(glyphLocations),
  };
  function convertGraphics(settings) {
    fs.writeFileSync(plan, JSON.stringify(settings));
    const converted = spawnSync(python, [path.join(codeDir, 'tools/graphics.py'), plan, output, work, tex3ds],
      { stdio: 'inherit' });
    if (converted.error || converted.status !== 0) throw new Error('Graphics conversion failed');
  }
  if (fontOnly) {
    convertGraphics(fontPlan);
  } else {
    const unityDir = path.join(work, 'unity');
    const game = process.env.GAME_DATA_DIR ?? path.dirname(fs.realpathSync(streaming));
    const unity = spawnSync(python, [path.join(codeDir, 'tools/unity-textures.py'), game, unityDir],
      { stdio: 'inherit' });
    if (unity.error || unity.status !== 0) throw new Error('Embedded Unity texture extraction failed');
    const unityReport = JSON.parse(fs.readFileSync(path.join(unityDir, 'index.json'), 'utf8'));
    const images = new Map([...byPath].map(([name, key]) => [key, path.join(streaming, name)]));
    const embedded = unityReport.images.map((image, index) => {
      const key = 'p' + (byPath.size + index);
      images.set(key, path.join(unityDir, image.file));
      return [key, 'unity/' + image.file];
    });
    convertGraphics({
      ...fontPlan, images: Object.fromEntries(images), untrimmedKeys: embedded.map(([key]) => key),
      backgroundKeys: [...backgrounds],
    });
    const imageIndex = path.join(output, 'images.tsv');
    const rows = new Map(fs.readFileSync(imageIndex, 'utf8').trimEnd().split('\n').map((line) => {
      const [id, ...data] = line.split('\t');
      return [id, data.join('\t')];
    }));
    assert.equal(rows.size, images.size);
    fs.appendFileSync(imageIndex, aliases.map(([id, key]) => [id, rows.get(key)].join('\t')).join('\n') + '\n');
    fs.writeFileSync(path.join(output, 'parts.tsv'), parts.map((row) => row.join('\t')).join('\n') + '\n');
    fs.writeFileSync(path.join(output, 'effects.tsv'), spriteEffects.join('\n') + '\n');
    fs.writeFileSync(path.join(output, 'image-sources.tsv'), [
      ...[...byPath].map(([source, key]) => [key, source]), ...embedded,
    ].map((row) => row.join('\t')).join('\n') + '\n');
    fs.writeFileSync(path.join(output, 'image-reference-report.json'), JSON.stringify({
      referenced: Object.fromEntries(Object.entries(referenced).map(([role, ids]) => [role, ids.size])),
      absentRegistryImages: missing, missingRequiredImages: unexpected, bonusTextFiles: bonuses.length,
      streamingImages: byPath.size, embeddedUnityTextures: unityReport.images.length,
      emptyUnityFontTextures: unityReport.emptyFontTextures.length,
    }, null, 2) + '\n');
  }
  fs.rmSync(destination, { force: true, recursive: true });
  fs.renameSync(output, destination);
} finally {
  fs.rmSync(work, { force: true, recursive: true });
}
