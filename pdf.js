export const isPdf = file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

export async function withPdf(file, work, signal) {
  if (signal?.aborted) throw signal.reason;
  const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  const data = new Uint8Array(await file.arrayBuffer());
  if (signal?.aborted) throw signal.reason;
  const task = pdfjs.getDocument({ data, isEvalSupported: false, useSystemFonts: true, enableXfa: false });
  let stop;
  const interrupted = new Promise((_, reject) => {
    stop = () => reject(signal.reason);
    signal?.addEventListener('abort', stop, { once: true });
    task.onPassword = () => reject(new Error('암호로 보호된 PDF는 잠금을 푼 뒤 추가해 주세요.'));
  });
  try {
    return await Promise.race([task.promise.then(work), interrupted]);
  } finally {
    signal?.removeEventListener('abort', stop);
    await task.destroy().catch(console.error);
  }
}

export async function readPdfLines(page) {
  const viewport = page.getViewport({ scale: 1 });
  const [a, b, c, d, e, f] = viewport.transform;
  const { items } = await page.getTextContent();
  const words = items.slice(0, 5000).flatMap(item => {
    const raw = item.str?.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ');
    if (!raw?.trim()) return [];
    const [tx, ty] = [item.transform[4], item.transform[5]];
    const size = Math.max(1, Math.hypot(item.transform[2], item.transform[3]) || item.height);
    return [{
      text: raw.trim(), leadingSpace: /^\s/.test(raw), trailingSpace: /\s$/.test(raw),
      x: (a * tx + c * ty + e) / viewport.width,
      baseline: (b * tx + d * ty + f) / viewport.height,
      size: size / viewport.height, em: size / viewport.width,
      width: Math.abs(item.width) / viewport.width,
    }];
  }).sort((left, right) => left.baseline - right.baseline || left.x - right.x);
  const rows = [];
  for (const word of words) {
    const line = rows.at(-1);
    if (line && Math.abs(line[0].baseline - word.baseline) <= Math.max(word.size, line[0].size) * 0.25) {
      line.push(word);
    } else rows.push([word]);
  }
  const lines = [];
  for (const row of rows) {
    let current;
    let end;
    let trailingSpace;
    for (const word of row.sort((left, right) => left.x - right.x)) {
      if (current && word.x - end <= 0.065 && Math.abs(current.size - word.size) < 0.014) {
        const space = trailingSpace || word.leadingSpace || word.x - end > word.em * 0.12;
        current.text += (space ? ' ' : '') + word.text;
        current.size = Math.max(current.size, word.size);
      } else {
        current = { text: word.text, x: word.x, y: word.baseline - word.size, size: word.size };
        lines.push(current);
      }
      end = word.x + word.width;
      trailingSpace = word.trailingSpace;
    }
  }
  return lines.filter(line => line.x >= 0 && line.x <= 1 && line.y >= -0.04 && line.y <= 1 &&
    line.size > 0 && line.size <= 1).slice(0, 2000).map(line => ({
    ...line, text: line.text.slice(0, 256),
  }));
}

export async function renderPdfCanvas(page, maximum, signal) {
  const size = page.getViewport({ scale: 1 });
  const scale = maximum / Math.max(size.width, size.height);
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const rendering = page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport });
  const cancel = () => rendering.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    if (signal?.aborted) cancel();
    await rendering.promise;
    return canvas;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}
