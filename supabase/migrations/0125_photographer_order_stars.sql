-- The photographer's page (Avira, 2026-12-27, the owner's request; docs/FEATURES.md §12קעד): the studio puts the
-- weddings in its own order, and gives a testimonial 1 to 5 stars.
-- wedding_order: gallery ids, first = first on the page. A wedding that is not in it comes after those that are, newest
-- first; empty (every page there is) = all of them newest first, as until now. stars: null = no stars, as until now.
-- Only adds; the tables' grants and policies (0102, 0103) cover the new columns.
alter table public.photographer_pages add column if not exists wedding_order text[] not null default '{}' check (cardinality(wedding_order) <= 500);
alter table public.photographer_testimonials add column if not exists stars smallint check (stars between 1 and 5);
