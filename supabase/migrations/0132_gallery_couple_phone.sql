-- A gallery with no event in the system (Avira, 2026-12-29; docs/FEATURES.md §12קצב): the couple's phone on the gallery
-- itself, so "שלח לזוג" works without an event, and when their link went out. A gallery linked to an event keeps using
-- the event's phone and the event's own "sent" mark; both columns stay empty there. Only adds.
alter table public.films_galleries add column if not exists couple_phone text
  check (couple_phone is null or length(couple_phone) <= 30);
alter table public.films_galleries add column if not exists link_sent_at timestamptz;
comment on column public.films_galleries.couple_phone is 'The couple''s phone when the gallery has no event (0132). Studio only: never on the public pages.';
comment on column public.films_galleries.link_sent_at is 'When the link was sent to couple_phone (0132). With an event, see events.final_done_manual.';
