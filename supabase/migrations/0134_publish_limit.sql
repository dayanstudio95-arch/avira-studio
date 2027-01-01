-- 0134: couples who asked not to have their photos published (Avira 2027-01-01; docs/FEATURES.md §12קצה).
--
-- It was written in the notes, at signing or on WhatsApp, so nothing could stop a starred gallery from appearing on a
-- photographer's public page. Now one mark on the event and on its lead:
--   { "level": "no" | "ask", "note": text }      NULL = publishing is allowed (the contract's default)
-- "no": never. "ask": only after the couple says yes. Read by the studio's screens, the crew reminder (the level only,
-- never the note) and the gallery worker (a photographer's page leaves these weddings out).
--
-- Kept equal on both rows by the database, as requested_staff is (0133). Only adds; not among the columns the calendar
-- sync listens to.

alter table public.events add column if not exists publish_limit jsonb
  check (publish_limit is null or (jsonb_typeof(publish_limit) = 'object' and coalesce(publish_limit->>'level', '') in ('no', 'ask')));
alter table public.leads add column if not exists publish_limit jsonb
  check (publish_limit is null or (jsonb_typeof(publish_limit) = 'object' and coalesce(publish_limit->>'level', '') in ('no', 'ask')));
comment on column public.events.publish_limit is 'The couple''s limit on publishing their photos: {level no|ask, note} (0134); null = allowed. Kept equal to the lead''s.';
comment on column public.leads.publish_limit is 'The couple''s limit on publishing their photos (0134), before and after there is an event.';

create or replace function public.event_takes_publish_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.source_lead_id is not null and new.publish_limit is null then
    select l.publish_limit into new.publish_limit
      from public.leads l
     where l.id = new.source_lead_id and l.tenant_id = new.tenant_id;
  end if;
  return new;
end $$;

-- "zz_": after set_tenant_id (triggers of one kind run by name).
drop trigger if exists zz_event_takes_publish_limit on public.events;
create trigger zz_event_takes_publish_limit
  before insert or update of source_lead_id on public.events
  for each row execute function public.event_takes_publish_limit();

-- Each side writes only when the other differs, so the two triggers stop after one round.
create or replace function public.sync_publish_limit()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'events' then
    if new.source_lead_id is not null then
      update public.leads l set publish_limit = new.publish_limit
       where l.id = new.source_lead_id and l.tenant_id = new.tenant_id
         and l.publish_limit is distinct from new.publish_limit;
    end if;
  else
    update public.events e set publish_limit = new.publish_limit
     where e.source_lead_id = new.id and e.tenant_id = new.tenant_id
       and e.publish_limit is distinct from new.publish_limit;
  end if;
  return null;
end $$;

drop trigger if exists sync_publish_limit_to_lead on public.events;
create trigger sync_publish_limit_to_lead
  after update of publish_limit on public.events
  for each row when (old.publish_limit is distinct from new.publish_limit)
  execute function public.sync_publish_limit();

drop trigger if exists sync_publish_limit_to_event on public.leads;
create trigger sync_publish_limit_to_event
  after update of publish_limit on public.leads
  for each row when (old.publish_limit is distinct from new.publish_limit)
  execute function public.sync_publish_limit();

revoke execute on function public.event_takes_publish_limit() from public, anon, authenticated;
revoke execute on function public.sync_publish_limit() from public, anon, authenticated;
