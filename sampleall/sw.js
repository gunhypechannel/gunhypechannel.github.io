// sw.js - offline support for the installed app. The app files are cached on install; fonts and the
// on-demand libraries (MP3 encoder, PDF writer) are cached the first time they are used.
const VERSION = 'sampleall-v22-202612101100';
const SHELL = ['./', 'index.html', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', "app.js","keypiano.js","lead.js","arrange.js","core.js","dsp.js","dsp2.js","engine.js","explorer.js","inst.js","library.js","notation.js","remix.js","sampler.js","fuse.js","lyrics.js","builder.js","plus.js","maker.js","gamekit.js","plus2.js","ai-worker.js","mdx.js","studio.js","teacher.js","game.js","nav.js","theory.js","ui.js","ui2.js","worker.js","ml.js","sep.js","samples/index.json"];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('sampleall-v') && k !== VERSION && k !== VERSION + '-ext').map(k => caches.delete(k)))).then(() => self.clients.claim())); });
// on a website (the phone version) the host cannot send the headers that let the AI models use every core, so the
// pages are given them here (the PC helper sends them itself)
const iso = r => { if (!r || r.status === 0 || r.type === 'opaqueredirect' || /^(localhost|127\.0\.0\.1)$/.test(location.hostname)) return r; const h = new Headers(r.headers); h.set('Cross-Origin-Opener-Policy', 'same-origin'); h.set('Cross-Origin-Embedder-Policy', 'credentialless'); return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h }); };
self.addEventListener('fetch', e => {
  const req = e.request; if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === location.origin && url.pathname.includes('/models/')) return; // AI model files: the app keeps its own decoded copy
  if (url.origin === location.origin) {
    // app files: always fetch the newest copy, and use the saved copy only when offline
    e.respondWith(caches.open(VERSION).then(async c => { try { const r = await fetch(req, { cache: 'no-store' }); if (r.ok) c.put(req, r.clone()); return iso(r); } catch (err) { return iso((await c.match(req, { ignoreSearch: true })) || Response.error()); } }));
    return;
  }
  if (/fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/.test(url.hostname)) {
    e.respondWith(caches.open(VERSION + '-ext').then(async c => { const hit = await c.match(req); if (hit) return hit; try { const r = await fetch(req); if (r.ok || r.type === 'opaque') c.put(req, r.clone()); return r; } catch (err) { return hit || Response.error(); } }));
  }
});
