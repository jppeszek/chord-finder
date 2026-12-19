// Keeps a copy of the app so it opens without a connection.
// Online, the network wins, so a newly published version shows up on the next load.
const CACHE = 'chord-finder-v1';
const FILES = [
  './', 'style.css', 'manifest.webmanifest',
  'src/app.js', 'src/detector.js', 'src/theory.js',
  'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png',
].map((path) => new URL(path, self.registration.scope).href);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE)
    .then((cache) => cache.addAll(FILES.map((url) => new Request(url, { cache: 'no-cache' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('chord-finder-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = event.request.url.split(/[?#]/)[0].replace(/\/index\.html$/, '/');
  if (event.request.method === 'GET' && FILES.includes(url)) event.respondWith(load(url));
});

async function load(url) {
  const cache = await caches.open(CACHE);
  try {
    // The time limit keeps a very weak connection from blocking the app.
    const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    await cache.put(url, response.clone());
    return response;
  } catch (error) {
    const saved = await cache.match(url);
    if (saved) return saved;
    throw error;
  }
}
