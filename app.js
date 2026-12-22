'use strict';
/* PokeME — catalogo delle carte Pokémon di famiglia.
   Una sola collezione per tutti. I dati stanno sul telefono (IndexedDB) e, con l'accesso,
   si sincronizzano con DR HUB (cloud.js). Il catalogo delle carte arriva da TCGdex.

   Numero di versione: va aumentato a ogni modifica, qui, nei ?v= di index.html e
   manifest.webmanifest, in version.json e in VERSION di sw.js, così i telefoni scaricano i file nuovi. */
const APP_VERSION = 51;

const API = 'https://api.tcgdex.net/v2/';
const DAY = 864e5;
const LANGS = { it: 'Italiano', en: 'Inglese', ja: 'Giapponese' };
const LANG_SHORT = { it: 'IT', en: 'EN', ja: 'JA' };
const CONDS = [['MT', 'Mint'], ['NM', 'Near Mint'], ['EX', 'Excellent'], ['GD', 'Good'], ['LP', 'Light Played'], ['PL', 'Played'], ['PO', 'Poor']];
const VARIANTS = { normal: 'Normale', reverse: 'Reverse', holo: 'Holo', firstEdition: 'Prima edizione' };
/* Tipo e rarità arrivano da TCGdex nella lingua della carta (Pokémon/Pokemon, Comune/Common…):
   si mostrano e si filtrano sempre con il nome italiano, così non compaiono due volte. */
const CATEGORY_IT = { pokemon: 'Pokémon', 'pokémon': 'Pokémon', trainer: 'Allenatore', allenatore: 'Allenatore', energy: 'Energia', energia: 'Energia' };
const RARITY_IT = {
  'common': 'Comune', 'uncommon': 'Non comune', 'rare': 'Rara', 'holo rare': 'Olografica Rara', 'rare holo': 'Olografica Rara',
  'holo rare v': 'Olografica Rara V', 'holo rare vmax': 'Olografica Rara VMAX', 'holo rare vstar': 'Olografica Rara VSTAR',
  'double rare': 'Rara doppia', 'illustration rare': 'Rara illustrazione', 'special illustration rare': 'Rara illustrazione speciale',
  'hyper rare': 'Rara iper', 'secret rare': 'Rara segreta', 'segreto rara': 'Rara segreta', 'ultra rare': 'Ultrarara',
  'shiny ultra rare': 'Ultrarara cromatica', 'ultrarara cromatica': 'Ultrarara cromatica', 'shiny rare': 'Rara cromatica',
  'radiant rare': 'Rara lucente', 'rara lucente': 'Rara lucente', 'ace spec rare': 'Rara Asso Tattico', 'rara asso tattico': 'Rara Asso Tattico',
  'black white rare': 'Rara Bianco e Nero', 'full art trainer': "Allenatore d'arte completa", 'mega hyper rare': 'Mega Iper Rara',
  'mega iper raro': 'Mega Iper Rara', 'none': 'Nessuna', 'nessuna': 'Nessuna',
};
const catLabel = (c) => (c ? CATEGORY_IT[String(c).toLowerCase()] || c : '');
const rarLabel = (r) => { if (!r) return ''; const v = RARITY_IT[String(r).toLowerCase()] || r; return v.charAt(0).toUpperCase() + v.slice(1); };
const PLACE_KINDS = ['Raccoglitore', 'Scatola', 'Mazzo'];
/* Prodotti sigillati: sempre chiusi, inseriti a mano. */
const SEALED_TYPES = [['box', 'Booster box / display'], ['etb', 'ETB'], ['pack', 'Bustina'], ['blister', 'Blister'], ['tin', 'Tin / mini tin'], ['premium', 'Collezione premium o speciale']];
const SEALED_LABEL = Object.fromEntries(SEALED_TYPES);
const isSealed = (i) => i && i.kind === 'sealed';

/* ================= UTILITÀ ================= */
const $ = (id) => document.getElementById(id);
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const eurFmt = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const numFmt = new Intl.NumberFormat('it-IT');
function money(n) { return n == null || isNaN(n) ? '—' : eurFmt.format(n); }
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function pref(key, fallback) { try { const v = localStorage.getItem('pokeme.' + key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; } }
function setPref(key, value) { try { localStorage.setItem('pokeme.' + key, JSON.stringify(value)); } catch (e) { /* niente */ } }
async function pool(list, n, fn) {
  let i = 0;
  const run = async () => { while (i < list.length) { const x = list[i++]; await fn(x); } };
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, run));
}
/* Numero della carta senza zeri davanti: «025» e «25» sono la stessa carta, «TG05» e «tg5» anche. */
function normNum(s) {
  s = String(s || '').trim().toLowerCase().split('/')[0].trim();
  if (/^\d+$/.test(s)) return String(parseInt(s, 10));
  return s.replace(/^([a-z]+)0+(\d)/, '$1$2');
}
function isBase(n, official) { return /^\d+$/.test(String(n)) && parseInt(n, 10) <= official; }
function numSort(a, b) {
  const na = parseInt(a, 10), nb = parseInt(b, 10);
  if (!isNaN(na) && !isNaN(nb) && na !== nb) return na - nb;
  return String(a).localeCompare(String(b), 'it', { numeric: true });
}

let toastTimer;
function toast(msg, action) {
  const el = $('toast');
  el.innerHTML = esc(msg) + (action ? `<button type="button">${esc(action.label)}</button>` : '');
  el.style.pointerEvents = action ? 'auto' : 'none';
  if (action) el.querySelector('button').onclick = () => { el.classList.remove('show'); action.run(); };
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.classList.remove('show'); el.style.pointerEvents = 'none'; }, action ? 5000 : 2600);
}

/* ================= REGISTRO DEGLI ERRORI =================
   Gli errori dell'app finiscono su DR HUB (tabella pokemon_errors, solo scrittura), così si vedono anche se nessuno li segnala.
   Al massimo 20 per apertura, senza ripetere lo stesso; senza accesso o senza rete aspettano sul telefono. */
const errSeen = new Set();
let errSent = 0;
function reportError(message, detail, place) {
  try {
    const msg = String(message || 'errore').slice(0, 500);
    if (errSeen.has(msg) || errSent >= 20) return;
    errSeen.add(msg); errSent++;
    const row = { version: typeof APP_VERSION !== 'undefined' ? APP_VERSION : null, message: msg, detail: String(detail || '').slice(0, 2000), place: String(place || location.hash || '').slice(0, 200) };
    const wait = JSON.parse(localStorage.getItem('pokeme.errWait') || '[]').slice(-19);
    wait.push(row);
    localStorage.setItem('pokeme.errWait', JSON.stringify(wait));
    flushErrors();
  } catch (e) { /* il registro non deve mai rompere l'app */ }
}
async function flushErrors() {
  try {
    if (typeof sb === 'undefined' || !sb || typeof cloudUser === 'undefined' || !cloudUser || !navigator.onLine) return;
    const wait = JSON.parse(localStorage.getItem('pokeme.errWait') || '[]');
    if (!wait.length) return;
    localStorage.setItem('pokeme.errWait', '[]');
    const { error } = await sb.from('pokemon_errors').insert(wait);
    if (error) console.warn('[PokeME] registro errori', error.message);
  } catch (e) { /* riprova alla prossima */ }
}
window.addEventListener('error', (e) => { if (e.message) reportError(e.message, `${e.filename || ''}:${e.lineno || ''}:${e.colno || ''} ${(e.error && e.error.stack) || ''}`, 'error'); });
window.addEventListener('unhandledrejection', (e) => { const r = e.reason; reportError((r && r.message) || String(r), (r && r.stack) || '', 'promise'); });

/* ================= ARCHIVIO SUL TELEFONO =================
   IndexedDB con due cassetti: «kv» per la collezione e i prezzi, «cache» per il catalogo scaricato.
   Se un salvataggio non riesce compare un avviso fisso finché il successivo non va a buon fine. */
const IDB_NAME = 'pokeme';
const STORAGE_KEY = 'pokeme.v1';
let idb = null, persistOk = true, persistBusy = null, persistAgain = false;
let stateReadyResolve;
const stateReady = new Promise((r) => { stateReadyResolve = r; });
let state = { items: [], places: [], binders: { list: [], at: 0 }, hidden: {}, openings: {} }; // hidden: «negozio:id» → { h: nascosto sì/no, at }; openings: aperture di bustine, id → { …, at, del }
let prices = {}; // id carta → { t, a, th, ah, at }

function idbOpen() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => { req.result.createObjectStore('kv'); req.result.createObjectStore('cache'); };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch (e) { resolve(null); }
  });
}
function idbGet(store, key) {
  return new Promise((resolve) => {
    if (!idb) return resolve(undefined);
    try { const r = idb.transaction(store).objectStore(store).get(key); r.onsuccess = () => resolve(r.result); r.onerror = () => resolve(undefined); } catch (e) { resolve(undefined); }
  });
}
function idbPut(store, key, value) {
  return new Promise((resolve) => {
    if (!idb) return resolve(false);
    try {
      const tx = idb.transaction(store, 'readwrite');
      tx.objectStore(store).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch (e) { resolve(false); }
  });
}
function setPersistWarning(bad) { persistOk = !bad; $('save-warning').hidden = !bad; }
function persistState() {
  if (persistBusy) { persistAgain = true; return persistBusy; }
  persistBusy = (async () => {
    let ok;
    do {
      persistAgain = false;
      const json = JSON.stringify(state);
      if (idb) ok = await idbPut('kv', 'state', json);
      else { try { localStorage.setItem(STORAGE_KEY, json); ok = true; } catch (e) { ok = false; } }
    } while (persistAgain && ok);
    persistBusy = null;
    if (!ok) { setPersistWarning(true); toast('Non riesco a salvare sul telefono. Scarica un backup da Altro.'); }
    else if (!persistOk) { setPersistWarning(false); toast('Salvataggio tornato a posto.'); }
    return ok;
  })();
  return persistBusy;
}
async function loadStateAsync() {
  idb = await idbOpen();
  let raw = idb ? await idbGet('kv', 'state') : null;
  if (!raw) { try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; } }
  try {
    if (raw) {
      const data = JSON.parse(raw);
      state.items = Array.isArray(data.items) ? data.items : [];
      state.places = Array.isArray(data.places) ? data.places : [];
      if (data.binders && Array.isArray(data.binders.list)) state.binders = data.binders;
      if (data.hidden && typeof data.hidden === 'object') state.hidden = data.hidden;
      if (data.openings && typeof data.openings === 'object') state.openings = data.openings;
      // Carte entrate con il nome inglese (catalogo italiano senza traduzione): nome all'italiana, una volta sola.
      let fixed = 0;
      for (const it of state.items) if (it.name && it.lang !== 'en' && it.lang !== 'ja' && !isSealed(it) && itName(it.name) !== it.name) { it.name = itName(it.name); it.updatedAt = Date.now(); fixed++; }
      if (fixed) setTimeout(() => saveState(), 0);
    }
  } catch (e) { console.warn('[PokeME] lettura dei dati', e); }
  const p = idb ? await idbGet('kv', 'prices') : null;
  if (p && typeof p === 'object') prices = p;
  stateReadyResolve();
}
/* Salva e, poco dopo, sincronizza con la collezione online. */
function saveState() {
  persistState();
  if (typeof scheduleSync === 'function') scheduleSync();
  return persistOk;
}
const savePrices = debounce(() => { idbPut('kv', 'prices', prices); }, 800);

/* ================= CATALOGO (TCGdex) =================
   Gruppo «x» = italiano e inglese (stesse espansioni, stessi codici); gruppo «ja» = giapponese.
   Tutto quello che si scarica resta nel telefono: la seconda volta è istantaneo e funziona anche senza rete. */
const mem = new Map();
async function cached(key, ttl, fetcher) {
  const m = mem.get(key);
  if (m && Date.now() - m.at < ttl) return m.data;
  const c = await idbGet('cache', key);
  if (c && (Date.now() - c.at < ttl || !navigator.onLine)) { mem.set(key, c); return c.data; }
  try {
    const data = await fetcher();
    const rec = { at: Date.now(), data };
    mem.set(key, rec);
    idbPut('cache', key, rec);
    return data;
  } catch (e) {
    if (c) { mem.set(key, c); return c.data; }
    throw e;
  }
}
async function api(path) {
  const r = await fetch(API + path);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('TCGdex ' + r.status);
  return r.json();
}
const groupOf = (lang) => (lang === 'ja' ? 'ja' : 'x');
const catLang = (group) => (group === 'ja' ? 'ja' : 'it');
const asset = (u) => (u ? u + '.webp' : '');

const idx = { x: null, ja: null };
const idxLoading = {};
/* Elenco delle espansioni, ordinate per serie come escono. Esclude Pokémon TCG Pocket (solo digitale). */
function loadIndex(group) {
  if (idx[group]) return Promise.resolve(idx[group]);
  if (idxLoading[group]) return idxLoading[group];
  idxLoading[group] = cached('idx:' + group, 7 * DAY, async () => {
    const base = group === 'ja' ? 'ja' : 'en';
    const series = (await api(base + '/series')).filter((s) => s.id !== 'tcgp');
    let itSeries = new Map(), itSets = new Map();
    if (group === 'x') {
      const [a, b] = await Promise.all([api('it/series'), api('it/sets')]);
      itSeries = new Map((a || []).map((s) => [s.id, s.name]));
      itSets = new Map((b || []).map((s) => [s.id, s]));
    }
    const details = {};
    await pool(series, 6, async (s) => { details[s.id] = await api(base + '/series/' + encodeURIComponent(s.id)); });
    const sets = [];
    for (const s of series) {
      const d = details[s.id];
      for (const st of (d && d.sets) || []) {
        const it = itSets.get(st.id);
        sets.push({
          id: st.id,
          name: (it && it.name ? it.name.trim() : '') || st.name,
          nameEn: group === 'x' ? st.name : '',
          serie: s.id,
          serieName: itSeries.get(s.id) || s.name,
          official: (st.cardCount && st.cardCount.official) || 0,
          total: (st.cardCount && st.cardCount.total) || 0,
          symbol: st.symbol || '',
          logo: (it && it.logo) || st.logo || '',
        });
      }
    }
    return sets.map((s, i) => ({ ...s, order: i }));
  }).then((sets) => {
    if (group === 'ja' && typeof JA_SET_NAMES !== 'undefined') {
      sets = sets.map((s) => ({ ...s, nameJa: s.name, name: JA_SET_NAMES[s.id] || s.name, serieName: JA_SERIES_NAMES[s.serie] || s.serieName }));
    }
    idx[group] = { sets, byId: new Map(sets.map((s) => [s.id, s])) };
    delete idxLoading[group];
    return idx[group];
  }, (e) => { delete idxLoading[group]; throw e; });
  return idxLoading[group];
}
/* Espansioni giapponesi: il codice (stampato in basso a sinistra sulle carte) in evidenza prima del nome. */
const setTitle = (s) => (s.nameJa ? `<span class="scode">${esc(s.id)}</span>` : '') + esc(s.name);
const setJaLine = (s) => (s.nameJa && s.nameJa.toLowerCase() !== s.name.toLowerCase() ? esc(s.nameJa) + ' · ' : '');
const setHay = (s) => `${s.name} ${s.nameEn || ''} ${s.nameJa || ''} ${s.id}`.toLowerCase();
function setInfo(id) { return (idx.x && idx.x.byId.get(id)) || (idx.ja && idx.ja.byId.get(id)) || null; }
function setNameOf(it) { const s = setInfo(it.setId); return (s && s.name) || it.setName || it.setId || ''; }
function setIdOfCard(cardId, group) {
  const ix = idx[group];
  let i = cardId.lastIndexOf('-');
  while (i > 0) {
    const p = cardId.slice(0, i);
    if (!ix || ix.byId.has(p)) return p;
    i = cardId.lastIndexOf('-', i - 1);
  }
  return '';
}

/* ===== Collezione Classica del 30° (30th-c) =====
   Sulle carte è stampato il numero della carta ORIGINALE (Charizard 4/102, come nel Set Base), e TCGdex non ha ancora le immagini.
   Per ognuna: carta della Classica, espansione e numero originali, immagine dell'originale (stesso disegno, senza bordo dorato).
   Fonte dei numeri: cardrake.com (cel30c), controllati uno per uno con il catalogo TCGdex il 20/12/2026. */
const CLASSIC_SET = '30th-c';
const CLASSIC = new Map([
  ['001', 'base1', '4', 102, 'base/base1/4'],
  ['002', 'ex1', '5', 109, 'ex/ex1/5'],
  ['003', 'ex11', '11', 113, 'ex/ex11/11'],
  ['004', 'bw10', '11', 101, 'bw/bw10/11'],
  ['005', 'gym1', '18', 132, 'gym/gym1/18'],
  ['006', 'ex7', '19', 109, 'ex/ex7/19'],
  ['007', 'neo1', '25', 111, 'neo/neo1/25'],
  ['008', 'sm9', '33', 181, 'sm/sm9/33'],
  ['009', 'xy9', '41', 122, 'xy/xy9/41'],
  ['010', 'dp6', '43', 146, 'dp/dp6/43'],
  ['011', 'pl1', '47', 127, 'pl/pl1/47'],
  ['012', 'swsh4', '50', 185, 'swsh/swsh4/50'],
  ['013', 'sm4', '57', 111, 'sm/sm4/57'],
  ['014', 'base1', '58', 102, 'base/base1/58'],
  ['015', 'gym2', '69', 132, 'gym/gym2/69'],
  ['016', 'bw6', '85', 124, 'bw/bw6/85'],
  ['017', 'sm1', '89', 149, 'sm/sm1/89'],
  ['018', 'hgss4', '94', 102, 'hgss/hgss4/94'],
  ['019', 'hgss4', '99', 102, 'hgss/hgss4/99'],
  ['020', 'hgss4', '100', 102, 'hgss/hgss4/100'],
  ['021', 'bw3', '101', 101, 'bw/bw3/101'],
  ['022', 'dp4', '106', 106, 'dp/dp4/106'],
  ['023', 'xy5', '106', 160, 'xy/xy5/106'],
  ['024', 'neo4', '106', 105, 'neo/neo4/106'],
  ['025', 'ex10', '108', 115, 'ex/ex10/108'],
  ['026', 'swsh8', '114', 264, 'swsh/swsh8/114'],
  ['027', 'swsh9', '123', 172, 'swsh/swsh9/123'],
  ['028', 'swsh1', '138', 202, 'swsh/swsh1/138'],
  ['029', 'ecard2', '149', 147, 'ecard/ecard2/149'],
  ['030', 'sv02', '203', 193, 'sv/sv02/203'],
].map(([n, set, num, tot, img]) => [`${CLASSIC_SET}-${n}`, { n, set, num, tot, img: 'https://assets.tcgdex.net/en/' + img }]));
/* Immagini di Limitless TCG (limitlesstcg.com) per le carte che TCGdex non ha ancora: promo MEP, Classiche, espansioni appena uscite.
   «ltc:CODICE/CODICE_NUM_R» diventa …_IT_SM.png (griglia) o …_IT_LG.png (zoom); se manca l'italiano si prova l'inglese.
   CODICE è il codice ufficiale dell'espansione (DLR, MEP…), che TCGdex dà nei dettagli dell'espansione (loadCodes).
   Le Classiche su Limitless sono «30C» con numeri CC1–CC30, in ordine di uscita: CLASSIC_LTC[n-1] = numero CC della Classica n
   (abbinate per nome il 21/12/2026: 001 Charizard = CC2, 014 Pikachu = CC1, 019/020 Darkrai & Cresselia = CC16/CC17). */
const LTC = 'https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpci/';
const CLASSIC_LTC = [2, 8, 11, 20, 3, 9, 5, 25, 22, 13, 14, 27, 24, 1, 4, 19, 23, 15, 16, 17, 18, 12, 21, 6, 10, 28, 29, 26, 7, 30];
const setAbbr = new Map();
function ltcBase(c) {
  const m = String(c.id || '').match(/^(.+)-([^-]+)$/);
  if (!m) return '';
  if (m[1] === CLASSIC_SET) { const k = CLASSIC_LTC[Number(m[2]) - 1]; return k ? `ltc:30C/30C_CC${k}_R` : ''; }
  const code = setAbbr.get(m[1]);
  return code && /^\d+$/.test(m[2]) ? `ltc:${code}/${code}_${m[2].padStart(3, '0')}_R` : '';
}
/* Immagine di ripiego per una carta senza immagine: prima Limitless; per le Classiche, se non basta, l'originale con il bordo dorato («classic:»).
   Quando TCGdex avrà l'immagine vera, vince quella. */
function withClassic(c) {
  if (!c || c.img) return c;
  const l = ltcBase(c);
  if (l) return { ...c, img: l };
  const k = CLASSIC.get(c.id);
  return k ? { ...c, img: 'classic:' + k.img } : c;
}
const isClassicImg = (x) => String(x || '').startsWith('classic:');
const isLtcImg = (x) => /^lt[cj]:/.test(String(x || ''));
/* Carte giapponesi (ja-cards.js): immagine di Limitless «ltj:CODICE/CODICE_NUM_R» → …_JP_SM.png (griglia) o …_JP_LG.png (zoom).
   Il numero è senza zeri davanti (CP6_11) e il codice Limitless è spesso diverso da quello del catalogo (JA_LTC). */
function jaImg(setId, n) {
  const code = typeof JA_LTC !== 'undefined' && JA_LTC[setId];
  const k = parseInt(String(n || ''), 10);
  return code && /^\d+$/.test(String(n || '').trim()) && k > 0 ? `ltj:${code}/${code}_${k}_R` : '';
}
const pad3 = (n) => (/^\d+$/.test(String(n)) ? String(n).padStart(3, '0') : String(n));
const JA_CAT = { P: 'Pokemon', T: 'Trainer', E: 'Energy' };
/* Una carta dell'elenco di ripiego (JA_EXTRA), nella forma dei dettagli del catalogo. */
function jaExtraCard(setId, x) {
  const [n, name, t, rarity, dex] = x;
  return { id: `${setId}-${pad3(n)}`, n: pad3(n), name, img: jaImg(setId, n), rarity: rarity || '', category: JA_CAT[t] || '', setId, variants: { normal: true, holo: true, reverse: true }, dex: dex ? [dex] : [] };
}
function jaExtraDetail(id) {
  const i = String(id).lastIndexOf('-');
  const setId = id.slice(0, i), n = parseInt(id.slice(i + 1), 10);
  const list = typeof JA_EXTRA !== 'undefined' && JA_EXTRA[setId];
  const x = list && list.find((y) => y[0] === n);
  return x ? jaExtraCard(setId, x) : null;
}
/* Espansione giapponese: se il catalogo non ha carte si usa l'elenco di ripiego; alle carte senza immagine si dà quella di Limitless. */
function jaFill(d, id) {
  const extra = typeof JA_EXTRA !== 'undefined' && JA_EXTRA[id];
  if ((!d || !d.cards.length) && extra) {
    const s = setInfo(id) || {};
    const cards = extra.map((x) => { const c = jaExtraCard(id, x); return { id: c.id, n: c.n, name: c.name, img: c.img }; });
    return { id, name: (d && d.name) || s.name || id, serie: (d && d.serie) || s.serie || '', official: (d && d.official) || s.official || cards.length, total: Math.max((d && d.total) || 0, cards.length), cards };
  }
  return d ? { ...d, cards: d.cards.map((c) => (c.img ? c : { ...c, img: jaImg(id, c.n) })) } : d;
}
const isStandIn = (x) => isClassicImg(x) || isLtcImg(x);
function slimSet(d) {
  return {
    id: d.id, name: d.name, serie: (d.serie && d.serie.id) || '',
    official: (d.cardCount && d.cardCount.official) || 0, total: (d.cardCount && d.cardCount.total) || 0,
    cards: (d.cards || []).map((c) => ({ id: c.id, n: c.localId, name: c.name, img: c.image || '' })),
  };
}
function setDetail(lang, id) {
  return cached(`set:${lang}:${id}`, 14 * DAY, async () => { const d = await api(`${lang}/sets/${encodeURIComponent(id)}`); return d ? slimSet(d) : null; });
}
/* Nomi inglesi delle carte non ancora tradotte nel catalogo italiano, resi come sulle carte italiane:
   «Alolan Exeggutor» → «Exeggutor di Alola», «Team Rocket's Mewtwo» → «Mewtwo del Team Rocket»,
   «Erika's Jigglypuff» → «Jigglypuff di Erika», «Dark Charizard» → «Charizard Oscuro». I nomi dei Pokémon sono uguali. */
const REGIONI_IT = { Alolan: 'di Alola', Galarian: 'di Galar', Hisuian: 'di Hisui', Paldean: 'di Paldea' };
const isPoke = (w) => typeof DEX_NAMES !== 'undefined' && DEX_NAMES.some((d) => d.toLowerCase() === String(w).toLowerCase());
function itName(name) {
  const n = String(name || '');
  let r = n.match(/^(Alolan|Galarian|Hisuian|Paldean) (.+?)([- ](?:ex|EX|GX|V|VMAX|VSTAR))?$/);
  if (r) return `${r[2]} ${REGIONI_IT[r[1]]}${r[3] || ''}`;
  if ((r = n.match(/^Team Rocket's (.+)$/))) return `${r[1]} del Team Rocket`;
  if ((r = n.match(/^Dark (\S+)(.*)$/)) && isPoke(r[1])) return `${r[1]} Oscuro${r[2]}`;
  if ((r = n.match(/^([A-Z][\w.]+)'s (\S+)(.*)$/)) && isPoke(r[2])) return `${r[2]} di ${r[1]}${r[3]}`;
  return n;
}
const itCard = (c) => (c && c.name && itName(c.name) !== c.name ? { ...c, name: itName(c.name) } : c);
/* Carte di un'espansione. In italiano si completa con l'inglese: immagini mancanti e carte non ancora tradotte. */
async function setCards(lang, id) {
  if (lang === 'ja') return jaFill(await setDetail(lang, id).catch(() => null), id);
  if (lang !== 'it') { const d = await setDetail(lang, id); return d && id === CLASSIC_SET ? { ...d, cards: d.cards.map(withClassic) } : d; }
  const [it, en] = await Promise.all([setDetail('it', id).catch(() => null), setDetail('en', id).catch(() => null)]);
  if (!it) return en ? { ...en, cards: en.cards.map(itCard) } : en;
  if (!en) return it;
  const enMap = new Map(en.cards.map((c) => [c.id, c]));
  const cards = it.cards.map((c) => (c.img ? c : { ...c, img: (enMap.get(c.id) || {}).img || '' }));
  const have = new Set(cards.map((c) => c.id));
  for (const c of en.cards) if (!have.has(c.id)) cards.push(itCard(c));
  cards.sort((a, b) => numSort(a.n, b.n));
  return { ...it, official: it.official || en.official, total: Math.max(it.total, en.total), cards: cards.map(withClassic) };
}
function slimCard(d) {
  return {
    id: d.id, name: d.name, n: d.localId, rarity: d.rarity || '', category: d.category || '',
    img: d.image || '', setId: (d.set && d.set.id) || '', variants: d.variants || null,
    dex: Array.isArray(d.dexId) ? d.dexId : [],
  };
}
function cardDetail(lang, id) {
  const l = lang === 'ja' ? 'ja' : 'it';
  return cached(`card3:${l}:${id}`, 30 * DAY, async () => {
    let d = await api(`${l}/cards/${encodeURIComponent(id)}`);
    if (!d && l === 'it') { d = await api(`en/cards/${encodeURIComponent(id)}`); if (d) d = { ...d, name: itName(d.name) }; }
    if (d && d.pricing) storePrice(id, d.pricing);
    return d ? slimCard(d) : null;
  }).then((d) => {
    if (l !== 'ja') return withClassic(d);
    if (!d) return jaExtraDetail(id);
    return d.img ? d : { ...d, img: jaImg(d.setId || id.slice(0, id.lastIndexOf('-')), d.n) };
  });
}
async function searchCards(lang, q) {
  const group = groupOf(lang);
  await loadIndex(group);
  let d = await api(`${lang}/cards?name=${encodeURIComponent(q)}`), fromEn = false;
  if ((!d || !d.length) && lang === 'it') { d = await api(`en/cards?name=${encodeURIComponent(q)}`); fromEn = true; }
  return (d || [])
    .map((c) => withClassic({ id: c.id, n: c.localId, name: fromEn ? itName(c.name) : c.name, img: c.image || '', setId: setIdOfCard(c.id, group) }))
    .filter((c) => c.setId && idx[group].byId.has(c.setId))
    .sort((a, b) => idx[group].byId.get(b.setId).order - idx[group].byId.get(a.setId).order)
    .slice(0, 90);
}

/* Immagini: se manca quella nella lingua scelta si prova l'inglese, poi un riquadro col nome. */
function imgSrc(base, q) {
  if (!base) return '';
  const b = String(base);
  if (b.startsWith('ltj:')) return `${LTC.replace('/tpci/', '/tpc/')}${b.slice(4)}_JP_${q === 'high' ? 'LG' : 'SM'}.png`;
  if (isLtcImg(b)) return `${LTC}${b.slice(4)}_IT_${q === 'high' ? 'LG' : 'SM'}.png`;
  return `${b.replace(/^classic:/, '')}/${q || 'low'}.webp`;
}
function imgTag(base, cls, q, alt) {
  return base
    ? `<img class="${cls}${isClassicImg(base) ? ' classic-img' : ''}" src="${esc(imgSrc(base, q))}" loading="lazy" decoding="async" alt="${esc(alt || '')}" data-fb="1">`
    : `<div class="${cls} noimg"><i class="pb" aria-hidden="true"></i><span>${esc(alt || 'Senza immagine')}</span></div>`;
}
document.addEventListener('load', (e) => { if (e.target && e.target.tagName === 'IMG') e.target.classList.add('ld'); }, true);
document.addEventListener('error', (e) => {
  const t = e.target;
  if (!t || t.tagName !== 'IMG' || !t.dataset.fb) return;
  if (t.dataset.fb === '1' && /assets\.tcgdex\.net\/(it|ja)\//.test(t.src)) {
    t.dataset.fb = '2';
    t.src = t.src.replace(/assets\.tcgdex\.net\/(it|ja)\//, 'assets.tcgdex.net/en/');
    return;
  }
  if (t.dataset.fb === '1' && t.src.includes('_R_IT_')) { t.dataset.fb = '2'; t.src = t.src.replace('_R_IT_', '_R_EN_'); return; }
  const div = document.createElement('div');
  div.className = t.className + ' noimg';
  if (!(t.classList.contains('sym') || t.classList.contains('sym-mini'))) {
    const label = t.closest('.tile,.big-card,.preview') ? t.alt || 'Senza immagine' : '';
    div.innerHTML = `<i class="pb" aria-hidden="true"></i>${label ? `<span>${esc(label)}</span>` : ''}`;
  }
  t.replaceWith(div);
}, true);

/* ================= PREZZI (Cardmarket, tramite TCGdex) =================
   «Reverse» usa il prezzo della versione reverse holo; tutte le altre il prezzo della carta.
   Il prezzo è uguale per tutte le lingue e condizioni: è un valore indicativo.
   «Da» (l, lh) è l'offerta più bassa su Cardmarket, di qualsiasi lingua e condizione: serve ai Desideri, non al valore. */
function storePrice(id, pricing) {
  const cm = pricing && pricing.cardmarket;
  prices[id] = cm ? { t: cm.trend || 0, a: cm.avg || 0, th: cm['trend-holo'] || 0, ah: cm['avg-holo'] || 0, l: cm.low || 0, lh: cm['low-holo'] || 0, p: cm.idProduct || 0, at: Date.now() } : { l: 0, p: 0, at: Date.now() };
  savePrices();
}
function unitValue(it) {
  const p = prices[it.card];
  if (!p) return null;
  const v = it.variant === 'reverse' ? (p.th || p.ah) : (p.t || p.a);
  return v || null;
}
/* «Da»: l'offerta più bassa su Cardmarket (per le Reverse quella della reverse, che spesso manca). */
function lowValue(it) {
  const p = prices[it.card];
  return p ? (it.variant === 'reverse' ? p.lh : p.l) || null : null;
}
/* Il prezzo dei Desideri dipende dalla condizione voluta: MT, NM, EX → la tendenza (il «Da» può essere una copia rovinata);
   GD o peggio → il «Da», se c'è. low dice se il prezzo è il «Da». */
const GOOD_CONDS = ['MT', 'NM', 'EX'];
function wishCardPrice(it) {
  const lo = GOOD_CONDS.includes(it.cond) ? null : lowValue(it);
  return lo != null ? { v: lo, low: true } : { v: unitValue(it), low: false };
}
function itemValue(it) { const u = unitValue(it); return u == null ? null : u * (it.qty || 1); }
let pricesBusy = false;
async function refreshPrices(force) {
  if (pricesBusy || !navigator.onLine) return;
  const keys = [...new Set(state.items.filter((i) => !isSealed(i)).map((i) => (i.lang === 'ja' ? 'ja|' : 'en|') + i.card))];
  const todo = keys.filter((k) => { const p = prices[k.slice(3)]; return force || !p || Date.now() - p.at > DAY; });
  if (!todo.length) return;
  pricesBusy = true;
  let done = 0;
  if (force) toast('Aggiorno i prezzi di ' + numFmt.format(todo.length) + ' carte…');
  await pool(todo, 4, async (k) => {
    const [l, id] = [k.slice(0, 2), k.slice(3)];
    try { const d = await api(`${l}/cards/${encodeURIComponent(id)}`); storePrice(id, d && d.pricing); } catch (e) { /* si riprova la prossima volta */ }
    if (++done % 40 === 0) renderTotals();
  });
  pricesBusy = false;
  setPref('pricesAt', Date.now());
  renderCurrent();
  if (force) toast('Prezzi aggiornati.');
}
function priceSoon(it) {
  if (isSealed(it) || prices[it.card] || !navigator.onLine) return;
  const l = it.lang === 'ja' ? 'ja' : 'en';
  api(`${l}/cards/${encodeURIComponent(it.card)}`).then((d) => { storePrice(it.card, d && d.pricing); renderTotals(); }).catch(() => {});
}

/* Pagina Cardmarket della carta: con il codice prodotto (idProduct, da TCGdex) la pagina esatta, come fa Scryfall per Magic;
   senza codice (carte senza prezzo, giapponesi dell'elenco di ripiego) la ricerca per nome. */
const cmCardUrl = (it) => {
  const p = prices[it.card];
  return p && p.p ? `https://www.cardmarket.com/it/Pokemon/Products?idProduct=${p.p}` : cmUrl(it.name);
};

/* ================= COLLEZIONE: OPERAZIONI ================= */
const itemKey = (i) => [i.card, i.lang, i.variant, i.cond, i.place || '', i.list || ''].join('|');
const owned = () => state.items.filter((i) => !i.list && !isSealed(i));
const sealedAll = () => state.items.filter((i) => isSealed(i) && !i.list);
function ownedOf(cardId) { return owned().filter((i) => i.card === cardId); }
function haveText(cardId) {
  const o = ownedOf(cardId);
  if (!o.length) return '';
  const n = o.reduce((s, i) => s + (i.qty || 1), 0);
  const where = [...new Set(o.map((i) => i.place).filter(Boolean))];
  return `Ce l'avete già: ${n} ${n === 1 ? 'copia' : 'copie'}${where.length ? ' · ' + where.join(', ') : ''}`;
}
/* Aggiunge una carta. Se esiste già una scheda uguale (stessa lingua, variante, condizione, posizione) sale la quantità. */
function addCard(card, o) {
  const base = { card: card.id, lang: o.lang, variant: o.variant || 'normal', cond: o.cond || 'NM', place: o.place || '', list: o.list || '' };
  const key = itemKey(base);
  const ex = state.items.find((i) => itemKey(i) === key);
  if (ex) {
    if (!base.list) { ex.qty = (ex.qty || 1) + 1; ex.updatedAt = Date.now(); saveState(); }
    return { item: ex, merged: true };
  }
  const now = Date.now();
  const it = {
    id: uid(), ...base, qty: 1, trade: false, paid: null, notes: '',
    name: card.name, setId: card.setId, setName: (setInfo(card.setId) || {}).name || '', n: card.n, img: card.img || '',
    rarity: card.rarity || '', category: card.category || '', addedAt: now, updatedAt: now,
  };
  if (Array.isArray(card.dex)) it.dex = dexNumber(card.dex);
  state.items.unshift(it);
  saveState();
  enrich(it);
  priceSoon(it);
  if (!it.list) noteLocalAdd();
  return { item: it, merged: false };
}
/* Numero di Pokédex di una carta: solo se raffigura un solo Pokémon (le carte con due Pokémon non contano). */
function dexNumber(list) { return Array.isArray(list) && list.length === 1 ? Number(list[0]) || 0 : 0; }
/* Completa rarità, tipo, immagine e numero di Pokédex quando arrivano i dettagli della carta. */
const needsEnrich = (it) => !isSealed(it) && (!it.rarity || !it.category || !it.img || isStandIn(it.img) || it.dex === undefined);
async function enrich(it) {
  if (!needsEnrich(it)) return;
  try {
    const d = await cardDetail(it.lang, it.card);
    if (!d) return;
    let ch = false;
    // Le immagini di ripiego lasciano il posto a una migliore: «classic:» a Limitless o a TCGdex, Limitless a TCGdex appena il catalogo la ha.
    const better = (a, b) => isClassicImg(a) ? !isClassicImg(b) : isLtcImg(a) ? !isStandIn(b) : false;
    for (const [k, v] of [['rarity', d.rarity], ['category', d.category], ['img', d.img]]) if (v && v !== it[k] && (!it[k] || (k === 'img' && better(it[k], v)))) { it[k] = v; ch = true; }
    if (it.dex === undefined && Array.isArray(d.dex)) { it.dex = dexNumber(d.dex); ch = true; }
    if (ch) saveState();
  } catch (e) { /* riprova più avanti */ }
}
/* Ogni scheda si prova a completare una volta sola per apertura dell'app: alcune carte non hanno immagine o tipo nel catalogo. */
let enrichBusy = false;
const enrichTried = new Set();
async function enrichMissing() {
  if (enrichBusy || !navigator.onLine) return;
  const todo = state.items.filter((i) => needsEnrich(i) && !enrichTried.has(i.id));
  if (!todo.length) return;
  for (const it of todo) enrichTried.add(it.id);
  enrichBusy = true;
  let done = 0;
  try {
    await pool(todo, 4, async (it) => { await enrich(it); if (++done % 50 === 0 && screen === 'dex') setTimeout(renderDex, 0); });
  } finally { enrichBusy = false; }
  setTimeout(renderCurrent, 0);
}
/* Due schede diventate uguali dopo una modifica si uniscono in una sola. */
/* Scambi: le carte segnate a mano «Da scambiare» (tutte le copie) e, da sole, i doppioni (2 copie identiche o più):
   di questi vanno negli Scambi solo le copie in più, una resta sempre a voi. Spegnendo «Da scambiare» su un doppione
   (noTrade) esce dagli Scambi e ci resta fuori anche aggiungendo altre copie. */
function tradeQty(it) {
  if (it.list || isSealed(it)) return 0;
  const q = it.qty || 1;
  if (it.trade) return q;
  return q >= 2 && !it.noTrade ? q - 1 : 0;
}
const isTrade = (it) => tradeQty(it) > 0;
function mergeDupes() {
  const seen = new Map();
  let changed = false;
  for (const it of [...state.items]) {
    if (it.list || isSealed(it)) continue;
    const k = itemKey(it);
    const first = seen.get(k);
    if (!first) { seen.set(k, it); continue; }
    first.qty = (first.qty || 1) + (it.qty || 1);
    if (first.paid == null && it.paid != null) first.paid = it.paid;
    if (it.notes && !first.notes.includes(it.notes)) first.notes = (first.notes ? first.notes + '\n' : '') + it.notes;
    first.trade = first.trade || it.trade;
    first.noTrade = first.noTrade || it.noTrade;
    if (it.show && !first.show) first.show = it.show;
    if (it.rep && (!first.rep || (it.repAt || 0) > (first.repAt || 0))) { first.rep = true; first.repAt = it.repAt; }
    if (first.dex === undefined && it.dex !== undefined) first.dex = it.dex;
    first.updatedAt = Date.now();
    state.items.splice(state.items.indexOf(it), 1);
    changed = true;
  }
  if (changed) saveState();
  return changed;
}

/* ================= FINESTRE SOPRA (con il tasto Indietro del telefono) ================= */
const layers = [];
const popWaiters = [];
function openLayer(html, opts) {
  opts = opts || {};
  const el = document.createElement('div');
  el.className = 'layer';
  el.innerHTML = `<div class="sheet${opts.full ? ' full' : ''}">${html}</div>`;
  el.addEventListener('click', (e) => { if (e.target === el || e.target.closest('[data-close]')) closeLayer(); });
  document.body.appendChild(el);
  const layer = { el, sheet: el.firstChild, onClose: opts.onClose, refresh: null };
  layers.push(layer);
  bindPullClose(layer);
  history.pushState({ pokeLayer: layers.length }, '');
  document.body.style.overflow = 'hidden';
  return layer;
}
/* Tirare giù per chiudere: dalla riga in alto sempre, dal resto quando la finestra è in cima. La finestra segue il dito
   e lo sfondo si schiarisce; lasciando oltre un quarto dell'altezza, o con un colpo veloce, scende e si chiude.
   Dall'immagine grande della carta il dito resta per inclinarla. */
function bindPullClose(L) {
  const { el, sheet } = L;
  let p = null;
  const scrolled = (t) => { for (let n = t; n && n !== sheet; n = n.parentElement) if (n.scrollTop > 0) return true; return false; };
  el.addEventListener('touchstart', (e) => {
    p = null;
    const t = e.target;
    if (e.touches.length !== 1 || layers[layers.length - 1] !== L || !sheet.contains(t)) return;
    if (t.closest('.tilt, .vh-chart, textarea, input[type=range]') || scrolled(t)) return;
    p = { x: e.touches[0].clientX, y: e.touches[0].clientY, head: !!t.closest('.sheet-head'), mode: '', dy: 0, pts: [] };
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!p) return;
    const q = e.touches[0], dx = q.clientX - p.x, dy = q.clientY - p.y;
    const top = p.head || sheet.scrollTop <= 0;
    if (!p.mode) {
      if (dy > 0 && top && dy >= Math.abs(dx) && e.cancelable) e.preventDefault(); // niente «tira per aggiornare» del browser
      if (Math.hypot(dx, dy) < 9) return;
      p.mode = dy > 0 && top && dy > Math.abs(dx) * 1.2 ? 'pull' : 'no';
      if (p.mode === 'pull') { sheet.style.animation = 'none'; sheet.style.transition = 'none'; el.style.transition = 'none'; }
    }
    if (p.mode !== 'pull') return;
    if (e.cancelable) e.preventDefault();
    p.dy = Math.max(0, dy);
    p.pts.push([performance.now(), p.dy]);
    if (p.pts.length > 6) p.pts.shift();
    sheet.style.transform = p.dy ? `translate3d(0,${p.dy}px,0)` : '';
    el.style.backgroundColor = `rgba(20,20,20,${(0.45 * (1 - Math.min(1, p.dy / Math.max(1, sheet.offsetHeight)))).toFixed(3)})`;
  }, { passive: false });
  const end = (e) => {
    const g = p;
    p = null;
    if (!g || g.mode !== 'pull') return;
    const h = sheet.offsetHeight, now = performance.now(), last = g.pts.filter(([t]) => now - t < 120);
    const v = last.length > 1 ? (last[last.length - 1][1] - last[0][1]) / Math.max(1, last[last.length - 1][0] - last[0][0]) : 0;
    const shut = e.type === 'touchend' && (g.dy > h * 0.25 || (v > 0.5 && g.dy > 40));
    const ms = shut ? Math.round(Math.min(260, Math.max(130, v > 0.3 ? (h - g.dy) / v : 220))) : 220;
    sheet.style.transition = `transform ${ms}ms cubic-bezier(.22,.75,.3,1)`;
    el.style.transition = `background-color ${ms}ms`;
    if (shut) {
      sheet.style.transform = `translate3d(0,${h}px,0)`;
      el.style.backgroundColor = 'rgba(20,20,20,0)';
      setTimeout(() => { if (layers[layers.length - 1] === L) closeLayer(); }, ms);
    } else {
      sheet.style.transform = '';
      el.style.backgroundColor = '';
    }
  };
  el.addEventListener('touchend', end, { passive: true });
  el.addEventListener('touchcancel', end, { passive: true });
}
function closeLayer() {
  return new Promise((res) => { if (!layers.length) return res(); popWaiters.push(res); history.back(); });
}
window.addEventListener('popstate', () => {
  const l = layers.pop();
  if (l) {
    l.el.remove();
    if (l.onClose) l.onClose();
    const top = layers[layers.length - 1];
    if (top && top.refresh) top.refresh();
    if (!layers.length) document.body.style.overflow = '';
  }
  const w = popWaiters.shift();
  if (w) w();
});
const sheetHead = (title, help) => `<div class="sheet-head"><h2>${esc(title)}</h2>${help ? helpBtn(help) : ''}<button class="x-btn" data-close aria-label="Chiudi">×</button></div>`;
/* ================= AIUTO «?» =================
   Le spiegazioni non stanno più sulle pagine: si aprono toccando il «?» (in alto per la pagina, accanto ai titoli
   per i riquadri e le schede). */
const HELP = {
  collection: ['Collezione', `<ul>
    <li><b>Carte e Sigillati</b>: le due parti della collezione. <b>Desideri</b> e <b>Scambi</b> sono le liste accanto.</li>
    <li>Tocca il <b>valore</b> in alto per l'andamento nel tempo, carte ed espansioni per aprire le <b>Espansioni</b>.</li>
    <li><b>Vetrina</b>: le 6 carte che volete vedere qui. Nella scheda di una carta scegliete la posizione (1–6), oppure toccate una posizione libera. Con Filtri → «Tutte le carte», o scrivendo nella ricerca, si vede tutta la collezione.</li>
    <li>La lente cerca per nome, numero o espansione. <b>Filtri</b> per lingua, rarità, posizione, doppioni e ordine.</li>
    <li>Il pulsante accanto alla ricerca passa dalla griglia all'elenco.</li>
    <li>Tocca una carta per la sua scheda: condizione, variante, posizione, prezzo pagato, note.</li></ul>`],
  wish: ['Desideri', `<ul>
    <li><b>Carte</b>: da Espansioni, o dalla ricerca in Aggiungi, toccate una carta e scegliete «Nei desideri».</li>
    <li><b>Sigillati</b>: in Negozi toccate un prodotto e scegliete «Avvisami».</li>
    <li>Nella scheda di una carta scrivete il <b>prezzo massimo</b>: quando il prezzo Cardmarket ci scende sotto arriva un messaggio su Telegram alle 8, al massimo uno a settimana.</li>
    <li>Il prezzo dipende dalla <b>condizione</b> scelta nel desiderio: con MT, NM o EX conta la tendenza; con GD o peggio conta l'offerta più bassa («da»), che spesso è una copia rovinata.</li>
    <li>«L'ho preso» la sposta nella collezione.</li>
    <li>Con la casella e <b>Filtri</b> in alto cercate, filtrate e ordinate i desideri.</li></ul>`],
  trade: ['Scambi', `<ul>
    <li>I <b>doppioni</b> (2 copie uguali o più) ci sono da soli: si scambiano le copie in più, una resta a voi. Per tenerli tutti, spegnete «Da scambiare» nella scheda della carta.</li>
    <li>Per un'altra carta attivate <b>«Da scambiare»</b> nella sua scheda: si scambiano tutte le sue copie.</li>
    <li><b>«Manda l'elenco degli scambi»</b> prepara un messaggio con nome, numero, condizione e valore, da mandare su WhatsApp o Telegram. Con la ricerca o i <b>Filtri</b> attivi, il messaggio contiene solo le carte filtrate.</li></ul>`],
  dex: ['Pokédex', `<ul>
    <li>Tutti i 1025 Pokémon in ordine. Quelli in grigio non li avete ancora.</li>
    <li>Toccate una generazione (1ª Kanto, 2ª Johto…): i numeri in alto dicono quanto è completa quella.</li>
    <li>Toccate un Pokémon per scegliere la carta che lo rappresenta: è quella che va nel raccoglitore. Sotto ci sono le altre versioni che avete.</li>
    <li>Il raccoglitore in cui sta ogni numero si imposta in Altro → Raccoglitori del Pokédex.</li></ul>`],
  sets: ['Espansioni', `<ul>
    <li>Quante carte avete di ogni espansione, sul numero stampato (le segrete e speciali sono a parte).</li>
    <li>Toccate un'espansione per vederne le carte: quelle mancanti si aggiungono o vanno nei desideri.</li>
    <li>Il «+» in alto apre le espansioni in inglese e giapponese.</li></ul>`],
  set: ['Per espansione', `<ul>
    <li>Scegliete l'espansione dal simbolo, poi scrivete il <b>numero</b> stampato in basso sulla carta (25 oppure 025/165) e Invio.</li>
    <li>Non sapete l'espansione? Scrivete il numero con il totale (025/165), il codice delle promo (SWSH151) o il nome del Pokémon.</li>
    <li>Se lo stesso numero esiste in più espansioni, toccate quella con il simbolo uguale alla vostra carta.</li>
    <li>«Aggiungi» usa la lingua, la condizione e la posizione scelte in alto.</li>
    <li>Carte giapponesi: le espansioni che il catalogo non ha ancora si aprono con l'elenco di Limitless (Pokémon con il nome italiano). Se una carta manca anche lì, scrivete il numero e toccate <b>Aggiungi a mano</b>.</li></ul>`],
  manual: ['Aggiungi a mano', '<p>Per le carte che il catalogo non ha. Scrivete il nome come volete trovarlo: se è un Pokémon (per esempio «Charizard» o «Charizard EX») conta anche nel Pokédex. Il valore resta vuoto, perché non c\'è un prezzo.</p>'],
  bulk: ['Rinfusa', `<ul>
    <li>Per carte mischiate di espansioni diverse. Scrivete quello che leggete in basso sulla carta e Invio:
      <b>MEW 25</b> (codice e numero, dal 2023), <b>25/165</b> (numero e totale), <b>SWSH151</b> (promo) o il nome.</li>
    <li>Per <b>fissare l'espansione</b> scrivete solo il codice (per esempio <b>CRI</b>) e Invio, oppure toccate un simbolo in alto: poi basta il numero, e si apre la tastiera dei numeri. Con <b>ABC</b> tornate alle lettere per scrivere un altro codice.</li>
    <li><b>R</b>: la prossima carta è Reverse. <b>H</b>: la prossima carta è Holo. Valgono per una sola carta.</li>
    <li>Le carte entrano in un <b>lotto</b>: con «Fine lotto» le rivedete per espansione e togliete quelle sbagliate.</li>
    <li><b>Sbusto</b>: prima di inserire le carte uscite da buste, ETB o box. Si sceglie l'espansione (poi basta il numero) e il prezzo, e alla fine vedete se ci avete guadagnato.</li></ul>`],
  photo: ['Foto · carte libere', `<ul>
    <li>Mettete la carta dentro il riquadro, con il <b>bordo in basso ben leggibile</b> (numero e simbolo), e toccate il pulsante rosso o l'inquadratura.</li>
    <li>Le carte tagliate dal bordo non vengono lette. Potete scattare di nuovo mentre legge.</li>
    <li><b>Auto</b> scatta da solo quando la carta è ferma. <b>R</b> e <b>H</b>: le carte della prossima foto sono Reverse o Holo.</li>
    <li>Con uno <b>Sbusto</b> o un'espansione fissata, le carte di quell'espansione si riconoscono meglio.</li>
    <li>Ogni foto costa qualche centesimo dai crediti di Claude: il totale è in Altro.</li></ul>`],
  album: ['Foto · pagina album 3×3', `<ul>
    <li>Fate combaciare le 9 tasche della pagina con i 9 riquadri e toccate il pulsante rosso.</li>
    <li>Telefono parallelo alla pagina, niente riflessi.</li>
    <li>Da «Dalla galleria» la pagina deve riempire tutta la foto.</li>
    <li>Le carte già entrate nel lotto non rientrano: spesso sono la riga sopra o sotto vista in due foto.</li></ul>`],
  sealed: ['Sigillati', `<ul>
    <li>Solo i prodotti che restano chiusi. Quelli da aprire si inseriscono con lo <b>Sbusto</b>, in Carte.</li>
    <li>Accanto a quantità ci sono data e prezzo pagato; il «+» apre negozio, posizione e note.</li>
    <li>Il sigillato si collega da solo ai prodotti uguali dei negozi: il valore diventa il prezzo più basso, e la scheda mostra se costa più o meno di quanto l'avete pagato.</li></ul>`],
  shops: ['Negozi', `<ul>
    <li>I prodotti dei negozi controllati da DR HUB ogni 30 minuti.</li>
    <li><b>Avvisami</b>: messaggio su Telegram quando torna disponibile o scende sotto la vostra soglia, in qualsiasi negozio.</li>
    <li><b>Non mi interessa</b>: il prodotto sparisce dall'elenco e non manda più avvisi.</li>
    <li>Di notte (23–8) gli avvisi aspettano il messaggio delle 8.</li></ul>`],
  more: ['Altro', '<p>Impostazioni e strumenti: collezione online, sbusti, installazione, posizioni, raccoglitori, foto, prezzi e backup. Ogni riquadro ha il suo «?».</p>'],
  online: ['Collezione online', '<p>La collezione è su DR HUB e la vedete uguale su tutti i telefoni che hanno fatto l\'accesso. Le modifiche fatte senza rete partono da sole quando torna.</p>'],
  sbusti: ['Sbusti', '<p>Ogni sbusto salvato: cosa avete aperto, quanto l\'avete pagato e quanto valgono oggi le carte uscite. Si inizia in Aggiungi → Carte → Rinfusa o Foto, con «Sbusto».</p>'],
  install: ['Installa PokeME', '<p>Così PokeME si apre dall\'icona come un\'app, anche senza rete. Il pulsante «Manda il link» serve per installarla su un altro telefono.</p>'],
  places: ['Posizioni', '<p>Raccoglitori, scatole e mazzi dove tenete le carte, per esempio «Raccoglitore blu» o «Mazzo di Tommaso». Nella scheda di ogni carta si sceglie dove sta.</p>'],
  binders: ['Raccoglitori del Pokédex', '<p>Le carte del Pokédex sono in fila per numero: per ogni raccoglitore scrivete da che numero parte. Nella scheda di un Pokémon vedete in quale raccoglitore cercarlo.</p>'],
  scan: ['Riconoscimento con la foto', '<p>Claude legge le carte fotografate in Aggiungi → Carte → Foto. Il costo è a consumo dai crediti di Claude: qui c\'è il totale.</p>'],
  prices: ['Prezzi', '<p>Prezzi Cardmarket da TCGdex: è la media di mercato della carta, aggiornata da sola una volta al giorno. Il reverse ha il suo prezzo.</p>'],
  backup: ['Backup', `<ul>
    <li><b>Scarica il backup</b>: un file con tutta la collezione, da tenere al sicuro. <b>Per Excel</b>: un elenco da aprire con Excel.</li>
    <li><b>Copie della domenica</b>: ogni domenica mattina DR HUB salva da solo una copia; si tengono le ultime 8 settimane.</li>
    <li><b>Ripristina</b> rimette le schede cancellate dopo quel giorno e non tocca quelle aggiunte o cambiate dopo.</li></ul>`],
  card: ['La scheda della carta', `<ul>
    <li>Muovete il dito sulla carta per farla inclinare; toccatela per ingrandirla.</li>
    <li>Il prezzo è quello di Cardmarket del giorno, a copia. Toccatelo per aprire la carta su Cardmarket; per le carte senza prezzo si apre la ricerca per nome.</li>
    <li><b>«da»</b> è l'offerta più bassa su Cardmarket: può essere una copia rovinata o in un'altra lingua, e non comprende la spedizione. Per questo il valore della collezione usa il prezzo sopra.</li>
    <li>Nei desideri: il <b>prezzo massimo</b> fa arrivare il messaggio su Telegram quando il prezzo ci scende sotto (il «da» solo se la condizione è GD o peggio).</li>
    <li>Con un movimento deciso del dito verso destra o sinistra passate alla carta prima o dopo della lista.</li></ul>`],
  sbusto: ['Sbusto', `<ul>
    <li>Per le carte uscite da buste, blister, ETB o box.</li>
    <li>Scegliete l'<b>espansione</b>: resta fissata e per ogni carta basta il numero. Per una carta di un'altra espansione toccate «Togli» accanto all'espansione fissata.</li>
    <li>Il nome si compila da solo con tipo ed espansione.</li>
    <li>Durante lo sbusto la barra nera mostra quanto avete pagato e quanto vale quello che è uscito. Con «Nuovo lotto» si salva in Altro → Sbusti.</li></ul>`],
  endlot: ['Fine lotto', '<p>Le carte entrate, divise per espansione. Toccate un\'espansione per vederne le carte; con «Togli» levate quella sbagliata. «Nuovo lotto» svuota l\'elenco: le carte restano in collezione.</p>'],
  link: ['Collega ai negozi', '<p>Toccate il prodotto uguale al vostro (ritoccatelo per scollegarlo). Il valore del sigillato diventa il prezzo più basso tra i prodotti collegati, contando prima quelli disponibili.</p>'],
  watch: ['Avvisami', '<p>Gli avvisi arrivano su Telegram a Maurizio: quando il prodotto torna disponibile o scende sotto la soglia, anche in un altro negozio. Di notte (23–8) aspettano il messaggio delle 8.</p>'],
  value: ['Andamento del valore', '<p>Ogni notte DR HUB salva il valore della collezione con i prezzi Cardmarket del giorno. Se una carta sale o scende molto in una settimana arriva un messaggio su Telegram.</p>'],
  pick: ['Aggiungi la carta', '<p>«Aggiungi» la mette in collezione con la lingua, la condizione e la posizione scelte in Aggiungi. «Nei desideri» la mette nella lista dei desideri.</p>'],
};
const helpBtn = (k) => `<button class="qhelp" data-help="${k}" aria-label="Aiuto">?</button>`;
function helpKeyNow() {
  if (screen === 'add') return addKind === 'sealed' ? 'sealed' : cardMode === 'photo' ? (cam.mode === 'album' ? 'album' : 'photo') : cardMode === 'bulk' ? 'bulk' : 'set';
  if (screen === 'wish') return wishTab === 'trade' ? 'trade' : 'wish';
  return HELP[screen] ? screen : 'collection';
}
function openHelp(k) {
  const h = HELP[k];
  if (!h) return;
  openLayer(`<div class="sheet-head"><h2>${esc(h[0])}</h2><button class="x-btn" data-close aria-label="Chiudi">×</button></div><div class="help-body">${h[1]}</div>`, { small: true });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-help],#top-help');
  if (!b) return;
  e.preventDefault(); e.stopPropagation();
  openHelp(b.id === 'top-help' ? helpKeyNow() : b.dataset.help);
}, true);


/* ================= POSIZIONI ================= */
function placeOptions(value) {
  const list = [...state.places];
  if (value && !list.includes(value)) list.push(value);
  return `<option value="">Senza posizione</option>${list.map((p) => `<option value="${esc(p)}"${p === value ? ' selected' : ''}>${esc(p)}</option>`).join('')}<option value="__new">+ Nuova posizione…</option>`;
}
/* Chiede il nome di una posizione nuova (Raccoglitore, Scatola, Mazzo) e la restituisce. */
function askNewPlace() {
  return new Promise((resolve) => {
    let kind = PLACE_KINDS[0];
    const suggest = (k) => { let n = 1; while (state.places.includes(`${k} ${n}`)) n++; return `${k} ${n}`; };
    let result = null;
    const L = openLayer(`${sheetHead('Nuova posizione')}
      <div class="chips" id="np-kinds">${PLACE_KINDS.map((k, i) => `<button class="chip${i ? '' : ' on'}" data-k="${k}">${k}</button>`).join('')}</div>
      <div class="field"><label for="np-name">Nome</label><input id="np-name" type="text" value="${esc(suggest(kind))}" autocomplete="off"></div>
      <div class="sheet-actions"><button class="btn primary" id="np-ok">Salva</button></div>`, { onClose: () => resolve(result) });
    const name = L.sheet.querySelector('#np-name');
    L.sheet.querySelector('#np-kinds').addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (!b) return;
      const wasSuggested = PLACE_KINDS.some((k) => name.value === suggest(k)) || !name.value.trim();
      kind = b.dataset.k;
      L.sheet.querySelectorAll('#np-kinds .chip').forEach((c) => c.classList.toggle('on', c === b));
      if (wasSuggested) name.value = suggest(kind);
    });
    const ok = () => {
      const v = name.value.trim().replace(/\s+/g, ' ');
      if (!v) return toast('Scrivi un nome.');
      if (!state.places.includes(v)) { state.places.push(v); saveState(); }
      result = v;
      closeLayer();
    };
    L.sheet.querySelector('#np-ok').onclick = ok;
    name.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    setTimeout(() => { name.focus(); name.select(); }, 50);
  });
}
/* Un menu Posizione: se si sceglie «Nuova posizione» chiede il nome e poi la seleziona. */
function bindPlaceSelect(sel, onPick) {
  let prev = sel.value;
  sel.addEventListener('change', async () => {
    if (sel.value !== '__new') { prev = sel.value; onPick(sel.value); return; }
    const v = await askNewPlace();
    sel.innerHTML = placeOptions(v || prev);
    sel.value = v || prev;
    prev = sel.value;
    if (v) onPick(v);
  });
}

/* ================= NAVIGAZIONE ================= */
let screen = 'collection';
function showScreen(name) {
  screen = name;
  document.querySelectorAll('.screen').forEach((s) => { s.hidden = s.id !== 'screen-' + name; });
  const navName = name === 'wish' || name === 'sets' ? 'collection' : name;
  document.querySelectorAll('#nav button').forEach((b) => b.classList.toggle('on', b.dataset.s === navName));
  window.scrollTo(0, 0);
  if (name !== 'add') camStop();
  renderCurrent();
  if (name === 'add' && addKind === 'cards' && cardMode !== 'photo') setTimeout(() => (cardMode === 'bulk' ? $('bz-in') : add.set ? $('add-num') : $('add-q')).focus(), 60);
}
function renderCurrent() {
  renderTotals();
  document.querySelectorAll('.col-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === (screen === 'wish' ? wishTab : 'collection')));
  if (screen === 'collection') renderCollection();
  else if (screen === 'sets') renderSets();
  else if (screen === 'add') renderAdd();
  else if (screen === 'wish') renderWish();
  else if (screen === 'dex') renderDex();
  else if (screen === 'shops') renderShops();
  else if (screen === 'more') renderMore();
}
function renderAll() { renderCurrent(); }

/* ================= TESTATA E TOTALI ================= */
function renderTotals() {
  const own = owned();
  const cards = own.reduce((s, i) => s + (i.qty || 1), 0);
  let value = 0, priced = 0;
  for (const it of own) { const v = itemValue(it); if (v != null) { value += v; priced++; } }
  const sealed = sealedAll();
  const sealedN = sealed.reduce((s, i) => s + (i.qty || 1), 0);
  let sealedV = 0;
  for (const it of sealed) sealedV += sealedValue(it) || 0;
  const total = value + sealedV;
  const sets = new Set(own.map((i) => i.setId)).size;
  if (screen === 'collection') {
    const label = sealedN
      ? `carte ${money(value)} · sigillati ${money(sealedV)}`
      : priced < own.length ? `valore (${numFmt.format(priced)} su ${numFmt.format(own.length)} schede)` : 'valore Cardmarket';
    $('totals').innerHTML = own.length || sealedN ? `
      <button class="tot main link" id="tot-val"><b>${money(total)}</b><span>${label}</span><u>Andamento ›</u></button>
      <button class="tot link" id="tot-sets"><span class="tn"><b>${numFmt.format(cards)}</b> ${cards === 1 ? 'carta' : 'carte'}</span><span class="tn"><b>${numFmt.format(sets)}</b> ${sets === 1 ? 'espansione' : 'espansioni'}</span><u>Espansioni ›</u></button>` : '';
  }
}

/* ================= COLLEZIONE ================= */
let colF = { lang: '', set: '', category: '', rarity: '', place: '', dupes: false, trade: false, sort: pref('sort', 'recent') };
let colLimit = 120;
function colMatches(it, words, num) {
  if (num && normNum(it.n) === num) return true;
  const hay = `${it.name} ${setNameOf(it)} ${it.setId} ${it.n} ${rarLabel(it.rarity)} ${catLabel(it.category)} ${it.place} ${LANGS[it.lang]} ${it.notes}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}
function colList() {
  const q = $('col-q').value.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const num = /^[a-z]*\d+[a-z]?(\/\d+)?$/i.test(q) ? normNum(q) : '';
  let list = owned().filter((it) => {
    if (colF.lang && it.lang !== colF.lang) return false;
    if (colF.set && it.setId !== colF.set) return false;
    if (colF.category && catLabel(it.category) !== colF.category) return false;
    if (colF.rarity && rarLabel(it.rarity) !== colF.rarity) return false;
    if (colF.place && (it.place || '-') !== colF.place) return false;
    if (colF.dupes && (it.qty || 1) < 2) return false;
    if (colF.trade && !isTrade(it)) return false;
    return !words.length || colMatches(it, words, num);
  });
  const ord = (it) => { const s = setInfo(it.setId); return s ? s.order : -1; };
  if (colF.sort === 'value') list.sort((a, b) => (itemValue(b) || 0) - (itemValue(a) || 0));
  else if (colF.sort === 'set') list.sort((a, b) => ord(b) - ord(a) || numSort(a.n, b.n));
  else if (colF.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'it') || numSort(a.n, b.n));
  else list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return list;
}
/* Carte «rare» (ex, V, illustrazioni, segrete, Classiche…): nella griglia hanno un riflesso olografico che passa ogni tanto. */
const RARE_RX = /doppia|double|ultra|illustra|iper|hyper|segret|secret|ace spec|shiny|lucente|arcobaleno|rainbow|radiant|radios|amazing|vmax|vstar|holo v\b|holo ex|holo gx|lv\.?x|leggend|mega/i;
const isRare = (it) => it.setId === CLASSIC_SET || RARE_RX.test(it.rarity || '');
/* tq: negli Scambi le copie che si danno; il «×» mostra quelle e sotto c'è il prezzo di una copia. */
function tileHtml(it, extra, tq) {
  const v = tq ? unitValue(it) : itemValue(it);
  const q = tq || (it.list ? 1 : it.qty || 1);
  const flags = [it.lang !== 'it' ? LANG_SHORT[it.lang] : '', it.variant === 'firstEdition' ? '1ª ed.' : it.variant !== 'normal' ? VARIANTS[it.variant] || '' : ''].filter(Boolean).join(' · ');
  return `<button class="tile" data-item="${esc(it.id)}">
    ${imgTag(it.img, 'img', 'low', it.name)}${it.img && isRare(it) ? '<i class="holo" aria-hidden="true"></i>' : ''}
    ${q > 1 ? `<span class="qty">×${q}</span>` : ''}
    ${flags ? `<span class="flag">${esc(flags)}</span>` : ''}
    <div class="cap"><b>${esc(it.name)}</b><span>${esc(setNameOf(it))} · ${esc(it.n)}</span>${extra || `<span>${v != null ? money(v) : '&nbsp;'}</span>`}</div>
  </button>`;
}
/* Vista elenco: una riga per carta (immagine piccola, nome, espansione e numero, valore). */
let colView = pref('colView', 'grid');
function rowHtml(it) {
  const v = itemValue(it);
  const flags = [it.lang !== 'it' ? LANG_SHORT[it.lang] : '', it.variant === 'firstEdition' ? '1ª ed.' : it.variant !== 'normal' ? VARIANTS[it.variant] || '' : ''].filter(Boolean).join(' · ');
  return `<button class="crow" data-item="${esc(it.id)}">${imgTag(it.img, 'cimg', 'low', it.name)}
    <span class="t"><b>${esc(it.name)}</b><span>${esc(setNameOf(it))} · ${esc(it.n)}${flags ? ' · ' + esc(flags) : ''}</span></span>
    <span class="r">${(it.qty || 1) > 1 && !it.list ? `<b>×${it.qty}</b>` : ''}<span>${v != null ? money(v) : ''}</span></span></button>`;
}
/* ================= VETRINA =================
   6 carte scelte da voi, fisse in cima alla Collezione (campo «show» della carta: 1–6, viaggia con la carta
   e si sincronizza). Si vede quando non si cerca e non ci sono filtri; Filtri → «Tutte le carte» la spegne. */
const SHOW_N = 6;
let colMode = pref('colMode', 'show');
function showcase() {
  const slots = Array(SHOW_N).fill(null);
  for (const it of owned()) {
    const k = it.show;
    if (!(k >= 1 && k <= SHOW_N)) continue;
    if (!slots[k - 1] || (it.updatedAt || 0) > (slots[k - 1].updatedAt || 0)) slots[k - 1] = it;
  }
  return slots;
}
/* Mette una carta nella posizione k (chi c'era esce dalla vetrina); k = 0 la toglie. */
function setShow(it, k) {
  for (const o of owned()) if (o !== it && k && o.show === k) { delete o.show; o.updatedAt = Date.now(); }
  if (k) it.show = k; else delete it.show;
  it.updatedAt = Date.now();
  saveState();
}
function showcaseHtml(slots) {
  return slots.map((it, i) => it
    ? `<button class="tile vt" data-item="${esc(it.id)}">${imgTag(it.img, 'img', 'low', it.name)}${it.img && isRare(it) ? '<i class="holo" aria-hidden="true"></i>' : ''}</button>`
    : `<button class="tile vt free" data-vfree="${i + 1}"><div class="vt-empty"><b>${i + 1}</b><span>Libera</span></div></button>`).join('');
}
/* Posizione libera: si sceglie la carta dall'elenco della collezione. */
function openShowPicker(k) {
  const L = openLayer(`${sheetHead(`Vetrina · posizione ${k}`)}
    <input id="vp-q" type="search" placeholder="Cerca nella collezione" autocomplete="off" aria-label="Cerca nella collezione">
    <div class="list" id="vp-list"></div>`, { onClose: () => renderCurrent() });
  const draw = () => {
    const q = L.sheet.querySelector('#vp-q').value.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const num = /^[a-z]*\d+[a-z]?(\/\d+)?$/i.test(q) ? normNum(q) : '';
    const list = owned().filter((it) => !words.length || colMatches(it, words, num))
      .sort((a, b) => (itemValue(b) || 0) - (itemValue(a) || 0)).slice(0, 80);
    L.sheet.querySelector('#vp-list').innerHTML = list.length ? list.map(rowHtml).join('') : '<p class="hint">Nessuna carta trovata.</p>';
  };
  draw();
  L.sheet.querySelector('#vp-q').addEventListener('input', debounce(draw, 150));
  L.sheet.addEventListener('click', (e) => {
    const t = e.target.closest('[data-item]');
    if (!t) return;
    const it = state.items.find((x) => x.id === t.dataset.item);
    if (it) { setShow(it, k); closeLayer(); toast(`${it.name} è in vetrina, posizione ${k}.`); }
  });
}
let colObserver = null;
function renderCollection() {
  document.querySelectorAll('#col-kind button').forEach((b) => b.classList.toggle('on', b.dataset.k === colKind));
  $('col-q').placeholder = colKind === 'sealed' ? 'Cerca tra i sigillati' : 'Cerca nella collezione';
  if (colKind === 'sealed') return renderSealedList();
  const filtered = !!$('col-q').value.trim() || ['lang', 'set', 'category', 'rarity', 'place', 'dupes', 'trade'].some((k) => colF[k]);
  // Vetrina: senza ricerca né filtri, se c'è almeno una carta in vetrina
  const slots = colMode === 'show' && !filtered ? showcase() : null;
  const vetrina = !!slots && slots.some(Boolean);
  $('screen-collection').classList.toggle('vetrina', vetrina);
  const list = vetrina ? [] : colList();
  const total = owned().length;
  const shown = list.slice(0, colLimit);
  const asList = !vetrina && colView === 'list';
  $('col-grid').classList.toggle('list', asList);
  $('col-view').hidden = vetrina;
  $('col-view').textContent = asList ? 'Griglia' : 'Elenco';
  $('col-grid').innerHTML = vetrina ? showcaseHtml(slots) : shown.map((it) => (asList ? rowHtml(it) : tileHtml(it))).join('');
  const empty = $('col-empty');
  const q = $('col-q').value.trim();
  if (!total) {
    empty.hidden = false;
    empty.innerHTML = '<b>Nessuna carta, per ora</b>';
  } else if (!list.length && !vetrina) {
    empty.hidden = false;
    empty.innerHTML = q
      ? `<b>Non ce l'avete</b>Nessuna carta della collezione corrisponde a «${esc(q)}».<br><br><button class="btn primary" id="col-to-add">Cercala nel catalogo</button>`
      : '<b>Nessuna carta con questi filtri</b>';
    const b = $('col-to-add');
    if (b) b.onclick = () => { $('add-q').value = q; add.set = null; showScreen('add'); runAddSearch(); };
  } else empty.hidden = true;
  // Filtri attivi, togliibili con un tocco
  const act = [];
  if (colF.lang) act.push(['lang', LANGS[colF.lang]]);
  if (colF.set) act.push(['set', (setInfo(colF.set) || {}).name || colF.set]);
  if (colF.category) act.push(['category', colF.category]);
  if (colF.rarity) act.push(['rarity', colF.rarity]);
  if (colF.place) act.push(['place', colF.place === '-' ? 'Senza posizione' : colF.place]);
  if (colF.dupes) act.push(['dupes', 'Doppioni']);
  if (colF.trade) act.push(['trade', 'Scambi']);
  $('col-active').innerHTML = act.map(([k, l]) => `<button class="chip" data-rm="${k}">${esc(l)} ×</button>`).join('');
  $('col-filters-n').hidden = !act.length;
  $('col-filters-n').textContent = act.length;
  // Altre carte quando si arriva in fondo
  const more = $('col-more');
  more.innerHTML = list.length > shown.length ? `<p class="loading center">Altre ${numFmt.format(list.length - shown.length)} carte…</p>` : '';
  if (colObserver) colObserver.disconnect();
  if (list.length > shown.length && 'IntersectionObserver' in window) {
    colObserver = new IntersectionObserver((en) => { if (en.some((e) => e.isIntersecting)) { colLimit += 120; renderCollection(); } }, { rootMargin: '600px' });
    colObserver.observe(more);
  }
}
function openFilters() {
  if (colKind === 'sealed') return openSealedFilters();
  const own = owned();
  const uniq = (f) => [...new Set(own.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'it'));
  const sets = [...new Set(own.map((i) => i.setId))].map((id) => setInfo(id) || { id, name: id, order: -1 }).sort((a, b) => b.order - a.order);
  const chipRow = (key, values, labels) => `<div class="chips">${values.map((v, i) => `<button class="chip${colF[key] === v ? ' on' : ''}" data-f="${key}" data-v="${esc(v)}">${esc(labels ? labels[i] : v)}</button>`).join('')}</div>`;
  const places = uniq((i) => i.place);
  const L = openLayer('', { onClose: () => { colLimit = 120; renderCollection(); } });
  const draw = () => {
    L.sheet.innerHTML = `${sheetHead('Filtri e ordine')}
      <div class="field"><label>Mostra</label><div class="chips">${[['show', 'Vetrina'], ['all', 'Tutte le carte']].map(([k, t]) => `<button class="chip${colMode === k ? ' on' : ''}" data-cmode="${k}">${t}</button>`).join('')}</div></div>
      <div class="field"><label>Ordina per</label>${chipRow('sort', ['recent', 'value', 'set', 'name'], ['Ultime aggiunte', 'Valore', 'Espansione', 'Nome'])}</div>
      <div class="field"><label>Lingua</label>${chipRow('lang', ['it', 'en', 'ja'], ['Italiano', 'Inglese', 'Giapponese'])}</div>
      <div class="field"><label for="f-set">Espansione</label><select id="f-set"><option value="">Tutte</option>${sets.map((s) => `<option value="${esc(s.id)}"${colF.set === s.id ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>
      ${uniq((i) => catLabel(i.category)).length ? `<div class="field"><label>Tipo</label>${chipRow('category', uniq((i) => catLabel(i.category)))}</div>` : ''}
      ${uniq((i) => rarLabel(i.rarity)).length ? `<div class="field"><label>Rarità</label>${chipRow('rarity', uniq((i) => rarLabel(i.rarity)))}</div>` : ''}
      <div class="field"><label>Posizione</label>${chipRow('place', [...places, '-'], [...places, 'Senza posizione'])}</div>
      <div class="toggle-row"><span>Solo doppioni (2 copie o più)</span><label class="switch"><input type="checkbox" id="f-dupes"${colF.dupes ? ' checked' : ''}><i></i></label></div>
      <div class="toggle-row"><span>Solo da scambiare</span><label class="switch"><input type="checkbox" id="f-trade"${colF.trade ? ' checked' : ''}><i></i></label></div>
      <div class="sheet-actions"><button class="btn ghost" id="f-reset">Azzera i filtri</button><button class="btn primary" data-close>Mostra</button></div>`;
  };
  draw();
  L.sheet.addEventListener('click', (e) => {
    const m = e.target.closest('[data-cmode]');
    if (m) { colMode = m.dataset.cmode; setPref('colMode', colMode); draw(); return; }
    const b = e.target.closest('[data-f]');
    if (b) {
      const k = b.dataset.f, v = b.dataset.v;
      colF[k] = k === 'sort' ? v : (colF[k] === v ? '' : v);
      if (k === 'sort') setPref('sort', v);
      draw();
    } else if (e.target.id === 'f-reset') {
      colF = { lang: '', set: '', category: '', rarity: '', place: '', dupes: false, trade: false, sort: colF.sort };
      draw();
    }
  });
  L.sheet.addEventListener('change', (e) => {
    if (e.target.id === 'f-set') colF.set = e.target.value;
    if (e.target.id === 'f-dupes') colF.dupes = e.target.checked;
    if (e.target.id === 'f-trade') colF.trade = e.target.checked;
  });
}

/* ================= SCHEDA DI UNA CARTA =================
   ids: le carte della lista da cui si apre (stesso ordine e filtri): con un movimento deciso in orizzontale si passa
   alla carta prima o dopo, senza chiudere la scheda. */
function openItem(id, ids) {
  let it = state.items.find((x) => x.id === id);
  if (!it) return;
  if (isSealed(it)) return it.list === 'wish' && it.watch ? openWatch(it) : openSealed(it);
  let detail = null, notesOpen = false;
  const nav = (ids || []).filter((x) => { const o = state.items.find((i) => i.id === x); return o && !isSealed(o); });
  const L = openLayer('', { onClose: () => { mergeDupes(); renderCurrent(); } });
  bindTilt(L.sheet);
  const touch = () => { it.updatedAt = Date.now(); saveState(); };
  let sliding = false, redraw = false;
  const details = new Map(); // i dettagli già scaricati, anche delle carte vicine
  const itemAt = (k) => (k >= 0 && k < nav.length ? state.items.find((x) => x.id === nav[k]) : null);
  const neighbor = (d) => itemAt(nav.indexOf(it.id) + d);
  // Il contenuto della scheda per una carta: quella aperta e, ai lati, la prima e la dopo (per sfogliare).
  const bodyHtml = (it, detail, notesOpen) => {
    const unit = unitValue(it);
    const s = setInfo(it.setId);
    const avail = detail && detail.variants;
    const vKeys = Object.keys(VARIANTS).filter((k) => !avail || avail[k] || it.variant === k);
    const isJa = it.lang === 'ja';
    return `
      <div class="big-card">
        <div class="tilt">${imgTag(it.img, 'cimg', 'high', it.name)}<i class="glare" aria-hidden="true"></i></div>
        <div class="big-info">
          <div class="t">
            <b>${esc(it.name)}</b>
            <div class="m">${esc(setNameOf(it))} · ${esc(it.n)}${s && s.official ? '/' + s.official : ''}${it.rarity ? ' · ' + esc(rarLabel(it.rarity)) : ''}</div>
            <div class="m">${esc(LANGS[it.lang])}</div>
          </div>
          <a class="v cm-go" href="${esc(cmCardUrl(it))}" target="_blank" rel="noopener" aria-label="Apri su Cardmarket"><span>Cardmarket<i class="go" aria-hidden="true">↗</i></span><b class="price">${money(unit)}</b>${unit != null && (it.qty || 1) > 1 && !it.list ? `<span>a copia · ${money(unit * it.qty)} in tutto</span>` : ''}${lowValue(it) != null ? `<span class="cm-low">da ${money(lowValue(it))}</span>` : ''}</a>
        </div>
        ${it.list ? `<div class="m">${esc(haveText(it.card) || "Non ce l'avete ancora")}</div>` : ''}
      </div>
      ${isJa ? '' : `<div class="field"><label>Lingua</label><div class="chips">${['it', 'en'].map((l) => `<button class="chip${it.lang === l ? ' on' : ''}" data-lang="${l}">${LANGS[l]}</button>`).join('')}</div></div>`}
      <div class="field"><label>Variante</label><div class="chips">${vKeys.map((k) => `<button class="chip${it.variant === k ? ' on' : ''}" data-var="${k}">${VARIANTS[k]}</button>`).join('')}</div></div>
      <div class="field"><label>Condizione</label><div class="chips conds">${CONDS.map(([c, t]) => `<button class="chip cond-${c}${it.cond === c ? ' on' : ''}" data-cond="${c}" title="${t}">${c}</button>`).join('')}</div></div>
      <div class="field"><label for="i-place">Posizione</label><select id="i-place">${placeOptions(it.place)}</select></div>
      ${it.list ? '' : `<div class="field"><label>Quantità</label><div class="stepper"><button class="mini-btn" data-qty="-1" aria-label="Una in meno">−</button><b>${it.qty || 1}</b><button class="mini-btn" data-qty="1" aria-label="Una in più">+</button></div></div>`}
      ${it.list === 'wish'
        ? `<div class="field"><label for="i-max">Prezzo massimo (€)</label><input id="i-max" type="text" inputmode="decimal" placeholder="Per esempio 15" value="${it.max != null ? esc(String(it.max).replace('.', ',')) : ''}"><p class="hint">${maxHint(it)}</p></div>`
        : `<div class="field"><label for="i-paid">Prezzo (a copia, €)</label><input id="i-paid" type="text" inputmode="decimal" placeholder="Facoltativo" value="${it.paid != null ? esc(String(it.paid).replace('.', ',')) : ''}"></div>`}
      ${it.list ? '' : (() => { const sl = showcase(); return `<div class="field"><label>Vetrina</label><div class="chips vt-pick">${sl.map((o, i) => `<button class="chip${it.show === i + 1 && o === it ? ' on' : ''}" data-show="${i + 1}" aria-label="Posizione ${i + 1} della vetrina${o && o !== it ? ', ora c\'è ' + esc(o.name) : ''}">${o && o !== it && o.img ? imgTag(o.img, 'vt-mini', 'low', '') : ''}${i + 1}</button>`).join('')}</div></div>`; })()}
      ${it.list ? '' : `<div class="toggle-row"><span>Da scambiare</span><label class="switch"><input type="checkbox" id="i-trade"${isTrade(it) ? ' checked' : ''}><i></i></label></div>`}
      ${it.notes || notesOpen ? `<div class="field"><label for="i-notes">Note</label><textarea id="i-notes" placeholder="Facoltative">${esc(it.notes || '')}</textarea></div>` : '<button class="btn ghost small more-btn" data-act="notes">+ Note</button>'}
      <div class="sheet-actions">${it.list
        ? '<button class="btn primary" data-act="got">L\'ho preso</button><button class="btn danger" data-act="del">Togli dai desideri</button>'
        : '<button class="btn danger" data-act="del">Elimina</button><button class="btn primary" data-close>Fatto</button>'}</div>`;
  };
  const sideHtml = (o) => bodyHtml(o, details.get(o.card) || null, false).replace(/loading="lazy"/g, 'loading="eager"');
  // Ridisegnando, le immagini già caricate si tengono: niente lampo dello sfondo «in caricamento».
  const keepImgs = (fn) => {
    const old = new Map();
    L.sheet.querySelectorAll('img').forEach((im) => { if (im.complete && im.naturalWidth && !old.has(im.src)) old.set(im.src, im); });
    fn();
    L.sheet.querySelectorAll('img').forEach((im) => {
      const o = old.get(im.src);
      if (!o || o === im) return;
      old.delete(im.src);
      o.className = im.className + ' ld';
      o.alt = im.alt;
      im.replaceWith(o);
    });
  };
  const draw = () => {
    if (sliding) { redraw = true; return; } // durante lo sfogliare si ridisegna alla fine, per non far saltare la carta
    if (!state.items.includes(it)) return;
    const pos = nav.indexOf(it.id);
    const side = (d) => { const o = pos >= 0 ? itemAt(pos + d) : null; return o ? `<div class="swipe-body side ${d < 0 ? 'prev' : 'next'}" aria-hidden="true" inert>${sideHtml(o)}</div>` : ''; };
    keepImgs(() => {
      L.sheet.innerHTML = `${sheetHead(it.name, 'card').replace('</h2>', `</h2>${pos >= 0 && nav.length > 1 ? `<span class="nav-pos">${pos + 1} di ${numFmt.format(nav.length)}</span>` : ''}`)}
      <div class="swipe-strip"><div class="swipe-body cur">${bodyHtml(it, detail, notesOpen)}</div>${side(-1)}${side(1)}</div>`;
    });
    bindPlaceSelect(L.sheet.querySelector('.cur #i-place'), (v) => { it.place = v; touch(); draw(); });
    preloadNear();
  };
  // Le immagini grandi della carta prima e di quella dopo, scaricate in anticipo: sfogliando non c'è il vuoto.
  const preloadNear = () => {
    const k = nav.indexOf(it.id);
    if (k < 0) return;
    for (const d of [-1, 1]) {
      const o = itemAt(k + d);
      if (!o) continue;
      if (o.img) new Image().src = imgSrc(o.img, 'high');
      // Anche i dettagli (le varianti), perché la carta di lato sia uguale a quella che arriva.
      if (!details.has(o.card)) {
        details.set(o.card, null);
        cardDetail(o.lang, o.card).then((dd) => {
          if (!dd) return;
          details.set(o.card, dd);
          const el = !sliding && L.sheet.querySelector(`.swipe-body.side.${d < 0 ? 'prev' : 'next'}`);
          if (el && neighbor(d) === o) keepImgs(() => { el.innerHTML = sideHtml(o); });
        }).catch(() => {});
      }
    }
  };
  L.refresh = draw;
  const load = () => {
    const cur = it;
    cardDetail(cur.lang, cur.card).then((d) => { if (d) details.set(cur.card, d); if (d && it === cur && detail !== d) { detail = d; draw(); } }).catch(() => {});
    // I prezzi salvati prima della v44 non hanno il codice Cardmarket né il «Da»: si chiedono subito.
    const pc = prices[cur.card];
    if (pc && pc.l === undefined && navigator.onLine) {
      api(`${cur.lang === 'ja' ? 'ja' : 'en'}/cards/${encodeURIComponent(cur.card)}`).then((d) => { storePrice(cur.card, d && d.pricing); if (it === cur) draw(); }).catch(() => {});
    }
  };
  draw();
  load();
  // Sfogliare, come la galleria foto: la carta prima e quella dopo stanno pronte ai lati della striscia. Se il dito parte
  // in orizzontale la striscia lo segue (la riga in alto resta ferma) e la carta non si inclina; in verticale o in tondo
  // resta l'inclinazione. Lasciando oltre un terzo, o con un colpo veloce, la striscia scivola in un solo movimento,
  // alla velocità del dito; altrimenti torna. Prima e ultima fanno l'elastico. Mentre si scrive in un campo non si sfoglia.
  const GAP = 16;
  const strip = () => L.sheet.querySelector('.swipe-strip');
  const span = () => { const st = strip(); return (st ? st.clientWidth : L.sheet.clientWidth) + GAP; };
  const move = (x, ms) => new Promise((res) => {
    const st = strip();
    if (!st) return res();
    st.style.transition = ms ? `transform ${ms}ms cubic-bezier(.22,.75,.3,1)` : 'none';
    st.style.transform = x ? `translate3d(${x}px,0,0)` : '';
    if (!ms) return res();
    let done = false;
    const fin = () => { if (!done) { done = true; res(); } };
    st.addEventListener('transitionend', fin, { once: true });
    setTimeout(fin, ms + 80);
  });
  const finish = () => { sliding = false; if (redraw) { redraw = false; draw(); } };
  const go = async (d, from, v) => {
    const next = neighbor(d);
    if (!next) { await move(0, 220); return finish(); }
    if (!stillMotion()) {
      const dist = span(), rest = dist - Math.abs(from || 0);
      await move(-d * dist, Math.round(Math.min(320, Math.max(140, v > 0.25 ? rest / v : 300))));
    }
    // La carta arrivata è già al suo posto: si ridisegna la striscia intorno a lei, senza scatti.
    it = next; detail = details.get(next.card) || null; notesOpen = false; redraw = false;
    sliding = false;
    L.sheet.scrollTop = 0;
    draw();
    load();
  };
  if (nav.length > 1 && nav.includes(it.id)) {
    L.sheet.classList.add('swipe-card');
    let sw = null;
    const typing = () => { const a = document.activeElement; return a && L.sheet.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
    L.sheet.addEventListener('touchstart', (e) => {
      sw = e.touches.length === 1 && !typing() && !sliding ? { x: e.touches[0].clientX, y: e.touches[0].clientY, mode: '', dx: 0, pts: [] } : null;
    }, { passive: true });
    L.sheet.addEventListener('touchmove', (e) => {
      if (!sw) return;
      const p = e.touches[0], dx = p.clientX - sw.x, dy = p.clientY - sw.y;
      if (!sw.mode) {
        if (Math.hypot(dx, dy) < 9) return;
        sw.mode = Math.abs(dx) > Math.abs(dy) * 1.2 ? 'h' : 'v';
        if (sw.mode === 'h') { sliding = true; L.sheet.classList.add('swiping'); L.sheet.querySelectorAll('.tilt').forEach((t) => { t.style.transform = ''; t.classList.remove('on'); }); }
      }
      if (sw.mode !== 'h') return;
      e.preventDefault();
      sw.dx = neighbor(dx < 0 ? 1 : -1) ? dx : dx * 0.25;
      sw.pts.push([performance.now(), dx]);
      if (sw.pts.length > 6) sw.pts.shift();
      const st = strip();
      if (st) { st.style.transition = 'none'; st.style.transform = `translate3d(${sw.dx}px,0,0)`; }
    }, { passive: false });
    const end = (e) => {
      if (!sw) return;
      const g = sw;
      sw = null;
      if (g.mode !== 'h') return;
      L.sheet.classList.remove('swiping');
      // Velocità del dito negli ultimi istanti (punti al millisecondo).
      const now = performance.now(), last = g.pts.filter(([t]) => now - t < 120);
      const v = last.length > 1 ? (last[last.length - 1][1] - last[0][1]) / Math.max(1, last[last.length - 1][0] - last[0][0]) : 0;
      const d = g.dx < 0 ? 1 : -1;
      const far = Math.abs(g.dx) > span() / 3 || (Math.abs(v) > 0.45 && Math.abs(g.dx) > 30 && Math.sign(v) === Math.sign(g.dx));
      if (e.type === 'touchend' && far && neighbor(d)) go(d, g.dx, Math.abs(v));
      else move(0, 220).then(finish);
    };
    L.sheet.addEventListener('touchend', end, { passive: true });
    L.sheet.addEventListener('touchcancel', end, { passive: true });
  }
  L.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-lang],[data-var],[data-cond],[data-qty],[data-act],[data-show]');
    if (!b) return;
    if (b.dataset.show) {
      const k = Number(b.dataset.show);
      const out = it.show === k && showcase()[k - 1] === it;
      setShow(it, out ? 0 : k); draw();
      toast(out ? 'Tolta dalla vetrina.' : `In vetrina, posizione ${k}.`);
    } else if (b.dataset.lang) { it.lang = b.dataset.lang; touch(); draw(); }
    else if (b.dataset.var) { it.variant = b.dataset.var; touch(); draw(); }
    else if (b.dataset.cond) { it.cond = b.dataset.cond; touch(); draw(); }
    else if (b.dataset.qty) {
      const q = (it.qty || 1) + Number(b.dataset.qty);
      if (q < 1) { b.blur(); return removeItem(it, true); }
      it.qty = q; touch(); draw();
    } else if (b.dataset.act === 'notes') {
      notesOpen = true; draw();
      const ta = L.sheet.querySelector('#i-notes');
      if (ta) ta.focus();
    } else if (b.dataset.act === 'del') removeItem(it, !it.list);
    else if (b.dataset.act === 'got') {
      it.list = ''; it.addedAt = Date.now(); touch();
      await closeLayer();
      toast(`${it.name} è nella collezione.`);
    }
  });
  L.sheet.addEventListener('change', (e) => {
    if (e.target.id === 'i-trade') {
      const dup = (it.qty || 1) >= 2;
      if (e.target.checked) { it.noTrade = false; if (!dup) it.trade = true; }
      else { it.trade = false; if (dup) it.noTrade = true; }
      touch();
    }
    if (e.target.id === 'i-paid' || e.target.id === 'i-max') {
      const raw = e.target.value.trim().replace(/[€\s]/g, '').replace(',', '.');
      const v = raw === '' ? null : Number(raw);
      if (raw !== '' && (isNaN(v) || v < 0)) { toast('Scrivi un prezzo, per esempio 2,50.'); return; }
      if (e.target.id === 'i-paid') { it.paid = v; touch(); }
      else { it.max = v ? Math.round(v * 100) / 100 : null; touch(); draw(); if (it.max) toast('Prezzo massimo salvato: vi avviso su Telegram quando ci scende.'); }
    }
  });
  L.sheet.addEventListener('input', debounce((e) => { if (e.target.id === 'i-notes') { it.notes = e.target.value; touch(); } }, 400));
}
/* Desideri: il prezzo massimo. Ogni notte DR HUB confronta il prezzo di wishCardPrice (tendenza o «Da», secondo la condizione) con questo numero
   e, se è sotto, manda l'avviso su Telegram (al massimo uno a settimana per carta). */
function wishMark(it) {
  if (ownedOf(it.card).length) return `<span style="color:var(--red-dark);font-weight:600">Già in collezione</span>`;
  if (!it.max) return '';
  const { v: u, low } = wishCardPrice(it);
  return `<span>${u != null ? (low ? 'da ' : '') + money(u) : '?'} <i class="maxmark${u != null && u <= it.max ? ' ok">sotto il max' : `">max ${money(it.max)}`}</i></span>`;
}
function maxHint(it) {
  const { v: unit, low } = wishCardPrice(it);
  if (!it.max || unit == null) return '';
  const today = low ? `Oggi si trova da ${money(unit)}` : `Oggi costa ${money(unit)}`;
  return unit <= it.max ? `<b class="ok">${today}: è già sotto il massimo.</b>` : `${today}: mancano ${money(unit - it.max)} per arrivare al massimo.`;
}
async function removeItem(it, ask) {
  if (ask && !window.confirm(isSealed(it) ? `Eliminare ${it.name} dai sigillati?` : `Eliminare ${it.name} (${setNameOf(it)} ${it.n}) dalla collezione?`)) return;
  const pos = state.items.indexOf(it);
  if (pos < 0) return;
  state.items.splice(pos, 1);
  saveState();
  await closeLayer();
  toast(it.list ? 'Tolta dai desideri.' : isSealed(it) ? 'Sigillato eliminato.' : 'Carta eliminata.', { label: 'Annulla', run: () => { state.items.splice(Math.min(pos, state.items.length), 0, it); saveState(); renderCurrent(); } });
}

/* ================= ESPANSIONI E COMPLETAMENTO ================= */
let setsGroup = 'x';
/* Lingua della schermata Espansioni: di solito Italiano; Inglese e Giapponese si aprono con il «+».
   In «Italiano» si contano insieme carte italiane e inglesi (stesse espansioni); «Inglese» mostra solo
   le espansioni in cui avete carte inglesi, con il nome inglese. */
let setsLang = 'it', setsMore = false;
function renderSetsLang() {
  const open = setsMore || setsLang !== 'it';
  $('sets-group').innerHTML = `<button data-l="it"${setsLang === 'it' ? ' class="on"' : ''}>Italiano</button>${open
    ? `<button data-l="en"${setsLang === 'en' ? ' class="on"' : ''}>Inglese</button><button data-l="ja"${setsLang === 'ja' ? ' class="on"' : ''}>Giapponese</button>` : ''}<button class="seg-plus" id="sets-plus" aria-label="${open ? 'Nascondi le altre lingue' : 'Altre lingue'}">${open ? '−' : '+'}</button>`;
}
function ownedInGroup(group) { return owned().filter((i) => groupOf(i.lang) === group); }
function progressOf(group, setId, official) {
  const nums = new Set(ownedInGroup(group).filter((i) => i.setId === setId).map((i) => normNum(i.n)));
  let base = 0, extra = 0;
  for (const n of nums) { if (isBase(n, official)) base++; else extra++; }
  return { base, extra };
}
async function renderSets() {
  const box = $('sets-list');
  renderSetsLang();
  setsGroup = groupOf(setsLang);
  const group = setsGroup;
  const ids = [...new Set(ownedInGroup(group).filter((i) => setsLang !== 'en' || i.lang === 'en').map((i) => i.setId))];
  let ix = idx[group];
  if (!ix) {
    box.innerHTML = '<p class="loading">Carico l\'elenco delle espansioni…</p>';
    try { ix = await loadIndex(group); } catch (e) { box.innerHTML = '<p class="empty">Serve la connessione, la prima volta, per scaricare l\'elenco delle espansioni.</p>'; return; }
    if (screen !== 'sets' || group !== setsGroup) return;
  }
  const rows = ids.map((id) => ix.byId.get(id) || { id, name: id, official: 0, total: 0, order: -1, symbol: '' }).sort((a, b) => b.order - a.order);
  box.innerHTML = (rows.length ? rows.map((s) => {
    const p = progressOf(group, s.id, s.official);
    const pct = s.official ? Math.min(100, Math.round((p.base / s.official) * 100)) : 0;
    const full = s.official > 0 && p.base >= s.official;
    const pic = s.logo ? `<img class="logo" src="${esc(asset(s.logo))}" alt="" loading="lazy" data-fb="1">`
      : s.symbol ? `<img class="sym" src="${esc(asset(s.symbol))}" alt="" loading="lazy" data-fb="1">` : `<i class="ball-ph">${BALL_SVG}</i>`;
    return `<button class="lrow set-row${full ? ' full' : ''}" data-set="${esc(s.id)}">
      <span class="pic">${pic}</span>
      <span class="t"><b>${setsLang === 'en' ? esc(s.nameEn || s.name) : setTitle(s)}</b><span>${p.base} su ${s.official || '?'}${full ? ' · completa' : ''}${p.extra ? ` · +${p.extra} segrete e speciali` : ''}</span><div class="bar"><i style="width:${Math.max(pct, p.base ? 1 : 0)}%"></i></div></span>
      <span class="r">${full ? 'Completa' : pct + '%'}</span></button>`;
  }).join('') : '<p class="empty"><b>Nessuna espansione, per ora</b></p>')
    + '<button class="btn ghost wide" id="sets-all">Sfoglia tutte le espansioni</button>';
}
/* Elenco di tutte le espansioni, divise per serie, dalla più recente. Serve per sfogliare e per scegliere. */
function allSetsHtml(group, filter) {
  const ix = idx[group];
  if (!ix) return '';
  const f = (filter || '').trim().toLowerCase();
  const list = [...ix.sets].reverse().filter((s) => !f || setHay(s).includes(f));
  let html = '', last = '';
  for (const s of list) {
    if (!f && s.serieName !== last) { html += `<div class="group-h">${esc(s.serieName)}</div>`; last = s.serieName; }
    html += `<button class="lrow" data-set="${esc(s.id)}">
      ${s.symbol ? `<img class="sym" src="${esc(asset(s.symbol))}" alt="" loading="lazy" data-fb="1">` : '<span class="sym-ph"></span>'}
      <span class="t"><b>${setTitle(s)}</b><span>${s.nameEn && s.nameEn !== s.name ? esc(s.nameEn) + ' · ' : ''}${setJaLine(s)}${s.official} carte${s.total > s.official ? ` (+${s.total - s.official})` : ''}</span></span></button>`;
  }
  return html;
}
async function openAllSets(group, onPick) {
  const L = openLayer(`${sheetHead('Tutte le espansioni')}<div class="searchbar"><input id="as-q" type="search" placeholder="Cerca un'espansione" autocomplete="off"></div><div class="list" id="as-list"><p class="loading">Carico…</p></div>`, { full: true });
  try { await loadIndex(group); } catch (e) { L.sheet.querySelector('#as-list').innerHTML = '<p class="empty">Serve la connessione.</p>'; return; }
  const draw = () => { L.sheet.querySelector('#as-list').innerHTML = allSetsHtml(group, L.sheet.querySelector('#as-q').value); };
  draw();
  L.sheet.querySelector('#as-q').addEventListener('input', debounce(draw, 150));
  L.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-set]');
    if (!b) return;
    await closeLayer();
    onPick(b.dataset.set);
  });
}
async function openSet(group, setId) {
  const info = setInfo(setId) || { name: setId, official: 0 };
  const L = openLayer(`${sheetHead(info.name)}<p class="loading">Carico le carte…</p>`, { full: true, onClose: renderCurrent });
  let mode = 'all';
  let d = null;
  try { d = await setCards(catLang(group), setId); } catch (e) { /* sotto */ }
  if (!d) { L.sheet.innerHTML = `${sheetHead(info.name)}<p class="empty">Non riesco a scaricare le carte: serve la connessione.</p>`; return; }
  const official = info.official || d.official;
  const draw = () => {
    const mine = new Map();
    for (const i of ownedInGroup(group)) if (i.setId === setId) { const k = normNum(i.n); mine.set(k, (mine.get(k) || 0) + (i.qty || 1)); }
    const p = progressOf(group, setId, official);
    const pct = official ? Math.min(100, Math.round((p.base / official) * 100)) : 0;
    const cards = d.cards.filter((c) => mode === 'all' || (mode === 'miss' ? !mine.has(normNum(c.n)) : mine.has(normNum(c.n))));
    L.sheet.innerHTML = `${sheetHead(info.name)}
      <p class="hint">${p.base} su ${official} (${pct}%)${p.extra ? ` · +${p.extra} segrete e speciali` : ''}</p>
      <div class="bar" style="margin-bottom:12px"><i style="width:${pct}%"></i></div>
      <div class="seg" id="ss-mode"><button data-m="all"${mode === 'all' ? ' class="on"' : ''}>Tutte</button><button data-m="miss"${mode === 'miss' ? ' class="on"' : ''}>Mancanti</button><button data-m="have"${mode === 'have' ? ' class="on"' : ''}>Possedute</button></div>
      <button class="btn ghost wide" id="ss-raffica" style="margin:0 0 12px">Aggiungi a raffica da questa espansione</button>
      <div class="grid">${cards.map((c) => {
        const q = mine.get(normNum(c.n));
        const wished = state.items.some((i) => i.list === 'wish' && i.card === c.id);
        return `<button class="tile ${q ? 'owned' : 'missing'}" data-card="${esc(c.id)}">${imgTag(c.img, 'img', 'low', c.name)}${q > 1 ? `<span class="qty">×${q}</span>` : ''}${wished ? '<span class="flag">Desiderata</span>' : ''}<div class="cap"><b>${esc(c.name)}</b><span>${esc(c.n)}</span></div></button>`;
      }).join('')}</div>`;
  };
  L.refresh = draw;
  draw();
  L.sheet.addEventListener('click', async (e) => {
    const m = e.target.closest('[data-m]');
    if (m) { mode = m.dataset.m; draw(); return; }
    if (e.target.id === 'ss-raffica') {
      await closeLayer();
      if (groupOf(add.lang) !== group) add.lang = group === 'ja' ? 'ja' : 'it';
      showScreen('add');
      chooseSet(setId);
      return;
    }
    const t = e.target.closest('[data-card]');
    if (!t) return;
    const card = d.cards.find((c) => c.id === t.dataset.card);
    const mine = ownedOf(card.id).filter((i) => groupOf(i.lang) === group);
    if (mine.length === 1) openItem(mine[0].id);
    else if (mine.length > 1) openChooser(card, mine);
    else openMissing(group, setId, card);
  });
}
function openChooser(card, items) {
  const L = openLayer(`${sheetHead(card.name)}<p class="hint">Avete più schede di questa carta: quale apro?</p><div class="list">${items.map((i) => `<button class="lrow" data-i="${esc(i.id)}"><span class="t"><b>${esc(LANGS[i.lang])} · ${esc(VARIANTS[i.variant] || i.variant)} · ${esc(i.cond)}</b><span>${esc(i.place || 'Senza posizione')} · ${i.qty || 1} ${(i.qty || 1) === 1 ? 'copia' : 'copie'}</span></span></button>`).join('')}</div>`);
  L.sheet.addEventListener('click', async (e) => { const b = e.target.closest('[data-i]'); if (b) { await closeLayer(); openItem(b.dataset.i); } });
}
/* Carta mancante: «Aggiungi» la aggiunge con le scelte della raffica, oppure va nei desideri. */
function openMissing(group, setId, card) {
  const lang = group === 'ja' ? 'ja' : (add.lang === 'ja' ? 'it' : add.lang);
  const info = setInfo(setId) || {};
  const wished = state.items.find((i) => i.list === 'wish' && i.card === card.id);
  const L = openLayer(`${sheetHead(card.name, 'pick')}
    <div class="big-card">${imgTag(card.img, 'cimg', 'high', card.name)}<div class="t"><b>${esc(card.name)}</b><div class="m">${esc(info.name || setId)} · ${esc(card.n)}${info.official ? '/' + info.official : ''}</div><div class="m">Valore: <span class="price" id="mi-price">…</span></div></div></div>
    <div class="sheet-actions"><button class="btn primary" data-a="have">Aggiungi</button><button class="btn ghost" data-a="wish">${wished ? 'Già nei desideri' : 'Nei desideri'}</button></div>`);
  cardDetail(lang, card.id).then((dt) => {
    const p = prices[card.id];
    const el = L.sheet.querySelector('#mi-price');
    if (el) el.textContent = p ? money(p.t || p.a || null) : '—';
    card._d = dt;
  }).catch(() => {});
  L.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const dt = card._d;
    const full = { ...card, setId, rarity: dt && dt.rarity, category: dt && dt.category, dex: (dt && dt.dex) || card.dex };
    if (b.dataset.a === 'have') {
      addCard(full, { lang, variant: defaultVariant(dt, 'auto'), cond: add.cond, place: add.place });
      await closeLayer();
      toast(`${card.name} aggiunta.`);
    } else if (!wished) {
      addCard(full, { lang, variant: defaultVariant(dt, 'auto'), cond: 'NM', place: '', list: 'wish' });
      await closeLayer();
      toast(`${card.name} è nei desideri.`);
    }
  });
}

/* ================= AGGIUNGI A RAFFICA =================
   1. Si sceglie l'espansione: per nome, dal numero con il totale (025/165), dal simbolo o dal nome del Pokémon.
   2. Si scrive solo il numero e si preme Invio. Lingua, condizione, posizione e destinazione valgono per tutta la raffica. */
const add = {
  lang: pref('addLang', 'it'), cond: pref('addCond', 'NM'), place: pref('addPlace', ''), vfix: pref('addVar', 'auto'), dest: '',
  set: null, cards: null, cur: null, curDetail: null, curVariant: null, session: [], seq: 0, searchSeq: 0, alpha: false,
};
function defaultVariant(detail, vfix) {
  const v = detail && detail.variants;
  if (vfix && vfix !== 'auto' && (!v || v[vfix])) return vfix;
  if (!v) return 'normal';
  if (v.normal) return 'normal';
  if (v.holo) return 'holo';
  if (v.reverse) return 'reverse';
  if (v.firstEdition) return 'firstEdition';
  return 'normal';
}
function renderAddOpts() {
  if (add.place && !state.places.includes(add.place)) add.place = '';
  if (!add.optsOpen) {
    const vName = { auto: 'variante automatica', reverse: 'Reverse', holo: 'Holo' }[add.vfix];
    $('add-opts').innerHTML = `<button class="opt-sum" id="add-opts-open"><span>${esc(LANGS[add.lang])} · ${esc(add.cond)} · ${esc(vName)} · ${esc(add.dest ? 'nei Desideri' : add.place || 'senza posizione')}</span><b>Cambia</b></button>`;
    return;
  }
  $('add-opts').innerHTML = `<button class="opt-sum" id="add-opts-close"><span>Valgono per tutte le carte della raffica</span><b>Chiudi</b></button>
    <div class="optline"><span>Lingua</span><div class="chips">${['it', 'en', 'ja'].map((l) => `<button class="chip${add.lang === l ? ' on' : ''}" data-alang="${l}">${LANGS[l]}</button>`).join('')}</div></div>
    <div class="optline"><span>Condizione</span><div class="chips">${['NM', 'EX', 'GD', 'LP'].map((c) => `<button class="chip${add.cond === c ? ' on' : ''}" data-acond="${c}">${c}</button>`).join('')}<select id="add-cond-more" aria-label="Altre condizioni" style="width:auto">${CONDS.map(([c, t]) => `<option value="${c}"${add.cond === c ? ' selected' : ''}>${c} · ${t}</option>`).join('')}</select></div></div>
    <div class="optline"><span>Variante</span><div class="chips">${[['auto', 'Automatica'], ['reverse', 'Reverse'], ['holo', 'Holo']].map(([k, t]) => `<button class="chip${add.vfix === k ? ' on' : ''}" data-avar="${k}">${t}</button>`).join('')}</div></div>
    <div class="optline"><span>Posizione</span><select id="add-place">${placeOptions(add.place)}</select></div>
    <div class="optline"><span>Dove</span><div class="chips"><button class="chip${!add.dest ? ' on' : ''}" data-adest="">Collezione</button><button class="chip${add.dest === 'wish' ? ' on' : ''}" data-adest="wish">Desideri</button></div></div>`;
  bindPlaceSelect($('add-place'), (v) => { add.place = v; setPref('addPlace', v); });
}
function renderAdd() {
  renderAddKind();
  if (addKind === 'sealed') return;
  renderAddOpts();
  if (cardMode === 'bulk') { renderBulk(); return; }
  if (cardMode === 'photo') { renderPhoto(); return; }
  $('add-step-set').hidden = !!add.set;
  $('add-step-num').hidden = !add.set;
  if (add.set) renderAddSet(); else if (!$('add-q').value.trim()) runAddSearch();
  renderSession();
}
function renderAddSet() {
  const s = setInfo(add.set) || { name: add.set, official: 0 };
  $('add-set').innerHTML = `${s.logo ? `<img src="${esc(asset(s.logo))}" alt="">` : ''}<div class="t"><b>${esc(s.name)}</b><span>${s.official ? s.official + ' carte' : ''}${s.total > s.official ? ` (+${s.total - s.official})` : ''} · ${esc(LANGS[add.lang])}</span></div><button class="btn ghost small" id="add-change">Cambia</button>`;
  if (!add.cards) $('add-preview').innerHTML = '<p class="loading">Carico le carte dell\'espansione…</p>';
}
async function chooseSet(setId, presetNum) {
  add.set = setId;
  add.cards = null;
  add.cur = null;
  const recent = pref('recentSets', []).filter((r) => !(r.id === setId && r.g === groupOf(add.lang)));
  recent.unshift({ id: setId, g: groupOf(add.lang) });
  setPref('recentSets', recent.slice(0, 6));
  renderAdd();
  const seq = ++add.seq;
  try {
    const d = await setCards(catLang(groupOf(add.lang)), setId);
    if (seq !== add.seq) return;
    add.cards = d ? d.cards : [];
    if (!d) toast('Non riesco a scaricare le carte di questa espansione.');
  } catch (e) {
    if (seq !== add.seq) return;
    add.cards = [];
    toast('Serve la connessione per scaricare le carte di questa espansione.');
  }
  $('add-num').value = presetNum || '';
  updatePreview();
  $('add-num').focus();
}
function backToSets() {
  add.set = null; add.cards = null; add.cur = null; add.seq++;
  renderAdd();
  $('add-q').focus();
}
function updatePreview() {
  const box = $('add-preview');
  const raw = $('add-num').value.trim();
  if (!add.cards) return;
  if (!raw) {
    add.cur = null;
    box.innerHTML = add.cards.length ? '' : '<p class="hint">Il catalogo non ha le carte di questa espansione: scrivete il numero e aggiungetela a mano.</p>';
    return;
  }
  const n = normNum(raw);
  const c = add.cards.find((x) => normNum(x.n) === n);
  if (!c) {
    add.cur = null;
    const manual = (groupOf(add.lang) === 'ja' || !add.cards.length) && /^\d{1,3}$/.test(raw);
    box.innerHTML = `<p class="hint">Nessuna carta con il numero ${esc(raw)} in questa espansione.</p>${manual ? `<button class="btn ghost small" id="add-manual" data-num="${esc(raw)}">Aggiungi a mano</button>` : ''}`;
    return;
  }
  if (!add.cur || add.cur.id !== c.id) { add.cur = c; add.curDetail = null; add.curVariant = null; loadCurDetail(c); }
  drawPreview();
}
function loadCurDetail(c) {
  cardDetail(add.lang, c.id).then((d) => { if (add.cur && add.cur.id === c.id) { add.curDetail = d; drawPreview(); } }).catch(() => {});
}
function drawPreview() {
  const c = add.cur;
  if (!c) return;
  const d = add.curDetail;
  const s = setInfo(add.set) || {};
  const v = add.curVariant || defaultVariant(d, add.vfix);
  const avail = d && d.variants;
  const vKeys = Object.keys(VARIANTS).filter((k) => !avail || avail[k]);
  const p = prices[c.id];
  const unit = p ? (v === 'reverse' ? (p.th || p.ah) : (p.t || p.a)) || null : null;
  const have = haveText(c.id);
  $('add-preview').innerHTML = `<div class="preview">${imgTag(c.img, 'cimg', 'low', c.name)}
    <div class="t"><b>${esc(c.name)}</b>
      <div class="m">${esc(c.n)}${s.official ? '/' + s.official : ''}${d && d.rarity ? ' · ' + esc(rarLabel(d.rarity)) : ''}</div>
      <div class="m">Valore: <span class="price">${money(unit)}</span></div>
      ${have ? `<div class="have">${esc(have)}</div>` : ''}
      <div class="chips">${vKeys.map((k) => `<button class="chip${v === k ? ' on' : ''}" data-pvar="${k}">${VARIANTS[k]}</button>`).join('')}</div>
    </div></div>`;
}
function addCurrent() {
  const c = add.cur;
  if (!c) { toast($('add-num').value.trim() ? 'Nessuna carta con questo numero.' : 'Scrivi il numero della carta.'); return; }
  const d = add.curDetail;
  const card = { ...c, setId: add.set, rarity: d && d.rarity, category: d && d.category, dex: d && d.dex };
  const variant = add.curVariant || defaultVariant(d, add.vfix);
  const r = addCard(card, { lang: add.lang, variant, cond: add.cond, place: add.dest ? '' : add.place, list: add.dest });
  if (add.dest === 'wish' && r.merged) toast(`${c.name} era già nei desideri.`);
  else {
    const row = add.session.find((x) => x.id === r.item.id);
    if (row) row.n++; else add.session.unshift({ id: r.item.id, n: 1 });
  }
  $('add-num').value = '';
  add.cur = null;
  updatePreview();
  renderSession();
  renderTotals();
  $('add-num').focus();
}
/* Carta che il catalogo non ha: nome e variante scritti a mano, immagine di Limitless se c'è (giapponesi).
   Il codice è quello che userebbe il catalogo (CP6-011): quando il catalogo avrà la carta, la scheda si completa da sola. */
function dexOfName(name) {
  if (typeof DEX_NAMES === 'undefined') return 0;
  const n = String(name || '').toLowerCase();
  let best = 0, len = 0;
  DEX_NAMES.forEach((d, i) => { const x = d.toLowerCase(); if (x.length > len && (n === x || n.startsWith(x + ' '))) { best = i + 1; len = x.length; } });
  return best;
}
function openManual(num) {
  const setId = add.set;
  const ja = groupOf(add.lang) === 'ja';
  const n = ja ? pad3(num) : String(num);
  const img = ja ? jaImg(setId, num) : '';
  const s = setInfo(setId) || {};
  let variant = 'normal';
  const L = openLayer(`${sheetHead('Aggiungi a mano', 'manual')}
    <div class="big-card">${imgTag(img, 'cimg', 'high', 'Carta ' + n)}<div class="t"><b>${esc(s.name || setId)}</b><div class="m">Numero ${esc(n)}${s.official ? '/' + s.official : ''} · ${esc(LANGS[add.lang])}</div></div></div>
    <div class="field"><label for="mn-name">Nome</label><input id="mn-name" type="text" autocomplete="off" placeholder="Per esempio Charizard"></div>
    <div class="field"><label>Variante</label><div class="chips" id="mn-var">${['normal', 'holo', 'reverse'].map((k) => `<button class="chip${k === variant ? ' on' : ''}" data-mvar="${k}">${VARIANTS[k]}</button>`).join('')}</div></div>
    <div class="sheet-actions"><button class="btn primary" id="mn-add">Aggiungi</button></div>`);
  const inp = L.sheet.querySelector('#mn-name');
  setTimeout(() => inp.focus(), 50);
  const go = async () => {
    const name = inp.value.trim().replace(/\s+/g, ' ');
    if (!name) { toast('Scrivete il nome della carta.'); inp.focus(); return; }
    const dex = dexOfName(name);
    const card = { id: `${setId}-${n}`, n, name, img, setId, rarity: '', category: dex ? 'Pokemon' : '', dex: dex ? [dex] : [] };
    const r = addCard(card, { lang: add.lang, variant, cond: add.cond, place: add.dest ? '' : add.place, list: add.dest });
    const row = add.session.find((x) => x.id === r.item.id);
    if (row) row.n++; else add.session.unshift({ id: r.item.id, n: 1 });
    await closeLayer();
    toast(`${name} aggiunta.`);
    $('add-num').value = '';
    updatePreview();
    renderSession();
    renderTotals();
  };
  L.sheet.addEventListener('click', (e) => {
    const v = e.target.closest('[data-mvar]');
    if (v) { variant = v.dataset.mvar; L.sheet.querySelectorAll('[data-mvar]').forEach((b) => b.classList.toggle('on', b === v)); return; }
    if (e.target.id === 'mn-add') go();
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
}
function renderSession() {
  const box = $('add-session');
  add.session = add.session.filter((r) => state.items.some((i) => i.id === r.id));
  if (!add.session.length) { box.innerHTML = ''; return; }
  const tot = add.session.reduce((s, r) => s + r.n, 0);
  box.innerHTML = `<div class="session"><div class="row" style="justify-content:space-between"><h2>In questa raffica: ${tot}</h2><button class="btn ghost small" id="add-end">Fine</button></div>
    ${add.session.map((r) => {
      const it = state.items.find((i) => i.id === r.id);
      return `<div class="srow">${it.img ? `<img src="${esc(imgSrc(it.img, 'low'))}" alt="" loading="lazy" data-fb="1">` : '<span style="width:34px"></span>'}
        <div class="t"><b>${esc(it.name)}</b><span>${esc(it.n)} · ${esc(VARIANTS[it.variant] || it.variant)} · ${esc(it.cond)}${it.list === 'wish' ? ' · Desideri' : ''}</span></div>
        <b>×${r.n}</b><button class="mini-btn" data-undo="${esc(r.id)}" aria-label="Togli una copia">−</button></div>`;
    }).join('')}</div>`;
}
function undoSession(id) {
  const r = add.session.find((x) => x.id === id);
  const it = state.items.find((i) => i.id === id);
  if (!r || !it) return;
  r.n--;
  if ((it.qty || 1) > 1) it.qty--; else state.items.splice(state.items.indexOf(it), 1);
  it.updatedAt = Date.now();
  if (r.n <= 0) add.session.splice(add.session.indexOf(r), 1);
  saveState();
  renderSession();
  renderTotals();
  if (add.cur) drawPreview();
}
/* Ricerca dell'espansione: nome, numero con il totale, oppure nome del Pokémon. */
const runAddSearchSoon = debounce(() => runAddSearch(), 300);
async function runAddSearch() {
  const box = $('add-results');
  const q = $('add-q').value.trim();
  const group = groupOf(add.lang);
  const seq = ++add.searchSeq;
  let ix = idx[group];
  if (!ix) {
    box.innerHTML = '<p class="loading">Carico l\'elenco delle espansioni (solo la prima volta)…</p>';
    try { ix = await loadIndex(group); } catch (e) { if (seq === add.searchSeq) box.innerHTML = '<p class="empty">Serve la connessione, la prima volta, per scaricare l\'elenco delle espansioni.</p>'; return; }
    if (seq !== add.searchSeq) return;
  }
  if (!q) {
    const recent = pref('recentSets', []).filter((r) => r.g === group && ix.byId.has(r.id)).map((r) => ix.byId.get(r.id));
    box.innerHTML = `${recent.length ? `<div class="group-h">Usate di recente</div><div class="list">${recent.map(setRowHtml).join('')}</div>` : ''}
      <div class="list">${allSetsHtml(group, '')}</div>`;
    return;
  }
  // Carte promo «Black Star»: il codice è stampato senza barra (SWSH151, SM210, XY123, SVP 085, MEP 012…).
  const promo = group === 'x' && q.replace(/[\s-]+/g, '').match(/^(swsh|hgss|svp|mep|sm|xy|bw|dp)(\d{1,4})$/i);
  if (promo) {
    const pre = promo[1].toLowerCase();
    const setId = pre === 'svp' || pre === 'mep' ? pre : pre + 'p';
    const want = pre === 'svp' || pre === 'mep' ? normNum(promo[2]) : normNum(pre + promo[2]);
    box.innerHTML = '<p class="loading">Cerco la carta promo…</p>';
    let found = [];
    try {
      const d = await setCards(catLang(group), setId);
      const c = d && d.cards.find((x) => normNum(x.n) === want);
      if (c && ix.byId.has(setId)) found = [{ c, s: ix.byId.get(setId) }];
    } catch (e) { /* sotto */ }
    if (seq !== add.searchSeq) return;
    box.innerHTML = found.length ? pickTilesHtml(found) : `<p class="empty">Non trovo la promo ${esc(q.toUpperCase())}. Controlla il codice, oppure cercala per nome.</p>`;
    return;
  }
  // Numero con il totale (025/165): si cercano le espansioni con quel totale. Lo stesso numero può esistere
  // in espansioni diverse: si mostrano tutte, con il simbolo, da confrontare con quello stampato sulla carta.
  const m = q.match(/^\s*([a-z]*\d+[a-z]?)\s*\/\s*([a-z]*)(\d+)\s*$/i);
  if (m) {
    const den = parseInt(m[3], 10);
    const cands = ix.sets.filter((s) => s.official === den || s.total === den).reverse().slice(0, 16);
    if (!cands.length) { box.innerHTML = `<p class="empty">Nessuna espansione con ${den} carte. Controlla il numero, oppure cerca per nome.</p>`; return; }
    box.innerHTML = '<p class="loading">Cerco la carta…</p>';
    const found = [];
    await pool(cands, 4, async (s) => {
      try {
        const d = await setCards(catLang(group), s.id);
        const c = d && d.cards.find((x) => normNum(x.n) === normNum(m[1]));
        if (c) found.push({ c, s });
      } catch (e) { /* salta */ }
    });
    if (seq !== add.searchSeq) return;
    found.sort((a, b) => (b.s.official === den) - (a.s.official === den) || b.s.order - a.s.order);
    box.innerHTML = found.length
      ? pickTilesHtml(found)
      : `<p class="empty">Non trovo la carta ${esc(m[1])} nelle espansioni da ${den} carte. Prova a cercarla per nome.</p>`;
    return;
  }
  const f = q.toLowerCase();
  // Prima l'espansione con il nome uguale a quello scritto («XY» prima di Evoluzioni, Vapori Accesi…)
  const same = (s) => [s.name, s.nameEn].some((n) => n && n.toLowerCase() === f);
  const sets = [...ix.sets].reverse().filter((s) => setHay(s).includes(f)).sort((a, b) => same(b) - same(a)).slice(0, 20);
  const short = q.length < 3;
  box.innerHTML = `${sets.length ? `<div class="group-h">Espansioni</div><div class="list">${sets.map(setRowHtml).join('')}</div>` : ''}
    ${short
      ? (sets.length ? '' : '<p class="empty">Nessuna espansione con questo nome. Per cercare una carta per nome servono almeno 3 lettere; oppure scrivete numero e totale, per esempio 3/146.</p>')
      : '<div class="group-h">Carte con questo nome</div><div id="add-cards"><p class="loading">Cerco…</p></div>'}`;
  if (short) return;
  try {
    const cards = await searchCards(add.lang, q);
    if (seq !== add.searchSeq) return;
    const el = $('add-cards');
    if (!el) return;
    el.innerHTML = cards.length
      ? `<div class="grid">${cards.map((c) => `<button class="tile" data-pick="${esc(c.setId)}" data-num="${esc(c.n)}">${imgTag(c.img, 'img', 'low', c.name)}<div class="cap"><b>${esc(c.name)}</b><span>${esc((ix.byId.get(c.setId) || {}).name || c.setId)} · ${esc(c.n)}</span></div></button>`).join('')}</div>`
      : '<p class="hint">Nessuna carta con questo nome.</p>';
  } catch (e) {
    const el = $('add-cards');
    if (el && seq === add.searchSeq) el.innerHTML = '<p class="hint">Serve la connessione per cercare le carte.</p>';
  }
}
/* Carte trovate dal numero: immagine, nome, espansione e il suo simbolo, da confrontare con la carta in mano. */
function pickTilesHtml(found) {
  return `<p class="hint">${found.length > 1 ? 'Lo stesso numero esiste in più espansioni: tocca quella con il simbolo uguale alla tua carta.' : 'Tocca la carta se è uguale alla tua:'}</p>
    <div class="grid">${found.map(({ c, s }) => `<button class="tile" data-pick="${esc(s.id)}" data-num="${esc(c.n)}">${imgTag(c.img, 'img', 'low', c.name)}<div class="cap"><b>${esc(c.name)}</b><span class="setline">${s.symbol ? `<img class="sym-mini" src="${esc(asset(s.symbol))}" alt="" data-fb="1">` : ''}${setTitle(s)}</span><span>${esc(c.n)}${s.official ? '/' + s.official : ''}</span></div></button>`).join('')}</div>`;
}
function setRowHtml(s) {
  return `<button class="lrow" data-pick="${esc(s.id)}">${s.symbol ? `<img class="sym" src="${esc(asset(s.symbol))}" alt="" loading="lazy" data-fb="1">` : '<span class="sym-ph"></span>'}<span class="t"><b>${setTitle(s)}</b><span>${setJaLine(s)}${esc(s.serieName)} · ${s.official} carte</span></span></button>`;
}

/* ================= DESIDERI E DA SCAMBIARE ================= */
let wishTab = 'wish';
function wishPrice(it) { const p = it.watch ? shopByKey.get(it.watch.shop + ':' + it.watch.pid) : null; return p && p.price != null ? Number(p.price) : null; }
function wishSealedTile(it) {
  const w = it.watch || {};
  const p = shopByKey.get(w.shop + ':' + w.pid);
  const img = (p && p.image) || w.img;
  const alarm = [w.max ? 'sotto ' + money(w.max) : '', w.back ? 'se torna' : ''].filter(Boolean).join(' · ');
  return `<button class="tile" data-item="${esc(it.id)}">
    ${img ? `<img class="img shop-img" src="${esc(thumb(img))}" alt="" loading="lazy">` : sealedLogo(it, 'img')}
    <div class="cap"><b>${esc(it.name)}</b><span>${esc(SHOP_NAMES[w.shop] || it.shop || '')}${p ? ' · ' + (p.available ? money(Number(p.price)) : 'esaurito') : ''}</span><span>${alarm ? 'Avviso ' + esc(alarm) : '&nbsp;'}</span></div>
  </button>`;
}
/* Ricerca e filtri di Desideri e Scambi: separati tra loro e da quelli della Collezione. Il totale, lo sfogliare
   e il messaggio degli scambi seguono la lista filtrata. */
let wishF = { kind: '', lang: '', set: '', under: false, hasMax: false, sort: pref('wishSort', 'recent') };
let tradeF = { lang: '', set: '', rarity: '', cond: '', category: '', src: '', sort: pref('tradeSort', 'name') };
let wishQ = '', tradeQ = '';
const WISH_SORTS = [['recent', 'Ultimi aggiunti'], ['price', 'Prezzo'], ['set', 'Espansione'], ['name', 'Nome']];
const TRADE_SORTS = [['name', 'Nome'], ['value', 'Valore'], ['set', 'Espansione'], ['recent', 'Ultime aggiunte']];
const wishMaxOf = (it) => (isSealed(it) ? (it.watch && it.watch.max) || 0 : it.max || 0);
const wishNow = (it) => (isSealed(it) ? wishPrice(it) : wishCardPrice(it).v);
const wishBase = () => (wishTab === 'wish' ? state.items.filter((i) => i.list === 'wish') : owned().filter(isTrade));
function wishMatches(it, words, num) {
  if (!isSealed(it)) return colMatches(it, words, num);
  const hay = `${it.name} ${(it.watch && SHOP_NAMES[it.watch.shop]) || ''} ${it.notes || ''}`.toLowerCase();
  return words.every((w) => hay.includes(w));
}
function wishList() {
  const isW = wishTab === 'wish', F = isW ? wishF : tradeF;
  const q = (isW ? wishQ : tradeQ).trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const num = /^[a-z]*\d+[a-z]?(\/\d+)?$/i.test(q) ? normNum(q) : '';
  const list = wishBase().filter((it) => {
    if (isW) {
      if (F.kind === 'cards' && isSealed(it)) return false;
      if (F.kind === 'sealed' && !isSealed(it)) return false;
      if (F.hasMax && !wishMaxOf(it)) return false;
      if (F.under) { const m = wishMaxOf(it), v = wishNow(it); if (!m || v == null || v > m) return false; }
    } else {
      if (F.rarity && rarLabel(it.rarity) !== F.rarity) return false;
      if (F.cond && it.cond !== F.cond) return false;
      if (F.category && catLabel(it.category) !== F.category) return false;
      if (F.src === 'dupes' && it.trade) return false;
      if (F.src === 'manual' && !it.trade) return false;
    }
    if (F.lang && (isSealed(it) || it.lang !== F.lang)) return false;
    if (F.set && (isSealed(it) || it.setId !== F.set)) return false;
    return !words.length || wishMatches(it, words, num);
  });
  const ord = (it) => { const s = setInfo(it.setId); return s ? s.order : -1; };
  const name = (a, b) => a.name.localeCompare(b.name, 'it') || numSort(a.n || '', b.n || '');
  if (F.sort === 'price') list.sort((a, b) => (wishNow(b) || 0) - (wishNow(a) || 0));
  else if (F.sort === 'value') list.sort((a, b) => (unitValue(b) || 0) * tradeQty(b) - (unitValue(a) || 0) * tradeQty(a));
  else if (F.sort === 'set') list.sort((a, b) => ord(b) - ord(a) || numSort(a.n || '', b.n || ''));
  else if (F.sort === 'name') list.sort(name);
  else list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return list;
}
function wishActive() {
  const isW = wishTab === 'wish', F = isW ? wishF : tradeF, act = [];
  if (isW && F.kind) act.push(['kind', F.kind === 'cards' ? 'Solo carte' : 'Solo sigillati']);
  if (F.lang) act.push(['lang', LANGS[F.lang]]);
  if (F.set) act.push(['set', (setInfo(F.set) || {}).name || F.set]);
  if (isW && F.hasMax) act.push(['hasMax', 'Con prezzo massimo']);
  if (isW && F.under) act.push(['under', 'Sotto il massimo']);
  if (!isW && F.rarity) act.push(['rarity', F.rarity]);
  if (!isW && F.cond) act.push(['cond', F.cond]);
  if (!isW && F.category) act.push(['category', F.category]);
  if (!isW && F.src) act.push(['src', F.src === 'dupes' ? 'Solo doppioni' : 'Solo segnate a mano']);
  return act;
}
function renderWish() {
  document.querySelectorAll('.col-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.t === (screen === 'wish' ? wishTab : 'collection')));
  const isW = wishTab === 'wish';
  const base = wishBase(), list = wishList(), act = wishActive();
  const q = isW ? wishQ : tradeQ;
  const filtered = !!q.trim() || act.length > 0;
  const qi = $('wish-q');
  if (qi.value !== q) qi.value = q;
  qi.placeholder = isW ? 'Cerca nei desideri' : 'Cerca negli scambi';
  $('wish-search').hidden = !base.length;
  $('wish-active').innerHTML = act.map(([k, l]) => `<button class="chip" data-wrm="${k}">${esc(l)} ×</button>`).join('');
  $('wish-filters-n').hidden = !act.length;
  $('wish-filters-n').textContent = act.length;
  let value = 0;
  for (const it of list) value += (isSealed(it) ? wishPrice(it) : isW ? itemValue(it) : (unitValue(it) || 0) * tradeQty(it)) || 0;
  const wishN = list.reduce((s, i) => s + (isW ? 1 : tradeQty(i)), 0);
  $('wish-totals').innerHTML = list.length ? `<div class="tot main"><b>${money(value)}</b><span>${isW ? 'per prendere tutto' : 'valore'}</span></div><div class="tot"><b>${numFmt.format(wishN)}</b><span>${isW ? (wishN === 1 ? 'desiderio' : 'desideri') : wishN === 1 ? 'carta' : 'carte'}</span></div>` : '';
  const share = $('trade-share');
  share.hidden = !(!isW && list.length);
  share.textContent = filtered ? `Manda l'elenco (${numFmt.format(wishN)} ${wishN === 1 ? 'carta filtrata' : 'carte filtrate'})` : "Manda l'elenco degli scambi";
  // Negli Scambi il «×» è il numero di copie che si danno (dei doppioni una resta a voi).
  $('wish-grid').innerHTML = list.map((it) => (isSealed(it) ? wishSealedTile(it) : isW ? tileHtml(it, wishMark(it)) : tileHtml(it, '', tradeQty(it)))).join('');
  const empty = $('wish-empty');
  empty.hidden = list.length > 0;
  empty.innerHTML = base.length
    ? (q.trim() && !act.length ? `<b>Nessun risultato</b>Niente corrisponde a «${esc(q.trim())}».` : '<b>Nessuna carta con questi filtri</b>')
    : isW ? '<b>Nessun desiderio, per ora</b>' : '<b>Niente da scambiare, per ora</b>';
}
function openWishFilters() {
  const isW = wishTab === 'wish', F = isW ? wishF : tradeF, base = wishBase();
  const cards = base.filter((i) => !isSealed(i));
  const uniq = (f) => [...new Set(cards.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'it'));
  const sets = [...new Set(cards.map((i) => i.setId))].map((id) => setInfo(id) || { id, name: id, order: -1 }).sort((a, b) => b.order - a.order);
  const langs = ['it', 'en', 'ja'].filter((l) => cards.some((i) => i.lang === l));
  const chipRow = (key, values, labels) => `<div class="chips">${values.map((v, i) => `<button class="chip${F[key] === v ? ' on' : ''}" data-wf="${key}" data-v="${esc(v)}">${esc(labels ? labels[i] : v)}</button>`).join('')}</div>`;
  const sorts = isW ? WISH_SORTS : TRADE_SORTS;
  const L = openLayer('', { onClose: () => renderWish() });
  const draw = () => {
    L.sheet.innerHTML = `${sheetHead(isW ? 'Filtri dei desideri' : 'Filtri degli scambi')}
      ${isW && base.some(isSealed) ? `<div class="field"><label>Mostra</label>${chipRow('kind', ['cards', 'sealed'], ['Solo carte', 'Solo sigillati'])}</div>` : ''}
      <div class="field"><label>Ordina per</label>${chipRow('sort', sorts.map((x) => x[0]), sorts.map((x) => x[1]))}</div>
      ${langs.length > 1 ? `<div class="field"><label>Lingua</label>${chipRow('lang', langs, langs.map((l) => LANGS[l]))}</div>` : ''}
      ${sets.length ? `<div class="field"><label for="wf-set">Espansione</label><select id="wf-set"><option value="">Tutte</option>${sets.map((s) => `<option value="${esc(s.id)}"${F.set === s.id ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></div>` : ''}
      ${!isW && uniq((i) => catLabel(i.category)).length ? `<div class="field"><label>Tipo</label>${chipRow('category', uniq((i) => catLabel(i.category)))}</div>` : ''}
      ${!isW && uniq((i) => rarLabel(i.rarity)).length ? `<div class="field"><label>Rarità</label>${chipRow('rarity', uniq((i) => rarLabel(i.rarity)))}</div>` : ''}
      ${!isW ? `<div class="field"><label>Condizione</label>${chipRow('cond', CONDS.map((c) => c[0]).filter((c) => cards.some((i) => i.cond === c)))}</div>` : ''}
      ${!isW ? `<div class="field"><label>Provenienza</label>${chipRow('src', ['dupes', 'manual'], ['Solo doppioni', 'Solo segnate a mano'])}</div>` : ''}
      ${isW ? `<div class="toggle-row"><span>Solo con prezzo massimo</span><label class="switch"><input type="checkbox" id="wf-hasmax"${F.hasMax ? ' checked' : ''}><i></i></label></div>
      <div class="toggle-row"><span>Solo sotto il prezzo massimo</span><label class="switch"><input type="checkbox" id="wf-under"${F.under ? ' checked' : ''}><i></i></label></div>` : ''}
      <div class="sheet-actions"><button class="btn ghost" id="wf-reset">Azzera i filtri</button><button class="btn primary" data-close>Mostra</button></div>`;
  };
  draw();
  L.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-wf]');
    if (b) {
      const k = b.dataset.wf, v = b.dataset.v;
      F[k] = k === 'sort' ? v : (F[k] === v ? '' : v);
      if (k === 'sort') setPref(isW ? 'wishSort' : 'tradeSort', v);
      draw();
    } else if (e.target.id === 'wf-reset') {
      for (const k of Object.keys(F)) if (k !== 'sort') F[k] = typeof F[k] === 'boolean' ? false : '';
      draw();
    }
  });
  L.sheet.addEventListener('change', (e) => {
    if (e.target.id === 'wf-set') F.set = e.target.value;
    if (e.target.id === 'wf-hasmax') F.hasMax = e.target.checked;
    if (e.target.id === 'wf-under') F.under = e.target.checked;
  });
}

/* Scambi: un messaggio con l'elenco delle carte da scambiare, da incollare su WhatsApp o Telegram. */
function tradeText() {
  const list = wishTab === 'trade' ? wishList() : owned().filter(isTrade).sort((a, b) => a.name.localeCompare(b.name, 'it'));
  let tot = 0;
  const rows = list.map((it) => {
    const s = setInfo(it.setId), u = unitValue(it), t = tradeQty(it);
    if (u != null) tot += u * t;
    const extra = [it.cond, it.lang !== 'it' ? LANGS[it.lang] : '', it.variant !== 'normal' ? VARIANTS[it.variant] || '' : '', t > 1 ? '×' + t : ''].filter(Boolean).join(' · ');
    return `• ${it.name} — ${setNameOf(it)} ${it.n}${s && s.official ? '/' + s.official : ''} · ${extra}${u != null ? ' · ' + money(u) : ''}`;
  });
  const n = list.reduce((s, i) => s + tradeQty(i), 0);
  return `Carte da scambiare (${n}):\n\n${rows.join('\n')}\n\nValore Cardmarket in tutto: ${money(tot)}`;
}
async function shareTrade() {
  const text = tradeText();
  if (navigator.share) {
    try { await navigator.share({ text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(text); toast('Elenco copiato: incollalo nella chat.'); }
  catch (e) { download(`PokeME scambi ${today()}.txt`, text, 'text/plain'); }
}

/* ================= RINFUSA =================
   Carte mischiate, di espansioni diverse: si scrive quello che è stampato in basso sulla carta e Invio.
   «MEW 25» (codice e numero, dal 2023) · «25/165» (numero e totale) · «SWSH151» (promo) · nome del Pokémon.
   Con un simbolo fissato basta il numero. Le scelte di lingua, condizione e posizione sono quelle in alto. */
let cardMode = pref('cardMode', 'set');
const rz = { fixSet: null, rev: false, holo: false, busy: false, last: null, session: pref('bulkSession', []), seq: 0 };
const saveBulkSession = () => setPref('bulkSession', rz.session);
/* Codici stampati sulle carte di Scarlatto e Violetto e Megaevoluzione (MEW, PAF, MEG…). */
let codeMap = null, codeLoading = null;
function loadCodes() {
  if (codeMap) return Promise.resolve(codeMap);
  if (codeLoading) return codeLoading;
  codeLoading = (async () => {
    const ix = await loadIndex('x');
    const ids = ix.sets.filter((s) => s.serie === 'sv' || s.serie === 'me').map((s) => s.id);
    const list = await cached('codes:' + ids.length, 14 * DAY, async () => {
      const out = [];
      await pool(ids, 6, async (id) => { const d = await api('en/sets/' + encodeURIComponent(id)); const c = d && d.abbreviation && d.abbreviation.official; if (c) out.push([c.toUpperCase(), id]); });
      return out;
    });
    codeMap = new Map();
    for (const [c, id] of list) { if (!codeMap.has(c)) codeMap.set(c, []); codeMap.get(c).push(id); setAbbr.set(id, c); }
    return codeMap;
  })().finally(() => { codeLoading = null; });
  return codeLoading;
}
function bulkRecentSets() {
  const ix = idx.x;
  if (!ix) return [];
  const ids = [];
  for (const e of rz.session) if (!ids.includes(e.setId)) ids.push(e.setId);
  for (const r of pref('recentSets', [])) if (r.g === 'x' && !ids.includes(r.id)) ids.push(r.id);
  return ids.filter((id) => ix.byId.has(id)).slice(0, 8).map((id) => ix.byId.get(id));
}
function renderBulk() {
  const box = $('add-bulk');
  if (!box.dataset.ready) {
    box.dataset.ready = '1';
    box.innerHTML = `<div class="sym-strip" id="bz-strip"></div>
      <div class="num-row bulk-row">
        <input id="bz-in" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" placeholder="CRI 71 · CRI · 25/165 · nome" aria-label="Carta da aggiungere">
        <button class="btn ghost rev-btn" id="bz-abc" hidden>ABC</button>
        <button class="btn ghost rev-btn" id="bz-rev" aria-label="La prossima carta è Reverse">R</button>
        <button class="btn ghost rev-btn" id="bz-holo" aria-label="La prossima carta è Holo">H</button>
        <button class="btn primary" id="bz-go">Invio</button>
      </div>
      <div id="bz-fix"></div>
      <div id="bz-last"></div>
      <div id="bz-res"></div>
      <div id="bz-sess"></div>`;
    loadCodes().catch(() => {});
  }
  const strip = bulkRecentSets();
  $('bz-strip').innerHTML = strip.length ? strip.map((s) => `<button class="sym-btn${rz.fixSet === s.id ? ' on' : ''}" data-fix="${esc(s.id)}" title="${esc(s.name)}">${s.symbol ? `<img src="${esc(asset(s.symbol))}" alt="" data-fb="1">` : ''}<span>${esc(s.name)}</span></button>`).join('') : '';
  const fs = rz.fixSet && setInfo(rz.fixSet);
  $('bz-fix').innerHTML = fs ? `<div class="fixline">Fissata: <b>${esc(fs.name)}</b>${setAbbr.get(fs.id) ? ` · ${esc(setAbbr.get(fs.id))}` : ''} <button class="btn ghost small" id="bz-unfix">Togli</button></div>` : '';
  $('bz-rev').classList.toggle('on', rz.rev);
  $('bz-holo').classList.toggle('on', rz.holo);
  bulkKeys();
  const tot = rz.session.reduce((s, e) => s + 1, 0);
  $('bz-sess').innerHTML = openBarHtml() + (tot ? `<div class="session"><div class="row" style="justify-content:space-between"><h2>In questo lotto: ${tot}</h2><button class="btn primary small" id="bz-end">Fine lotto</button></div></div>` : '');
}
/* Tastiera: con un'espansione fissata si scrivono solo numeri, quindi si apre quella dei numeri.
   «ABC» passa alle lettere (per scrivere un altro codice o un nome), «123» torna ai numeri;
   a ogni nuova espansione fissata si torna da soli ai numeri. */
function bulkKeys() {
  const i = $('bz-in'), b = $('bz-abc');
  if (!i || !b) return;
  if (rz.fixSet !== rz.keysFor) { rz.abc = false; rz.keysFor = rz.fixSet; }
  const num = !!rz.fixSet && !rz.abc, want = num ? 'numeric' : 'text';
  if ((i.getAttribute('inputmode') || 'text') !== want) {
    i.setAttribute('inputmode', want);
    // Il telefono cambia tastiera solo quando la casella riprende il fuoco.
    if (document.activeElement === i) { i.blur(); setTimeout(() => i.focus(), 40); }
  }
  i.placeholder = num ? 'Numero' : 'CRI 71 · CRI · 25/165 · nome';
  b.hidden = !rz.fixSet;
  b.textContent = num ? 'ABC' : '123';
  b.setAttribute('aria-label', num ? 'Tastiera con le lettere' : 'Tastiera dei numeri');
}
function bulkMsg(html) { $('bz-res').innerHTML = html; }
function bulkCandidatesHtml(found) {
  return `<p class="hint">${found.length > 1 ? 'Più espansioni possibili: tocca quella con il simbolo uguale alla tua carta.' : 'Tocca la carta se è la tua:'}</p>
    <div class="grid">${found.map(({ c, s }) => `<button class="tile" data-bpick="${esc(s.id)}" data-bnum="${esc(c.n)}" data-bid="${esc(c.id)}">${imgTag(c.img, 'img', 'low', c.name)}<div class="cap"><b>${esc(c.name)}</b><span class="setline">${s.symbol ? `<img class="sym-mini" src="${esc(asset(s.symbol))}" alt="" data-fb="1">` : ''}${setTitle(s)}</span><span>${esc(c.n)}${s.official ? '/' + s.official : ''}</span></div></button>`).join('')}</div>`;
}
/* Le Classiche che portano stampato questo numero originale (es. 4/102 → Charizard Classico). */
async function classicByNumber(num, tot) {
  const ids = [...CLASSIC.entries()].filter(([, k]) => normNum(k.num) === normNum(num) && (!tot || k.tot === Number(tot))).map(([id]) => id);
  if (!ids.length) return [];
  const d = await setCards(catLang('x'), CLASSIC_SET).catch(() => null);
  const s = setInfo(CLASSIC_SET) || { id: CLASSIC_SET, name: 'Collezione Classica del 30°', order: 0 };
  return ((d && d.cards) || []).filter((c) => ids.includes(c.id)).map((c) => ({ c, s }));
}
/* Foto di una Classica (bordo dorato): si cerca solo tra le 30 Classiche, per numero originale e poi per nome. */
async function classicRead(x) {
  const d = await setCards(catLang('x'), CLASSIC_SET).catch(() => null);
  if (!d) return null;
  const s = setInfo(CLASSIC_SET) || { id: CLASSIC_SET, name: 'Collezione Classica del 30°', order: 0 };
  const n = normName(x.nome);
  const nameOk = (c) => !n || sameName(normName(c.name), n);
  // Prima il numero originale (e il totale, se letto): basta da solo, anche se il nome è scritto in un'altra lingua.
  const t = x.totale ? parseInt(String(x.totale).replace(/\D/g, ''), 10) : 0;
  let L = d.cards.filter((c) => { const k = CLASSIC.get(c.id); return k && x.numero && normNum(k.num) === normNum(x.numero) && (!t || k.tot === t); });
  if (L.length > 1) { const f = L.filter(nameOk); if (f.length) L = f; }
  if (!L.length && n) L = d.cards.filter(nameOk);
  if (L.length === 1) return { one: { c: L[0], setId: CLASSIC_SET }, ok: true };
  return L.length ? { many: L.map((c) => ({ c, s })) } : null;
}
async function findInSet(setId, num) {
  const d = await setCards(catLang('x'), setId);
  return d && d.cards.find((x) => normNum(x.n) === normNum(num));
}
/* Da un testo («MEW 25», «25/165», «SWSH151», nome) alla carta del catalogo.
   → { one: {c, setId} } · { many: [{c, s}] } · { none: messaggio }. «name» (dalla foto) aiuta a scegliere tra più espansioni. */
const normName = (x) => String(x || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
/* Stesso nome? Uguale, oppure uno è l'inizio dell'altro («Charizard» e «Charizard ex»), ma con almeno 3 lettere:
   così la carta «N» non passa per «Ninetales». Le forme regionali valgono in italiano e in inglese («Exeggutor di Alola» = «Alolan Exeggutor»). */
const REGIONI = { alola: 'alolan', galar: 'galarian', hisui: 'hisuian', paldea: 'paldean' };
function sameName(a, b) {
  const one = (x, y) => !!x && !!y && (x === y || (Math.min(x.length, y.length) >= 3 && (x.startsWith(y) || y.startsWith(x))));
  if (one(a, b)) return true;
  const en = (x) => { const m = String(x).match(/^(.+?)di(alola|galar|hisui|paldea)(.*)$/); return m ? REGIONI[m[2]] + m[1] + m[3] : x; };
  return one(en(a), en(b));
}
function byName(found, name) {
  const n = normName(name);
  if (!n || found.length < 2) return found;
  const f = found.filter(({ c }) => sameName(normName(c.name), n));
  return f.length ? f : found;
}
async function resolveCard(q, opts = {}) {
  const ix = await loadIndex('x');
  const recent = bulkRecentSets().map((s) => s.id);
  const rank = (s) => (recent.includes(s.id) ? 1e6 - recent.indexOf(s.id) : 0) + s.order;
  const finish = (found) => {
    found = byName(found, opts.name);
    if (found.length === 1) return { one: { c: found[0].c, setId: found[0].s.id } };
    return found.length ? { many: found } : null;
  };
  // Promo (SWSH151, SVP 85…)
  const promo = q.replace(/[\s-]+/g, '').match(/^(swsh|hgss|svp|mep|sm|xy|bw|dp)(\d{1,4})$/i);
  if (promo) {
    const pre = promo[1].toLowerCase();
    const setId = pre === 'svp' || pre === 'mep' ? pre : pre + 'p';
    const c = await findInSet(setId, pre === 'svp' || pre === 'mep' ? promo[2] : pre + promo[2]);
    if (c) return { one: { c, setId } };
  }
  // Codice e numero (MEW 25, PAF 232, MEG 4)
  const cm = q.match(/^([a-z]{3})\s*-?\s*(?:it|en)?\s*-?\s*([a-z]{0,2}\d{1,3}[a-z]?)(?:\s*\/\s*\d+)?$/i);
  if (cm) {
    const codes = await loadCodes().catch(() => null);
    const ids = (codes && codes.get(cm[1].toUpperCase())) || [];
    if (ids.length) {
      const found = [];
      for (const id of ids) { const c = await findInSet(id, cm[2]); if (c) found.push({ c, s: ix.byId.get(id) }); }
      return finish(found) || { none: `Nessuna carta ${cm[2]} nell'espansione ${cm[1].toUpperCase()}.` };
    }
    if (codes && !opts.name) return { none: `Non conosco il codice ${cm[1].toUpperCase()}. Le carte prima del 2023 non hanno il codice: scrivi numero e totale (per esempio 25/165).` };
  }
  // Numero e totale (25/165)
  const m = q.match(/^([a-z]*\d+[a-z]?)\s*\/\s*[a-z]*(\d+)$/i);
  if (m) {
    const den = parseInt(m[2], 10);
    const cands = ix.sets.filter((s) => s.official === den || s.total === den).sort((a, b) => rank(b) - rank(a)).slice(0, 16);
    if (!cands.length && !(await classicByNumber(m[1], den)).length) return { none: `Nessuna espansione con ${den} carte.` };
    if (opts.loading) opts.loading();
    const found = [];
    await pool(cands, 4, async (s) => { try { const c = await findInSet(s.id, m[1]); if (c) found.push({ c, s }); } catch (e) { /* salta */ } });
    found.push(...(await classicByNumber(m[1], den)));
    found.sort((a, b) => rank(b.s) - rank(a.s));
    return finish(found) || { none: `Non trovo la carta ${m[1]} nelle espansioni da ${den} carte. Prova il nome del Pokémon.` };
  }
  // Nome del Pokémon
  if (/^\d+$/.test(q)) return { none: 'Scrivi anche il totale (25/165) o il codice (MEW 25), oppure tocca un simbolo qui sopra.' };
  if (q.length < 3) return { none: 'Scrivi almeno 3 lettere del nome.' };
  if (opts.loading) opts.loading();
  const cards = await searchCards(add.lang === 'ja' ? 'it' : add.lang, q);
  let found = cards.map((c) => ({ c, s: ix.byId.get(c.setId) })).filter((x) => x.s);
  // Dalla foto: nome e numero insieme bastano spesso a trovare la carta giusta.
  if (opts.num) { const f = found.filter(({ c }) => normNum(c.n) === normNum(opts.num)); if (f.length === 1) return { one: { c: f[0].c, setId: f[0].s.id } }; if (f.length) found = f; }
  found = found.slice(0, 30);
  return found.length ? { many: found } : { none: 'Nessuna carta trovata.' };
}
async function bulkGo(opts = {}) {
  const q = $('bz-in').value.trim();
  if (!q || rz.busy) return;
  const seq = ++rz.seq;
  rz.busy = true;
  try {
    // Solo il codice stampato in basso a sinistra (CRI, DLR, MEW…): l'espansione resta fissata e poi basta il numero.
    // Il codice vince sul nome (MEW = 151): sotto c'è il pulsante per cercare il Pokémon.
    if (!opts.asName && /^(?=.*[a-z])[a-z0-9]{3}$/i.test(q)) {
      const codes = await loadCodes().catch(() => null);
      const s = ((codes && codes.get(q.toUpperCase())) || []).map((id) => setInfo(id)).filter(Boolean).sort((a, b) => (b.official || 0) - (a.official || 0))[0];
      if (s) {
        const prev = rz.fixSet;
        rz.fixSet = s.id;
        $('bz-in').value = '';
        renderBulk();
        const poke = typeof DEX_NAMES !== 'undefined' && DEX_NAMES.some((d) => d.toLowerCase() === q.toLowerCase());
        const nice = q.charAt(0).toUpperCase() + q.slice(1).toLowerCase();
        bulkMsg(`<p class="hint">${esc(q.toUpperCase())} è <b>${esc(s.name)}</b>: ora scrivete solo il numero.</p>${poke ? `<button class="btn ghost small" id="bz-asname" data-q="${esc(nice)}" data-prev="${esc(prev || '')}">Cercavi il Pokémon ${esc(nice)}?</button>` : ''}`);
        $('bz-in').focus();
        return;
      }
    }
    // Espansione fissata: basta il numero
    if (rz.fixSet && /^[a-z]*\d+[a-z]?$/i.test(q)) {
      const c = await findInSet(rz.fixSet, q);
      if (!c) return bulkMsg(`<p class="empty">Nessuna carta ${esc(q)} in ${esc((setInfo(rz.fixSet) || {}).name || '')}.</p>`);
      return await bulkAdd(c, rz.fixSet);
    }
    const r = await resolveCard(q, { loading: () => bulkMsg('<p class="loading">Cerco…</p>') });
    if (seq !== rz.seq) return;
    if (r.one) return await bulkAdd(r.one.c, r.one.setId);
    bulkMsg(r.many ? bulkCandidatesHtml(r.many) : `<p class="empty">${esc(r.none)}</p>`);
  } catch (e) {
    bulkMsg('<p class="empty">Serve la connessione per cercare la carta.</p>');
  } finally {
    rz.busy = false;
  }
}
/* Aggiunge una carta al lotto. opts: { lang, rev, quiet } (quiet = dalla foto: niente anteprima della Rinfusa).
   rev: true = Reverse, 'holo' = Holo (tasti R e H, valgono per una carta). */
async function bulkAdd(c, setId, opts = {}) {
  const lang = opts.lang || (add.lang === 'ja' ? 'it' : add.lang);
  let d = null;
  try { d = await Promise.race([cardDetail(lang, c.id), new Promise((r) => setTimeout(() => r(null), 2500))]); } catch (e) { d = null; }
  const avail = d && d.variants;
  const rev = opts.rev !== undefined ? opts.rev : rz.holo ? 'holo' : rz.rev;
  const want = rev === 'holo' ? 'holo' : rev ? 'reverse' : null;
  const variant = want && (!avail || avail[want]) ? want : defaultVariant(d, add.vfix);
  const note = want && variant !== want ? `Questa carta non esiste ${want === 'holo' ? 'olografica' : 'Reverse'}: inserita ${VARIANTS[variant] || variant}.` : '';
  const card = { ...c, setId, rarity: d && d.rarity, category: d && d.category, dex: d && d.dex };
  const r = addCard(card, { lang, variant, cond: add.cond, place: add.dest ? '' : add.place, list: add.dest });
  rz.session.push({ id: r.item.id, setId, n: c.n });
  saveBulkSession();
  const recentSets = pref('recentSets', []).filter((x) => !(x.id === setId && x.g === 'x'));
  recentSets.unshift({ id: setId, g: 'x' });
  setPref('recentSets', recentSets.slice(0, 8));
  if (opts.rev === undefined) { rz.rev = false; rz.holo = false; }
  r.note = note;
  renderTotals();
  if (opts.quiet) return { c, setId, variant, item: r.item, merged: r.merged, note };
  rz.last = { id: r.item.id, merged: r.merged };
  $('bz-last').innerHTML = flashHtml(c, setId, variant, r, 'bz-undo');
  const fl = $('bz-last').firstElementChild;
  if (fl) fl.classList.add('added');
  if (navigator.vibrate) navigator.vibrate(30);
  $('bz-in').value = '';
  bulkMsg('');
  renderBulk();
  $('bz-in').focus();
}
function flashHtml(c, setId, variant, r, undoId) {
  const s = setInfo(setId) || {};
  return `<div class="flash">${imgTag(c.img, 'cimg', 'low', c.name)}<div class="t"><b>${esc(c.name)}</b><span>${esc(s.name || setId)} · ${esc(c.n)}${s.official ? '/' + s.official : ''}</span><span>${esc(VARIANTS[variant])}${r.merged ? ' · già presente: ora ×' + (r.item.qty || 1) : ''}</span>${r.note ? `<span class="vnote">${esc(r.note)}</span>` : ''}</div><button class="btn ghost small" ${undoId.startsWith('ph:') ? `data-phundo="${esc(undoId.slice(3))}"` : `id="${undoId}"`}>Annulla</button></div>`;
}
/* Toglie una copia aggiunta dal lotto (l'ultima con quell'id). */
function undoBulkItem(id) {
  const it = state.items.find((i) => i.id === id);
  if (it) { if ((it.qty || 1) > 1) { it.qty--; it.updatedAt = Date.now(); } else state.items.splice(state.items.indexOf(it), 1); saveState(); }
  const k = rz.session.map((e) => e.id).lastIndexOf(id);
  if (k >= 0) rz.session.splice(k, 1);
  saveBulkSession();
  renderTotals();
}
function bulkUndo() {
  const l = rz.last;
  if (!l) return;
  undoBulkItem(l.id);
  rz.last = null;
  $('bz-last').innerHTML = '<p class="hint">Ultima carta tolta.</p>';
  renderBulk();
  $('bz-in').focus();
}
/* ================= APERTURA BUSTINE =================
   Un lotto può essere un'apertura: scrivi cosa hai aperto e quanto l'hai pagato, poi inserisci le carte uscite
   (Rinfusa o Foto, come sempre). Il lotto mostra quanto vale quello che è uscito; con «Nuovo lotto» l'apertura
   si salva in Altro → Aperture bustine, condivisa con la collezione. */
const OPEN_KINDS = ['Bustina', 'Blister', 'ETB', 'Box', 'Collezione'];
rz.open = pref('bulkOpen', null);
// Lo sbusto ha la sua espansione: resta fissata anche riaprendo l'app.
if (rz.open && rz.open.setId) rz.fixSet = rz.open.setId;
const saveOpen = () => setPref('bulkOpen', rz.open);
function cardUnit(c) { const v = unitValue(c); return v == null ? 0 : v; }
function sessionValue() {
  let v = 0, miss = 0;
  for (const e of rz.session) { const it = state.items.find((i) => i.id === e.id); const u = it ? unitValue(it) : null; if (u == null) miss++; else v += u; }
  return { v, miss };
}
function openBarHtml() {
  if (!rz.open) return '<button class="btn ghost small open-new" data-op="new">+ Sbusto</button>';
  const { v, miss } = sessionValue(), paid = rz.open.paid;
  const d = paid != null ? v - paid : null;
  return `<div class="openbar"><div class="t"><b>Sbusto: ${esc(rz.open.name)}</b><span>${paid != null ? `pagato ${money(paid)} · ` : ''}uscito ${money(v)}${miss ? ` (${miss} senza prezzo)` : ''}${d != null ? ` · <i class="${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : '−'}${money(Math.abs(d))}</i>` : ''}</span></div><button class="btn ghost small" data-op="edit">Modifica</button></div>`;
}
function openOpeningForm() {
  const o = rz.open || { name: '', paid: null, date: localDate(), setId: rz.fixSet || null };
  let kind = OPEN_KINDS.find((k) => (o.name || '').startsWith(k + ' ')) || '', setId = o.setId || null;
  const autoName = () => [kind, setId ? (setInfo(setId) || {}).name || '' : ''].filter(Boolean).join(' ');
  let lastAuto = o.name && o.name === autoName() ? o.name : '';
  const setsHtml = () => {
    const ix = idx.x, recent = bulkRecentSets();
    if (setId && ix && ix.byId.has(setId) && !recent.some((r) => r.id === setId)) recent.unshift(ix.byId.get(setId));
    const all = ix ? [...ix.byId.values()].sort((a, b) => b.order - a.order) : [];
    return `${recent.length ? `<div class="sym-strip op-strip">${recent.map((r) => `<button class="sym-btn${r.id === setId ? ' on' : ''}" data-oset="${esc(r.id)}">${r.symbol ? `<img src="${esc(asset(r.symbol))}" alt="" data-fb="1">` : ''}<span>${esc(r.name)}</span></button>`).join('')}</div>` : ''}
      <select id="op-set"><option value="">${all.length ? 'Varie, o un\'altra…' : 'Carico le espansioni…'}</option>${all.map((x) => `<option value="${esc(x.id)}"${x.id === setId ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  };
  const L = openLayer(`${sheetHead('Sbusto', 'sbusto')}
    <div class="field"><label>Tipo</label><div class="chips" id="op-kinds">${OPEN_KINDS.map((k) => `<button class="chip${k === kind ? ' on' : ''}" data-ok="${k}">${k}</button>`).join('')}</div></div>
    <div class="field"><label>Espansione</label><div id="op-sets">${setsHtml()}</div></div>
    <div class="field"><label for="op-name">Nome</label><input id="op-name" type="text" value="${esc(o.name)}" placeholder="Es. ETB Evoluzioni Prismatiche"></div>
    <div class="row2">
      <div class="field"><label for="op-paid">Prezzo (€)</label><input id="op-paid" type="text" inputmode="decimal" value="${esc(moneyInput(o.paid))}" placeholder="Es. 49,90"></div>
      <div class="field"><label for="op-date">Data</label><input id="op-date" type="date" value="${esc(o.date || localDate())}"></div>
    </div>
    <div class="sheet-actions">${rz.open ? '<button class="btn danger" id="op-off">Non è uno sbusto</button>' : ''}<button class="btn primary" id="op-save">${rz.open ? 'Salva' : 'Inizia'}</button></div>`);
  const nameIn = L.sheet.querySelector('#op-name');
  const refreshName = () => { const v = nameIn.value.trim(); if (!v || v === lastAuto) { lastAuto = autoName(); nameIn.value = lastAuto; } };
  const drawSets = () => { L.sheet.querySelector('#op-sets').innerHTML = setsHtml(); };
  if (!idx.x) loadIndex('x').then(() => { if (L.sheet.isConnected) drawSets(); }).catch(() => {});
  L.sheet.addEventListener('change', (e) => { if (e.target.id === 'op-set') { setId = e.target.value || null; drawSets(); refreshName(); } });
  L.sheet.addEventListener('click', async (e) => {
    const k = e.target.closest('[data-ok]');
    if (k) { kind = kind === k.dataset.ok ? '' : k.dataset.ok; L.sheet.querySelectorAll('[data-ok]').forEach((b) => b.classList.toggle('on', b.dataset.ok === kind)); refreshName(); return; }
    const so = e.target.closest('[data-oset]');
    if (so) { setId = setId === so.dataset.oset ? null : so.dataset.oset; drawSets(); refreshName(); return; }
    if (e.target.id === 'op-off') { rz.open = null; rz.fixSet = null; saveOpen(); await closeLayer(); renderAdd(); return; }
    if (e.target.id !== 'op-save') return;
    const name = nameIn.value.trim() || autoName();
    if (!name) return toast('Scegli il tipo e l\'espansione, oppure scrivi un nome.');
    const paid = parseMoney(L.sheet.querySelector('#op-paid').value);
    if (Number.isNaN(paid)) return toast('Scrivi un prezzo, per esempio 49,90.');
    rz.open = { id: (rz.open && rz.open.id) || uid(), name, paid, date: L.sheet.querySelector('#op-date').value || localDate(), setId };
    rz.fixSet = setId;
    saveOpen();
    await closeLayer();
    renderAdd();
    toast(setId ? `Sbusto iniziato: scrivi solo il numero delle carte di ${(setInfo(setId) || {}).name || 'questa espansione'}.` : 'Sbusto iniziato: inserisci le carte uscite.');
  });
}
/* Salva l'apertura in corso con le carte del lotto (una voce per copia). */
function storeOpening() {
  if (!rz.open || !rz.session.length) return null;
  const cards = rz.session.map((e) => state.items.find((i) => i.id === e.id)).filter(Boolean)
    .map((it) => ({ card: it.card, variant: it.variant, lang: it.lang, name: it.name, n: it.n, setId: it.setId, img: it.img || '' }));
  const { v } = sessionValue();
  const rec = { ...rz.open, cards, valueAtOpen: Math.round(v * 100) / 100, at: Date.now() };
  state.openings[rec.id] = rec;
  saveState();
  return rec;
}
const openingsList = () => Object.values(state.openings || {}).filter((o) => o && !o.del).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.at - a.at);
function openingValue(o) { return o.cards.reduce((s, c) => s + cardUnit(c), 0); }
function renderOpenings() {
  const box = $('open-list');
  if (!box) return;
  const list = openingsList();
  box.innerHTML = list.length ? `<div class="list">${list.map((o) => {
    const v = openingValue(o), d = o.paid != null ? v - o.paid : null;
    return `<button class="lrow" data-open="${esc(o.id)}"><span class="t"><b>${esc(o.name)}</b><span>${dateIt(o.date)} · ${o.cards.length} ${o.cards.length === 1 ? 'carta' : 'carte'}${o.paid != null ? ' · pagato ' + money(o.paid) : ''}</span></span><span class="r">${money(v)}${d != null ? `<small class="${d >= 0 ? 'ok' : 'ko'}">${d >= 0 ? '+' : '−'}${money(Math.abs(d))}</small>` : ''}</span></button>`;
  }).join('')}</div>` : '<p class="hint">Nessuno sbusto ancora.</p>';
}
function openOpening(id) {
  const o = state.openings[id];
  if (!o) return;
  const v = openingValue(o), d = o.paid != null ? v - o.paid : null;
  const L = openLayer(`${sheetHead(o.name)}
    <div class="pv ${d == null ? '' : d >= 0 ? 'cheaper' : 'dearer'}">
      <div class="pv-row"><span>Pagato</span><b>${o.paid != null ? money(o.paid) : '—'}</b></div>
      <div class="pv-row"><span>Valore delle carte uscite, oggi</span><b>${money(v)}</b></div>
      ${o.valueAtOpen != null ? `<div class="pv-row"><span>Il giorno dello sbusto</span><b>${money(o.valueAtOpen)}</b></div>` : ''}
      <p>${d == null ? 'Senza prezzo pagato.' : d >= 0 ? `Ci avete guadagnato ${money(d)}.` : `Ci avete rimesso ${money(-d)}.`}</p>
    </div>
    <p class="hint">${dateIt(o.date)} · ${o.cards.length} ${o.cards.length === 1 ? 'carta' : 'carte'}, dalla più preziosa.</p>
    <div class="grid">${o.cards.slice().sort((a, b) => cardUnit(b) - cardUnit(a)).map((c) => `<div class="tile">${imgTag(c.img, 'img', 'low', c.name)}<div class="cap"><b>${esc(c.name)}</b><span>${esc((setInfo(c.setId) || {}).name || c.setId)} · ${esc(c.n)}</span><span>${unitValue(c) != null ? money(unitValue(c)) : '&nbsp;'}</span></div></div>`).join('')}</div>
    <div class="sheet-actions"><button class="btn danger" id="op-del">Elimina lo sbusto</button><button class="btn primary" data-close>Fatto</button></div>`, { full: true });
  L.sheet.querySelector('#op-del').onclick = async () => {
    if (!window.confirm(`Eliminare lo sbusto «${o.name}»? Le carte restano nella collezione.`)) return;
    state.openings[id] = { id, del: true, at: Date.now() };
    saveState();
    await closeLayer();
    renderOpenings();
  };
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-op]');
  if (b) { openOpeningForm(); return; }
  const r = e.target.closest('[data-open]');
  if (r) openOpening(r.dataset.open);
});

/* Fine lotto: le carte divise per espansione, per separarle fisicamente. */
function openBulkSummary(openSet) {
  const by = new Map();
  for (const e of rz.session) { if (!by.has(e.setId)) by.set(e.setId, []); by.get(e.setId).push(e); }
  const rows = [...by.entries()].map(([id, list]) => ({ id, s: setInfo(id) || { id, name: id, order: -1 }, list })).sort((a, b) => b.s.order - a.s.order);
  const tot = rz.session.length;
  // Le carte di un'espansione del lotto: una casella per carta, con quante copie sono entrate in questo lotto.
  const cardsHtml = (list) => {
    const cnt = new Map();
    for (const e of list) cnt.set(e.id, (cnt.get(e.id) || 0) + 1);
    const items = [...cnt.keys()].map((id) => state.items.find((i) => i.id === id)).filter(Boolean).sort((x, y) => numSort(x.n, y.n));
    return `<div class="grid bz-cards">${items.map((it) => `<div class="bz-card"><button class="tile" data-bzitem="${esc(it.id)}">${imgTag(it.img, 'img', 'low', it.name)}<div class="cap"><b>${esc(it.name)}</b><span>${esc(it.n)} · ${esc(VARIANTS[it.variant] || it.variant)}</span><span>${cnt.get(it.id) > 1 ? '×' + cnt.get(it.id) + ' in questo lotto' : ''}</span></div></button><button class="bz-del" data-bzdel="${esc(it.id)}">Togli</button></div>`).join('')}</div>`;
  };
  const sv = sessionValue();
  const opHtml = rz.open ? `<div class="pv ${rz.open.paid == null ? '' : sv.v - rz.open.paid >= 0 ? 'cheaper' : 'dearer'}">
      <div class="pv-row"><span>Apertura</span><b>${esc(rz.open.name)}</b></div>
      ${rz.open.paid != null ? `<div class="pv-row"><span>Pagato</span><b>${money(rz.open.paid)}</b></div>` : ''}
      <div class="pv-row"><span>Valore delle carte uscite</span><b>${money(sv.v)}</b></div>
      <p>${rz.open.paid == null ? '' : sv.v - rz.open.paid >= 0 ? `Ci avete guadagnato ${money(sv.v - rz.open.paid)}.` : `Ci avete rimesso ${money(rz.open.paid - sv.v)}.`}${sv.miss ? ` ${sv.miss} ${sv.miss === 1 ? 'carta' : 'carte'} ancora senza prezzo.` : ''}</p>
    </div>` : '';
  const L = openLayer(`${sheetHead(rz.open ? 'Fine sbusto' : 'Fine lotto', 'endlot')}${opHtml}
    <p class="hint">${tot} ${tot === 1 ? 'carta' : 'carte'} in ${rows.length} ${rows.length === 1 ? 'espansione' : 'espansioni'}.</p>
    <div class="list">${rows.map(({ id, s, list }) => `<button class="lrow" data-bzset="${esc(id)}">${s.symbol ? `<img class="sym" src="${esc(asset(s.symbol))}" alt="" data-fb="1">` : '<span class="sym-ph"></span>'}<span class="t"><b>${esc(s.name)}</b><span>${[...new Set(list.map((e) => e.n))].sort(numSort).map(esc).join(', ')}</span></span><span class="r">${list.length}</span></button><div class="bz-open" data-bzbox="${esc(id)}" hidden></div>`).join('')}</div>
    <div class="sheet-actions"><button class="btn ghost" data-close>Continua il lotto</button><button class="btn primary" id="bz-new">Nuovo lotto</button></div>`, { full: true });
  L.sheet.addEventListener('click', async (e) => {
    const del = e.target.closest('[data-bzdel]');
    if (del) {
      // Toglie una copia entrata in questo lotto (se era l'unica, la carta esce dalla collezione). «Annulla» la rimette.
      const it = state.items.find((i) => i.id === del.dataset.bzdel);
      if (!it) return;
      const copy = { ...it }, k = rz.session.map((x) => x.id).lastIndexOf(it.id), entry = rz.session[k];
      const setId = entry ? entry.setId : it.setId;
      undoBulkItem(it.id);
      await closeLayer();
      openBulkSummary(rz.session.some((x) => x.setId === setId) ? setId : null);
      renderBulk();
      toast(`Tolta: ${it.name} ${it.n}`, { label: 'Annulla', run: async () => {
        const now = state.items.find((i) => i.id === copy.id);
        if (now) { now.qty = (now.qty || 1) + 1; now.updatedAt = Date.now(); } else state.items.push({ ...copy, updatedAt: Date.now() });
        if (entry) rz.session.splice(Math.min(k, rz.session.length), 0, entry);
        saveState(); saveBulkSession(); renderTotals(); renderBulk();
        if (document.querySelector('.layer [data-bzset]')) { await closeLayer(); openBulkSummary(setId); }
      } });
      return;
    }
    const row = e.target.closest('[data-bzset]'), card = e.target.closest('[data-bzitem]');
    if (row) {
      const box = L.sheet.querySelector(`[data-bzbox="${CSS.escape(row.dataset.bzset)}"]`);
      const open = box.hidden;
      if (open) box.innerHTML = cardsHtml(rows.find((r) => r.id === row.dataset.bzset).list);
      box.hidden = !open;
      row.classList.toggle('open', open);
      return;
    }
    if (card) { const it = state.items.find((i) => i.id === card.dataset.bzitem); if (it) openItem(it); return; }
    if (e.target.id !== 'bz-new') return;
    const rec = storeOpening();
    rz.open = null; saveOpen();
    rz.session = []; rz.last = null; rz.fixSet = null; saveBulkSession();
    cam.lastAdded = []; cam.blocks = [];
    await closeLayer();
    $('bz-last').innerHTML = '';
    renderAdd();
    toast(rec ? 'Sbusto salvato in Altro → Sbusti. Pronto per un nuovo lotto.' : 'Pronto per un nuovo lotto.');
  });
  if (openSet) { const r = L.sheet.querySelector(`[data-bzset="${CSS.escape(openSet)}"]`); if (r) r.click(); }
}
function bindBulk() {
  $('card-mode').addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b || b.dataset.m === cardMode) return;
    cardMode = b.dataset.m; setPref('cardMode', cardMode);
    renderAdd();
    if (cardMode !== 'photo') setTimeout(() => (cardMode === 'bulk' ? $('bz-in') : add.set ? $('add-num') : $('add-q')).focus(), 60);
  });
  const box = $('add-bulk');
  box.addEventListener('keydown', (e) => { if (e.target.id === 'bz-in' && e.key === 'Enter') { e.preventDefault(); bulkGo(); } });
  box.addEventListener('input', (e) => { if (e.target.id === 'bz-in' && !e.target.value.trim()) bulkMsg(''); });
  box.addEventListener('click', (e) => {
    const f = e.target.closest('[data-fix]'), p = e.target.closest('[data-bpick]');
    if (f) { rz.fixSet = rz.fixSet === f.dataset.fix ? null : f.dataset.fix; bulkMsg(''); renderBulk(); $('bz-in').focus(); return; }
    if (p) {
      const s = p.dataset.bpick;
      findInSet(s, p.dataset.bnum).then((c) => bulkAdd(c || { id: p.dataset.bid, n: p.dataset.bnum, name: p.querySelector('b').textContent, img: '' }, s)).catch(() => toast('Serve la connessione.'));
      return;
    }
    const id = e.target.closest('button') && e.target.closest('button').id;
    if (id === 'bz-go') bulkGo();
    else if (id === 'bz-rev') { rz.rev = !rz.rev; if (rz.rev) rz.holo = false; renderBulk(); $('bz-in').focus(); }
    else if (id === 'bz-holo') { rz.holo = !rz.holo; if (rz.holo) rz.rev = false; renderBulk(); $('bz-in').focus(); }
    else if (id === 'bz-abc') { rz.abc = !rz.abc; $('bz-in').focus(); bulkKeys(); }
    else if (id === 'bz-unfix') { rz.fixSet = null; bulkMsg(''); renderBulk(); $('bz-in').focus(); }
    else if (id === 'bz-asname') {
      const b = e.target.closest('button');
      rz.fixSet = b.dataset.prev || null; renderBulk();
      $('bz-in').value = b.dataset.q; bulkGo({ asName: true });
    }
    else if (id === 'bz-undo') bulkUndo();
    else if (id === 'bz-end') openBulkSummary();
  });
}

/* ================= FOTO (Fase 4) =================
   Fotocamera dentro l'app: si scatta, Claude legge quello che è stampato (funzione «pokemon-scan» su DR HUB),
   poi ogni carta passa dalla stessa ricerca della Rinfusa. Haiku legge; se un numero non torna, rilegge la parte bassa della carta ingrandita.
   Le carte sicure entrano subito nel lotto; le altre restano sotto da scegliere con un tocco. */
const cam = { stream: null, starting: false, pending: 0, blocks: [], lastAdded: [], mode: pref('phMode', 'free'), queue: [] };
/* ===== Foto senza rete =====
   Se manca la connessione la foto resta in coda sul telefono (anche chiudendo l'app) e parte da sola quando la rete torna. */
const isNetError = (e) => !navigator.onLine || /fetch|network|send a request|load failed|timeout/i.test(String((e && e.message) || e));
async function loadPhQueue() {
  await stateReady;
  const q = idb ? await idbGet('kv', 'phQueue') : null;
  cam.queue = Array.isArray(q) ? q : [];
  runPhQueue();
}
function savePhQueue() { if (idb) idbPut('kv', 'phQueue', cam.queue); }
function enqueuePhoto(b64, rev) {
  cam.queue.push({ b64, rev: rev === 'holo' ? 'holo' : !!rev, fonte: cam.fonte || '', mode: cam.mode, at: Date.now() });
  savePhQueue();
  toast(`Senza rete: foto in coda (${cam.queue.length}). Parte da sola quando torna la connessione.`);
  if (screen === 'add') renderPhoto();
}
let queueBusy = false;
async function runPhQueue() {
  if (queueBusy || !cam.queue.length || !navigator.onLine || !cloudUser) return;
  queueBusy = true;
  try {
    while (cam.queue.length && navigator.onLine) {
      const j = cam.queue[0];
      cam.fonte = `${j.fonte} (dalla coda)`;
      const done = await shoot(j.b64, null, { queued: true, rev: j.rev });
      if (!done) break;
      cam.queue.shift();
      savePhQueue();
    }
  } finally {
    queueBusy = false;
    if (screen === 'add') renderPhoto();
  }
}
window.addEventListener('online', () => setTimeout(runPhQueue, 1500));
/* ===== Scatto automatico =====
   Ogni quarto di secondo si guarda una versione minuscola dell'inquadratura (40×30, in grigi):
   quando resta ferma per circa un secondo ed è diversa dall'ultima foto scattata, si scatta da soli.
   Le inquadrature senza carte (il tavolo vuoto) si ricordano e non si fotografano di nuovo. */
const auto = { on: pref('phAuto', false), timer: null, prev: null, still: 0, last: null, empty: [], until: 0 };
const AUTO_MOVE = 3.5, AUTO_NEW = 10, AUTO_STILL = 4;
function autoSample(v) {
  const c = auto.cv || (auto.cv = document.createElement('canvas'));
  c.width = 40; c.height = 30;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(v, 0, 0, 40, 30);
  const d = g.getImageData(0, 0, 40, 30).data, out = new Uint8Array(1200);
  for (let i = 0; i < 1200; i++) out[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
  return out;
}
function frameDiff(a, b) { let t = 0; for (let i = 0; i < a.length; i++) t += Math.abs(a[i] - b[i]); return t / a.length; }
/* Decide se scattare dato un nuovo campione (separata per poterla provare senza fotocamera). */
function autoStep(f, now) {
  const m = auto.prev ? frameDiff(f, auto.prev) : 99;
  auto.prev = f;
  auto.still = m < AUTO_MOVE ? auto.still + 1 : 0;
  if (auto.still < AUTO_STILL || now < auto.until) return false;
  if (auto.last && frameDiff(f, auto.last) < AUTO_NEW) return false;
  if (auto.empty.some((e) => frameDiff(f, e) < AUTO_NEW)) return false;
  auto.last = f; auto.still = 0; auto.until = now + 1500;
  return true;
}
function autoTick() {
  const v = $('ph-video');
  if (!auto.on || !photoActive() || !cam.stream || !v || !v.videoWidth || cam.pending > 2) return;
  const f = autoSample(v);
  if (autoStep(f, Date.now())) shootNow({ auto: f });
}
function autoSync() {
  const run = auto.on && photoActive() && !!cam.stream;
  if (run && !auto.timer) { auto.prev = null; auto.still = 0; auto.timer = setInterval(autoTick, 250); }
  if (!run && auto.timer) { clearInterval(auto.timer); auto.timer = null; }
}
const USD_EUR = 0.92; // solo per il contatore «circa … €»
function scanStats() {
  const month = localDate().slice(0, 7);
  const st = pref('scanStats', null);
  return st && st.month === month ? st : { month, n: 0, usd: 0 };
}
function addScanCost(usd) {
  const st = scanStats();
  st.usd = Math.round((st.usd + (Number(usd) || 0)) * 1e6) / 1e6;
  setPref('scanStats', st);
}
function countScan() { const st = scanStats(); st.n++; setPref('scanStats', st); }
function renderScanStats() {
  const box = $('scan-stats');
  if (!box) return;
  const st = scanStats();
  const eur = st.usd * USD_EUR;
  box.textContent = `Foto di questo mese su questo telefono: ${st.n} · circa ${eur < 0.01 && st.n ? 'meno di 1 centesimo' : eur.toLocaleString('it-IT', { style: 'currency', currency: 'EUR', maximumFractionDigits: eur < 1 ? 3 : 2 })}`;
}
function photoActive() { return screen === 'add' && addKind === 'cards' && cardMode === 'photo' && document.visibilityState === 'visible'; }
async function camStart() {
  if (cam.stream || cam.starting || !photoActive()) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('ph-cam').classList.add('nocam'); return; }
  cam.starting = true;
  try {
    const st = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 4096 }, height: { ideal: 3072 } } });
    if (!photoActive()) { st.getTracks().forEach((t) => t.stop()); return; }
    cam.stream = st;
    const v = $('ph-video');
    v.srcObject = st;
    await v.play().catch(() => {});
    $('ph-cam').classList.remove('nocam');
    autoSync();
  } catch (e) {
    $('ph-cam').classList.add('nocam');
    $('ph-msg').innerHTML = `<p class="hint">${e && e.name === 'NotAllowedError' ? 'Chrome non ha il permesso della fotocamera: concedilo dal lucchetto accanto all\'indirizzo, oppure usa «Dalla galleria».' : 'Fotocamera non disponibile: usa «Dalla galleria».'}</p>`;
  } finally { cam.starting = false; }
}
function camStop() {
  if (cam.stream) { cam.stream.getTracks().forEach((t) => t.stop()); cam.stream = null; }
  autoSync();
  const v = $('ph-video');
  if (v) v.srcObject = null;
}
/* La foto, rimpicciolita sul telefono (lato lungo 2400 px): parte più veloce e costa meno. */
function toJpeg(src, w, h) {
  const k = Math.min(1, 2400 / Math.max(w, h));
  const cv = document.createElement('canvas');
  cv.width = Math.round(w * k); cv.height = Math.round(h * k);
  cv.getContext('2d').drawImage(src, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.85).split(',')[1];
}
function renderPhoto() {
  const box = $('add-photo');
  if (!box.dataset.ready) {
    box.dataset.ready = '1';
    box.innerHTML = `<div class="seg ph-mode" id="ph-mode"><button data-pm="free">Carte libere</button><button data-pm="album">Pagina album 3×3</button></div>
      <div class="ph-cam" id="ph-cam"><video id="ph-video" playsinline muted autoplay></video><div class="ph-frame"></div><div class="ph-grid" id="ph-grid">${'<i></i>'.repeat(9)}</div>
        <div class="ph-busy" id="ph-busy" hidden></div></div>
      <div class="ph-bar">
        <div class="ph-side"><div class="ph-rh"><button class="btn ghost rev-btn" id="ph-rev" aria-label="Le carte della prossima foto sono Reverse">R</button><button class="btn ghost rev-btn" id="ph-holo" aria-label="Le carte della prossima foto sono Holo">H</button></div><button class="btn ghost auto-btn" id="ph-auto" aria-label="Scatto automatico">Auto</button></div>
        <button class="shutter" id="ph-shot" aria-label="Scatta"></button>
        <div class="ph-side right"><label class="btn ghost small ph-file">Dalla galleria<input type="file" id="ph-file" accept="image/*" hidden></label></div>
      </div>
      <div id="ph-msg"></div>
      <div id="ph-last"></div>
      <div id="ph-res"></div>
      <div id="ph-sess"></div>`;
  }
  $('ph-rev').classList.toggle('on', rz.rev);
  $('ph-holo').classList.toggle('on', rz.holo);
  $('ph-auto').classList.toggle('on', auto.on);
  $('ph-cam').classList.toggle('auto', auto.on);
  const album = cam.mode === 'album';
  for (const b of $('ph-mode').querySelectorAll('button')) b.classList.toggle('on', b.dataset.pm === cam.mode);
  $('ph-cam').classList.toggle('album', album);
  $('ph-rev').setAttribute('aria-label', album ? 'Le carte di questa pagina sono Reverse' : 'Le carte della prossima foto sono Reverse');
  $('ph-holo').setAttribute('aria-label', album ? 'Le carte di questa pagina sono Holo' : 'Le carte della prossima foto sono Holo');
  const busy = $('ph-busy');
  busy.hidden = !cam.pending;
  busy.textContent = cam.pending ? (cam.pending === 1 ? (album ? 'Leggo la pagina…' : 'Leggo la foto…') : `Leggo ${cam.pending} foto…`) : '';
  if (!cloudUser) $('ph-msg').innerHTML = '<p class="hint">Per leggere le foto serve l\'accesso: Altro → Collezione online.</p>';
  else if (cam.queue.length) $('ph-msg').innerHTML = `<p class="hint ph-queue"><b>In coda senza rete: ${cam.queue.length} ${cam.queue.length === 1 ? 'foto' : 'foto'}</b> · partono da sole quando torna la connessione.</p>`;
  else if ($('ph-msg').dataset.login || $('ph-msg').querySelector('.ph-queue')) { $('ph-msg').innerHTML = ''; }
  $('ph-msg').dataset.login = cloudUser ? '' : '1';
  $('ph-last').innerHTML = cam.lastAdded.length ? `<div class="ph-found">${cam.lastAdded.map((a) => flashHtml(a.c, a.setId, a.variant, a, 'ph:' + a.item.id)).join('')}</div>` : '';
  $('ph-res').innerHTML = (cam.blocks.length > 1 ? `<div class="row ph-dropall"><button class="btn ghost small" id="ph-dropall">Togli tutte (${cam.blocks.length})</button></div>` : '') + cam.blocks.map((b, k) => b.dup
    ? `<div class="ph-dup" data-blk="${k}">${imgTag(b.dup.c.img, 'cimg', 'low', b.dup.c.name)}<span class="t"><b>${esc(b.dup.c.name)} ${esc(b.dup.c.n)}</b><span>Già nel lotto${b.pos ? ' · tasca ' + b.pos : ''}: non aggiunta</span></span><button class="btn ghost small" data-blkagain="${k}">Aggiungi</button><button class="btn ghost small" data-blkdrop="${k}" aria-label="Togli">✕</button></div>`
    : `<div class="ph-block" data-blk="${k}"><p class="hint"><b>Da scegliere</b>${b.pos ? ' · tasca ' + b.pos : ''} · letto «${esc(b.read)}»${b.unsure ? ' (poco leggibile)' : ''}</p>${b.many ? bulkCandidatesHtml(b.many).replace(/data-bpick=/g, `data-blk="${k}" data-bpick=`) : `<p class="empty">${esc(b.none)}</p>`}
    <div class="row"><button class="btn ghost small" data-blkfix="${k}">Inserisci a mano</button><button class="btn ghost small" data-blkdrop="${k}">Scarta</button></div></div>`).join('');
  const tot = rz.session.length;
  $('ph-sess').innerHTML = openBarHtml() + (tot ? `<div class="session"><div class="row" style="justify-content:space-between"><h2>In questo lotto: ${tot}</h2><button class="btn primary small" id="ph-end">Fine lotto</button></div></div>` : '');
  if (photoActive()) camStart();
  autoSync();
}
async function scanCall(b64, modello, modo) {
  if (!sb || !cloudUser) throw new Error('login');
  const body = Array.isArray(b64) ? { immagini: b64, modo: modo || 'album', modello: 'veloce', fonte: cam.fonte || '' } : { immagine: b64, modello, fonte: cam.fonte || '' };
  const { data, error } = await sb.functions.invoke('pokemon-scan', { body });
  if (data && data.costo) addScanCost(data.costo);
  if (error || !data || !data.ok) throw new Error((data && data.error) || (error && error.message) || 'errore');
  return data.carte || [];
}
/* Le richieste da provare per una carta letta, dalla più sicura alla meno sicura. */
function readQueries(x) {
  const q = [];
  if (x.promo) q.push(x.promo);
  if (x.codice && x.numero) q.push(`${x.codice} ${x.numero}`);
  if (x.numero && x.totale) q.push(`${x.numero}/${x.totale}`);
  if (x.nome) q.push(x.nome);
  return q;
}
const readLabel = (x) => [x.nome, x.promo || [x.codice, x.numero && x.totale ? `${x.numero}/${x.totale}` : x.numero].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || '?';
/* Il catalogo conferma la lettura? Stesso nome (se letto) e stesso totale dell'espansione (se letto).
   Serve a non far entrare una carta sbagliata quando Claude legge male il codice (es. «SCR» inventato). */
function readMatches(x, c, setId, codeSets) {
  if (x.nome) {
    const a = normName(x.nome), b = normName(c.name);
    if (!sameName(a, b)) return false;
  }
  // Il totale letto deve tornare, salvo quando il codice dell'espansione la indica già (il totale è spesso letto male: «/030» per «/128»).
  if (x.totale && !x.promo && !(codeSets && codeSets.includes(setId))) {
    const s = setInfo(setId) || {}, t = parseInt(String(x.totale).replace(/\D/g, ''), 10);
    if (t && s.official !== t && s.total !== t) return false;
  }
  return true;
}
const hasNumber = (x) => !!(x.promo || x.numero);
/* Il numero non torna, ma l'espansione sì (dal codice «30C» o dal totale «/128»): si cerca la carta per nome dentro quelle espansioni.
   Si uniscono le espansioni del codice e quelle del totale (uno dei due può essere letto male): se in tutte insieme c'è
   un solo Pokémon con quel nome, è lui; altrimenti restano le scelte, già ristrette. */
async function byNameInSet(x) {
  if (!x.nome || x.promo || (!x.codice && !x.totale)) return null;
  const ix = await loadIndex('x');
  const ids = new Set();
  if (x.codice) { const codes = await loadCodes().catch(() => null); for (const id of (codes && codes.get(String(x.codice).toUpperCase())) || []) ids.add(id); }
  const t = x.totale ? parseInt(String(x.totale).replace(/\D/g, ''), 10) : 0;
  // Il totale stampato è quello «ufficiale» (senza le rare segrete); solo se nessuna espansione lo ha si guarda il totale completo.
  // Troppe espansioni con quel totale (per esempio 30): il totale non aiuta e si usa solo il codice.
  if (t) { let L = ix.sets.filter((s) => s.official === t); if (!L.length) L = ix.sets.filter((s) => s.total === t); if (L.length <= 8) for (const s of L) ids.add(s.id); }
  if (!ids.size || ids.size > 10) return null;
  const n = normName(x.nome), found = [];
  for (const id of ids) {
    let d = null;
    try { d = await setCards(catLang('x'), id); } catch (e) { d = null; }
    for (const c of (d && d.cards) || []) if (sameName(normName(c.name), n)) found.push({ c, s: ix.byId.get(id) || { id, name: id } });
  }
  if (found.length === 1) return { one: { c: found[0].c, setId: found[0].s.id }, ok: true };
  return found.length ? { many: found.slice(0, 30) } : null;
}
/* Promo con il numero sbagliato o la sigla scambiata (una MEP letta «SVP»): si cerca il nome tra le promo Black Star.
   Entra da sola solo se la lettura era sicura e nella sigla letta c'è un solo Pokémon con quel nome; altrimenti si sceglie. */
async function promoByName(x) {
  if (!x.promo || !x.nome) return null;
  const m = String(x.promo).replace(/[\s-]+/g, '').match(/^(swsh|hgss|svp|mep|sm|xy|bw|dp)/i);
  if (!m) return null;
  const pre = m[1].toLowerCase(), read = pre === 'svp' || pre === 'mep' ? pre : pre + 'p';
  await loadIndex('x');
  const n = normName(x.nome), found = [];
  for (const id of [...new Set([read, 'mep', 'svp'])]) {
    const d = await setCards(catLang('x'), id).catch(() => null);
    for (const c of (d && d.cards) || []) if (sameName(normName(c.name), n)) found.push({ c, s: setInfo(id) || { id, name: id } });
  }
  const same = found.filter((f) => f.s.id === read);
  if (x.sicura && same.length === 1) return { one: { c: same[0].c, setId: read }, ok: true };
  return found.length ? { many: [...same, ...found.filter((f) => f.s.id !== read)].slice(0, 30) } : null;
}
/* Ultimi controlli prima che una carta entri da sola. Diventa una scelta se:
   · esiste la Classica del 30° con lo stesso numero stampato (Charizard 4/102 del Set Base e quello Classico);
   · la lettura è incerta, il numero non è confermato dal codice e un'altra espansione con lo stesso totale ha un Pokémon
     con lo stesso nome (Deino «094/128»: c'è in Draghi Supremi, ma il vero è il Deino 097 del 30° Anniversario). */
async function checkOk(x, r, codeSets) {
  const one = { c: r.one.c, s: setInfo(r.one.setId) || { id: r.one.setId, name: r.one.setId } };
  if (!x.classica && r.one.setId !== CLASSIC_SET && x.numero && x.totale) {
    const twin = await classicByNumber(x.numero, x.totale).catch(() => []);
    if (twin.length) return { many: [one, ...twin] };
  }
  if (!x.sicura && !x.promo && x.totale && !codeSets.includes(r.one.setId)) {
    const alt = await byNameInSet({ ...x, codice: null }).catch(() => null);
    const others = ((alt && (alt.many || (alt.one ? [{ c: alt.one.c, s: setInfo(alt.one.setId) || { id: alt.one.setId } }] : []))) || []).filter((m) => m.s.id !== r.one.setId);
    if (others.length) return { many: [one, ...others] };
  }
  return { ...r, ok: true };
}
/* → { one, ok } (ok = confermata dal catalogo) · { many } · { none } */
async function resolveRead(x) {
  if (x.lingua === 'ja') return { none: 'Carta giapponese: per ora si aggiunge da «Per espansione».' };
  if (x.classica) { const r = await classicRead(x).catch(() => null); if (r) return r; }
  let best = null, wrong = null;
  const codes = x.codice ? await loadCodes().catch(() => null) : null;
  const codeSets = (codes && codes.get(String(x.codice).toUpperCase())) || [];
  for (const q of readQueries(x)) {
    let r;
    try { r = await resolveCard(q, { name: x.nome, num: x.numero }); } catch (e) { r = null; }
    if (!r) continue;
    if (r.one) {
      if (readMatches(x, r.one.c, r.one.setId, codeSets)) return checkOk(x, r, codeSets);
      // Numero trovato ma nome diverso: vale solo se non c'è niente di meglio (per esempio le carte con quel nome).
      if (!wrong) wrong = { many: [{ c: r.one.c, s: setInfo(r.one.setId) || { id: r.one.setId, name: r.one.setId } }] };
      continue;
    }
    if (r.many && (!best || !best.many)) best = r;
    else if (!best) best = r;
  }
  const inSet = (await byNameInSet(x).catch(() => null)) || (await promoByName(x).catch(() => null));
  if (inSet && inSet.one) return checkOk(x, inSet, codeSets);
  // Le scelte con lo stesso nome nell'espansione letta valgono più di quelle trovate solo per numero.
  if (inSet && inSet.many) best = inSet;
  return best || wrong || { none: 'Non trovata nel catalogo.' };
}
/* Ritaglio di una zona (in pixel) di un'immagine, come JPEG base64: lato lungo al massimo 1400 px, almeno 900 (i numeri piccoli si ingrandiscono). */
function cropB64(src, x, y, w, h) {
  const W = src.width || src.videoWidth, H = src.height || src.videoHeight;
  const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(W, x + w), y1 = Math.min(H, y + h);
  const ww = x1 - x0, hh = y1 - y0;
  if (ww < 20 || hh < 10) return null;
  const k = Math.min(1400 / Math.max(ww, hh), Math.max(1, 900 / Math.max(ww, hh)));
  const cv = document.createElement('canvas');
  cv.width = Math.round(ww * k); cv.height = Math.round(hh * k);
  cv.getContext('2d').drawImage(src, x0, y0, ww, hh, 0, 0, cv.width, cv.height);
  return cv.toDataURL('image/jpeg', 0.9).split(',')[1];
}
/* La parte bassa di una carta (dove sono codice, numero e totale), per la seconda lettura.
   Foto libera: dal «riquadro» che Claude dà per ogni carta. Pagina dell'album: dalla tasca. */
function zoomFree(src) {
  const W = src.width, H = src.height;
  return (x) => {
    const q = x.riquadro;
    if (!q || q[2] <= q[0] || q[3] <= q[1]) return null;
    const l = (q[0] / 100) * W, t = (q[1] / 100) * H, r = (q[2] / 100) * W, b = (q[3] / 100) * H, cw = r - l, ch = b - t;
    return cropB64(src, l - cw * 0.05, t + ch * 0.62, cw * 1.1, ch * 0.48);
  };
}
function zoomAlbum(src, rect) {
  const W = src.width || src.videoWidth, H = src.height || src.videoHeight, cw = (rect.w * W) / 3, ch = (rect.h * H) / 3;
  return (x) => {
    const p = Number(x.tasca);
    if (!(p >= 1 && p <= 9)) return null;
    const r = Math.floor((p - 1) / 3), c = (p - 1) % 3;
    return cropB64(src, rect.x * W + (c - 0.05) * cw, rect.y * H + (r + 0.62) * ch, cw * 1.1, ch * 0.56);
  };
}
/* Un fotogramma del video copiato su una tela (il video intanto va avanti). */
function snapVideo(v) {
  const cv = document.createElement('canvas');
  cv.width = v.videoWidth; cv.height = v.videoHeight;
  cv.getContext('2d').drawImage(v, 0, 0);
  return cv;
}
/* Legge una foto e fa entrare le carte. Ritorna false solo se la foto non è partita per la rete (resta in coda). */
async function shoot(b64, zoom, opts = {}) {
  const album = Array.isArray(b64);
  const rev = opts.queued ? opts.rev : rz.holo ? 'holo' : rz.rev;
  if (!opts.queued) { rz.rev = false; rz.holo = false; }
  if (!opts.queued && !navigator.onLine && cloudUser) { enqueuePhoto(b64, rev); return true; }
  cam.pending++; countScan(); renderPhoto();
  let sent = true;
  try {
    let read = await scanCall(b64, 'veloce');
    let res = await Promise.all(read.map((x) => resolveRead(x)));
    // Seconda lettura, al posto di Sonnet (20 volte più caro e, nelle prove, non più bravo):
    // la parte bassa delle carte non confermate, ritagliata a piena risoluzione dalla foto, torna a Haiku in una sola richiesta.
    if (zoom && read.length) {
      const anyOk = res.some((r) => r.one && r.ok), want = [];
      for (let k = 0; k < read.length && want.length < 9; k++) {
        if (res[k].ok) continue;
        if (!album && read.length > 1 && anyOk && !hasNumber(read[k])) continue; // pezzo della carta vicina
        const z = zoom(read[k]);
        if (z) want.push([k, z]);
      }
      if (want.length) {
        try {
          const nums = await scanCall(want.map((w) => w[1]), 'veloce', 'numeri');
          await Promise.all(nums.map(async (y) => {
            const w = want[(Number(y.ritaglio) || 0) - 1];
            if (!w) return;
            const k = w[0], x2 = { ...read[k], sicura: y.sicura === true };
            if (y.promo) { x2.promo = y.promo; if (!y.totale) x2.totale = null; }
            else if (y.numero) { x2.numero = y.numero; if (y.totale) { x2.totale = y.totale; x2.promo = null; } }
            if (y.codice) x2.codice = y.codice;
            const r2 = await resolveRead(x2).catch(() => null);
            if (!r2) return;
            const size = (r) => (r.one ? 1 : r.many ? r.many.length : 1e9);
            if (r2.ok || (!res[k].ok && size(r2) < size(res[k]))) { read[k] = x2; res[k] = r2; }
          }));
        } catch (e) { /* resta la prima lettura */ }
      }
    }
    if (!read.length) {
      // Scatto automatico: questa inquadratura è vuota (il tavolo, la mano…), non va rifotografata.
      if (opts.auto) { auto.empty.push(opts.auto); if (auto.empty.length > 6) auto.empty.shift(); return true; }
      toast(album ? 'Nella pagina non vedo carte leggibili: fai combaciare le tasche con i riquadri.' : 'Nella foto non vedo carte leggibili: avvicinati al bordo in basso.');
      return true;
    }
    const added = [];
    // Una carta già entrata in questo lotto non rientra da sola: spesso è la riga sopra o sotto vista in due foto.
    const inPile = new Set(rz.session.map((e) => e.setId + '|' + normNum(e.n)));
    // Foto libera con più carte: una carta senza numero leggibile, accanto a carte riconosciute, è quasi sempre
    // un pezzo della carta vicina; si scarta.
    // Sbusto o espansione fissata: tra più scelte vale quella dell'espansione fissata; se il numero non si trova altrove, si cerca lì.
    if (rz.fixSet) await Promise.all(read.map(async (x, k) => {
      const r = res[k];
      if (r.one && r.ok) return;
      const m = r.many ? r.many.filter((f) => f.s.id === rz.fixSet) : [];
      if (m.length === 1) { res[k] = { one: { c: m[0].c, setId: rz.fixSet }, ok: true }; return; }
      if (!x.numero) return;
      const c = await findInSet(rz.fixSet, String(x.numero)).catch(() => null);
      if (c && readMatches(x, c, rz.fixSet, [])) res[k] = { one: { c, setId: rz.fixSet }, ok: true };
    }));
    const someOk = res.some((r) => r.one && r.ok);
    for (let k = 0; k < read.length; k++) {
      const r = res[k], x = read[k], lang = x.lingua === 'en' ? 'en' : 'it', pos = album ? x.tasca : 0;
      if (!album && read.length > 1 && someOk && !(r.one && r.ok) && !hasNumber(x)) continue;
      if (r.one && r.ok && inPile.has(r.one.setId + '|' + normNum(r.one.c.n))) cam.blocks.push({ dup: { c: r.one.c, setId: r.one.setId, variant: rev === 'holo' ? 'holo' : rev ? 'reverse' : 'normal' }, lang, rev, pos });
      else if (r.one && r.ok) { const a = await bulkAdd(r.one.c, r.one.setId, { quiet: true, rev, lang }); added.push(a); inPile.add(r.one.setId + '|' + normNum(r.one.c.n)); }
      else cam.blocks.push({ read: readLabel(x), unsure: !x.sicura, lang, rev, pos, many: r.many, none: r.none, q: readQueries(x)[0] || '' });
    }
    if (added.length) cam.lastAdded = added;
    if (added.length && navigator.vibrate) navigator.vibrate(30);
    cam.reveal = added.length > 0 || cam.blocks.length > 0;
  } catch (e) {
    if (e.message !== 'login' && isNetError(e)) {
      sent = false;
      if (!opts.queued) enqueuePhoto(b64, rev);
    } else {
      if (e.message !== 'login') reportError('Foto: ' + e.message, e.stack, cam.fonte);
      toast(e.message === 'login' ? 'Per leggere le foto serve l\'accesso (Altro → Collezione online).' : 'Non sono riuscito a leggere la foto: riprova.');
    }
  } finally {
    cam.pending--;
    if (screen === 'add') renderPhoto();
    if (cam.reveal && screen === 'add') {
      cam.reveal = false;
      const el = $('ph-last').firstElementChild || $('ph-res').firstElementChild;
      if (el) { const r = el.getBoundingClientRect(), nav = $('nav').getBoundingClientRect().top; if (r.bottom > nav - 8) window.scrollBy({ top: Math.min(r.bottom - nav + 16, r.top - 70), behavior: 'smooth' }); }
    }
    renderScanStats();
  }
  if (sent && !opts.queued && cam.queue.length) setTimeout(runPhQueue, 500);
  return sent;
}
/* Pagina dell'album 3×3: la foto si taglia in 9 tasche, ognuna inviata a buona risoluzione
   (Claude rimpicciolisce ogni immagine sopra ~1.500 px: con 9 carte in una foto sola i numeri diventano illeggibili).
   rect = la pagina dentro la foto, in frazioni (0–1). Ogni tasca prende un margine del 6% per gli spostamenti. */
function albumCrops(src, w, h, rect) {
  // Margini: 8% ai lati e sopra, 18% sotto (il numero è in fondo alla carta: la riga in basso è quella che si perde di più).
  const out = [], px = 0.08, pt = 0.08, pb = 0.18;
  const cw = (rect.w * w) / 3, ch = (rect.h * h) / 3;
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const x0 = Math.max(0, rect.x * w + (c - px) * cw), x1 = Math.min(w, rect.x * w + (c + 1 + px) * cw);
    const y0 = Math.max(0, rect.y * h + (r - pt) * ch), y1 = Math.min(h, rect.y * h + (r + 1 + pb) * ch);
    const x = x0, y = y0, ww = Math.max(1, x1 - x0), hh = Math.max(1, y1 - y0);
    const k = Math.min(1, 1100 / Math.max(ww, hh));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(ww * k)); cv.height = Math.max(1, Math.round(hh * k));
    cv.getContext('2d').drawImage(src, x, y, ww, hh, 0, 0, cv.width, cv.height);
    out.push(cv.toDataURL('image/jpeg', 0.85).split(',')[1]);
  }
  return out;
}
/* Dove sta la griglia disegnata sull'inquadratura, in frazioni del video (il video è mostrato «a riempimento»). */
function gridInVideo(el) {
  const v = $('ph-video'), g = (el || $('ph-grid')).getBoundingClientRect(), b = $('ph-cam').getBoundingClientRect();
  const vw = v.videoWidth, vh = v.videoHeight, k = Math.max(b.width / vw, b.height / vh);
  const ox = (b.width - vw * k) / 2, oy = (b.height - vh * k) / 2;
  const fx = (g.left - b.left - ox) / k / vw, fy = (g.top - b.top - oy) / k / vh;
  return { x: fx, y: fy, w: g.width / k / vw, h: g.height / k / vh };
}
/* La foto a piena risoluzione della fotocamera (molto più nitida del video), se il telefono la dà nello stesso verso;
   il video corrisponde alla parte centrale della foto con le sue stesse proporzioni. */
async function fullPhoto(v) {
  try {
    if (typeof ImageCapture === 'undefined' || !cam.stream) return null;
    const ic = new ImageCapture(cam.stream.getVideoTracks()[0]);
    const take = ic.takePhoto({ fillLightMode: 'off' }).catch(() => ic.takePhoto());
    const blob = await Promise.race([take, new Promise((r) => setTimeout(() => r(null), 5000))]);
    if (!blob) return null;
    const bmp = await createImageBitmap(blob);
    if ((bmp.width > bmp.height) !== (v.videoWidth > v.videoHeight) || bmp.width <= v.videoWidth) { bmp.close && bmp.close(); return null; }
    return bmp;
  } catch (e) { return null; }
}
async function shootAlbum(opts = {}) {
  const v = $('ph-video');
  const g = gridInVideo();
  const cv = $('ph-cam'); cv.classList.remove('flashed'); void cv.offsetWidth; cv.classList.add('flashed');
  cam.pending++; renderPhoto();
  let crops, src, rect;
  try {
    const bmp = await fullPhoto(v);
    if (bmp) {
      // Il video è il centro della foto con le proporzioni del video: si riportano lì le frazioni della griglia.
      const ar = v.videoWidth / v.videoHeight;
      let W = bmp.width, H = bmp.height, X = 0, Y = 0;
      if (W / H > ar) { W = H * ar; X = (bmp.width - W) / 2; } else { H = W / ar; Y = (bmp.height - H) / 2; }
      rect = { x: (X + g.x * W) / bmp.width, y: (Y + g.y * H) / bmp.height, w: (g.w * W) / bmp.width, h: (g.h * H) / bmp.height };
      src = bmp;
      cam.fonte = `foto ${bmp.width}x${bmp.height}, video ${v.videoWidth}x${v.videoHeight}`;
    } else { src = snapVideo(v); rect = g; cam.fonte = `video ${v.videoWidth}x${v.videoHeight}`; }
    crops = albumCrops(src, src.width, src.height, rect);
  } finally { cam.pending--; }
  // La foto intera resta in memoria fino alla fine della lettura: serve alla seconda lettura dei numeri.
  return shoot(crops, zoomAlbum(src, rect), opts).finally(() => { if (src.close) src.close(); });
}
function shootNow(opts = {}) {
  const v = $('ph-video');
  if (!cam.stream || !v.videoWidth) { if (!opts.auto) $('ph-file').click(); return; }
  if (cam.mode === 'album') return shootAlbum(opts);
  const g = gridInVideo($('ph-cam'));
  const x = Math.max(0, g.x) * v.videoWidth, y = Math.max(0, g.y) * v.videoHeight;
  const w = Math.min(1, g.x + g.w) * v.videoWidth - x, h = Math.min(1, g.y + g.h) * v.videoHeight - y;
  // La parte visibile a piena risoluzione resta per la seconda lettura; a Claude va una copia da 2400 px.
  const c2 = document.createElement('canvas');
  c2.width = Math.round(w); c2.height = Math.round(h);
  c2.getContext('2d').drawImage(v, x, y, w, h, 0, 0, c2.width, c2.height);
  const b64 = toJpeg(c2, c2.width, c2.height);
  cam.fonte = `inquadratura ${Math.round(w)}x${Math.round(h)} di ${v.videoWidth}x${v.videoHeight}`;
  const cv = $('ph-cam'); cv.classList.remove('flashed'); void cv.offsetWidth; cv.classList.add('flashed');
  return shoot(b64, zoomFree(c2), opts);
}
async function shootFile(f) {
  if (!f) return;
  try {
    const bmp = await createImageBitmap(f);
    // Pagina dell'album dalla galleria: la pagina riempie la foto (si lascia solo un bordino del 2%).
    const rect = { x: 0.02, y: 0.02, w: 0.96, h: 0.96 };
    const b64 = cam.mode === 'album' ? albumCrops(bmp, bmp.width, bmp.height, rect) : toJpeg(bmp, bmp.width, bmp.height);
    cam.fonte = `galleria ${bmp.width}x${bmp.height}`;
    await shoot(b64, cam.mode === 'album' ? zoomAlbum(bmp, rect) : zoomFree(bmp));
    bmp.close && bmp.close();
  } catch (e) { toast('Non riesco ad aprire questa foto.'); }
}
function bindPhoto() {
  loadPhQueue();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') runPhQueue(); });
  const box = $('add-photo');
  box.addEventListener('change', (e) => { if (e.target.id === 'ph-file') { shootFile(e.target.files[0]); e.target.value = ''; } });
  box.addEventListener('click', async (e) => {
    const p = e.target.closest('[data-bpick]'), u = e.target.closest('[data-phundo]');
    const fix = e.target.closest('[data-blkfix]'), drop = e.target.closest('[data-blkdrop]'), again = e.target.closest('[data-blkagain]');
    const pm = e.target.closest('[data-pm]');
    if (pm) { cam.mode = pm.dataset.pm; setPref('phMode', cam.mode); renderPhoto(); return; }
    if (again) {
      const b = cam.blocks[Number(again.dataset.blkagain)];
      if (!b) return;
      const a = await bulkAdd(b.dup.c, b.dup.setId, { quiet: true, rev: b.rev, lang: b.lang });
      cam.blocks.splice(cam.blocks.indexOf(b), 1);
      cam.lastAdded = [a];
      renderPhoto();
      return;
    }
    if (e.target.closest('#ph-dropall')) { cam.blocks = []; renderPhoto(); return; }
    if (p) {
      const k = Number(p.dataset.blk), b = cam.blocks[k];
      if (!b) return;
      try {
        const c = (await findInSet(p.dataset.bpick, p.dataset.bnum)) || { id: p.dataset.bid, n: p.dataset.bnum, name: p.querySelector('b').textContent, img: '' };
        const a = await bulkAdd(c, p.dataset.bpick, { quiet: true, rev: b.rev, lang: b.lang });
        cam.blocks.splice(cam.blocks.indexOf(b), 1);
        cam.lastAdded = [a];
        renderPhoto();
      } catch (err) { toast('Serve la connessione.'); }
      return;
    }
    if (u) {
      const id = u.dataset.phundo;
      undoBulkItem(id);
      cam.lastAdded = cam.lastAdded.filter((a) => a.item.id !== id);
      toast('Carta tolta.');
      renderPhoto();
      return;
    }
    if (fix) {
      const b = cam.blocks[Number(fix.dataset.blkfix)];
      cam.blocks.splice(Number(fix.dataset.blkfix), 1);
      cardMode = 'bulk'; setPref('cardMode', cardMode);
      renderAdd();
      $('bz-in').value = b ? b.q : '';
      setTimeout(() => $('bz-in').focus(), 60);
      return;
    }
    if (drop) { cam.blocks.splice(Number(drop.dataset.blkdrop), 1); renderPhoto(); return; }
    const id = e.target.closest('button') && e.target.closest('button').id;
    if (id === 'ph-shot' || (e.target.closest('#ph-cam') && cam.stream)) shootNow();
    else if (id === 'ph-rev') { rz.rev = !rz.rev; if (rz.rev) rz.holo = false; renderPhoto(); }
    else if (id === 'ph-holo') { rz.holo = !rz.holo; if (rz.holo) rz.rev = false; renderPhoto(); }
    else if (id === 'ph-auto') {
      auto.on = !auto.on; setPref('phAuto', auto.on); auto.last = null; auto.empty = [];
      toast(auto.on ? 'Scatto automatico: tieni ferma la carta un secondo e scatta da solo.' : 'Scatto automatico spento.');
      renderPhoto();
    }
    else if (id === 'ph-end') openBulkSummary();
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { if (photoActive()) camStart(); } else camStop(); });
}

/* ================= SIGILLATI =================
   Una scheda per acquisto. Stesso prodotto, stesso negozio e stesso prezzo: sale la quantità.
   Valore: quello scritto a mano; se manca conta il prezzo pagato. */
let colKind = pref('colKind', 'cards');
let sF = { type: '', set: '', lang: '', place: '', shop: '', sort: 'recent' };
const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const dateIt = (s) => { if (!s) return ''; const [y, m, d] = s.split('-'); return `${d}/${m}/${y}`; };
/* Valore di un sigillato: il prezzo di tendenza di Cardmarket del prodotto collegato, poi i negozi collegati (solo se disponibile:
   il prezzo di un esaurito è il vecchio listino), poi quello scritto a mano, poi il prezzo pagato. Lo stesso ordine nella funzione notturna. */
function sealedSrc(it) { return cmValue(it) != null ? 'cm' : shopValue(it) != null ? 'shop' : it.value != null ? 'manual' : it.paid != null ? 'paid' : null; }
function sealedUnit(it) {
  const c = cmValue(it); if (c != null) return c;
  const s = shopValue(it); return s != null ? s : it.value != null ? it.value : it.paid != null ? it.paid : null;
}
/* Guadagno rispetto al prezzo pagato (a pezzo), se il valore non è il prezzo pagato stesso. */
function sealedGain(it) {
  const u = sealedUnit(it), src = sealedSrc(it);
  if (u == null || it.paid == null || src === 'paid') return null;
  const diff = u - it.paid;
  return { diff, pct: it.paid ? Math.round((diff / it.paid) * 100) : null };
}
function sealedValue(it) { const u = sealedUnit(it); return u == null ? null : u * (it.qty || 1); }
function sealedName(type, setId) {
  const s = setId ? setInfo(setId) : null;
  return [SEALED_LABEL[type] || 'Sigillato', s ? s.name : ''].filter(Boolean).join(' · ');
}
function parseMoney(raw) {
  const t = String(raw || '').trim().replace(/[€\s]/g, '').replace(',', '.');
  if (t === '') return null;
  const v = Number(t);
  return isNaN(v) || v < 0 ? NaN : Math.round(v * 100) / 100;
}
const moneyInput = (v) => (v != null ? String(v).replace('.', ',') : '');
/* Immagine di un sigillato, in quest'ordine: la vostra foto, la foto del negozio collegato,
   il logo dell'espansione (italiano, se no inglese), il suo simbolo. Se manca tutto, solo il tipo. */
function sealedPic(it) {
  if (it.photo) return { src: it.photo, kind: 'photo' };
  for (const l of it.links || []) { const p = shopByKey.get(l.shop + ':' + l.pid); if (p && p.image) return { src: thumb(p.image), kind: 'shop' }; }
  const s = it.setId ? setInfo(it.setId) : null;
  if (s && s.logo) return { src: asset(s.logo), kind: 'logo' };
  if (s && s.symbol) return { src: asset(s.symbol), kind: 'symbol' };
  return null;
}
function sealedLogo(it, cls) {
  const p = sealedPic(it);
  if (p && (p.kind === 'photo' || p.kind === 'shop')) return `<div class="${cls} sealed-box sealed-photo"><img src="${esc(p.src)}" alt="" loading="lazy"></div>`;
  return `<div class="${cls} sealed-box">${p ? `<img class="${p.kind}" src="${esc(p.src)}" alt="" loading="lazy" data-fb="1">` : ''}<span class="sealed-type">${esc(SEALED_LABEL[it.type] || 'Sigillato')}</span></div>`;
}
/* Foto del prodotto: rimpicciolita (lato lungo 480 px, JPEG) perché pesi poco e si sincronizzi. */
function photoFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      const k = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('foto non leggibile')); };
    img.src = url;
  });
}
/* Nome di un sigillato quando cambiano tipo o espansione: si sostituisce la parte vecchia con la nuova
   e si lascia il resto («Mewtwo statuina · 30° Anniversario» → «Mewtwo statuina · Fuoco Bianco»). */
function typeWords(type) {
  const l = SEALED_LABEL[type] || '';
  return [...new Set([l, l.split(/ \/ | o /)[0]].filter(Boolean))];
}
function swapSealedName(name, oldType, oldSet, newType, newSet) {
  const n = String(name || '').trim();
  if (!n || n === sealedName(oldType, oldSet)) return sealedName(newType, newSet);
  let out = n;
  if (oldType !== newType && newType) {
    const w = typeWords(oldType).find((x) => out.includes(x));
    if (w) out = out.replace(w, SEALED_LABEL[newType]);
  }
  if (oldSet !== newSet) {
    const a = oldSet ? (setInfo(oldSet) || {}).name : '', b = newSet ? (setInfo(newSet) || {}).name : '';
    if (a && out.includes(a)) out = b ? out.replace(a, b) : out.replace(' · ' + a, '').replace(a, '').trim();
    else if (b && !out.includes(b)) out = `${out} · ${b}`;
  }
  return out.trim() || sealedName(newType, newSet);
}
function sealedTileHtml(it) {
  const v = sealedValue(it);
  return `<button class="tile" data-item="${esc(it.id)}">
    ${sealedLogo(it, 'img')}
    ${(it.qty || 1) > 1 ? `<span class="qty">×${it.qty}</span>` : ''}
    ${it.lang !== 'it' ? `<span class="flag">${LANG_SHORT[it.lang]}</span>` : ''}
    <div class="cap"><b>${esc(it.name)}</b><span>${esc(SEALED_LABEL[it.type] || '')}</span><span>${v != null ? money(v) + (sealedSrc(it) === 'paid' ? ' <i class="paidmark">pagato</i>' : '') : '&nbsp;'}${(() => { const g = sealedGain(it); return g && g.pct != null && g.pct !== 0 ? ` <i class="pvmark ${g.pct > 0 ? 'up' : 'down'}">${g.pct > 0 ? '+' : ''}${g.pct}%</i>` : ''; })()}</span></div>
  </button>`;
}
function sealedList() {
  const words = $('col-q').value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const list = sealedAll().filter((it) => {
    if (sF.type && it.type !== sF.type) return false;
    if (sF.set && (it.setId || '-') !== sF.set) return false;
    if (sF.lang && it.lang !== sF.lang) return false;
    if (sF.place && (it.place || '-') !== sF.place) return false;
    if (sF.shop && (it.shop || '-') !== sF.shop) return false;
    const hay = `${it.name} ${SEALED_LABEL[it.type] || ''} ${it.setId ? setNameOf(it) : ''} ${it.shop || ''} ${it.place || ''} ${LANGS[it.lang]} ${it.notes || ''}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  if (sF.sort === 'value') list.sort((a, b) => (sealedValue(b) || 0) - (sealedValue(a) || 0));
  else if (sF.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, 'it'));
  else if (sF.sort === 'date') list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  else list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
  return list;
}
function renderSealedList() {
  const list = sealedList();
  $('col-grid').classList.remove('list');
  $('screen-collection').classList.remove('vetrina');
  $('col-view').hidden = true;
  $('col-grid').innerHTML = list.map(sealedTileHtml).join('');
  $('col-more').innerHTML = '';
  if (colObserver) colObserver.disconnect();
  const empty = $('col-empty');
  const q = $('col-q').value.trim();
  empty.hidden = list.length > 0;
  empty.innerHTML = !sealedAll().length
    ? '<b>Nessun sigillato, per ora</b>'
    : q ? `<b>Nessun sigillato corrisponde a «${esc(q)}»</b>` : '<b>Nessun sigillato con questi filtri</b>';
  const act = [];
  if (sF.type) act.push(['type', SEALED_LABEL[sF.type]]);
  if (sF.set) act.push(['set', sF.set === '-' ? 'Nessuna espansione' : (setInfo(sF.set) || {}).name || sF.set]);
  if (sF.lang) act.push(['lang', LANGS[sF.lang]]);
  if (sF.place) act.push(['place', sF.place === '-' ? 'Senza posizione' : sF.place]);
  if (sF.shop) act.push(['shop', sF.shop === '-' ? 'Senza negozio' : sF.shop]);
  $('col-active').innerHTML = act.map(([k, l]) => `<button class="chip" data-rm="${k}">${esc(l)} ×</button>`).join('');
  $('col-filters-n').hidden = !act.length;
  $('col-filters-n').textContent = act.length;
}
function openSealedFilters() {
  const all = sealedAll();
  const uniq = (f) => [...new Set(all.map(f).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'it'));
  const chipRow = (key, values, labels) => `<div class="chips">${values.map((v, i) => `<button class="chip${sF[key] === v ? ' on' : ''}" data-f="${key}" data-v="${esc(v)}">${esc(labels ? labels[i] : v)}</button>`).join('')}</div>`;
  const types = SEALED_TYPES.filter(([k]) => all.some((i) => i.type === k));
  const sets = [...new Set(all.map((i) => i.setId || '-'))];
  const places = uniq((i) => i.place), shops = uniq((i) => i.shop);
  const L = openLayer('', { onClose: () => renderCollection() });
  const draw = () => {
    L.sheet.innerHTML = `${sheetHead('Filtri dei sigillati')}
      <div class="field"><label>Ordina per</label>${chipRow('sort', ['recent', 'value', 'date', 'name'], ['Ultimi aggiunti', 'Valore', 'Data d\'acquisto', 'Nome'])}</div>
      ${types.length ? `<div class="field"><label>Tipo</label>${chipRow('type', types.map((t) => t[0]), types.map((t) => t[1]))}</div>` : ''}
      <div class="field"><label>Lingua</label>${chipRow('lang', ['it', 'en', 'ja'], ['Italiano', 'Inglese', 'Giapponese'])}</div>
      <div class="field"><label for="sf-set">Espansione</label><select id="sf-set"><option value="">Tutte</option>${sets.map((id) => `<option value="${esc(id)}"${sF.set === id ? ' selected' : ''}>${esc(id === '-' ? 'Nessuna / più espansioni' : (setInfo(id) || {}).name || id)}</option>`).join('')}</select></div>
      <div class="field"><label>Posizione</label>${chipRow('place', [...places, '-'], [...places, 'Senza posizione'])}</div>
      ${shops.length ? `<div class="field"><label>Negozio</label>${chipRow('shop', [...shops, '-'], [...shops, 'Senza negozio'])}</div>` : ''}
      <div class="sheet-actions"><button class="btn ghost" id="sf-reset">Azzera i filtri</button><button class="btn primary" data-close>Mostra</button></div>`;
  };
  draw();
  L.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('[data-f]');
    if (b) { const k = b.dataset.f, v = b.dataset.v; sF[k] = k === 'sort' ? v : (sF[k] === v ? '' : v); draw(); }
    else if (e.target.id === 'sf-reset') { sF = { type: '', set: '', lang: '', place: '', shop: '', sort: sF.sort }; draw(); }
  });
  L.sheet.addEventListener('change', (e) => { if (e.target.id === 'sf-set') sF.set = e.target.value; });
}
/* Scelta dell'espansione per un sigillato, con «Nessuna / più espansioni». */
async function pickSealedSet(lang, onPick) {
  const group = groupOf(lang);
  const L = openLayer(`${sheetHead('Espansione del prodotto')}<button class="btn ghost wide" id="ps-none" style="margin:0 0 10px">Nessuna / più espansioni</button><div class="searchbar"><input id="ps-q" type="search" placeholder="Cerca un'espansione" autocomplete="off"></div><div class="list" id="ps-list"><p class="loading">Carico…</p></div>`, { full: true });
  try { await loadIndex(group); } catch (e) { L.sheet.querySelector('#ps-list').innerHTML = '<p class="empty">Serve la connessione.</p>'; return; }
  const draw = () => { L.sheet.querySelector('#ps-list').innerHTML = allSetsHtml(group, L.sheet.querySelector('#ps-q').value); };
  draw();
  L.sheet.querySelector('#ps-q').addEventListener('input', debounce(draw, 150));
  L.sheet.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-set]');
    if (!b && e.target.id !== 'ps-none') return;
    await closeLayer();
    onPick(b ? b.dataset.set : '');
  });
}
/* Modulo di inserimento in Aggiungi → Sigillati. */
let addKind = 'cards';
const sd = { type: '', setId: '', lang: pref('sealedLang', 'it'), name: '', nameTouched: false, qty: 1, paid: '', shop: pref('sealedShop', ''), date: '', place: pref('sealedPlace', ''), notes: '' };
function renderAddKind() {
  document.querySelectorAll('#add-kind button').forEach((b) => b.classList.toggle('on', b.dataset.k === addKind));
  const sealed = addKind === 'sealed';
  const bulk = !sealed && cardMode === 'bulk', photo = !sealed && cardMode === 'photo';
  $('add-opts').classList.toggle('kind-off', sealed);
  $('card-mode').classList.toggle('kind-off', sealed);
  for (const id of ['add-step-set', 'add-step-num', 'add-session']) $(id).classList.toggle('kind-off', sealed || bulk || photo);
  $('add-bulk').hidden = !bulk;
  $('add-photo').hidden = !photo;
  if (!photo) camStop();
  document.querySelectorAll('#card-mode button').forEach((b) => b.classList.toggle('on', b.dataset.m === cardMode));
  $('add-sealed').hidden = !sealed;
  if (sealed) renderSealedForm();
}
function renderSealedForm() {
  if (!sd.date) sd.date = localDate();
  if (sd.place && !state.places.includes(sd.place)) sd.place = '';
  if (!sd.nameTouched) sd.name = sd.type ? sealedName(sd.type, sd.setId) : '';
  const s = sd.setId ? setInfo(sd.setId) : null;
  const shops = [...new Set(sealedAll().map((i) => i.shop).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'it'));
  const moreSum = [sd.shop.trim(), sd.place, sd.notes.trim() ? 'note' : ''].filter(Boolean).join(' · ');
  $('add-sealed').innerHTML = `
    <div class="field"><label>Tipo</label><div class="chips">${SEALED_TYPES.map(([k, t]) => `<button class="chip${sd.type === k ? ' on' : ''}" data-stype="${k}">${t}</button>`).join('')}</div></div>
    <div class="field"><label>Lingua</label><div class="chips">${['it', 'en', 'ja'].map((l) => `<button class="chip${sd.lang === l ? ' on' : ''}" data-slang="${l}">${LANGS[l]}</button>`).join('')}</div></div>
    <div class="field"><label>Espansione</label><button class="add-set pick" id="sd-set">${s && s.logo ? `<img src="${esc(asset(s.logo))}" alt="">` : ''}<span class="t"><b>${s ? setTitle(s) : esc(sd.setId === '' && sd.setChosen ? 'Nessuna / più espansioni' : 'Scegli l\'espansione')}</b>${s ? `<span>${setJaLine(s)}${esc(s.serieName || '')}</span>` : ''}</span><b class="chg">Cambia</b></button></div>
    <div class="field"><label for="sd-name">Nome</label><input id="sd-name" type="text" value="${esc(sd.name)}" placeholder="Si compone da solo: tipo · espansione"></div>
    <div class="row2">
      <div class="field"><label>Quantità</label><div class="stepper"><button class="mini-btn" data-sqty="-1" aria-label="Uno in meno">−</button><b>${sd.qty}</b><button class="mini-btn" data-sqty="1" aria-label="Uno in più">+</button></div></div>
      <div class="field"><label for="sd-date">Data d'acquisto</label><input id="sd-date" type="date" value="${esc(sd.date)}"></div>
    </div>
    <div class="field"><label for="sd-paid">Prezzo (a pezzo, €)</label><input id="sd-paid" type="text" inputmode="decimal" value="${esc(sd.paid)}" placeholder="Es. 49,90"></div>
    ${sd.more ? `<div class="more-box">
      <div class="field"><label for="sd-shop">Negozio</label><input id="sd-shop" type="text" list="sd-shops" value="${esc(sd.shop)}" placeholder="Es. Pandaroni"><datalist id="sd-shops">${shops.map((x) => `<option value="${esc(x)}">`).join('')}</datalist></div>
      <div class="field"><label for="sd-place">Posizione</label><select id="sd-place">${placeOptions(sd.place)}</select></div>
      <div class="field"><label for="sd-notes">Note</label><textarea id="sd-notes" placeholder="Facoltative">${esc(sd.notes)}</textarea></div>
      <button class="btn ghost wide" id="sd-more">− Chiudi negozio, posizione e note</button>
    </div>` : `<button class="btn ghost wide more-btn" id="sd-more"><b>+</b> Negozio, posizione e note${moreSum ? `<span>${esc(moreSum)}</span>` : ''}</button>`}
    <button class="btn primary wide" id="sd-save">Aggiungi</button>`;
  if (sd.more) bindPlaceSelect($('sd-place'), (v) => { sd.place = v; setPref('sealedPlace', v); });
}
function saveSealed() {
  if (!sd.type) return toast('Scegli il tipo di prodotto.');
  const paid = parseMoney(sd.paid);
  if (Number.isNaN(paid)) return toast('Scrivi un prezzo, per esempio 49,90.');
  const name = (sd.name || '').trim() || sealedName(sd.type, sd.setId);
  const shop = (sd.shop || '').trim().replace(/\s+/g, ' ');
  const key = (i) => [i.type, i.setId || '', i.lang, i.name, i.shop || '', i.paid == null ? '' : i.paid, i.place || ''].join('|');
  const now = Date.now();
  const draft = { type: sd.type, setId: sd.setId || '', lang: sd.lang, name, shop, paid, place: sd.place || '' };
  const ex = sealedAll().find((i) => key(i) === key(draft));
  let it;
  if (ex) { ex.qty = (ex.qty || 1) + sd.qty; ex.updatedAt = now; it = ex; }
  else {
    it = { id: uid(), kind: 'sealed', ...draft, qty: sd.qty, value: null, valueAt: 0, date: sd.date || localDate(), notes: (sd.notes || '').trim(), list: '', addedAt: now, updatedAt: now };
    state.items.unshift(it);
    if (shopProds) autoLink(it); else loadShops().then(() => { if (autoLink(it)) { saveState(); renderCurrent(); } });
  }
  saveState();
  setPref('sealedShop', shop);
  const added = sd.qty;
  toast(`${ex ? 'Quantità aumentata' : 'Aggiunto'}: ${name}${added > 1 ? ' ×' + added : ''}.`, { label: 'Annulla', run: () => {
    if (ex) { ex.qty = Math.max(1, ex.qty - added); ex.updatedAt = Date.now(); }
    else { const p = state.items.indexOf(it); if (p >= 0) state.items.splice(p, 1); }
    saveState(); renderCurrent();
  } });
  sd.qty = 1; sd.notes = '';
  renderSealedForm();
  renderTotals();
}
function bindSealedAdd() {
  $('add-kind').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b) { addKind = b.dataset.k; renderAddKind(); if (addKind === 'cards') renderAdd(); } });
  const box = $('add-sealed');
  box.addEventListener('click', (e) => {
    const t = e.target.closest('[data-stype]'), l = e.target.closest('[data-slang]'), q = e.target.closest('[data-sqty]');
    if (t) { if (sd.nameTouched) sd.name = swapSealedName(sd.name, sd.type, sd.setId, t.dataset.stype, sd.setId); sd.type = t.dataset.stype; renderSealedForm(); }
    else if (l) { if (groupOf(l.dataset.slang) !== groupOf(sd.lang)) { sd.setId = ''; sd.setChosen = false; } sd.lang = l.dataset.slang; setPref('sealedLang', sd.lang); renderSealedForm(); }
    else if (q) { sd.qty = Math.max(1, sd.qty + Number(q.dataset.sqty)); renderSealedForm(); }
    else if (e.target.closest('#sd-set')) pickSealedSet(sd.lang, (id) => { if (sd.nameTouched) sd.name = swapSealedName(sd.name, sd.type, sd.setId, sd.type, id); sd.setId = id; sd.setChosen = true; renderSealedForm(); });
    else if (e.target.closest('#sd-more')) { sd.more = !sd.more; renderSealedForm(); if (sd.more) $('sd-shop').focus(); }
    else if (e.target.id === 'sd-save') saveSealed();
  });
  box.addEventListener('input', (e) => {
    const id = e.target.id;
    if (id === 'sd-name') { sd.name = e.target.value; sd.nameTouched = e.target.value.trim() !== ''; }
    if (id === 'sd-paid') sd.paid = e.target.value;
    if (id === 'sd-shop') sd.shop = e.target.value;
    if (id === 'sd-date') sd.date = e.target.value;
    if (id === 'sd-notes') sd.notes = e.target.value;
  });
}
/* Scheda di un sigillato. */
function openSealed(it) {
  if (autoLink(it)) saveState();
  const L = openLayer('', { onClose: () => renderCurrent() });
  const touch = () => { it.updatedAt = Date.now(); saveState(); };
  const draw = () => {
    if (!state.items.includes(it)) return;
    const s = it.setId ? setInfo(it.setId) : null;
    const unit = sealedUnit(it);
    const pv = paidVsToday(it);
    const g = sealedGain(it), src = sealedSrc(it);
    const gain = g ? g.diff * (it.qty || 1) : null, pct = g ? g.pct : null;
    const pvHtml = pv ? `<div class="pv ${pv.diff == null ? '' : pv.diff < 0 ? 'cheaper' : pv.diff > 0 ? 'dearer' : ''}">
        <div class="pv-row"><span>Pagato</span><b>${it.paid != null ? money(it.paid) : '—'}</b></div>
        <div class="pv-row"><span>Oggi da ${esc(SHOP_NAMES[pv.best.shop] || pv.best.shop)}${pv.best.available ? '' : ' (esaurito)'}</span><b>${money(pv.today)}</b></div>
        <p>${!pv.best.available ? 'Ora è esaurito: questo è il suo ultimo prezzo di listino.'
          : pv.diff == null ? 'Scrivi il prezzo pagato per vedere se conviene ricomprarlo.'
          : pv.diff < -0.009 ? `Costa ${money(-pv.diff)} meno di quanto l'avete pagato (${pv.pct}%): ${pv.best.available ? 'potete comprarne altri a meno.' : 'ma ora è esaurito.'}`
          : pv.diff > 0.009 ? `È salito di ${money(pv.diff)} (+${pv.pct}%) da quando l'avete comprato.`
          : 'Costa come l\'avete pagato.'}</p></div>` : '';
    L.sheet.innerHTML = `${sheetHead(it.name, 'sealed')}
      <div class="big-card">
        ${sealedLogo(it, 'cimg')}
        <div class="t">
          <b>${esc(it.name)}</b>
          <div class="m">${esc(SEALED_LABEL[it.type] || '')} · ${esc(LANGS[it.lang])}</div>
          <div class="m">${esc(s ? s.name : 'Nessuna / più espansioni')}</div>
          <div class="m" style="margin-top:8px">Valore${(it.qty || 1) > 1 ? ' a pezzo' : ''}<br><span class="price">${money(unit)}</span>${src === 'cm' ? '<br>da Cardmarket (prezzo di tendenza)' : src === 'shop' ? '<br>dai negozi collegati' : src === 'paid' ? '<br><span class="paidmark">è il prezzo pagato: collegatelo a Cardmarket o scrivete il valore</span>' : it.valueAt ? `<br>aggiornato il ${new Date(it.valueAt).toLocaleDateString('it-IT')}` : ''}</div>
          ${gain != null ? `<div class="m gain ${gain >= 0 ? 'up' : 'down'}">${gain >= 0 ? '+' : '−'}${money(Math.abs(gain))}${pct != null ? ` (${pct >= 0 ? '+' : ''}${pct}%)` : ''}</div>` : ''}
        </div>
      </div>
      <div class="photo-btns"><button class="btn ghost small" id="so-photo">${it.photo ? 'Cambia foto' : 'Foto del prodotto'}</button>${it.photo ? '<button class="btn ghost small" id="so-nophoto">Togli foto</button>' : ''}<input type="file" id="so-file" accept="image/*" hidden></div>
      ${cmHtml(it)}
      ${pvHtml}
      <div class="field"><label>Tipo</label><div class="chips">${SEALED_TYPES.map(([k, t]) => `<button class="chip${it.type === k ? ' on' : ''}" data-stype="${k}">${t}</button>`).join('')}</div></div>
      <div class="field"><label>Lingua</label><div class="chips">${['it', 'en', 'ja'].map((l) => `<button class="chip${it.lang === l ? ' on' : ''}" data-slang="${l}">${LANGS[l]}</button>`).join('')}</div></div>
      <div class="field"><label>Espansione</label><button class="add-set pick" id="so-set">${s && s.logo ? `<img src="${esc(asset(s.logo))}" alt="">` : ''}<span class="t"><b>${s ? setTitle(s) : 'Nessuna / più espansioni'}</b>${s && s.nameJa ? `<span>${setJaLine(s)}${esc(s.serieName || '')}</span>` : ''}</span><b class="chg">Cambia</b></button></div>
      <div class="field"><label for="so-name">Nome</label><input id="so-name" type="text" value="${esc(it.name)}"></div>
      <div class="field"><label>Quantità</label><div class="stepper"><button class="mini-btn" data-sqty="-1" aria-label="Uno in meno">−</button><b>${it.qty || 1}</b><button class="mini-btn" data-sqty="1" aria-label="Uno in più">+</button></div></div>
      <div class="row2">
        <div class="field"><label for="so-paid">Prezzo (a pezzo, €)</label><input id="so-paid" type="text" inputmode="decimal" value="${esc(moneyInput(it.paid))}" placeholder="Facoltativo"></div>
        <div class="field"><label for="so-value">Valore attuale (a pezzo, €)</label><input id="so-value" type="text" inputmode="decimal" value="${esc(moneyInput(it.value))}" placeholder="Es. 65"></div>
      </div>
      <div class="row2">
        <div class="field"><label for="so-shop">Negozio</label><input id="so-shop" type="text" value="${esc(it.shop || '')}"></div>
        <div class="field"><label for="so-date">Data d'acquisto</label><input id="so-date" type="date" value="${esc(it.date || '')}"></div>
      </div>
      ${linksHtml(it)}
      <div class="field"><label for="so-place">Posizione</label><select id="so-place">${placeOptions(it.place)}</select></div>
      <div class="field"><label for="so-notes">Note</label><textarea id="so-notes" placeholder="Facoltative">${esc(it.notes || '')}</textarea></div>
      <div class="sheet-actions"><button class="btn danger" data-sdel>Elimina</button><button class="btn primary" data-close>Fatto</button></div>`;
    bindPlaceSelect(L.sheet.querySelector('#so-place'), (v) => { it.place = v; touch(); draw(); });
  };
  L.refresh = draw;
  draw();
  L.sheet.addEventListener('click', (e) => {
    const t = e.target.closest('[data-stype]'), l = e.target.closest('[data-slang]'), q = e.target.closest('[data-sqty]');
    if (t) { it.name = swapSealedName(it.name, it.type, it.setId, t.dataset.stype, it.setId); it.type = t.dataset.stype; touch(); draw(); }
    else if (l) { it.lang = l.dataset.slang; touch(); draw(); }
    else if (q) {
      const n = (it.qty || 1) + Number(q.dataset.sqty);
      if (n < 1) return removeItem(it, true);
      it.qty = n; touch(); draw();
    } else if (e.target.closest('#so-set')) pickSealedSet(it.lang, (id) => { it.name = swapSealedName(it.name, it.type, it.setId, it.type, id); it.setId = id; touch(); draw(); });
    else if (e.target.closest('#so-photo')) L.sheet.querySelector('#so-file').click();
    else if (e.target.closest('#so-nophoto')) { delete it.photo; touch(); draw(); }
    else if (e.target.closest('[data-sdel]')) removeItem(it, true);
    else if (e.target.closest('#so-cm')) {
      if (!cmProds) { toast('Il listino di Cardmarket non è ancora caricato: accedi in Altro e riprova.'); loadCm(true); return; }
      openCmPicker(it, draw);
    } else if (e.target.closest('[data-cmok]')) { setItemCm(it, cmById.get(Number(e.target.closest('[data-cmok]').dataset.cmok))); touch(); draw(); }
    else if (e.target.closest('[data-cmoff]')) { delete it.cm; delete it.cmName; touch(); draw(); }
    else if (e.target.closest('#so-link')) {
      if (!shopProds) { toast('I negozi non sono ancora caricati: accedi in Altro e riprova.'); loadShops(); return; }
      openLinkPicker(it, draw);
    } else if (e.target.closest('[data-unlink]')) {
      const k = e.target.closest('[data-unlink]').dataset.unlink;
      it.links = (it.links || []).filter((l) => l.shop + ':' + l.pid !== k); it.autoLinked = false; touch(); draw();
    }
  });
  L.sheet.addEventListener('change', (e) => {
    const id = e.target.id, v = e.target.value;
    if (id === 'so-paid' || id === 'so-value') {
      const m = parseMoney(v);
      if (Number.isNaN(m)) { toast('Scrivi un prezzo, per esempio 49,90.'); return; }
      if (id === 'so-paid') it.paid = m; else { it.value = m; it.valueAt = m == null ? 0 : Date.now(); }
      touch(); draw();
    }
    if (id === 'so-name') { it.name = v.trim() || sealedName(it.type, it.setId); touch(); draw(); }
    if (id === 'so-shop') { it.shop = v.trim().replace(/\s+/g, ' '); touch(); }
    if (id === 'so-date') { it.date = v; touch(); }
    if (id === 'so-file' && e.target.files && e.target.files[0]) {
      photoFromFile(e.target.files[0]).then((d) => { it.photo = d; touch(); draw(); }, () => toast('Non riesco a leggere questa foto.'));
    }
  });
  L.sheet.addEventListener('input', debounce((e) => { if (e.target.id === 'so-notes') { it.notes = e.target.value; touch(); } }, 400));
}

/* ================= NEGOZI =================
   I prodotti Pokémon dei negozi, letti ogni 30 minuti su DR HUB (funzione pokemon-negozi).
   «Avvisami» crea un sigillato nei Desideri con watch {shop, pid, max, back}: gli avvisi arrivano su Telegram.
   I sigillati della collezione si possono collegare ai prodotti: il valore diventa il prezzo più basso tra quelli collegati. */
const SHOP_NAMES = { pandaroni: 'Pandaroni', korekuta: 'Korekuta', funside: 'Funside', cardgameclub: 'CardGameClub', pokipair: 'PokiPair', imaginedyouth: 'Imagined Youth', zaffiro: 'Zaffiro Games', mediaworld: 'MediaWorld', feltrinelli: 'Feltrinelli' };
const SHOP_LANG = { it: 'ITA', ja: 'JAP', en: 'ENG', zh: 'CIN', ko: 'COR', de: 'GER', es: 'ESP', fr: 'FRA' };
const SHOP_KINDS = [['sealed', 'Sigillati'], ['etb', 'ETB'], ['box', 'Box'], ['pack', 'Bustine'], ['blister', 'Blister'], ['tin', 'Tin'], ['premium', 'Premium'], ['case', 'Accessori'], ['', 'Tutto']];
const SHOP_SEALED = ['box', 'etb', 'pack', 'blister', 'tin', 'premium'];
let shopProds = null, shopAt = 0, shopLoading = null, shopByKey = new Map(), shopFirst = {};
let shF = { lang: pref('shopLang', 'it'), kind: 'sealed', shop: '', avail: pref('shopAvail', false), sort: 'new', hidden: false };
/* Prodotti nascosti con «Non mi interessa»: condivisi con la collezione (impostazioni), vince l'ultima modifica per prodotto. */
const isHidden = (p) => { const h = state.hidden[shopKey(p)]; return Boolean(h && h.h); };
function setHidden(p, h) { state.hidden[shopKey(p)] = { h, at: Date.now() }; saveState(); }
let shLimit = 60;
const shopKey = (p) => p.shop + ':' + p.pid;
const normTxt = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
function thumb(url) {
  if (!url) return '';
  if (/cdn\.shopify\.com|\/cdn\/shop\//.test(url)) return url + (url.includes('?') ? '&' : '?') + 'width=240';
  return url;
}
function setShops(d, at) {
  shopProds = d; shopAt = at;
  shopByKey = new Map(d.map((p) => [shopKey(p), p]));
  shopFirst = {};
  for (const p of d) { const t = Date.parse(p.first_seen); if (!shopFirst[p.shop] || t < shopFirst[p.shop]) shopFirst[p.shop] = t; }
}
/* «Nuovo»: comparso dopo il primo controllo del negozio, negli ultimi 3 giorni. */
const isNewProd = (p) => { const t = Date.parse(p.first_seen); return t - (shopFirst[p.shop] || t) > 3600e3 && Date.now() - t < 3 * DAY; };
async function fetchShops() {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('pokemon_shop_products').select('shop,pid,title,url,image,price,available,lang,kind,preorder,first_seen').order('shop').order('pid').range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
function loadShops(force) {
  if (shopLoading) return shopLoading;
  shopLoading = (async () => {
    if (!shopProds) { const c = await idbGet('cache', 'shops'); if (c && c.data) setShops(c.data, c.at); }
    if (typeof sb !== 'undefined' && sb && cloudUser && navigator.onLine && (force || Date.now() - shopAt > 10 * 60000)) {
      try { const d = await fetchShops(); setShops(d, Date.now()); idbPut('cache', 'shops', { at: shopAt, data: d }); } catch (e) { console.warn('negozi', e); }
    }
    await loadCm(force).catch(() => {});
    if (shopProds) autoLinkAll();
    return shopProds;
  })().finally(() => { shopLoading = null; });
  return shopLoading;
}
/* Sigillati collegati da soli ai negozi: si cerca lo stesso prodotto (tipo, lingua, nome dell'espansione e del prodotto)
   con le regole di sameProduct. Solo per i sigillati mai collegati (links assente): se li scollegate tutti, restano scollegati. */
function sealedMatches(it) {
  const s = it.setId ? setInfo(it.setId) : null;
  const label = SEALED_LABEL[it.type] || '';
  const own = String(it.name || '').split('·').map((x) => x.trim()).filter((x) => x && x !== label && x !== (s && s.name)).join(' ');
  const me = { kind: it.type, lang: it.lang, title: [s ? s.name : '', own].join(' ') };
  const A = sameParts(me);
  // Serve almeno qualcosa che distingua il prodotto: parole proprie, un numero (151) o la serie.
  if (!A.dist.size && !A.ser && !A.nums) return [];
  return (shopProds || []).filter((p) => {
    if (p.kind !== me.kind || p.lang !== me.lang || isHidden(p)) return false;
    const B = sameParts(p);
    if (A.nums !== B.nums) return false;
    if (!A.dist.size) return !B.dist.size && (!A.ser || A.ser === B.ser);
    let inter = 0;
    for (const w of A.dist) if (B.dist.has(w)) inter++;
    return inter === A.dist.size && inter / Math.max(A.dist.size, B.dist.size) >= 0.5;
  });
}
function autoLink(it) {
  if (!shopProds || !isSealed(it) || it.links !== undefined) return false;
  const m = sealedMatches(it);
  if (!m.length) return false;
  it.links = m.map((p) => ({ shop: p.shop, pid: p.pid }));
  it.autoLinked = true;
  it.updatedAt = Date.now();
  return true;
}
function autoLinkAll() {
  let n = 0;
  for (const it of state.items) if (isSealed(it) && autoLink(it)) n++;
  if (n) { saveState(); renderCurrent(); }
}
/* Prezzo pagato contro il prezzo di oggi nei negozi collegati (il più basso tra i disponibili). */
function paidVsToday(it) {
  const ps = (it.links || []).map((l) => shopByKey.get(l.shop + ':' + l.pid)).filter((p) => p && p.price != null);
  const av = ps.filter((p) => p.available);
  const pool = av.length ? av : ps;
  if (!pool.length) return null;
  const best = pool.reduce((a, b) => (Number(b.price) < Number(a.price) ? b : a));
  const today = Number(best.price);
  if (it.paid == null) return { best, today, diff: null, pct: null };
  const diff = today - it.paid;
  return { best, today, diff, pct: it.paid ? Math.round((diff / it.paid) * 100) : null };
}
const watchOf = (p) => state.items.find((i) => isSealed(i) && i.list === 'wish' && i.watch && i.watch.shop === p.shop && String(i.watch.pid) === String(p.pid));
/* Il prezzo più basso tra i negozi collegati, solo tra i prodotti disponibili. */
function shopValue(it) {
  if (!it.links || !it.links.length) return null;
  const av = it.links.map((l) => shopByKey.get(l.shop + ':' + l.pid)).filter((p) => p && p.price != null && p.available);
  return av.length ? Math.min(...av.map((p) => Number(p.price))) : null;
}

/* ================= CARDMARKET =================
   Il listino dei sigillati Pokémon di Cardmarket (file pubblici), salvato ogni notte su DR HUB dalla funzione pokemon-valore
   nella tabella pokemon_cm_sealed. Un sigillato si collega a un prodotto (it.cm = idProduct, it.cmName = nome):
   il suo prezzo di tendenza diventa il valore. L'app propone il prodotto, ma lo collega solo quando confermate. */
let cmProds = null, cmAt = 0, cmLoading = null, cmById = new Map();
const cmPrice = (p) => (p ? Number(p.trend) || Number(p.avg) || Number(p.low) || null : null);
const cmCat = (p) => String(p.category || '').replace(/^Pokémon /, '').replace(/^PCG /, '');
const cmUrl = (name) => `https://www.cardmarket.com/it/Pokemon/Products/Search?searchString=${encodeURIComponent(name)}`;
function cmValue(it) { return it.cm ? cmPrice(cmById.get(Number(it.cm))) : null; }
function setCm(d, at) { cmProds = d; cmAt = at; cmById = new Map(d.map((p) => [Number(p.id_product), p])); }
async function fetchCm() {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('pokemon_cm_sealed').select('id_product,name,category,trend,low,avg').order('id_product').range(from, from + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) break;
  }
  return out;
}
/* I prezzi cambiano una volta per notte: si riscaricano al massimo ogni 6 ore. */
function loadCm(force) {
  if (cmLoading) return cmLoading;
  cmLoading = (async () => {
    if (!cmProds) { const c = await idbGet('cache', 'cm'); if (c && c.data) setCm(c.data, c.at); }
    if (typeof sb !== 'undefined' && sb && cloudUser && navigator.onLine && (force || Date.now() - cmAt > 6 * 3600e3)) {
      try { const d = await fetchCm(); if (d.length) { setCm(d, Date.now()); idbPut('cache', 'cm', { at: cmAt, data: d }); } } catch (e) { console.warn('cardmarket', e); }
    }
    return cmProds;
  })().finally(() => { cmLoading = null; });
  return cmLoading;
}
function setItemCm(it, p) {
  if (!p) return;
  it.cm = Number(p.id_product); it.cmName = p.name;
}
/* Proposta automatica: i nomi di Cardmarket sono in inglese, quindi si usa il nome inglese dell'espansione
   e si traducono le parole più comuni scritte nel nome del sigillato. */
// Le categorie di Cardmarket giuste per ogni tipo, e le parole che un prodotto di quel tipo può avere nel nome.
const CM_CAT = { etb: ['Elite Trainer Boxes'], box: ['Display'], pack: ['Booster'], blister: ['Blisters'], tin: ['Tins'], premium: ['Box Set', 'Theme Decks', 'Coins', 'Lot', 'Trainer Kits', 'PCG Set'] };
const CM_OK = { etb: ['elite', 'trainer', 'box'], box: ['booster', 'box', 'display'], pack: ['booster', 'pack', 'sleeved'], blister: ['blister', 'booster', 'pack', 'checklane'],
  tin: ['tin', 'mini'], premium: ['premium', 'collection', 'box', 'set', 'deck', 'special', 'ultra', 'figure', 'pin', 'showcase', 'binder', 'coin', 'poster', 'battle'] };
// Parole che dicono un altro tipo di prodotto: se non sono del tipo scelto, il prodotto è quasi certamente un altro.
const CM_OTHER = new Set(['tin', 'mini', 'blister', 'bundle', 'sticker', 'deck', 'figure', 'binder', 'pin', 'coin', 'sleeves', 'sleeved', 'case', 'showcase', 'display',
  'booster', 'elite', 'trainer', 'collection', 'premium', 'poster', 'battle', 'build', 'checklane', 'pack']);
const CM_TR = { statuina: 'figure', statuine: 'figure', collezione: 'collection', speciale: 'special', upc: 'ultra premium collection', etb: 'elite trainer box',
  mazzo: 'deck', mazzi: 'deck', allenatore: 'trainer', scatola: 'box', bustina: 'booster', bustine: 'booster', anniversario: 'celebration', '30': '30th' };
const CM_STOP = new Set(['di', 'del', 'della', 'e', 'con', 'o', 'la', 'il', 'the', 'and', 'pokemon', 'tcg', 'of', 'a']);
// Parole che dicono solo il tipo di prodotto: non contano come «parole in più».
const CM_TYPE = new Set(['elite', 'trainer', 'box', 'booster', 'display', 'collection', 'premium', 'tin', 'mini', 'blister', 'pack', 'set', 'deck', 'special', 'ultra', 'ex', 'bundle']);
const cmWords = (t) => normTxt(t).replace(/[^a-z0-9]+/g, ' ').split(' ').flatMap((w) => (CM_TR[w] || w).split(' ')).filter((w) => w && !CM_STOP.has(w));
function cmBase(it) {
  const s = it.setId ? setInfo(it.setId) : null;
  const tw = typeWords(it.type);
  const set = [...new Set(cmWords(s ? s.nameEn || s.name : ''))];
  const own = String(it.name || '').split('·').map((x) => x.trim()).filter((x) => x && !tw.includes(x) && (!s || ![s.name, s.nameEn, s.nameJa].includes(x))).join(' ');
  const ownW = [...new Set(cmWords(own))].filter((w) => !set.includes(w));
  return { set, own: ownW.filter((w) => !CM_TYPE.has(w)), ownAll: ownW, cat: CM_CAT[it.type] || [], okw: CM_OK[it.type] || [], ja: it.lang === 'ja' };
}
function cmScore(b, p) {
  const w = new Set(cmWords(p.name)), n = normTxt(p.name);
  let sc = 0, setHit = 0, ownHit = 0;
  for (const x of b.set) if (w.has(x)) { sc += 3; setHit++; } else sc -= 4;
  for (const x of b.own) if (w.has(x)) { sc += 2; ownHit++; } else sc -= 1;
  const catOk = !b.cat.length || b.cat.some((c) => String(p.category || '').endsWith(c));
  sc += catOk ? 3 : -3;
  let other = 0;
  for (const x of w) if (CM_OTHER.has(x) && !b.okw.includes(x) && !b.ownAll.includes(x)) { sc -= 5; other++; }
  // Versioni in altre lingue: cinese (anche «S-Ch», «T-Ch» e i codici CSV/CS), indonesiano, thailandese, coreano.
  const far = /chinese|indonesian|thai|korean|taiwan|\bs-ch\b|\bt-ch\b|^cs\d|^csv\d/.test(n);
  if (far) sc -= 8;
  const jp = /\bjp\b|japanese/.test(n);
  if (b.ja) sc += jp ? 3 : -3; else if (jp) sc -= 8;
  if (/pokemon center/.test(n)) sc -= 3;
  if (/\bcase\b/.test(n)) sc -= 4;
  sc -= [...w].filter((x) => !b.set.includes(x) && !b.own.includes(x) && !CM_TYPE.has(x)).length * 0.5;
  // Si propone solo un prodotto dello stesso tipo, della stessa lingua (giapponese solo se giapponese) e con tutte le parole dell'espansione.
  return { sc, ok: catOk && !other && !far && b.ja === jp && setHit === b.set.length && (b.set.length || ownHit) && ownHit * 2 >= b.own.length };
}
function cmRanked(it) {
  const b = cmBase(it);
  if (!cmProds || (!b.set.length && !b.own.length)) return [];
  return cmProds.map((p) => ({ p, ...cmScore(b, p) })).filter((r) => r.ok).sort((x, y) => y.sc - x.sc);
}
function cmGuess(it) { const r = cmRanked(it)[0]; return r && r.sc > 0 ? r.p : null; }
function cmRow(p, on, extra = '') {
  const v = cmPrice(p);
  return `<button class="lrow${on ? ' open' : ''}" data-cmpick="${p.id_product}"><span class="t"><b>${esc(p.name)}</b><span>${esc(cmCat(p))}</span></span><span class="r">${v ? money(v) : 'nessun prezzo'}</span>${extra}</button>`;
}
function cmHtml(it) {
  let body;
  if (it.cm) {
    const p = cmById.get(Number(it.cm)), name = p ? p.name : it.cmName || 'Prodotto Cardmarket', v = cmPrice(p);
    body = `<div class="list"><div class="lrow static"><a class="lgo" href="${esc(cmUrl(name))}" target="_blank" rel="noopener" aria-label="Apri su Cardmarket"><span class="t"><b>${esc(name)}</b><span>${p ? esc(cmCat(p)) : 'Cardmarket'}</span></span><span class="r">${v ? money(v) : '—'}<i class="go" aria-hidden="true">↗</i></span></a><button class="mini-btn" data-cmoff aria-label="Scollega">×</button></div></div>
      <button class="btn ghost small" id="so-cm" style="margin-top:6px">Cambia</button>`;
  } else if (!cmProds) {
    body = `<p class="hint">Il listino di Cardmarket arriva dopo l'accesso in Altro.</p><button class="btn ghost small" id="so-cm">Scegli su Cardmarket</button>`;
  } else {
    const g = cmGuess(it), v = cmPrice(g);
    body = g ? `<div class="list"><div class="lrow static"><span class="t"><b>${esc(g.name)}</b><span>Proposta: ${esc(cmCat(g))}</span></span><span class="r">${v ? money(v) : '—'}</span></div></div>
      <div class="photo-btns"><button class="btn primary small" data-cmok="${g.id_product}">Conferma</button><button class="btn ghost small" id="so-cm">Scegli un altro</button></div>`
      : `<button class="btn ghost small" id="so-cm">Scegli su Cardmarket</button>`;
  }
  return `<div class="field"><label>Prezzo Cardmarket${!it.cm && cmProds && cmGuess(it) ? ' <small class="muted">· è giusto?</small>' : ''}</label>${body}</div>`;
}
function openCmPicker(it, done) {
  const L = openLayer('');
  L.sheet.innerHTML = `${sheetHead('Scegli su Cardmarket', 'link')}
    <p class="hint">I nomi sono quelli di Cardmarket, in inglese. Il prezzo è quello di tendenza, uguale per italiano e inglese.</p>
    <div class="searchbar"><input id="cm-q" type="search" value="" placeholder="Cerca, per esempio: 30th Celebration Elite" autocomplete="off" aria-label="Cerca il prodotto"></div>
    <div class="list" id="cm-list"></div>`;
  const b0 = cmBase(it);
  const ranked = b0.set.length || b0.own.length ? (cmProds || []).map((p) => ({ p, sc: cmScore(b0, p).sc })).filter((r) => r.sc > -6).sort((x, y) => y.sc - x.sc) : [];
  const draw = () => {
    const q = cmWords(L.sheet.querySelector('#cm-q').value);
    let list;
    if (!q.length) list = ranked.slice(0, 40).map((r) => r.p);
    else {
      const b = cmBase(it);
      list = (cmProds || []).filter((p) => { const w = cmWords(p.name); return q.every((x) => w.some((y) => y.startsWith(x))); })
        .map((p) => [p, cmScore(b, p).sc]).sort((x, y) => y[1] - x[1]).slice(0, 60).map((x) => x[0]);
    }
    const cur = list.find((p) => Number(p.id_product) === Number(it.cm));
    if (it.cm && !cur && cmById.get(Number(it.cm))) list.unshift(cmById.get(Number(it.cm)));
    L.sheet.querySelector('#cm-list').innerHTML = list.length ? list.map((p) => cmRow(p, Number(p.id_product) === Number(it.cm))).join('')
      : `<p class="hint">${q.length ? 'Nessun prodotto trovato: prova con meno parole.' : 'Scrivi il nome del prodotto in inglese.'}</p>`;
  };
  draw();
  L.sheet.querySelector('#cm-q').addEventListener('input', debounce(draw, 200));
  L.sheet.querySelector('#cm-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-cmpick]');
    if (!b) return;
    setItemCm(it, cmById.get(Number(b.dataset.cmpick)));
    it.updatedAt = Date.now(); saveState();
    closeLayer().then(() => { if (done) done(); });
  });
}
function shopList() {
  if (!shopProds) return [];
  const words = normTxt($('shop-q').value).split(/\s+/).filter(Boolean);
  const list = shopProds.filter((p) => {
    if (shF.lang && p.lang !== shF.lang) return false;
    if (shF.kind === 'sealed' ? !SHOP_SEALED.includes(p.kind) : shF.kind && p.kind !== shF.kind) return false;
    if (shF.shop && p.shop !== shF.shop) return false;
    if (shF.avail && !p.available) return false;
    if (!shF.hidden && isHidden(p)) return false;
    if (words.length) { const t = normTxt(p.title); if (!words.every((w) => t.includes(w))) return false; }
    return true;
  });
  if (shF.sort === 'cheap') list.sort((a, b) => (a.price == null) - (b.price == null) || Number(a.price) - Number(b.price));
  else if (shF.sort === 'dear') list.sort((a, b) => (a.price == null) - (b.price == null) || Number(b.price) - Number(a.price));
  else list.sort((a, b) => (b.available - a.available) || Date.parse(b.first_seen) - Date.parse(a.first_seen) || a.title.localeCompare(b.title, 'it'));
  return list;
}
function shopRow(p) {
  const w = watchOf(p);
  const bits = [esc(SHOP_NAMES[p.shop] || p.shop), SHOP_LANG[p.lang] || '', p.preorder ? 'preordine' : '', isNewProd(p) ? '<i class="newmark">nuovo</i>' : '', w ? '<i class="watchmark">avviso attivo</i>' : '', isHidden(p) ? 'nascosto' : ''].filter(Boolean);
  return `<button class="lrow shop-row${isHidden(p) ? ' hid' : ''}" data-prod="${esc(shopKey(p))}">
    ${p.image ? `<img class="pimg" src="${esc(thumb(p.image))}" alt="" loading="lazy">` : '<span class="pimg"></span>'}
    <span class="t"><b>${esc(p.title)}</b><span>${bits.join(' · ')}</span></span>
    <span class="r">${p.price != null ? money(Number(p.price)) : '—'}<small class="${p.available ? 'ok' : 'ko'}">${p.available ? 'disponibile' : 'esaurito'}</small></span>
  </button>`;
}
function renderShops() {
  $('shop-lang').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.l === shF.lang));
  $('shop-kind').innerHTML = SHOP_KINDS.map(([k, t]) => `<button class="chip${shF.kind === k ? ' on' : ''}" data-kind="${k}">${t}</button>`).join('');
  $('shop-shop').innerHTML = `<option value="">Tutti i negozi</option>` + Object.entries(SHOP_NAMES).map(([k, n]) => `<option value="${k}"${shF.shop === k ? ' selected' : ''}>${esc(n)}</option>`).join('');
  $('shop-avail').checked = shF.avail;
  $('shop-hidden').checked = shF.hidden;
  $('shop-sort').value = shF.sort;
  const info = $('shop-info'), empty = $('shop-empty');
  if (!shopProds) {
    $('shop-list').innerHTML = ''; $('shop-more').innerHTML = '';
    empty.hidden = false;
    empty.innerHTML = cloudUser ? '<b>Carico i negozi…</b>' : '<b>Negozi non disponibili</b>Accedi in Altro → Collezione condivisa per vedere i prodotti dei negozi.';
    info.textContent = '';
    if (cloudUser && !shopLoading) loadShops().then(() => { if (screen === 'shops' && shopProds) renderShops(); });
    return;
  }
  const list = shopList();
  const watched = state.items.filter((i) => isSealed(i) && i.list === 'wish' && i.watch).length;
  const nHid = shopProds.filter(isHidden).length;
  info.textContent = `${numFmt.format(list.length)} prodotti · ${Object.keys(SHOP_NAMES).length} negozi · aggiornati alle ${new Date(shopAt).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}${watched ? ` · ${watched} con avviso` : ''}${nHid && !shF.hidden ? ` · ${nHid} ${nHid === 1 ? 'nascosto' : 'nascosti'}` : ''}`;
  $('shop-list').innerHTML = list.slice(0, shLimit).map(shopRow).join('');
  $('shop-more').innerHTML = list.length > shLimit ? `<button class="btn ghost wide" id="shop-morebtn">Mostra altri (${numFmt.format(list.length - shLimit)})</button>` : '';
  empty.hidden = list.length > 0;
  empty.innerHTML = '<b>Nessun prodotto con questi filtri</b>';
  if (Date.now() - shopAt > 10 * 60000 && cloudUser && !shopLoading) loadShops().then(() => { if (screen === 'shops') renderShops(); });
}
function newWatch(p, max, back) {
  const now = Date.now();
  const it = { id: uid(), kind: 'sealed', list: 'wish', type: SHOP_SEALED.includes(p.kind) ? p.kind : 'premium', lang: ['it', 'en', 'ja'].includes(p.lang) ? p.lang : 'it', setId: null,
    name: p.title, qty: 1, paid: null, value: null, valueAt: 0, date: '', notes: '', shop: SHOP_NAMES[p.shop] || p.shop,
    watch: { shop: p.shop, pid: String(p.pid), max, back, url: p.url, img: p.image || '' }, addedAt: now, updatedAt: now };
  state.items.push(it);
  saveState();
  return it;
}
function watchFields(max, back, price) {
  return `<div class="field"><label for="wt-max">Avvisami se scende sotto (€)</label><input id="wt-max" type="text" inputmode="decimal" value="${esc(moneyInput(max))}" placeholder="${price != null ? 'Ora costa ' + esc(moneyInput(Number(price))) : 'Es. 45'}"></div>
    <div class="toggle-row"><span>Avvisami quando torna disponibile</span><label class="switch"><input type="checkbox" id="wt-back"${back ? ' checked' : ''}><i></i></label></div>`;
}
function prodHead(p, fallback) {
  const img = (p && p.image) || (fallback && fallback.img);
  const url = (p && p.url) || (fallback && fallback.url);
  return `<div class="big-card">
      ${img ? `<img class="cimg shop-big" src="${esc(img)}" alt="">` : '<div class="cimg sealed-box"></div>'}
      <div class="t">
        <b>${esc(p ? p.title : fallback.name)}</b>
        <div class="m">${esc(SHOP_NAMES[p ? p.shop : fallback.shop] || '')}${p && SHOP_LANG[p.lang] ? ' · ' + SHOP_LANG[p.lang] : ''}${p && p.preorder ? ' · preordine' : ''}</div>
        ${p ? `<div class="m" style="margin-top:8px"><span class="price">${p.price != null ? money(Number(p.price)) : '—'}</span><br><span class="${p.available ? 'okmark' : 'komark'}">${p.available ? 'Disponibile' : 'Esaurito'}</span></div>` : '<div class="m">Il prodotto non è più nell\'elenco del negozio.</div>'}
        ${url ? `<a class="btn ghost small" href="${esc(url)}" target="_blank" rel="noopener" style="margin-top:8px">Apri nel negozio</a>` : ''}
      </div>
    </div>`;
}
/* Lo stesso prodotto negli altri negozi. Ogni negozio lo chiama a modo suo
   («Megaevoluzione Buio Pesto PBL Set Allenatore Fuoriclasse (IT)», «PK10416-I - POKEMON M5 - SET ALLENATORE FUORICLASSE BUIO PESTO»…):
   si tolgono le parole di tutti (Pokémon, buste, set, la serie, sigle e codici) e restano quelle che lo distinguono
   (Buio Pesto, Charmeleon, Garchomp di Camilla…). Due prodotti sono lo stesso se hanno tipo, lingua e numeri uguali
   (36 buste, Serie 2) e le parole distintive dell'uno sono tutte nell'altro. */
const SAME_GEN = new Set('pokemon gcc tcg carte carta card cards game il la lo le i gli di da del della dello dei delle con e ed in a al per the of and box scatola scatole set ita it eng en jap jp italiano italiana inglese buste busta bustine bustina pack packs collezione collection pz edizione nuovo nuova x display allenatore fuoriclasse elite trainer blister tin premium speciale special mini sigillato sealed preordine'.split(' '));
const SAME_SERIES = new Set('scarlatto violetto megaevoluzione megaevoluzioni spada scudo sole luna'.split(' '));
const sameCache = new Map();
function sameParts(p) {
  let r = sameCache.get(p.title);
  if (r) return r;
  const t = String(p.title || '').replace(/\([^)]*\)/g, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const mixed = /[a-z]/.test(t);
  const nums = new Set(), ser = new Set(), dist = new Set();
  for (let x of t.split(/[^A-Za-z0-9.]+/)) {
    x = x.replace(/^\.+|\.+$/g, '');
    if (!x || (mixed && /^[A-Z]{2,4}$/.test(x))) continue;
    x = x.toLowerCase();
    if (/^pk\d+/.test(x) || /^[a-z]{1,3}\d{1,3}[a-z]?$/.test(x)) continue;
    if (/^\d+(\.\d+)?$/.test(x)) nums.add(x);
    else if (SAME_SERIES.has(x)) ser.add(x);
    else if (!SAME_GEN.has(x) && x.length > 1) dist.add(x);
  }
  r = { nums: [...nums].sort().join(' '), ser: [...ser].sort().join(' '), dist };
  sameCache.set(p.title, r);
  return r;
}
function sameProduct(a, b) {
  if (a.kind !== b.kind || a.lang !== b.lang || a.shop === b.shop) return false;
  const A = sameParts(a), B = sameParts(b);
  if (A.nums !== B.nums) return false;
  if (!A.dist.size && !B.dist.size) return Boolean(A.ser) && A.ser === B.ser;
  if (!A.dist.size || !B.dist.size) return false;
  let inter = 0;
  for (const w of A.dist) if (B.dist.has(w)) inter++;
  return inter === Math.min(A.dist.size, B.dist.size) && inter / Math.max(A.dist.size, B.dist.size) >= 0.5;
}
function otherShopsHtml(p) {
  const same = (shopProds || []).filter((q) => sameProduct(p, q));
  if (!same.length) return '';
  const best = new Map();   // un prodotto per negozio: il migliore (disponibile, poi il più economico)
  for (const q of same) {
    const o = best.get(q.shop);
    if (!o || (q.available - o.available) > 0 || (q.available === o.available && Number(q.price || 1e9) < Number(o.price || 1e9))) best.set(q.shop, q);
  }
  const list = [...best.values()].sort((a, b) => (b.available - a.available) || (a.price == null) - (b.price == null) || Number(a.price) - Number(b.price));
  const n = list.filter((q) => q.available).length + (p.available ? 1 : 0);
  return `<div class="field other-shops"><label>Negli altri negozi</label>
    <p class="hint">${n ? `Disponibile in ${n} ${n === 1 ? 'negozio' : 'negozi'}, contando questo.` : 'Esaurito anche negli altri negozi.'} Riconosciuto dal nome: controlla che sia proprio lo stesso.</p>
    <div class="list">${list.map(shopRow).join('')}</div></div>`;
}
function openProduct(p) {
  const w = watchOf(p);
  if (w) return openWatch(w);
  const L = openLayer('', { onClose: () => renderCurrent() });
  const hid = isHidden(p);
  L.sheet.innerHTML = `${sheetHead('Prodotto', 'watch')}${prodHead(p)}${otherShopsHtml(p)}${watchFields(null, !p.available, p.price)}
    <div class="sheet-actions"><button class="btn ghost" id="wt-hide">${hid ? 'Mostra di nuovo' : 'Non mi interessa'}</button><button class="btn primary" id="wt-save">Avvisami</button></div>`;
  L.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('.other-shops [data-prod]');
    const q = b && shopByKey.get(b.dataset.prod);
    if (q) closeLayer().then(() => openProduct(q));
  });
  L.sheet.querySelector('#wt-hide').onclick = () => {
    setHidden(p, !hid);
    toast(hid ? 'Il prodotto è di nuovo visibile.' : 'Nascosto. Lo ritrovi con «Mostra nascosti».', hid ? undefined : { label: 'Annulla', run: () => { setHidden(p, false); renderCurrent(); } });
    closeLayer();
  };
  L.sheet.querySelector('#wt-save').onclick = () => {
    const m = parseMoney(L.sheet.querySelector('#wt-max').value);
    if (Number.isNaN(m)) return toast('Scrivi un prezzo, per esempio 49,90.');
    const back = L.sheet.querySelector('#wt-back').checked;
    if (m == null && !back) return toast('Scrivi un prezzo o attiva «quando torna disponibile».');
    newWatch(p, m, back);
    toast('Avviso salvato: lo trovi in Collezione → Desideri.');
    closeLayer();
  };
}
function openWatch(it) {
  const L = openLayer('', { onClose: () => renderCurrent() });
  const touch = () => { it.updatedAt = Date.now(); saveState(); };
  const p = shopByKey.get(it.watch.shop + ':' + it.watch.pid);
  L.sheet.innerHTML = `${sheetHead(it.name, 'watch')}${prodHead(p, { img: it.watch.img, url: it.watch.url, name: it.name, shop: it.watch.shop })}${p ? otherShopsHtml(p) : ''}${watchFields(it.watch.max, it.watch.back, p && p.price)}
    <div class="field"><label for="wt-notes">Note</label><textarea id="wt-notes" placeholder="Facoltative">${esc(it.notes || '')}</textarea></div>
    <div class="sheet-actions"><button class="btn danger" id="wt-del">Togli avviso</button><button class="btn ghost" id="wt-buy">L'ho comprato</button><button class="btn primary" data-close>Fatto</button></div>`;
  L.sheet.addEventListener('change', (e) => {
    if (e.target.id === 'wt-max') {
      const m = parseMoney(e.target.value);
      if (Number.isNaN(m)) return toast('Scrivi un prezzo, per esempio 49,90.');
      it.watch = { ...it.watch, max: m }; touch();
    }
    if (e.target.id === 'wt-back') { it.watch = { ...it.watch, back: e.target.checked }; touch(); }
  });
  L.sheet.addEventListener('input', debounce((e) => { if (e.target.id === 'wt-notes') { it.notes = e.target.value; touch(); } }, 400));
  L.sheet.addEventListener('click', (e) => {
    const b = e.target.closest('.other-shops [data-prod]');
    const q = b && shopByKey.get(b.dataset.prod);
    if (q) closeLayer().then(() => openProduct(q));
  });
  L.sheet.querySelector('#wt-del').onclick = () => removeItem(it, true);
  L.sheet.querySelector('#wt-buy').onclick = () => {
    it.list = ''; it.paid = p && p.price != null ? Number(p.price) : null; it.date = localDate();
    it.links = [{ shop: it.watch.shop, pid: it.watch.pid }];
    delete it.watch;
    touch();
    toast('Spostato nei sigillati della collezione. Controlla il prezzo pagato.');
    closeLayer().then(() => openSealed(it));
  };
}
/* Collegare un sigillato della collezione ai prodotti dei negozi (per il valore). */
function linkScore(words, p) {
  const t = normTxt(p.title);
  let s = 0;
  for (const w of words) if (t.includes(w)) s += w.length > 3 ? 2 : 1;
  return s;
}
function openLinkPicker(it, done) {
  const L = openLayer('');
  const start = normTxt([it.setId ? setNameOf(it) : '', SEALED_LABEL[it.type] === 'ETB' ? 'etb' : '', it.name.split('·').pop()].join(' ')).replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w, i, a) => w && a.indexOf(w) === i).join(' ');
  L.sheet.innerHTML = `${sheetHead('Collega ai negozi', 'link')}
    <div class="searchbar"><input id="lk-q" type="search" value="${esc(start)}" autocomplete="off" aria-label="Cerca il prodotto"></div>
    <div class="list" id="lk-list"></div>`;
  const draw = () => {
    const words = normTxt(L.sheet.querySelector('#lk-q').value).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['pokemon', 'the', 'di', 'da', 'del', 'card', 'game'].includes(w));
    const linked = new Set((it.links || []).map((l) => l.shop + ':' + l.pid));
    const list = (shopProds || []).filter((p) => SHOP_SEALED.includes(p.kind) || linked.has(shopKey(p)))
      .map((p) => [p, linkScore(words, p) + (p.lang === it.lang ? 1 : 0) + (p.kind === it.type ? 1 : 0)])
      .filter(([p, s]) => s > 1 || linked.has(shopKey(p)))
      .sort((a, b) => linked.has(shopKey(b[0])) - linked.has(shopKey(a[0])) || b[1] - a[1] || b[0].available - a[0].available).slice(0, 40);
    L.sheet.querySelector('#lk-list').innerHTML = list.length ? list.map(([p]) => shopRow(p).replace('class="lrow shop-row"', `class="lrow shop-row${linked.has(shopKey(p)) ? ' open' : ''}"`)).join('') : '<p class="hint">Nessun prodotto trovato: prova con meno parole.</p>';
  };
  draw();
  L.sheet.querySelector('#lk-q').addEventListener('input', debounce(draw, 200));
  L.sheet.querySelector('#lk-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-prod]');
    if (!b) return;
    const [shop, pid] = b.dataset.prod.split(':');
    const links = it.links || [];
    const i = links.findIndex((l) => l.shop === shop && String(l.pid) === pid);
    if (i >= 0) links.splice(i, 1); else links.push({ shop, pid });
    it.links = links;
    it.autoLinked = false;
    it.updatedAt = Date.now(); saveState();
    draw();
    if (done) done();
  });
}
function linksHtml(it) {
  const rows = (it.links || []).map((l) => {
    const p = shopByKey.get(l.shop + ':' + l.pid);
    const inner = `<span class="t"><b>${esc(p ? p.title : 'Prodotto non più in elenco')}</b><span>${esc(SHOP_NAMES[l.shop] || l.shop)}${p ? ' · ' + (p.available ? 'disponibile' : 'esaurito') : ''}</span></span><span class="r">${p && p.price != null ? money(Number(p.price)) : '—'}${p && p.url ? '<i class="go" aria-hidden="true">↗</i>' : ''}</span>`;
    // Toccando la riga si apre la pagina del prodotto sul sito del negozio; la × scollega soltanto.
    return `<div class="lrow static">${p && p.url ? `<a class="lgo" href="${esc(p.url)}" target="_blank" rel="noopener" aria-label="Apri sul sito di ${esc(SHOP_NAMES[l.shop] || l.shop)}">${inner}</a>` : inner}<button class="mini-btn" data-unlink="${esc(l.shop + ':' + l.pid)}" aria-label="Scollega">×</button></div>`;
  }).join('');
  return `<div class="field"><label>Prezzo nei negozi${it.autoLinked ? ' <small class="muted">· collegati da soli: controlla che siano giusti</small>' : ''}</label>${rows ? `<div class="list">${rows}</div>` : ''}<button class="btn ghost small" id="so-link" style="margin-top:6px">${rows ? 'Collega altri' : 'Collega ai negozi'}</button></div>`;
}
function bindShops() {
  $('shop-q').addEventListener('input', debounce(() => { shLimit = 60; renderShops(); }, 200));
  $('shop-lang').addEventListener('click', (e) => { const b = e.target.closest('[data-l]'); if (b) { shF.lang = b.dataset.l; setPref('shopLang', shF.lang); shLimit = 60; renderShops(); } });
  $('shop-kind').addEventListener('click', (e) => { const b = e.target.closest('[data-kind]'); if (b) { shF.kind = b.dataset.kind; shLimit = 60; renderShops(); } });
  $('shop-shop').addEventListener('change', (e) => { shF.shop = e.target.value; shLimit = 60; renderShops(); });
  $('shop-avail').addEventListener('change', (e) => { shF.avail = e.target.checked; setPref('shopAvail', shF.avail); shLimit = 60; renderShops(); });
  $('shop-hidden').addEventListener('change', (e) => { shF.hidden = e.target.checked; shLimit = 60; renderShops(); });
  $('shop-sort').addEventListener('change', (e) => { shF.sort = e.target.value; shLimit = 60; renderShops(); });
  $('shop-more').addEventListener('click', (e) => { if (e.target.closest('#shop-morebtn')) { shLimit += 60; renderShops(); } });
  $('shop-list').addEventListener('click', (e) => { const b = e.target.closest('[data-prod]'); if (b) { const p = shopByKey.get(b.dataset.prod); if (p) openProduct(p); } });
}

/* ================= POKÉDEX =================
   Una carta per Pokémon. La carta «del Pokédex» la scegliete voi; finché non la scegliete vale la prima aggiunta.
   Per i Pokémon che mancano si mostra in grigio una carta del catalogo, sempre la stessa. */
const DEX_TOTAL = DEX_NAMES.length;
const dexName = (n) => DEX_NAMES[n - 1] || '';
const dexPad = (n) => '#' + String(n).padStart(4, '0');
const DEX_REGIONS = ['Kanto', 'Johto', 'Hoenn', 'Sinnoh', 'Unima', 'Kalos', 'Alola', 'Galar', 'Paldea'];
/* Primo e ultimo numero di una generazione (g = 0: tutto il Pokédex). */
function dexRange(g) {
  if (!g) return [1, DEX_TOTAL];
  return [DEX_GEN_START[g - 1], Math.min(DEX_TOTAL, (DEX_GEN_START[g] || DEX_TOTAL + 1) - 1)];
}
function dexGen(n) { let g = 0; for (let i = 0; i < DEX_GEN_START.length; i++) if (n >= DEX_GEN_START[i]) g = i + 1; return g; }
/* Carte possedute per numero di Pokédex. */
function dexOwnedMap() {
  const m = new Map();
  for (const it of owned()) {
    if (!it.dex) continue;
    if (!m.has(it.dex)) m.set(it.dex, []);
    m.get(it.dex).push(it);
  }
  return m;
}
/* La carta del Pokédex: quella scelta (la più recente se due telefoni ne hanno scelta una diversa), altrimenti la prima aggiunta. */
function dexRep(items) {
  if (!items || !items.length) return null;
  const chosen = items.filter((i) => i.rep).sort((a, b) => (b.repAt || 0) - (a.repAt || 0))[0];
  return chosen || items.slice().sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0))[0];
}
function setDexRep(it) {
  const now = Date.now();
  for (const o of owned()) if (o !== it && o.dex === it.dex && o.rep) { o.rep = false; o.updatedAt = now; }
  it.rep = true; it.repAt = now; it.updatedAt = now;
  saveState();
}
/* Raccoglitore del Pokédex in cui va un numero (i raccoglitori si impostano in Altro). */
function binderOf(n) {
  let b = null;
  for (const x of state.binders.list.slice().sort((a, b2) => a.from - b2.from)) if (n >= x.from) b = x;
  return b ? b.name : '';
}
/* Tutte le carte esistenti di un Pokémon (catalogo inglese, il più completo), dalla più recente. */
async function dexCards(n) {
  const list = (await cached('dex3:' + n, 14 * DAY, async () => {
    const d = await api(`en/cards?dexId=eq:${n}`);
    return (d || []).map((c) => ({ id: c.id, n: c.localId, name: itName(c.name), img: c.image || '' }));
  })).map(withClassic);
  const dex = [n];
  const ix = await loadIndex('x');
  return list
    .map((c) => ({ ...c, dex, setId: setIdOfCard(c.id, 'x') }))
    .filter((c) => c.setId && ix.byId.has(c.setId))
    .sort((a, b) => ix.byId.get(b.setId).order - ix.byId.get(a.setId).order || numSort(a.n, b.n));
}
async function dexPlaceholderImg(n) {
  const withImg = (await dexCards(n)).filter((c) => c.img);
  if (!withImg.length) return '';
  return withImg[(n * 2654435761) % withImg.length].img;
}

let dexF = { mode: 'all', gen: 0 };
let dexLimit = 150, dexObserver = null, dexImgObserver = null;
const dexImgQueue = [];
let dexImgRunning = 0;
function dexImgPump() {
  while (dexImgRunning < 4 && dexImgQueue.length) {
    const el = dexImgQueue.shift();
    if (!el.isConnected) continue;
    dexImgRunning++;
    dexPlaceholderImg(Number(el.dataset.dexph))
      .then((img) => { if (img && el.isConnected) el.outerHTML = imgTag(img, 'img', 'low', ''); })
      .catch(() => {})
      .finally(() => { dexImgRunning--; dexImgPump(); });
  }
}
function dexList() {
  const q = $('dex-q').value.trim().toLowerCase().replace(/^#/, '');
  const have = dexOwnedMap();
  const out = [];
  for (let n = 1; n <= DEX_TOTAL; n++) {
    if (dexF.gen && dexGen(n) !== dexF.gen) continue;
    const has = have.has(n);
    if (dexF.mode === 'have' && !has) continue;
    if (dexF.mode === 'miss' && has) continue;
    if (q && !(/^\d+$/.test(q) ? String(n).startsWith(String(Number(q))) || n === Number(q) : dexName(n).toLowerCase().includes(q))) continue;
    out.push(n);
  }
  return { out, have };
}
function renderDex() {
  const have = dexOwnedMap();
  // I numeri in alto seguono la generazione scelta (1ª = 1–151, 2ª = 152–251…).
  const [lo, hi] = dexRange(dexF.gen), all = hi - lo + 1;
  const taken = [...have.keys()].filter((n) => n >= lo && n <= hi).length;
  const pct = Math.floor((taken / all) * 100);
  const fill = taken ? Math.max(1, (taken / all) * 100) : 0;
  const where = dexF.gen ? ` · ${dexF.gen}ª gen., ${DEX_REGIONS[dexF.gen - 1] || ''}` : '';
  $('dex-totals').innerHTML = `<div class="tot main"><b>${numFmt.format(taken)} su ${numFmt.format(all)}</b><span>Pokémon catturati${esc(where)}</span><div class="bar"><i style="width:${fill.toFixed(1)}%"></i></div></div>
    <div class="tot"><b>${pct}%</b><span>completo</span></div>
    <div class="tot"><b>${numFmt.format(all - taken)}</b><span>mancanti</span></div>`;
  document.querySelectorAll('#dex-mode button').forEach((b) => b.classList.toggle('on', b.dataset.m === dexF.mode));
  document.querySelectorAll('#dex-gen button').forEach((b) => b.classList.toggle('on', Number(b.dataset.g) === dexF.gen));
  const { out } = dexList();
  const shown = out.slice(0, dexLimit);
  $('dex-grid').innerHTML = shown.map((n) => {
    const rep = dexRep(have.get(n));
    return `<button class="tile${rep ? '' : ' missing'}" data-dex="${n}">
      ${rep ? imgTag(rep.img, 'img', 'low', dexName(n)) : `<div class="img noimg" data-dexph="${n}"></div>`}
      <div class="cap"><b>${esc(dexName(n))}</b><span>${dexPad(n)}${rep && have.get(n).length > 1 ? ` · ${have.get(n).length} carte` : ''}</span></div>
    </button>`;
  }).join('');
  const empty = $('dex-empty');
  empty.hidden = out.length > 0;
  empty.innerHTML = dexF.mode === 'have' && !taken
    ? '<b>Il Pokédex è ancora vuoto</b>'
    : '<b>Nessun Pokémon trovato</b>';
  // Immagini grigie dei mancanti, solo quando sono sullo schermo
  if (dexImgObserver) dexImgObserver.disconnect();
  if ('IntersectionObserver' in window) {
    dexImgObserver = new IntersectionObserver((en) => {
      for (const e of en) if (e.isIntersecting) { dexImgObserver.unobserve(e.target); dexImgQueue.push(e.target); }
      dexImgPump();
    }, { rootMargin: '300px' });
    document.querySelectorAll('#dex-grid [data-dexph]').forEach((el) => dexImgObserver.observe(el));
  }
  const more = $('dex-more');
  more.innerHTML = out.length > shown.length ? `<p class="loading center">Altri ${numFmt.format(out.length - shown.length)} Pokémon…</p>` : '';
  if (dexObserver) dexObserver.disconnect();
  if (out.length > shown.length && 'IntersectionObserver' in window) {
    dexObserver = new IntersectionObserver((en) => { if (en.some((e) => e.isIntersecting)) { dexLimit += 150; renderDex(); } }, { rootMargin: '600px' });
    dexObserver.observe(more);
  }
  if (state.items.some((i) => !isSealed(i) && i.dex === undefined && !enrichTried.has(i.id))) enrichMissing();
}
/* Scheda di un Pokémon: la carta del Pokédex, le altre vostre carte e tutte quelle esistenti. */
function openDex(n) {
  const L = openLayer('', { full: true, onClose: () => renderCurrent() });
  let catalog = null, catalogOpen = false;
  const draw = () => {
    const items = (dexOwnedMap().get(n) || []).slice().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    const rep = dexRep(items);
    const others = items.filter((i) => i !== rep);
    const binder = binderOf(n);
    const showCat = !rep || catalogOpen;
    L.sheet.innerHTML = `${sheetHead(`${dexPad(n)} ${dexName(n)}`)}
      ${rep ? `<div class="big-card">
        ${imgTag(rep.img, 'cimg', 'high', rep.name)}
        <div class="t">
          <b>Carta del Pokédex</b>
          <div class="m">${esc(rep.name)}</div>
          <div class="m">${esc(setNameOf(rep))} · ${esc(rep.n)}</div>
          <div class="m">${esc(LANGS[rep.lang])}${rep.variant !== 'normal' ? ' · ' + esc(VARIANTS[rep.variant] || '') : ''}</div>
          ${binder ? `<div class="m" style="margin-top:8px">Raccoglitore<br><b class="binder">${esc(binder)}</b></div>` : `<div class="m" style="margin-top:8px">Raccoglitore: impostatelo in Altro.</div>`}
          ${rep.rep ? '' : '<div class="m" style="margin-top:8px">Scelta in automatico: è la prima che avete aggiunto.</div>'}
          <button class="btn ghost small" data-open="${esc(rep.id)}" style="margin-top:10px">Apri la scheda</button>
        </div>
      </div>` : `<div class="empty" style="margin:6px 0 4px"><b>Non avete ancora ${esc(dexName(n))}</b>Qui sotto tutte le sue carte: toccatene una per aggiungerla o metterla nei desideri.${binder ? `<br>Andrà nel raccoglitore <b>${esc(binder)}</b>.` : ''}</div>`}
      ${others.length ? `<div class="group-h">Le altre vostre carte di ${esc(dexName(n))} (${others.length})</div>
        <div class="grid">${others.map((it) => `<div class="dex-other">${tileHtml(it)}<button class="btn ghost small wide" data-rep="${esc(it.id)}">Usa questa</button></div>`).join('')}</div>` : ''}
      <div class="group-h">Tutte le carte di ${esc(dexName(n))}</div>
      <div id="dx-cat">${showCat
        ? (catalog ? (catalog.length ? `<div class="grid">${catalog.map((c) => `<button class="tile${ownedOf(c.id).length ? ' owned' : ''}" data-cpick="${esc(c.id)}">${imgTag(c.img, 'img', 'low', c.name)}<div class="cap"><b>${esc(c.name)}</b><span>${esc((setInfo(c.setId) || {}).name || c.setId)} · ${esc(c.n)}</span></div></button>`).join('')}</div>` : '<p class="hint">Nessuna carta trovata nel catalogo.</p>') : '<p class="loading">Carico le carte…</p>')
        : '<button class="btn ghost wide" id="dx-more">Mostra tutte le carte esistenti</button>'}</div>`;
  };
  const loadCat = () => {
    if (catalog) return;
    dexCards(n).then((c) => { catalog = c; draw(); }).catch(() => { const el = L.sheet.querySelector('#dx-cat'); if (el) el.innerHTML = '<p class="hint">Serve la connessione per vedere le carte.</p>'; });
  };
  L.refresh = () => { draw(); if (!dexRep(dexOwnedMap().get(n))) loadCat(); };
  L.refresh();
  L.sheet.addEventListener('click', (e) => {
    const o = e.target.closest('[data-open]'), r = e.target.closest('[data-rep]'), t = e.target.closest('[data-item]'), c = e.target.closest('[data-cpick]');
    if (o) return openItem(o.dataset.open);
    if (r) { const it = state.items.find((x) => x.id === r.dataset.rep); if (it) { setDexRep(it); draw(); toast(`${it.name} è la carta del Pokédex.`); } return; }
    if (t) return openItem(t.dataset.item);
    if (e.target.id === 'dx-more') { catalogOpen = true; draw(); loadCat(); return; }
    if (c && catalog) { const card = catalog.find((x) => x.id === c.dataset.cpick); if (card) openMissing('x', card.setId, card); }
  });
}
function bindDex() {
  $('dex-q').addEventListener('input', debounce(() => { dexLimit = 150; renderDex(); }, 150));
  $('dex-mode').addEventListener('click', (e) => { const b = e.target.closest('[data-m]'); if (b) { dexF.mode = b.dataset.m; dexLimit = 150; renderDex(); } });
  $('dex-gen').innerHTML = ['Tutte', ...DEX_GEN_START.map((_, i) => `${i + 1}ª ${DEX_REGIONS[i] || 'gen.'}`)].map((l, i) => `<button class="chip" data-g="${i}">${l}</button>`).join('');
  $('dex-gen').addEventListener('click', (e) => { const b = e.target.closest('[data-g]'); if (b) { dexF.gen = Number(b.dataset.g); dexLimit = 150; renderDex(); window.scrollTo(0, 0); } });
  $('dex-grid').addEventListener('click', (e) => { const t = e.target.closest('[data-dex]'); if (t) openDex(Number(t.dataset.dex)); });
}

/* Raccoglitori del Pokédex: nome e numero da cui parte ciascuno (le carte sono in fila per numero). */
function renderBinders() {
  const list = state.binders.list;
  $('binders-list').innerHTML = list.length
    ? list.map((b, i) => `<div class="binder-row"><input type="text" data-bname="${i}" value="${esc(b.name)}" aria-label="Nome del raccoglitore"><span>dal n.</span><input type="text" inputmode="numeric" data-bfrom="${i}" value="${b.from}" aria-label="Primo numero"><button class="btn ghost small" data-bdel="${i}">Togli</button></div>`).join('')
      + `<p class="hint">${list.slice().sort((a, b) => a.from - b.from).map((b, i, arr) => `${esc(b.name)}: ${b.from}–${i < arr.length - 1 ? arr[i + 1].from - 1 : DEX_TOTAL}`).join(' · ')}</p>`
    : '<p class="hint">Nessun raccoglitore ancora.</p>';
}
function saveBinders() { state.binders.at = Date.now(); saveState(); renderBinders(); }

/* ================= ALTRO: POSIZIONI, PREZZI, BACKUP ================= */
function renderMore() {
  renderScanStats();
  renderOpenings();
  renderCloudBackups();
  const counts = new Map();
  for (const it of state.items) if (it.place) counts.set(it.place, (counts.get(it.place) || 0) + (it.qty || 1));
  $('places-list').innerHTML = state.places.length
    ? state.places.map((p, i) => `<div class="place-row"><span class="t">${esc(p)}<span>${numFmt.format(counts.get(p) || 0)} carte</span></span><button class="btn ghost small" data-pren="${i}">Rinomina</button><button class="btn ghost small" data-pdel="${i}">Togli</button></div>`).join('')
    : '<p class="hint">Nessuna posizione ancora.</p>';
  const at = pref('pricesAt', 0);
  const n = Object.keys(prices).length;
  $('prices-info').textContent = `${n ? `Carte con prezzo: ${numFmt.format(n)}.` : ''} ${at ? 'Ultimo aggiornamento: ' + new Date(at).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + '.' : ''}`;
  renderBinders();
  $('app-version').textContent = 'PokeME · versione ' + APP_VERSION;
  renderInstall();
  if (typeof renderCloud === 'function') renderCloud();
}
function renamePlace(i) {
  const old = state.places[i];
  const v = (window.prompt('Nuovo nome per «' + old + '»:', old) || '').trim().replace(/\s+/g, ' ');
  if (!v || v === old) return;
  if (state.places.includes(v)) return toast('Esiste già una posizione con questo nome.');
  state.places[i] = v;
  for (const it of state.items) if (it.place === old) { it.place = v; it.updatedAt = Date.now(); }
  if (add.place === old) { add.place = v; setPref('addPlace', v); }
  mergeDupes();
  saveState();
  renderMore();
}
function deletePlace(i) {
  const p = state.places[i];
  const n = state.items.filter((it) => it.place === p).length;
  if (!window.confirm(n ? `Togliere «${p}»? Le sue ${n} schede resteranno senza posizione.` : `Togliere «${p}»?`)) return;
  state.places.splice(i, 1);
  for (const it of state.items) if (it.place === p) { it.place = ''; it.updatedAt = Date.now(); }
  mergeDupes();
  saveState();
  renderMore();
}
function download(name, text, type) {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
const today = () => new Date().toISOString().slice(0, 10);
function backupJson() {
  download(`PokeME backup ${today()}.json`, JSON.stringify({ app: 'PokeME', version: APP_VERSION, exportedAt: new Date().toISOString(), items: state.items, places: state.places, binders: state.binders, hidden: state.hidden, openings: state.openings }, null, 1), 'application/json');
}
function backupCsv() {
  const cell = (v) => { const s = v == null ? '' : String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const num = (n) => (n == null ? '' : String(Math.round(n * 100) / 100).replace('.', ','));
  const head = ['Tipo', 'Nome', 'Espansione', 'Numero', 'Lingua', 'Variante', 'Condizione', 'Quantità', 'Posizione', 'Rarità', 'Prezzo pagato', 'Valore a copia', 'Valore totale', 'Lista', 'Da scambiare', 'Negozio', 'Data acquisto', 'Note'];
  const rows = state.items.map((it) => (isSealed(it)
    ? ['Sigillato · ' + (SEALED_LABEL[it.type] || ''), it.name, it.setId ? setNameOf(it) : '', '', LANGS[it.lang], '', '', it.qty || 1, it.place, '',
      num(it.paid), num(sealedUnit(it)), it.list ? '' : num(sealedValue(it)), it.list === 'wish' ? 'Desideri' : 'Collezione', '', it.shop, dateIt(it.date), it.notes]
    : ['Carta', it.name, setNameOf(it), it.n, LANGS[it.lang], VARIANTS[it.variant] || it.variant, it.cond, it.list ? '' : it.qty || 1, it.place, rarLabel(it.rarity),
      num(it.paid), num(unitValue(it)), it.list ? '' : num(itemValue(it)), it.list === 'wish' ? 'Desideri' : 'Collezione', isTrade(it) ? 'sì' : '', '', '', it.notes]));
  download(`PokeME ${today()}.csv`, '\ufeff' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
}
async function restoreBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { return toast('Il file non è un backup di PokeME.'); }
  mergeBackup(data);
}
function mergeBackup(data, ask) {
  if (!data || data.app !== 'PokeME' || !Array.isArray(data.items)) return toast('Il file non è un backup di PokeME.');
  if (!window.confirm(ask || `Il backup contiene ${data.items.length} schede. Le unisco alla collezione? Per le schede presenti in entrambi vince la versione modificata per ultima.`)) return;
  const byId = new Map(state.items.map((i) => [i.id, i]));
  let added = 0, updated = 0;
  for (const it of data.items) {
    if (!it || !it.id || (!it.card && !isSealed(it))) continue;
    const ex = byId.get(it.id);
    // Una scheda che torna indietro è «modificata adesso», così vale anche sull'altro telefono.
    if (!ex) { it.updatedAt = Date.now(); state.items.push(it); added++; } else if ((it.updatedAt || 0) > (ex.updatedAt || 0)) { Object.assign(ex, it); updated++; }
  }
  for (const p of data.places || []) if (typeof p === 'string' && !state.places.includes(p)) state.places.push(p);
  if (data.binders && Array.isArray(data.binders.list) && (data.binders.at || 0) > (state.binders.at || 0)) state.binders = data.binders;
  if (data.openings && typeof data.openings === 'object') for (const [k, v] of Object.entries(data.openings)) if (v && (!state.openings[k] || (v.at || 0) > (state.openings[k].at || 0))) state.openings[k] = v;
  if (data.hidden && typeof data.hidden === 'object') for (const [k, v] of Object.entries(data.hidden)) if (v && (!state.hidden[k] || (v.at || 0) > (state.hidden[k].at || 0))) state.hidden[k] = v;
  mergeDupes();
  saveState();
  renderCurrent();
  toast(`Ripristino fatto: ${added} schede aggiunte, ${updated} aggiornate.`);
}

/* Copie della domenica (pokemon_backups su DR HUB): elenco, scarica, ripristina. */
async function renderCloudBackups() {
  const box = $('cloud-backups');
  if (!box) return;
  if (!cloudUser || !cloud.col) { box.innerHTML = '<p class="hint">Servono l\'accesso e la collezione online.</p>'; return; }
  const { data, error } = await sb.from('pokemon_backups').select('id,day,items').eq('collection_id', cloud.col).order('day', { ascending: false });
  if (error) { box.innerHTML = '<p class="hint">Non riesco a leggere le copie: riprova con la connessione.</p>'; return; }
  box.innerHTML = data.length ? `<div class="list">${data.map((b) => `<div class="place-row"><span class="t">${dateIt(b.day)}<span>${numFmt.format(b.items)} schede</span></span><button class="btn ghost small" data-bkdl="${b.id}">Scarica</button><button class="btn ghost small" data-bkre="${b.id}">Ripristina</button></div>`).join('')}</div>`
    : '<p class="hint">Nessuna copia ancora: la prima arriva domenica mattina.</p>';
}
async function cloudBackup(id) {
  const { data, error } = await sb.from('pokemon_backups').select('day,data').eq('id', id).single();
  if (error || !data) { toast('Non riesco a scaricare la copia: riprova con la connessione.'); return null; }
  return data;
}
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-bkdl],[data-bkre]');
  if (!b) return;
  const c = await cloudBackup(Number(b.dataset.bkdl || b.dataset.bkre));
  if (!c) return;
  if (b.dataset.bkdl) download(`PokeME copia del ${c.day}.json`, JSON.stringify(c.data, null, 1), 'application/json');
  else mergeBackup(c.data, `Ripristino la copia del ${dateIt(c.day)} (${c.data.items.length} schede)? Tornano le carte cancellate dopo quel giorno; quelle aggiunte o cambiate dopo restano come sono.`);
});

/* ================= ANDAMENTO DEL VALORE =================
   Ogni notte DR HUB (funzione pokemon-valore) salva il valore della collezione in pokemon_value_history.
   Qui: il grafico (una linea, tocca o muovi il dito per leggere un giorno), la variazione nel periodo,
   le carte salite e scese di più nell'ultima settimana e l'elenco dei valori giorno per giorno. */
const VH_RANGES = [[30, '30 giorni'], [90, '3 mesi'], [365, '1 anno'], [0, 'Tutto']];
let vhRange = pref('vhRange', 90);
async function openValueHistory() {
  const L = openLayer(`${sheetHead('Andamento del valore', 'value')}<div id="vh-body"><p class="loading">Carico lo storico…</p></div>`);
  if (!cloudUser || !cloud.col) { L.sheet.querySelector('#vh-body').innerHTML = '<p class="empty"><b>Serve l\'accesso</b>Lo storico del valore è su DR HUB: accedi in Altro → Collezione online.</p>'; return; }
  let rows;
  try {
    const { data, error } = await sb.from('pokemon_value_history').select('day,value_cards,value_sealed,cards,dex').eq('collection_id', cloud.col).order('day');
    if (error) throw error;
    rows = data.map((r) => ({ day: r.day, v: Number(r.value_cards) + Number(r.value_sealed), c: Number(r.value_cards), s: Number(r.value_sealed), cards: r.cards, dex: r.dex }));
  } catch (e) { L.sheet.querySelector('#vh-body').innerHTML = '<p class="empty"><b>Non riesco a leggere lo storico</b>Serve la connessione.</p>'; return; }
  // Carte salite e scese: oggi contro una settimana fa (i prezzi di ogni carta sono salvati giorno per giorno).
  let moves = [];
  if (rows.length > 1) {
    const last = rows[rows.length - 1].day;
    const weekAgo = rows.filter((r) => r.day <= vhMinus(last, 7)).pop() || rows[0];
    try {
      const { data } = await sb.from('pokemon_value_history').select('day,prices').eq('collection_id', cloud.col).in('day', [weekAgo.day, last]);
      const a = (data.find((r) => r.day === weekAgo.day) || {}).prices || {}, b = (data.find((r) => r.day === last) || {}).prices || {};
      const seen = new Set();
      for (const it of owned()) {
        const k = `${it.card}|${it.variant === 'reverse' ? 'r' : 'n'}`;
        if (seen.has(k) || !(a[k] > 0) || !(b[k] > 0) || Math.abs(b[k] - a[k]) < 0.2) continue;
        seen.add(k);
        moves.push({ it, a: a[k], b: b[k], d: b[k] - a[k] });
      }
    } catch (e) { moves = []; }
  }
  const draw = () => {
    const from = vhRange ? vhMinus(rows.length ? rows[rows.length - 1].day : localDate(), vhRange) : '';
    const list = rows.filter((r) => !from || r.day > from);
    const box = L.sheet.querySelector('#vh-body');
    if (!rows.length) { box.innerHTML = '<p class="empty"><b>Ancora nessun valore salvato</b>Il primo arriva stanotte: poi il grafico si riempie un giorno alla volta.</p>'; return; }
    const first = list[0], last = list[list.length - 1], diff = last.v - first.v;
    const up = moves.filter((m) => m.d > 0).sort((x, y) => y.d - x.d).slice(0, 5), down = moves.filter((m) => m.d < 0).sort((x, y) => x.d - y.d).slice(0, 5);
    const moveRow = (m) => `<button class="lrow vh-move" data-item="${esc(m.it.id)}">${imgTag(m.it.img, 'cimg', 'low', m.it.name)}<span class="t"><b>${esc(m.it.name)}</b><span>${esc(setNameOf(m.it))} · ${esc(m.it.n)}</span></span><span class="r">${money(m.b)}<small class="${m.d > 0 ? 'ok' : 'ko'}">${m.d > 0 ? '+' : '−'}${money(Math.abs(m.d))}</small></span></button>`;
    box.innerHTML = `
      <div class="vh-hero"><b>${money(last.v)}</b><span class="${diff >= 0 ? 'up' : 'down'}">${list.length > 1 ? `${diff >= 0 ? '+' : '−'}${money(Math.abs(diff))} (${first.v ? (diff >= 0 ? '+' : '−') + Math.abs(Math.round((diff / first.v) * 1000) / 10).toLocaleString('it-IT') + '%' : '—'}) dal ${dateIt(first.day)}` : `al ${dateIt(last.day)}`}</span></div>
      <div class="chips vh-ranges">${VH_RANGES.map(([n, t]) => `<button class="chip${vhRange === n ? ' on' : ''}" data-vr="${n}">${t}</button>`).join('')}</div>
      ${list.length > 1 ? vhChart(list) : '<p class="hint">Per ora c\'è un solo giorno: il grafico si riempie una notte alla volta.</p>'}
      ${up.length ? `<div class="field"><label>Salite di più in una settimana</label><div class="list">${up.map(moveRow).join('')}</div></div>` : ''}
      ${down.length ? `<div class="field"><label>Scese di più in una settimana</label><div class="list">${down.map(moveRow).join('')}</div></div>` : ''}
      <details class="vh-table"><summary>Valori giorno per giorno</summary><table><thead><tr><th>Giorno</th><th>Carte</th><th>Sigillati</th><th>Totale</th></tr></thead><tbody>${list.slice().reverse().map((r) => `<tr><td>${dateIt(r.day)}</td><td>${money(r.c)}</td><td>${money(r.s)}</td><td><b>${money(r.v)}</b></td></tr>`).join('')}</tbody></table></details>`;
    bindVhChart(box, list);
  };
  draw();
  L.sheet.addEventListener('click', (e) => {
    const r = e.target.closest('[data-vr]');
    if (r) { vhRange = Number(r.dataset.vr); setPref('vhRange', vhRange); draw(); return; }
    const m = e.target.closest('.vh-move');
    if (m) openItem(m.dataset.item);
  });
}
function vhMinus(day, n) { const d = new Date(day + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); }
/* Grafico a linea: un solo valore, quindi niente legenda; griglia leggera; la linea è rossa come l'app. */
function vhChart(list) {
  const W = 340, H = 170, P = { l: 46, r: 10, t: 12, b: 24 };
  const vs = list.map((r) => r.v);
  let lo = Math.min(...vs), hi = Math.max(...vs);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12; lo = Math.max(0, lo - pad); hi += pad;
  const x = (i) => P.l + (i / (list.length - 1)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - (v - lo) / (hi - lo)) * (H - P.t - P.b);
  const ticks = [lo, (lo + hi) / 2, hi];
  const line = list.map((r, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(r.v).toFixed(1)}`).join('');
  const area = `${line}L${x(list.length - 1).toFixed(1)},${H - P.b}L${x(0).toFixed(1)},${H - P.b}Z`;
  const fmt = (v) => (v >= 1000 ? Math.round(v).toLocaleString('it-IT') : Math.round(v)) + ' €';
  return `<div class="vh-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Valore della collezione dal ${dateIt(list[0].day)} al ${dateIt(list[list.length - 1].day)}">
    ${ticks.map((t) => `<line class="g" x1="${P.l}" x2="${W - P.r}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}"/><text class="ax" x="${P.l - 6}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end">${fmt(t)}</text>`).join('')}
    <text class="ax" x="${P.l}" y="${H - 6}">${dateIt(list[0].day).slice(0, 5)}</text><text class="ax" x="${W - P.r}" y="${H - 6}" text-anchor="end">${dateIt(list[list.length - 1].day).slice(0, 5)}</text>
    <path class="area" d="${area}"/><path class="ln" d="${line}"/>
    <circle class="end" cx="${x(list.length - 1).toFixed(1)}" cy="${y(list[list.length - 1].v).toFixed(1)}" r="4"/>
    <g class="cross" style="display:none"><line x1="0" x2="0" y1="${P.t}" y2="${H - P.b}"/><circle r="4.5"/></g>
    <rect class="hit" x="${P.l}" y="0" width="${W - P.l - P.r}" height="${H}"/>
  </svg><div class="vh-tip" hidden></div></div>`;
}
function bindVhChart(box, list) {
  const svg = box.querySelector('.vh-chart svg');
  if (!svg) return;
  const tip = box.querySelector('.vh-tip'), cross = svg.querySelector('.cross');
  const W = 340, H = 170, P = { l: 46, r: 10, t: 12, b: 24 };
  const vs = list.map((r) => r.v);
  let lo = Math.min(...vs), hi = Math.max(...vs);
  if (hi - lo < 1) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.12; lo = Math.max(0, lo - pad); hi += pad;
  const show = (e) => {
    const r = svg.getBoundingClientRect();
    const px = ((e.clientX - r.left) / r.width) * W;
    const i = Math.max(0, Math.min(list.length - 1, Math.round(((px - P.l) / (W - P.l - P.r)) * (list.length - 1))));
    const cx = P.l + (i / (list.length - 1)) * (W - P.l - P.r), cy = P.t + (1 - (list[i].v - lo) / (hi - lo)) * (H - P.t - P.b);
    cross.style.display = '';
    cross.querySelector('line').setAttribute('x1', cx); cross.querySelector('line').setAttribute('x2', cx);
    cross.querySelector('circle').setAttribute('cx', cx); cross.querySelector('circle').setAttribute('cy', cy);
    tip.hidden = false;
    tip.innerHTML = `<b>${money(list[i].v)}</b><span>${dateIt(list[i].day)} · ${numFmt.format(list[i].cards)} carte · Pokédex ${list[i].dex}</span>`;
    tip.style.left = Math.min(Math.max((cx / W) * 100, 18), 82) + '%';
  };
  const hide = () => { cross.style.display = 'none'; tip.hidden = true; };
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointermove', show);
  svg.addEventListener('pointerleave', hide);
}

/* ================= CARTA CHE SI INCLINA =================
   Nella scheda della carta: muovendo il dito sopra, la carta si inclina e un riflesso segue il dito, come una holo vera.
   Un tocco senza muoversi la apre a tutto schermo. Con «Riduci movimento» del telefono resta ferma. */
const stillMotion = () => window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
function bindTilt(root) {
  let start = null;
  const card = (e) => e.target.closest && e.target.closest('.tilt');
  const set = (t, x, y) => {
    if (stillMotion() || root.classList.contains('swiping')) return;
    t.style.transform = `perspective(900px) rotateX(${((0.5 - y) * 16).toFixed(2)}deg) rotateY(${((x - 0.5) * 18).toFixed(2)}deg)`;
    t.style.setProperty('--gx', (x * 100).toFixed(0) + '%');
    t.style.setProperty('--gy', (y * 100).toFixed(0) + '%');
    t.classList.add('on');
  };
  const reset = (t) => { t.style.transform = ''; t.classList.remove('on'); };
  root.addEventListener('pointerdown', (e) => { const t = card(e); if (t) start = { x: e.clientX, y: e.clientY, t }; });
  root.addEventListener('pointermove', (e) => {
    const t = card(e) || (start && start.t);
    if (!t) return;
    const r = t.getBoundingClientRect();
    set(t, Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)));
  });
  // Il tocco apre la carta grande sull'evento «click», che arriva dopo che il dito si è alzato:
  // aprendola prima, sul telefono lo stesso tocco finiva sulla carta grande e la richiudeva subito.
  let moved = 0;
  root.addEventListener('pointerdown', () => { moved = 0; }, true);
  root.addEventListener('pointermove', (e) => { if (start) moved = Math.max(moved, Math.hypot(e.clientX - start.x, e.clientY - start.y)); }, true);
  root.addEventListener('click', (e) => {
    const t = card(e);
    if (!t || moved > 12) return;
    const img = t.querySelector('img');
    const src = (img && (img.currentSrc || img.src)) || '';
    if (src) openZoom(src.replace(/\/(low|high)\.webp$/, '/high.webp').replace(/_SM\.png$/, '_LG.png'));
  });
  const end = (e) => {
    const t = (start && start.t) || card(e);
    start = null;
    if (t) reset(t);
  };
  root.addEventListener('pointerup', end);
  root.addEventListener('pointercancel', end);
  root.addEventListener('pointerleave', end);
  root.addEventListener('pointerout', (e) => { const t = card(e); if (t && !t.contains(e.relatedTarget) && !start) reset(t); });
}
/* La carta a tutto schermo, nella qualità migliore; un tocco la chiude. */
function openZoom(src) {
  if (document.querySelector('.zoom')) return;
  const el = document.createElement('div');
  el.className = 'zoom';
  el.innerHTML = `<img src="${esc(src)}" alt=""><span class="zoom-x">Tocca per chiudere</span>`;
  const at = Date.now();
  el.addEventListener('click', () => { if (Date.now() - at > 350) el.remove(); });
  document.body.appendChild(el);
}

/* ================= FESTE =================
   Quando un'espansione si completa o il Pokédex arriva a 50, 100, 150… Pokémon: un lancio di Pokéball e un messaggio.
   Solo dopo una carta aggiunta da questo telefono (non quando arrivano le carte inserite dall'altro). */
const DEX_STEP = 50;
let msBase = null, msLocalAt = 0;
function msSnapshot() {
  const dex = [...dexOwnedMap().keys()].filter((n) => n <= DEX_TOTAL).length;
  if (!idx.x) return { dex, sets: null };
  const sets = new Set();
  for (const id of new Set(ownedInGroup('x').map((i) => i.setId))) {
    const s = idx.x.byId.get(id);
    if (s && s.official && progressOf('x', id, s.official).base >= s.official) sets.add(id);
  }
  return { dex, sets };
}
const checkMilestones = debounce(() => {
  const now = msSnapshot();
  const base = msBase;
  msBase = now;
  if (!base || Date.now() - msLocalAt > 15000) return;
  const done = now.sets && base.sets ? [...now.sets].filter((id) => !base.sets.has(id)) : [];
  if (done.length) {
    const s = setInfo(done[0]) || { name: done[0], official: 0 };
    return celebrate('Espansione completata!', `${s.name} · ${s.official} su ${s.official}`);
  }
  if (Math.floor(now.dex / DEX_STEP) > Math.floor(base.dex / DEX_STEP)) {
    const n = Math.floor(now.dex / DEX_STEP) * DEX_STEP;
    celebrate(`Pokédex: ${n} Pokémon!`, `${now.dex} su ${numFmt.format(DEX_TOTAL)} · prossimo traguardo ${n + DEX_STEP}`);
  }
}, 1200);
function noteLocalAdd() { msLocalAt = Date.now(); checkMilestones(); }
const BALL_SVG = '<svg viewBox="0 0 26 26" aria-hidden="true"><circle cx="13" cy="13" r="11.5" fill="#fff" stroke="#141414" stroke-width="2"/><path d="M1.5 13a11.5 11.5 0 0 1 23 0Z" fill="#E3350D" stroke="#141414" stroke-width="2"/><circle cx="13" cy="13" r="3.5" fill="#fff" stroke="#141414" stroke-width="2"/></svg>';
function celebrate(title, sub) {
  const old = document.querySelector('.party');
  if (old) old.remove();
  const el = document.createElement('div');
  el.className = 'party';
  let balls = '';
  if (!stillMotion()) for (let i = 0; i < 12; i++) balls += `<i class="ball" style="left:${8 + ((i * 37) % 84)}%;--dx:${((i * 53) % 120) - 60}px;animation-delay:${((i % 6) * 0.08).toFixed(2)}s">${BALL_SVG}</i>`;
  el.innerHTML = `${balls}<div class="party-msg" role="status"><span class="ok">✓</span><span class="t"><b>${esc(title)}</b><span>${esc(sub)}</span></span></div>`;
  document.body.appendChild(el);
  if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
  setTimeout(() => el.classList.add('out'), 2800);
  setTimeout(() => el.remove(), 3200);
}

/* ================= INSTALLA POKEME =================
   In Altro: i passaggi giusti per il telefono che si ha in mano (iPhone con Safari, Android con Chrome),
   o la conferma che PokeME è già installata. Su Android, quando Chrome lo permette, basta un tocco. */
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; if (screen === 'more') renderInstall(); });
window.addEventListener('appinstalled', () => { installPrompt = null; if (screen === 'more') renderInstall(); });
function deviceKind() {
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  return 'pc';
}
const isInstalled = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
function renderInstall() {
  const box = $('install-box');
  if (!box) return;
  const kind = deviceKind();
  const share = navigator.share ? '<button class="btn ghost wide" id="install-share">Manda il link (per esempio a Elena)</button>' : '<button class="btn ghost wide" id="install-copy">Copia il link</button>';
  let html;
  if (isInstalled()) html = '<p class="hint"><b>PokeME è installata su questo telefono.</b> Si apre dall\'icona, anche senza rete: le modifiche fatte senza rete partono da sole quando torna.</p>';
  else if (kind === 'ios') {
    const safari = !/CriOS|FxiOS|EdgiOS|GSA\//.test(navigator.userAgent);
    html = `${safari ? '' : '<p class="hint"><b>Prima apri questa pagina con Safari</b> (copia il link e incollalo in Safari).</p>'}
      <ol class="steps"><li>Tocca <b>Condividi</b> in basso (il quadrato con la freccia in su).</li>
      <li>Scorri e tocca <b>«Aggiungi alla schermata Home»</b>, poi <b>Aggiungi</b>.</li>
      <li>Apri PokeME dalla nuova icona ed entra con la tua email in «Collezione online».</li></ol>
      <p class="hint">Sull'iPhone la vibrazione non c'è; tutto il resto funziona uguale.</p>`;
  } else if (kind === 'android') {
    html = installPrompt
      ? '<button class="btn primary wide" id="install-now">Installa PokeME</button><p class="hint">Compare tra le app con la sua icona e si apre senza le barre del browser.</p>'
      : `<ol class="steps"><li>Apri questa pagina con <b>Chrome</b>.</li><li>Tocca il menu <b>⋮</b> in alto a destra.</li>
        <li>Tocca <b>«Installa app»</b> (o «Aggiungi a schermata Home»), poi conferma.</li></ol>`;
  } else {
    html = installPrompt
      ? '<button class="btn primary wide" id="install-now">Installa PokeME su questo computer</button>'
      : '<p class="hint">PokeME è pensata per il telefono: apri il link dal telefono e segui i passaggi che compaiono qui.</p>';
  }
  box.innerHTML = html + share;
}
async function installAction(e) {
  const t = e.target.closest('button');
  if (!t) return;
  const url = location.origin + location.pathname;
  if (t.id === 'install-now' && installPrompt) {
    installPrompt.prompt();
    try { await installPrompt.userChoice; } catch (err) { /* niente */ }
    installPrompt = null;
    renderInstall();
  } else if (t.id === 'install-share') {
    navigator.share({ title: 'PokeME', text: 'La nostra collezione di carte Pokémon: aprila e installala.', url }).catch(() => {});
  } else if (t.id === 'install-copy') {
    try { await navigator.clipboard.writeText(url); toast('Link copiato.'); } catch (err) { toast(url); }
  }
}

/* ================= AGGIORNAMENTO AUTOMATICO =================
   version.json dice qual è l'ultima versione pubblicata: se è più nuova e non c'è niente di aperto
   la pagina si ricarica da sola; altrimenti compare un avviso. Le carte stanno nel telefono: ricaricare non le tocca. */
async function checkUpdate() {
  if (!navigator.onLine || location.protocol === 'file:') return;
  let latest = 0;
  try { const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' }); latest = Number((await r.json()).version) || 0; } catch (e) { return; }
  if (latest <= APP_VERSION) return;
  const go = () => location.replace(location.pathname + '?v=' + latest);
  let tried = '';
  try { tried = sessionStorage.getItem('pokeme.updateTried'); sessionStorage.setItem('pokeme.updateTried', String(latest)); } catch (e) { /* niente */ }
  if (!layers.length && !add.session.length && tried !== String(latest)) return go();
  $('update-bar').hidden = false;
  $('update-go').onclick = go;
}

/* ================= AVVIO ================= */
function bind() {
  $('nav').addEventListener('click', (e) => { const b = e.target.closest('[data-s]'); if (b) showScreen(b.dataset.s); });
  $('col-q').addEventListener('input', debounce(() => { colLimit = 120; renderCollection(); }, 150));
  $('col-filters').onclick = openFilters;
  $('col-active').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    const k = b.dataset.rm;
    if (colKind === 'sealed') sF[k] = '';
    else colF[k] = typeof colF[k] === 'boolean' ? false : '';
    renderCollection();
  });
  $('col-grid').addEventListener('click', (e) => {
    const f = e.target.closest('[data-vfree]');
    if (f) return openShowPicker(Number(f.dataset.vfree));
    const t = e.target.closest('[data-item]');
    if (!t) return;
    // In vetrina scorrono le carte della vetrina; altrimenti tutte quelle della lista, con ricerca, filtri e ordine.
    const ids = $('screen-collection').classList.contains('vetrina') ? [...$('col-grid').querySelectorAll('[data-item]')].map((b) => b.dataset.item) : colList().map((i) => i.id);
    openItem(t.dataset.item, ids);
  });
  $('install-box').addEventListener('click', installAction);
  $('col-view').addEventListener('click', () => { colView = colView === 'list' ? 'grid' : 'list'; setPref('colView', colView); colLimit = 120; renderCollection(); });
  $('col-kind').addEventListener('click', (e) => { const b = e.target.closest('[data-k]'); if (b && b.dataset.k !== colKind) { colKind = b.dataset.k; setPref('colKind', colKind); colLimit = 120; renderCurrent(); } });
  bindSealedAdd();
  bindBulk();
  bindShops();
  $('totals').addEventListener('click', (e) => { if (e.target.closest('#tot-sets')) showScreen('sets'); else if (e.target.closest('#tot-val')) openValueHistory(); });
  $('sets-back').onclick = () => showScreen('collection');
  bindPhoto();
  $('wish-q').addEventListener('input', debounce(() => { if (wishTab === 'wish') wishQ = $('wish-q').value; else tradeQ = $('wish-q').value; renderWish(); }, 150));
  $('wish-filters').onclick = openWishFilters;
  $('wish-active').addEventListener('click', (e) => {
    const b = e.target.closest('[data-wrm]');
    if (!b) return;
    const F = wishTab === 'wish' ? wishF : tradeF, k = b.dataset.wrm;
    F[k] = typeof F[k] === 'boolean' ? false : '';
    renderWish();
  });
  $('wish-grid').addEventListener('click', (e) => { const t = e.target.closest('[data-item]'); if (t) openItem(t.dataset.item, [...$('wish-grid').querySelectorAll('[data-item]')].map((b) => b.dataset.item)); });
  document.querySelectorAll('.col-tabs').forEach((el) => el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-t]');
    if (!b) return;
    if (b.dataset.t === 'collection') { if (screen !== 'collection') showScreen('collection'); return; }
    wishTab = b.dataset.t;
    if (screen !== 'wish') showScreen('wish'); else renderWish();
  }));
  bindDex();
  $('sets-group').addEventListener('click', (e) => {
    if (e.target.closest('#sets-plus')) {
      const open = setsMore || setsLang !== 'it';
      setsMore = !open;
      if (open) setsLang = 'it';
      renderSets();
      return;
    }
    const b = e.target.closest('[data-l]');
    if (b && b.dataset.l !== setsLang) { setsLang = b.dataset.l; renderSets(); }
  });
  $('sets-list').addEventListener('click', (e) => {
    if (e.target.id === 'sets-all') return openAllSets(setsGroup, (id) => openSet(setsGroup, id));
    const b = e.target.closest('[data-set]');
    if (b) openSet(setsGroup, b.dataset.set);
  });
  // Aggiungi
  $('add-opts').addEventListener('click', (e) => {
    if (e.target.closest('#add-opts-open')) { add.optsOpen = true; renderAddOpts(); return; }
    if (e.target.closest('#add-opts-close')) { add.optsOpen = false; renderAddOpts(); return; }
    const b = e.target.closest('[data-alang],[data-acond],[data-avar],[data-adest]');
    if (!b) return;
    if (b.dataset.alang) {
      const was = groupOf(add.lang);
      add.lang = b.dataset.alang;
      setPref('addLang', add.lang);
      if (groupOf(add.lang) !== was) { add.set = null; add.cards = null; add.cur = null; add.seq++; renderAdd(); runAddSearch(); return; }
      if (add.set) renderAddSet();
      if (add.cur) loadCurDetail(add.cur);
    }
    if (b.dataset.acond) { add.cond = b.dataset.acond; setPref('addCond', add.cond); }
    if (b.dataset.avar) { add.vfix = b.dataset.avar; setPref('addVar', add.vfix); add.curVariant = null; if (add.cur) drawPreview(); }
    if (b.dataset.adest !== undefined) add.dest = b.dataset.adest;
    renderAddOpts();
  });
  $('add-opts').addEventListener('change', (e) => { if (e.target.id === 'add-cond-more') { add.cond = e.target.value; setPref('addCond', add.cond); renderAddOpts(); } });
  $('add-q').addEventListener('input', runAddSearchSoon);
  $('add-results').addEventListener('click', (e) => { const b = e.target.closest('[data-pick],[data-set]'); if (b) chooseSet(b.dataset.pick || b.dataset.set, b.dataset.num); });
  $('add-step-num').addEventListener('click', (e) => {
    if (e.target.id === 'add-change') return backToSets();
    if (e.target.id === 'add-manual') return openManual(e.target.dataset.num);
    const v = e.target.closest('[data-pvar]');
    if (v) { add.curVariant = v.dataset.pvar; drawPreview(); $('add-num').focus(); }
  });
  $('add-num').addEventListener('input', updatePreview);
  $('add-num').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCurrent(); } });
  $('add-go').onclick = addCurrent;
  $('add-kbd').onclick = () => {
    add.alpha = !add.alpha;
    $('add-num').setAttribute('inputmode', add.alpha ? 'text' : 'numeric');
    $('add-kbd').textContent = add.alpha ? '123' : 'ABC';
    $('add-num').blur();
    setTimeout(() => $('add-num').focus(), 30);
  };
  $('add-session').addEventListener('click', (e) => {
    const u = e.target.closest('[data-undo]');
    if (u) return undoSession(u.dataset.undo);
    if (e.target.id === 'add-end') {
      const tot = add.session.reduce((s, r) => s + r.n, 0);
      add.session = [];
      renderSession();
      toast(`Raffica finita: ${tot} ${tot === 1 ? 'carta aggiunta' : 'carte aggiunte'}.`);
    }
  });
  // Altro
  $('place-add').onclick = async () => { await askNewPlace(); renderMore(); };
  $('places-list').addEventListener('click', (e) => {
    const r = e.target.closest('[data-pren]'), d = e.target.closest('[data-pdel]');
    if (r) renamePlace(Number(r.dataset.pren));
    if (d) deletePlace(Number(d.dataset.pdel));
  });
  $('binder-add').onclick = () => {
    const list = state.binders.list;
    const last = list.length ? Math.max(...list.map((x) => x.from)) : 0;
    list.push({ name: `Pokédex ${list.length + 1}`, from: list.length ? Math.min(DEX_TOTAL, last + 1) : 1 });
    saveBinders();
  };
  $('binders-list').addEventListener('change', (e) => {
    const t = e.target, list = state.binders.list;
    if (t.dataset.bname !== undefined) { const v = t.value.trim(); if (v) list[Number(t.dataset.bname)].name = v; saveBinders(); }
    if (t.dataset.bfrom !== undefined) {
      const v = parseInt(t.value, 10);
      if (!(v >= 1 && v <= DEX_TOTAL)) { toast(`Scrivi un numero da 1 a ${DEX_TOTAL}.`); renderBinders(); return; }
      list[Number(t.dataset.bfrom)].from = v; saveBinders();
    }
  });
  $('binders-list').addEventListener('click', (e) => { const d = e.target.closest('[data-bdel]'); if (d) { state.binders.list.splice(Number(d.dataset.bdel), 1); saveBinders(); } });
  $('prices-now').onclick = () => { if (!navigator.onLine) return toast('Serve la connessione.'); refreshPrices(true); };
  $('backup-json').onclick = backupJson;
  $('trade-share').onclick = shareTrade;
  $('backup-csv').onclick = backupCsv;
  $('backup-restore').onclick = () => $('backup-file').click();
  $('backup-file').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreBackup(f); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { checkUpdate(); refreshPrices(false); } });
  window.addEventListener('online', () => refreshPrices(false));
}

async function init() {
  bind();
  await loadStateAsync();
  renderCurrent();
  msBase = msSnapshot();
  loadIndex('x').then(() => { if (msBase && !msBase.sets) msBase = msSnapshot(); renderCurrent(); }).catch(() => {});
  if (state.items.some((i) => i.lang === 'ja')) loadIndex('ja').then(() => renderCurrent()).catch(() => {});
  setTimeout(() => { refreshPrices(false); enrichMissing(); }, 2500);
  // Con i codici delle espansioni si completano le carte senza immagine (Limitless): poi si riprova a completarle.
  loadCodes().then(() => {
    const again = () => { if (enrichBusy) return setTimeout(again, 1500); enrichTried.clear(); enrichMissing().then(() => renderCurrent()); };
    setTimeout(again, 3000);
  }).catch(() => {});
  setTimeout(() => loadShops().then(() => { if (['collection', 'wish', 'shops'].includes(screen)) renderCurrent(); }), 3500);
  checkUpdate();
  // I file dell'app restano sul telefono: si apre anche senza rete (sw.js).
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch((e) => console.warn('[PokeME] service worker', e));
}
init();
