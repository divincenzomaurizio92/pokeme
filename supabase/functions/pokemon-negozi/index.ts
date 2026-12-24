// PokeME · funzione «pokemon-negozi» (Fase 3, 20/12/2026; dal 24/12/2026 su Telegram solo gli avvisi chiesti: 🎯 🃏 🔻 ✅).
// La chiama pg_cron ogni 30 minuti con l'intestazione x-cron-key (la chiave sta nel Vault, «pokemon_cron_key»).
// Legge i prodotti Pokémon dei negozi, li salva in pokemon_shop_products e prepara gli avvisi in pokemon_alerts:
//  · 🔻 sotto la soglia e ✅ di nuovo disponibile, per i sigillati nei Desideri con «watch» {shop, pid, max, back}:
//    si guarda lo stesso prodotto in TUTTI i negozi (riconosciuto dal nome, come nell'app: sameProduct);
//  · 📉 cali di prezzo dei sigillati: salvati senza mandarli, servono al riepilogo della domenica (pokemon-valore);
//  · 🃏 carte dei Desideri messe in vendita come carte singole (stessa lingua, stesso nome e numero), una volta per prodotto;
//  · 🆕 novità e preordini di sigillati (italiano, giapponese e lingua non indicata; niente carte singole, accessori, contenitori né gadget):
//    salvate senza mandarle (24/12/2026: Maurizio vuole solo gli avvisi che chiede; le novità si vedono in PokeME → Negozi).
// Avvisi solo a Maurizio, con il bot dell'Hub (TELEGRAM_BOT_TOKEN; il numero si legge da budget_telegram_users, senza cambiarlo).
// Si mandano solo SENT_KINDS. Di notte (23–8, ora di Roma) restano in attesa; alle 8 un messaggio unico, solo se di notte ne è scattato qualcuno.
// Body facoltativo: {"prova": true} → manda un messaggio di prova; {"solo_lettura": true} → legge i negozi e risponde, senza salvare né mandare.
const SB = Deno.env.get("SUPABASE_URL")!, SK = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: SK, Authorization: `Bearer ${SK}`, "Content-Type": "application/json" };
async function db(path: string, init: RequestInit = {}) {
  const r = await fetch(`${SB}/rest/v1/${path}`, { ...init, headers: { ...H, ...(init.headers || {}) } });
  const t = await r.text();
  if (!r.ok) throw new Error(`${path.split("?")[0]} ${r.status}: ${t.slice(0, 200)}`);
  return t ? JSON.parse(t) : null;
}
const out = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
const UA = { "User-Agent": "Mozilla/5.0 (compatible; PokeME/1.0; controllo prezzi per uso personale)", Accept: "application/json" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Gli unici avvisi che partono su Telegram: quelli che Maurizio chiede dall'app (🎯 desiderio sotto il massimo, 🃏 desiderio in vendita,
// 🔻 sigillato sotto la soglia, ✅ sigillato di nuovo disponibile). Gli altri restano in pokemon_alerts per il riepilogo della domenica.
const SENT_KINDS = ["wish", "card", "under", "back"];

// lang: lingua da usare quando il titolo non la dice (negozi che vendono quasi solo quella).
// cats: categorie da leggere (Zaffiro: numeri delle categorie dei sigillati).
// ogni: ogni quanti giri da 30 minuti si legge (per negozi con pagine pesanti).
// nuovo: in prova, letto solo con {"solo_lettura": true}, mai nei giri normali.
// Toys Center e JapOn (21/12/2026): rifiutano le richieste dai server di DR HUB (403, protezione anti-robot), quindi non ci sono.
// Studio del 22/12/2026: Gamelife (ex GameStop Italia) blocca allo stesso modo; Mondadori Store ha solo 8 prodotti Pokémon, lasciato fuori.
type Shop = { id: string; nome: string; base: string; tipo: "shopify" | "woo" | "zaffiro" | "mediaworld" | "feltrinelli"; coll?: string; lang?: string; cats?: string[]; ogni?: number; nuovo?: boolean };
const SHOPS: Shop[] = [
  { id: "pandaroni", nome: "Pandaroni", base: "https://www.pandaroni.com", tipo: "shopify", lang: "it" },
  { id: "korekuta", nome: "Korekuta", base: "https://shop.korekutatcg.com", tipo: "shopify", coll: "pokemon", lang: "ja" },
  { id: "funside", nome: "Funside", base: "https://funside.it", tipo: "shopify", coll: "pokemon", lang: "it" },
  { id: "cardgameclub", nome: "CardGameClub", base: "https://cardgameclub.it", tipo: "shopify", coll: "pokemon", lang: "it" },
  { id: "pokipair", nome: "PokiPair", base: "https://www.pokipair.com", tipo: "woo" },
  { id: "imaginedyouth", nome: "Imagined Youth", base: "https://www.imaginedyouthcollectibles.com", tipo: "woo", lang: "zh" },
  // Zaffiro: solo le categorie dei sigillati italiani (la categoria Pokémon intera ha 490 pagine di carte singole).
  { id: "zaffiro", nome: "Zaffiro Games", base: "https://www.zaffirogames.it", tipo: "zaffiro", lang: "it", cats: ["27490273", "27490274", "27490280", "33410765"] },
  { id: "mediaworld", nome: "MediaWorld", base: "https://www.mediaworld.it", tipo: "mediaworld", lang: "it" },
  // Feltrinelli: 9 pagine HTML pesanti, quindi una volta l'ora.
  { id: "feltrinelli", nome: "Feltrinelli", base: "https://www.lafeltrinelli.it", tipo: "feltrinelli", lang: "it", ogni: 2 },
];

type P = { shop: string; pid: string; title: string; url: string; image: string | null; price: number | null; available: boolean; lang: string; kind: string; preorder: boolean };

const dec = (s: string) => s.replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
function langOf(t: string, def = "?"): string {
  if (/\b(jap|jpn|jp|japan|japanese|giappones[ei])\b/i.test(t)) return "ja";
  if (/\b(cn|chn|chinese|cinese|s-chinese|t-chinese|simplified|traditional)\b/i.test(t)) return "zh";
  if (/\b(ita|italiano|italiana|italian)\b/i.test(t) || /[(\[]\s*IT\s*[)\]]|\bIT\b/.test(t)) return "it";
  if (/\b(eng|english|inglese)\b/i.test(t)) return "en";
  if (/\bkor(ean)?\b|coreano/i.test(t)) return "ko";
  if (/\b(ger|german|deutsch|tedesco)\b/i.test(t)) return "de";
  if (/\b(esp|spanish|spagnolo|español)\b/i.test(t)) return "es";
  if (/\b(french|francese|français)\b/i.test(t)) return "fr";
  return def;
}
// Gadget (LEGO, Funko, peluche, abbigliamento…): mai tra i sigillati, mai negli avvisi di novità.
// «Figure» da sola no: esistono collezioni di carte con personaggio («Premium Figure Collection»).
const GADGET = /\b(lego|funko|pop!? vinyl|vinyl figure|action figure|nanoblock|mega construx|peluche|pelouche|plush|statua|statue|portachiavi|keychain|cappellino|cappello|trucker|\bcap\b|t-?shirt|maglietta|felpa|hoodie|zaino|backpack|tazza|\bmug\b|borraccia|lampada|puzzle|calzini|pigiama|display shelf)\b/i;
// Contenitori protettivi per sigillati (acrilico per ETB, box, UPC, tin…): in PokeME sono la sezione «Accessori».
// Vanno riconosciuti prima di ETB/box/premium, perché il titolo nomina anche il prodotto che contengono.
const CASE = /\b(acrylic|acrilic[oa]?|plexi(glass)?|box protezione|scatola protettiva|protective (case|box)|display case|magnetic (box|case)|booster box (case|protector)|etb (case|protector)|upc (case|protector)|custodia (protettiva|per (etb|box|booster|upc|tin)))\b/i;
function kindOf(t: string): string {
  if (GADGET.test(t)) return "gadget";
  if (CASE.test(t)) return "case";
  if (/\bbust(?:a|ina)\s+singola\b/i.test(t)) return "pack";   // «Bustina singola» è una busta, non una carta singola
  if (/#\s?\d+|\b(psa|bgs|cgc)\s?\d|\bgraded\b|carta singola|\bsingola\b|\b\d{1,3}\s?\/\s?\d{2,3}\b/i.test(t)) return "single";
  if (/sleeve|bustine protettive|proteggi|\bbinder\b|raccoglitore|portfolio|deck ?box|porta ?mazzo|playmat|tappetino|toploader|\balbum\b|dadi|segnalini|card ?saver|one ?touch|magnetic/i.test(t)) return "accessory";
  if (/elite trainer|\betb\b|allenatore fuoriclasse/i.test(t)) return "etb";
  if (/booster box|\bdisplay\b|box da \d+|\b(18|20|24|30|36) (bustine|buste|packs?)\b|box buste/i.test(t)) return "box";
  if (/blister/i.test(t)) return "blister";
  if (/\btin\b|\blatta\b|scatola in metallo/i.test(t)) return "tin";
  if (/collezione|collection|premium|special|speciale|bundle|\bbox\b|scatola/i.test(t)) return "premium";
  if (/\bbusta\b|bustina|booster pack|\bpack\b|\bbooster\b/i.test(t)) return "pack";
  return "altro";
}
// Novità solo per i sigillati veri: niente carte singole, accessori, gadget o «altro».
const SEALED_KINDS = ["box", "etb", "pack", "blister", "tin", "premium"];
const isPreorder = (t: string) => /pre-?order|preordine|prevendita|pre-?vendita/i.test(t);
const money = (n: number | null) => (n === null || n === undefined ? "?" : n.toLocaleString("it-IT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €");

async function getJson(url: string): Promise<{ status: number; data: any; pages?: number }> {
  const r = await fetch(url, { headers: UA });
  if (!r.ok) return { status: r.status, data: null };
  return { status: r.status, data: await r.json(), pages: Number(r.headers.get("x-wp-totalpages") || 0) || undefined };
}
async function readShopify(s: Shop): Promise<P[]> {
  const list: P[] = [];
  let path = s.coll ? `/collections/${s.coll}/products.json` : "/products.json";
  for (let page = 1; page <= 12; page++) {
    let r = await getJson(`${s.base}${path}?limit=250&page=${page}`);
    if (r.status === 404 && page === 1 && s.coll) { path = "/products.json"; r = await getJson(`${s.base}${path}?limit=250&page=1`); }
    if (r.status !== 200) throw new Error(`${s.id} ${r.status}`);
    const ps = r.data?.products || [];
    for (const p of ps) {
      const title = dec(String(p.title || ""));
      const hay = `${title} ${(p.tags || []).join(" ")} ${p.product_type || ""} ${p.vendor || ""}`;
      if (!/pok[eé]mon/i.test(hay) && path === "/products.json") continue;
      const vs = (p.variants || []) as any[];
      const av = vs.filter((v) => v.available);
      const prices = (av.length ? av : vs).map((v) => Number(v.price)).filter((x) => x > 0);
      list.push({ shop: s.id, pid: String(p.id), title, url: `${s.base}/products/${p.handle}`, image: p.images?.[0]?.src || null,
        price: prices.length ? Math.min(...prices) : null, available: av.length > 0, lang: langOf(hay, s.lang), kind: kindOf(title), preorder: isPreorder(hay) });
    }
    if (ps.length < 250) break;
    await sleep(1500);
  }
  return list;
}
async function readWoo(s: Shop): Promise<P[]> {
  const list: P[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await getJson(`${s.base}/wp-json/wc/store/v1/products?search=pokemon&per_page=100&page=${page}`);
    if (r.status !== 200) { if (page > 1 && r.status === 400) break; throw new Error(`${s.id} ${r.status}`); }
    const ps = (r.data || []) as any[];
    for (const p of ps) {
      const title = dec(String(p.name || ""));
      const cats = (p.categories || []).map((c: any) => c.name).join(" ");
      if (!/pok[eé]mon/i.test(`${title} ${cats}`)) continue;
      const mu = Number(p.prices?.currency_minor_unit ?? 2);
      const pr = Number(p.prices?.price || 0) / 10 ** mu;
      list.push({ shop: s.id, pid: String(p.id), title, url: String(p.permalink || s.base), image: p.images?.[0]?.src || null,
        price: pr > 0 ? pr : null, available: !!p.is_in_stock && p.is_purchasable !== false, lang: langOf(`${title} ${cats}`, s.lang), kind: kindOf(title), preorder: isPreorder(`${title} ${cats}`) });
    }
    if (ps.length < 100 || (r.pages && page >= r.pages)) break;
    await sleep(1500);
  }
  return list;
}

// Negozi senza elenco in JSON: si leggono le pagine HTML.
async function getText(url: string): Promise<{ status: number; text: string }> {
  const r = await fetch(url, { headers: { ...UA, Accept: "text/html,application/xhtml+xml" } });
  return { status: r.status, text: r.ok ? await r.text() : "" };
}
const euro = (t: string | undefined) => { const n = Number(String(t || "").replace(/[^\d,.]/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", ".")); return n > 0 ? n : null; };
// Zaffiro Games (Storeden): pagine categoria da 48 prodotti, una scheda per «product_wrapper».
async function readZaffiro(s: Shop): Promise<P[]> {
  const list: P[] = [];
  for (const cat of s.cats || []) {
    let last = 1;
    for (let page = 1; page <= Math.min(last, 8); page++) {
      const r = await getText(`${s.base}/shop/category/${cat}?product-page=48&page=${page}`);
      if (r.status !== 200) throw new Error(`${s.id} ${r.status}`);
      for (const m of r.text.matchAll(/product-page=48&(?:amp;)?page=(\d+)/g)) last = Math.max(last, Number(m[1]));
      for (const b of r.text.split('class="product_wrapper').slice(1)) {
        const x = b.replace(/<!--[\s\S]*?-->/g, "");
        const href = x.match(/href="(\/product\/(\d+)\/[^"]*)"/);
        const title = dec(x.match(/class="product_preview_title">([^<]*)</)?.[1] || "").replace(/\uFFFD/g, "–");
        if (!href || !title) continue;
        const out = /class="product_preview zg-card zg-card--out"/.test(x);
        const price = Number(x.match(/data-price="([\d.]+)"/)?.[1]) || euro(x.match(/final_price">([^<]*)</)?.[1]);
        const tag = x.match(/zg-card-language">([A-Z]+)</)?.[1];
        const lang = tag === "ITA" ? "it" : tag === "ENG" ? "en" : tag === "JAP" || tag === "JPN" ? "ja" : langOf(title, s.lang);
        list.push({ shop: s.id, pid: href[2], title, url: s.base + href[1], image: x.match(/<img src="([^"]+)"[^>]*class="imgprev img-main"/)?.[1] || null,
          price: price || null, available: !out && !!price, lang, kind: kindOf(title), preorder: isPreorder(title) });
      }
      if (page < last) await sleep(1500);
    }
  }
  return list;
}
// MediaWorld: elenco nel JSON-LD «ItemList» della pagina; la disponibilità nello stato precaricato della pagina.
// Le offerte del marketplace (venditori esterni, spesso a prezzi gonfiati) si saltano.
async function readMediaWorld(s: Shop): Promise<P[]> {
  const list: P[] = [];
  let last = 1;
  for (let page = 1; page <= Math.min(last, 10); page++) {
    const r = await getText(`${s.base}/it/brand/pokemon/carte-da-gioco${page > 1 ? `?page=${page}` : ""}`);
    if (r.status !== 200) throw new Error(`${s.id} ${r.status}`);
    const pc = r.text.match(/"paging":\{[^}]*"pageCount":(\d+)/);
    if (pc) last = Number(pc[1]);
    let items: any[] = [];
    for (const m of r.text.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
      try { const j = JSON.parse(m[1]); if (j["@type"] === "ItemList") items = j.itemListElement || []; } catch { /* altro blocco */ }
    }
    if (!items.length && page === 1) throw new Error(`${s.id} elenco non trovato`);
    for (const it of items) {
      const p = it.item || {};
      const url = String(p.url || "");
      const id = url.match(/-(\d+)\.html/)?.[1];
      if (!id) continue;
      const st = r.text.match(new RegExp(`"CofrOnlineStatusFeature:Media:it:${id}":\\{[^}]*\\}`))?.[0] || "";
      const status = st.match(/"onlineStatus":"([A-Z_]+)"/)?.[1] || "";
      if (/MP_OFFER/.test(status)) continue;
      const rel = st.match(/"releaseDate":"([^"]+)"/)?.[1];
      const title = dec(String(p.name || "")).replace(/^Carte da gioco POK[ÉE]MON\s+/i, "");
      list.push({ shop: s.id, pid: id, title, url, image: p.image || null, price: Number(p.offers?.price) || null,
        available: status === "AVAILABLE" && /"isAvailableAndBuyable":true/.test(st), lang: langOf(title, s.lang), kind: kindOf(title),
        preorder: isPreorder(title) || (!!rel && new Date(rel).getTime() > Date.now()) });
    }
    if (page < last) await sleep(1500);
  }
  return list;
}
// Feltrinelli: categoria «Card Games e collezionabili → Pokémon», pagine da 25 (le regole del sito consentono «?page=»).
// Una scheda per «cc-product-list-item»; l'id è l'EAN. I prodotti di altri venditori (marketplace, spesso a prezzi
// gonfiati) hanno la nota legale del venditore («onclickLegalNotes(numero, 'TOY')») e si saltano.
async function readFeltrinelli(s: Shop): Promise<P[]> {
  const list: P[] = [];
  const cat = `${s.base}/giochi-giocattoli/card-games-collezionabili/pokemon-c50060`;
  for (let page = 1; page <= 15; page++) {
    const r = await getText(page > 1 ? `${cat}?page=${page}` : cat);
    if (r.status === 404 && page > 1) break;
    if (r.status !== 200) throw new Error(`${s.id} ${r.status}`);
    const blocks = r.text.split('class="cc-product-list-item').slice(1);
    if (!blocks.length) { if (page === 1) throw new Error(`${s.id} elenco non trovato`); break; }
    for (const b of blocks) {
      if (/onclickLegalNotes\(\d+,\s*'\w+'\)/.test(b)) continue;
      const href = b.match(/href="(\/[^"]+\/e\/(\d+))"[^>]*class="cc-title"/) || b.match(/href="(\/[^"]+\/e\/(\d+))"/);
      const title = dec(b.match(/class="cc-title">([^<]+)</)?.[1] || "");
      if (!href || !title) continue;
      const avail = dec(b.match(/class="cc-available-text[^"]*">\s*<span[^>]*>([^<]+)</)?.[1] || "");
      list.push({ shop: s.id, pid: href[2], title, url: s.base + href[1], image: b.match(/class="cc-img" src="([^"]+)"/)?.[1] || null,
        price: euro(b.match(/class="cc-price">([^<]+)</)?.[1]), available: /immediata|disponibile in \d/i.test(avail),
        // «Esp. 36» è l'espositore da 36 bustine, non «spagnolo».
        lang: langOf(title.replace(/\besp\.\s*\d+/gi, " "), s.lang), kind: kindOf(title), preorder: isPreorder(`${title} ${avail}`) });
    }
    if (!new RegExp(`pokemon-c50060\\?page=${page + 1}\\b`).test(r.text)) break;
    await sleep(1500);
  }
  return list;
}
const READERS: Record<Shop["tipo"], (s: Shop) => Promise<P[]>> = { shopify: readShopify, woo: readWoo, zaffiro: readZaffiro, mediaworld: readMediaWorld, feltrinelli: readFeltrinelli };

// Ora di Roma: ora del giorno e data (AAAA-MM-GG).
function rome(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { hour: Number(p.hour), day: `${p.year}-${p.month}-${p.day}` };
}
async function chatId(): Promise<number | null> {
  const r = await db("budget_telegram_users?select=telegram_id&person=eq.Maurizio&enabled=eq.true&limit=1");
  return r?.[0]?.telegram_id ? Number(r[0].telegram_id) : null;
}
async function telegram(text: string): Promise<boolean> {
  const tok = Deno.env.get("TELEGRAM_BOT_TOKEN"), chat = await chatId();
  if (!tok || !chat) { console.log(JSON.stringify({ telegram: "manca il bot o il numero" })); return false; }
  // Telegram accetta al massimo 4096 caratteri per messaggio: i testi lunghi si dividono per righe.
  const parts: string[] = [];
  let cur = "";
  for (const line of text.split("\n")) { if ((cur + "\n" + line).length > 3900) { parts.push(cur); cur = line; } else cur = cur ? cur + "\n" + line : line; }
  if (cur) parts.push(cur);
  for (const t of parts) {
    const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text: t, disable_web_page_preview: true }) });
    if (!r.ok) { console.log(JSON.stringify({ telegram: r.status, testo: (await r.text()).slice(0, 200) })); return false; }
  }
  return true;
}
// Lo stesso prodotto in negozi diversi: copia di sameProduct dell'app (app.js). Si tolgono le parole di tutti
// (Pokémon, buste, set, la serie, sigle e codici) e si confrontano quelle che lo distinguono; tipo, lingua e numeri uguali.
const SAME_GEN = new Set("pokemon gcc tcg carte carta card cards game il la lo le i gli di da del della dello dei delle con e ed in a al per the of and box scatola scatole set ita it eng en jap jp italiano italiana inglese buste busta bustine bustina pack packs collezione collection pz edizione nuovo nuova x display allenatore fuoriclasse elite trainer blister tin premium speciale special mini sigillato sealed preordine".split(" "));
const SAME_SERIES = new Set("scarlatto violetto megaevoluzione megaevoluzioni spada scudo sole luna".split(" "));
const sameCache = new Map<string, { nums: string; ser: string; dist: Set<string> }>();
function sameParts(title: string) {
  let r = sameCache.get(title);
  if (r) return r;
  const t = String(title || "").replace(/\([^)]*\)/g, " ").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const mixed = /[a-z]/.test(t);
  const nums = new Set<string>(), ser = new Set<string>(), dist = new Set<string>();
  for (let x of t.split(/[^A-Za-z0-9.]+/)) {
    x = x.replace(/^\.+|\.+$/g, "");
    if (!x || (mixed && /^[A-Z]{2,4}$/.test(x))) continue;
    x = x.toLowerCase();
    if (/^pk\d+/.test(x) || /^[a-z]{1,3}\d{1,3}[a-z]?$/.test(x)) continue;
    if (/^\d+(\.\d+)?$/.test(x)) nums.add(x);
    else if (SAME_SERIES.has(x)) ser.add(x);
    else if (!SAME_GEN.has(x) && x.length > 1) dist.add(x);
  }
  r = { nums: [...nums].sort().join(" "), ser: [...ser].sort().join(" "), dist };
  sameCache.set(title, r);
  return r;
}
function sameProduct(a: { kind: string; lang: string; title: string }, b: { kind: string; lang: string; title: string }) {
  if (a.kind !== b.kind || a.lang !== b.lang) return false;
  const A = sameParts(a.title), B = sameParts(b.title);
  if (A.nums !== B.nums) return false;
  if (!A.dist.size && !B.dist.size) return Boolean(A.ser) && A.ser === B.ser;
  if (!A.dist.size || !B.dist.size) return false;
  let inter = 0;
  for (const w of A.dist) if (B.dist.has(w)) inter++;
  return inter === Math.min(A.dist.size, B.dist.size) && inter / Math.max(A.dist.size, B.dist.size) >= 0.5;
}

const norm = (t: string) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
// Carte dei Desideri tra le carte singole disponibili: stessa lingua, tutte le parole del nome e lo stesso numero
// (#198, oppure 198/165; per le promo il codice, per esempio SWSH151).
// Le carte giapponesi hanno il nome in giapponese («サンダーex»): si usa il nome del Pokémon dal numero del Pokédex
// (elenco dell'app, pokedex.js), più le parole in lettere latine del nome («ex»).
let dexNames: string[] | null = null;
async function loadDexNames() {
  if (dexNames) return dexNames;
  try {
    const t = await (await fetch("https://divincenzomaurizio92.github.io/pokeme/pokedex.js")).text();
    dexNames = JSON.parse(t.match(/DEX_NAMES\s*=\s*(\[[\s\S]*?\])/)?.[1] || "[]");
  } catch { dexNames = []; }
  return dexNames!;
}
function wishMatcher(i: any) {
  let name = String(i.name || "");
  if (/[^\u0000-\u024F\s]/.test(name) && Number(i.dex) > 0 && dexNames?.[Number(i.dex) - 1]) name = `${dexNames[Number(i.dex) - 1]} ${name}`;
  const words = norm(name).split(" ").filter((w) => w.length > 1).map((w) => new RegExp(`\\b${w}\\b`));
  const n = String(i.n).trim(), code = norm(n).replace(/ /g, "");
  const numRe = /^\d+$/.test(n) ? new RegExp(`(?:#\\s?0*${Number(n)}\\b|\\b0*${Number(n)}\\s?/\\s?[a-z]*\\d{2,3}\\b)`, "i") : null;
  return (p: P) => {
    if (p.kind !== "single" || !p.available || p.lang !== (i.lang || "it")) return false;
    const t = norm(p.title);
    return words.every((w) => w.test(t)) && (numRe ? numRe.test(p.title) : t.replace(/ /g, "").includes(code));
  };
}
async function wishSingles(prods: P[]) {
  const rows = (await db("pokemon_items?select=id,data&deleted=eq.false&data->>list=eq.wish&limit=1000")) || [];
  const wishes = rows.map((r: any) => ({ id: r.id, ...r.data })).filter((i: any) => i.kind !== "sealed" && i.name && i.n);
  if (wishes.some((i: any) => /[^\u0000-\u024F\s]/.test(String(i.name)))) await loadDexNames();
  return wishes.flatMap((i: any) => { const ok = wishMatcher(i); return prods.filter(ok).map((p) => ({ i, p })); });
}
async function addAlert(kind: string, key: string, text: string, shop?: string, pid?: string, sent = false) {
  await db("pokemon_alerts?on_conflict=dedupe_key", { method: "POST", headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify([{ kind, dedupe_key: key, text, shop: shop || null, pid: pid || null, sent_at: sent ? new Date().toISOString() : null }]) });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return out({ ok: false, error: "solo POST" }, 405);
  const key = req.headers.get("x-cron-key") || "";
  const ok = key ? await db("rpc/pokemon_cron_ok", { method: "POST", body: JSON.stringify({ k: key }) }).catch(() => false) : false;
  if (ok !== true) return out({ ok: false, error: "non autorizzato" }, 403);
  let b: any = {};
  try { b = await req.json(); } catch { /* nessun body */ }
  if (b?.prova) {
    const sent = await telegram("✅ PokeME: prova degli avvisi dei negozi. Da adesso qui arrivano solo gli avvisi che chiedi: desideri sotto il massimo o in vendita, sigillati sotto soglia o tornati disponibili.");
    return out({ ok: sent });
  }

  const start = new Date().toISOString();
  const report: Record<string, unknown> = {};
  // 1) Lettura dei negozi, tutti insieme (ognuno con le sue pagine in fila, distanziate).
  // Nei giri normali: i negozi non in prova, e quelli «ogni N» solo un giro su N. Con solo_lettura: tutti (o quelli in «negozi»).
  const slot = Math.floor(Date.now() / 18e5);
  const toRead = b?.solo_lettura ? SHOPS.filter((s) => !Array.isArray(b.negozi) || b.negozi.includes(s.id)) : SHOPS.filter((s) => !s.nuovo && slot % (s.ogni || 1) === 0);
  const read = await Promise.all(toRead.map(async (s) => {
    try { const ps = await READERS[s.tipo](s); return { s, ps }; }
    catch (e) { return { s, ps: null as P[] | null, err: String(e).slice(0, 120) }; }
  }));
  if (b?.solo_lettura) {
    // Con «desideri» (un elenco di carte finte {name, n, lang}) si prova il confronto con le carte singole lette.
    const all = read.flatMap((x) => x.ps || []);
    await loadDexNames();
    const prove = Array.isArray(b.desideri) ? b.desideri.map((i: any) => ({ carta: `${i.name} ${i.n} ${i.lang}`, trovate: all.filter(wishMatcher(i)).map((p) => `${p.shop}: ${p.title}`) })) : undefined;
    const veri = (await wishSingles(all)).map(({ i, p }) => `${i.name} ${i.n} → ${p.shop}: ${p.title}`);
    return out({ ok: true, desideri_in_vendita: veri, prove, negozi: read.map((x) => ({ negozio: x.s.id, prodotti: x.ps?.length ?? null, errore: (x as any).err || null,
      lingue: x.ps ? Object.entries(x.ps.reduce((a: any, p) => (a[p.lang] = (a[p.lang] || 0) + 1, a), {})).map(([k, v]) => `${k}:${v}`).join(" ") : null,
      disponibili: x.ps ? x.ps.filter((p) => p.available).length : null, senza_prezzo: x.ps ? x.ps.filter((p) => p.price === null).length : null,
      tipi: x.ps ? Object.entries(x.ps.reduce((a: any, p) => (a[p.kind] = (a[p.kind] || 0) + 1, a), {})).map(([k, v]) => `${k}:${v}`).join(" ") : null,
      esempi: x.ps?.slice(0, Number(b.esempi) || 3).map((p) => `${p.title} · ${money(p.price)} · ${p.available ? "disp" : "esaurito"} · ${p.lang} ${p.kind}`) })) });
  }

  // 2) I prodotti sorvegliati: sigillati nei Desideri con «watch».
  const items = await db("rpc/pokemon_watches", { method: "POST", body: "{}" });
  const watches = (items || []).map((r: any) => ({ id: r.id, name: r.data?.name, w: r.data?.watch })).filter((x: any) => x.w && x.w.shop && x.w.pid);

  const prevAll = new Map<string, any>();   // «negozio:id» → com'era prima di questo giro (prezzo, disponibile)
  const allNow: P[] = [];                    // tutti i prodotti letti in questo giro, di tutti i negozi
  for (const { s, ps, err } of read as any[]) {
    if (!ps) { report[s.id] = `errore: ${err}`; console.log(JSON.stringify({ negozio: s.id, errore: err })); continue; }
    // Il database dà al massimo 1.000 righe per volta: si leggono tutte, a pagine.
    const old: any[] = [];
    for (let off = 0; ; off += 1000) {
      const part = await db(`pokemon_shop_products?select=pid,price,available&shop=eq.${s.id}&order=pid&limit=1000&offset=${off}`);
      old.push(...(part || []));
      if (!part || part.length < 1000) break;
    }
    const prev = new Map((old || []).map((o: any) => [o.pid, o]));
    for (const o of old) prevAll.set(`${s.id}:${o.pid}`, o);
    const firstRun = prev.size === 0;
    const now = new Date().toISOString();
    const fresh: any[] = [], known: any[] = [], novita: P[] = [];
    let nuovi = 0;
    const seen = new Set<string>();
    for (const p of ps) {
      if (seen.has(p.pid)) continue;
      seen.add(p.pid);
      allNow.push(p);
      const o: any = prev.get(p.pid);
      const row: any = { shop: p.shop, pid: p.pid, title: p.title, url: p.url, image: p.image, price: p.price, available: p.available, lang: p.lang, kind: p.kind, preorder: p.preorder, last_seen: now };
      if (!o) {
        fresh.push({ ...row, price_changed_at: now, avail_changed_at: now });
        if (!firstRun && ["it", "ja", "?"].includes(p.lang) && SEALED_KINDS.includes(p.kind)) novita.push(p);
      } else {
        row.price_changed_at = Number(o.price) !== Number(p.price) ? now : undefined;
        row.avail_changed_at = o.available !== p.available ? now : undefined;
        known.push(row);
      }
      // Cali di prezzo dei sigillati (italiano, giapponese o lingua non indicata): per il riepilogo della domenica.
      if (o && o.price != null && p.price != null && p.price < Number(o.price) && p.available && ["it", "ja", "?"].includes(p.lang) && SEALED_KINDS.includes(p.kind))
        await addAlert("drop", `drop:${p.shop}:${p.pid}:${Number(o.price)}:${p.price}`, `${p.title} da ${s.nome}: ${money(Number(o.price))} → ${money(p.price)}\n${p.url}`, p.shop, p.pid, true);
    }
    // Novità: una per messaggio fino a 10 per negozio; oltre, un solo riepilogo (protezione contro le raffiche).
    nuovi = novita.length;
    if (novita.length > 10) {
      await addAlert("new", `newmany:${s.id}:${now.slice(0, 13)}`, `🆕 ${s.nome}: ${novita.length} sigillati nuovi in elenco. Li vedi in PokeME → Negozi, ordinati per Novità.`, s.id, undefined, true);
    } else {
      for (const p of novita) await addAlert("new", `new:${p.shop}:${p.pid}`, `🆕 ${p.preorder ? "Preordine" : "Nuovo"} da ${s.nome}: ${p.title} — ${money(p.price)}${p.available ? "" : " (non ancora disponibile)"}\n${p.url}`, p.shop, p.pid, true);
    }
    // Salvataggio: i nuovi con la data di prima vista, i già noti senza toccarla.
    const strip = (r: any) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));
    if (fresh.length) await db("pokemon_shop_products", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(fresh) });
    // Righe con colonne diverse (date cambiate o no): si salvano a gruppi con le stesse colonne.
    const groups = new Map<string, any[]>();
    for (const r of known.map(strip)) { const k = Object.keys(r).sort().join(","); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(r); }
    for (const g of groups.values()) await db("pokemon_shop_products", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify(g) });
    // Spariti dall'elenco del negozio: non più disponibili.
    await db(`pokemon_shop_products?shop=eq.${s.id}&last_seen=lt.${encodeURIComponent(start)}&available=eq.true`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ available: false, avail_changed_at: now }) });
    report[s.id] = { prodotti: seen.size, nuovi, prima_volta: firstRun };
  }

  // 2b) Sorvegliati, in tutti i negozi: il prodotto scelto più gli stessi prodotti degli altri negozi.
  const byKey = new Map(allNow.map((p) => [`${p.shop}:${p.pid}`, p]));
  const nowIso = new Date().toISOString();
  for (const w of watches) {
    const k0 = `${w.w.shop}:${w.w.pid}`;
    const base: any = byKey.get(k0) || (await db(`pokemon_shop_products?select=shop,pid,title,kind,lang&shop=eq.${encodeURIComponent(w.w.shop)}&pid=eq.${encodeURIComponent(String(w.w.pid))}`))?.[0];
    if (!base) continue;
    const group = allNow.filter((q) => `${q.shop}:${q.pid}` === k0 || (q.shop !== base.shop && sameProduct(base, q)));
    const max = Number(w.w.max) || 0;
    for (const q of group) {
      const nome = SHOPS.find((x) => x.id === q.shop)?.nome || q.shop;
      const o = prevAll.get(`${q.shop}:${q.pid}`);
      const altro = `${q.shop}:${q.pid}` === k0 ? "" : " (stesso prodotto in un altro negozio)";
      if (max && q.available && q.price !== null && q.price <= max)
        await addAlert("under", `under:${w.id}:${q.shop}:${q.pid}:${q.price}`, `🔻 ${q.title} a ${money(q.price)} da ${nome}${altro} — vostra soglia ${money(max)}\n${q.url}`, q.shop, q.pid);
      // Di nuovo disponibile: era esaurito, oppure un negozio (già letto altre volte) lo mette in vendita per la prima volta.
      const firstSeen = !o && prevAll.size > 0 && [...prevAll.keys()].some((x) => x.startsWith(q.shop + ":"));
      if (w.w.back && q.available && ((o && !o.available) || firstSeen))
        await addAlert("back", `back:${w.id}:${q.shop}:${q.pid}:${nowIso.slice(0, 16)}`, `✅ Disponibile da ${nome}${altro}: ${q.title} — ${money(q.price)}\n${q.url}`, q.shop, q.pid);
    }
  }

  // 2c) Carte dei Desideri in vendita come carte singole.
  for (const { i, p } of await wishSingles(allNow)) {
    const nome = SHOPS.find((x) => x.id === p.shop)?.nome || p.shop;
    await addAlert("card", `card:${i.id}:${p.shop}:${p.pid}`, `🃏 ${i.name} (${i.setName || i.setId} ${i.n}) dei vostri Desideri è in vendita da ${nome}: ${p.title} — ${money(p.price)}\n${p.url}`, p.shop, p.pid);
  }

  // 3) Invio, solo degli avvisi chiesti (SENT_KINDS): di giorno subito; di notte in attesa; alle 8 il messaggio del mattino, se c'è qualcosa.
  const { hour, day } = rome();
  let inviati = 0;
  if (hour >= 8 && hour < 23) {
    const digestKey = `digest:${day}`;
    const done = await db(`pokemon_alerts?select=id&dedupe_key=eq.${encodeURIComponent(digestKey)}`);
    const pending = await db(`pokemon_alerts?select=id,kind,text&sent_at=is.null&kind=in.(${SENT_KINDS.join(",")})&order=id.asc&limit=200`);
    if (!done?.length) {
      // Messaggio del mattino: solo gli avvisi chiesti scattati di notte (niente più «Novità di ieri», dal 24/12/2026).
      const righe: string[] = [];
      if (pending?.length) righe.push(`🌙 Stanotte (${pending.length}):`, ...pending.map((a: any) => a.text));
      const testo = righe.length ? `☀️ Buongiorno da PokeME\n\n${righe.join("\n")}` : "";
      const sent = testo ? await telegram(testo) : true;
      if (sent) {
        await addAlert("digest", digestKey, testo || "(niente da segnalare)", undefined, undefined, true);
        if (pending?.length) await db(`pokemon_alerts?id=in.(${pending.map((a: any) => a.id).join(",")})`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ sent_at: new Date().toISOString() }) });
        inviati += pending?.length || 0;
      }
    } else if (pending?.length) {
      const testo = pending.length === 1 ? pending[0].text : `PokeME · ${pending.length} avvisi\n\n${pending.map((a: any) => a.text).join("\n\n")}`;
      if (await telegram(testo)) {
        await db(`pokemon_alerts?id=in.(${pending.map((a: any) => a.id).join(",")})`, { method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ sent_at: new Date().toISOString() }) });
        inviati = pending.length;
      }
    }
  }
  console.log(JSON.stringify({ negozi: report, inviati, ora: hour }));
  return out({ ok: true, negozi: report, inviati });
});
