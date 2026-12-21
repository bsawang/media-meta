import { concatBytes, readU32BE, putU32BE, fourcc } from "../util.js";
import { tryDecodeEnvelope } from "../core.js";

// 裸 AAC（ADTS）没有标签容器：在文件尾追加 [信封][u32 BE 长度]["VDLM"] 尾块。
const TRAILER_MAGIC = "VDLM";

export function aacTrailing(envelope) {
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

export function aacRead(bytes) {
  const len = validFooterLength(bytes);
  if (len < 0) return null;
  const start = bytes.length - 8 - len;
  return tryDecodeEnvelope(bytes.subarray(start, bytes.length - 8));
}

export function aacWrite(bytes, envelope) {
  const len = validFooterLength(bytes);
  let base = bytes;
  if (len > 0 && aacRead(bytes)) base = bytes.subarray(0, bytes.length - 8 - len);
  return concatBytes([base, aacTrailing(envelope)]);
}
