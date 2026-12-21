// 把 src 下的 ESM 模块按固定拓扑序拼成单文件产物：
//   dist/media-meta.js       ESM（export 全部符号）
//   dist/media-meta.iife.js  var VDLMeta = (function(){ ... return {...} })();
// 两者均为零依赖；iife 版可直接被其它项目的单文件构建拼接（无顶层命名冲突）。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const ORDER = [
  "util.js",
  "core.js",
  "carriers/jpeg.js",
  "carriers/png.js",
  "carriers/webp.js",
  "carriers/isobmff.js",
  "carriers/id3.js",
  "carriers/aac.js",
  "carriers/ts.js",
  "range.js",
  "index.js",
];

const DECL = /^(?:const|let|var|function|class)\s+([A-Za-z_$][\w$]*)/;
const EXPORT_DECL = /^export\s+(?:function|const|let|var|class)\s+([A-Za-z_$][\w$]*)/gm;

function stripModuleSyntax(source, file, exported, declared) {
  const lines = source.split("\n");
  const out = [];
  let inExportBlock = false;
  for (const line of lines) {
    if (inExportBlock) {
      if (/^\s*\}\s*;?\s*$/.test(line)) inExportBlock = false;
      continue;
    }
    if (/^\s*import\s/.test(line)) continue;
    if (/^\s*export\s*\{/.test(line)) {
      if (!/\}\s*;?\s*$/.test(line)) inExportBlock = true;
      continue;
    }
    out.push(line.replace(/^(\s*)export\s+/, "$1"));
  }
  const code = out.join("\n");
  for (const m of source.matchAll(EXPORT_DECL)) exported.add(m[1]);
  for (const line of code.split("\n")) {
    const m = line.match(DECL);
    if (!m) continue;
    if (declared.has(m[1])) throw new Error(`顶层重复声明 ${m[1]}: ${declared.get(m[1])} 与 ${file}`);
    declared.set(m[1], file);
  }
  return code.trim();
}

export function buildBundle() {
  const chunks = [];
  const exported = new Set();
  const declared = new Map();
  for (const rel of ORDER) {
    const file = path.join(ROOT, "src", rel);
    const code = stripModuleSyntax(readFileSync(file, "utf8"), rel, exported, declared);
    chunks.push(`// ---- ${rel} ----\n${code}`);
  }
  return { body: chunks.join("\n\n"), names: [...exported] };
}

const { body, names } = buildBundle();
mkdirSync(path.join(ROOT, "dist"), { recursive: true });

const esm = `// media-meta 单文件 ESM（自动生成，勿手改）\n${body}\n\nexport { ${names.join(", ")} };\n`;
writeFileSync(path.join(ROOT, "dist", "media-meta.js"), esm, "utf8");

const iife =
  `// media-meta 单文件 IIFE（自动生成，勿手改）\n` +
  `var VDLMeta = (function () {\n"use strict";\n${body}\n\nreturn { ${names.join(", ")} };\n})();\n`;
writeFileSync(path.join(ROOT, "dist", "media-meta.iife.js"), iife, "utf8");

console.log(`built dist/media-meta.js (${(esm.length / 1024).toFixed(1)} KB), dist/media-meta.iife.js (${(iife.length / 1024).toFixed(1)} KB)`);
