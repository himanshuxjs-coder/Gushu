alter table public.conversation_settings
  add column if not exists locked_at timestamptz;

update public.conversation_settings
set locked_at = coalesce(locked_at, updated_at, now())
where is_locked = true
  and locked_at is null;

create or replace function public.lock_conversation_for_both(p_conversation_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_user1 uuid;
  v_user2 uuid;
  v_pin_count integer;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;

  select c.user1_id, c.user2_id
    into v_user1, v_user2
  from public.conversations c
  where c.id = p_conversation_id;

  if v_user1 is null or v_user2 is null
     or v_user_id not in (v_user1, v_user2) then
    raise exception 'Conversation not found or access denied';
  end if;

  select count(*)::integer
    into v_pin_count
  from public.conversation_settings cs
  where cs.conversation_id = p_conversation_id
    and cs.user_id in (v_user1, v_user2)
    and cs.pin_hash is not null;

  if v_pin_count <> 2 then
    raise exception 'Both participants must set a chat PIN before locking this conversation';
  end if;

  update public.conversation_settings
  set is_locked = true,
      locked_at = now(),
      updated_at = now()
  where conversation_id = p_conversation_id
    and user_id in (v_user1, v_user2);
end;
$$;

revoke all on function public.lock_conversation_for_both(uuid) from public, anon;
grant execute on function public.lock_conversation_for_both(uuid) to authenticated;
