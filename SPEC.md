# media-meta 规范

跨项目媒体文件私有元数据内嵌规范。目标：在**不破坏、不覆盖**媒体文件原有元数据的前提下，开辟一块应用私有的独立数据块，用来记录采集/下载时的作品信息，并让使用本规范的各项目都能读写。

- 规范版本：信封 v1（payload 标准形式为自描述字段表，见 §2）
- 参考实现：`src/`（零依赖 ESM），构建产物 `dist/media-meta.js`、`dist/media-meta.iife.js`
- 命名空间标识统一使用 `VDLM`

## 1. 信封格式

所有容器载体里存放的都是同一个二进制信封：

| 偏移 | 长度 | 字段 | 说明 |
|---|---|---|---|
| 0 | 4 | magic | ASCII `VDLM`（`56 44 4C 4D`） |
| 4 | 1 | version | 信封版本，当前为 `1` |
| 5 | 1 | flags | 保留位，当前为 `0` |
| 6 | 4 | payloadLen | JSON 字节数，大端 u32 |
| 10 | payloadLen | payload | UTF-8 JSON 对象（不允许数组/标量） |

读取规则：
- magic 不符、version 不等于已知版本、长度越界、JSON 解析失败、payload 非对象 → 视为**没有元数据**（返回 `null`，不抛错、不破坏原文件）。
- 同一文件出现多个本规范数据块时，取**最后一个**有效块。
- 写入规则：同一文件只保留一个当前块；图片/MP3 覆盖旧块；ISOBMFF/AAC/TS 追加新块并在可能时裁掉尾部旧块。

## 2. 载荷标准形式：自描述字段表

`payload` 必须是 UTF-8 JSON 对象，并采用下面这套**自描述字段表**作为标准形式。采集端决定存哪些字段、标签、顺序；使用端只按本规范读取字段表并渲染，**不依赖任何采集端的 schema 或字段名**。

```json
{
  "producer": "video-downloader",
  "schema": "vdl.work/1",
  "fields": [
    { "key": "title", "label": "标题", "type": "text", "group": "作品", "value": "完整标题" },
    { "key": "author", "label": "作者", "type": "text", "group": "作品", "value": "作者名" },
    { "key": "tags", "label": "标签", "type": "list", "group": "作品", "value": ["#标签一", "#标签二"] },
    { "key": "url", "label": "来源地址", "type": "url", "group": "作品", "value": "https://..." }
  ]
}
```

顶层字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `fields` | 是 | 有序字段表（数组）；缺失或为空视为无可展示信息，不报错 |
| `producer` | 否 | 采集端标识（程序名/版本），仅作溯源，使用端不据此分支 |
| `schema` | 否 | 采集端自用的字段表版本标识；仅作溯源，使用端**不得**依赖它选择解析逻辑 |

`fields` 每一项：

| 字段 | 必填 | 说明 |
|---|---|---|
| `label` | 是 | 展示名称，由采集端定义（如「标题」「作者」），使用端原样显示 |
| `value` | 是 | `string` / `number` / `boolean` / 标量数组；其他类型按非法项跳过 |
| `key` | 否 | 采集端内部键，供程序读取；使用端不需要认识 |
| `type` | 否 | 展示提示：`text`（默认）/ `url` / `datetime` / `number` / `list`；不认识按 `text` 处理 |
| `group` | 否 | 分组标题；同一 `group` 的字段归为一组展示，空值归默认组 |

读取规则：

- 使用端只依赖本规范：读信封 → 取 `fields` → 按数组顺序、`group` 分组、`label` + `value` 渲染。
- 忽略不认识的顶层字段与字段项属性；单条字段缺 `label` 或 `value` 类型非法时跳过该条，不影响其余字段。
- 采集端增删字段、改标签、调顺序都不需要修改使用端；切换不同采集端/使用端仍可互相读取。
- 不要往 payload 里塞二进制或超大内容（JPEG 单块上限见 §3.1）。

## 3. 容器载体

统一原则：**只新增本规范的块，不改写已有元数据块，不重新编码媒体数据**。

### 3.1 JPEG

- 载体：新增一个 **APP15** 段（marker `0xFFEF`），段载荷 = 信封。
- 写入：插在文件头 SOI 之后所有连续 APPn 段（`0xFFE0`–`0xFFEF`）之后、其余段之前；已有 EXIF/XMP/ICC 等原样保留且顺序不变；已存在的自家 APP15 段先丢弃。
- 读取：扫描 SOS/EOI 之前的段，取最后一个有效 APP15 信封。
- 限制：单段载荷上限 65533 字节（`payloadLen` 超过则写入报错）。

### 3.2 PNG

- 载体：私有 ancillary chunk，类型 **`vdLm`**（ancillary + private + reserved + safe-to-copy），数据 = 信封。
- 写入：插在 `IEND` 之前；丢弃已有 `vdLm` chunk；CRC32 按 PNG 规范计算（type + data）。
- 读取：遍历 chunk，取最后一个有效 `vdLm`。

### 3.3 WebP

- 载体：RIFF 未知 chunk，FourCC **`VDLM`**，数据 = 信封，奇数长度补 1 字节 `0x00`。
- 写入：追加在现有 chunk 之后，只更新 RIFF 总长度字段（`fileSize - 8`）；丢弃已有 `VDLM` chunk；原有 `EXIF` / `XMP ` 等 chunk 原样保留。
- 读取：遍历 RIFF chunk，取最后一个有效 `VDLM`。
- 依据：WebP 容器规范要求读取器忽略未知 chunk。

### 3.4 MP4 / M4A / AVIF（ISOBMFF）

- 载体：顶层 **`uuid` box**（ISO/IEC 14496-12 标准扩展机制），usertype 固定：

  ```
  56444c4d-4d45-4001-8000-56444c4d0001
  字节：56 44 4C 4D 4D 45 40 01 80 00 56 44 4C 4D 00 01
  ```

  box 载荷（usertype 之后）= 信封。
- 写入：**追加在文件末尾**。不修改 `moov`、`ilst`、`Exif`、`XMP` 等已有 box，不改变 `stco/co64` 偏移，适合大文件边下边写。若最后一个顶层 box 已是自家 `uuid` box，先裁掉再追加。
- 读取：遍历顶层 box，找 `uuid` + 上述 usertype，取最后一个有效信封。
- 流式写入：`trailingMeta("isobmff", data)` 直接返回要追加到文件尾的完整 box 字节。

### 3.5 MP3

- 载体：ID3v2 标签内的 **`PRIV` 帧**，owner identifier 固定 `vdlm\0`，私有数据 = 信封。
- 写入：
  - 无 ID3v2 标签：前置一个 ID3v2.4 标签（仅含自家 `PRIV` 帧）。
  - 已有 ID3v2.3 / v2.4 且未置 unsynchronisation / extended header 标志：解析并保留原有帧（转为 v2.4 帧长编码），丢弃旧自家 `PRIV`，追加新 `PRIV`，重建标签。
  - 其它情况（v2.2、unsync、extended header 等）：前置一个只含自家 `PRIV` 的新标签，原始字节完整保留在后（此时播放器若只读首个标签，可能看不到原标签内容；本规范优先保证数据不丢）。
- 读取：解析首个 ID3v2 标签，找 owner 为 `vdlm` 的 `PRIV` 帧，取最后一个有效信封。

### 3.6 裸 AAC（ADTS）

- 载体：文件尾尾块：

  ```
  [信封][u32 BE 信封长度]["VDLM"]
  ```

- 写入：若尾部已有有效尾块先裁掉，再追加新尾块。
- 读取：检查文件末尾 4 字节为 `VDLM`，读倒数第 8..4 字节的长度，向前取出信封并校验。
- 流式写入：`trailingMeta("aac", data)` 返回要追加的尾块字节。

### 3.7 MPEG-TS

- 载体：文件尾追加私有 PID **`0x1F01`** 的 TS 包（188 字节/包），每包仅用 payload（adaptation_field_control = 1），首包置 `payload_unit_start_indicator = 1`，未用区域填 `0xFF`；payload 开头是 9 字节 PES 头（`00 00 01 BD` + `PES_packet_length=0` + `80 00 00`），其后是信封。
- 写入：过滤掉已有 PID `0x1F01` 的包，再追加新包；不修改 PAT/PMT，播放器按未引用 PID 忽略。
- 读取：按 188 字节扫描 PID `0x1F01` 的包，按 PUSI 分组，倒序找最后一个能解出信封的组。
- 流式写入：`trailingMeta("ts", data)` 返回要追加的完整 TS 包字节。

### 3.8 标识符汇总

| 项 | 值 |
|---|---|
| 信封 magic | `VDLM` |
| ISOBMFF usertype | `56444c4d-4d45-4001-8000-56444c4d0001` |
| PNG chunk | `vdLm` |
| WebP chunk | `VDLM` |
| ID3 PRIV owner | `vdlm` |
| TS 私有 PID | `0x1F01` |
| AAC 尾块 magic | `VDLM` |

## 4. API 约定

入口模块 `src/index.js`（单文件产物同名导出）：

```js
detectFormat(bytes): "jpeg"|"png"|"webp"|"isobmff"|"mp3"|"aac"|"ts"|null
readMeta(bytes, format?): { version, flags, data } | null
readMetaFromRange(source, format?): Promise<{ version, flags, data } | null>
  // source = { size, read(offset, length) => Uint8Array | Promise<Uint8Array> }，大文件按需读取
writeMeta(bytes, data, { format?, version?, flags? }): Uint8Array
trailingMeta(format, data, { version?, flags? }): Uint8Array  // 仅 isobmff / aac / ts
encodeEnvelope(data, opts?): Uint8Array
decodeEnvelope(bytes): { version, flags, data }               // 失败抛错
tryDecodeEnvelope(bytes): { version, flags, data } | null
normalizeFields(data): Array<{ key, label, type, group, value }>  // 标准字段表清洗，非法项跳过
```

- `bytes` 一律为 `Uint8Array`；`source` 为 `{ size, read(offset, length) }` 的按需读取接口（同步/异步均可），`readMetaFromRange` 只读取定位私有块所需的片段。
- `writeMeta` 对图片 / MP3 返回整文件新字节（内存改写）；对 ISOBMFF / AAC / TS 也支持整文件调用，但大文件建议只用 `trailingMeta` 取追加字节。
- IIFE 产物导出为全局 `VDLMeta` 对象，方法名相同。

## 5. 版本演进

- **信封版本**：布局不兼容变更时递增 `version`；读取端遇到未知版本按“无元数据”跳过，不报错、不破坏文件。
- **字段表**：`fields` 的结构（label/value/type/group）属于本规范 v1，保持稳定；采集端自己的 `schema` 标识可自由演进，使用端不据此分支。
- 标识符（magic / UUID / chunk 名 / PID / owner）**永久固定**，不随版本变化。

## 6. 兼容性与边界

- 只新增/追加私有块，不重新编码媒体数据，原有 EXIF/XMP/ilst/ID3 原样保留。
- 第三方工具重写元数据时可能丢弃不认识的私有块；这是私有块的固有代价。
- 操作系统资源管理器与通用播放器不显示本规范数据块，只有遵循本规范的软件能读。
- 某些容器（AVIF/WebP 等）的严格校验器可能对未知块/未知 box 给出警告，但按规范应忽略。
- JPEG 单块上限 65533 字节；其余容器无此限制，但仍建议 payload 保持精简。

## 7. 验收

- 单元测试（`npm test`）覆盖：信封往返、非法信封跳过、7 种格式写入/读取往返、原有元数据保留、重复写入不堆积、流式追加块与整文件写等价。
- 真实样本验收建议用 `exiftool` / `ffprobe` 确认原文件可正常打开、原元数据仍在，且本规范块可由参考实现读出。
