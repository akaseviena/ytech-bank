-- 039: phone push tokens.
--
-- One row per device token, and the token is the key: a phone belongs to one account at a time.
-- Nobody signed in to the app touches the table. Two functions do it for them, because when a
-- second person signs in on the same phone the token has to MOVE to them, and a row-level policy
-- would not let them take over a row that is still somebody else's (the first person would go on
-- being told about their money on that phone).
--
-- The sender (the server, service_role) reads tokens and removes dead ones.
-- Topic preferences are deliberately absent: for the prototype they are the phone's own settings.
--
-- Rights are stated in full here and do not rely on any default: everything is taken away first,
-- then exactly what is needed is given back.

begin;

create table public.push_tokens (
  token      text primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  platform   text not null check (platform in ('ios', 'android')),
  updated_at timestamptz not null default now()
);

create index push_tokens_user_id_idx on public.push_tokens (user_id);

-- row level security on, with no policy: closed to every client role even if a grant appears later
alter table public.push_tokens enable row level security;
revoke all on table public.push_tokens from public, anon, authenticated, service_role;
grant select, delete on table public.push_tokens to service_role;

-- Called by the app on every start with a signed-in person (a token can change).
create function public.register_push_token(p_token text, p_platform text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;
  if p_token is null or length(p_token) > 200 or p_token !~ '^Expo(nent)?PushToken\[.+\]$' then
    raise exception 'INVALID_TOKEN' using errcode = '22023';
  end if;
  if p_platform is null or p_platform not in ('ios', 'android') then
    raise exception 'INVALID_PLATFORM' using errcode = '22023';
  end if;

  insert into public.push_tokens (token, user_id, platform, updated_at)
  values (p_token, v_user, p_platform, now())
  on conflict (token) do update
    set user_id = excluded.user_id, platform = excluded.platform, updated_at = excluded.updated_at;
end;
$function$;

-- Called by the app BEFORE it signs out. Removes only the caller's own row; a token that is not
-- there, or is somebody else's, is left alone without an error.
create function public.unregister_push_token(p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := auth.uid();
begin
  if v_user is null then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  delete from public.push_tokens where token = p_token and user_id = v_user;
end;
$function$;

revoke all on function public.register_push_token(text, text) from public, anon, authenticated, service_role;
revoke all on function public.unregister_push_token(text) from public, anon, authenticated, service_role;
grant execute on function public.register_push_token(text, text) to authenticated;
grant execute on function public.unregister_push_token(text) to authenticated;

commit;

-- Read-only check, run with the migration; its result is what to send back.
select 'column' as kind, column_name::text as name,
       data_type::text || case when is_nullable = 'NO' then ' not null' else '' end as detail
  from information_schema.columns
 where table_schema = 'public' and table_name = 'push_tokens'
union all
select 'row level security', 'push_tokens', relrowsecurity::text
  from pg_class where oid = 'public.push_tokens'::regclass
union all
select 'table rights', r.name,
       concat_ws(' ',
         case when has_table_privilege(r.name, 'public.push_tokens', 'select') then 'select' end,
         case when has_table_privilege(r.name, 'public.push_tokens', 'insert') then 'insert' end,
         case when has_table_privilege(r.name, 'public.push_tokens', 'update') then 'update' end,
         case when has_table_privilege(r.name, 'public.push_tokens', 'delete') then 'delete' end)
  from (values ('anon'), ('authenticated'), ('service_role')) as r (name)
union all
select 'function', p.oid::regprocedure::text,
       'anon ' || has_function_privilege('anon', p.oid, 'execute')
       || ', authenticated ' || has_function_privilege('authenticated', p.oid, 'execute')
       || ', service_role ' || has_function_privilege('service_role', p.oid, 'execute')
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and p.proname in ('register_push_token', 'unregister_push_token')
union all
select 'default', 'a new function made by postgres is open to PUBLIC',
       (not exists (
          select 1 from pg_default_acl d
           where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 0 and d.defaclobjtype = 'f'
             and not exists (select 1 from aclexplode(d.defaclacl) a where a.grantee = 0)
       ))::text
union all
select 'anon can execute', p.oid::regprocedure::text,
       case when p.prosecdef then 'security definer' else '' end
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace
   and has_function_privilege('anon', p.oid, 'execute');
