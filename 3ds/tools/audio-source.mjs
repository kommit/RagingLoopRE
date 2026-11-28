import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extracted } from './corpus.mjs';
import { reconstructOggFromFsb5Slice } from '../../web/packages/web/server/fsb5OggBuilder.ts';

export function openAudioSource() {
  const manifest = JSON.parse(fs.readFileSync(path.join(extracted, 'audio_manifest.json')));
  const headers = JSON.parse(fs.readFileSync(path.join(extracted, 'vorbis_headers.json')));
  const source = fs.openSync(process.env.AUDIO_RESOURCE ?? manifest.resourceFile, 'r');
  const bytes = fs.fstatSync(source).size;
  return {
    clips: manifest.clips,
    ogg(key) {
      const clip = manifest.clips[key];
      assert(clip && headers[clip.vorbisCrc32], 'Missing audio entry or Vorbis header: ' + key);
      assert(Number.isSafeInteger(clip.packetsOffset) && Number.isSafeInteger(clip.packetsSize) &&
        clip.packetsOffset >= 0 && clip.packetsSize > 0 &&
        clip.packetsOffset + clip.packetsSize <= bytes, 'Invalid audio range: ' + key);
      const slice = Buffer.allocUnsafe(clip.packetsSize);
      assert.equal(fs.readSync(source, slice, 0, slice.length, clip.packetsOffset), slice.length, key);
      return reconstructOggFromFsb5Slice(slice, clip, headers[clip.vorbisCrc32]);
    },
    close() { fs.closeSync(source); },
  };
}
