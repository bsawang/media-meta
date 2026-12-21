import { concatBytes, readU16BE, putU16BE } from "../util.js";
import { tryDecodeEnvelope } from "../core.js";

// JPEG：在现有 APPn 之后插一个 APP15（0xFFEF）段，原有 EXIF/XMP 等原样保留。
const APP15 = 0xef;
const MAX_SEGMENT_PAYLOAD = 65533;

function isApp(marker) {
  return marker >= 0xe0 && marker <= 0xef;
}

export function jpegRead(bytes) {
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

export function jpegWrite(bytes, envelope) {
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
