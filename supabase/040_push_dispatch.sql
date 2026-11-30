-- 040: send a phone push when a transfer notification is written.
--
-- RUN ONLY AFTER the route https://app.ytechfinance.com/api/push/dispatch is deployed, and after 039.
-- Needs: pg_net, and the secret named push_dispatch_secret in the Vault.
--
-- The trigger sits on `notifications`, so every way of paying is caught, the web's call from the
-- browser included. It runs inside the money transaction, therefore nothing in it may fail that
-- transaction: any error is turned into a warning. pg_net sends the request only after the
-- transaction commits.
--
-- It does NOT fire for rows a person writes themselves (anon, authenticated): the row policy lets
-- everyone insert their own rows, and each would otherwise call the server. The rows made by
-- post_transfer pass because it is security definer, so current_user inside it is its owner. If it
-- were not, this condition would cut EVERY row, silently. The first block below stops the whole
-- migration in that case.

begin;

do $check$
begin
  if not exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'post_transfer') then
    raise exception 'push 040 stopped: public.post_transfer was not found';
  end if;
  if exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = 'post_transfer' and not p.prosecdef) then
    raise exception 'push 040 stopped: post_transfer is not security definer, the trigger condition would cut every row';
  end if;
end;
$check$;

create extension if not exists pg_net;

-- What happened to each notification the server was asked about. Written by the server only.
create table public.push_log (
  notification_id uuid primary key references public.notifications (id) on delete cascade,
  outcome         text not null,
  name_match      text,
  detail          text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index push_log_created_at_idx on public.push_log (created_at);

alter table public.push_log enable row level security;
revoke all on table public.push_log from public, anon, authenticated, service_role;
grant select, insert, update on table public.push_log to service_role;

-- what was written before pushes existed was never going to be sent: not counted as lost
insert into public.push_log (notification_id, outcome)
select id, 'before_push' from public.notifications;

create function public.push_on_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_secret text;
begin
  begin
    v_secret := (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'push_dispatch_secret');
    if v_secret is null then
      raise warning 'push: the secret push_dispatch_secret is not in the vault';
    else
      perform net.http_post(
        url := 'https://app.ytechfinance.com/api/push/dispatch',
        body := jsonb_build_object('notificationId', new.id),
        headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_secret),
        timeout_milliseconds := 10000
      );
    end if;
  exception when others then
    raise warning 'push: the request was not queued (%)', sqlerrm;
  end;
  return null;
end;
$function$;

-- a trigger function needs no execute right to fire; nobody gets one
revoke all on function public.push_on_notification() from public, anon, authenticated, service_role;

create trigger notifications_push
  after insert on public.notifications
  for each row
  when (new.type = 'transfer' and current_user not in ('anon', 'authenticated'))
  execute function public.push_on_notification();

commit;

-- Read-only check, run with the migration; its result is what to send back.
select 'trigger' as kind, tgname::text as name, tgenabled::text as detail
  from pg_trigger where tgrelid = 'public.notifications'::regclass and not tgisinternal
union all
select 'function that mentions notifications', p.oid::regprocedure::text,
       case when p.prosecdef then 'security definer' else 'security invoker' end
  from pg_proc p
 where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.prosrc ~* 'notifications'
union all
select 'vault secret present', 'push_dispatch_secret',
       (exists (select 1 from vault.secrets s where s.name = 'push_dispatch_secret'))::text
union all
select 'log rows marked before_push', 'push_log', count(*)::text
  from public.push_log where outcome = 'before_push';
