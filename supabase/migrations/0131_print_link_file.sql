-- A short print-shop link for one enlargement photo (Avira, 2026-12-29; docs/FEATURES.md §12קצא). The print shop's
-- order form takes links of up to 512 characters, and a signed Storage link is longer. A print_access_links row with
-- file_key serves that one photo on the same /print-access page and nothing else of the order. Null = as before
-- (the album, or one version of it). Only adds.
alter table public.print_access_links add column if not exists file_key text
  check (file_key is null or length(file_key) <= 500);
alter table public.print_access_links add column if not exists file_name text
  check (file_name is null or length(file_name) <= 200);
comment on column public.print_access_links.file_key is 'Set = a link for this one add-on photo (album-files key), 0131. Null = the album.';
comment on column public.print_access_links.file_name is 'The name the photo downloads under (0131).';
