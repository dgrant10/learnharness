import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export function decodeXmlEntities(str: string | null | undefined): string {
  if (!str) return "";
  return String(str)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&amp;/g, "&");
}

/**
 * Minimal, zero-dependency ZIP reader using Central Directory records + zlib.inflateRawSync.
 * Supports Stored (method 0) and Deflate (method 8) entries.
 */
export function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) {
    throw new Error("Invalid ZIP buffer");
  }

  const minOffset = Math.max(0, buffer.length - 65557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("ZIP End of Central Directory record not found");
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  const entries = new Map<string, Buffer>();
  let ptr = centralDirOffset;

  for (let idx = 0; idx < totalEntries; idx += 1) {
    if (ptr + 46 > buffer.length || buffer.readUInt32LE(ptr) !== 0x02014b50) {
      break;
    }
    const compressionMethod = buffer.readUInt16LE(ptr + 10);
    const compressedSize = buffer.readUInt32LE(ptr + 20);
    const fileNameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);

    const fileName = buffer.toString("utf8", ptr + 46, ptr + 46 + fileNameLen);
    ptr += 46 + fileNameLen + extraLen + commentLen;

    if (fileName.endsWith("/")) continue;
    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }

    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > buffer.length) continue;

    const rawSlice = buffer.subarray(dataStart, dataEnd);
    let content: Buffer;
    if (compressionMethod === 0) {
      content = Buffer.from(rawSlice);
    } else if (compressionMethod === 8) {
      content = zlib.inflateRawSync(rawSlice);
    } else {
      continue;
    }
    entries.set(fileName, content);
  }

  return entries;
}

function extractDrawingMlParagraphs(xmlText: string): string[] {
  if (!xmlText) return [];
  const cleaned = xmlText.replace(/<a:fld\b[^>]*type=["']slidenum["'][^>]*>[\s\S]*?<\/a:fld>/gi, "");
  const paragraphs: string[] = [];
  const pRegex = /<a:p\b[^>]*>([\s\S]*?)<\/a:p>/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRegex.exec(cleaned)) !== null) {
    const pBody = pMatch[1] ?? "";
    const parts: string[] = [];
    const tRegex = /<a:t\b[^>]*>([\s\S]*?)<\/a:t>/gi;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(pBody)) !== null) {
      parts.push(decodeXmlEntities(tMatch[1]));
    }
    const line = parts.join("").replace(/\s+/g, " ").trim();
    if (line) paragraphs.push(line);
  }
  return paragraphs;
}

export function renderPptxBufferToMarkdown(buffer: Buffer, filename = "presentation.pptx"): string {
  const entries = readZipEntries(buffer);
  const slideNames = Array.from(entries.keys())
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
      return na - nb;
    });

  if (slideNames.length === 0) return "";

  const lines = [`# Slides: ${filename}`, ""];
  let hasContent = false;

  for (const slideName of slideNames) {
    const slideNum = Number(slideName.match(/slide(\d+)\.xml/i)?.[1] ?? 0);
    const slideBuf = entries.get(slideName);
    if (!slideBuf) continue;
    const slideTexts = extractDrawingMlParagraphs(slideBuf.toString("utf8"));

    let notesName: string | null = null;
    const relsName = `ppt/slides/_rels/slide${slideNum}.xml.rels`;
    const relsBuf = entries.get(relsName);
    if (relsBuf) {
      const relsXml = relsBuf.toString("utf8");
      const relMatch = relsXml.match(/Target=["']([^"']*notesSlide\d+\.xml)["']/i);
      if (relMatch?.[1]) {
        const target = relMatch[1].replace(/^\/+/, "");
        const normalized = target.startsWith("ppt/")
          ? target
          : path.posix.normalize(path.posix.join("ppt/slides", target));
        if (entries.has(normalized)) notesName = normalized;
      }
    }
    if (!notesName) {
      const fallback = `ppt/notesSlides/notesSlide${slideNum}.xml`;
      if (entries.has(fallback)) notesName = fallback;
    }

    const notesBuf = notesName ? entries.get(notesName) : undefined;
    const noteTexts = notesBuf
      ? extractDrawingMlParagraphs(notesBuf.toString("utf8")).filter((t) => t !== String(slideNum))
      : [];

    if (slideTexts.length === 0 && noteTexts.length === 0) continue;

    hasContent = true;
    lines.push(`## Slide ${slideNum}`);
    for (const t of slideTexts) {
      lines.push(`- ${t}`);
    }
    if (noteTexts.length > 0) {
      lines.push("");
      lines.push("### Speaker Notes");
      for (const n of noteTexts) {
        lines.push(`- ${n}`);
      }
    }
    lines.push("");
  }

  return hasContent ? lines.join("\n") : "";
}

export function extractPptxToMarkdown(pptxPath: string): string | null {
  const mdPath = `${pptxPath}.md`;
  const buf = fs.readFileSync(pptxPath);
  const md = renderPptxBufferToMarkdown(buf, path.basename(pptxPath));
  if (!md) return null;
  fs.writeFileSync(mdPath, md, "utf8");
  return mdPath;
}

export function renderDocxBufferToMarkdown(buffer: Buffer, filename = "document.docx"): string {
  const entries = readZipEntries(buffer);
  const docEntry = entries.get("word/document.xml");
  if (!docEntry) {
    throw new Error("word/document.xml not found in DOCX archive");
  }
  const xml = docEntry.toString("utf8");
  const lines = [`# Document: ${filename}`, ""];
  let hasContent = false;

  const pRegex = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/gi;
  let pMatch: RegExpExecArray | null;
  while ((pMatch = pRegex.exec(xml)) !== null) {
    const pBody = pMatch[1] ?? "";
    const styleMatch = pBody.match(/<w:pStyle\b[^>]*w:val=["']([^"']+)["']/i);
    const style = (styleMatch?.[1] ?? "").toLowerCase();
    const isListItem = /<w:numPr\b/i.test(pBody) || style.includes("list");

    const normalizedBody = pBody
      .replace(/<w:tab\b[^>]*\/>/gi, " ")
      .replace(/<w:br\b[^>]*\/>/gi, "\n");

    const runs: string[] = [];
    const tRegex = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gi;
    let tMatch: RegExpExecArray | null;
    while ((tMatch = tRegex.exec(normalizedBody)) !== null) {
      runs.push(decodeXmlEntities(tMatch[1]));
    }
    const text = runs.join("").replace(/[ \t]+/g, " ").trim();
    if (!text) continue;

    hasContent = true;
    if (style === "title" || style === "heading1" || style === "heading 1") {
      lines.push(`# ${text}`, "");
    } else if (style === "heading2" || style === "heading 2") {
      lines.push(`## ${text}`, "");
    } else if (style === "heading3" || style === "heading 3") {
      lines.push(`### ${text}`, "");
    } else if (style === "heading4" || style === "heading 4") {
      lines.push(`#### ${text}`, "");
    } else if (isListItem) {
      lines.push(`- ${text}`);
    } else {
      lines.push(text, "");
    }
  }

  return hasContent ? lines.join("\n").replace(/\n{3,}/g, "\n\n") : "";
}

export function extractDocxToMarkdown(docxPath: string): string | null {
  const mdPath = `${docxPath}.md`;
  try {
    const buf = fs.readFileSync(docxPath);
    const md = renderDocxBufferToMarkdown(buf, path.basename(docxPath));
    if (md) {
      fs.writeFileSync(mdPath, md, "utf8");
      return mdPath;
    }
  } catch {
    if (fs.existsSync("/usr/bin/textutil")) {
      try {
        const txt = execFileSync("/usr/bin/textutil", ["-convert", "txt", "-stdout", docxPath], {
          encoding: "utf8",
          timeout: 30000,
        }).trim();
        if (txt) {
          const md = `# Document: ${path.basename(docxPath)}\n\n${txt}\n`;
          fs.writeFileSync(mdPath, md, "utf8");
          return mdPath;
        }
      } catch {
        // Ignore fallback failure.
      }
    }
  }
  return null;
}

export function parseCsvRows(csvText: string | null | undefined, maxRows = 2000): string[][] {
  const text = String(csvText ?? "").replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r") {
      if (text[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= maxRows) break;
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      if (rows.length >= maxRows) break;
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell !== ""));
}

export function renderCsvTextToMarkdown(
  csvText: string,
  filename = "data.csv",
  previewRows = 25,
): string {
  const rows = parseCsvRows(csvText);
  const firstRow = rows[0];
  if (!firstRow) return "";

  const headers = firstRow.map((h, i) => (h.trim() ? h.trim() : `col_${i + 1}`));
  const dataRows = rows.slice(1);
  const shown = dataRows.slice(0, previewRows);
  const esc = (val: string | undefined): string =>
    String(val ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();

  const lines = [
    `# CSV Preview: ${filename}`,
    "",
    `- **Data Rows:** ${dataRows.length}`,
    `- **Columns (${headers.length}):** ${headers.map(esc).join(", ")}`,
    "",
    `| ${headers.map(esc).join(" | ")} |`,
    `| ${headers.map(() => ":---").join(" | ")} |`,
  ];

  for (const r of shown) {
    const padded = headers.map((_, idx) => esc(r[idx]));
    lines.push(`| ${padded.join(" | ")} |`);
  }

  if (dataRows.length > shown.length) {
    lines.push("", `_Showing first ${shown.length} of ${dataRows.length} data rows._`);
  }
  lines.push("");
  return lines.join("\n");
}

export function extractCsvToMarkdown(csvPath: string, previewRows = 25): string | null {
  const mdPath = `${csvPath}.md`;
  const text = fs.readFileSync(csvPath, "utf8");
  const md = renderCsvTextToMarkdown(text, path.basename(csvPath), previewRows);
  if (!md) return null;
  fs.writeFileSync(mdPath, md, "utf8");
  return mdPath;
}

/**
 * Generates a companion `.md` file next to supported study material formats (.pptx, .docx, .csv).
 * Reuses existing `.md` if up-to-date unless `force` is true.
 */
export function generateCompanionMarkdown(
  filePath: string,
  options: { force?: boolean } = {},
): string | null {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const ext = path.extname(filePath).toLowerCase();
  if (ext !== ".pptx" && ext !== ".docx" && ext !== ".csv") return null;

  const mdPath = `${filePath}.md`;
  if (!options.force && fs.existsSync(mdPath)) {
    const srcStat = fs.statSync(filePath);
    const mdStat = fs.statSync(mdPath);
    if (mdStat.mtimeMs >= srcStat.mtimeMs && mdStat.size > 0) {
      return mdPath;
    }
  }

  if (ext === ".pptx") return extractPptxToMarkdown(filePath);
  if (ext === ".docx") return extractDocxToMarkdown(filePath);
  return extractCsvToMarkdown(filePath);
}
