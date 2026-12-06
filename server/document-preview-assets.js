import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pdfRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));
const wordEntry = require.resolve('docx-preview');
const wordRequire = createRequire(wordEntry);
const assets = new Map([
  ['pptx.js', require.resolve('@aiden0z/pptx-renderer/browser')],
  ['docx.js', path.join(path.dirname(wordEntry), 'docx-preview.min.js')],
  ['jszip.js', wordRequire.resolve('jszip/dist/jszip.min.js')],
  ['pdf.mjs', path.join(pdfRoot, 'legacy/build/pdf.min.mjs')],
  ['pdf.worker.mjs', path.join(pdfRoot, 'legacy/build/pdf.worker.min.mjs')],
]);

export function documentPreviewAsset(pathname) {
  if (!pathname.startsWith('/preview-assets/')) return null;
  const name = pathname.slice('/preview-assets/'.length);
  if (assets.has(name)) return { file: assets.get(name), type: 'text/javascript' };
  const match =
    /^(cmaps\/[\w-]+\.bcmap|standard_fonts\/[\w-]+\.(?:ttf|pfb)|iccs\/[\w.-]+\.icc|wasm\/(?:openjpeg|jbig2)_nowasm_fallback\.js|wasm\/(?:openjpeg|jbig2|qcms_bg)\.wasm)$/.exec(
      name,
    );
  if (!match) return null;
  const type = name.endsWith('.wasm')
    ? 'application/wasm'
    : name.endsWith('.js')
      ? 'text/javascript'
      : 'application/octet-stream';
  return { file: path.join(pdfRoot, name), type };
}
