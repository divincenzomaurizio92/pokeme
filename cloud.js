'use strict';
/* PokeME online: accesso con email e password (gli stessi account della Libreria) e sincronizzazione.
   Stessa logica della Libreria: i dati restano anche sul telefono, senza rete l'app funziona,
   e quando la rete torna le modifiche partono da sole.
   La chiave qui sotto è quella pubblica del progetto DR HUB: da sola non apre nulla,
   perché le regole del database lasciano leggere e scrivere solo ai membri della collezione. */
const CLOUD_URL = 'https://yhtdnfxlszkeydlnxwme.supabase.co';
const CLOUD_KEY = 'sb_publishable_y_GGmVv2RD7z83XXgGStDw_0HfaoloX';
const SYNC_KEY = 'pokeme.sync';

let sb = null;
let cloudUser = null;
let cloud = loadSyncState();
let syncTimer = null, syncing = false, syncAgain = false;
let cloudStatus = { kind: 'off', text: '' }; // off | ok | busy | error | offline | denied

function freshSync() { return { col: '', name: '', lastPull: '', synced: {}, placesBase: null, lastSync: 0 }; }
function loadSyncState() {
  try { const s = JSON.parse(localStorage.getItem(SYNC_KEY) || 'null'); if (s && typeof s === 'object') return { ...freshSync(), ...s }; } catch (e) { /* niente */ }
  return freshSync();
}
function saveSyncState() { try { localStorage.setItem(SYNC_KEY, JSON.stringify(cloud)); } catch (e) { /* si riprova al prossimo giro */ } }
/* Firma di un elemento, per sapere se è cambiato dall'ultimo invio. Con la foto (qualche decina di KB) si salva
   un'impronta corta invece di tutto il testo, per non riempire la memoria del telefono. */
function hashStr(str) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}
const itemSig = (i) => { const j = JSON.stringify(i); return i && i.photo ? 'h:' + j.length + ':' + hashStr(j) : j; };

function setCloudStatus(kind, text) {
  cloudStatus = { kind, text };
  const dot = $('sync-dot');
  dot.className = 'sync-dot ' + (cloudReady() || kind === 'denied' ? kind : 'off');
  dot.title = text || (kind === 'ok' ? 'Sincronizzato' : 'Non collegato');
  if (screen === 'more') renderCloud();
}
function cloudReady() { return Boolean(sb && cloudUser && cloud.col); }

/* Ogni salvataggio sul telefono fa partire, poco dopo, l'invio al database. */
function scheduleSync(delay) {
  if (!cloudReady()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(syncNow, delay == null ? 2500 : delay);
}

async function syncNow() {
  await stateReady; // mai sincronizzare prima di aver letto i dati del telefono
  if (!cloudReady()) return;
  if (!navigator.onLine) return setCloudStatus('offline', 'Senza connessione: le modifiche partono appena torna la rete.');
  if (syncing) { syncAgain = true; return; }
  syncing = true;
  setCloudStatus('busy', 'Sincronizzo…');
  try {
    let changed = await pullItems();
    if (await syncPlaces()) changed = true;
    await pushItems();
    cloud.lastSync = Date.now();
    saveSyncState();
    setCloudStatus('ok', '');
    if (changed) renderCurrent();
  } catch (e) {
    console.warn('[PokeME] sincronizzazione', e);
    setCloudStatus('error', 'Sincronizzazione non riuscita: riprovo tra poco.');
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncNow, 30000);
  } finally {
    syncing = false;
    if (syncAgain) { syncAgain = false; scheduleSync(500); }
  }
}

/* Scarica ciò che è cambiato dall'ultima volta. Una scheda cambiata solo altrove: vince quella.
   Cambiata su entrambi i telefoni: vince la modifica più recente. */
async function pullItems() {
  let changed = false, maxAt = cloud.lastPull || '', from = 0;
  const since = cloud.lastPull ? new Date(new Date(cloud.lastPull).getTime() - 10000).toISOString() : '';
  for (;;) {
    let q = sb.from('pokemon_items').select('id,data,deleted,updated_at').eq('collection_id', cloud.col).order('updated_at').range(from, from + 499);
    if (since) q = q.gt('updated_at', since);
    const { data, error } = await q;
    if (error) throw error;
    for (const r of data) {
      if (r.updated_at > maxAt) maxAt = r.updated_at;
      const i = state.items.findIndex((x) => x.id === r.id);
      const local = i >= 0 ? state.items[i] : null;
      const untouched = local && itemSig(local) === cloud.synced[r.id];
      if (r.deleted) {
        if (local && (untouched || (local.updatedAt || 0) <= ((r.data && r.data.deletedAt) || 0))) { state.items.splice(i, 1); changed = true; }
        if (!local || untouched) delete cloud.synced[r.id];
        continue;
      }
      const remote = r.data;
      if (!local) {
        if (cloud.synced[r.id] !== undefined) continue; // eliminata qui e non ancora inviata
        state.items.push(remote); changed = true;
      } else if (itemSig(local) === itemSig(remote)) {
        // già uguale
      } else if (untouched || (remote.updatedAt || remote.addedAt || 0) > (local.updatedAt || local.addedAt || 0)) {
        state.items[i] = remote; changed = true;
      } else {
        continue; // la versione di questo telefono è più recente: partirà con l'invio
      }
      cloud.synced[r.id] = itemSig(remote);
    }
    if (data.length < 500) break;
    from += 500;
  }
  cloud.lastPull = maxAt;
  if (changed) persistState();
  return changed;
}

async function pushItems() {
  const rows = [];
  for (const it of state.items) {
    const sig = itemSig(it);
    if (cloud.synced[it.id] !== sig) rows.push([{ collection_id: cloud.col, id: it.id, data: it, deleted: false }, sig]);
  }
  const ids = new Set(state.items.map((i) => i.id));
  for (const id of Object.keys(cloud.synced)) {
    if (!ids.has(id)) rows.push([{ collection_id: cloud.col, id, data: { id, deletedAt: Date.now() }, deleted: true }, undefined]);
  }
  for (let i = 0; i < rows.length; i += 100) {
    const chunk = rows.slice(i, i + 100);
    const { error } = await sb.from('pokemon_items').upsert(chunk.map(([r]) => r), { onConflict: 'collection_id,id' });
    if (error) throw error;
    for (const [r, sig] of chunk) { if (sig === undefined) delete cloud.synced[r.id]; else cloud.synced[r.id] = sig; }
    saveSyncState();
  }
}

/* Posizioni: si confronta ogni telefono con l'ultima versione sincronizzata («base»).
   Ciò che è stato aggiunto da una parte si aggiunge, ciò che è stato tolto o rinominato sparisce anche dall'altra. */
async function syncPlaces() {
  const { data, error } = await sb.from('pokemon_collections').select('settings').eq('id', cloud.col).single();
  if (error) throw error;
  const remoteSettings = data.settings || {};
  const R = Array.isArray(remoteSettings.places) ? remoteSettings.places : null;
  const L = state.places;
  let merged;
  if (!R) merged = [...L];
  else if (!cloud.placesBase) merged = [...R, ...L.filter((x) => !R.includes(x))];
  else {
    const B = cloud.placesBase;
    const removed = B.filter((x) => !L.includes(x));
    const added = L.filter((x) => !B.includes(x) && !R.includes(x));
    merged = [...R.filter((x) => !removed.includes(x)), ...added];
  }
  let localChanged = JSON.stringify(merged) !== JSON.stringify(L);
  if (localChanged) state.places = merged;
  // Raccoglitori del Pokédex: vince l'ultima modifica.
  const RB = remoteSettings.binders && Array.isArray(remoteSettings.binders.list) ? remoteSettings.binders : null;
  const binders = RB && (RB.at || 0) > (state.binders.at || 0) ? RB : state.binders;
  if (binders !== state.binders) { state.binders = binders; localChanged = true; }
  // Prodotti nascosti nei Negozi: per ogni prodotto vince l'ultima modifica.
  const RH = remoteSettings.hidden && typeof remoteSettings.hidden === 'object' ? remoteSettings.hidden : {};
  const hidden = { ...RH };
  for (const [k, v] of Object.entries(state.hidden || {})) if (v && (!hidden[k] || (v.at || 0) > (hidden[k].at || 0))) hidden[k] = v;
  if (JSON.stringify(hidden) !== JSON.stringify(state.hidden || {})) { state.hidden = hidden; localChanged = true; }
  // Aperture di bustine: per ogni apertura vince l'ultima modifica (anche l'eliminazione, che resta come { del: true }).
  const RO = remoteSettings.openings && typeof remoteSettings.openings === 'object' ? remoteSettings.openings : {};
  const openings = { ...RO };
  for (const [k, v] of Object.entries(state.openings || {})) if (v && (!openings[k] || (v.at || 0) > (openings[k].at || 0))) openings[k] = v;
  if (JSON.stringify(openings) !== JSON.stringify(state.openings || {})) { state.openings = openings; localChanged = true; }
  if (localChanged) persistState();
  if (!R || JSON.stringify(merged) !== JSON.stringify(R) || JSON.stringify(binders) !== JSON.stringify(RB) || JSON.stringify(hidden) !== JSON.stringify(RH) || JSON.stringify(openings) !== JSON.stringify(RO)) {
    const { error: e2 } = await sb.from('pokemon_collections').update({ settings: { ...remoteSettings, places: merged, binders, hidden, openings } }).eq('id', cloud.col);
    if (e2) throw e2;
  }
  cloud.placesBase = [...merged];
  return localChanged;
}

/* ---------- Accesso ---------- */
async function cloudJoin() {
  const { data, error } = await sb.rpc('pokemon_join');
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row || !row.collection_id) {
    cloud.col = '';
    saveSyncState();
    setCloudStatus('denied', 'Questa email non è tra quelle della famiglia. Chiedi a Maurizio di aggiungerla.');
    return false;
  }
  if (cloud.col && cloud.col !== row.collection_id) cloud = freshSync();
  cloud.col = row.collection_id;
  cloud.name = row.name || '';
  saveSyncState();
  return true;
}

async function cloudSignIn() {
  const email = $('cloud-email').value.trim().toLowerCase();
  const password = $('cloud-pass').value;
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast('Scrivi un indirizzo email valido.');
  if (!password) return toast('Scrivi la password.');
  const btn = $('cloud-login');
  btn.disabled = true;
  btn.textContent = 'Entro…';
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  btn.disabled = false;
  btn.textContent = 'Entra';
  if (error) {
    return toast(/invalid|credentials/i.test(error.message) ? 'Email o password sbagliate.'
      : /rate|too many/i.test(error.message) ? 'Troppi tentativi: riprova tra qualche minuto.'
      : 'Accesso non riuscito: ' + error.message);
  }
  cloudUser = data.user;
  try {
    if (await cloudJoin()) { toast('Collegato: sincronizzo la collezione…'); await syncNow(); toast('Collezione sincronizzata.'); }
  } catch (e) { setCloudStatus('error', 'Collegato, ma la collezione online non risponde: riprovo tra poco.'); scheduleSync(15000); }
  renderCloud();
}

async function cloudSignOut() {
  if (!window.confirm('Uscire? Le carte restano su questo telefono, ma smettono di sincronizzarsi finché non rientri.')) return;
  await sb.auth.signOut();
  cloudUser = null;
  cloud.col = '';
  saveSyncState();
  setCloudStatus('off', '');
  renderCloud();
}

function renderCloud() {
  const box = $('cloud-box');
  if (!box) return;
  if (!sb) { box.innerHTML = '<p class="hint">La parte online non si è caricata: controlla la connessione e riapri l\'app.</p>'; return; }
  if (!cloudUser) {
    box.innerHTML = `<p class="hint">Entra con la stessa email e password della Libreria: la collezione sarà la stessa su tutti i vostri telefoni. Si fa una volta sola.</p>
      <div class="field"><input id="cloud-email" type="email" inputmode="email" autocomplete="username" placeholder="La tua email" aria-label="La tua email"></div>
      <div class="field"><input id="cloud-pass" type="password" autocomplete="current-password" placeholder="Password" aria-label="Password"></div>
      <button class="btn primary wide" id="cloud-login">Entra</button>`;
    return;
  }
  const when = cloud.lastSync ? new Date(cloud.lastSync).toLocaleString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : 'mai';
  const status = ['denied', 'error', 'offline'].includes(cloudStatus.kind) ? cloudStatus.text
    : cloudStatus.kind === 'busy' ? 'Sincronizzo…' : 'Tutto sincronizzato · ultimo controllo: ' + when;
  box.innerHTML = `<p class="cloud-who">${esc(cloud.name || cloudUser.email)} <small>${esc(cloudUser.email)}</small></p>
    <p class="hint">${esc(status)}</p>
    <div class="row"><button class="btn ghost" id="cloud-sync" style="flex:1">Sincronizza adesso</button><button class="btn ghost" id="cloud-out">Esci</button></div>`;
}

function initCloud() {
  if (!window.supabase || !window.supabase.createClient) { renderCloud(); return; }
  sb = window.supabase.createClient(CLOUD_URL, CLOUD_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'pokeme.auth' },
  });
  $('cloud-box').addEventListener('click', (e) => {
    if (e.target.closest('#cloud-login')) cloudSignIn();
    else if (e.target.closest('#cloud-sync')) syncNow();
    else if (e.target.closest('#cloud-out')) cloudSignOut();
  });
  $('cloud-box').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (e.target.id === 'cloud-email') $('cloud-pass').focus();
    if (e.target.id === 'cloud-pass') cloudSignIn();
  });
  sb.auth.getSession().then(async ({ data }) => {
    cloudUser = data.session ? data.session.user : null;
    if (!cloudUser) return renderCloud();
    // Con l'accesso pronto: errori in attesa e foto in coda partono.
    if (typeof flushErrors === 'function') flushErrors();
    if (typeof runPhQueue === 'function') runPhQueue();
    try { if (await cloudJoin()) syncNow(); } catch (e) { setCloudStatus('error', 'La collezione online non risponde: riprovo tra poco.'); scheduleSync(15000); }
  });
  sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT') { cloudUser = null; renderCloud(); }
    else if (session) cloudUser = session.user;
  });
  window.addEventListener('online', () => scheduleSync(500));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') scheduleSync(300); });
  setInterval(() => { if (document.visibilityState === 'visible') scheduleSync(0); }, 60000);
}

initCloud();
