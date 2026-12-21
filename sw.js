/* PokeME · service worker: tiene sul telefono i file dell'app, così si apre anche senza rete e parte più veloce.
   - La pagina (index.html) si chiede prima alla rete (massimo 3 secondi), così gli aggiornamenti arrivano subito;
     senza rete, o se la rete è troppo lenta, si usa la copia salvata.
   - Gli altri file dell'app hanno la versione nell'indirizzo (?v=45): si prendono dal telefono, e dalla rete solo la prima volta.
   - version.json, la collezione online (DR HUB) e il catalogo (TCGdex) non passano di qui.
   VERSION va cambiata insieme ad APP_VERSION in app.js: così il telefono scarica la nuova versione e butta la vecchia. */
const VERSION = 45;
const CACHE = 'pokeme-' + VERSION;
const V = '?v=' + VERSION;
const SHELL = ['./', 'app.js' + V, 'cloud.js' + V, 'pokedex.js' + V, 'ja-names.js' + V, 'ja-cards.js' + V, 'style.css' + V, 'vendor/supabase.min.js' + V,
  'manifest.webmanifest' + V, 'icons/icon.svg' + V, 'icons/icon-180.png' + V, 'icons/icon-192.png' + V, 'icons/icon-512.png' + V, 'fonts/fredoka.woff2?v=1'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('pokeme-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function page(req) {
  const c = await caches.open(CACHE);
  const net = fetch(req).then((r) => { if (r.ok) c.put('./', r.clone()); return r; });
  const slow = new Promise((res) => setTimeout(() => res(null), 3000));
  try {
    const r = await Promise.race([net, slow]);
    if (r) return r;
  } catch (e) { /* senza rete: copia salvata */ }
  const saved = await c.match('./');
  return saved || net;
}
async function file(req) {
  const c = await caches.open(CACHE);
  const saved = await c.match(req);
  if (saved) return saved;
  const r = await fetch(req);
  if (r.ok && new URL(req.url).search.startsWith('?v=')) c.put(req, r.clone());
  return r;
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') { e.respondWith(page(req)); return; }
  if (url.pathname.endsWith('version.json') || url.pathname.endsWith('sw.js') || url.pathname.endsWith('test.html')) return;
  e.respondWith(file(req));
});
