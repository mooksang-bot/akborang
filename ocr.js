import { clamp } from './model.js';

const root = new URL('./vendor/tesseract/', import.meta.url);
const local = file => new URL(file, root).href;
let library;

function loadLibrary() {
  library ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = local('tesseract.min.js');
    script.onload = () => resolve(window.Tesseract);
    script.onerror = () => {
      script.remove();
      reject(new Error('글자 인식 도구를 열 수 없습니다.'));
    };
    document.head.append(script);
  }).catch(error => {
    library = undefined;
    throw error;
  });
  return library;
}

function crop(image, top, bottom, width, threshold) {
  const originalWidth = image.naturalWidth || image.width;
  const originalHeight = image.naturalHeight || image.height;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = Math.min(1900, Math.max(1, Math.round((bottom - top) * originalHeight * width / originalWidth)));
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, top * originalHeight, originalWidth, (bottom - top) * originalHeight,
    0, 0, canvas.width, canvas.height);
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const histogram = new Uint32Array(256);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const gray = Math.round(0.21 * pixels.data[i] + 0.72 * pixels.data[i + 1] + 0.07 * pixels.data[i + 2]);
    pixels.data[i] = gray;
    histogram[gray]++;
  }
  if (threshold) {
    const cutoff = inkCutoff(histogram, pixels.data.length / 4);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const tone = pixels.data[i] <= cutoff ? 0 : 255;
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = tone;
    }
    ctx.putImageData(pixels, 0, 0);
  }
  const hasInk = histogram.slice(0, 220).reduce((total, amount) => total + amount, 0) >
    canvas.width * canvas.height * 0.0003;
  return { canvas, pixels, hasInk };
}

function inkCutoff(histogram, count) {
  const sum = histogram.reduce((total, amount, tone) => total + amount * tone, 0);
  let left = 0;
  let leftSum = 0;
  let best = 0;
  let cutoff = 180;
  for (let tone = 0; tone < 255; tone++) {
    left += histogram[tone];
    leftSum += histogram[tone] * tone;
    if (!left || left === count) continue;
    const variance = left * (count - left) * (leftSum / left - (sum - leftSum) / (count - left)) ** 2;
    if (variance > best) {
      best = variance;
      cutoff = tone;
    }
  }
  return clamp(cutoff + 18, 114, 212);
}

function chordBand(image) {
  const limit = 0.6;
  const { canvas, pixels } = crop(image, 0, limit, 720, false);
  const rows = [];
  const left = Math.round(canvas.width * 0.06);
  const right = canvas.width - left;
  for (let y = Math.floor(canvas.height * 0.12); y < canvas.height; y++) {
    let dark = 0;
    for (let x = left; x < right; x++) {
      if (pixels.data[(y * canvas.width + x) * 4] < 145) dark++;
    }
    if (dark / (right - left) > 0.43) rows.push(y);
  }
  // Neighboring dark rows may belong to one thick staff line.
  const centers = rows.filter((row, i) => !i || row - rows[i - 1] >= 3);
  const height = canvas.height;
  canvas.width = canvas.height = 1;
  for (const [index, start] of centers.entries()) {
    const gap = centers[index + 1] - start;
    if (!(gap >= 3 && gap <= height * 0.055) || centers.length < index + 4) continue;
    if ([2, 3].some(step => Math.abs(centers[index + step] - start - step * gap) > gap * 0.43)) continue;
    return { top: Math.max(0, (start - gap * 6.5) * limit / height),
      bottom: Math.max(0.04, (start - gap * 0.16) * limit / height), hasStaff: true };
  }
  return { top: 0.13, bottom: 0.47, hasStaff: false };
}

function asLines(data, top, bottom, canvas) {
  const duration = bottom - top;
  return (data.blocks ?? []).flatMap(block => block.paragraphs ?? []).flatMap(paragraph => paragraph.lines ?? [])
    .map(line => ({
      text: line.text.trim(), x: line.bbox.x0 / canvas.width,
      y: top + duration * line.bbox.y0 / canvas.height,
      size: duration * (line.bbox.y1 - line.bbox.y0) / canvas.height,
      confidence: Number(line.confidence) || 0,
    })).filter(line => line.text);
}

export async function readPhotoLines(image, signal, progress) {
  if (signal.aborted) throw signal.reason;
  const width = Math.min(2050, Math.max(900, (image.naturalWidth || image.width) * 2));
  const { top: chordTop, bottom: chordBottom, hasStaff } = chordBand(image);
  const header = crop(image, 0, 0.3, width, true);
  const harmony = crop(image, chordTop, chordBottom, width, true);
  let worker;
  let phase = 0;
  let reported = 11;
  let finished = false;
  let releaseAbort;
  let reportFailure;
  const interrupted = new Promise((_, reject) => {
    releaseAbort = () => reject(signal.reason);
    if (signal.aborted) releaseAbort();
    signal.addEventListener('abort', releaseAbort, { once: true });
    reportFailure = error => reject(error instanceof Error ? error : new Error(String(error)));
  });
  const stages = {
    'loading tesseract core': 12, 'initializing tesseract': 20,
    'loading language traineddata': 25, 'initializing api': 48,
  };
  const logger = item => {
    if (signal.aborted) return;
    const estimate = item.status === 'recognizing text' ? (phase === 1 ? 54 + item.progress * 25 :
      82 + item.progress * 16) : (stages[item.status] ?? reported - 3) + item.progress * 3;
    const percent = Math.max(reported, Math.min(98, Math.round(estimate)));
    if (percent > reported) progress(reported = percent);
  };
  try {
    if (!header.hasInk && !harmony.hasInk) return { lines: [], chordLines: [] };
    progress(reported);
    const tesseract = await Promise.race([loadLibrary(), interrupted]);
    const creating = tesseract.createWorker(['kor', 'eng'], tesseract.OEM.LSTM_ONLY, {
      workerPath: local('worker.min.js'), corePath: local('core/'), langPath: local('lang/'),
      workerBlobURL: false, gzip: true, cacheMethod: 'write', cachePath: 'akborang-tessdata-v6',
      logger, errorHandler: reportFailure,
    }).then(async created => {
      if (signal.aborted || finished) await created.terminate();
      return created;
    });
    worker = await Promise.race([creating, interrupted]);
    await Promise.race([worker.setParameters({ tessedit_pageseg_mode: tesseract.PSM.SPARSE_TEXT }), interrupted]);
    let lines = [];
    let chordLines = [];
    if (header.hasInk) {
      phase = 1;
      const { data } = await Promise.race([worker.recognize(header.canvas, {}, { blocks: true }), interrupted]);
      lines = asLines(data, 0, 0.3, header.canvas);
    }
    if (harmony.hasInk) {
      phase = 2;
      await Promise.race([worker.reinitialize('eng', tesseract.OEM.LSTM_ONLY), interrupted]);
      await Promise.race([worker.setParameters({
        tessedit_pageseg_mode: hasStaff ? tesseract.PSM.SINGLE_LINE : tesseract.PSM.SPARSE_TEXT,
        tessedit_char_whitelist: 'ABCDEFGmMaj#b♯♭0123456789susaddimug/# ()|',
      }), interrupted]);
      const { data } = await Promise.race([worker.recognize(harmony.canvas, {}, { blocks: true }), interrupted]);
      chordLines = asLines(data, chordTop, chordBottom, harmony.canvas);
    }
    return { lines, chordLines };
  } finally {
    finished = true;
    signal.removeEventListener('abort', releaseAbort);
    if (worker) await worker.terminate().catch(() => {});
    header.canvas.width = harmony.canvas.width = 1;
  }
}
