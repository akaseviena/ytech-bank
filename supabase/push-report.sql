-- How many phone pushes did not go out in the last 7 days, and why. Read-only; run when asked.
--
-- First row: the number. The rest: the breakdown.
--   no record         the server never recorded it: the trigger did not fire, the request did not
--                     arrive (see net._http_response, kept 6 hours), or it could not write the log
--   processing        the server started and did not finish
--   no_token          the person has no registered phone
--   expo_rejected, expo_unreachable, error      see push_log.detail
--   unknown_title     the database writes a title the server does not know
--   name_match        none / several / error: the push went (or would have) without the sender's name
-- Not counted as lost: sent, before_push (older than pushes), not_a_person (bonus, top-up), and the
-- sender's own rows ("Money sent").

with rows as (
  select coalesce(l.outcome, 'no record') as outcome, coalesce(l.name_match, '-') as name_match
    from public.notifications n
    left join public.push_log l on l.notification_id = n.id
   where n.type = 'transfer'
     and n.title is distinct from 'Money sent'
     and n.created_at > now() - interval '7 days'
)
select 'NOT SENT, total' as outcome, '-' as name_match, count(*) as count
  from rows where outcome not in ('sent', 'before_push', 'not_a_person')
union all
select outcome, name_match, count(*) from rows group by outcome, name_match;
