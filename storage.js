import { COLORS, INKS, newSong, sectionRanges, uid } from './model.js';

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
export const getSong = id => transaction('readonly', store => store.get(id));
export const putSongs = songs => transaction('readwrite', store => {
  for (const song of songs) store.put(song);
});
export const deleteSong = id => transaction('readwrite', store => store.delete(id));
export const clearSongs = () => transaction('readwrite', store => store.clear());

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

async function imagePage(file) {
  let source;
  try {
    source = await decodeImage(file);
  } catch {
    throw new Error(`‘${file.name}’ 이미지를 열 수 없습니다. 사진 선택기에서 변환하거나 JPG 또는 PNG로 저장해 주세요.`);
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
  const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false,
    useSystemFonts: true, disableFontFace: false, enableXfa: false,
  });
  task.onPassword = () => { void task.destroy().catch(() => {}); };
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 150) throw new Error('PDF는 악보당 150쪽까지 추가할 수 있습니다.');
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number++) {
      progress(`PDF ${number} / ${pdf.numPages}쪽 읽는 중`);
      const page = await pdf.getPage(number);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: 2200 / Math.max(size.width, size.height) });
      const canvas = canvasFor(viewport.width, viewport.height);
      await page.render({ canvasContext: canvas.getContext('2d', { alpha: false }), viewport }).promise;
      pages.push(pageWith(await canvasImage(canvas, 'image/jpeg'), canvas.width, canvas.height));
      canvas.width = canvas.height = 1;
      page.cleanup();
    }
    return pages;
  } catch (error) {
    if (task.destroyed) throw new Error('암호로 보호된 PDF는 잠금을 푼 뒤 추가해 주세요.');
    throw error;
  } finally {
    if (!task.destroyed) await task.destroy();
  }
}

export async function createSong(details, files, progress) {
  if (!files.length) throw new Error('악보 파일을 선택해 주세요.');
  if (files.length > 150) throw new Error('악보당 150쪽까지 추가할 수 있습니다.');
  const isPdf = file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  if (files.some(isPdf)) {
    if (files.length !== 1) throw new Error('PDF 한 개 또는 이미지 여러 장을 선택해 주세요.');
    return newSong(details, await pdfPages(files[0], progress));
  }
  const pages = [];
  for (const [index, file] of files.entries()) {
    progress(`이미지 ${index + 1} / ${files.length}장 읽는 중`);
    pages.push(await imagePage(file));
  }
  return newSong(details, pages);
}

const MAX_FILE = 350 * 1024 * 1024;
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

async function parsePage(raw, anchors, heightMax = 10000) {
  const width = number(raw.width, 1, 10000, true);
  const height = number(raw.height, 1, heightMax, true);
  const match = typeof raw.data === 'string' && imageType.exec(raw.data);
  if (!match) invalid();
  let bytes;
  try {
    bytes = Uint8Array.from(atob(match[2]), char => char.charCodeAt(0));
  } catch {
    invalid();
  }
  const blob = new Blob([bytes], { type: match[1] });
  const signature = bytes.subarray(0, 12);
  const png = [137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => signature[i] === byte);
  const jpeg = signature[0] === 255 && signature[1] === 216 && signature[2] === 255;
  const webp = String.fromCharCode(...signature).match(/^RIFF[\s\S]{4}WEBP$/);
  if (!(match[1] === 'image/png' ? png : match[1] === 'image/jpeg' ? jpeg : webp)) invalid();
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
  return { blob, width, height, systems, strokes };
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
  const entries = [];
  for (const song of songs) {
    const { id, pages, ...metadata } = song;
    const encoded = [];
    for (const { blob, ...page } of pages) encoded.push({ ...page, data: await toDataURL(blob) });
    entries.push({ ...metadata, pages: encoded });
  }
  const filename = name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || '악보랑';
  return new File([JSON.stringify({ format: 'akborang', version: 1, songs: entries })],
    filename + '.akborang', { type: 'application/json' });
}

export function download(file) {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
