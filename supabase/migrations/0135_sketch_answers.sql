-- The couple's answer to the album's sketch (Avira, 2027-01-01, the owner's request; docs/FEATURES.md §12קצח): "מאשרים",
-- or notes on its pages, from the sketch page of their gallery. One row per answer, never changed: two phones don't
-- overwrite each other, and what was approved stays known. album_rev = the album's copy they saw (films_albums.rev).
-- A table of its own: any write to films_albums makes a new copy there. Written by the gallery Worker only.
-- Only adds. The new table grants explicitly (production gives new tables no privileges — 0103).
create table if not exists public.films_sketch_answers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  gallery_id text not null references public.films_galleries(id) on delete cascade,
  approved boolean not null,
  -- [{ "spread": the page's id, "page": its number then, "text": … }]; none with an approval.
  notes jsonb not null default '[]'::jsonb check (jsonb_typeof(notes) = 'array' and jsonb_array_length(notes) <= 60),
  album_rev bigint not null,
  created_at timestamptz not null default now(),
  check (approved = (jsonb_array_length(notes) = 0))
);
create index if not exists films_sketch_answers_gallery_idx on public.films_sketch_answers (gallery_id, created_at);
alter table public.films_sketch_answers enable row level security;
drop policy if exists films_sketch_answers_select on public.films_sketch_answers;
create policy films_sketch_answers_select on public.films_sketch_answers for select using (tenant_id = current_tenant_id());
revoke all on public.films_sketch_answers from anon, authenticated;
grant select on public.films_sketch_answers to authenticated;
grant select, insert, update, delete on public.films_sketch_answers to service_role;
