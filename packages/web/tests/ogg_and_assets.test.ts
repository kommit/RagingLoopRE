import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OggVorbisDecoder } from '@wasm-audio-decoders/ogg-vorbis';
import {
  reconstructOggFromFsb5Slice,
  type AudioClipManifestEntry,
  type VorbisHeaderEntry,
} from '../server/fsb5OggBuilder.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXTRACTED_DIR = path.resolve(__dirname, '../../../assets_extracted');

describe('@ragingloop/web M4 — FSB5 to Ogg Vorbis streaming reconstructor', () => {
  it('reconstructs valid mono voice and stereo looping BGM Ogg streams decoded with 0 errors by WASM libvorbis', async () => {
    const rawManifest = JSON.parse(
      await fs.readFile(path.join(EXTRACTED_DIR, 'audio_manifest.json'), 'utf-8'),
    ) as {
      resourceFile: string;
      clips: Record<string, AudioClipManifestEntry>;
    };
    const vorbisHeaders = JSON.parse(
      await fs.readFile(path.join(EXTRACTED_DIR, 'vorbis_headers.json'), 'utf-8'),
    ) as Record<string, VorbisHeaderEntry>;

    const fh = await fs.open(rawManifest.resourceFile, 'r');
    try {
      for (const clipKey of ['voice/00001_01', 'sound/bgm001', 'sound/se01']) {
        const clip = rawManifest.clips[clipKey];
        expect(clip, `Expected ${clipKey} in audio_manifest.json`).toBeDefined();

        const vh = vorbisHeaders[String(clip.vorbisCrc32)];
        expect(vh).toBeDefined();

        const slice = Buffer.allocUnsafe(clip.packetsSize);
        const { bytesRead } = await fh.read(slice, 0, clip.packetsSize, clip.packetsOffset);
        const oggBuf = reconstructOggFromFsb5Slice(slice.subarray(0, bytesRead), clip, vh);

        expect(oggBuf.subarray(0, 4).toString('ascii')).toBe('OggS');

        const decoder = new OggVorbisDecoder();
        await decoder.ready;
        const decoded = await decoder.decodeFile(new Uint8Array(oggBuf));
        expect(decoded.errors).toHaveLength(0);
        expect(decoded.sampleRate).toBe(clip.frequency);
        expect(decoded.channelData).toHaveLength(clip.channels);
        expect(decoded.samplesDecoded).toBeGreaterThan(1000);
        decoder.free();
      }
    } finally {
      await fh.close();
    }
  });
});
