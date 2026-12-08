-- 0118: an album order sent to print marks its event's album "נשלח" (Avira, 2026-12-08).
--
-- The owner (screenshot of the dashboard, "נועה ופרטיק"): every album marked "נשלח להדפסה" on its album order should
-- also show "נשלח" in green in the dashboard's "אלבום" column and on the work-status page. Both read the event's own
-- marker (events.album_status), which nothing set: 21 events whose order was already in print still said "לא נשלח".
--
-- This is the deliberate, owner-approved link between the Wedding Albums module and the pre-existing simple marker
-- that CLAUDE.md asks to be decided separately: one way only (order → event), only to 'sent', never back. Nothing else
-- reacts to album_status except the album reminder (which skips 'sent' — right, the album is already at the print shop)
-- and custom audiences filtering on it (none on 2026-12-08); the calendar sync does not watch this column.
--
-- 1. From now on: the order reaching "נשלח להדפסה" / "נמסר ללקוח" / "הושלם" (or being linked to its event while there)
--    marks the event, in the same studio. security definer: an album_manager may change the order without being
--    allowed to edit events.
-- 2. The events whose order is already there (21 on 2026-12-08).

create or replace function public.album_order_marks_event_album_sent()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.event_id is not null
     and new.workflow_status in ('in_print', 'delivered', 'completed')
     and (tg_op = 'INSERT'
          or old.workflow_status is distinct from new.workflow_status
          or old.event_id is distinct from new.event_id) then
    update public.events
       set album_status = 'sent'
     where id = new.event_id
       and tenant_id = new.tenant_id
       and album_status is distinct from 'sent';
  end if;
  return null;
end;
$$;

revoke all on function public.album_order_marks_event_album_sent() from public, anon, authenticated;

drop trigger if exists album_order_marks_event_album_sent on public.album_orders;
create trigger album_order_marks_event_album_sent
  after insert or update of workflow_status, event_id on public.album_orders
  for each row execute function public.album_order_marks_event_album_sent();

update public.events e
   set album_status = 'sent'
  from public.album_orders o
 where o.event_id = e.id
   and o.tenant_id = e.tenant_id
   and o.workflow_status in ('in_print', 'delivered', 'completed')
   and e.album_status is distinct from 'sent';
