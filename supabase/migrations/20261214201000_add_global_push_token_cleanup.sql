create or replace function public.unregister_all_my_push_tokens()
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_deleted integer := 0;
begin
  if auth.uid() is null then
    return 0;
  end if;

  delete from public.user_push_tokens
  where user_id = auth.uid();

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$function$;

revoke all on function public.unregister_all_my_push_tokens() from public, anon;
grant execute on function public.unregister_all_my_push_tokens() to authenticated;
