/**
 * Physics Walkie-Talkie — portable-build service worker.
 *
 * solo.html registers this on secure origins (https or localhost): the
 * installed copy must start with no network at all. Strategy:
 *
 *   - install:  pre-cache the game shell (HTML/CSS/JS/JSON/fonts/artwork)
 *   - fetch:    cache-first for same-origin GETs, except /socket.io (co-op
 *               transport) and /api/* (teacher snapshot must stay live)
 *   - activate: clean old cache versions, claim clients, and honor a
 *               SKIP_WAITING message so a new build boots immediately
 *
 * Co-op pages share the precache (the server already serves them), but the
 * worker is careful with the one knob players can change: `?server=` URLs and
 * config.js are runtime-cached, so if a class switches servers, a hard
 * reload (or the bump of CACHE_NAME below) drops the old copy.
 */
'use strict';

// Bumped to v2: the CLIL research layer joined the shell (test.html + test.js).
// Bumped to v3: playtest fixes across the shell, plus the planet sprites and
// app icons, which a fully offline first run of the space exam used to miss.
// Bumped to v4: the light lab's pixel-art props (lab_*.png) joined the shell.
// The exam bank (exam-bank.json) is deliberately NOT precached: it lives at
// the project root outside public/ precisely so it is not a static file, and
// the sanitized copy the student sees always comes from /api/exam/bank (in
// PASS_THROUGH below — the instrument must never be answered from a stale
// offline snapshot).
const CACHE_NAME = 'pwt-v4';
const PASS_THROUGH = [/^\/socket\.io(?:\/|$)/, /^\/api\//];

const CORE = [
  'index.html',
  'solo.html',
  'teacher.html',
  'test.html',
  'manifest.webmanifest',
  'config.js',
  'app.js',
  'solo.js',
  'teacher.js',
  'test.js',
  'style.css',
  'levels.json',
  'planets.js',
  'sfx.js',
  'icons.js',
  'physics.js',
  'physics-eval.js',
  'shadow.js',
  'shadow-eval.js',
  'mirror.js',
  'mirror-eval.js',
  'ramp.js',
  'ramp-eval.js',
  'fonts/press-start-2p-latin.woff2',
  'fonts/press-start-2p-latin-ext.woff2',
  'fonts/vt323-latin.woff2',
  'assets/pixel/ground_sand.png',
  'assets/pixel/char_operator.png',
  'assets/pixel/char_guide.png',
  'assets/pixel/ground_wood.png',
  'assets/pixel/crate.png',
  'assets/pixel/sky_wood.png',
  'assets/pixel/sky_sand.png',
  'assets/pixel/sky_ice.png',
  'assets/pixel/target.png',
  'assets/pixel/ground_ice.png',
  'assets/pixel/lab_laser.png',
  'assets/pixel/lab_stand_base.png',
  'assets/pixel/lab_mirror.png',
  'assets/pixel/lab_lamp_on.png',
  'assets/pixel/lab_lamp_off.png',
  'assets/pixel/lab_cell.png',
  'assets/planets/mercury.png',
  'assets/planets/venus.png',
  'assets/planets/earth.png',
  'assets/planets/mars.png',
  'assets/planets/jupiter.png',
  'assets/planets/saturn.png',
  'assets/planets/uranus.png',
  'assets/planets/neptune.png',
  'assets/planets/pluto.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(
      names.filter((name) => name !== CACHE_NAME).map((name) => caches.delete(name))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // external CDN etc. untouched
  if (PASS_THROUGH.some((rx) => rx.test(url.pathname))) return;

  // Cache-first: for an offline classroom the copy on disk IS the truth. There
  // is deliberately no background revalidation — a new game build ships by
  // bumping CACHE_NAME above (this is a bundled classroom asset, not hot-push
  // web content). The miss path also runtime-caches anything the shell grew.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(request, { ignoreSearch: true });
    if (cached) return cached;

    try {
      const fresh = await fetch(request);
      if (fresh && fresh.ok) {
        cache.put(request, fresh.clone()).catch(() => {});
      }
      return fresh;
    } catch (err) {
      const lastKnown = await cache.match(url.pathname);
      if (lastKnown) return lastKnown;
      throw err;
    }
  })());
});
