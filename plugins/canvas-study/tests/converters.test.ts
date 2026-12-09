import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import zlib from "node:zlib";
import {
  extractCsvToMarkdown,
  extractDocxToMarkdown,
  extractPptxToMarkdown,
  generateCompanionMarkdown,
  parseCsvRows,
  renderCsvTextToMarkdown,
  renderDocxBufferToMarkdown,
  renderPptxBufferToMarkdown,
} from "../src/canvas/converters.ts";

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipBuffer(entries: Array<{ name: string; content: string | Buffer; deflate?: boolean }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content, "utf8");
    const method = entry.deflate ? 8 : 0;
    const dataBuf = entry.deflate ? zlib.deflateRawSync(rawBuf) : rawBuf;
    const crc = crc32(rawBuf);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(dataBuf.length, 18);
    local.writeUInt32LE(rawBuf.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBuf, dataBuf);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(dataBuf.length, 20);
    central.writeUInt32LE(rawBuf.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBuf);

    offset += local.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

test("renderPptxBufferToMarkdown extracts slides and speaker notes via relationships", () => {
  const pptx = createZipBuffer([
    {
      name: "ppt/slides/slide1.xml",
      deflate: true,
      content: `<p:sld><a:p><a:t>Virtual Memory &amp; Paging</a:t></a:p><a:p><a:t>TLB Hit Rate</a:t></a:p></p:sld>`,
    },
    {
      name: "ppt/slides/_rels/slide1.xml.rels",
      content: `<Relationships><Relationship Target="../notesSlides/notesSlide99.xml"/></Relationships>`,
    },
    {
      name: "ppt/notesSlides/notesSlide99.xml",
      deflate: true,
      content: `<p:notes><a:p><a:t>Emphasize page table walk cost.</a:t></a:p><a:p><a:fld type="slidenum"><a:t>1</a:t></a:fld></a:p></p:notes>`,
    },
  ]);

  const md = renderPptxBufferToMarkdown(pptx, "lecture-05.pptx");
  assert.match(md, /# Slides: lecture-05\.pptx/);
  assert.match(md, /## Slide 1/);
  assert.match(md, /- Virtual Memory & Paging/);
  assert.match(md, /- TLB Hit Rate/);
  assert.match(md, /### Speaker Notes/);
  assert.match(md, /- Emphasize page table walk cost\./);
});

test("renderDocxBufferToMarkdown extracts headings, lists, and paragraphs", () => {
  const docx = createZipBuffer([
    {
      name: "word/document.xml",
      deflate: true,
      content: `
        <w:document><w:body>
          <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Exam 2 Study Guide</w:t></w:r></w:p>
          <w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Key Formulas</w:t></w:r></w:p>
          <w:p><w:pPr><w:numPr/></w:pPr><w:r><w:t>Little&#39;s Law: L = &#955;W</w:t></w:r></w:p>
          <w:p><w:r><w:t>Bring a non-graphing calculator.</w:t></w:r></w:p>
        </w:body></w:document>
      `,
    },
  ]);

  const md = renderDocxBufferToMarkdown(docx, "guide.docx");
  assert.match(md, /# Document: guide\.docx/);
  assert.match(md, /# Exam 2 Study Guide/);
  assert.match(md, /## Key Formulas/);
  assert.match(md, /- Little's Law: L = λW/);
  assert.match(md, /Bring a non-graphing calculator\./);
});

test("CSV parser and renderer handle quotes, BOM, pipes, and preview limits", () => {
  const csv = '\uFEFFTopic,Formula,Notes\n"Paging, TLB","EAT = h(t+m) | alt","Line 1\nLine 2"\nCaching,AMAT,Core\n';
  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[1]![0], "Paging, TLB");

  const md = renderCsvTextToMarkdown(csv, "metrics.csv", 1);
  assert.match(md, /# CSV Preview: metrics\.csv/);
  assert.match(md, /\*\*Data Rows:\*\* 2/);
  assert.match(md, /EAT = h\(t\+m\) \\\| alt/);
  assert.match(md, /_Showing first 1 of 2 data rows\._/);
});

test("generateCompanionMarkdown writes .md files on disk and reuses up-to-date outputs", (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-canvas-conv-"));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const pptxPath = path.join(tmpDir, "slides.pptx");
  const docxPath = path.join(tmpDir, "notes.docx");
  const csvPath = path.join(tmpDir, "data.csv");
  const txtPath = path.join(tmpDir, "plain.txt");

  fs.writeFileSync(
    pptxPath,
    createZipBuffer([
      { name: "ppt/slides/slide1.xml", content: "<p:sld><a:p><a:t>Hello</a:t></a:p></p:sld>" },
    ]),
  );
  fs.writeFileSync(
    docxPath,
    createZipBuffer([
      { name: "word/document.xml", content: "<w:document><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>" },
    ]),
  );
  fs.writeFileSync(csvPath, "a,b\n1,2\n");
  fs.writeFileSync(txtPath, "hello");

  assert.equal(extractPptxToMarkdown(pptxPath), `${pptxPath}.md`);
  assert.equal(extractDocxToMarkdown(docxPath), `${docxPath}.md`);
  assert.equal(extractCsvToMarkdown(csvPath), `${csvPath}.md`);
  assert.equal(generateCompanionMarkdown(txtPath), null);

  fs.writeFileSync(`${csvPath}.md`, "cached-custom-md", "utf8");
  const cached = generateCompanionMarkdown(csvPath);
  assert.equal(cached, `${csvPath}.md`);
  assert.equal(fs.readFileSync(`${csvPath}.md`, "utf8"), "cached-custom-md");

  generateCompanionMarkdown(csvPath, { force: true });
  assert.match(fs.readFileSync(`${csvPath}.md`, "utf8"), /# CSV Preview: data\.csv/);
});
