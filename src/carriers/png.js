import { concatBytes, readU32BE, putU32BE, fourcc, putFourcc, startsWithBytes } from "../util.js";
import { tryDecodeEnvelope } from "../core.js";

// PNG：私有 ancillary chunk（vdLm：ancillary + private + reserved + safe-to-copy），插在 IEND 前。
const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHUNK_TYPE = "vdLm";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function parseChunks(bytes) {
  const out = [];
  let pos = 8;
  while (pos + 12 <= bytes.length) {
    const len = readU32BE(bytes, pos);
    const end = pos + 12 + len;
    if (end > bytes.length) break;
    out.push({ type: fourcc(bytes, pos + 4), start: pos, end, dataStart: pos + 8, dataEnd: pos + 8 + len });
    pos = end;
    if (out[out.length - 1].type === "IEND") break;
  }
  return out;
}

function makeChunk(type, payload) {
  const out = new Uint8Array(12 + payload.length);
  putU32BE(out, 0, payload.length);
  putFourcc(out, 4, type);
  out.set(payload, 8);
  putU32BE(out, 8 + payload.length, crc32(out.subarray(4, 8 + payload.length)));
  return out;
}

export function pngRead(bytes) {
  if (!startsWithBytes(bytes, PNG_SIG)) throw new Error("media-meta: 不是 PNG");
  let found = null;
  for (const chunk of parseChunks(bytes)) {
    if (chunk.type !== CHUNK_TYPE) continue;
    const hit = tryDecodeEnvelope(bytes.subarray(chunk.dataStart, chunk.dataEnd));
    if (hit) found = hit;
  }
  return found;
}

export function pngWrite(bytes, envelope) {
  if (!startsWithBytes(bytes, PNG_SIG)) throw new Error("media-meta: 不是 PNG");
  const chunks = parseChunks(bytes);
  const parts = [PNG_SIG];
  let inserted = false;
  for (const chunk of chunks) {
    if (chunk.type === CHUNK_TYPE) continue;
    if (chunk.type === "IEND" && !inserted) {
      parts.push(makeChunk(CHUNK_TYPE, envelope));
      inserted = true;
    }
    parts.push(bytes.subarray(chunk.start, chunk.end));
  }
  if (!inserted) parts.push(makeChunk(CHUNK_TYPE, envelope));
  return concatBytes(parts);
}
