import { parentPort, workerData } from 'node:worker_threads';
import { createRequire } from 'node:module';
import path from 'node:path';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';

const require = createRequire(import.meta.url);

function readWords(tsv, width, height) {
  let text = '',
    previousLine;
  const words = [];
  for (const row of tsv.split(/\r?\n/)) {
    const [level, page, block, par, line, , left, top, w, h, confidence, value] = row.split('\t');
    const word = value?.trim();
    if (level !== '5' || !word || Number(confidence) < 20) continue;
    const [x, y, dx, dy] = [left, top, w, h].map(Number);
    if (!(x >= 0 && y >= 0 && dx > 0 && dy > 0 && x + dx <= width && y + dy <= height)) continue;
    const lineId = [page, block, par, line].join('.');
    if (words.length) {
      if (lineId !== previousLine) text += '\n';
      else if (
        !/[\p{Script=Han}\u3000-\u303f\uff00-\uffef(“‘]$/u.test(text) &&
        !/^[\p{Script=Han}\p{Punctuation}]/u.test(word)
      )
        text += ' ';
    }
    const start = text.length;
    text += word;
    words.push({ start, end: text.length, x, y, w: dx, h: dy });
    previousLine = lineId;
    if (words.length > 12000 || text.length > 120000) throw Error('page too dense');
  }
  return { text, ocr: { width, height, words } };
}

async function recognize() {
  const root = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const task = getDocument({
    data: workerData.bytes,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: false,
    cMapUrl: root + '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: root + '/standard_fonts/',
    wasmUrl: root + '/wasm/',
    iccUrl: root + '/iccs/',
    maxImageSize: 32e6,
    verbosity: VerbosityLevel.ERRORS,
  });
  let worker;
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(workerData.index);
    const size = page.getViewport({ scale: 1 });
    const scale = Math.min(
      3,
      3200 / Math.max(size.width, size.height),
      Math.sqrt(5e6 / (size.width * size.height)),
    );
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.ceil(viewport.width)),
      height = Math.max(1, Math.ceil(viewport.height));
    const surface = pdf.canvasFactory.create(width, height);
    let png;
    try {
      await page.render({ canvas: surface.canvas, viewport, background: 'white' }).promise;
      png = surface.canvas.toBuffer('image/png');
    } finally {
      pdf.canvasFactory.destroy(surface);
    }
    worker = await createWorker(
      'chi_sim+eng',
      OEM.LSTM_ONLY,
      { langPath: workerData.langPath, cacheMethod: 'none', errorHandler() {} },
      { tessedit_load_sublangs: '' },
    );
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: '240' });
    const { data } = await worker.recognize(png, {}, { tsv: true, text: false });
    return readWords(data.tsv, width, height);
  } finally {
    if (worker) await worker.terminate();
    await task.destroy();
  }
}

recognize().then(
  (page) => parentPort.postMessage({ page }),
  () => parentPort.postMessage({ error: true }),
);
