-- Sample weddings on the photographers' pages (Avira, 2026-12-26, the owner's request; docs/FEATURES.md §12קעב).
-- A "חתונה לדוגמה" is a photo gallery that belongs to no couple: photos chosen by hand from an old wedding (they were on
-- Pixieset), added from "דפי צלמים" straight to one photographer's page. It is a gallery, so its photos are stored, shown
-- and removed like any other's; `sample` keeps it out of everything that is about couples: the galleries list and its
-- numbers, the link picker, the album designer's list. Never tied to an event (nothing is ever sent for it).
-- Only adds; false for every gallery there is.
alter table public.films_galleries add column if not exists sample boolean not null default false;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'films_galleries_sample_check') then
    alter table public.films_galleries
      add constraint films_galleries_sample_check check (not sample or (kind = 'photos' and event_id is null));
  end if;
end $$;

-- The galleries summary (0095) counts couples' galleries only. The one line added: "and not g.sample".
CREATE OR REPLACE FUNCTION public.films_dashboard(p_tenant_id uuid, p_films boolean, p_photos boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with mine_all as (
    select g.id, g.couple_name, g.kind, g.event_date, g.expires_at, g.created_at, g.deleted_at, g.views, g.downloads
      from public.films_galleries g
     where g.tenant_id = p_tenant_id
       and not g.sample
       and case when g.kind = 'photos' then coalesce(p_photos, false) else coalesce(p_films, false) end
  ),
  mine as (select * from mine_all where deleted_at is null),
  open as (
    select m.*, greatest(0, (m.expires_at at time zone 'Asia/Jerusalem')::date - (now() at time zone 'Asia/Jerusalem')::date) as days_left
      from mine m
     where m.expires_at > now()
  ),
  brief as (
    select o.*, jsonb_build_object('id', o.id, 'coupleName', o.couple_name, 'kind', o.kind, 'date', o.event_date, 'daysLeft', o.days_left,
             'views', o.views, 'downloads', o.downloads, 'expiresAt', o.expires_at) as j
      from open o
  )
  select jsonb_build_object(
    'open', (select count(*) from open),
    'closed', (select count(*) from mine) - (select count(*) from open),
    'trash', (select count(*) from mine_all where deleted_at is not null),
    'closing', coalesce((select jsonb_agg(x.j order by x.expires_at, x.created_at desc, x.id desc)
                           from (select * from brief where days_left <= 7 order by expires_at, created_at desc, id desc limit 12) x), '[]'::jsonb),
    'mostViewed', coalesce((select jsonb_agg(x.j order by x.views desc, x.created_at desc, x.id desc)
                              from (select * from brief where views > 0 order by views desc, created_at desc, id desc limit 5) x), '[]'::jsonb),
    'albumsSent', case when coalesce(p_photos, false) then coalesce((
        select jsonb_agg(jsonb_build_object('galleryId', x.gallery_id, 'coupleName', x.couple_name, 'submittedAt', coalesce(to_jsonb(x.submitted_at), '""'::jsonb))
                         order by x.submitted_at desc nulls last, x.gallery_id)
          from (select a.gallery_id, m.couple_name, a.submitted_at
                  from public.films_albums a
                  join mine m on m.id = a.gallery_id
                 where a.tenant_id = p_tenant_id and a.status = 'submitted'
                 order by a.submitted_at desc nulls last, a.gallery_id
                 limit 10) x), '[]'::jsonb)
      else '[]'::jsonb end
  );
$function$;

-- "שליחת דף צלם" in the chat shows first who is free on the couple's date: the photographers already on an event that
-- day, by the name the team uses. The lead coordinator sends pages but may not read events (events_select), and an empty
-- answer would have shown everyone as free — so it is asked here: names only, nothing of the event. The editor works
-- from home: never busy (as 0115). p_lead_id = the couple's own lead: their own event does not count.
create or replace function public.photographers_booked_on(p_date date, p_lead_id uuid default null)
returns text[] language plpgsql stable security definer set search_path = public as $$
declare t uuid := current_tenant_id();
begin
  if t is null or not exists (
    select 1 from profiles where id = auth.uid() and role in ('owner', 'admin', 'studio_manager', 'lead_coordinator')
  ) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce((
    select array_agg(distinct btrim(m ->> 'staffMemberName'))
      from events e
      cross join lateral jsonb_array_elements(case when jsonb_typeof(e.team) = 'array' then e.team else '[]'::jsonb end) m
     where e.tenant_id = t
       and e.date::date = p_date
       and (p_lead_id is null or e.source_lead_id is distinct from p_lead_id)
       and coalesce(m ->> 'role', '') <> 'editor'
       and btrim(coalesce(m ->> 'staffMemberName', '')) <> ''
  ), '{}');
end $$;
revoke all on function public.photographers_booked_on(date, uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.photographers_booked_on(date, uuid) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.photographers_booked_on(date, uuid) to authenticated';
  end if;
end $$;

notify pgrst, 'reload schema';
