-- The photographers' upload page (Avira, 2026-12-24, the owner's request: he is in Thailand in January and does not want
-- to wait for the photos): a photographer signs in at /photographer (the phone and password of staff_portal_access, 0112),
-- drops the wedding's photos, and they go to the studio's Google Drive — the event's folder, a folder of his own in it.
-- One row per photographer and event: where his photos are and how many. The photographer-portal Edge Function (service
-- role) writes it; the studio's screens read it ("יריב: 1,300 תמונות", "יצירת גלריה מהתמונות").
-- Only adds. The new table grants explicitly (production gives new tables no privileges — 0103).
create table if not exists public.photographer_uploads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  event_id uuid not null references public.events(id) on delete cascade,
  staff_member_id uuid not null references public.staff_members(id) on delete cascade,
  photographer_name text not null check (char_length(photographer_name) <= 200),
  role text not null check (role in ('photographer1', 'photographer2')),
  -- The event's folder in Drive ("ויקה & איליה 1/11/26") and his own folder in it ("איילון").
  event_folder_id text not null check (char_length(event_folder_id) <= 200),
  folder_id text not null check (char_length(folder_id) <= 200),
  -- { "": his folder, "חופה": …, "חופה/ערב": … } — the only folders an upload may go to.
  folders jsonb not null default '{}'::jsonb check (jsonb_typeof(folders) = 'object'),
  photo_count integer not null default 0 check (photo_count >= 0),
  total_bytes bigint not null default 0 check (total_bytes >= 0),
  started_at timestamp with time zone not null default now(),
  last_upload_at timestamp with time zone not null default now(),
  finished_at timestamp with time zone,
  unique (event_id, staff_member_id)
);
create index if not exists photographer_uploads_tenant_idx on public.photographer_uploads (tenant_id, event_id);
alter table public.photographer_uploads enable row level security;
drop policy if exists photographer_uploads_admin_read on public.photographer_uploads;
create policy photographer_uploads_admin_read on public.photographer_uploads for select using (
  tenant_id = current_tenant_id()
  and exists (select 1 from profiles where id = auth.uid() and role in ('owner', 'admin', 'studio_manager'))
);
revoke all on public.photographer_uploads from anon, authenticated;
grant select on public.photographer_uploads to authenticated;
grant select, insert, update, delete on public.photographer_uploads to service_role;
