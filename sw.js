const CACHE = 'akborang-shell-v1.1.1';
const OCR_CACHE = 'akborang-ocr-v6.0.1';
const ROOT = new URL('./', self.location.href);
const SHELL = [
  './', './index.html', './style.css', './app.js', './model.js', './score.js', './storage.js',
  './pdf.js', './metadata.js', './detection.js', './ocr.js',
  './manifest.webmanifest', './icons/icon.svg', './icons/apple-touch.png', './icons/icon-192.png',
  './icons/icon-512.png', './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs',
].map(path => new URL(path, ROOT).href);
const assets = new Set(SHELL);
const ocrRoot = new URL('./vendor/tesseract/', ROOT);
const ocrAssets = new Set([
  'tesseract.min.js', 'worker.min.js', 'core/tesseract-core-lstm.wasm.js',
  'core/tesseract-core-simd-lstm.wasm.js', 'lang/kor.traineddata.gz', 'lang/eng.traineddata.gz',
].map(path => new URL(path, ocrRoot).href));

async function cacheOCR(request) {
  const cache = await caches.open(OCR_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone()).catch(() => {});
  return response;
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache =>
    cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' })))));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith('akborang-shell-') && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || request.headers.has('range')) return;
  const url = new URL(request.url);
  if (url.origin !== ROOT.origin) return;
  if (request.mode === 'navigate' && [ROOT.pathname, new URL('index.html', ROOT).pathname].includes(url.pathname)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(ROOT.href)).then(result => result || fetch(request)));
  } else if (assets.has(url.href)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(url.href)).then(result => result || fetch(request)));
  } else if (ocrAssets.has(url.href)) {
    event.respondWith(cacheOCR(request));
  }
});
