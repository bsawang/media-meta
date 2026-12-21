// 字节读写小工具：不依赖任何运行时 API，浏览器与 Node 通用。

export function concatBytes(list) {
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

export function readU16BE(b, o) {
  return ((b[o] << 8) | b[o + 1]) >>> 0;
}

export function putU16BE(b, o, v) {
  b[o] = (v >>> 8) & 255;
  b[o + 1] = v & 255;
}

export function readU32BE(b, o) {
  return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
}

export function putU32BE(b, o, v) {
  b[o] = (v >>> 24) & 255;
  b[o + 1] = (v >>> 16) & 255;
  b[o + 2] = (v >>> 8) & 255;
  b[o + 3] = v & 255;
}

export function readU32LE(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}

export function putU32LE(b, o, v) {
  b[o] = v & 255;
  b[o + 1] = (v >>> 8) & 255;
  b[o + 2] = (v >>> 16) & 255;
  b[o + 3] = (v >>> 24) & 255;
}

export function fourcc(b, o) {
  return String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
}

export function putFourcc(b, o, s) {
  for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i);
}

export function bytesOf(str) {
  return new TextEncoder().encode(str);
}

export function startsWithBytes(bytes, prefix) {
  if (!bytes || bytes.length < prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) if (bytes[i] !== prefix[i]) return false;
  return true;
}
