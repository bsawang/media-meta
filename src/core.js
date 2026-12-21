import { readU32BE, putU32BE } from "./util.js";

// 统一信封：magic(4) + version(1) + flags(1) + payloadLen(4) + UTF-8 JSON
export const MAGIC = "VDLM";
export const ENVELOPE_VERSION = 1;
export const HEADER_SIZE = 10;

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: false });

export function encodeEnvelope(data, opts) {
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

export function isEnvelope(bytes) {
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
export function tryDecodeEnvelope(bytes) {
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

export function decodeEnvelope(bytes) {
  const hit = tryDecodeEnvelope(bytes);
  if (!hit) throw new Error("media-meta: 不是有效的 VDLM 信封或版本不受支持");
  return hit;
}

// 标准载荷里的有序字段表：使用端只按 label/value/type/group 渲染，不关心采集端 schema
export function normalizeFields(data) {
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
