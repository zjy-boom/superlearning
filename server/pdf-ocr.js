import { Worker } from 'node:worker_threads';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);

// PDF rasterization and the OCR engine share one memory budget across workspaces.
let running = false;
export async function recognizePdfPage(loadBytes, index) {
  const failure = (status, message) => Object.assign(new Error(message), { status });
  if (running) throw failure(429, '正在识别另一页，请稍后重试。');
  running = true;
  let worker, timer, langPath;
  try {
    const bytes = Uint8Array.from(loadBytes());
    langPath = await mkdtemp(path.join(tmpdir(), 'kanshan-ocr-langs-'));
    for (const code of ['chi_sim', 'eng']) {
      const name = code + '.traineddata.gz';
      await copyFile(
        require.resolve('@tesseract.js-data/' + code + '/4.0.0_best_int/' + name),
        path.join(langPath, name),
      );
    }
    worker = new Worker(new URL('./pdf-ocr-worker.js', import.meta.url), {
      workerData: { index, bytes, langPath },
      transferList: [bytes.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 240 },
    });
    return await new Promise((resolve, reject) => {
      const fail = () => reject(failure(422, '这一页识别失败，可以重试。'));
      timer = setTimeout(() => reject(failure(503, '这一页识别超时，可以重试。')), 90000);
      worker.once('message', (msg) => (msg.page ? resolve(msg.page) : fail()));
      worker.once('error', fail);
      worker.once('exit', fail);
    });
  } finally {
    clearTimeout(timer);
    try {
      await worker?.terminate();
      if (langPath) await rm(langPath, { recursive: true, force: true });
    } finally {
      running = false;
    }
  }
}
