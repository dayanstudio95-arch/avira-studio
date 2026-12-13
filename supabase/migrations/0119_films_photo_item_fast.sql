-- 0119: films_photo_item finds the photo with one jsonb path query instead of expanding the whole list.
--
-- Why (2026-12-13, the owner: "המערכת זזה לאט, ברמה שהיא לא נטענת"): the gallery Worker reads ONE photo with this
-- function on every edge-cache miss — and, for a guest of a gallery that keeps sets from the guests (30 of 31
-- galleries, 0098), on EVERY photo, before the cache. The old body expanded the gallery's whole list (2,000–2,700
-- photos) into numbered rows and materialized them on each call: 55 ms on average since the galleries went live,
-- 170 ms to 1.1 s on the largest gallery when measured, and 1.75 s per call while guests were browsing. It was by far
-- the largest share of the database's time (1.27M calls, 19 h), and the studio's own screens (leads, WhatsApp,
-- events) waited behind it, 40x slower than usual.
--
-- Now: the photo is found with jsonb_path_query_first (3–4 ms on the largest gallery, the same item — the first
-- with that key, in list order). The list is expanded only for "full quality" (p_copies), with the same query as
-- before, so copies, their order and the limit of 50 are unchanged. The answer's shape is unchanged; a gallery
-- that is not found still gives NULL, a key that is not found still gives "item": null.
--
-- Rollback: the body of films_photo_item in 0095_galleries.sql (CREATE OR REPLACE with it).

CREATE OR REPLACE FUNCTION public.films_photo_item(p_gallery_id text, p_tenant_id uuid, p_key text, p_copies boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  with p as (
    select p.data, p.version, g.photos_visible_version as visible
      from public.films_photos p
      join public.films_galleries g on g.id = p.gallery_id
     where p.gallery_id = p_gallery_id and g.tenant_id = p_tenant_id and p.tenant_id = p_tenant_id
  )
  select jsonb_build_object(
    'item', case when jsonb_typeof(p.data -> 'items') = 'array'
                 then jsonb_path_query_first(p.data -> 'items', '$[*] ? (@.key == $k)', jsonb_build_object('k', p_key))
            end,
    'folder', jsonb_strip_nulls(jsonb_build_object(
      'folderUrl', p.data -> 'folderUrl',
      'provider', p.data -> 'provider',
      'pathRoot', p.data -> 'pathRoot',
      'timesV', p.data -> 'timesV'
    )),
    -- Only for "full quality": the whole list, as before (a CASE branch runs only when it is taken).
    'copies', case when p_copies then coalesce((
      select jsonb_agg(c.v order by c.n)
        from (
          select i.value as v, i.n
            from jsonb_array_elements(case when jsonb_typeof(p.data -> 'items') = 'array' then p.data -> 'items' else '[]'::jsonb end)
                   with ordinality as i(value, n),
                 (select e.value as v, e.n
                    from jsonb_array_elements(case when jsonb_typeof(p.data -> 'items') = 'array' then p.data -> 'items' else '[]'::jsonb end)
                           with ordinality as e(value, n)
                   where e.value ->> 'key' = p_key
                   order by e.n
                   limit 1) h
           where i.n <> h.n
             and (lower(i.value ->> 'name') = lower(h.v ->> 'name')
                  or (jsonb_typeof(h.v -> 't') = 'number' and i.value -> 't' = h.v -> 't'))
             and (jsonb_typeof(i.value -> 'ar') is distinct from 'number'
                  or jsonb_typeof(h.v -> 'ar') is distinct from 'number'
                  or abs((i.value ->> 'ar')::numeric - (h.v ->> 'ar')::numeric) < 0.03)
           order by i.n
           limit 50
        ) c
    ), '[]'::jsonb) else '[]'::jsonb end,
    'version', p.version,
    'visibleVersion', p.visible
  )
  from p;
$function$;

-- The same rights as before (CREATE OR REPLACE keeps them; said again so a fresh database gets them too).
REVOKE ALL ON FUNCTION public.films_photo_item(text, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.films_photo_item(text, uuid, text, boolean) TO service_role;
