import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openAudioSource } from './audio-source.mjs';
import { core, local, read } from './corpus.mjs';

const destination = path.join(local, 'full/audio');
fs.mkdirSync(path.dirname(destination), { recursive: true });
const rate = Number(process.env.VOICE_RATE ?? '22050');
assert([22050, 32000].includes(rate), 'VOICE_RATE must be 22050 or 32000');
const scratch = fs.mkdtempSync(path.join(local, 'full-audio-'));
const source = openAudioSource();
try {
  const output = path.join(scratch, 'output');
  fs.mkdirSync(output);
  const registry = core.parseSoundDef(read('sounddef'));
  const sounds = new Map();
  const missing = [];
  for (const [kind, entries] of Object.entries(registry)) {
    for (const [id, entry] of entries) {
      const key = entry.normalizedResourcePath;
      if (!source.clips[key]) {
        missing.push({ id: kind + '/' + id, source: key });
        continue;
      }
      if (!sounds.has(key)) sounds.set(key, []);
      sounds.get(key).push({ kind, id });
    }
  }
  const entries = Object.entries(source.clips).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, clip]) => {
      const voice = key.startsWith('voice/');
      const bgm = sounds.get(key)?.some(({ kind }) => kind === 'bgm') ?? false;
      const music = bgm || key.endsWith('_soundonly');
      assert(voice || key.startsWith('sound/'), 'Unknown audio category ' + key);
      assert([1, 2].includes(clip.channels), 'Unsupported channels ' + key);
      return { key, clip, voice, bgm, music, rate: voice ? rate : 32000, channels: clip.channels, ima: voice || music };
    });
  const records = path.join(scratch, 'ogg-records.bin');
  const input = fs.openSync(records, 'w');
  const stereoDir = path.join(scratch, 'original-stereo');
  fs.mkdirSync(stereoDir);
  let stereoVoices = 0;
  try {
    for (const entry of entries) {
      const ogg = source.ogg(entry.key);
      const header = Buffer.allocUnsafe(16);
      for (const [i, n] of [ogg.length, entry.rate, entry.channels, +entry.ima].entries())
        header.writeUInt32LE(n, i * 4);
      assert.equal(fs.writeSync(input, header), header.length);
      assert.equal(fs.writeSync(input, ogg), ogg.length);
      if (entry.voice && entry.channels === 2) {
        fs.writeFileSync(path.join(stereoDir, entry.clip.name + '.ogg'), ogg);
        ++stereoVoices;
      }
    }
  } finally {
    fs.closeSync(input);
  }
  const summary = path.join(scratch, 'sizes.tsv');
  const sizes = fs.openSync(summary, 'w');
  let result;
  try {
    const encoder = fileURLToPath(new URL('../build/encode-audio', import.meta.url));
    console.log(`Converting ${entries.length} local audio clips at ${rate} Hz voice / 32000 Hz music`);
    result = spawnSync(encoder, [records, path.join(output, 'audio.bin')], { stdio: ['ignore', sizes, 'inherit'] });
  } finally {
    fs.closeSync(sizes);
  }
  const lengths = fs.readFileSync(summary, 'utf8').trim().split('\n');
  if (result.error || result.status !== 0)
    throw new Error(`Batch conversion stopped near ${entries[lengths.length]?.key}: ${result.error ?? result.status}`);
  assert.equal(lengths.length, entries.length);
  const rows = [], provenance = [];
  let offset = 0;
  let largestDurationDifferenceMs = 0;
  const bytes = {};
  for (const [index, e] of entries.entries()) {
    const [size, frames] = lengths[index].split('\t').map(Number);
    assert(Number.isInteger(size) && Number.isInteger(frames) && size > 0 && frames > 0, e.key);
    if (e.ima) assert.equal(size, Math.ceil(frames / 505) * 256 * e.channels, e.key);
    else assert.equal(size, frames * 2 * e.channels, e.key);
    const scale = (sourceFrame) => Math.round(sourceFrame * e.rate / e.clip.frequency);
    largestDurationDifferenceMs = Math.max(largestDurationDifferenceMs,
      Math.abs(frames - scale(e.clip.samples)) * 1000 / e.rate);
    const loopEnd = e.bgm ? Math.min(frames, scale(e.clip.loopEnd ?? e.clip.samples)) : 0;
    assert(!e.bgm || loopEnd > 0, 'Invalid loop end: ' + e.key);
    const loopStart = e.bgm ? Math.max(0, Math.min(loopEnd - 1, scale(e.clip.loopStart ?? 0))) : 0;
    const values = [offset, size, e.rate, e.ima ? 'ima' : 'pcm', e.channels, frames, loopStart, loopEnd];
    provenance.push([e.key, ...values].join('\t'));
    const aliases = sounds.get(e.key)?.map(({ kind, id }) => kind + '/' + id) ?? [e.key];
    for (const alias of aliases) rows.push([alias, ...values].join('\t'));
    const category = e.voice ? 'voice' : e.music ? 'music' : 'se';
    bytes[category] = (bytes[category] ?? 0) + size;
    offset += size;
  }
  assert.equal(offset, fs.statSync(path.join(output, 'audio.bin')).size);
  assert(offset < 0x80000000, 'Audio pack exceeds handheld seek limit');
  fs.writeFileSync(path.join(output, 'audio.tsv'), rows.join('\n') + '\n');
  fs.writeFileSync(path.join(output, 'audio-sources.tsv'), provenance.join('\n') + '\n');
  fs.writeFileSync(path.join(output, 'audio-report.json'), JSON.stringify({
    clips: entries.length, voiceClips: entries.filter((e) => e.voice).length,
    otherClips: entries.filter((e) => !e.voice).length, stereoVoices, missingRegistryEntries: missing,
    rates: { voice: rate, other: 32000 }, bytes, largestDurationDifferenceMs,
  }, null, 2) + '\n');
  const stereoDestination = path.join(local, 'full/original-stereo');
  fs.rmSync(stereoDestination, { force: true, recursive: true });
  fs.renameSync(stereoDir, stereoDestination);
  fs.rmSync(destination, { force: true, recursive: true });
  fs.renameSync(output, destination);
  console.log(`Audio verified: ${entries.length} clips, ${stereoVoices} stereo voices, ${offset} bytes`);
} finally {
  source.close();
  fs.rmSync(scratch, { force: true, recursive: true });
}
