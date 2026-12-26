// Network first, cache as fallback: always current online, still works offline.
self.addEventListener('install', (e) => e.waitUntil(caches.open('v1').then((c) => c.addAll(
  ['./', 'style.css', 'app.js', 'viewer.js', 'engine.js', 'worker.js', 'demo.js', 'synth.js', 'icon.svg', 'manifest.webmanifest']))));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); e.waitUntil(caches.open('v1').then((c) => c.put(e.request, copy))); }
    return r;
  }).catch(() => caches.match(e.request)));
});
