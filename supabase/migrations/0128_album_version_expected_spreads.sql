-- How many spreads the studio picked for a hand-uploaded sketch version (Avira, 2026-12-29; docs/FEATURES.md §12קפ).
-- One file too big for the storage used to leave a version short of a page and shown to the couple anyway. With the
-- number kept, the order page knows which pages are missing, also after a refresh. Null = older versions and versions made
-- by the sketch editor (those are published only when whole). Only adds.
alter table public.album_versions add column if not exists expected_spreads integer
  check (expected_spreads is null or expected_spreads > 0);
comment on column public.album_versions.expected_spreads is 'Files picked for a hand-uploaded version; fewer album_spreads rows = pages are missing (0128).';
