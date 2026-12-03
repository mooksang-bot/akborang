const CACHE = 'akborang-shell-v1.0.0';
const ROOT = new URL('./', self.location.href);
const SHELL = [
  './', './index.html', './style.css', './app.js', './model.js', './score.js', './storage.js',
  './manifest.webmanifest', './icons/icon.svg', './icons/apple-touch.png', './icons/icon-192.png',
  './icons/icon-512.png', './vendor/pdfjs/pdf.min.mjs', './vendor/pdfjs/pdf.worker.min.mjs',
].map(path => new URL(path, ROOT).href);
const assets = new Set(SHELL);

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
  }
});
