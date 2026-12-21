import { concatBytes, readU32BE, putU32BE, bytesOf } from "../util.js";
import { tryDecodeEnvelope } from "../core.js";

// MP3：在 ID3v2 标签里写 PRIV 帧，owner 固定为 vdlm，原有帧保留。
export const ID3_OWNER = "vdlm";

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

export function id3Read(bytes) {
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

export function id3Write(bytes, envelope) {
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
