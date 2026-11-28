import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { core, extracted, local, read } from './corpus.mjs';
import { reconstructOggFromFsb5Slice } from '../../web/packages/web/server/fsb5OggBuilder.ts';

const codeDir = fileURLToPath(new URL('../', import.meta.url));
const tex3ds = path.join(process.env.DEVKITPRO ?? '/opt/devkitpro', 'tools/bin/tex3ds');
const python = process.env.PYTHON ?? 'python3';
const rate = Number(process.env.VOICE_RATE ?? '22050');
assert([22050, 32000].includes(rate), 'VOICE_RATE must be 22050 or 32000');
const sd = path.join(local, 'sdmc/3ds/RagingLoopSample');
const out = path.join(sd, 'data');
const comparison = path.join(local, 'audio-compare');
const work = fs.mkdtempSync(path.join(local, 'media-work-'));
const stops = JSON.parse(fs.readFileSync(path.join(local, 'media.json')));
const registry = core.parseResourceDef(read('resourcedef'));
const sounds = core.parseSoundDef(read('sounddef'));
const manifest = JSON.parse(fs.readFileSync(path.join(extracted, 'audio_manifest.json')));
const headers = JSON.parse(fs.readFileSync(path.join(extracted, 'vorbis_headers.json')));
const root = path.join(extracted, 'streaming');
const source = fs.openSync(process.env.AUDIO_RESOURCE ?? manifest.resourceFile, 'r');
const images = {};
const parts = new Map();
const layouts = new Map();
const usedAudio = new Map();
let soundSize = 0;
const audioRows = [];
const checkedChannels = new Set();

function exec(command, args, input) {
  // Use ordinary files for subprocess stdio, including on hosts that restrict socketpair.
  const stdin = path.join(work, 'stdin');
  const stdout = path.join(work, 'stdout');
  const stderr = path.join(work, 'stderr');
  fs.writeFileSync(stdin, input ?? '');
  const fds = [fs.openSync(stdin, 'r'), fs.openSync(stdout, 'w'), fs.openSync(stderr, 'w')];
  let result;
  try {
    result = spawnSync(command, args, { stdio: fds });
  } finally {
    for (const fd of fds) fs.closeSync(fd);
  }
  if (result.error || result.status !== 0)
    throw new Error(`${command}: ${result.error ?? fs.readFileSync(stderr, 'utf8')}`);
  return fs.readFileSync(stdout);
}
function addImage(id, assetPath) {
  if (!(id in images)) {
    const filename = core.getStreamingImageCandidates(assetPath, 'ja')
      .map((candidate) => path.join(root, candidate)).find((file) => fs.existsSync(file));
    if (!filename) throw new Error('Missing stage image ' + assetPath);
    images[id] = filename;
  }
  return id;
}
function part(assetPath) {
  if (!parts.has(assetPath)) parts.set(assetPath, addImage('p' + parts.size, assetPath));
  return parts.get(assetPath);
}
function sound(kind, id) {
  const resource = kind === 'voice' ? 'voice/' + id : sounds[kind].get(id)?.normalizedResourcePath;
  if (!resource || !manifest.clips[resource]) throw new Error('Missing audio ' + kind + '/' + id);
  usedAudio.set(kind + '/' + id, resource);
}
function ogg(key) {
  const clip = manifest.clips[key];
  const slice = Buffer.alloc(clip.packetsSize);
  assert.equal(fs.readSync(source, slice, 0, slice.length, clip.packetsOffset), slice.length, key);
  return reconstructOggFromFsb5Slice(slice, clip, headers[clip.vorbisCrc32]);
}
function renderAudio(input, sampleRate, channels, ima) {
  const format = ima ? ['-c:a', 'adpcm_ima_wav', '-block_size', String(256 * channels), '-f', 'wav'] :
    ['-c:a', 'pcm_s16le', '-f', 's16le'];
  return exec('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', 'pipe:0',
    '-ar', String(sampleRate), '-ac', String(channels), ...format, 'pipe:1'], input);
}
function wavData(wav) {
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  for (let at = 12; at < wav.length;) {
    const type = wav.toString('ascii', at, at + 4);
    const size = wav.readUInt32LE(at + 4);
    if (type === 'data') return wav.subarray(at + 8, Math.min(at + 8 + size, wav.length));
    at += 8 + size + (size & 1);
  }
  throw new Error('WAV data chunk missing');
}

try {
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(comparison, { recursive: true });
  const generatedAssets = path.join(work, 'assets');
  fs.mkdirSync(generatedAssets);
  for (const { stage, voice, effects } of stops) {
    const scene = core.composeSceneGraph(stage, registry);
    if (scene.background) addImage('b' + scene.background.resourceId, scene.background.assetPath);
    for (const node of scene.slotNodes) {
      if (node.nodeType !== 'bust') continue;
      const slot = stage.slots[node.slot];
      const items = slot.items.reduce((mask, item, i) => mask | (+item << i), 0);
      const key = [node.charId, ...(slot.face ? Object.values(slot.face) : []), items].join(':');
      if (!layouts.has(key)) layouts.set(key, node.layers.flatMap((layer) => [
        part(layer.assetPath), layer.shutEyeAssetPath ? part(layer.shutEyeAssetPath) : '-',
      ]));
    }
    if (voice) sound('voice', voice);
    if (stage.bgmId !== null) sound('bgm', stage.bgmId);
    for (const effect of effects) if (effect.type === 'se_play') sound('se', effect.seId);
  }
  const chart = fs.readFileSync(path.join(local, 'chapters/chart.tsv'), 'utf8');
  const labels = chart.trimEnd().split('\n').map((line) => line.split('\t')[4]);
  const uiSource = fs.readFileSync(path.join(codeDir, '3ds/main.cpp'), 'utf8');
  const text = stops.flatMap((stop) => stop.text).concat(labels, [...uiSource].filter((c) => c.codePointAt(0) > 127))
    .join('') + Array.from({ length: 95 }, (_, i) => String.fromCharCode(i + 32)).join('');
  const plan = path.join(work, 'graphics.json');
  fs.writeFileSync(plan, JSON.stringify({ images, font: path.join(extracted, 'fonts/mgenplus-1p-regular.ttf'), text }));
  console.log(exec(python, [path.join(codeDir, 'tools/graphics.py'), plan, generatedAssets, work, tex3ds]).toString().trim());
  fs.writeFileSync(path.join(generatedAssets, 'busts.tsv'), [...layouts].map(([key, ids]) =>
    [key, ...ids].join('\t') + '\n').join(''));
  fs.writeFileSync(path.join(generatedAssets, 'stops.tsv'), [...new Set(stops.map((s) =>
    [s.script, s.line].join('\t')))].join('\n') + '\n');

  const audio = fs.openSync(path.join(generatedAssets, 'audio.bin'), 'w');
  try {
    for (const [id, key] of usedAudio) {
      const clip = manifest.clips[key];
      const input = ogg(key);
      const isVoice = id.startsWith('voice/');
      const isBgm = id.startsWith('bgm/');
      const sampleRate = isVoice ? rate : 32000;
      const channels = isBgm ? 2 : 1;
      const ima = isVoice || isBgm;
      const converted = renderAudio(input, sampleRate, channels, ima);
      const data = ima ? wavData(converted) : converted;
      if (ima && data.length >= 256 * channels && !checkedChannels.has(channels)) {
        const coded = path.join(work, 'ima-block');
        const expected = path.join(work, 'ffmpeg-pcm');
        fs.writeFileSync(coded, data.subarray(0, 256 * channels));
        fs.writeFileSync(expected, exec('ffmpeg', ['-nostdin', '-loglevel', 'error', '-i', 'pipe:0',
          '-frames:a', '2', '-f', 's16le', 'pipe:1'], converted));
        exec(path.join(codeDir, 'build/replay'), ['--check-ima', coded, String(channels), expected]);
        checkedChannels.add(channels);
      }
      const frames = ima ? Math.min(data.length / (256 * channels) * 505,
        Math.round(clip.samples * sampleRate / clip.frequency)) : data.length / (2 * channels);
      assert(Number.isInteger(frames) && frames > 0, id);
      const loopEnd = isBgm ? Math.min(frames,
        Math.round((clip.loopEnd ?? clip.samples) * sampleRate / clip.frequency)) : 0;
      const loopStart = loopEnd > 0 ? Math.max(0, Math.min(loopEnd - 1,
        Math.round((clip.loopStart ?? 0) * sampleRate / clip.frequency))) : 0;
      assert.equal(fs.writeSync(audio, data), data.length);
      audioRows.push([id, soundSize, data.length, sampleRate, ima ? 'ima' : 'pcm',
        channels, frames, loopStart, loopEnd].join('\t'));
      soundSize += data.length;
      if (isVoice) {
        const voice = id.split('/')[1];
        fs.writeFileSync(path.join(comparison, voice + '.ogg'), input);
        for (const variant of [22050, 32000]) {
          // Seekable WAV output has real RIFF and data sizes for desktop listening.
          const file = path.join(comparison, voice + '-' + variant + '-ima.wav');
          exec('ffmpeg', ['-y', '-nostdin', '-loglevel', 'error', '-i', 'pipe:0', '-ar', String(variant),
            '-ac', '1', '-c:a', 'adpcm_ima_wav', '-block_size', '256', file], input);
        }
      }
    }
  } finally {
    fs.closeSync(audio);
  }
  assert.equal(checkedChannels.size, 2, 'Audited both IMA channel layouts');
  fs.writeFileSync(path.join(generatedAssets, 'audio.tsv'), audioRows.join('\n') + '\n');
  const stereo = Object.entries(manifest.clips).filter(([key, clip]) => key.startsWith('voice/') && clip.channels === 2);
  assert.equal(stereo.length, 13);
  const stereoDir = path.join(comparison, 'original-stereo');
  fs.mkdirSync(stereoDir, { recursive: true });
  for (const [key, clip] of stereo) fs.writeFileSync(path.join(stereoDir, clip.name + '.ogg'), ogg(key));
  fs.copyFileSync(path.join(local, 'chapters/content.id'), path.join(generatedAssets, 'content.id'));
  fs.copyFileSync(path.join(local, 'chapters/chart.tsv'), path.join(generatedAssets, 'chart.tsv'));
  for (const script of new Set(stops.map((s) => s.script))) {
    fs.copyFileSync(path.join(local, 'chapters', script + '.rlc'), path.join(generatedAssets, script + '.rlc'));
  }
  const checkpoint = path.join(generatedAssets, 'checkpoint');
  fs.mkdirSync(checkpoint);
  for (const file of ['global.0', 'slot0.0']) {
    fs.copyFileSync(path.join(local, 'checkpoint', file), path.join(checkpoint, file));
  }
  fs.mkdirSync(sd, { recursive: true });
  fs.rmSync(out, { force: true, recursive: true });
  fs.renameSync(generatedAssets, out);
  console.log(`${usedAudio.size} audio clips, ${soundSize} bytes, voice at ${rate} Hz, ${stereo.length} original stereo clips`);
} finally {
  fs.closeSync(source);
  fs.rmSync(work, { recursive: true, force: true });
}
