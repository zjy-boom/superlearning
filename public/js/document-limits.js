const bytesPerMiB = 1024 * 1024;
export const maxDocumentMiB = 50;
export const maxDocumentBytes = maxDocumentMiB * bytesPerMiB;

export function documentSizeError(bytes) {
  const limit = `单个文件最多 ${maxDocumentMiB} MiB。请压缩文件或拆分后重试。`;
  if (!Number.isSafeInteger(bytes) || bytes <= maxDocumentBytes) return limit;
  const rounded = Number((bytes / bytesPerMiB).toFixed(1));
  // A file just one byte over the cap would otherwise display as “50 MiB”.
  const actual =
    rounded > maxDocumentMiB ? `约 ${rounded} MiB` : `${bytes.toLocaleString('zh-CN')} 字节`;
  return `文件大小${actual}，${limit}`;
}
