import { concatBytes, readU32LE, putU32LE, fourcc, putFourcc } from "../util.js";
import { tryDecodeEnvelope } from "../core.js";

// WebP：在 RIFF 尾部追加未知 chunk（VDLM），读取器按规范忽略未知 chunk；只更新 RIFF 总长度。
const WEBP_CHUNK_TYPE = "VDLM";

function checkWebp(bytes) {
  if (bytes.length < 12 || fourcc(bytes, 0) !== "RIFF" || fourcc(bytes, 8) !== "WEBP") {
    throw new Error("media-meta: 不是 WebP");
  }
}

function webpParseChunks(bytes) {
  const out = [];
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    const type = fourcc(bytes, pos);
    const size = readU32LE(bytes, pos + 4);
    const dataStart = pos + 8;
    const dataEnd = dataStart + size;
    if (dataEnd > bytes.length) break;
    const end = dataEnd + (size & 1);
    out.push({ type, start: pos, end, dataStart, dataEnd });
    pos = end;
  }
  return out;
}

export function webpRead(bytes) {
  checkWebp(bytes);
  let found = null;
  for (const chunk of webpParseChunks(bytes)) {
    if (chunk.type !== WEBP_CHUNK_TYPE) continue;
    const hit = tryDecodeEnvelope(bytes.subarray(chunk.dataStart, chunk.dataEnd));
    if (hit) found = hit;
  }
  return found;
}

export function webpWrite(bytes, envelope) {
  checkWebp(bytes);
  const chunks = webpParseChunks(bytes);
  const parts = [];
  for (const chunk of chunks) {
    if (chunk.type === WEBP_CHUNK_TYPE) continue;
    parts.push(bytes.subarray(chunk.start, chunk.end));
  }
  const pad = envelope.length & 1;
  const own = new Uint8Array(8 + envelope.length + pad);
  putFourcc(own, 0, WEBP_CHUNK_TYPE);
  putU32LE(own, 4, envelope.length);
  own.set(envelope, 8);
  parts.push(own);
  const body = concatBytes(parts);
  const out = new Uint8Array(12 + body.length);
  putFourcc(out, 0, "RIFF");
  putU32LE(out, 4, 4 + body.length);
  putFourcc(out, 8, "WEBP");
  out.set(body, 12);
  return out;
}
