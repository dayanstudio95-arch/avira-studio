-- 0121: films_tenant_info and the two studio stand-ins it calls keep their plans between calls (plpgsql).
--
-- Why (2026-12-13, after 0119/0120, §12קסג): the gallery Worker calls films_tenant_info on EVERY request, an
-- edge-cache hit included — about 22 times a second while guests scroll a gallery (3,304 calls in 2.5 minutes),
-- 4–6 ms each, 19 of the 31 seconds the database worked in that window. Almost none of it was work (the query
-- itself takes 0.17 ms): a SQL function with SECURITY DEFINER + SET search_path is never inlined and is planned
-- again on every call — films_tenant_info and the three helper calls inside it (tenant_access_state,
-- tenant_has_module x2), each one planned again.
--
-- Now: the same three functions in plpgsql, which keeps each query's plan for the connection (PostgREST keeps its
-- connections). The rules are word for word the same, and still in ONE place: films_tenant_info calls the two
-- stand-ins as before (the Worker tests turn films on by replacing tenant_has_module — that keeps working). On
-- staging, measured in the database: 0.89 ms → 0.23 ms a call.
--
-- The same answers: on staging, every studio and a missing one × no caller, service_role, anon, an unknown user
-- and every profile as 'authenticated' — 775 of 775 identical for films_tenant_info, and the same for the two
-- stand-ins with each module. The rights do not change (CREATE OR REPLACE keeps them; said again below).
-- tenant_is_writable and the RLS gates of 0095/0096 call the stand-ins as before.
--
-- Rollback: the three bodies in 0095_galleries.sql (CREATE OR REPLACE with them).

create or replace function public.tenant_has_module(tid uuid, module_key text)
returns boolean language plpgsql stable security definer set search_path = public as $$
begin
  -- Avira: photo galleries and the CRM on, films off.
  return module_key in ('photos', 'crm') and exists (
    select 1 from public.tenants t
     where t.id = tid
       and (coalesce(auth.role(), '') <> 'authenticated' or t.id = public.current_tenant_id()));
end
$$;

create or replace function public.tenant_access_state(tid uuid)
returns text language plpgsql stable security definer set search_path = public as $$
begin
  -- Avira has no subscription: a studio that exists is 'ok'. A caller who may not see the studio gets NULL.
  return (select case when exists (select 1 from public.tenants t where t.id = tid) then 'ok' else 'blocked' end
           where coalesce(auth.role(), '') <> 'authenticated' or tid = public.current_tenant_id());
end
$$;

CREATE OR REPLACE FUNCTION public.films_tenant_info(p_tenant_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  result jsonb;
begin
  select jsonb_build_object(
    'id', t.id,
    'name', t.name,
    'display_name_to_clients', t.display_name_to_clients,
    'logo_url', t.logo_url,
    'phone', t.phone,
    'whatsapp_number', t.whatsapp_number,
    'instagram_url', t.instagram_url,
    'facebook_url', t.facebook_url,
    'slug', t.slug,
    'accent_color', t.accent_color,
    'access', public.tenant_access_state(t.id),
    'films', public.tenant_has_module(t.id, 'films'),
    'photos', public.tenant_has_module(t.id, 'photos'),
    'access_version', coalesce((select s.access_version from public.films_studio_settings s where s.tenant_id = t.id), 0)
  )
  into result
  from public.tenants t
  where t.id = p_tenant_id;
  return result;
end
$function$;

-- The same rights as before.
revoke all on function public.tenant_has_module(uuid, text) from public, anon;
revoke all on function public.tenant_access_state(uuid) from public, anon;
grant execute on function public.tenant_has_module(uuid, text) to authenticated, service_role;
grant execute on function public.tenant_access_state(uuid) to authenticated, service_role;
revoke all on function public.films_tenant_info(uuid) from public, anon, authenticated;
grant execute on function public.films_tenant_info(uuid) to service_role;
