import { fromFilename, fromLines, preferSuggestions } from './metadata.js';
import { isPdf, readPdfLines, renderPdfCanvas, withPdf } from './pdf.js';
import { decodeImage } from './storage.js';
import { readPhotoLines } from './ocr.js';

export async function findSongInfo({ file, page, name }, signal, progress, update) {
  const filename = fromFilename(name ?? file?.name ?? '');
  let detected = {};
  const publish = () => {
    if (!signal.aborted) update(preferSuggestions(filename, detected));
  };
  publish();
  progress(3);
  const inspectText = lines => {
    if (lines.length) {
      detected = fromLines(lines, 'PDF 글자');
      publish();
    }
    return Boolean(detected.title && (detected.key || filename.key || detected.inferred));
  };
  async function inspectImage(image) {
    const { lines, chordLines } = await readPhotoLines(image, signal, progress);
    if (signal.aborted) return;
    const photo = fromLines(lines, '사진 글자 인식', { chordLines, titleLimit: 0.26 });
    detected = {
      title: detected.title ?? photo.title,
      key: detected.key ?? photo.key,
      inferred: detected.inferred ?? photo.inferred,
    };
    publish();
  }
  if (file && isPdf(file)) {
    await withPdf(file, async pdf => {
      const first = await pdf.getPage(1);
      const lines = await readPdfLines(first).catch(() => []);
      if (signal.aborted) return;
      const enough = inspectText(lines);
      if (!enough) {
        const canvas = await renderPdfCanvas(first, 1400, signal);
        try {
          await inspectImage(canvas);
        } finally {
          canvas.width = canvas.height = 1;
        }
      }
    }, signal);
  } else if (file || page) {
    const enough = page?.textLines && inspectText(page.textLines);
    if (!enough) {
      const image = await decodeImage(file ?? page.blob);
      if (!signal.aborted) await inspectImage(image);
    }
  }
  if (!signal.aborted) progress(100);
}
