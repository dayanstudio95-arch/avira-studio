-- The couple's "הורדה מגוגל דרייב" button (Avira, 2026-12-26, the owner's request; docs/FEATURES.md §12קעג).
-- A photo gallery whose folder is on Google Drive offers the couple the folder itself, next to the download made in the
-- browser. On for every gallery; the studio can turn it off for one. (Never shown for a gallery with hidden photos, to
-- guests, or before the download code: the Worker decides that.) Only adds; false for every gallery there is.
alter table public.films_galleries add column if not exists drive_button_off boolean not null default false;
