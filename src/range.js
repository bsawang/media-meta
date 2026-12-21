import { readU16BE, readU32BE, readU32LE, fourcc } from "./util.js";
import { tryDecodeEnvelope } from "./core.js";
import { id3Read } from "./carriers/id3.js";
import { tsRead } from "./carriers/ts.js";
import { VDLM_UUID } from "./carriers/isobmff.js";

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

export async function readMetaFromRange(source, format) {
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
