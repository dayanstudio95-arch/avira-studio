-- 0120: films_photo_item unpacks the gallery's list once per call, not six times.
--
-- Why (2026-12-13, after 0119): measured exactly (EXPLAIN ANALYZE on the largest gallery), most of the time was not
-- expanding the list but unpacking it. films_photos.data is stored compressed (pglz, 240 kB for 750 kB of JSON),
-- and every `p.data -> 'x'` in the function unpacked all of it again: about 2 ms each, six times per call.
-- 0119 removed the expansion (40 ms -> 25-35 ms); this removes the repeated unpacking.
--
-- Now: the CTE is MATERIALIZED and takes `data #> '{}'` (the whole value, unpacked once into memory; Postgres hands the
-- unpacked value back as is for an empty path), so the later reads are from memory. Everything else is 0119 as is:
-- the same answer, copies only for "full quality", the same rights.
--
-- Rollback: 0119_films_photo_item_fast.sql (or the body in 0095_galleries.sql).

CREATE OR REPLACE FUNCTION public.films_photo_item(p_gallery_id text, p_tenant_id uuid, p_key text, p_copies boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  -- MATERIALIZED + `#> '{}'`: the list is unpacked ONCE into memory. Without it every `p.data -> …` below unpacks
  -- the whole stored value again (pglz, ~2 ms each on a 2,700-photo gallery, six times per call).
  with p as materialized (
    select (p.data #> '{}') as data, p.version, g.photos_visible_version as visible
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
