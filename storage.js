import { COLORS, INKS, newSong, sectionRanges, uid } from './model.js';
import { isPdf, readPdfLines, renderPdfCanvas, withPdf } from './pdf.js';

const dbReady = new Promise((resolve, reject) => {
  const request = indexedDB.open('akborang', 1);
  request.onupgradeneeded = () => request.result.createObjectStore('songs', { keyPath: 'id' });
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function transaction(mode, run) {
  const db = await dbReady;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('songs', mode);
    const result = run(tx.objectStore('songs'));
    tx.oncomplete = () => resolve(result?.result);
    tx.onabort = () => reject(tx.error);
  });
}

export const getSongs = () => transaction('readonly', store => store.getAll());
export const putSongs = songs => transaction('readwrite', store => {
  for (const song of songs) store.put(song);
});
export const deleteSong = id => transaction('readwrite', store => store.delete(id));
export const clearSongs = () => transaction('readwrite', store => store.clear());

export async function applyFoundInfo(id, expected, findings) {
  return transaction('readwrite', store => {
    const request = store.get(id);
    request.onsuccess = () => {
      const song = request.result;
      if (!song) return;
      let changed = false;
      for (const [field, match] of Object.entries(findings)) {
        if (song[field] !== expected[field]) continue;
        song[field] = match.value;
        song.autoInfo = { ...song.autoInfo, [field]: match };
        changed = true;
      }
      if (changed) {
        song.updated = Date.now();
        store.put(song);
      }
    };
  });
}

export async function decodeImage(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function pageWith(blob, width, height) {
  return { blob, width, height, systems: [], strokes: [] };
}

function canvasImage(canvas, type) {
  return new Promise((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(new Error('페이지 이미지를 만들 수 없습니다.')),
    type, 0.94,
  ));
}

function canvasFor(width, height) {
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2400 / Math.max(width, height));
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return canvas;
}

const MAX_DIMENSION = 10000;
const MAX_FILE = 350 * 1024 * 1024;

function detectImageType(bytes) {
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return 'image/png';
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (/^RIFF[\s\S]{4}WEBP$/.test(String.fromCharCode(...bytes))) return 'image/webp';
  return '';
}

async function imagePage(file) {
  const type = detectImageType(new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  const heic = /\.(heic|heif)$/i.test(file.name) || /^image\/(heic|heif)$/.test(file.type);
  if (!type && !heic) throw new Error('JPG, PNG, WebP 또는 HEIC 이미지를 선택해 주세요.');
  const original = type ? file.slice(0, file.size, type) : file;
  let source;
  try {
    source = await decodeImage(original);
  } catch {
    throw new Error(`‘${file.name}’ 이미지를 열 수 없습니다. 사진 선택기에서 변환하거나 JPG 또는 PNG로 저장해 주세요.`);
  }
  if (type && Math.max(source.naturalWidth, source.naturalHeight) <= MAX_DIMENSION &&
      file.size <= 45 * 1024 * 1024) {
    return pageWith(original, source.naturalWidth, source.naturalHeight);
  }
  const canvas = canvasFor(source.naturalWidth, source.naturalHeight);
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const blob = await canvasImage(canvas, file.type === 'image/png' ? 'image/png' : 'image/jpeg');
  const page = pageWith(blob, canvas.width, canvas.height);
  canvas.width = canvas.height = 1;
  return page;
}

async function pdfPages(file, progress) {
  return withPdf(file, async pdf => {
    if (pdf.numPages > 150) throw new Error('PDF는 악보당 150쪽까지 추가할 수 있습니다.');
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      progress(`PDF ${number} / ${pdf.numPages}쪽 읽는 중`);
      const page = await pdf.getPage(number);
      const canvas = await renderPdfCanvas(page, 2200);
      const entry = pageWith(await canvasImage(canvas, 'image/jpeg'), canvas.width, canvas.height);
      if (number === 1) {
        const lines = await readPdfLines(page).catch(() => []);
        if (lines.length) entry.textLines = lines;
      }
      pages.push(entry);
      canvas.width = canvas.height = 1;
      page.cleanup();
    }
    return pages;
  });
}

export async function createSong(details, files, progress) {
  if (!files.length) throw new Error('악보 파일을 선택해 주세요.');
  if (files.length > 150) throw new Error('악보당 150쪽까지 추가할 수 있습니다.');
  const sourceName = files[0].name.slice(0, 255);
  if (files.some(isPdf)) {
    if (files.length !== 1) throw new Error('PDF 한 개 또는 이미지 여러 장을 선택해 주세요.');
    return newSong({ ...details, sourceName }, await pdfPages(files[0], progress));
  }
  const pages = [];
  for (const [index, file] of files.entries()) {
    progress(`이미지 ${index + 1} / ${files.length}장 읽는 중`);
    pages.push(await imagePage(file));
  }
  return newSong({ ...details, sourceName }, pages);
}

const imageType = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/;
const invalid = () => { throw new Error('지원하지 않거나 손상된 악보랑 파일입니다.'); };

function string(value, max, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) invalid();
  return value;
}

function number(value, min, max, integer = false) {
  if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) invalid();
  return value;
}

function array(value, max, min = 0) {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid();
  return value;
}

function choice(value, options) {
  if (!options.includes(value)) invalid();
  return value;
}

function bool(value) {
  if (typeof value !== 'boolean') invalid();
  return value;
}

function uniqueId(value, ids) {
  const id = string(value, 80, true);
  if (ids.has(id)) invalid();
  ids.add(id);
  return id;
}

async function parsePage(raw, anchors) {
  const width = number(raw.width, 1, MAX_DIMENSION, true);
  const height = number(raw.height, 1, MAX_DIMENSION, true);
  const match = typeof raw.data === 'string' && imageType.exec(raw.data);
  if (!match) invalid();
  let bytes;
  try {
    const binary = atob(match[2]);
    bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  } catch {
    invalid();
  }
  const blob = new Blob([bytes], { type: match[1] });
  if (detectImageType(bytes.subarray(0, 12)) !== match[1]) invalid();
  const image = await decodeImage(blob).catch(invalid);
  if (image.naturalWidth !== width || image.naturalHeight !== height) invalid();

  const systems = array(raw.systems, 500).map(system => {
    const id = uniqueId(system.id, anchors);
    const x = number(system.x, 0, 1);
    const y = number(system.y, 0, 1);
    const w = number(system.w, 0.001, 1 - x + 1e-8);
    const h = number(system.h, 0.001, 1 - y + 1e-8);
    let previousX = x;
    const bars = array(system.bars, 500).map(bar => {
      const barX = number(bar.x, x, x + w);
      if (barX <= previousX || barX >= x + w) invalid();
      previousX = barX;
      return { id: uniqueId(bar.id, anchors), x: barX };
    });
    return { id, x, y, w, h, bars };
  });

  const strokeIds = new Set();
  const strokes = array(raw.strokes, 10000).map(stroke => {
    const id = uniqueId(stroke.id, strokeIds);
    const type = choice(stroke.type, ['pen', 'highlight', 'cover', 'text']);
    const points = array(stroke.points, 20000, 1).map(point => {
      if (!Array.isArray(point) || point.length !== 2) invalid();
      return [number(point[0], 0, 1), number(point[1], 0, 1)];
    });
    const ink = choice(stroke.ink, [...INKS, '#ffce45', '#ffffff']);
    const width = number(stroke.width, 0.0001, 0.15);
    return { id, type, points, ink, width, ...(type === 'text' ? { text: string(stroke.text, 160, true) } : {}) };
  });
  const page = { blob, width, height, systems, strokes };
  if (raw.textLines !== undefined) {
    page.textLines = array(raw.textLines, 2000).map(line => ({
      text: string(line.text, 256, true),
      x: number(line.x, 0, 1),
      y: number(line.y, -0.04, 1),
      size: number(line.size, 0, 1),
    }));
  }
  return page;
}

async function parseSong(raw) {
  const anchors = new Set();
  const sectionIds = new Set();
  const formIds = new Set();
  const title = string(raw.title, 100, true);
  const key = string(raw.key, 20);
  const bpm = raw.bpm === null ? null : number(raw.bpm, 1, 400, true);
  const updated = number(raw.updated, 0, 8640000000000000, true);
  const pickup = bool(raw.pickup);
  const pages = [];
  for (const page of array(raw.pages, 150, 1)) pages.push(await parsePage(page, anchors));
  const sections = array(raw.sections, 5000).map(section => {
    const id = uniqueId(section.id, sectionIds);
    if (!anchors.has(section.first) || !anchors.has(section.last)) invalid();
    return {
      id, first: section.first, last: section.last,
      label: string(section.label, 40, true), color: choice(section.color, COLORS),
    };
  });
  const form = array(raw.form, 5000).map(item => {
    const id = uniqueId(item.id, formIds);
    if (item.sectionId === undefined) return { id, text: string(item.text, 80, true) };
    if (!sectionIds.has(item.sectionId)) invalid();
    return { id, sectionId: item.sectionId, ...(item.count === undefined ? {} : { count: bool(item.count) }) };
  });
  const song = { id: uid(), title, key, bpm, updated, pickup, pages, sections, form };
  if (raw.sourceName !== undefined) song.sourceName = string(raw.sourceName, 255);
  if (raw.autoInfo !== undefined) {
    song.autoInfo = {};
    for (const field of ['title', 'key']) {
      const match = raw.autoInfo[field];
      if (match === undefined) continue;
      if (match.value !== song[field]) invalid();
      song.autoInfo[field] = {
        value: match.value,
        source: choice(match.source, ['파일 이름', 'PDF 글자', '사진 글자 인식', '코드 추정']),
        confidence: choice(match.confidence, ['높음', '보통', '낮음']),
      };
    }
  }
  const ranges = sectionRanges(song);
  if (ranges.length !== sections.length || ranges.some((range, i) => i && range.start <= ranges[i - 1].end)) invalid();
  return song;
}

export async function readBackup(file, progress) {
  if (file.size > MAX_FILE) throw new Error('350MB를 넘는 파일은 불러올 수 없습니다.');
  let payload;
  try {
    payload = JSON.parse(await file.text());
  } catch {
    invalid();
  }
  if (payload?.format !== 'akborang' || payload.version !== 1) invalid();
  const songs = [];
  const entries = array(payload.songs, 1000);
  try {
    for (const [index, song] of entries.entries()) {
      progress(`악보 ${index + 1} / ${entries.length}개 확인 중`);
      songs.push(await parseSong(song));
    }
  } catch (error) {
    if (error instanceof TypeError) invalid();
    throw error;
  }
  return songs;
}

function toDataURL(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export async function makeBackup(songs, name) {
  const pageBytes = songs.flatMap(song => song.pages).reduce((size, page) => size + page.blob.size, 0);
  const sizeError = '백업 파일의 최대 크기는 350MB입니다. 악보를 한 곡씩 저장해 주세요.';
  if (songs.length > 1000 || pageBytes * 4 / 3 > MAX_FILE) throw new Error(sizeError);
  const entries = [];
  for (const song of songs) {
    const { id, pages, ...metadata } = song;
    const encoded = [];
    for (const { blob, ...page } of pages) encoded.push({ ...page, data: await toDataURL(blob) });
    entries.push({ ...metadata, pages: encoded });
  }
  const filename = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || '악보랑';
  const file = new File([JSON.stringify({ format: 'akborang', version: 1, songs: entries })],
    filename + '.akborang', { type: 'application/json' });
  if (file.size > MAX_FILE) throw new Error(sizeError);
  return file;
}

export function download(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
