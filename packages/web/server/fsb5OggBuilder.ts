/**
 * Zero-transcode FMOD FSB5 Vorbis -> Standard Ogg Vorbis bitstream reconstructor.
 * Rebuilds standard Vorbis identification, comment, and codebook setup headers + Ogg pages
 * directly from `(packetsOffset, packetsSize)` slices of `resources.resource` in <1ms.
 */

export interface AudioClipManifestEntry {
  name: string;
  offset: number;
  size: number;
  packetsOffset: number;
  packetsSize: number;
  duration: number;
  channels: number;
  frequency: number;
  samples: number;
  vorbisCrc32: number;
  loopStart?: number;
  loopEnd?: number;
}

export interface VorbisHeaderEntry {
  crcHex: string;
  blockflags: number[];
  setupBase64: string;
}

// Precompute direct MSB-first Ogg CRC32 lookup table (polynomial 0x04c11db7)
const OGG_CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let r = (i << 24) >>> 0;
  for (let bit = 0; bit < 8; bit++) {
    if ((r & 0x80000000) !== 0) {
      r = (((r << 1) >>> 0) ^ 0x04c11db7) >>> 0;
    } else {
      r = (r << 1) >>> 0;
    }
  }
  OGG_CRC_TABLE[i] = r;
}

export function computeOggCrc32(page: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < page.length; i++) {
    const idx = ((crc >>> 24) ^ page[i]) & 0xff;
    crc = (((crc << 8) >>> 0) ^ OGG_CRC_TABLE[idx]) >>> 0;
  }
  return crc >>> 0;
}

function ilog(v: number): number {
  let ret = 0;
  let x = v;
  while (x > 0) {
    ret++;
    x >>= 1;
  }
  return ret;
}

function buildVorbisIdHeader(channels: number, sampleRate: number): Uint8Array {
  const buf = new Uint8Array(30);
  const view = new DataView(buf.buffer);
  buf[0] = 0x01; // packet type 1 = identification
  buf.set([0x76, 0x6f, 0x72, 0x62, 0x69, 0x73], 1); // "vorbis"
  view.setUint32(7, 0, true); // vorbis_version = 0
  buf[11] = channels & 0xff;
  view.setUint32(12, sampleRate, true);
  view.setInt32(16, 0, true); // bitrate_maximum
  view.setInt32(20, 0, true); // bitrate_nominal
  view.setInt32(24, 0, true); // bitrate_minimum
  buf[28] = 0xb8; // blocksize_0 = 256 (2^8), blocksize_1 = 2048 (2^11)
  buf[29] = 0x01; // framing_flag = 1
  return buf;
}

function buildVorbisCommentHeader(loopStart?: number, loopEnd?: number): Uint8Array {
  const encoder = new TextEncoder();
  const vendorBytes = encoder.encode('RagingLoopWeb');
  const comments: Uint8Array[] = [];
  if (loopStart !== undefined && loopEnd !== undefined && loopEnd > loopStart) {
    comments.push(encoder.encode(`LOOPSTART=${loopStart}`));
    comments.push(encoder.encode(`LOOPLENGTH=${loopEnd - loopStart}`));
  }

  let totalLen = 7 + 4 + vendorBytes.length + 4 + 1;
  for (const c of comments) {
    totalLen += 4 + c.length;
  }

  const buf = new Uint8Array(totalLen);
  const view = new DataView(buf.buffer);
  buf[0] = 0x03; // packet type 3 = comment
  buf.set([0x76, 0x6f, 0x72, 0x62, 0x69, 0x73], 1);
  let pos = 7;
  view.setUint32(pos, vendorBytes.length, true);
  pos += 4;
  buf.set(vendorBytes, pos);
  pos += vendorBytes.length;
  view.setUint32(pos, comments.length, true);
  pos += 4;
  for (const c of comments) {
    view.setUint32(pos, c.length, true);
    pos += 4;
    buf.set(c, pos);
    pos += c.length;
  }
  buf[pos] = 0x01; // framing_flag = 1
  return buf;
}

interface PacketItem {
  packet: Uint8Array;
  granulePos: bigint;
  forcePageFlush: boolean;
}

function muxOggPages(items: PacketItem[], serialNumber = 0x524c5742): Buffer {
  const pages: Uint8Array[] = [];
  let seqNo = 0;
  let segTable: number[] = [];
  let bodyChunks: Uint8Array[] = [];
  let bodyLen = 0;
  let pageFlags = 0x02; // BOS on very first page
  let lastCompletedGranule = -1n;

  const flushPage = (granule: bigint, extraFlags = 0) => {
    const segCount = segTable.length;
    const pageSize = 27 + segCount + bodyLen;
    const page = new Uint8Array(pageSize);
    const view = new DataView(page.buffer);

    // "OggS"
    page[0] = 0x4f;
    page[1] = 0x67;
    page[2] = 0x67;
    page[3] = 0x53;
    page[4] = 0; // stream_structure_version
    page[5] = (pageFlags | extraFlags) & 0xff;
    view.setBigInt64(6, granule, true);
    view.setUint32(14, serialNumber, true);
    view.setUint32(18, seqNo++, true);
    view.setUint32(22, 0, true); // CRC placeholder
    page[26] = segCount & 0xff;

    for (let i = 0; i < segCount; i++) {
      page[27 + i] = segTable[i];
    }
    let offset = 27 + segCount;
    for (const chunk of bodyChunks) {
      page.set(chunk, offset);
      offset += chunk.length;
    }

    const crc = computeOggCrc32(page);
    view.setUint32(22, crc, true);
    pages.push(page);

    segTable = [];
    bodyChunks = [];
    bodyLen = 0;
    pageFlags = 0;
  };

  for (let idx = 0; idx < items.length; idx++) {
    const { packet, granulePos, forcePageFlush } = items[idx];
    const isLastPacket = idx === items.length - 1;
    let pos = 0;
    let rem = packet.length;

    while (true) {
      let space = 255 - segTable.length;
      if (space === 0) {
        flushPage(lastCompletedGranule);
        pageFlags = 0x01; // continuation packet
        space = 255;
      }

      if (rem >= 255) {
        const nFull = Math.min(Math.floor(rem / 255), space);
        for (let k = 0; k < nFull; k++) segTable.push(255);
        const chunkBytes = nFull * 255;
        bodyChunks.push(packet.subarray(pos, pos + chunkBytes));
        bodyLen += chunkBytes;
        pos += chunkBytes;
        rem -= chunkBytes;
        if (rem === 0 && segTable.length === 255) {
          flushPage(lastCompletedGranule);
          pageFlags = 0x01;
        }
      } else {
        segTable.push(rem);
        if (rem > 0) {
          bodyChunks.push(packet.subarray(pos, pos + rem));
          bodyLen += rem;
        }
        lastCompletedGranule = granulePos;
        break;
      }
    }

    if (forcePageFlush || isLastPacket || segTable.length >= 200) {
      flushPage(lastCompletedGranule, isLastPacket ? 0x04 : 0x00);
      lastCompletedGranule = -1n;
    }
  }

  return Buffer.concat(pages);
}

/**
 * Reconstruct a complete valid `.ogg` file buffer from raw FSB5 Vorbis packet bytes.
 */
export function reconstructOggFromFsb5Slice(
  rawPacketSlice: Uint8Array,
  clip: AudioClipManifestEntry,
  vorbisHeader: VorbisHeaderEntry,
): Buffer {
  const setupPacket = Uint8Array.from(Buffer.from(vorbisHeader.setupBase64, 'base64'));
  const blockflags = vorbisHeader.blockflags;
  const modeBits = ilog(blockflags.length - 1);
  const modeMask = (1 << modeBits) - 1;

  const idPacket = buildVorbisIdHeader(clip.channels, clip.frequency);
  const commentPacket = buildVorbisCommentHeader(clip.loopStart, clip.loopEnd);

  const items: PacketItem[] = [
    { packet: idPacket, granulePos: 0n, forcePageFlush: true },
    { packet: commentPacket, granulePos: 0n, forcePageFlush: false },
    { packet: setupPacket, granulePos: 0n, forcePageFlush: true },
  ];

  const audioPackets: Uint8Array[] = [];
  let pos = 0;
  const view = new DataView(
    rawPacketSlice.buffer,
    rawPacketSlice.byteOffset,
    rawPacketSlice.byteLength,
  );
  while (pos + 2 <= rawPacketSlice.length) {
    const pktLen = view.getUint16(pos, true);
    pos += 2;
    if (pktLen === 0 || pos + pktLen > rawPacketSlice.length) {
      break;
    }
    audioPackets.push(rawPacketSlice.subarray(pos, pos + pktLen));
    pos += pktLen;
  }

  let granule = 0n;
  let prevBlocksize = 0;
  const totalSamples = BigInt(clip.samples);

  for (let i = 0; i < audioPackets.length; i++) {
    const pkt = audioPackets[i];
    const modeNumber = modeBits > 0 ? (pkt[0] >>> 1) & modeMask : 0;
    const currBlocksize = blockflags[modeNumber] ? 2048 : 256;
    if (prevBlocksize > 0) {
      granule += BigInt((prevBlocksize + currBlocksize) >> 2);
    }
    prevBlocksize = currBlocksize;

    if (i === audioPackets.length - 1 && totalSamples > 0n && granule > totalSamples) {
      granule = totalSamples;
    }

    items.push({
      packet: pkt,
      granulePos: granule,
      forcePageFlush: false,
    });
  }

  return muxOggPages(items);
}
