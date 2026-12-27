-- The couple builds the album themselves, chapter by chapter (Avira, 2026-12-27, the owner's request;
-- docs/FEATURES.md §12קעה). `album_guide` on a gallery: this couple gets it (off for every gallery there is — it starts
-- with one or two couples). On the studio's settings: { all, plan: [{ id, photos, pages }] } — every couple gets it, and
-- the recommended photos and pages of each chapter (null = the numbers in the code). Only adds. The album itself stays
-- the same document (films_albums): its pages just carry their chapter.
alter table public.films_galleries add column if not exists album_guide boolean not null default false;
alter table public.films_studio_settings add column if not exists album_guide jsonb;
