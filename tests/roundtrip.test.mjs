import test from "node:test";
import assert from "node:assert/strict";
import {
  detectFormat,
  readMeta,
  writeMeta,
  trailingMeta,
  encodeEnvelope,
  decodeEnvelope,
  tryDecodeEnvelope,
  normalizeFields,
  VDLM_UUID,
  VDLM_TS_PID,
} from "../src/index.js";

const enc = new TextEncoder();
const dec = new TextDecoder();
const DATA = {
  producer: "video-downloader",
  schema: "vdl.work/1",
  fields: [
    { key: "title", label: "标题", type: "text", group: "作品", value: "测试作品" },
    { key: "author", label: "作者", type: "text", group: "作品", value: "作者A" },
    { key: "desc", label: "文案", type: "text", group: "作品", value: "第一行\n第二行" },
    { key: "tags", label: "标签", type: "list", group: "作品", value: ["#测试", "#下载"] },
    { key: "quality", label: "清晰度", type: "text", group: "下载", value: "1080p" },
  ],
};

function fieldValue(data, key) {
  const hit = normalizeFields(data).find((f) => f.key === key);
  return hit ? hit.value : undefined;
}

function withField(data, key, value) {
  return { ...data, fields: data.fields.map((f) => (f.key === key ? { ...f, value } : f)) };
}

function concat(...parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function u32be(v) {
  return new Uint8Array([(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255]);
}

function u32le(v) {
  return new Uint8Array([v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255]);
}

function indexOfBytes(hay, needle) {
  outer: for (let i = 0; i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function countOccurrences(hay, needle) {
  let n = 0;
  let from = 0;
  for (;;) {
    const at = indexOfBytes(hay.subarray(from), needle);
    if (at < 0) return n;
    n++;
    from += at + 1;
  }
}

function webpChunkTypes(bytes) {
  const types = [];
  let pos = 12;
  while (pos + 8 <= bytes.length) {
    types.push(dec.decode(bytes.subarray(pos, pos + 4)));
    const size = bytes[pos + 4] | (bytes[pos + 5] << 8) | (bytes[pos + 6] << 16) | (bytes[pos + 7] << 24);
    pos += 8 + (size >>> 0) + ((size & 1) >>> 0);
  }
  return types;
}

// ---- JPEG ----
function jpegSeg(marker, payload) {
  const len = payload.length + 2;
  return concat(new Uint8Array([0xff, marker, (len >> 8) & 255, len & 255]), payload);
}

function makeJpeg() {
  const app0 = jpegSeg(0xe0, enc.encode("JFIF\0" + "\x01\x01\x00\x00\x01\x00\x01\x00\x00"));
  const exif = jpegSeg(0xe1, concat(enc.encode("Exif\0\0"), enc.encode("orig-exif")));
  const dqt = jpegSeg(0xdb, new Uint8Array([0, 1, 2, 3]));
  const sos = jpegSeg(0xda, new Uint8Array([0, 0, 0]));
  return concat(new Uint8Array([0xff, 0xd8]), app0, exif, dqt, sos, new Uint8Array([0x12, 0x34, 0xff, 0xd9]));
}

test("JPEG：写入/读取往返，原有 APP0/EXIF 保留且顺序不变", () => {
  const src = makeJpeg();
  assert.equal(detectFormat(src), "jpeg");
  assert.equal(readMeta(src), null);
  const out = writeMeta(src, DATA);
  assert.equal(detectFormat(out), "jpeg");
  const hit = readMeta(out);
  assert.deepEqual(hit.data, DATA);
  assert.equal(hit.version, 1);
  const app0At = indexOfBytes(out, enc.encode("JFIF"));
  const exifAt = indexOfBytes(out, enc.encode("orig-exif"));
  const vdlAt = indexOfBytes(out, enc.encode("VDLM"));
  assert.ok(app0At > 0 && exifAt > app0At && vdlAt > exifAt, "原 APP 段在前，VDLM APP15 追加在后");
  assert.equal(indexOfBytes(out, enc.encode("orig-exif")), exifAt);
  assert.deepEqual(out.subarray(out.length - 4), src.subarray(src.length - 4));
  // 重复写入不堆积
  const out2 = writeMeta(out, withField(DATA, "quality", "720p"));
  assert.equal(countOccurrences(out2, enc.encode("VDLM")), 1);
  assert.equal(fieldValue(readMeta(out2).data, "quality"), "720p");
});

test("JPEG：载荷超过 APP15 单段上限时明确报错", () => {
  const big = withField(DATA, "desc", "x".repeat(66000));
  assert.throws(() => writeMeta(makeJpeg(), big), /65533/);
});

// ---- PNG ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, payload) {
  const typeBytes = enc.encode(type);
  const body = concat(typeBytes, payload);
  return concat(u32be(payload.length), body, u32be(crc32(body)));
}

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makePng() {
  return concat(
    PNG_SIG,
    pngChunk("IHDR", new Uint8Array(13)),
    pngChunk("tEXt", enc.encode("Title\0orig")),
    pngChunk("IDAT", new Uint8Array([9, 8, 7])),
    pngChunk("IEND", new Uint8Array(0))
  );
}

test("PNG：私有 chunk vdLm 写入/读取，原有 chunk 保留", () => {
  const src = makePng();
  assert.equal(detectFormat(src), "png");
  const out = writeMeta(src, DATA);
  assert.deepEqual(readMeta(out).data, DATA);
  const ihdrAt = indexOfBytes(out, enc.encode("IHDR"));
  const textAt = indexOfBytes(out, enc.encode("Title\0orig"));
  const vdlAt = indexOfBytes(out, enc.encode("vdLm"));
  const iendAt = indexOfBytes(out, enc.encode("IEND"));
  assert.ok(ihdrAt > 0 && textAt > ihdrAt && vdlAt > textAt && iendAt > vdlAt, "私有 chunk 在 IEND 前、原有 chunk 之后");
  const out2 = writeMeta(out, DATA);
  assert.equal(countOccurrences(out2, enc.encode("vdLm")), 1);
  assert.equal(indexOfBytes(out2, enc.encode("Title\0orig")) > 0, true);
});

// ---- WebP ----
function webpChunk(type, payload) {
  const pad = payload.length & 1;
  return concat(enc.encode(type), u32le(payload.length), payload, new Uint8Array(pad));
}

function makeWebp() {
  const chunks = concat(
    webpChunk("VP8 ", new Uint8Array([1, 2, 3])),
    webpChunk("EXIF", enc.encode("orig-exif"))
  );
  return concat(enc.encode("RIFF"), u32le(4 + chunks.length), enc.encode("WEBP"), chunks);
}

test("WebP：未知 chunk VDLM 追加，原有 chunk 与 RIFF 长度正确", () => {
  const src = makeWebp();
  assert.equal(detectFormat(src), "webp");
  const out = writeMeta(src, DATA);
  assert.deepEqual(readMeta(out).data, DATA);
  assert.equal(indexOfBytes(out, enc.encode("orig-exif")) > 0, true);
  // RIFF size = 文件长度 - 8
  const riffSize = out[4] | (out[5] << 8) | (out[6] << 16) | (out[7] << 24);
  assert.equal(riffSize >>> 0, out.length - 8);
  const out2 = writeMeta(out, withField(DATA, "quality", "720p"));
  assert.equal(webpChunkTypes(out2).filter((t) => t === "VDLM").length, 1);
  assert.equal(fieldValue(readMeta(out2).data, "quality"), "720p");
});

// ---- ISOBMFF ----
function box(type, payload) {
  return concat(u32be(8 + payload.length), enc.encode(type), payload);
}

function makeMp4() {
  return concat(
    box("ftyp", enc.encode("isom\x00\x00\x02\x00")),
    box("moov", enc.encode("fake-moov")),
    box("mdat", new Uint8Array([1, 2, 3, 4, 5]))
  );
}

test("ISOBMFF：顶层追加 uuid box，不改动已有字节与偏移", () => {
  const src = makeMp4();
  assert.equal(detectFormat(src), "isobmff");
  const out = writeMeta(src, DATA);
  assert.deepEqual(out.subarray(0, src.length), src, "原有字节原样保留");
  assert.deepEqual(readMeta(out).data, DATA);
  assert.deepEqual(out.subarray(src.length + 8, src.length + 24), VDLM_UUID);
  const out2 = writeMeta(out, DATA);
  assert.equal(out2.length, out.length, "重复写入替换尾部 uuid，不堆积");
  assert.equal(fieldValue(readMeta(out2).data, "title"), fieldValue(DATA, "title"));
  // 流式追加块与整文件写结果一致
  const appended = trailingMeta("isobmff", DATA);
  assert.deepEqual(concat(src, appended), out);
});

test("ISOBMFF：原有 moov 里的 ilst/Exif 等不受影响", () => {
  const moovPayload = concat(enc.encode("udta/meta/ilst"), enc.encode("orig-title"));
  const src = concat(box("ftyp", enc.encode("mp42")), box("moov", moovPayload));
  const out = writeMeta(src, DATA);
  assert.equal(indexOfBytes(out, enc.encode("orig-title")) > 0, true);
  assert.deepEqual(out.subarray(0, src.length), src);
});

// ---- MP3 / ID3 ----
function syncSafe(n) {
  return new Uint8Array([(n >>> 21) & 0x7f, (n >>> 14) & 0x7f, (n >>> 7) & 0x7f, n & 0x7f]);
}

function id3Frame(id, data, major = 4) {
  return concat(enc.encode(id), major === 4 ? syncSafe(data.length) : u32be(data.length), new Uint8Array([0, 0]), data);
}

function id3Tag(frames, major = 4) {
  const body = concat(...frames);
  return concat(enc.encode("ID3"), new Uint8Array([major, 0, 0]), syncSafe(body.length), body);
}

const MP3_AUDIO = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x11, 0x22, 0x33]);

test("MP3：无原标签时前置 ID3v2.4 + PRIV 帧，音频字节保留", () => {
  assert.equal(detectFormat(MP3_AUDIO), "mp3");
  const out = writeMeta(MP3_AUDIO, DATA);
  assert.deepEqual(readMeta(out).data, DATA);
  assert.deepEqual(out.subarray(out.length - MP3_AUDIO.length), MP3_AUDIO);
  const out2 = writeMeta(out, withField(DATA, "quality", "720p"));
  assert.equal(countOccurrences(out2, enc.encode("PRIV")), 1);
  assert.equal(fieldValue(readMeta(out2).data, "quality"), "720p");
});

test("MP3：已有 ID3v2.4 标签时保留原帧并追加 PRIV", () => {
  const titleFrame = id3Frame("TIT2", enc.encode("\x03原标题"));
  const src = concat(id3Tag([titleFrame], 4), MP3_AUDIO);
  const out = writeMeta(src, DATA);
  assert.deepEqual(readMeta(out).data, DATA);
  assert.equal(indexOfBytes(out, enc.encode("TIT2")) > 0, true);
  assert.equal(indexOfBytes(out, enc.encode("原标题")) > 0, true);
  assert.deepEqual(out.subarray(out.length - MP3_AUDIO.length), MP3_AUDIO);
  // 原有 TIT2 帧仍在且只有一帧 PRIV
  assert.equal(countOccurrences(out, enc.encode("PRIV")), 1);
});

test("MP3：已有 ID3v2.3 标签时转换为 v2.4 并保留原帧", () => {
  const titleFrame = id3Frame("TIT2", enc.encode("old-title"), 3);
  const src = concat(id3Tag([titleFrame], 3), MP3_AUDIO);
  const out = writeMeta(src, DATA);
  assert.equal(out[3], 4);
  assert.equal(indexOfBytes(out, enc.encode("old-title")) > 0, true);
  assert.deepEqual(readMeta(out).data, DATA);
});

// ---- AAC ----
const AAC_RAW = new Uint8Array([0xff, 0xf1, 0x50, 0x80, 0x01, 0x02, 0x03]);

test("AAC：尾部追加 [信封][长度][VDLM]，可重复写入", () => {
  assert.equal(detectFormat(AAC_RAW), "aac");
  const out = writeMeta(AAC_RAW, DATA);
  assert.deepEqual(readMeta(out).data, DATA);
  assert.deepEqual(out.subarray(0, AAC_RAW.length), AAC_RAW);
  assert.equal(dec.decode(out.subarray(out.length - 4)), "VDLM");
  const out2 = writeMeta(out, withField(DATA, "quality", "720p"));
  assert.equal(fieldValue(readMeta(out2).data, "quality"), "720p");
  assert.equal(countOccurrences(out2, enc.encode("VDLM")), 2, "信封 magic + 尾块 magic 各一处");
  const appended = trailingMeta("aac", DATA);
  assert.deepEqual(concat(AAC_RAW, appended), out);
});

// ---- TS ----
function tsPacket(pid, payload, pusi = false) {
  const pkt = new Uint8Array(188).fill(0xff);
  pkt[0] = 0x47;
  pkt[1] = (pusi ? 0x40 : 0) | ((pid >> 8) & 0x1f);
  pkt[2] = pid & 0xff;
  pkt[3] = 0x10;
  pkt.set(payload, 4);
  return pkt;
}

function makeTs() {
  return concat(
    tsPacket(0x0100, new Uint8Array([0x11, 0x22, 0x33])),
    tsPacket(0x0101, new Uint8Array([0x44, 0x55]))
  );
}

test("TS：追加私有 PID PES 包，原有包保留且重复写入不堆积", () => {
  const src = makeTs();
  assert.equal(detectFormat(src), "ts");
  const out = writeMeta(src, DATA);
  assert.deepEqual(readMeta(out).data, DATA);
  assert.deepEqual(out.subarray(0, src.length), src);
  assert.equal(out.length % 188, 0);
  const appended = trailingMeta("ts", DATA);
  assert.deepEqual(concat(src, appended), out);
  const out2 = writeMeta(out, withField(DATA, "quality", "720p"));
  assert.equal(fieldValue(readMeta(out2).data, "quality"), "720p");
  // 旧 VDLM 包被移除：总长度只取决于新载荷
  assert.equal(out2.length, src.length + trailingMeta("ts", withField(DATA, "quality", "720p")).length);
  const lastPkt = out2.length - 188;
  assert.equal(out2[lastPkt], 0x47);
  assert.equal(out2[lastPkt + 1] & 0x1f, (VDLM_TS_PID >> 8) & 0x1f);
  assert.equal(out2[lastPkt + 2], VDLM_TS_PID & 0xff);
});

// ---- 信封与检测 ----
test("信封：非法 magic / 截断 / 非对象 / 未知版本都安全返回 null", () => {
  assert.equal(tryDecodeEnvelope(new Uint8Array(0)), null);
  assert.equal(tryDecodeEnvelope(enc.encode("NOPE1234567890")), null);
  const env = encodeEnvelope(DATA);
  assert.deepEqual(decodeEnvelope(env).data, DATA);
  assert.equal(tryDecodeEnvelope(env.subarray(0, env.length - 1)), null);
  const unknown = env.slice();
  unknown[4] = 99;
  assert.equal(tryDecodeEnvelope(unknown), null);
  assert.throws(() => encodeEnvelope([1, 2, 3]), /对象/);
});

test("detectFormat：未知字节返回 null", () => {
  assert.equal(detectFormat(new Uint8Array([1, 2, 3, 4])), null);
  assert.equal(detectFormat(new Uint8Array(0)), null);
});

test("normalizeFields：按标准字段表清洗，非法项跳过、缺省值补齐", () => {
  const fields = normalizeFields({
    fields: [
      { label: "标题", value: "标题A" },
      { key: "k", label: " 标签 ", type: "list", group: "作品", value: ["a", "b"] },
      { label: "", value: "无标签" },
      { label: "对象值", value: { a: 1 } },
      { label: "未知类型", type: "mystery", value: 3 },
      "not-object",
    ],
  });
  assert.equal(fields.length, 3);
  assert.deepEqual(fields[0], { key: "", label: "标题", type: "text", group: "", value: "标题A" });
  assert.equal(fields[1].key, "k");
  assert.equal(fields[1].label, "标签");
  assert.equal(fields[1].type, "list");
  assert.equal(fields[2].type, "mystery");
  assert.deepEqual(normalizeFields({}), []);
  assert.deepEqual(normalizeFields(null), []);
});
