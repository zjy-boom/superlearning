import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import path from 'node:path';
import yauzl from 'yauzl';
import { SaxesParser } from 'saxes';

const bad = (message, status = 422) => Object.assign(new Error(message), { status });
const maxXml = 12 * 1024 * 1024;
const maxParagraphs = 5000;
const ns = (part) =>
  new Set([
    'http://schemas.openxmlformats.org/' + part + '/2006/main',
    'http://purl.oclc.org/ooxml/' + part + '/main',
  ]);
const word = ns('wordprocessingml');
const slide = ns('presentationml');
const drawing = ns('drawingml');
const relNs = new Set([
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
]);
const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships';
const attr = (tag, name, group) =>
  Object.values(tag.attributes).find((a) => a.local === name && (!group || group.has(a.uri)))
    ?.value;
const is = (tag, group, local) => group.has(tag.uri) && tag.local === local;
function xml(bytes, handlers) {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe
      ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff
        ? 'utf-16be'
        : 'utf-8';
  const parser = new SaxesParser({ xmlns: true });
  parser.on('doctype', () => {
    throw bad('课件 XML 包含不支持的文档类型声明。');
  });
  for (const [event, handle] of Object.entries(handlers)) parser.on(event, handle);
  parser.write(new TextDecoder(encoding, { fatal: true }).decode(bytes)).close();
}

async function officeParts(bytes, kind) {
  const zip = await yauzl.fromBufferPromise(bytes, {
    lazyEntries: true,
    autoClose: false,
    strictFileNames: true,
  });
  const result = new Map();
  const used =
    kind === 'docx'
      ? /^word\/(document|styles)\.xml$/
      : /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[^/]+\.xml)$/;
  try {
    if (zip.entryCount > 4000) throw bad('课件内的文件过多，请拆分后上传。', 413);
    let expanded = 0;
    for await (const entry of zip.eachEntry()) {
      if (!used.test(entry.fileName)) continue;
      expanded += entry.uncompressedSize;
      if (entry.uncompressedSize > maxXml || expanded > 32 * 1024 * 1024)
        throw bad('课件解压后的正文过大，请拆分后上传。', 413);
      if (result.has(entry.fileName)) throw bad('课件中存在重名的正文部件。');
      const input = await zip.openReadStreamPromise(entry);
      const chunks = [];
      let length = 0;
      for await (const chunk of input) {
        length += chunk.length;
        if (length > entry.uncompressedSize || length > maxXml) throw bad('课件正文大小异常。');
        chunks.push(chunk);
      }
      result.set(entry.fileName, Buffer.concat(chunks, length));
    }
  } finally {
    zip.close();
  }
  return result;
}

function wordUnits(parts, add) {
  if (!parts.has('word/document.xml')) throw bad('文件缺少 Word 正文。');
  const headings = new Set();
  let style;
  if (parts.has('word/styles.xml'))
    xml(parts.get('word/styles.xml'), {
      opentag(t) {
        if (is(t, word, 'style')) style = attr(t, 'styleId', word);
        if (
          style &&
          ((is(t, word, 'outlineLvl') && Number(attr(t, 'val', word)) < 9) ||
            (is(t, word, 'name') && /^(heading|标题)\s*[1-9]/iu.test(attr(t, 'val', word) || '')))
        )
          headings.add(style);
      },
      closetag(t) {
        if (is(t, word, 'style')) style = null;
      },
    });
  let paragraph = null,
    inText = false;
  const paragraphs = [];
  const stack = [];
  xml(parts.get('word/document.xml'), {
    opentag(t) {
      if (is(t, word, 'p')) {
        if (paragraphs.length >= maxParagraphs)
          throw bad('一次最多读取 5000 个 Word 段落，请拆分后上传。', 413);
        stack.push(paragraph);
        paragraph = { text: '', heading: false };
        // Enter order is the document order, including text boxes nested in a paragraph.
        paragraphs.push(paragraph);
      }
      if (!paragraph) return;
      if (is(t, word, 't')) inText = true;
      if (is(t, word, 'tab')) paragraph.text += '\t';
      if (is(t, word, 'br') || is(t, word, 'cr')) paragraph.text += '\n';
      if (is(t, word, 'pStyle')) {
        const id = attr(t, 'val', word) || '';
        paragraph.heading =
          paragraph.heading || headings.has(id) || /^(heading|标题)\s*[1-9]$/iu.test(id);
      }
      if (is(t, word, 'outlineLvl') && Number(attr(t, 'val', word)) < 9) paragraph.heading = true;
    },
    text(value) {
      if (inText && paragraph) paragraph.text += value;
    },
    closetag(t) {
      if (is(t, word, 't')) inText = false;
      if (!is(t, word, 'p') || !paragraph) return;
      paragraph = stack.pop();
    },
  });
  let heading = '';
  for (const [index, p] of paragraphs.entries()) {
    const text = p.text.trim();
    if (p.heading && text) heading = text.replace(/\s+/g, ' ').slice(0, 90);
    add((heading ? heading + ' · ' : '') + '第 ' + (index + 1) + ' 段', text);
  }
}

function slideUnits(parts, add) {
  if (!parts.has('ppt/presentation.xml') || !parts.has('ppt/_rels/presentation.xml.rels'))
    throw bad('文件缺少 PPTX 的幻灯片顺序信息。');
  const slides = [],
    targets = new Map();
  xml(parts.get('ppt/presentation.xml'), {
    opentag(t) {
      if (is(t, slide, 'sldId')) slides.push(attr(t, 'id', relNs));
    },
  });
  xml(parts.get('ppt/_rels/presentation.xml.rels'), {
    opentag(t) {
      if (
        t.uri !== packageRels ||
        t.local !== 'Relationship' ||
        !attr(t, 'Type')?.endsWith('/slide') ||
        attr(t, 'TargetMode') === 'External'
      )
        return;
      const target = attr(t, 'Target') || '';
      const part = path.posix.normalize(target.startsWith('/') ? target.slice(1) : 'ppt/' + target);
      if (/^ppt\/slides\/[^/]+\.xml$/.test(part)) targets.set(attr(t, 'Id'), part);
    },
  });
  if (slides.length > 500) throw bad('一次最多读取 500 张幻灯片，请拆分后上传。', 413);
  for (const [i, id] of slides.entries()) {
    const part = parts.get(targets.get(id));
    if (!part) throw bad('幻灯片索引与文件内容不一致。');
    let text = '',
      inText = false;
    xml(part, {
      opentag(t) {
        if (is(t, drawing, 't')) inText = true;
        if (is(t, drawing, 'br')) text += '\n';
      },
      text(value) {
        if (inText) text += value;
      },
      closetag(t) {
        if (is(t, drawing, 't')) inText = false;
        if (is(t, drawing, 'p')) text += '\n';
      },
    });
    add('第 ' + (i + 1) + ' 张幻灯片', text.trim());
  }
}

async function pdfUnits(input, add) {
  if (!input.subarray(0, 1024).includes('%PDF-')) throw bad('文件没有有效的 PDF 标识。');
  const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const root = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data: new Uint8Array(input.buffer, input.byteOffset, input.byteLength),
    useSystemFonts: false,
    useWorkerFetch: false,
    useWasm: false,
    isEvalSupported: false,
    cMapUrl: root + '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: root + '/standard_fonts/',
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 500) throw bad('一次最多读取 500 页 PDF，请拆分后上传。', 413);
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) {
        if (!('str' in item)) continue;
        // PDF.js emits spaces for visual word gaps. Font changes may split a word.
        text += item.str;
        if (item.hasEOL) text += '\n';
      }
      add('第 ' + i + ' 页', text.trim());
      page.cleanup();
    }
  } catch (err) {
    if (err.name === 'PasswordException') throw bad('这份 PDF 已加密，请上传解锁后的副本。');
    throw err;
  } finally {
    await task.destroy();
  }
}

async function parse(kind, bytes) {
  const units = [];
  let total = 0;
  const add = (label, text) => {
    total += text.length;
    if (units.length >= 5000 || total > 1_000_000 || text.length > 120_000)
      throw bad('课件文字量过大，请按章节拆分后上传。', 413);
    units.push({ index: units.length + 1, label, text });
  };
  if (kind === 'pdf') await pdfUnits(bytes, add);
  else {
    const parts = await officeParts(bytes, kind);
    if (kind === 'docx') wordUnits(parts, add);
    else slideUnits(parts, add);
  }
  if (!units.some((unit) => unit.text.trim()))
    throw bad(
      kind === 'pdf'
        ? '这份 PDF 没有可提取的文字；如果是扫描件，请先做 OCR 后再上传。'
        : '课件中没有可提取的正文，图片中的文字需先做 OCR。',
    );
  return units;
}

if (parentPort && workerData?.kind) {
  const { kind, bytes } = workerData;
  parse(kind, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)).then(
    (units) => parentPort.postMessage({ units }),
    (err) =>
      parentPort.postMessage({
        status: err.status || 422,
        error: err.status ? err.message : '课件无法解析，请确认文件格式正确、内容完整且未加密。',
      }),
  );
}
