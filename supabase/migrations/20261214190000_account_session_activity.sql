create schema if not exists private;

create table if not exists public.account_session_history (
  session_id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  login_at timestamptz not null,
  ip inet,
  user_agent text
);

create index if not exists account_session_history_user_login_idx
  on public.account_session_history (user_id, login_at desc);

alter table public.account_session_history enable row level security;
revoke all on public.account_session_history from anon, authenticated;

create or replace function private.capture_account_session_login()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.account_session_history (session_id, user_id, login_at, ip, user_agent)
  values (new.id, new.user_id, coalesce(new.created_at, now()), new.ip, new.user_agent)
  on conflict (session_id) do nothing;

  delete from public.account_session_history
  where login_at < now() - interval '30 days';

  return new;
end;
$$;

drop trigger if exists capture_account_session_login on auth.sessions;
create trigger capture_account_session_login
after insert on auth.sessions
for each row execute function private.capture_account_session_login();

-- Preserve sessions that were already active when session history was introduced.
insert into public.account_session_history (session_id, user_id, login_at, ip, user_agent)
select id, user_id, coalesce(created_at, now()), ip, user_agent
from auth.sessions
on conflict (session_id) do nothing;

create or replace function public.get_my_session_activity()
returns table (
  session_id uuid,
  login_at timestamptz,
  last_seen_at timestamptz,
  ip_address text,
  user_agent text,
  is_active boolean,
  is_current boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  with current_sessions as (
    select
      s.id as session_id,
      s.created_at as login_at,
      coalesce(s.updated_at, s.created_at) as last_seen_at,
      s.ip::text as ip_address,
      s.user_agent,
      true as is_active,
      s.id = nullif(auth.jwt()->>'session_id', '')::uuid as is_current
    from auth.sessions s
    where s.user_id = auth.uid()
  ),
  recent_ended_sessions as (
    select
      h.session_id,
      h.login_at,
      h.login_at as last_seen_at,
      h.ip::text as ip_address,
      h.user_agent,
      false as is_active,
      false as is_current
    from public.account_session_history h
    where h.user_id = auth.uid()
      and h.login_at >= now() - interval '7 days'
      and not exists (
        select 1 from auth.sessions s
        where s.id = h.session_id and s.user_id = auth.uid()
      )
  )
  select * from current_sessions
  union all
  select * from recent_ended_sessions
  order by login_at desc;
$$;

revoke all on function public.get_my_session_activity() from public, anon;
grant execute on function public.get_my_session_activity() to authenticated;

create or replace function public.revoke_my_session(p_session_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null or p_session_id is null then
    return false;
  end if;

  delete from auth.sessions
  where id = p_session_id
    and user_id = auth.uid()
    and id <> nullif(auth.jwt()->>'session_id', '')::uuid;

  return found;
end;
$$;

revoke all on function public.revoke_my_session(uuid) from public, anon;
grant execute on function public.revoke_my_session(uuid) to authenticated;
