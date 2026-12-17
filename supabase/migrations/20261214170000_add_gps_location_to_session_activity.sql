create table if not exists public.account_session_locations (
  user_id uuid not null references auth.users(id) on delete cascade,
  session_id uuid not null,
  latitude double precision not null check (latitude between -90 and 90),
  longitude double precision not null check (longitude between -180 and 180),
  accuracy_m double precision check (accuracy_m is null or accuracy_m >= 0),
  captured_at timestamptz not null default now(),
  primary key (user_id, session_id)
);

alter table public.account_session_locations enable row level security;

create policy "Users can read their own session locations"
  on public.account_session_locations for select to authenticated
  using (user_id = (select auth.uid()));
create policy "Users can insert their own session locations"
  on public.account_session_locations for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy "Users can update their own session locations"
  on public.account_session_locations for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

create or replace function public.save_my_session_location(
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision default null
)
returns boolean
language plpgsql
security invoker
set search_path to ''
as $function$
declare
  v_user_id uuid := auth.uid();
  v_session_id uuid := nullif(auth.jwt()->>'session_id', '')::uuid;
begin
  if v_user_id is null or v_session_id is null
     or p_latitude is null or p_longitude is null
     or p_latitude not between -90 and 90
     or p_longitude not between -180 and 180
     or (p_accuracy_m is not null and p_accuracy_m < 0) then
    return false;
  end if;

  insert into public.account_session_locations
    (user_id, session_id, latitude, longitude, accuracy_m, captured_at)
  values
    (v_user_id, v_session_id, p_latitude, p_longitude, p_accuracy_m, now())
  on conflict (user_id, session_id) do update
    set latitude = excluded.latitude,
        longitude = excluded.longitude,
        accuracy_m = excluded.accuracy_m,
        captured_at = excluded.captured_at
    where public.account_session_locations.user_id = v_user_id;
  return found;
end;
$function$;

revoke all on function public.save_my_session_location(double precision, double precision, double precision) from public, anon;
grant execute on function public.save_my_session_location(double precision, double precision, double precision) to authenticated;

drop function if exists public.get_my_session_activity();
create function public.get_my_session_activity()
returns table(
  session_id uuid, login_at timestamptz, last_seen_at timestamptz,
  ip_address text, user_agent text, is_active boolean, is_current boolean,
  latitude double precision, longitude double precision, accuracy_m double precision,
  location_captured_at timestamptz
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
    a.is_active, a.is_current, l.latitude, l.longitude, l.accuracy_m, l.captured_at
  from all_sessions a
  left join public.account_session_locations l
    on l.user_id = auth.uid() and l.session_id = a.session_id
  order by a.login_at desc;
$function$;

revoke all on function public.get_my_session_activity() from public, anon;
grant execute on function public.get_my_session_activity() to authenticated;
