import { test } from "node:test";
import assert from "node:assert/strict";
import { writeMeta, trailingMeta, readMetaFromRange } from "../src/index.js";

const DATA = {
  producer: "test",
  fields: [{ label: "标题", value: "测试" }],
};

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

function u16be(v) {
  return new Uint8Array([(v >>> 8) & 255, v & 255]);
}

function enc(s) {
  return new TextEncoder().encode(s);
}

function box(type, payload) {
  return concat(u32be(8 + payload.length), enc(type), payload);
}

function pngChunk(type, data) {
  return concat(u32be(data.length), enc(type), data, new Uint8Array(4));
}

function makeJpeg() {
  const app0 = concat(new Uint8Array([0xff, 0xe0]), u16be(6), enc("JFIF\x00"));
  return concat(new Uint8Array([0xff, 0xd8]), app0, new Uint8Array([0xff, 0xda, 0, 4, 0, 0]), new Uint8Array([1, 2, 0xff, 0xd9]));
}

function makePng() {
  return concat(
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", new Uint8Array(13)),
    pngChunk("IDAT", new Uint8Array([1, 2, 3])),
    pngChunk("IEND", new Uint8Array(0))
  );
}

function makeWebp() {
  const vp8 = concat(enc("VP8 "), u32le(3), new Uint8Array([1, 2, 3, 0]));
  const body = concat(enc("WEBP"), vp8);
  return concat(enc("RIFF"), u32le(body.length), body);
}

function makeMp4() {
  return concat(box("ftyp", enc("isom\x00\x00\x02\x00")), box("mdat", new Uint8Array([1, 2, 3, 4])));
}

function makeMp3() {
  return concat(new Uint8Array([0xff, 0xfb, 0x90, 0x64]), new Uint8Array(64));
}

function makeAac() {
  return concat(new Uint8Array([0xff, 0xf1, 0x50, 0x80]), new Uint8Array(64));
}

function makeTs() {
  const pkt = new Uint8Array(188).fill(0xff);
  pkt[0] = 0x47;
  pkt[1] = 0x00;
  pkt[2] = 0x00;
  pkt[3] = 0x10;
  return concat(pkt, pkt);
}

function sourceOf(bytes) {
  return {
    size: bytes.length,
    async read(offset, length) {
      const start = Math.max(0, Math.min(offset, bytes.length));
      return bytes.slice(start, start + Math.max(0, length));
    },
  };
}

const CASES = [
  ["jpeg", () => writeMeta(makeJpeg(), DATA)],
  ["png", () => writeMeta(makePng(), DATA)],
  ["webp", () => writeMeta(makeWebp(), DATA)],
  ["isobmff", () => concat(makeMp4(), trailingMeta("isobmff", DATA))],
  ["mp3", () => writeMeta(makeMp3(), DATA)],
  ["aac", () => concat(makeAac(), trailingMeta("aac", DATA))],
  ["ts", () => concat(makeTs(), trailingMeta("ts", DATA))],
];

for (const [fmt, make] of CASES) {
  test(`按需读取：${fmt}`, async () => {
    const bytes = make();
    const hit = await readMetaFromRange(sourceOf(bytes));
    assert.ok(hit, fmt + " 应读出信封");
    assert.deepEqual(hit.data, DATA);
  });
}

test("按需读取：同步 RangeSource 与显式 format 也可用", async () => {
  const bytes = writeMeta(makeJpeg(), DATA);
  const source = {
    size: bytes.length,
    read(offset, length) {
      return bytes.slice(offset, offset + length);
    },
  };
  const hit = await readMetaFromRange(source, "jpeg");
  assert.equal(hit.data.fields[0].value, "测试");
});

test("按需读取：无 VDLM / 空源 / 未知格式返回 null", async () => {
  assert.equal(await readMetaFromRange(sourceOf(makePng())), null);
  assert.equal(await readMetaFromRange(sourceOf(new Uint8Array([1, 2, 3]))), null);
  assert.equal(await readMetaFromRange(sourceOf(new Uint8Array(0))), null);
  assert.equal(await readMetaFromRange(null), null);
});
