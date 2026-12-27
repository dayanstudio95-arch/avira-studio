-- A gallery that closes within a week while the couple is still building their album (Avira, 2026-12-27, the owner's
-- decision; docs/FEATURES.md §12קעו): the studio's bell says so once, and once more only if the gallery was extended and
-- is about to close again. Called every hour of the day by the gallery Worker's clean-up. Only adds.
alter table public.films_galleries add column if not exists album_closing_told timestamptz;
comment on column public.films_galleries.album_closing_told is 'The closing time the studio was told about while the couple''s album was not sent yet (0127).';

create or replace function public.films_album_closing_bell(p_days int default 7)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  with soon as (
    select g.id, g.tenant_id, g.couple_name, g.expires_at,
           (select count(*) from jsonb_array_elements(a.data -> 'spreads') s, jsonb_array_elements(s -> 'fills') f where coalesce(f ->> 'photo', '') <> '') as photos
      from public.films_galleries g
      join public.films_albums a on a.gallery_id = g.id
     where g.kind = 'photos' and g.deleted_at is null and not g.sample
       and g.expires_at > now() and g.expires_at <= now() + make_interval(days => greatest(1, p_days))
       and g.album_closing_told is distinct from g.expires_at
       and a.status = 'draft' and a.data ->> 'guided' = 'true'
  ), told as (
    update public.films_galleries g set album_closing_told = g.expires_at
      from soon where soon.id = g.id and soon.photos > 0 and g.album_closing_told is distinct from g.expires_at
    returning g.tenant_id, soon.couple_name, soon.expires_at, soon.photos
  )
  insert into public.notifications (tenant_id, type, title, body)
  select tenant_id, 'gallery_album_closing',
         '⏳ הגלריה של ' || coalesce(nullif(couple_name, ''), 'הזוג') || ' נסגרת ב-' || to_char(expires_at at time zone 'Asia/Jerusalem', 'FMDD.FMMM') || ', והאלבום עוד לא נשלח',
         'הזוג באמצע בניית האלבום (' || case when photos = 1 then 'תמונה אחת' else photos || ' תמונות' end || ' בפנים). אחרי הסגירה הם לא יוכלו להמשיך. אפשר להאריך להם את הגלריה.'
    from told;
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.films_album_closing_bell(int) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then execute 'revoke all on function public.films_album_closing_bell(int) from anon'; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then execute 'revoke all on function public.films_album_closing_bell(int) from authenticated'; end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then execute 'grant execute on function public.films_album_closing_bell(int) to service_role'; end if;
end $$;
