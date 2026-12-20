-- PokeME · Fase 3: avvisi dai negozi su Telegram (approvato da Maurizio il 20/12/2026).
-- Solo cose nuove con prefisso pokemon_: nessuna tabella, funzione o regola esistente viene toccata.
-- La funzione «pokemon-negozi» legge i negozi ogni 30 minuti (pg_cron) e scrive qui con la chiave di servizio.

-- I prodotti Pokémon visti nei negozi (uno per riga). L'app li legge per la schermata «Negozi».
create table public.pokemon_shop_products (
  shop text not null,                 -- es. 'pandaroni'
  pid text not null,                  -- id del prodotto nel negozio
  title text not null,
  url text not null,
  image text,
  price numeric(10,2),                -- prezzo più basso tra le varianti disponibili (o tra tutte se nessuna lo è)
  available boolean not null default false,
  lang text not null default '?',     -- it, ja, en, zh, ? (dal titolo)
  kind text not null default 'altro', -- box, etb, pack, blister, tin, premium, single, accessory, altro
  preorder boolean not null default false,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  price_changed_at timestamptz,
  avail_changed_at timestamptz,
  primary key (shop, pid)
);
create index pokemon_shop_products_seen_idx on public.pokemon_shop_products(last_seen);

-- Gli avvisi: quelli già mandati (per non ripeterli) e quelli in attesa del mattino (sent_at vuoto).
create table public.pokemon_alerts (
  id bigint generated always as identity primary key,
  kind text not null,                 -- under, back, new, digest, prova
  dedupe_key text not null unique,
  text text not null,
  shop text,
  pid text,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index pokemon_alerts_pending_idx on public.pokemon_alerts(sent_at) where sent_at is null;

alter table public.pokemon_shop_products enable row level security;
alter table public.pokemon_alerts enable row level security;

-- I prodotti si leggono solo da chi è nella collezione; scrive solo la funzione (chiave di servizio).
create policy pokemon_shop_products_read on public.pokemon_shop_products for select to authenticated
  using (exists (select 1 from public.pokemon_members m where m.user_id = auth.uid()));
revoke all on public.pokemon_shop_products from anon;
revoke insert, update, delete on public.pokemon_shop_products from authenticated;
-- Gli avvisi non si vedono dall'app.
revoke all on public.pokemon_alerts from anon, authenticated;

-- Chiave del controllo programmato: sta nel Vault di Supabase, non nel codice né nel comando di pg_cron.
-- La funzione la verifica con questa funzione, che può usare solo la chiave di servizio.
create or replace function public.pokemon_cron_ok(k text) returns boolean
language sql security definer set search_path = '' as $$
  select exists (select 1 from vault.decrypted_secrets s where s.name = 'pokemon_cron_key' and s.decrypted_secret = k);
$$;
revoke all on function public.pokemon_cron_ok(text) from public, anon, authenticated;
grant execute on function public.pokemon_cron_ok(text) to service_role;

select vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'pokemon_cron_key', 'PokeME: chiave del controllo dei negozi');

-- Permessi (questo progetto non li dà da solo alle tabelle nuove).
grant select, insert, update on public.pokemon_shop_products to service_role;
grant select, insert, update on public.pokemon_alerts to service_role;
revoke references, trigger, truncate on public.pokemon_shop_products from authenticated;
grant select on public.pokemon_shop_products to authenticated;

-- La funzione dei negozi legge solo i sigillati nei Desideri con un avviso, senza accesso al resto della collezione.
create or replace function public.pokemon_watches() returns table(id text, data jsonb)
language sql stable security definer set search_path = '' as $$
  select i.id, i.data from public.pokemon_items i
  where not i.deleted and i.data->>'kind' = 'sealed' and i.data->>'list' = 'wish' and i.data ? 'watch';
$$;
revoke all on function public.pokemon_watches() from public, anon, authenticated;
grant execute on function public.pokemon_watches() to service_role;
