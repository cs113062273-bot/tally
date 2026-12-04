/* global BUILD, FILES, self, caches */
const scope = self.registration.scope;
const prefix = `tally:${scope}:`;
const version = prefix + BUILD;
const urls = new Set(FILES.map(file => new URL(file, scope).href));

self.addEventListener('install', event => {
  event.waitUntil(caches.open(version).then(cache => cache.addAll([...urls])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(names => Promise.all(names
    .filter(name => name.startsWith(prefix) && name !== version).map(name => caches.delete(name))))
    .then(() => self.clients.claim()));
});

async function rangeResponse(response, header) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match) return new Response(null, { status: 416 });
  const body = await response.blob();
  const start = match[1] ? Number(match[1]) : Math.max(0, body.size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(body.size - 1, Number(match[2])) : body.size - 1;
  const headers = new Headers({ 'Accept-Ranges': 'bytes' });
  if (start > end) {
    headers.set('Content-Range', `bytes */${body.size}`);
    return new Response(null, { status: 416, headers });
  }
  headers.set('Content-Type', response.headers.get('Content-Type') ?? 'video/mp4');
  headers.set('Content-Length', String(end - start + 1));
  headers.set('Content-Range', `bytes ${start}-${end}/${body.size}`);
  return new Response(body.slice(start, end + 1), { status: 206, headers });
}

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const key = request.mode === 'navigate' ? new URL('index.html', scope).href : request.url;
  if (!urls.has(key)) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    const cached = await cache.match(key);
    if (!cached) return fetch(request);
    const range = request.headers.get('Range');
    return range ? rangeResponse(cached, range) : cached;
  })());
});
