create table if not exists public.account_session_devices (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid primary key,
  device_key uuid not null,
  registered_at timestamptz not null default now()
);

create index if not exists account_session_devices_user_device_idx
  on public.account_session_devices (user_id, device_key);

alter table public.account_session_devices enable row level security;
revoke all on public.account_session_devices from public, anon, authenticated;

create or replace function public.register_my_device_fingerprint(p_device_key uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_session_id uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
begin
  if v_user_id is null or v_session_id is null or p_device_key is null then
    return false;
  end if;

  insert into public.account_session_devices (user_id, session_id, device_key)
  values (v_user_id, v_session_id, p_device_key)
  on conflict (session_id) do update
    set user_id = excluded.user_id,
        device_key = excluded.device_key,
        registered_at = now()
    where public.account_session_devices.user_id = v_user_id;

  return found;
end;
$function$;

revoke all on function public.register_my_device_fingerprint(uuid) from public, anon;
grant execute on function public.register_my_device_fingerprint(uuid) to authenticated;

drop function if exists public.get_my_session_activity();
create function public.get_my_session_activity()
returns table(
  session_id uuid, login_at timestamptz, last_seen_at timestamptz,
  ip_address text, user_agent text, is_active boolean, is_current boolean,
  latitude double precision, longitude double precision, accuracy_m double precision,
  location_captured_at timestamptz, device_key uuid
)
language sql stable security definer set search_path to ''
as $function$
  with current_sessions as (
    select s.id as session_id, s.created_at as login_at,
      coalesce(s.updated_at, s.created_at) as last_seen_at,
      s.ip::text as ip_address, s.user_agent, true as is_active,
      s.id = nullif(auth.jwt()->>'session_id', '')::uuid as is_current
    from auth.sessions s where s.user_id = auth.uid()
  ),
  recent_ended_sessions as (
    select h.session_id, h.login_at, h.login_at as last_seen_at,
      h.ip::text as ip_address, h.user_agent, false as is_active, false as is_current
    from public.account_session_history h
    where h.user_id = auth.uid()
      and h.login_at >= now() - interval '7 days'
      and not exists (
        select 1 from auth.sessions s
        where s.id = h.session_id and s.user_id = auth.uid()
      )
  ),
  all_sessions as (
    select * from current_sessions union all select * from recent_ended_sessions
  )
  select a.session_id, a.login_at, a.last_seen_at, a.ip_address, a.user_agent,
    a.is_active, a.is_current, l.latitude, l.longitude, l.accuracy_m,
    l.captured_at, d.device_key
  from all_sessions a
  left join public.account_session_locations l
    on l.user_id = auth.uid() and l.session_id = a.session_id
  left join public.account_session_devices d
    on d.user_id = auth.uid() and d.session_id = a.session_id
  order by a.login_at desc;
$function$;

revoke all on function public.get_my_session_activity() from public, anon;
grant execute on function public.get_my_session_activity() to authenticated;
