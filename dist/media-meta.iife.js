// media-meta 单文件 IIFE（自动生成，勿手改）
var VDLMeta = (function () {
"use strict";
// ---- util.js ----
// 字节读写小工具：不依赖任何运行时 API，浏览器与 Node 通用。

function concatBytes(list) {
  let total = 0;
  for (const part of list) total += part.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const part of list) {
    out.set(part, pos);
    pos += part.length;
  }
  return out;
}

function readU16BE(b, o) {
  return ((b[o] << 8) | b[o + 1]) >>> 0;
}

function putU16BE(b, o, v) {
  b[o] = (v >>> 8) & 255;
  b[o + 1] = v & 255;
}

function readU32BE(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

function putU32BE(b, o, v) {
  b[o] = (v >>> 24) & 255;
  b[o + 1] = (v >>> 16) & 255;
  b[o + 2] = (v >>> 8) & 255;
  b[o + 3] = v & 255;
}

function readU32LE(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

function putU32LE(b, o, v) {
  b[o] = v & 255;
  b[o + 1] = (v >>> 8) & 255;
  b[o + 2] = (v >>> 16) & 255;
  b[o + 3] = (v >>> 24) & 255;
}

function fourcc(b, o) {
  return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
}

function putFourcc(b, o, s) {
  for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i);
}

function bytesOf(str) {
  return new TextEncoder().encode(str);
}

function startsWithBytes(bytes, prefix) {
  if (!bytes || bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (bytes[i] !== prefix[i]) return false;
  return true;
}

// ---- core.js ----
// 统一信封：magic(4) + version(1) + flags(1) + payloadLen(4) + UTF-8 JSON
const MAGIC = "VDLM";
const ENVELOPE_VERSION = 1;
const HEADER_SIZE = 10;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

function encodeEnvelope(data, opts) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new TypeError("media-meta: payload 必须是对象");
  }
  const json = encoder.encode(JSON.stringify(data));
  const version = (opts && opts.version) || ENVELOPE_VERSION;
  const flags = (opts && opts.flags) || 0;
  const out = new Uint8Array(HEADER_SIZE + json.length);
  out[0] = 0x56;
  out[1] = 0x44;
  out[2] = 0x4c;
  out[3] = 0x4d;
  out[4] = version & 255;
  out[5] = flags & 255;
  putU32BE(out, 6, json.length);
  out.set(json, HEADER_SIZE);
  return out;
}

function isEnvelope(bytes) {
  return (
    !!bytes &&
    bytes.length >= HEADER_SIZE &&
    bytes[0] === 0x56 &&
    bytes[1] === 0x44 &&
    bytes[2] === 0x4c &&
    bytes[3] === 0x4d
  );
}

// 未知版本 / 损坏载荷一律返回 null（调用方跳过，不破坏原文件）
function tryDecodeEnvelope(bytes) {
  if (!isEnvelope(bytes)) return null;
  const version = bytes[4];
  if (version !== ENVELOPE_VERSION) return null;
  const flags = bytes[5];
  const len = readU32BE(bytes, 6);
  if (HEADER_SIZE + len > bytes.length) return null;
  let data;
  try {
    data = JSON.parse(decoder.decode(bytes.subarray(HEADER_SIZE, HEADER_SIZE + len)));
  } catch (e) {
    return null;
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  return { version, flags, data };
}

function decodeEnvelope(bytes) {
  const hit = tryDecodeEnvelope(bytes);
  if (!hit) throw new Error("media-meta: 不是有效的 VDLM 信封或版本不受支持");
  return hit;
}

// 标准载荷里的有序字段表：使用端只按 label/value/type/group 渲染，不关心采集端 schema
function normalizeFields(data) {
  const list = data && Array.isArray(data.fields) ? data.fields : [];
  const out = [];
  for (const f of list) {
    if (!f || typeof f !== "object" || Array.isArray(f)) continue;
    const label = typeof f.label === "string" ? f.label.trim() : "";
    const value = f.value;
    const scalar = (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
    const ok = scalar(value) || (Array.isArray(value) && value.every(scalar));
    if (!label || !ok) continue;
    out.push({
      key: typeof f.key === "string" ? f.key : "",
      label,
      type: typeof f.type === "string" && f.type ? f.type : "text",
      group: typeof f.group === "string" ? f.group : "",
      value,
    });
  }
  return out;
}

// ---- carriers/jpeg.js ----
// JPEG：在现有 APPn 之后插一个 APP15（0xFFEF）段，原有 EXIF/XMP 等原样保留。
const APP15 = 0xef;
const MAX_SEGMENT_PAYLOAD = 65533;

function isApp(marker) {
  return marker >= 0xe0 && marker <= 0xef;
}

function jpegRead(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("media-meta: 不是 JPEG");
  }
  let pos = 2;
  let found = null;
  while (pos + 1 < bytes.length) {
    if (bytes[pos] !== 0xff) {
      pos++;
      continue;
    }
    let p = pos + 1;
    let marker = bytes[p];
    while (marker === 0xff && p + 1 < bytes.length) {
      p++;
      marker = bytes[p];
    }
    if (marker === 0xd9 || marker === 0xda) break; // EOI / SOS 之后是熵编码数据
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      pos = p + 1;
      continue;
    }
    if (p + 2 >= bytes.length) break;
    const len = readU16BE(bytes, p + 1);
    if (len < 2 || p + 1 + len > bytes.length) break;
    const payload = bytes.subarray(p + 3, p + 1 + len);
    if (marker === APP15) {
      const hit = tryDecodeEnvelope(payload);
      if (hit) found = hit;
    }
    pos = p + 1 + len;
  }
  return found;
}

function jpegWrite(bytes, envelope) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
    throw new Error("media-meta: 不是 JPEG");
  }
  if (envelope.length > MAX_SEGMENT_PAYLOAD) {
    throw new Error("media-meta: 载荷超过 JPEG APP15 单段上限（65533 字节）");
  }
  const head = [bytes.subarray(0, 2)];
  let pos = 2;
  while (pos + 4 <= bytes.length && bytes[pos] === 0xff) {
    const marker = bytes[pos + 1];
    if (marker === 0xff || !isApp(marker)) break;
    const len = readU16BE(bytes, pos + 2);
    if (len < 2 || pos + 2 + len > bytes.length) break;
    const end = pos + 2 + len;
    const payload = bytes.subarray(pos + 4, end);
    // 丢弃旧的自家 APP15，避免重复写入
    if (!(marker === APP15 && tryDecodeEnvelope(payload))) head.push(bytes.subarray(pos, end));
    pos = end;
  }
  const seg = new Uint8Array(4 + envelope.length);
  seg[0] = 0xff;
  seg[1] = APP15;
  putU16BE(seg, 2, envelope.length + 2);
  seg.set(envelope, 4);
  return concatBytes([...head, seg, bytes.subarray(pos)]);
}

// ---- carriers/png.js ----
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

function pngRead(bytes) {
  if (!startsWithBytes(bytes, PNG_SIG)) throw new Error("media-meta: 不是 PNG");
  let found = null;
  for (const chunk of parseChunks(bytes)) {
    if (chunk.type !== CHUNK_TYPE) continue;
    const hit = tryDecodeEnvelope(bytes.subarray(chunk.dataStart, chunk.dataEnd));
    if (hit) found = hit;
  }
  return found;
}

function pngWrite(bytes, envelope) {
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

// ---- carriers/webp.js ----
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

function webpRead(bytes) {
  checkWebp(bytes);
  let found = null;
  for (const chunk of webpParseChunks(bytes)) {
    if (chunk.type !== WEBP_CHUNK_TYPE) continue;
    const hit = tryDecodeEnvelope(bytes.subarray(chunk.dataStart, chunk.dataEnd));
    if (hit) found = hit;
  }
  return found;
}

function webpWrite(bytes, envelope) {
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

// ---- carriers/isobmff.js ----
// MP4 / M4A / AVIF（ISOBMFF）：顶层追加自定义 uuid box，不改动任何已有 box 与 stco/co64 偏移。
// UUID：56444c4d-4d45-4001-8000-56444c4d0001（VDLM 固定注册）
const VDLM_UUID = new Uint8Array([
  0x56, 0x44, 0x4c, 0x4d, 0x4d, 0x45, 0x40, 0x01, 0x80, 0x00, 0x56, 0x44, 0x4c, 0x4d, 0x00, 0x01,
]);

function parseTopBoxes(bytes) {
  const out = [];
  let pos = 0;
  while (pos + 8 <= bytes.length) {
    let size = readU32BE(bytes, pos);
    const type = fourcc(bytes, pos + 4);
    let headerSize = 8;
    if (size === 1) {
      if (pos + 16 > bytes.length) break;
      const hi = readU32BE(bytes, pos + 8);
      const lo = readU32BE(bytes, pos + 12);
      size = hi * 4294967296 + lo;
      headerSize = 16;
    } else if (size === 0) {
      size = bytes.length - pos;
    }
    if (size < headerSize || pos + size > bytes.length) break;
    const box = { type, start: pos, end: pos + size, headerSize };
    if (type === "uuid" && headerSize + 16 <= size) {
      const usertype = bytes.subarray(pos + headerSize, pos + headerSize + 16);
      box.payloadStart = pos + headerSize + 16;
      box.isVdlm = usertype.length === 16 && usertype.every((v, i) => v === VDLM_UUID[i]);
    }
    out.push(box);
    pos += size;
  }
  return out;
}

function isobmffRead(bytes) {
  let found = null;
  for (const box of parseTopBoxes(bytes)) {
    if (box.type !== "uuid" || !box.isVdlm) continue;
    const hit = tryDecodeEnvelope(bytes.subarray(box.payloadStart, box.end));
    if (hit) found = hit;
  }
  return found;
}

function isobmffTrailing(envelope) {
  const out = new Uint8Array(8 + 16 + envelope.length);
  putU32BE(out, 0, out.length);
  putFourcc(out, 4, "uuid");
  out.set(VDLM_UUID, 8);
  out.set(envelope, 24);
  return out;
}

function isobmffWrite(bytes, envelope) {
  // 若末尾已经是自家 uuid box，先裁掉再追加，避免反复写入堆积
  const boxes = parseTopBoxes(bytes);
  const last = boxes[boxes.length - 1];
  let cut = bytes.length;
  if (last && last.type === "uuid" && last.isVdlm && last.end === bytes.length) cut = last.start;
  return concatBytes([bytes.subarray(0, cut), isobmffTrailing(envelope)]);
}

// ---- carriers/id3.js ----
// MP3：在 ID3v2 标签里写 PRIV 帧，owner 固定为 vdlm，原有帧保留。
const ID3_OWNER = "vdlm";

function readSyncSafe(b, o) {
  return ((b[o] & 0x7f) << 21) | ((b[o + 1] & 0x7f) << 14) | ((b[o + 2] & 0x7f) << 7) | (b[o + 3] & 0x7f);
}

function putSyncSafe(b, o, v) {
  b[o] = (v >>> 21) & 0x7f;
  b[o + 1] = (v >>> 14) & 0x7f;
  b[o + 2] = (v >>> 7) & 0x7f;
  b[o + 3] = v & 0x7f;
}

function parseFrames(tagBytes, major) {
  const frames = [];
  let pos = 0;
  while (pos + 10 <= tagBytes.length) {
    if (tagBytes[pos] === 0) break; // padding
    const id = String.fromCharCode(tagBytes[pos], tagBytes[pos + 1], tagBytes[pos + 2], tagBytes[pos + 3]);
    if (!/^[A-Z0-9]{4}$/.test(id)) break;
    const size = major === 4 ? readSyncSafe(tagBytes, pos + 4) : readU32BE(tagBytes, pos + 4);
    if (pos + 10 + size > tagBytes.length) break;
    frames.push({
      id,
      flags: tagBytes.subarray(pos + 8, pos + 10),
      data: tagBytes.subarray(pos + 10, pos + 10 + size),
    });
    pos += 10 + size;
  }
  return frames;
}

function ownerPrefix() {
  return bytesOf(ID3_OWNER + "\0");
}

function isOurPriv(frame) {
  if (frame.id !== "PRIV") return false;
  const prefix = ownerPrefix();
  if (frame.data.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (frame.data[i] !== prefix[i]) return false;
  return true;
}

function makePrivFrame(envelope) {
  const prefix = ownerPrefix();
  const payload = new Uint8Array(prefix.length + envelope.length);
  payload.set(prefix, 0);
  payload.set(envelope, prefix.length);
  const out = new Uint8Array(10 + payload.length);
  out[0] = 0x50;
  out[1] = 0x52;
  out[2] = 0x49;
  out[3] = 0x56; // PRIV
  putSyncSafe(out, 4, payload.length);
  out[8] = 0;
  out[9] = 0;
  out.set(payload, 10);
  return { id: "PRIV", flags: new Uint8Array([0, 0]), data: payload };
}

function buildTag(frames) {
  let total = 0;
  for (const f of frames) total += 10 + f.data.length;
  const out = new Uint8Array(10 + total);
  out[0] = 0x49;
  out[1] = 0x44;
  out[2] = 0x33; // ID3
  out[3] = 4;
  out[4] = 0;
  out[5] = 0;
  putSyncSafe(out, 6, total);
  let pos = 10;
  for (const f of frames) {
    for (let i = 0; i < 4; i++) out[pos + i] = f.id.charCodeAt(i);
    putSyncSafe(out, pos + 4, f.data.length);
    out[pos + 8] = f.flags ? f.flags[0] : 0;
    out[pos + 9] = f.flags ? f.flags[1] : 0;
    out.set(f.data, pos + 10);
    pos += 10 + f.data.length;
  }
  return out;
}

function hasId3(bytes) {
  return bytes.length >= 10 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
}

function id3Read(bytes) {
  if (!hasId3(bytes)) return null;
  const major = bytes[3];
  const flags = bytes[5];
  if (flags & 0x80) return null; // unsynchronisation 标签不解析
  const size = readSyncSafe(bytes, 6);
  let start = 10;
  if (flags & 0x40) {
    if (start + 4 > bytes.length) return null;
    start += readSyncSafe(bytes, start);
  }
  const end = Math.min(bytes.length, 10 + size);
  if (start > end) return null;
  const frames = parseFrames(bytes.subarray(start, end), major);
  const prefix = ownerPrefix();
  let found = null;
  for (const frame of frames) {
    if (!isOurPriv(frame)) continue;
    const hit = tryDecodeEnvelope(frame.data.subarray(prefix.length));
    if (hit) found = hit;
  }
  return found;
}

function id3Write(bytes, envelope) {
  let frames = [];
  let restStart = 0;
  let mergeable = true;
  if (hasId3(bytes)) {
    const major = bytes[3];
    const flags = bytes[5];
    const size = readSyncSafe(bytes, 6);
    if ((major === 3 || major === 4) && !(flags & 0x80) && !(flags & 0x40)) {
      const end = Math.min(bytes.length, 10 + size);
      frames = parseFrames(bytes.subarray(10, end), major).filter((f) => !isOurPriv(f));
      restStart = end + (flags & 0x10 ? 10 : 0); // 跳过可选 footer
    } else {
      mergeable = false;
    }
  }
  const own = makePrivFrame(envelope);
  if (!mergeable) {
    // 现有标签结构暂不支持合并：前置一个只含自家 PRIV 的新标签，原始字节完整保留在后
    return concatBytes([buildTag([own]), bytes]);
  }
  const tag = buildTag([...frames, own]);
  return concatBytes([tag, bytes.subarray(restStart)]);
}

// ---- carriers/aac.js ----
// 裸 AAC（ADTS）没有标签容器：在文件尾追加 [信封][u32 BE 长度]["VDLM"] 尾块。
const TRAILER_MAGIC = "VDLM";

function aacTrailing(envelope) {
  const out = new Uint8Array(envelope.length + 8);
  out.set(envelope, 0);
  putU32BE(out, envelope.length, envelope.length);
  for (let i = 0; i < 4; i++) out[envelope.length + 4 + i] = TRAILER_MAGIC.charCodeAt(i);
  return out;
}

function validFooterLength(bytes) {
  if (bytes.length < 18) return -1;
  if (fourcc(bytes, bytes.length - 4) !== TRAILER_MAGIC) return -1;
  const len = readU32BE(bytes, bytes.length - 8);
  const start = bytes.length - 8 - len;
  if (len <= 0 || start < 0) return -1;
  return len;
}

function aacRead(bytes) {
  const len = validFooterLength(bytes);
  if (len < 0) return null;
  const start = bytes.length - 8 - len;
  return tryDecodeEnvelope(bytes.subarray(start, bytes.length - 8));
}

function aacWrite(bytes, envelope) {
  const len = validFooterLength(bytes);
  let base = bytes;
  if (len > 0 && aacRead(bytes)) base = bytes.subarray(0, bytes.length - 8 - len);
  return concatBytes([base, aacTrailing(envelope)]);
}

// ---- carriers/ts.js ----
// MPEG-TS：文件尾追加私有 PID（0x1F01）的 PES 包（private_stream_1），不改 PAT/PMT，
// 播放器按未引用 PID 忽略，自家读取器按 PID 扫描。
const VDLM_TS_PID = 0x1f01;
const PACKET_SIZE = 188;

function packetPid(bytes, off) {
  return ((bytes[off + 1] & 0x1f) << 8) | bytes[off + 2];
}

function buildPackets(envelope) {
  const pes = new Uint8Array(9 + envelope.length);
  pes[0] = 0;
  pes[1] = 0;
  pes[2] = 1;
  pes[3] = 0xbd; // PES start code + private_stream_1
  putU16BE(pes, 4, 0); // PES_packet_length 未限定
  pes[6] = 0x80;
  pes[7] = 0;
  pes[8] = 0;
  pes.set(envelope, 9);
  const packets = [];
  let off = 0;
  let cc = 0;
  while (off < pes.length) {
    const chunk = pes.subarray(off, Math.min(off + 184, pes.length));
    const pkt = new Uint8Array(PACKET_SIZE).fill(0xff);
    pkt[0] = 0x47;
    pkt[1] = (off === 0 ? 0x40 : 0) | ((VDLM_TS_PID >> 8) & 0x1f);
    pkt[2] = VDLM_TS_PID & 0xff;
    pkt[3] = 0x10 | (cc & 0x0f);
    pkt.set(chunk, 4);
    packets.push(pkt);
    off += chunk.length;
    cc = (cc + 1) & 0x0f;
  }
  return concatBytes(packets);
}

function tsTrailing(envelope) {
  return buildPackets(envelope);
}

function tsRead(bytes) {
  const groups = [];
  let current = null;
  for (let off = 0; off + PACKET_SIZE <= bytes.length; off += PACKET_SIZE) {
    if (bytes[off] !== 0x47) continue;
    if (packetPid(bytes, off) !== VDLM_TS_PID) continue;
    const pusi = (bytes[off + 1] & 0x40) !== 0;
    const afc = (bytes[off + 3] >> 4) & 3;
    if (afc === 2) continue;
    let p = off + 4;
    if (afc === 3) p += 1 + bytes[off + 4];
    if (p >= off + PACKET_SIZE) continue;
    const payload = bytes.subarray(p, off + PACKET_SIZE);
    if (pusi) {
      current = [payload];
      groups.push(current);
    } else if (current) {
      current.push(payload);
    }
  }
  for (let i = groups.length - 1; i >= 0; i--) {
    const data = concatBytes(groups[i]);
    const isPes = data.length >= 9 && data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0xbd;
    const hit = tryDecodeEnvelope(isPes ? data.subarray(9) : data);
    if (hit) return hit;
  }
  return null;
}

function tsWrite(bytes, envelope) {
  const kept = [];
  for (let off = 0; off + PACKET_SIZE <= bytes.length; off += PACKET_SIZE) {
    if (bytes[off] === 0x47 && packetPid(bytes, off) === VDLM_TS_PID) continue;
    kept.push(bytes.subarray(off, off + PACKET_SIZE));
  }
  kept.push(buildPackets(envelope));
  return concatBytes(kept);
}

// ---- range.js ----
// 按需读取版：使用端只提供 { size, read(offset, length) }（同步或 Promise），
// 大文件无需整份载入内存即可定位各容器的 VDLM 私有块。
const MAX_PAYLOAD = 1024 * 1024;
const RANGE_PNG_SIG = [0x89, 0x50, 0x4e, 0x47];

async function read(source, offset, length) {
  const start = Math.max(0, Math.min(offset, Math.max(0, source.size)));
  const len = Math.min(source.size - start, Math.max(0, length));
  if (len <= 0) return new Uint8Array(0);
  const data = await source.read(start, len);
  return data && data.length > len ? data.subarray(0, len) : data || new Uint8Array(0);
}

function ascii(bytes, offset, length) {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] || 0);
  return out;
}

function detectFromHead(head) {
  if (head.length < 4) return null;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpeg";
  if (RANGE_PNG_SIG.every((v, i) => head[i] === v)) return "png";
  if (head.length >= 12 && fourcc(head, 0) === "RIFF" && fourcc(head, 8) === "WEBP") return "webp";
  if (head.length >= 8 && fourcc(head, 4) === "ftyp") return "isobmff";
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) return "mp3";
  if (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) {
    const layer = (head[1] >> 1) & 3;
    return layer === 0 ? "aac" : "mp3";
  }
  return null;
}

async function readJpeg(source) {
  let pos = 2;
  for (let i = 0; i < 512 && pos + 4 <= source.size; i++) {
    const head = await read(source, pos, 4);
    if (head[0] !== 0xff) {
      pos += 1;
      continue;
    }
    let marker = head[1];
    if (marker === 0xff) {
      pos += 1;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) break;
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      pos += 2;
      continue;
    }
    const len = readU16BE(head, 2);
    if (len < 2) break;
    if (marker === 0xef) {
      const payloadLen = len - 2;
      if (payloadLen > MAX_PAYLOAD) return null;
      const payload = await read(source, pos + 4, payloadLen);
      const hit = tryDecodeEnvelope(payload);
      if (hit) return hit;
    }
    pos += 2 + len;
  }
  return null;
}

async function readPng(source) {
  let offset = 8;
  for (let i = 0; i < 20000 && offset + 12 <= source.size; i++) {
    const head = await read(source, offset, 8);
    const length = readU32BE(head, 0);
    const type = ascii(head, 4, 4);
    if (type === "vdLm") {
      if (length <= MAX_PAYLOAD) {
        const payload = await read(source, offset + 8, length);
        const hit = tryDecodeEnvelope(payload);
        if (hit) return hit;
      }
    }
    if (type === "IEND") break;
    offset += 12 + length;
  }
  return null;
}

async function readWebp(source) {
  let offset = 12;
  for (let i = 0; i < 4096 && offset + 8 <= source.size; i++) {
    const head = await read(source, offset, 8);
    const type = ascii(head, 0, 4);
    const length = readU32LE(head, 4);
    if (type === "VDLM") {
      if (length <= MAX_PAYLOAD) {
        const payload = await read(source, offset + 8, length);
        const hit = tryDecodeEnvelope(payload);
        if (hit) return hit;
      }
    }
    offset += 8 + length + (length & 1);
  }
  return null;
}

async function readIsobmff(source) {
  let offset = 0;
  for (let i = 0; i < 512 && offset + 8 <= source.size; i++) {
    const head = await read(source, offset, Math.min(32, source.size - offset));
    let size = readU32BE(head, 0);
    const type = ascii(head, 4, 4);
    let headerSize = 8;
    if (size === 1) {
      if (head.length < 16) break;
      size = readU32BE(head, 8) * 4294967296 + readU32BE(head, 12);
      headerSize = 16;
    } else if (size === 0) {
      size = source.size - offset;
    }
    if (size < headerSize || offset + size > source.size) break;
    if (type === "uuid" && size >= headerSize + 16 && head.length >= headerSize + 16) {
      const uuid = head.subarray(headerSize, headerSize + 16);
      if (uuid.every((v, idx) => v === VDLM_UUID[idx])) {
        const payloadLen = size - headerSize - 16;
        if (payloadLen > 0 && payloadLen <= MAX_PAYLOAD) {
          const payload = await read(source, offset + headerSize + 16, payloadLen);
          const hit = tryDecodeEnvelope(payload);
          if (hit) return hit;
        }
      }
    }
    offset += size;
  }
  return null;
}

async function readMp3(source) {
  const head = await read(source, 0, 10);
  if (head.length < 10 || head[0] !== 0x49 || head[1] !== 0x44 || head[2] !== 0x33) return null;
  const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
  const total = 10 + size;
  if (total > MAX_PAYLOAD) return null;
  const tag = await read(source, 0, total);
  return id3Read(tag);
}

async function readAac(source) {
  if (source.size < 18) return null;
  const foot = await read(source, source.size - 8, 8);
  if (ascii(foot, 4, 4) !== "VDLM") return null;
  const len = readU32BE(foot, 0);
  if (len <= 0 || len > MAX_PAYLOAD || source.size - 8 - len < 0) return null;
  const payload = await read(source, source.size - 8 - len, len);
  return tryDecodeEnvelope(payload);
}

async function readTs(source) {
  const cap = Math.min(source.size, 188 * 1024);
  let start = source.size - cap;
  start -= start % 188;
  const tail = await read(source, start, source.size - start);
  return tsRead(tail);
}

const RANGE_READERS = {
  jpeg: readJpeg,
  png: readPng,
  webp: readWebp,
  isobmff: readIsobmff,
  mp3: readMp3,
  aac: readAac,
  ts: readTs,
};

async function readMetaFromRange(source, format) {
  if (!source || typeof source.read !== "function" || !(source.size > 0)) return null;
  let fmt = format;
  if (!fmt) {
    const head = await read(source, 0, Math.min(12, source.size));
    fmt = detectFromHead(head);
    if (!fmt && head[0] === 0x47 && source.size > 188) {
      const second = await read(source, 188, 1);
      if (second[0] === 0x47) fmt = "ts";
    }
  }
  const reader = RANGE_READERS[fmt];
  if (!reader) return null;
  return reader(source);
}

// ---- index.js ----
const DETECT_PNG_SIG = [0x89, 0x50, 0x4e, 0x47];

function detectFormat(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpeg";
  if (DETECT_PNG_SIG.every((v, i) => bytes[i] === v)) return "png";
  if (bytes.length >= 12 && fourcc(bytes, 0) === "RIFF" && fourcc(bytes, 8) === "WEBP") return "webp";
  if (bytes.length >= 8 && fourcc(bytes, 4) === "ftyp") return "isobmff";
  if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return "mp3";
  if (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
    const layer = (bytes[1] >> 1) & 3;
    return layer === 0 ? "aac" : "mp3";
  }
  if (bytes.length > 188 && bytes[0] === 0x47 && bytes[188] === 0x47) return "ts";
  return null;
}

const READERS = {
  jpeg: jpegRead,
  png: pngRead,
  webp: webpRead,
  isobmff: isobmffRead,
  mp3: id3Read,
  aac: aacRead,
  ts: tsRead,
};

const WRITERS = {
  jpeg: jpegWrite,
  png: pngWrite,
  webp: webpWrite,
  isobmff: isobmffWrite,
  mp3: id3Write,
  aac: aacWrite,
  ts: tsWrite,
};

function readMeta(bytes, format) {
  const fmt = format || detectFormat(bytes);
  const reader = READERS[fmt];
  if (!reader) throw new Error("media-meta: 不支持的格式（" + fmt + "）");
  return reader(bytes);
}

// 整文件改写：图片 / MP3 体积小，直接内存重写；ISOBMFF / AAC / TS 也支持整文件入口
function writeMeta(bytes, data, opts) {
  const fmt = (opts && opts.format) || detectFormat(bytes);
  const writer = WRITERS[fmt];
  if (!writer) throw new Error("media-meta: 不支持的格式（" + fmt + "）");
  const envelope = encodeEnvelope(data, opts);
  return writer(bytes, envelope);
}

// 流式追加块：大文件视频边下边写时，把返回的字节追加到文件末尾即可
function trailingMeta(format, data, opts) {
  const envelope = encodeEnvelope(data, opts);
  if (format === "isobmff") return isobmffTrailing(envelope);
  if (format === "aac") return aacTrailing(envelope);
  if (format === "ts") return tsTrailing(envelope);
  throw new Error("media-meta: 该格式不支持纯追加（" + format + "）");
}

return { concatBytes, readU16BE, putU16BE, readU32BE, putU32BE, readU32LE, putU32LE, fourcc, putFourcc, bytesOf, startsWithBytes, MAGIC, ENVELOPE_VERSION, HEADER_SIZE, encodeEnvelope, isEnvelope, tryDecodeEnvelope, decodeEnvelope, normalizeFields, jpegRead, jpegWrite, pngRead, pngWrite, webpRead, webpWrite, VDLM_UUID, isobmffRead, isobmffTrailing, isobmffWrite, ID3_OWNER, id3Read, id3Write, aacTrailing, aacRead, aacWrite, VDLM_TS_PID, tsTrailing, tsRead, tsWrite, detectFormat, readMeta, writeMeta, trailingMeta };
})();
