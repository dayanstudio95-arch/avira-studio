-- The guest count as the couple wrote it: "220-250" (Avira, 2026-12-29; docs/FEATURES.md §12קצ).
-- guest_count keeps a single number (the middle of a range) for anything that needs one; this is what the studio
-- sees. 'לא ידוע' = the bot asked and got no clear answer. Null = a plain number, or nothing yet. Only adds.
alter table public.whatsapp_conversations add column if not exists guest_count_text text
  check (guest_count_text is null or length(guest_count_text) <= 40);
comment on column public.whatsapp_conversations.guest_count_text is 'The guest count as written, when it is not one number: a range, or ''לא ידוע'' (0130).';
