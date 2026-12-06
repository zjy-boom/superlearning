const stage = document.getElementById('preview-stage');
const vendor = '/preview-assets/';

// Slide hyperlinks and Word fields are part of the facsimile, not navigation.
document.addEventListener(
  'click',
  (event) => {
    if (event.target.closest?.('a')) event.preventDefault();
  },
  true,
);

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.onload = resolve;
    script.onerror = reject;
    script.src = vendor + src;
    document.head.append(script);
  });
}

async function openPdf(bytes) {
  const pdfjs = await import('/preview-assets/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = vendor + 'pdf.worker.mjs';
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    cMapUrl: vendor + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: vendor + 'standard_fonts/',
    wasmUrl: vendor + 'wasm/',
    iccUrl: vendor + 'iccs/',
    disableWorkerRendering: true,
    isEvalSupported: false,
    useWasm: false,
    canvasMaxAreaInBytes: 48 * 1024 * 1024,
  });
  const pdf = await task.promise;
  let previous;
  return {
    async show(part) {
      previous?.cleanup();
      const page = await pdf.getPage(part.index);
      previous = page;
      const viewport = page.getViewport({ scale: 1 });
      const { width, height } = viewport;
      const scale = Math.min(
        3,
        Math.max(1, (innerWidth / width) * devicePixelRatio),
        Math.sqrt(6e6 / (width * height)),
        8192 / Math.max(width, height),
      );
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(width * scale));
      canvas.height = Math.max(1, Math.ceil(height * scale));
      canvas.style.width = width + 'px';
      canvas.style.height = height + 'px';
      const layer = document.createElement('div');
      layer.className = 'preview-text-layer';
      layer.style.setProperty('--total-scale-factor', String(page.userUnit));
      const sheet = document.createElement('div');
      sheet.className = 'preview-pdf-page';
      sheet.append(canvas, layer);
      stage.replaceChildren(sheet);
      const painting = page.render({ canvas, viewport, transform: [scale, 0, 0, scale, 0, 0] });
      await Promise.all([
        painting.promise,
        page
          .getTextContent()
          .then((textContentSource) =>
            new pdfjs.TextLayer({ textContentSource, container: layer, viewport }).render(),
          ),
      ]);
      function applyOcr({ ocr, text }) {
        if (!ocr) return;
        const measure = document.createElement('canvas').getContext('2d');
        const spans = document.createDocumentFragment();
        for (const box of ocr.words) {
          const span = document.createElement('span');
          const fontHeight = (box.h * height) / ocr.height;
          span.className = 'ocr-word';
          span.textContent = text.slice(box.start, box.end);
          span.style.left = (box.x * width) / ocr.width + 'px';
          span.style.top = (box.y * height) / ocr.height + 'px';
          span.style.font = fontHeight + 'px / 1 sans-serif';
          measure.font = fontHeight + 'px sans-serif';
          const measured = measure.measureText(span.textContent).width;
          span.style.transform = 'scaleX(' + (box.w * width) / ocr.width / (measured || 1) + ')';
          spans.append(span);
        }
        layer.replaceChildren(spans);
      }
      applyOcr(part);
      return { root: layer, width, applyOcr };
    },
    dispose() {
      void task.destroy();
    },
  };
}

async function openSlides(bytes) {
  const api = await import('/preview-assets/pptx.js');
  const files = await api.parseZipLazyMedia(bytes, api.RECOMMENDED_ZIP_LIMITS);
  const deck = api.buildPresentation(files, { lazySlides: true });
  let handle;
  return {
    async show(part) {
      handle?.dispose();
      handle = api.renderSlide(deck, deck.slides[part.index - 1], {
        externalMedia: 'block',
        pdfjs: false,
        onNavigate() {},
      });
      stage.replaceChildren(handle.element);
      await handle.ready;
      return { root: handle.element, width: deck.width };
    },
    dispose() {
      handle?.dispose();
    },
  };
}

const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);

// Mark source paragraphs before layout. Table cells, text boxes and empty
// paragraphs count in their XML opening order in the workspace citation index.
function markParagraphs(xml, prefix) {
  const parts = [];
  const visit = (element, current) => {
    const word = wordNamespaces.has(element.namespaceURI);
    if (word && element.localName === 'p') {
      current = { index: parts.length + 1, text: '' };
      parts.push(current);
      const bookmark = xml.createElementNS(element.namespaceURI, 'w:bookmarkStart');
      bookmark.setAttributeNS(element.namespaceURI, 'w:name', prefix + current.index);
      element.insertBefore(bookmark, element.firstChild);
    } else if (current && word) {
      if (element.localName === 't') current.text += element.textContent;
      if (element.localName === 'tab') current.text += '\t';
      if (['br', 'cr'].includes(element.localName)) current.text += '\n';
    }
    for (const child of element.children) visit(child, current);
  };
  visit(xml.documentElement, null);
  for (const item of parts) item.text = item.text.trim();
  return parts;
}

async function openWord(bytes) {
  await loadScript('jszip.js');
  await loadScript('docx.js');
  const zip = await window.JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  let total = 0;
  for (const entry of entries) {
    const size = entry._data.uncompressedSize;
    total += size;
    if (entries.length > 4000 || size > 50 * 1024 * 1024 || total > 160 * 1024 * 1024)
      throw Error('课件解压后的内容超过预览上限。');
  }
  const xmlBytes = await zip.file('word/document.xml').async('uint8array');
  const encoding = xmlBytes[0] === 0xff ? 'utf-16le' : xmlBytes[0] === 0xfe ? 'utf-16be' : 'utf-8';
  const xml = new DOMParser().parseFromString(
    new TextDecoder(encoding).decode(xmlBytes),
    'application/xml',
  );
  const prefix = 'preview-' + crypto.randomUUID() + '-';
  const parts = markParagraphs(xml, prefix);
  // Reparse only the marked body with the same relationship/style model.
  // This avoids decompressing and repacking the original embedded images.
  const options = { inWrapper: false, renderAltChunks: false, useBase64URL: true };
  const model = await window.docx.parseAsync(bytes, options);
  model.documentPart.parseXml(xml.documentElement);
  for (const node of await window.docx.renderDocument(model, options)) {
    (node.nodeName === 'STYLE' ? document.head : stage).append(node);
  }
  const pages = [...stage.querySelectorAll('section.docx')];
  for (const part of parts) {
    const paragraph = document.getElementById(prefix + part.index)?.closest('p');
    if (paragraph) paragraph.dataset.previewUnit = part.index;
    part.root = paragraph;
  }
  return {
    async show(part) {
      const target = parts[part.index - 1]?.root;
      const page = target?.closest('section.docx');
      if (!page) throw Error('无法定位到 Word 原文。');
      for (const sheet of pages) sheet.hidden = sheet !== page;
      if (!page.style.width) page.style.width = '794px';
      const scopeFor = (node) => {
        const paragraph = (node.nodeType === 1 ? node : node.parentElement)?.closest(
          '[data-preview-unit]',
        );
        return paragraph && parts[Number(paragraph.dataset.previewUnit) - 1];
      };
      return { root: target, width: page.offsetWidth, focus: target, scopeFor };
    },
    dispose() {},
  };
}

window.openCoursePreview = async function (id, kind, resize, signal) {
  const query = new URLSearchParams({ id, download: '1' });
  const response = await fetch('/api/companion/documents?' + query, { cache: 'no-store', signal });
  if (!response.ok) throw Error('原文件不可用。');
  const bytes = await response.arrayBuffer();
  const renderer = await { pdf: openPdf, pptx: openSlides, docx: openWord }[kind](bytes);
  let page;
  function fit() {
    if (!page?.width) return;
    stage.style.width = page.width + 'px';
    stage.style.zoom = String(Math.min(1, document.documentElement.clientWidth / page.width));
    resize(Math.ceil(stage.getBoundingClientRect().height));
  }
  const observer = new ResizeObserver(fit);
  observer.observe(stage);
  window.addEventListener('resize', fit);
  return {
    async show(part) {
      page = await renderer.show(part);
      fit();
      const top = page.focus?.getBoundingClientRect().top;
      window.scrollTo(0, top == null ? 0 : Math.max(0, window.scrollY + top - 30));
      return page;
    },
    dispose() {
      observer.disconnect();
      window.removeEventListener('resize', fit);
      renderer.dispose();
    },
  };
};
