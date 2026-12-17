create or replace function public.remove_my_signed_out_session(p_session_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id uuid := auth.uid();
begin
  if v_user_id is null or p_session_id is null then
    return false;
  end if;

  -- Only allow removing a session that has already ended and belongs to the caller.
  if exists (
    select 1 from auth.sessions s
    where s.id = p_session_id and s.user_id = v_user_id
  ) then
    return false;
  end if;

  delete from public.account_session_history h
  where h.user_id = v_user_id and h.session_id = p_session_id;

  if not found then
    return false;
  end if;

  delete from public.account_session_devices d
  where d.user_id = v_user_id and d.session_id = p_session_id;

  delete from public.account_session_presence p
  where p.user_id = v_user_id and p.session_id = p_session_id;

  return true;
end;
$function$;

revoke all on function public.remove_my_signed_out_session(uuid) from public, anon;
grant execute on function public.remove_my_signed_out_session(uuid) to authenticated;
