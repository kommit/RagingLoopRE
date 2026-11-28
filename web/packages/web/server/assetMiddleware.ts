import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { getStreamingImageCandidates, type GameLanguage } from '@ragingloop/core';
import {
  reconstructOggFromFsb5Slice,
  type AudioClipManifestEntry,
  type VorbisHeaderEntry,
} from './fsb5OggBuilder.js';

interface LoadedAudioManifest {
  resourceFile: string;
  clipsLowerMap: Map<string, AudioClipManifestEntry>;
  vorbisHeaders: Record<string, VorbisHeaderEntry>;
}

const MIME_MAP: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.html': 'text/html; charset=utf-8',
};

function safeResolveUnder(rootDir: string, relPath: string): string | null {
  const realBase = path.resolve(rootDir);
  const candidate = path.resolve(realBase, relPath.replace(/^\/+/, ''));
  if (candidate !== realBase && !candidate.startsWith(realBase + path.sep)) {
    return null;
  }
  return candidate;
}

async function serveStaticWithRange(
  req: IncomingMessage,
  res: ServerResponse,
  filePath: string,
): Promise<void> {
  const stat = await fsp.stat(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_MAP[ext] ?? 'application/octet-stream';
  const range = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Cache-Control', 'public, max-age=3600');

  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      const start = match[1] ? Number.parseInt(match[1], 10) : 0;
      const end = match[2] ? Number.parseInt(match[2], 10) : stat.size - 1;
      if (start >= 0 && start <= end && end < stat.size) {
        res.statusCode = 206;
        res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
        res.setHeader('Content-Length', end - start + 1);
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }
  }

  res.statusCode = 200;
  res.setHeader('Content-Length', stat.size);
  fs.createReadStream(filePath).pipe(res);
}

export function createRagingLoopAssetPlugin(extractedDir: string): Plugin {
  let manifestPromise: Promise<LoadedAudioManifest> | null = null;
  let resourceFd: number | null = null;

  const ensureManifest = (): Promise<LoadedAudioManifest> => {
    if (!manifestPromise) {
      manifestPromise = (async () => {
        const rawManifest = JSON.parse(
          await fsp.readFile(path.join(extractedDir, 'audio_manifest.json'), 'utf-8'),
        ) as {
          resourceFile: string;
          clips: Record<string, AudioClipManifestEntry>;
        };
        const vorbisHeaders = JSON.parse(
          await fsp.readFile(path.join(extractedDir, 'vorbis_headers.json'), 'utf-8'),
        ) as Record<string, VorbisHeaderEntry>;

        const clipsLowerMap = new Map<string, AudioClipManifestEntry>();
        for (const [k, entry] of Object.entries(rawManifest.clips)) {
          clipsLowerMap.set(k.toLowerCase(), entry);
        }

        return {
          resourceFile: rawManifest.resourceFile,
          clipsLowerMap,
          vorbisHeaders,
        };
      })();
    }
    return manifestPromise;
  };

  const getResourceFd = (resourceFile: string): number => {
    if (resourceFd === null) {
      resourceFd = fs.openSync(resourceFile, 'r');
    }
    return resourceFd;
  };

  const closeResourceFd = (): void => {
    if (resourceFd !== null) {
      try {
        fs.closeSync(resourceFd);
      } catch {
        // Ignore already-closed descriptor
      }
      resourceFd = null;
    }
  };

  const readPreadSlice = (
    fd: number,
    buffer: Buffer,
    length: number,
    position: number,
  ): Promise<number> =>
    new Promise((resolve, reject) => {
      fs.read(fd, buffer, 0, length, position, (err, bytesRead) => {
        if (err) reject(err);
        else resolve(bytesRead);
      });
    });

  const createMiddleware = () => {
    return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
      try {
        if (!req.url || !req.url.startsWith('/api/')) {
          next();
          return;
        }

        const urlObj = new URL(req.url, 'http://localhost');
        const pathname = decodeURIComponent(urlObj.pathname);

        // 1. `/api/scripts/:lang/:name` -> TextAsset scripts & tables
        if (pathname.startsWith('/api/scripts/')) {
          const rest = pathname.slice('/api/scripts/'.length);
          const slashIdx = rest.indexOf('/');
          if (slashIdx < 0) {
            res.statusCode = 400;
            res.end('Bad script path');
            return;
          }
          const lang = rest.slice(0, slashIdx);
          const name = rest.slice(slashIdx + 1);
          const folder = lang === 'en' ? 'script_en' : 'script';
          const scriptsBase = path.join(extractedDir, 'scripts', folder);

          // Case-insensitive fallback (e.g. `C00_01` -> `c00_01`, `Clist00` -> `clist00`)
          let filePath = safeResolveUnder(scriptsBase, name);
          if (!filePath) {
            res.statusCode = 403;
            res.end('Forbidden');
            return;
          }
          if (!fs.existsSync(filePath)) {
            const lowerCandidate = safeResolveUnder(scriptsBase, name.toLowerCase());
            if (lowerCandidate && fs.existsSync(lowerCandidate)) {
              filePath = lowerCandidate;
            } else if (name.startsWith('bonus')) {
              // Bonus scripts live exclusively under `script_en/bonusXX` (`BonusScene.cs` line 37)!
              const bonusCandidate = safeResolveUnder(
                path.join(extractedDir, 'scripts', 'script_en'),
                name.toLowerCase(),
              );
              if (bonusCandidate && fs.existsSync(bonusCandidate)) {
                filePath = bonusCandidate;
              }
            }
          }

          if (!fs.existsSync(filePath)) {
            res.statusCode = 404;
            res.end(`Script not found: ${name}`);
            return;
          }

          const content = await fsp.readFile(filePath);
          res.statusCode = 200;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.setHeader('Cache-Control', 'public, max-age=3600');
          res.end(content);
          return;
        }

        // 2. `/api/image?path=01/body_01&lang=ja` -> Resolves `EN/` + `.png`/`.jpg` matching `Game.LoadStreamImage()`
        if (pathname === '/api/image') {
          const imgPath = urlObj.searchParams.get('path') ?? '';
          const lang: GameLanguage = urlObj.searchParams.get('lang') === 'en' ? 'en' : 'ja';
          const streamingRoot = path.join(extractedDir, 'streaming');
          const candidates = getStreamingImageCandidates(imgPath, lang);

          for (const rel of candidates) {
            const resolved = safeResolveUnder(streamingRoot, rel);
            if (resolved && fs.existsSync(resolved)) {
              await serveStaticWithRange(req, res, resolved);
              return;
            }
          }
          res.statusCode = 404;
          res.end(`Image not found: ${imgPath}`);
          return;
        }

        // 3. `/api/streaming/*` -> Direct StreamingAssets proxy (including `.mp4` HTTP Range!)
        if (pathname.startsWith('/api/streaming/')) {
          const rel = pathname.slice('/api/streaming/'.length);
          const streamingRoot = path.join(extractedDir, 'streaming');
          const resolved = safeResolveUnder(streamingRoot, rel);
          if (!resolved || !fs.existsSync(resolved)) {
            res.statusCode = 404;
            res.end(`Streaming asset not found: ${rel}`);
            return;
          }
          await serveStaticWithRange(req, res, resolved);
          return;
        }

        // 4. `/api/fonts/:name` -> Extracted embedded TrueType game fonts
        if (pathname.startsWith('/api/fonts/')) {
          const rel = pathname.slice('/api/fonts/'.length);
          const fontsRoot = path.join(extractedDir, 'fonts');
          const resolved = safeResolveUnder(fontsRoot, rel);
          if (!resolved || !fs.existsSync(resolved)) {
            res.statusCode = 404;
            res.end(`Font not found: ${rel}`);
            return;
          }
          await serveStaticWithRange(req, res, resolved);
          return;
        }

        // 5. `/api/audio/*` -> Real-time zero-transcode FSB5 slice -> Standard Ogg Vorbis stream!
        if (pathname.startsWith('/api/audio/')) {
          const clipKey = pathname
            .slice('/api/audio/'.length)
            .replace(/\.ogg$/i, '')
            .toLowerCase();
          const manifest = await ensureManifest();
          const clip = manifest.clipsLowerMap.get(clipKey);
          if (!clip) {
            res.statusCode = 404;
            res.end(`Audio clip not found: ${clipKey}`);
            return;
          }
          const vh = manifest.vorbisHeaders[String(clip.vorbisCrc32)];
          if (!vh) {
            res.statusCode = 500;
            res.end(`Missing Vorbis codebook setup header for CRC ${clip.vorbisCrc32}`);
            return;
          }

          const fd = getResourceFd(manifest.resourceFile);
          const sliceBuf = Buffer.allocUnsafe(clip.packetsSize);
          const bytesRead = await readPreadSlice(fd, sliceBuf, clip.packetsSize, clip.packetsOffset);
          const oggBuffer = reconstructOggFromFsb5Slice(
            sliceBuf.subarray(0, bytesRead),
            clip,
            vh,
          );

          res.statusCode = 200;
          res.setHeader('Content-Type', 'audio/ogg');
          res.setHeader('Content-Length', oggBuffer.length);
          res.setHeader('Cache-Control', 'public, max-age=86400');
          res.setHeader('X-Audio-Sample-Rate', String(clip.frequency));
          res.setHeader('X-Audio-Duration', String(clip.duration));
          if (clip.loopStart !== undefined && clip.loopEnd !== undefined) {
            res.setHeader('X-Audio-Loop-Start', String(clip.loopStart));
            res.setHeader('X-Audio-Loop-End', String(clip.loopEnd));
          }
          res.end(oggBuffer);
          return;
        }

        next();
      } catch (err) {
        res.statusCode = 500;
        res.end(err instanceof Error ? err.message : 'Internal asset middleware error');
      }
    };
  };

  return {
    name: 'ragingloop-asset-middleware',
    configureServer(server) {
      server.middlewares.use(createMiddleware());
      server.httpServer?.once('close', closeResourceFd);
    },
    configurePreviewServer(server) {
      server.middlewares.use(createMiddleware());
      server.httpServer?.once('close', closeResourceFd);
    },
    closeBundle() {
      closeResourceFd();
    },
  };
}
