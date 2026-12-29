-- "רוצים לשלם אחרת?" on the couple's payment page (Avira, 2026-12-29; docs/FEATURES.md §12קפח).
-- How the couple asked to pay instead of a bank transfer. Only a request: payment_status stays 'unpaid' until the
-- studio marks it paid. Null = bank transfer (every order until now). Written by album-portal only. Only adds.
alter table public.album_orders add column if not exists payment_choice text
  check (payment_choice is null or payment_choice in ('bit', 'cash'));
alter table public.album_orders add column if not exists payment_choice_at timestamptz;
comment on column public.album_orders.payment_choice is 'The couple asked to pay in bit / cash instead of a bank transfer (0129). A request, not a payment.';
