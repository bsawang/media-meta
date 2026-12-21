import { concatBytes, readU32BE, putU32BE, fourcc, putFourcc } from "../util.js";
import { tryDecodeEnvelope } from "../core.js";

// MP4 / M4A / AVIF（ISOBMFF）：顶层追加自定义 uuid box，不改动任何已有 box 与 stco/co64 偏移。
// UUID：56444c4d-4d45-4001-8000-56444c4d0001（VDLM 固定注册）
export const VDLM_UUID = new Uint8Array([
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

export function isobmffRead(bytes) {
  let found = null;
  for (const box of parseTopBoxes(bytes)) {
    if (box.type !== "uuid" || !box.isVdlm) continue;
    const hit = tryDecodeEnvelope(bytes.subarray(box.payloadStart, box.end));
    if (hit) found = hit;
  }
  return found;
}

export function isobmffTrailing(envelope) {
  const out = new Uint8Array(8 + 16 + envelope.length);
  putU32BE(out, 0, out.length);
  putFourcc(out, 4, "uuid");
  out.set(VDLM_UUID, 8);
  out.set(envelope, 24);
  return out;
}

export function isobmffWrite(bytes, envelope) {
  // 若末尾已经是自家 uuid box，先裁掉再追加，避免反复写入堆积
  const boxes = parseTopBoxes(bytes);
  const last = boxes[boxes.length - 1];
  let cut = bytes.length;
  if (last && last.type === "uuid" && last.isVdlm && last.end === bytes.length) cut = last.start;
  return concatBytes([bytes.subarray(0, cut), isobmffTrailing(envelope)]);
}
