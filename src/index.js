import { encodeEnvelope, tryDecodeEnvelope, decodeEnvelope, normalizeFields, MAGIC, ENVELOPE_VERSION } from "./core.js";
import { fourcc } from "./util.js";
import { jpegRead, jpegWrite } from "./carriers/jpeg.js";
import { pngRead, pngWrite } from "./carriers/png.js";
import { webpRead, webpWrite } from "./carriers/webp.js";
import { isobmffRead, isobmffWrite, isobmffTrailing, VDLM_UUID } from "./carriers/isobmff.js";
import { id3Read, id3Write, ID3_OWNER } from "./carriers/id3.js";
import { aacRead, aacWrite, aacTrailing } from "./carriers/aac.js";
import { tsRead, tsWrite, tsTrailing, VDLM_TS_PID } from "./carriers/ts.js";
import { readMetaFromRange } from "./range.js";

const DETECT_PNG_SIG = [0x89, 0x50, 0x4e, 0x47];

export function detectFormat(bytes) {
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

export function readMeta(bytes, format) {
  const fmt = format || detectFormat(bytes);
  const reader = READERS[fmt];
  if (!reader) throw new Error("media-meta: 不支持的格式（" + fmt + "）");
  return reader(bytes);
}

// 整文件改写：图片 / MP3 体积小，直接内存重写；ISOBMFF / AAC / TS 也支持整文件入口
export function writeMeta(bytes, data, opts) {
  const fmt = (opts && opts.format) || detectFormat(bytes);
  const writer = WRITERS[fmt];
  if (!writer) throw new Error("media-meta: 不支持的格式（" + fmt + "）");
  const envelope = encodeEnvelope(data, opts);
  return writer(bytes, envelope);
}

// 流式追加块：大文件视频边下边写时，把返回的字节追加到文件末尾即可
export function trailingMeta(format, data, opts) {
  const envelope = encodeEnvelope(data, opts);
  if (format === "isobmff") return isobmffTrailing(envelope);
  if (format === "aac") return aacTrailing(envelope);
  if (format === "ts") return tsTrailing(envelope);
  throw new Error("media-meta: 该格式不支持纯追加（" + format + "）");
}

export {
  encodeEnvelope,
  tryDecodeEnvelope,
  decodeEnvelope,
  normalizeFields,
  readMetaFromRange,
  MAGIC,
  ENVELOPE_VERSION,
  VDLM_UUID,
  ID3_OWNER,
  VDLM_TS_PID,
};
