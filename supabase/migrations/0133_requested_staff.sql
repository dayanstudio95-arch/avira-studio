-- 0133: who the couple asked for ("הזוג ביקש", Avira 2027-01-01; docs/FEATURES.md §12קצד).
--
-- Until now it was written in the free notes ("ביקשו אותי", "רוצה את גוני", "אם אפשר ג׳וני"), so nothing could show it
-- while booking or asking the crew. Now a list on the event and on its lead:
--   [{ "staffMemberId": uuid, "name": text, "level": "must" | "prefer" }]
-- NULL or [] = nobody in particular. The studio's own screens only: no public page or message reads it.
--
-- One answer, two rows: it can be marked on the lead before there is an event, and the event is created in several
-- places (sync-lead-to-event, sync-all-signed-leads, fix-missing-event-for-lead, the calendar). So the database copies
-- it: a new / newly linked event takes its lead's list, and a change on either one is written to the other.
-- Only adds. Not in the columns the calendar sync listens to: marking never touches Google.

alter table public.events add column if not exists requested_staff jsonb
  check (requested_staff is null or jsonb_typeof(requested_staff) = 'array');
alter table public.leads add column if not exists requested_staff jsonb
  check (requested_staff is null or jsonb_typeof(requested_staff) = 'array');
comment on column public.events.requested_staff is 'Crew the couple asked for: [{staffMemberId,name,level must|prefer}] (0133). Studio only. Kept equal to the lead''s.';
comment on column public.leads.requested_staff is 'Crew the couple asked for (0133), before and after there is an event. Studio only.';

create or replace function public.event_takes_requested_staff()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.source_lead_id is not null and coalesce(new.requested_staff, '[]'::jsonb) = '[]'::jsonb then
    select l.requested_staff into new.requested_staff
      from public.leads l
     where l.id = new.source_lead_id and l.tenant_id = new.tenant_id;
  end if;
  return new;
end $$;

-- "zz_": after set_tenant_id (triggers of one kind run by name).
drop trigger if exists zz_event_takes_requested_staff on public.events;
create trigger zz_event_takes_requested_staff
  before insert or update of source_lead_id on public.events
  for each row execute function public.event_takes_requested_staff();

-- Each side writes only when the other differs, so the two triggers stop after one round.
create or replace function public.sync_requested_staff()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'events' then
    if new.source_lead_id is not null then
      update public.leads l set requested_staff = new.requested_staff
       where l.id = new.source_lead_id and l.tenant_id = new.tenant_id
         and l.requested_staff is distinct from new.requested_staff;
    end if;
  else
    update public.events e set requested_staff = new.requested_staff
     where e.source_lead_id = new.id and e.tenant_id = new.tenant_id
       and e.requested_staff is distinct from new.requested_staff;
  end if;
  return null;
end $$;

drop trigger if exists sync_requested_staff_to_lead on public.events;
create trigger sync_requested_staff_to_lead
  after update of requested_staff on public.events
  for each row when (old.requested_staff is distinct from new.requested_staff)
  execute function public.sync_requested_staff();

drop trigger if exists sync_requested_staff_to_event on public.leads;
create trigger sync_requested_staff_to_event
  after update of requested_staff on public.leads
  for each row when (old.requested_staff is distinct from new.requested_staff)
  execute function public.sync_requested_staff();

revoke execute on function public.event_takes_requested_staff() from public, anon, authenticated;
revoke execute on function public.sync_requested_staff() from public, anon, authenticated;
