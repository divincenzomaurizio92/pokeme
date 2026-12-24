// PokeME · funzione «pokemon-valore» (21/12/2026: i Desideri usano il «Da» di Cardmarket se la condizione voluta è GD o peggio;
// 24/12/2026: 📈 📉 📗 non partono più su Telegram, si leggono solo nel riepilogo della domenica).
// La chiama pg_cron ogni ora con l'intestazione x-cron-key (la chiave sta nel Vault, «pokemon_cron_key»), e decide da sola cosa fare:
//  · di notte, dalle 5 (ora di Roma), una volta al giorno: valore della collezione in pokemon_value_history
//    (carte con i prezzi Cardmarket da TCGdex, come nell'app; sigillati: prezzo Cardmarket del prodotto collegato, poi negozi collegati
//    solo se disponibili, poi valore scritto a mano, poi prezzo pagato). Prima scarica il listino Cardmarket dei sigillati
//    (file pubblici di Cardmarket, aggiornati verso le 3) e lo salva in pokemon_cm_sealed, che l'app usa per collegarli;
//    e avvisi sulle carte (in pokemon_alerts: le manda pokemon-negozi, di notte restano per le 8), al massimo uno per carta a settimana:
//    📈 salita molto, 📉 crollata (solo carte da almeno 10 €; lo stesso per i sigillati collegati a Cardmarket), 🎯 desiderio sotto il prezzo massimo scritto nell'app (tendenza; il «Da» se la condizione voluta è GD o peggio),
//    📗 desiderio di un Pokémon che manca nel Pokédex sceso di prezzo (almeno −15% e −1 € in una settimana);
//  · la domenica dalle 5: la copia di sicurezza di carte, sigillati e impostazioni in pokemon_backups (si tengono le ultime 8);
//  · la domenica dalle 20: il riepilogo della settimana su Telegram (carte, Pokémon nuovi, valore, carte salite, offerte dei negozi).
// Body facoltativo: {"forza": "notte"}, {"forza": "copia"}, {"forza": "domenica"} o {"forza": "cardmarket"} (solo il listino) per provarle subito;
// {"prova": true} con "forza" → risponde senza salvare né mandare.
const SB = Deno.env.get("SUPABASE_URL")!, SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json" };
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`${path.split("?")[0]} ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const out = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const money = (n: number | null | undefined) => (n === null || n === undefined ? "?" : n.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €");
const signed = (n: number) => (n >= 0 ? "+" : "−") + money(Math.abs(n));
const DEX_TOTAL = 1025;
// Una carta «sale molto» se in una settimana guadagna almeno il 30% e almeno 2 €.
const RISE_PCT = 0.3, RISE_EUR = 2;
// Una carta «crolla» se valeva almeno 10 € e in una settimana perde almeno il 30%.
const FALL_PCT = 0.3, FALL_MIN = 10;
// Un desiderio che riempirebbe il Pokédex «scende» se in una settimana perde almeno il 15% e almeno 1 €.
const DEX_PCT = 0.15, DEX_EUR = 1;

function rome(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { hour: Number(p.hour), day: `${p.year}-${p.month}-${p.day}`, sunday: p.weekday === "Sun" };
}
const dayMinus = (day: string, n: number) => { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
// Il lunedì della settimana del giorno: serve per mandare al massimo un avviso per carta a settimana.
const weekOf = (day: string) => { const d = new Date(day + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const cmLink = (name: string) => `https://www.cardmarket.com/it/Pokemon/Products/Search?searchString=${encodeURIComponent(name)}`;
const dayIt = (day: string) => { const [, m, d] = day.split("-"); return `${Number(d)}/${Number(m)}`; };

async function chatId(): Promise<number | null> {
  const r = await db("budget_telegram_users?select=telegram_id&person=eq.Maurizio&enabled=eq.true&limit=1");
  return r?.[0]?.telegram_id ? Number(r[0].telegram_id) : null;
}
async function telegram(text: string): Promise<boolean> {
  const tok = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = await chatId();
  if (!tok || !chat) { console.log(JSON.stringify({ telegram: "manca il bot o il numero" })); return false; }
  const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000), disable_web_page_preview: true }) });
  if (!r.ok) { console.log(JSON.stringify({ telegram: r.status, testo: (await r.text()).slice(0, 200) })); return false; }
  return true;
}
async function addAlert(kind: string, key: string, text: string, sent = false) {
  await db("pokemon_alerts?on_conflict=dedupe_key", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify([{ kind, dedupe_key: key, text, sent_at: sent ? new Date().toISOString() : null }]) });
}
async function allItems(col: string) {
  const list: any[] = [];
  for (let off = 0; ; off += 1000) {
    const part = await db(`pokemon_items?select=id,data&collection_id=eq.${col}&deleted=eq.false&order=id&limit=1000&offset=${off}`);
    list.push(...(part || []));
    if (!part || part.length < 1000) break;
  }
  return list.map((r) => ({ id: r.id, ...r.data }));
}
const isSealed = (i: any) => i.kind === "sealed";
const ownedCards = (items: any[]) => items.filter((i) => !i.list && !isSealed(i));
const ownedSealed = (items: any[]) => items.filter((i) => !i.list && isSealed(i));
const wishAll = (items: any[]) => items.filter((i) => i.list === "wish" && !isSealed(i) && i.card);
const wishCards = (items: any[]) => wishAll(items).filter((i) => Number(i.max) > 0);
const GOOD_CONDS = ["MT", "NM", "EX"];
const priceKey = (i: any) => `${i.card}|${i.variant === "reverse" ? "r" : "n"}`;

// Prezzi Cardmarket da TCGdex, come nell'app: «reverse» usa il prezzo reverse holo, le altre quello della carta.
// Con «l:» davanti il «Da» (offerta più bassa, di qualsiasi lingua e condizione): solo per i Desideri, non si salva nello storico.
async function cardPrices(cards: any[]) {
  const ids = [...new Set(cards.map((i) => (i.lang === "ja" ? "ja|" : "en|") + i.card))];
  const raw = new Map<string, any>();
  let k = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (k < ids.length) {
      const key = ids[k++];
      const [l, id] = [key.slice(0, 2), key.slice(3)];
      try {
        const r = await fetch(`https://api.tcgdex.net/v2/${l}/cards/${encodeURIComponent(id)}`);
        if (r.ok) { const d = await r.json(); raw.set(id, d?.pricing?.cardmarket || null); }
      } catch { /* si riprova domani */ }
    }
  }));
  const prices: Record<string, number> = {};
  for (const i of cards) {
    const cm = raw.get(i.card);
    if (!cm) continue;
    const v = i.variant === "reverse" ? (cm["trend-holo"] || cm["avg-holo"]) : (cm.trend || cm.avg);
    if (v) prices[priceKey(i)] = Math.round(v * 100) / 100;
    const lo = i.variant === "reverse" ? cm["low-holo"] : cm.low;
    if (lo) prices["l:" + priceKey(i)] = Math.round(lo * 100) / 100;
  }
  return prices;
}
// ---------- Listino Cardmarket dei sigillati ----------
// Due file pubblici di Cardmarket per i Pokémon (gioco 6): l'elenco dei prodotti non singoli (sigillati) e il listino prezzi di tutto.
// Il listino pesa circa 16 MB: si leggono solo le voci dei sigillati, una per una, senza trasformare tutto il file.
const CM = "https://downloads.s3.cardmarket.com/productCatalog";
const cmPrice = (r: any) => (r ? Number(r.trend) || Number(r.avg) || Number(r.low) || null : null);
async function cmSealedUpdate(dry: boolean) {
  const pl = await fetch(`${CM}/productList/products_nonsingles_6.json`);
  if (!pl.ok) throw new Error(`Cardmarket prodotti ${pl.status}`);
  const prods: any[] = (await pl.json())?.products || [];
  const ids = new Set(prods.map((p) => Number(p.idProduct)));
  const pg = await fetch(`${CM}/priceGuide/price_guide_6.json`);
  if (!pg.ok) throw new Error(`Cardmarket listino ${pg.status}`);
  const txt = await pg.text();
  const g = new Map<number, any>();
  for (const m of txt.matchAll(/\{"idProduct":(\d+),[^{}]*\}/g)) { const id = Number(m[1]); if (ids.has(id)) { try { g.set(id, JSON.parse(m[0])); } catch { /* voce rovinata */ } } }
  const now = new Date().toISOString();
  const rows = prods.map((p) => { const o = g.get(Number(p.idProduct)) || {}; return { id_product: Number(p.idProduct), name: String(p.name || ""), category: p.categoryName || null, id_expansion: p.idExpansion ?? null, trend: o.trend ?? null, low: o.low ?? null, avg: o.avg ?? null, updated_at: now }; });
  if (!dry) for (let i = 0; i < rows.length; i += 1000) await db("pokemon_cm_sealed?on_conflict=id_product", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(rows.slice(i, i + 1000)) });
  return new Map(rows.map((r) => [r.id_product, r]));
}
// Il listino una volta sola per giro; se Cardmarket non risponde si usa l'ultimo salvato.
let cmCache: Map<number, any> | null = null, cmNote = "";
async function cmSealed(dry: boolean) {
  if (cmCache) return cmCache;
  try { cmCache = await cmSealedUpdate(dry); cmNote = `aggiornato: ${cmCache.size} prodotti`; }
  catch (e) {
    cmNote = `non aggiornato (${String(e).slice(0, 80)}), uso l'ultimo salvato`;
    const rows: any[] = [];
    for (let off = 0; ; off += 1000) { const part = await db(`pokemon_cm_sealed?select=id_product,name,trend,low,avg&order=id_product&limit=1000&offset=${off}`); rows.push(...(part || [])); if (!part || part.length < 1000) break; }
    cmCache = new Map(rows.map((r) => [Number(r.id_product), r]));
  }
  return cmCache;
}
async function sealedUnits(sealed: any[], cm: Map<number, any>) {
  const links = sealed.flatMap((i) => (i.links || []).map((l: any) => `${l.shop}:${l.pid}`));
  const prods = new Map<string, any>();
  const byShop = new Map<string, string[]>();
  for (const k of new Set(links)) { const [s, ...p] = k.split(":"); if (!byShop.has(s)) byShop.set(s, []); byShop.get(s)!.push(p.join(":")); }
  for (const [s, pids] of byShop) {
    const rows = await db(`pokemon_shop_products?select=shop,pid,price,available&shop=eq.${encodeURIComponent(s)}&pid=in.(${pids.map((p) => `"${p.replace(/"/g, "")}"`).join(",")})`);
    for (const r of rows || []) prods.set(`${r.shop}:${r.pid}`, r);
  }
  // Come nell'app (sealedUnit): Cardmarket, poi negozi solo se disponibili (il prezzo di un esaurito è il vecchio listino), poi a mano, poi pagato.
  return (i: any) => {
    const c = i.cm ? cmPrice(cm.get(Number(i.cm))) : null;
    if (c) return c;
    const av = (i.links || []).map((l: any) => prods.get(`${l.shop}:${l.pid}`)).filter((p: any) => p && p.price != null && p.available);
    if (av.length) return Math.min(...av.map((p: any) => Number(p.price)));
    return i.value != null ? Number(i.value) : i.paid != null ? Number(i.paid) : null;
  };
}
const dexOf = (cards: any[]) => new Set(cards.map((i) => Number(i.dex) || 0).filter((n) => n > 0 && n <= DEX_TOTAL));

// ---------- Di notte: il valore del giorno e le carte salite ----------
async function night(col: string, day: string, dry: boolean) {
  const items = await allItems(col);
  const cards = ownedCards(items), sealed = ownedSealed(items), wishes = wishCards(items);
  // Desideri di Pokémon che mancano nel Pokédex: i loro prezzi si salvano con «w:» davanti, per il confronto della settimana dopo.
  const owned = dexOf(cards);
  const dexWishes = wishAll(items).filter((i) => Number(i.dex) > 0 && Number(i.dex) <= DEX_TOTAL && !owned.has(Number(i.dex)));
  const all = await cardPrices([...cards, ...wishes, ...dexWishes]);
  const prices: Record<string, number> = {};
  for (const i of cards) if (all[priceKey(i)]) prices[priceKey(i)] = all[priceKey(i)];
  for (const i of dexWishes) if (all[priceKey(i)]) prices["w:" + priceKey(i)] = all[priceKey(i)];
  const cm = await cmSealed(dry);
  const unitS = await sealedUnits(sealed, cm);
  // Prezzi Cardmarket dei sigillati collegati, con «s:» davanti: servono al grafico e agli avvisi della settimana dopo.
  for (const i of sealed) { const c = i.cm ? cmPrice(cm.get(Number(i.cm))) : null; if (c) prices["s:" + i.cm] = Math.round(c * 100) / 100; }
  const valueCards = cards.reduce((s, i) => s + (prices[priceKey(i)] || 0) * (Number(i.qty) || 1), 0);
  const valueSealed = sealed.reduce((s, i) => s + (unitS(i) || 0) * (Number(i.qty) || 1), 0);
  const row = { collection_id: col, day, value_cards: Math.round(valueCards * 100) / 100, value_sealed: Math.round(valueSealed * 100) / 100,
    cards: cards.reduce((s, i) => s + (Number(i.qty) || 1), 0), sealed: sealed.reduce((s, i) => s + (Number(i.qty) || 1), 0), dex: dexOf(cards).size, prices };
  // Carte salite o crollate: confronto con il valore di una settimana fa (o il giorno più vicino prima, fino a 10 giorni).
  const old = (await db(`pokemon_value_history?select=day,prices&collection_id=eq.${col}&day=lte.${dayMinus(day, 7)}&day=gte.${dayMinus(day, 10)}&order=day.desc&limit=1`))?.[0];
  const week = weekOf(day);
  const rises: string[] = [], falls: string[] = [], wished: string[] = [], dexed: string[] = [];
  const label = (i: any) => `${i.name} (${i.setName || i.setId} ${i.n}${i.variant === "reverse" ? ", reverse" : ""})`;
  if (old) {
    const seen = new Set<string>();
    for (const i of cards) {
      const k = priceKey(i);
      if (seen.has(k)) continue;
      seen.add(k);
      const a = Number(old.prices?.[k]), b = prices[k];
      if (a > 0 && b && b - a >= RISE_EUR && b >= a * (1 + RISE_PCT)) {
        const txt = `📈 ${label(i)} è salita del ${Math.round((b / a - 1) * 100)}% in una settimana: ${money(a)} → ${money(b)}`;
        rises.push(txt);
        if (!dry) await addAlert("rise", `rise:${col}:${k}:${week}`, txt, true);
      } else if (a >= FALL_MIN && b && b <= a * (1 - FALL_PCT)) {
        const txt = `📉 ${label(i)} è scesa del ${Math.round((1 - b / a) * 100)}% in una settimana: ${money(a)} → ${money(b)}`;
        falls.push(txt);
        if (!dry) await addAlert("fall", `fall:${col}:${k}:${week}`, txt, true);
      }
    }
  }
  // Sigillati collegati a Cardmarket: saliti o crollati, con le stesse soglie delle carte.
  if (old) {
    const seenS = new Set<string>();
    for (const i of sealed) {
      if (!i.cm || seenS.has(String(i.cm))) continue;
      seenS.add(String(i.cm));
      const k = "s:" + i.cm, a = Number(old.prices?.[k]), b = prices[k];
      const nome = `📦 ${i.name}`;
      if (a > 0 && b && b - a >= RISE_EUR && b >= a * (1 + RISE_PCT)) {
        const txt = `📈 ${nome} è salito del ${Math.round((b / a - 1) * 100)}% in una settimana: ${money(a)} → ${money(b)}`;
        rises.push(txt);
        if (!dry) await addAlert("rise", `rise:${col}:${k}:${week}`, txt, true);
      } else if (a >= FALL_MIN && b && b <= a * (1 - FALL_PCT)) {
        const txt = `📉 ${nome} è sceso del ${Math.round((1 - b / a) * 100)}% in una settimana: ${money(a)} → ${money(b)}`;
        falls.push(txt);
        if (!dry) await addAlert("fall", `fall:${col}:${k}:${week}`, txt, true);
      }
    }
  }
  // Desideri: il prezzo di oggi è sotto il prezzo massimo scritto nell'app. Come nell'app (wishCardPrice): con MT, NM, EX la tendenza
  // (il «Da» può essere una copia rovinata); con GD o peggio l'offerta più bassa («Da»), se c'è.
  for (const i of wishes) {
    const lo = GOOD_CONDS.includes(i.cond) ? 0 : all["l:" + priceKey(i)], b = lo || all[priceKey(i)], max = Number(i.max);
    if (!b || b > max) continue;
    const txt = `🎯 ${label(i)} è sotto il vostro prezzo massimo: oggi ${lo ? "si trova da" : "costa"} ${money(b)} (massimo ${money(max)})\n${cmLink(i.name)}`;
    wished.push(txt);
    if (!dry) await addAlert("wish", `wish:${col}:${i.id}:${week}`, txt);
  }
  // Pokédex: un desiderio che manca nel Pokédex è sceso di prezzo rispetto a una settimana fa.
  if (old) {
    for (const i of dexWishes) {
      const k = priceKey(i), a = Number(old.prices?.["w:" + k]), b = all[k];
      if (!(a > 0) || !b || a - b < DEX_EUR || b > a * (1 - DEX_PCT)) continue;
      const txt = `📗 ${label(i)} manca nel Pokédex (#${i.dex}) ed è scesa del ${Math.round((1 - b / a) * 100)}% in una settimana: ${money(a)} → ${money(b)}\n${cmLink(i.name)}`;
      dexed.push(txt);
      if (!dry) await addAlert("dex", `dex:${col}:${i.id}:${week}`, txt, true);
    }
  }
  if (!dry) await db("pokemon_value_history?on_conflict=collection_id,day", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify([row]) });
  return { cardmarket: cmNote, sigillati_cardmarket: sealed.filter((i) => i.cm && prices["s:" + i.cm]).length, carte: row.cards, prezzi: Object.keys(prices).length, valore_carte: row.value_cards, valore_sigillati: row.value_sealed, pokedex: row.dex, salite: rises, scese: falls, desideri: wished, pokedex_scese: dexed, desideri_pokedex: dexWishes.length };
}

// ---------- Domenica mattina: la copia di sicurezza ----------
const KEEP_BACKUPS = 8;
async function backup(col: string, day: string, dry: boolean) {
  const items = await allItems(col);
  const settings = (await db(`pokemon_collections?select=settings&id=eq.${col}`))?.[0]?.settings || {};
  const data = { app: "PokeME", version: 0, exportedAt: new Date().toISOString(), copia: day, items,
    places: settings.places || [], binders: settings.binders || {}, hidden: settings.hidden || {}, openings: settings.openings || {} };
  if (dry) return { schede: items.length, kb: Math.round(JSON.stringify(data).length / 1024) };
  await db("pokemon_backups?on_conflict=collection_id,day", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify([{ collection_id: col, day, items: items.length, data }]) });
  const old = (await db(`pokemon_backups?select=id&collection_id=eq.${col}&order=day.desc&offset=${KEEP_BACKUPS}`)) || [];
  if (old.length) await db(`pokemon_backups?id=in.(${old.map((r: any) => r.id).join(",")})`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
  return { schede: items.length, tolte: old.length };
}

// ---------- Domenica sera: il riepilogo della settimana ----------
async function sunday(col: string, day: string, dry: boolean) {
  const items = await allItems(col);
  const since = Date.parse(dayMinus(day, 7) + "T00:00:00+01:00");
  const cards = ownedCards(items), sealed = ownedSealed(items);
  const newCards = cards.filter((i) => Number(i.addedAt) >= since);
  const before = dexOf(cards.filter((i) => !(Number(i.addedAt) >= since)));
  const newDex = new Map<number, string>();
  for (const i of newCards.sort((a, b) => Number(a.dex) - Number(b.dex))) { const n = Number(i.dex) || 0; if (n > 0 && n <= DEX_TOTAL && !before.has(n) && !newDex.has(n)) newDex.set(n, String(i.name || "").replace(/[-\s]?(ex|EX|GX|V|VMAX|VSTAR)$/, "")); }
  const newSealed = sealed.filter((i) => Number(i.addedAt) >= since);
  const hist = (await db(`pokemon_value_history?select=day,value_cards,value_sealed,dex,prices&collection_id=eq.${col}&day=gte.${dayMinus(day, 10)}&order=day.desc`)) || [];
  const now = hist[0], prev = hist.find((h: any) => h.day <= dayMinus(day, 7));
  const r: string[] = [`📊 PokeME · la settimana dal ${dayIt(dayMinus(day, 6))} al ${dayIt(day)}`, ""];
  r.push(`🃏 Carte inserite: ${newCards.reduce((s, i) => s + (Number(i.qty) || 1), 0)} (in tutto ${cards.reduce((s, i) => s + (Number(i.qty) || 1), 0)})`);
  r.push(`⭐ Pokémon nuovi nel Pokédex: ${newDex.size} → ${dexOf(cards).size} su ${DEX_TOTAL.toLocaleString("it-IT")}`);
  if (newDex.size) r.push(`   ${[...newDex.values()].slice(0, 15).join(", ")}${newDex.size > 15 ? ` e altri ${newDex.size - 15}` : ""}`);
  if (newSealed.length) r.push(`📦 Sigillati aggiunti: ${newSealed.reduce((s, i) => s + (Number(i.qty) || 1), 0)}`);
  if (now) {
    const dc = prev ? ` (${signed(Number(now.value_cards) - Number(prev.value_cards))} in una settimana)` : "";
    const ds = prev ? ` (${signed(Number(now.value_sealed) - Number(prev.value_sealed))})` : "";
    r.push("", `💶 Valore delle carte: ${money(Number(now.value_cards))}${dc}`);
    if (Number(now.value_sealed) > 0) r.push(`💶 Valore dei sigillati: ${money(Number(now.value_sealed))}${ds}`);
    if (prev) {
      const ups: [number, string][] = [];
      const seen = new Set<string>();
      for (const i of cards) {
        const k = priceKey(i);
        if (seen.has(k)) continue;
        seen.add(k);
        const a = Number(prev.prices?.[k]), b = Number(now.prices?.[k]);
        if (a > 0 && b > a && b - a >= 0.5) ups.push([b / a, `• ${i.name} ${i.n}: ${money(a)} → ${money(b)} (+${Math.round((b / a - 1) * 100)}%)`]);
      }
      if (ups.length) r.push("", "📈 Le carte salite di più:", ...ups.sort((x, y) => y[0] - x[0]).slice(0, 3).map((x) => x[1]));
    }
  }
  // Gli avvisi sulle carte arrivati in settimana.
  const cardAlerts = (await db(`pokemon_alerts?select=kind,text&kind=in.(rise,fall,wish,dex,card)&created_at=gte.${encodeURIComponent(new Date(since).toISOString())}&order=id.asc&limit=200`)) || [];
  if (cardAlerts.length) {
    const n = (k: string) => cardAlerts.filter((a: any) => a.kind === k).length;
    const parts = [n("rise") && `${n("rise")} salite`, n("fall") && `${n("fall")} scese`, n("wish") && `${n("wish")} desideri sotto il prezzo massimo`,
      n("dex") && `${n("dex")} desideri per il Pokédex scesi`, n("card") && `${n("card")} desideri in vendita nei negozi`].filter(Boolean);
    r.push("", `🔔 Avvisi sulle carte in settimana: ${parts.join(", ")}`);
    // Salite, discese e desideri del Pokédex non arrivano più durante la settimana (24/12/2026): qui per esteso, senza i link.
    const quiet = cardAlerts.filter((a: any) => ["rise", "fall", "dex"].includes(a.kind)).map((a: any) => String(a.text).split("\n")[0]);
    if (quiet.length) r.push(...quiet.slice(0, 12), ...(quiet.length > 12 ? [`… e altri ${quiet.length - 12}`] : []));
  }
  // Offerte: i cali di prezzo dei sigillati della settimana, ancora validi (prodotto disponibile e allo stesso prezzo).
  const drops = (await db(`pokemon_alerts?select=dedupe_key,text,shop,pid&kind=eq.drop&created_at=gte.${encodeURIComponent(new Date(since).toISOString())}&order=id.desc&limit=500`)) || [];
  const best = new Map<string, { pct: number; text: string; shop: string; pid: string; to: number }>();
  for (const d of drops) {
    // La chiave è «drop:negozio:id:prezzo_prima:prezzo_dopo».
    const parts = String(d.dedupe_key).split(":");
    const a = Number(parts[parts.length - 2]), b = Number(parts[parts.length - 1]);
    if (!(a > 0 && b > 0 && b < a)) continue;
    const k = `${d.shop}:${d.pid}`, pct = 1 - b / a, o = best.get(k);
    if (!o || pct > o.pct) best.set(k, { pct, text: d.text, shop: d.shop, pid: d.pid, to: b });
  }
  const offers: string[] = [];
  for (const o of [...best.values()].sort((x, y) => y.pct - x.pct)) {
    if (offers.length >= 3) break;
    const p = (await db(`pokemon_shop_products?select=price,available&shop=eq.${encodeURIComponent(o.shop)}&pid=eq.${encodeURIComponent(o.pid)}`))?.[0];
    if (!p || !p.available || Number(p.price) !== o.to) continue;
    const [title, url] = o.text.split("\n");
    offers.push(`• ${title} (−${Math.round(o.pct * 100)}%)${url ? "\n  " + url : ""}`);
  }
  if (offers.length) r.push("", "🏷 Le offerte migliori della settimana:", ...offers);
  const text = r.join("\n");
  if (dry) return { testo: text };
  const sent = await telegram(text);
  if (sent) await addAlert("week", `week:${col}:${day}`, text, true);
  return { inviato: sent };
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return out({ ok: false, error: "solo POST" }, 405);
  const key = req.headers.get("x-cron-key") || "";
  const ok = key ? await db("rpc/pokemon_cron_ok", { method: "POST", body: JSON.stringify({ k: key }) }).catch(() => false) : false;
  if (ok !== true) return out({ ok: false, error: "non autorizzato" }, 403);
  let b: any = {};
  try { b = await req.json(); } catch { /* nessun body */ }
  const { hour, day, sunday: isSunday } = rome();
  const dry = Boolean(b?.prova);
  if (b?.forza === "cardmarket") {
    const m = await cmSealedUpdate(dry);
    const vals = [...m.values()];
    return out({ ok: true, prodotti: vals.length, con_prezzo: vals.filter((r) => cmPrice(r)).length, salvato: !dry,
      esempi: vals.filter((r) => /30th Celebration Elite Trainer Box$|Perfect Order Elite Trainer Box/.test(r.name)).map((r) => `${r.name}: ${r.trend}`) });
  }
  const cols = (await db("pokemon_collections?select=id")) || [];
  const report: Record<string, unknown> = {};
  for (const { id: col } of cols) {
    const res: Record<string, unknown> = {};
    try {
      const doneToday = (await db(`pokemon_value_history?select=day&collection_id=eq.${col}&day=eq.${day}`))?.length;
      if (b?.forza === "notte" || (hour >= 5 && !doneToday && !b?.forza)) res.notte = await night(col, day, dry);
      if (b?.forza === "copia" || (!b?.forza && isSunday && hour >= 5)) {
        const done = (await db(`pokemon_backups?select=id&collection_id=eq.${col}&day=eq.${day}`))?.length;
        if (!done || b?.forza === "copia") res.copia = await backup(col, day, dry);
      }
      if (b?.forza === "domenica" || (!b?.forza && isSunday && hour >= 20)) {
        const sentWeek = (await db(`pokemon_alerts?select=id&dedupe_key=eq.${encodeURIComponent(`week:${col}:${day}`)}`))?.length;
        if (!sentWeek || b?.forza === "domenica") res.domenica = await sunday(col, day, dry);
      }
    } catch (e) { res.errore = String(e).slice(0, 300); }
    report[col] = res;
  }
  console.log(JSON.stringify({ valore: report, ora: hour }));
  return out({ ok: true, ora: hour, giorno: day, ...report });
});
