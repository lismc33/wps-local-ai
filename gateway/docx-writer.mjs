/*
 * docx-writer.mjs — 零依赖最小 docx 生成器（ZIP store + OOXML 三件套）。
 *
 * 用途：cowork 网关把本地模型正文落成磁盘 .docx，再交给 WPS 客户端的
 * draftTool.deliver（raw_path → out_path → InsertFile 写入当前绑定文档）。
 *
 * 只产出能被 Word / WPS / python-docx 正常打开的最小包：
 *   [Content_Types].xml / _rels/.rels / word/document.xml
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/* ------------------------------ CRC32 ------------------------------ */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/* ------------------------------ ZIP(store) ------------------------------ */
function dosTime(date = new Date()) {
  const time = ((date.getHours() & 0x1f) << 11) | ((date.getMinutes() & 0x3f) << 5) | ((date.getSeconds() >> 1) & 0x1f);
  const day = (((date.getFullYear() - 1980) & 0x7f) << 9) | (((date.getMonth() + 1) & 0x0f) << 5) | (date.getDate() & 0x1f);
  return { time, day };
}

/** @param {{name: string, data: Buffer}[]} entries */
export function zipStore(entries) {
  const { time, day } = dosTime();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const crc = crc32(e.data);
    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);          // method = store
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(e.data.length, 18);
    local.writeUInt32LE(e.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    locals.push(local, e.data);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(day, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(e.data.length, 20);
    central.writeUInt32LE(e.data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);
    centrals.push(central);

    offset += local.length + e.data.length;
  }

  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...locals, centralBuf, eocd]);
}

/* ------------------------------ OOXML ------------------------------ */
function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

/** 把纯文本切成段落；支持 # 标题、- 列表项、**粗体**。 */
function paragraphsFromText(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    if (!line.trim()) { out.push({ kind: "empty" }); continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { out.push({ kind: "heading", level: h[1].length, text: h[2] }); continue; }
    const li = /^\s*[-*+]\s+(.*)$/.exec(line);
    if (li) { out.push({ kind: "list", text: li[1] }); continue; }
    out.push({ kind: "para", text: line });
  }
  return out;
}

function runsXml(text) {
  // 处理 **粗体**
  const parts = String(text).split(/(\*\*[^*]+\*\*)/g).filter((p) => p !== "");
  if (!parts.length) return `<w:r><w:t xml:space="preserve"></w:t></w:r>`;
  return parts.map((p) => {
    if (p.startsWith("**") && p.endsWith("**") && p.length > 4) {
      return `<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${esc(p.slice(2, -2))}</w:t></w:r>`;
    }
    return `<w:r><w:t xml:space="preserve">${esc(p)}</w:t></w:r>`;
  }).join("");
}

function paragraphXml(p) {
  if (p.kind === "empty") return `<w:p/>`;
  if (p.kind === "heading") {
    const style = p.level <= 1 ? "Heading1" : p.level === 2 ? "Heading2" : "Heading3";
    return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${runsXml(p.text)}</w:p>`;
  }
  if (p.kind === "list") {
    return `<w:p><w:pPr><w:ind w:left="420" w:hanging="240"/></w:pPr><w:r><w:t xml:space="preserve">• </w:t></w:r>${runsXml(p.text)}</w:p>`;
  }
  return `<w:p>${runsXml(p.text)}</w:p>`;
}

function documentXml(text) {
  const body = paragraphsFromText(text).map(paragraphXml).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body></w:document>`;
}

/** 生成 docx Buffer。 */
export function buildDocxBuffer(text) {
  return zipStore([
    { name: "[Content_Types].xml", data: Buffer.from(CONTENT_TYPES, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(RELS, "utf8") },
    { name: "word/document.xml", data: Buffer.from(documentXml(text), "utf8") }
  ]);
}

/** 写盘并返回绝对路径。 */
export async function writeDocx(filePath, text) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, buildDocxBuffer(text));
  return filePath;
}
