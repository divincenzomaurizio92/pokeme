// PokeME · funzione «pokemon-scan» (20/12/2026; poi: ragionamento spento, registro delle letture, pagina dell'album 3×3, carte della Collezione Classica, seconda lettura dei numeri).
// Legge da una foto quello che è stampato sulle carte Pokémon (nome, codice dell'espansione, numero, totale).
// Non decide quale carta è: la cerca poi l'app nel catalogo TCGdex, quindi Claude non può inventare carte.
// Solo per i membri della collezione PokeME (Maurizio ed Elena). La chiave di Claude resta tra i segreti di Supabase:
// POKEMON_ANTHROPIC_KEY se c'è (per tenere i costi separati), altrimenti ANTHROPIC_API_KEY già usata dall'HUB.
// Le foto non vengono salvate.
//  · {immagine: base64 JPEG, modello: "veloce" | "preciso"}
//      → { ok, carte: [{nome, codice, numero, totale, promo, lingua, sicura}], modello, costo (dollari) }
//  · {immagini: [base64 JPEG ×1–9], modo: "album"} → le tasche di una pagina, una carta ciascuna; carte con «tasca» (1–9). Sempre Haiku.
//  · {immagini: [base64 JPEG ×1–9], modo: "numeri"} → seconda lettura: la parte bassa di carte già lette, a piena risoluzione;
//      carte con «ritaglio» (1–9), solo codice, numero, totale, promo, sicura. Sempre Haiku (al posto di Sonnet, 20 volte più caro).
const SB = Deno.env.get("SUPABASE_URL")!;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const out = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, "Content-Type": "application/json" } });
// Dollari per milione di token (entrata, uscita), dai prezzi ufficiali di dicembre 2026.
// Leggere un numero stampato non richiede di ragionare: il ragionamento (pagato come testo in uscita) si spegne.
// Haiku accetta "disabled"; Sonnet no, e il suo minimo è "between_tools".
const MODELLI: Record<string, { id: string; prezzo: [number, number]; extra: Record<string, unknown> }> = {
  veloce: { id: "claude-haiku-5-5", prezzo: [0.1, 0.5], extra: { thinking: { type: "disabled" }, output_config: { effort: "low" } } },
  preciso: { id: "claude-sonnet-5-5", prezzo: [2, 10], extra: { thinking: { type: "between_tools" }, output_config: { effort: "low" } } },
};

// Il gateway di Supabase ha già controllato il token (verify_jwt): qui si guarda che l'utente sia nella collezione,
// con il token stesso dell'utente (le regole del database fanno il resto).
async function membro(auth: string): Promise<boolean> {
  const tok = auth.replace(/^Bearer\s+/i, "");
  let uid = "";
  try { const p = tok.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"); uid = JSON.parse(atob(p + "===".slice((p.length + 3) % 4))).sub || ""; } catch { return false; }
  if (!/^[0-9a-f-]{36}$/.test(uid)) return false;
  const anon = "sb_publishable_y_GGmVv2RD7z83XXgGStDw_0HfaoloX"; // chiave pubblica (è già nell'app)
  const r = await fetch(`${SB}/rest/v1/pokemon_members?select=collection_id&user_id=eq.${uid}&limit=1`, { headers: { apikey: anon, Authorization: `Bearer ${tok}` } });
  if (!r.ok) return false;
  return (await r.json()).length > 0;
}

const PROMPT = `Nella foto ci sono una o più carte del gioco di carte collezionabili Pokémon (soprattutto italiane, a volte inglesi o giapponesi).
Per OGNI carta visibile leggi SOLO quello che è stampato, senza indovinare:
- "nome": il nome della carta in alto (es. "Pikachu", "Charizard ex", "Pozione"), come scritto;
- "codice": il codice di 3 lettere dell'espansione stampato in basso a sinistra accanto al numero (es. "MEW", "PAF", "MEG", "SVI"), solo sulle carte dal 2023; altrimenti null;
- "numero": il numero della carta in basso, la parte PRIMA della barra (es. "025", "TG05", "GG12"), così come stampato;
- "totale": la parte DOPO la barra (es. "165"), o null se non c'è;
- "promo": per le carte promo senza barra, il codice intero (es. "SWSH151", "SVP 085", "MEP 012", "SM210"), altrimenti null. Attenzione: le promo della serie Mega Evoluzione (dal 2025) hanno la sigla "MEP", quelle di Scarlatto e Violetto "SVP": leggi le tre lettere così come sono stampate, senza correggerle;
- "lingua": "it", "en" o "ja" secondo la lingua del testo della carta;
- "sicura": true solo se hai letto chiaramente il numero (e il totale o il codice, se ci sono); false se è sfocato, coperto, tagliato o con riflessi.
- "classica": true solo se la carta ha il BORDO DORATO della «Collezione Classica» del 30° anniversario (ristampe di carte famose con il logo del 30° e la cornice d'oro); altrimenti false.
- "riquadro": dove sta la carta nella foto, [sinistra, alto, destra, basso] in percentuale della foto (0–100), anche approssimato.
Leggi solo le carte che si vedono per intero o quasi. Ignora le carte tagliate dal bordo della foto (per esempio la riga sopra o sotto che si vede solo in parte): verranno fotografate dopo. Ordina le carte da sinistra a destra e dall'alto in basso.
Rispondi SOLO con il JSON, senza altro testo: {"carte": [{"nome": ..., "codice": ..., "numero": ..., "totale": ..., "promo": ..., "lingua": ..., "sicura": ..., "classica": ..., "riquadro": [...]}]}`;

const CAMPI = `- "nome": il nome della carta in alto (es. "Pikachu", "Charizard ex", "Pozione"), come scritto;
- "codice": il codice di 3 lettere dell'espansione stampato in basso a sinistra accanto al numero (es. "MEW", "PAF", "MEG", "SVI"), solo sulle carte dal 2023; altrimenti null;
- "numero": il numero della carta in basso, la parte PRIMA della barra (es. "025", "TG05", "GG12"), così come stampato;
- "totale": la parte DOPO la barra (es. "165"), o null se non c'è;
- "promo": per le carte promo senza barra, il codice intero (es. "SWSH151", "SVP 085", "MEP 012", "SM210"), altrimenti null. Attenzione: le promo della serie Mega Evoluzione (dal 2025) hanno la sigla "MEP", quelle di Scarlatto e Violetto "SVP": leggi le tre lettere così come sono stampate, senza correggerle;
- "lingua": "it", "en" o "ja" secondo la lingua del testo della carta;
- "sicura": true solo se hai letto chiaramente il numero (e il totale o il codice, se ci sono); false se è sfocato, coperto, tagliato o con riflessi.
- "classica": true solo se la carta ha il BORDO DORATO della «Collezione Classica» del 30° anniversario (ristampe di carte famose con il logo del 30° e la cornice d'oro); altrimenti false.`;
const PROMPT_ALBUM = (n: number) => `Ti mando ${n} immagini, ognuna preceduta da «Tasca N»: sono le tasche di una pagina di un album di carte Pokémon (soprattutto italiane).
Ogni immagine contiene al massimo UNA carta, quella al centro: ignora i pezzi delle carte vicine che si vedono ai bordi. Una tasca può essere vuota.
Per ogni tasca con una carta leggi SOLO quello che è stampato, senza indovinare:
- "tasca": il numero della tasca (1–${n});
${CAMPI}
Rispondi SOLO con il JSON, senza altro testo, saltando le tasche vuote: {"carte": [{"tasca": ..., "nome": ..., "codice": ..., "numero": ..., "totale": ..., "promo": ..., "lingua": ..., "sicura": ..., "classica": ...}]}`;

const PROMPT_NUMERI = (n: number) => `Ti mando ${n} ritagli, ognuno preceduto da «Ritaglio N»: ognuno è la parte BASSA di una carta Pokémon (soprattutto italiane), ingrandita per leggere il numero.
Per ogni ritaglio leggi SOLO quello che è stampato in basso, senza indovinare:
- "ritaglio": il numero del ritaglio (1–${n});
- "codice": il codice di 3 lettere dell'espansione accanto al numero (es. "MEW", "PAF", "MEG", "30C"), altrimenti null;
- "numero": la parte PRIMA della barra (es. "025", "TG05"), così come stampata;
- "totale": la parte DOPO la barra (es. "165"), o null;
- "promo": per le promo senza barra il codice intero (es. "MEP 012", "SVP 085", "SWSH151"), altrimenti null. Le promo Mega Evoluzione hanno la sigla "MEP", quelle di Scarlatto e Violetto "SVP": leggi le lettere come sono stampate;
- "sicura": true solo se hai letto chiaramente il numero.
Rispondi SOLO con il JSON, senza altro testo: {"carte": [{"ritaglio": ..., "codice": ..., "numero": ..., "totale": ..., "promo": ..., "sicura": ...}]}`;

function jsonDa(t: string): any { const m = t.match(/\{[\s\S]*\}/); if (!m) return null; try { return JSON.parse(m[0]); } catch { return null; } }
const s = (v: unknown, n = 40) => (v === null || v === undefined || v === "" ? null : String(v).replace(/\s+/g, " ").trim().slice(0, n) || null);

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return out({ ok: false, error: "solo POST" }, 405);
  if (!(await membro(req.headers.get("Authorization") || ""))) return out({ ok: false, error: "non autorizzato" }, 403);
  let b: any;
  try { b = await req.json(); } catch { return out({ ok: false, error: "richiesta non valida" }, 400); }
  const numeri = b?.modo === "numeri" && Array.isArray(b?.immagini);
  const album = (b?.modo === "album" || numeri) && Array.isArray(b?.immagini);
  const imgs = (album ? b.immagini : [b?.immagine]).map((x: unknown) => String(x || "").replace(/^data:image\/\w+;base64,/, ""));
  const valida = (x: string) => x && x.length <= 9_000_000 && /^[A-Za-z0-9+/=]+$/.test(x.slice(0, 200));
  if (!imgs.length || imgs.length > 9 || !imgs.every(valida) || imgs.reduce((t: number, x: string) => t + x.length, 0) > 14_000_000) return out({ ok: false, error: "foto mancante o troppo grande" }, 400);
  const m = MODELLI[!album && b?.modello === "preciso" ? "preciso" : "veloce"];
  const key = Deno.env.get("POKEMON_ANTHROPIC_KEY") || Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return out({ ok: false, error: "manca la chiave" }, 500);
  const chiama = (extra: Record<string, unknown>) => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
    body: JSON.stringify({ model: m.id, max_tokens: 2000, ...extra, messages: [{ role: "user", content: album
      ? [...imgs.flatMap((data: string, i: number) => [{ type: "text", text: `${numeri ? "Ritaglio" : "Tasca"} ${i + 1}` }, { type: "image", source: { type: "base64", media_type: "image/jpeg", data } }]), { type: "text", text: numeri ? PROMPT_NUMERI(imgs.length) : PROMPT_ALBUM(imgs.length) }]
      : [{ type: "image", source: { type: "base64", media_type: "image/jpeg", data: imgs[0] } }, { type: "text", text: PROMPT }],
    }] }),
  });
  let r = await chiama(m.extra);
  let j = await r.json().catch(() => null);
  // Se un giorno queste impostazioni non fossero più accettate, si riprova con quelle normali: la foto viene letta comunque.
  if (r.status === 400) {
    console.log(JSON.stringify({ impostazioni_rifiutate: String(j?.error?.message || "").slice(0, 200) }));
    r = await chiama({});
    j = await r.json().catch(() => null);
  }
  if (!r.ok || !j) { console.log(JSON.stringify({ errore: r.status, testo: String(j?.error?.message || "").slice(0, 200) })); return out({ ok: false, error: j?.error?.message || "Claude non ha risposto" }, 502); }
  const tin = Number(j?.usage?.input_tokens || 0), tout = Number(j?.usage?.output_tokens || 0);
  const costo = Math.round(((tin * m.prezzo[0] + tout * m.prezzo[1]) / 1e6) * 1e6) / 1e6;
  const testo = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
  const d = jsonDa(testo);
  // Registro: solo cosa è stato letto (nome, codice, numero, sicura), per capire quando serve Sonnet. La foto non si salva.
  const letture = (Array.isArray(d?.carte) ? d.carte : []).slice(0, 30).map((x: any) => [numeri ? `R${s(x?.ritaglio, 2)}` : album ? `T${s(x?.tasca, 2)}` : null, s(x?.nome, 30), s(x?.codice, 6), s(x?.promo, 14) || [s(x?.numero, 10), s(x?.totale, 6)].filter(Boolean).join("/"), x?.lingua, x?.sicura === true ? "sicura" : "incerta", x?.classica === true ? "classica" : null].filter(Boolean).join(" "));
  console.log(JSON.stringify({ modello: m.id, modo: numeri ? `numeri ${imgs.length}` : album ? `album ${imgs.length}` : "foto", fonte: s(b?.fonte, 60), tin, tout, costo, carte: Array.isArray(d?.carte) ? d.carte.length : -1, letture }));
  if (!d) return out({ ok: false, error: "risposta non leggibile", costo });
  const n1 = (v: unknown) => ((n: number) => (n >= 1 && n <= 9 ? n : null))(parseInt(String(v), 10));
  const box = (v: unknown) => Array.isArray(v) && v.length === 4 && v.every((k) => Number.isFinite(Number(k))) ? v.map((k) => Math.max(0, Math.min(100, Number(k)))) : null;
  const carte = (Array.isArray(d.carte) ? d.carte : []).slice(0, 30).filter((x: any) => x && (x.numero || x.promo || x.nome || (numeri && x.ritaglio))).map((x: any) => ({
    nome: s(x.nome, 60), codice: s(x.codice, 6), numero: s(x.numero, 10), totale: s(x.totale, 6), promo: s(x.promo, 14),
    lingua: ["it", "en", "ja"].includes(x.lingua) ? x.lingua : "it", sicura: x.sicura === true, classica: x.classica === true,
    ...(numeri ? { ritaglio: n1(x.ritaglio) } : album ? { tasca: n1(x.tasca) } : { riquadro: box(x.riquadro) }),
  }));
  return out({ ok: true, carte, modello: m.id, costo });
});
