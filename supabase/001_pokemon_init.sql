-- PokeME: tabelle nuove con prefisso pokemon_, separate da quelle dell'Hub e della Libreria.
-- Nessuna tabella, funzione o regola esistente viene toccata. Stessa struttura della Libreria.

create table public.pokemon_collections (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Collezione',
  settings jsonb not null default '{}'::jsonb,   -- posizioni (raccoglitori, scatole, mazzi)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Chi può entrare: email in minuscolo e nome con cui compare nell'app.
create table public.pokemon_allowed (
  email text primary key check (email = lower(email)),
  collection_id uuid not null references public.pokemon_collections(id) on delete cascade,
  name text not null default ''
);

create table public.pokemon_members (
  collection_id uuid not null references public.pokemon_collections(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null default '',
  joined_at timestamptz not null default now(),
  primary key (collection_id, user_id)
);
create index pokemon_members_user_idx on public.pokemon_members(user_id);

-- Una scheda = una riga; il contenuto è la scheda così com'è nell'app.
create table public.pokemon_items (
  collection_id uuid not null references public.pokemon_collections(id) on delete cascade,
  id text not null,
  data jsonb not null,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (collection_id, id)
);
create index pokemon_items_sync_idx on public.pokemon_items(collection_id, updated_at);

create or replace function public.pokemon_touch() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger pokemon_items_touch before insert or update on public.pokemon_items
  for each row execute function public.pokemon_touch();

create or replace function public.pokemon_touch_collection() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
create trigger pokemon_collections_touch before update on public.pokemon_collections
  for each row execute function public.pokemon_touch_collection();

create or replace function public.pokemon_is_member(col uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.pokemon_members m where m.collection_id = col and m.user_id = auth.uid());
$$;

-- All'accesso: se l'email è tra quelle ammesse, la persona entra nella collezione.
create or replace function public.pokemon_join() returns table(collection_id uuid, name text)
language plpgsql security definer set search_path = '' as $$
declare
  em text := lower(coalesce(auth.jwt() ->> 'email', ''));
  a record;
begin
  if auth.uid() is null then raise exception 'non autenticato'; end if;
  select al.collection_id as col, al.name as nm into a from public.pokemon_allowed al where al.email = em;
  if not found then
    return query select m.collection_id, m.name from public.pokemon_members m where m.user_id = auth.uid() limit 1;
    return;
  end if;
  insert into public.pokemon_members(collection_id, user_id, name) values (a.col, auth.uid(), a.nm)
    on conflict on constraint pokemon_members_pkey do update set name = excluded.name;
  return query select a.col, a.nm;
end $$;

revoke all on function public.pokemon_join() from public, anon;
grant execute on function public.pokemon_join() to authenticated;
revoke all on function public.pokemon_is_member(uuid) from public, anon;
grant execute on function public.pokemon_is_member(uuid) to authenticated;
revoke all on function public.pokemon_touch() from public, anon;
revoke all on function public.pokemon_touch_collection() from public, anon;

alter table public.pokemon_collections enable row level security;
alter table public.pokemon_allowed enable row level security;
alter table public.pokemon_members enable row level security;
alter table public.pokemon_items enable row level security;

create policy pokemon_collections_read on public.pokemon_collections for select to authenticated using (public.pokemon_is_member(id));
create policy pokemon_collections_write on public.pokemon_collections for update to authenticated using (public.pokemon_is_member(id)) with check (public.pokemon_is_member(id));
create policy pokemon_members_read on public.pokemon_members for select to authenticated using (public.pokemon_is_member(collection_id));
create policy pokemon_allowed_read on public.pokemon_allowed for select to authenticated using (public.pokemon_is_member(collection_id));
create policy pokemon_items_read on public.pokemon_items for select to authenticated using (public.pokemon_is_member(collection_id));
create policy pokemon_items_insert on public.pokemon_items for insert to authenticated with check (public.pokemon_is_member(collection_id));
create policy pokemon_items_update on public.pokemon_items for update to authenticated using (public.pokemon_is_member(collection_id)) with check (public.pokemon_is_member(collection_id));

revoke all on public.pokemon_collections, public.pokemon_allowed, public.pokemon_members, public.pokemon_items from anon;
revoke all on public.pokemon_collections, public.pokemon_allowed, public.pokemon_members, public.pokemon_items from authenticated;
grant select, update on public.pokemon_collections to authenticated;
grant select on public.pokemon_allowed, public.pokemon_members to authenticated;
grant select, insert, update on public.pokemon_items to authenticated;

insert into public.pokemon_collections(name) values ('Collezione di casa');

-- Applicato su DR HUB il 19/12/2026 (migrazione «pokemon_init»).
-- Le due email ammesse (le stesse della Libreria) si aggiungono a parte, senza scriverle in questo file
-- perché il repository è pubblico:
-- insert into public.pokemon_allowed(email, collection_id, name)
--   select email, (select id from public.pokemon_collections where name = 'Collezione di casa'), name
--   from public.libreria_allowed;
