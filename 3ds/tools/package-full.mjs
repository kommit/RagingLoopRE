import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { core, extracted, loadScript, local, read, scenarioNames } from './corpus.mjs';
import { writeFrontend } from './frontend.mjs';

const root = path.join(local, 'full');
const audioDir = path.join(root, 'audio');
const graphicsDir = path.join(root, 'graphics');
const fontDir = fs.existsSync(path.join(graphicsDir, 'font14-pages.tsv')) ? graphicsDir : path.join(root, 'font14');
const moviesDir = path.join(root, 'movies');
const chapters = path.join(root, 'chapters');
const json = (dir, name) => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const tsv = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8').trimEnd()
  .split('\n').map((line) => line.split('\t'));
const cue = (id) => 'voice/' + id.toLowerCase();
const audio = json(audioDir, 'audio-report.json');
const imageRefs = json(graphicsDir, 'image-reference-report.json');
const texture = json(graphicsDir, 'texture-report.json');

const audioSize = fs.statSync(path.join(audioDir, 'audio.bin')).size;
const sources = tsv(audioDir, 'audio-sources.tsv');
const ranges = new Map();
let nextOffset = 0;
for (const [name, rawOffset, rawSize, rate, codec, rawChannels, rawFrames, rawStart, rawEnd] of sources) {
  const [offset, size, channels, frames, loopStart, loopEnd] =
    [rawOffset, rawSize, rawChannels, rawFrames, rawStart, rawEnd].map(Number);
  assert(offset === nextOffset && Number.isSafeInteger(size) && size > 0, 'Invalid audio range: ' + name);
  assert([1, 2].includes(channels) && frames > 0 && ['22050', '32000'].includes(rate));
  assert(codec === 'ima' ? size === Math.ceil(frames / 505) * 256 * channels :
    codec === 'pcm' && size === frames * channels * 2, 'Invalid frame count: ' + name);
  assert(loopStart >= 0 && loopEnd <= frames && (loopEnd ? loopStart < loopEnd : loopStart === 0));
  ranges.set(rawOffset, [rawSize, rate, codec, rawChannels, rawFrames, rawStart, rawEnd]);
  nextOffset += size;
}
assert.equal(nextOffset, audioSize);
assert.equal(sources.length, audio.clips);

const clips = new Set();
for (const [id, offset, ...fields] of tsv(audioDir, 'audio.tsv')) {
  assert(!clips.has(id), 'Duplicate audio ID: ' + id);
  assert.deepEqual(fields, ranges.get(offset), 'Audio index differs from payload: ' + id);
  clips.add(id);
}
const referencedAudio = new Set();
const movies = new Set();
const missingAudio = [];
const bonusText = path.join(extracted, 'scripts/script_en');
for (const script of scenarioNames()) {
  for (const node of loadScript(script).lines) {
    const p = node.payload;
    if (!p) continue;
    let id;
    if ((p.kind === 'MesSta' || p.kind === 'Bonus') && p.voiceId) id = cue(p.voiceId);
    if (p.kind === 'Bgm' && p.bgmId !== null) id = 'bgm/' + p.bgmId;
    if (p.kind === 'Se') id = 'se/' + p.seId;
    if (id) {
      referencedAudio.add(id);
      if (!clips.has(id)) missingAudio.push([script, node.lineIndex + 1, id]);
    }
    if (p.kind === 'Movie') movies.add(p.movieName);
    if (p.kind === 'Bonus' && p.bonusScript)
      assert(fs.existsSync(path.join(bonusText, p.bonusScript)), 'Missing bonus text: ' + p.bonusScript);
  }
}
assert.deepEqual(missingAudio, [], 'Unresolved scenario audio');

const tiles = new Map(tsv(graphicsDir, 'images.tsv').map(([id, sheet]) => [id, sheet]));
const stageEffects = new Map(tsv(graphicsDir, 'effects.tsv').map(([id, kind, variant, image]) => {
  assert(image === '-' || tiles.has(image), 'Stage effect points at missing image ' + image);
  return [Number(id), image === '-' ? null : tiles.get(image)];
}));
const parts = new Map(tsv(graphicsDir, 'parts.tsv').map(([id, role, index, image]) => {
  assert(tiles.has(image), 'Character part points at missing image ' + image);
  return [[id, role, index].join(':'), tiles.get(image)];
}));
const absentParts = new Map(imageRefs.absentRegistryImages.filter((entry) => entry.index !== undefined)
  .map((entry) => [[entry.id, entry.role, entry.index].join(':'), entry.asset]));
const observedMissing = new Map();
const fontRows = tsv(fontDir, 'font14-pages.tsv');
const font = new Set(fontRows.map(([cp]) => Number(cp)));
if (fontDir === graphicsDir) assert.equal(font.size, texture.glyphs);
const fontPages = new Set(fontRows.map(([, page]) => page)).size;
const fontBytes = Object.entries(texture.linearBytesBySheet).filter(([name]) => /^font14-\d+$/.test(name))
  .reduce((sum, [, size]) => sum + size, 0) || fontPages * 1024 * 512;
const movieFiles = [...movies].sort().map((name) => {
  const file = path.join(moviesDir, name + '.rlm');
  assert(fs.existsSync(file), 'Missing encoded movie: ' + file);
  const size = fs.statSync(file).size;
  const header = Buffer.alloc(20);
  const fd = fs.openSync(file, 'r');
  try { assert.equal(fs.readSync(fd, header, 0, 20, 0), 20); } finally { fs.closeSync(fd); }
  assert.equal(header.subarray(0, 4).toString('ascii'), 'RLM1', 'Invalid movie magic: ' + name);
  const [width, height, fps, frames] = [4, 8, 12, 16].map((offset) => header.readUInt32LE(offset));
  assert((width === 256 && height === 144 && fps === 15) || (width === 320 && height === 180 && fps === 20),
    'Unsupported movie profile: ' + name);
  assert(frames > 0 && frames <= 10 * 60 * fps, 'Invalid movie frame count: ' + name);
  const videoBytes = width * ((height + 7) & ~7) * 2;
  const totalSamples = Math.floor((frames * 32000) / fps);
  assert.equal(size, 20 + frames * videoBytes + totalSamples * 4, 'Invalid movie size: ' + name);
  return { name, file, width, height, fps, frames, durationSeconds: Number((frames / fps).toFixed(3)), bytes: size };
});
let stagePeak = { bytes: 0 };
let stops = 0;
const trace = fs.createReadStream(path.join(root, 'trace.tsv'), 'utf8');
for await (const row of createInterface({ input: trace, crlfDelay: Infinity })) {
  if (!row.startsWith('step-full\t')) continue;
  const fields = JSON.parse(row.slice('step-full\t'.length));
  const [kind, script, line] = fields;
  const detail = fields[14], stage = fields[16];
  ++stops;
  const at = script + ':' + line;
  const strings = kind === 'dialogue' ? detail.slice(0, 2) :
    kind === 'choice' ? detail[1].map((item) => item[0]) : [];
  for (const text of strings) for (const c of text) {
    if (!'\n\r\t'.includes(c)) assert(font.has(c.codePointAt(0)), `${at} missing glyph ${c}`);
  }
  if ((kind === 'dialogue' || kind === 'bonus') && detail[2])
    assert(clips.has(cue(detail[2])), `${at} missing audio ${detail[2]}`);
  const sheets = new Set();
  if (stage[0] >= 0) {
    const bg = tiles.get('b' + stage[0]);
    assert(bg, `${at} missing stage background ${stage[0]}`);
    sheets.add(bg);
  }
  for (const slot of stage.at(-1)) {
    if (slot[1] === 'spritestudio') {
      assert(stageEffects.has(slot[3]), `${at} missing stage effect ${slot[3]}`);
      const sheet = stageEffects.get(slot[3]);
      if (sheet) sheets.add(sheet);
    }
    if (slot[1] !== 'bust') continue;
    const character = slot[2];
    const add = (role, index = 0) => {
      const key = [character, role, index].join(':');
      if (parts.has(key)) sheets.add(parts.get(key));
      else if (absentParts.has(key) && !observedMissing.has(key))
        observedMissing.set(key, { asset: absentParts.get(key), at });
    };
    assert(parts.has(`${character}:body:0`), `${at} missing body ${character}`);
    add('body');
    const [brow, eye, mouth, color, shut] = slot[11];
    if (slot[11].length) {
      add('brow', brow);
      add('eye', eye);
      if (parts.has(`${character}:eye:${eye}`)) add('eye', shut);
      add('mouth', mouth);
      add('color', color);
    }
    for (let n = 1; n <= 10; n++) if (slot[12] & (1 << n)) add('item', n - 1);
  }
  const bytes = [...sheets].reduce((sum, sheet) => sum + texture.linearBytesBySheet[sheet], 0);
  assert(Number.isSafeInteger(bytes), 'Missing atlas size: ' + at);
  if (bytes > stagePeak.bytes) stagePeak = { bytes, at, sheets: sheets.size };
}
assert.equal(stops, json(root, 'run.json').steps);

const work = fs.mkdtempSync(path.join(root, 'package-'));
try {
  const app = path.join(work, '3ds/RagingLoopFull');
  const data = path.join(app, 'data');
  fs.mkdirSync(data, { recursive: true });
  writeFrontend(data, clips);
  for (const file of fs.readdirSync(graphicsDir)) {
    if (file.endsWith('.json')) continue;
    if (fontDir !== graphicsDir && (/^font-\d+\.t3x$/.test(file) || file === 'font-pages.tsv')) continue;
    fs.copyFileSync(path.join(graphicsDir, file), path.join(data, file));
  }
  if (fontDir !== graphicsDir) {
    for (const file of fs.readdirSync(fontDir)) {
      if (!file.endsWith('.json')) fs.copyFileSync(path.join(fontDir, file), path.join(data, file));
    }
  }
  fs.mkdirSync(path.join(data, 'movies'));
  for (const movie of movieFiles)
    fs.linkSync(movie.file, path.join(data, 'movies', movie.name + '.rlm'));
  for (const file of ['audio.bin', 'audio.tsv', 'audio-sources.tsv'])
    fs.linkSync(path.join(audioDir, file), path.join(data, file));
  for (const file of fs.readdirSync(chapters))
    if (file.endsWith('.rlc') || file === 'chart.tsv' || file === 'content.id')
      fs.copyFileSync(path.join(chapters, file), path.join(data, file));
  fs.mkdirSync(path.join(data, 'checkpoint'));
  for (const file of ['global.0', 'slot0.0'])
    fs.copyFileSync(path.join(root, 'checkpoint', file), path.join(data, 'checkpoint', file));
  const tables = path.join(data, 'tables');
  fs.mkdirSync(tables);
  for (const name of ['keylist', 'arasuji', 'credit', 'gallery', 'resourcedef', 'sounddef', 'save_whitelist',
    ...core.CLIST_IDS, ...core.CHART_IDS.map((id) => id.toLowerCase())])
    fs.writeFileSync(path.join(tables, name), read(name));
  for (const name of fs.readdirSync(bonusText).filter((name) => /^bonus\d+$/.test(name)))
    fs.copyFileSync(path.join(bonusText, name), path.join(tables, name));
  const appFile = fileURLToPath(new URL('../build/RagingLoopFull.3dsx', import.meta.url));
  fs.copyFileSync(appFile, path.join(app, 'RagingLoopFull.3dsx'));
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((item) => {
    const file = path.join(dir, item.name);
    return item.isDirectory() ? files(file) : [file];
  });
  const packedFiles = files(app);
  const archive = path.join(work, 'SD.zip');
  const zip = spawnSync('zip', ['-q', '-1', '-r', archive, '3ds/RagingLoopFull'], { cwd: work, stdio: 'inherit' });
  if (zip.error || zip.status !== 0) throw new Error('Full SD ZIP failed');
  const verify = spawnSync('unzip', ['-tq', archive], { stdio: 'inherit' });
  if (verify.error || verify.status !== 0) throw new Error('Full SD ZIP verification failed');

  const report = {
    images: texture.imageCount, sheets: texture.sheets, glyphs: font.size,
    fontPages, missingGlyphs: 0, fallbackGlyphs: texture.fallbackGlyphs,
    displayFontGlyphs: texture.displayFontGlyphs, displayFontPages: texture.displayFontPages,
    imageRefs: { ...imageRefs, observedMissingOptionalLayers: [...observedMissing.values()] },
    audio: { ...audio, distinctScriptReferences: referencedAudio.size, missingScriptReferences: missingAudio },
    movieEvents: [...movies].sort(),
    movies: movieFiles.map(({ file, ...entry }) => entry),
    moviesBytes: movieFiles.reduce((sum, entry) => sum + entry.bytes, 0),
    replayedStops: stops,
    fontLinearBytes: fontBytes, peakStageTextures: stagePeak,
    peakFontAndStageTextureBytes: fontBytes + stagePeak.bytes,
    packagedFiles: packedFiles.length, audioBytes: audioSize,
    texturesBytes: packedFiles.filter((file) => file.endsWith('.t3x'))
      .reduce((sum, file) => sum + fs.statSync(file).size, 0),
    unpackedBytes: packedFiles.reduce((sum, file) => sum + fs.statSync(file).size, 0),
    zipBytes: fs.statSync(archive).size,
  };
  const destination = path.join(root, 'sdmc/3ds/RagingLoopFull');
  fs.mkdirSync(destination, { recursive: true });
  fs.rmSync(path.join(destination, 'data'), { force: true, recursive: true });
  fs.renameSync(data, path.join(destination, 'data'));
  fs.renameSync(path.join(app, 'RagingLoopFull.3dsx'), path.join(destination, 'RagingLoopFull.3dsx'));
  fs.renameSync(archive, path.join(root, 'RagingLoopFull-SD.zip'));
  fs.writeFileSync(path.join(root, 'media-audit.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(`Desktop audit checked ${stops} stops, ${font.size} glyphs and ${sources.length} audio payloads`);
  console.log(`SD: ${report.unpackedBytes} bytes unpacked, ${report.zipBytes} bytes ZIP, ${report.peakFontAndStageTextureBytes} estimated resident texture bytes`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
