-- One resolution watermark per tenant conversation. A newer inbound message
-- never inherits the previous resolution, and no conversation state is edited.
create table public.atendimento_pending_resolutions (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  conversation_id uuid not null references public.conversations(id) on delete cascade,
  anchor_message_id text not null check (length(anchor_message_id) between 1 and 512),
  anchor_at timestamptz not null,
  resolved_at timestamptz not null default now(),
  resolved_by text not null,
  primary key (tenant_id, conversation_id)
);
alter table public.atendimento_pending_resolutions enable row level security;
revoke all on public.atendimento_pending_resolutions from public, anon, authenticated;
grant select, insert, update on public.atendimento_pending_resolutions to authenticated;

create policy atendimento_resolution_operator on public.atendimento_pending_resolutions
  to authenticated
  using (
    tenant_id::text = (select auth.jwt()->>'tenant_id')
    and (select auth.jwt()->>'source') = 'authenticated_request'
    and (select auth.jwt()->>'app_role') in ('operator','manager','admin','saas_admin')
  )
  with check (
    tenant_id::text = (select auth.jwt()->>'tenant_id')
    and (select auth.jwt()->>'source') = 'authenticated_request'
    and (select auth.jwt()->>'app_role') in ('operator','manager','admin','saas_admin')
    and exists (
      select 1 from public.conversations c
      where c.id = conversation_id and c.tenant_id = atendimento_pending_resolutions.tenant_id
    )
  );

create function public.atendimento_pending_reason(p_type text, p_text text)
returns text language sql immutable security invoker set search_path = pg_catalog, public
as $reason$
select case
    when p_type in ('audio', 'image', 'video', 'file', 'document') then 'attachment_review'
    when p_type <> 'text' or p_words = '' then null
    when p_words ~ '(^| )yo +te +(escribo|aviso|confirmo|llamo|contacto)( |$)'
      or p_words ~ '(^| )(te|les) +(escribo|aviso|confirmo|llamo|contacto) +yo( |$)'
      or p_words ~ '(^| )(te|les) +(escribo|aviso|confirmo|llamo|contacto)( +(cuando|luego|mañana|más tarde|después|si)( |$)|$)'
      or p_words ~ '(^| )(eu +)?(te +)?(aviso|escrevo|confirmo)( +eu)? +(depois|amanh[ãa]|mais tarde)( |$)'
      or p_words ~ '(^| )(me +fijo +y|cuando +sepa|cuando +pueda) +te +(escribo|aviso|confirmo)( |$)' then null
    when p_words ~ '(^| )(precio|preço|valor|costo|cuesta|quanto|cuanto|cuánto|tarifa)( |[?]|$)' then 'price_question'
    when p_words ~ '(^| )(agendar|agenda|agendo|turno|cita|horario|horário|horarios|horários|disponible|disponibilidade|disponibilidad|reservar)( |[?]|$)' then 'schedule_question'
    when strpos(p_words, '?') > 0 then 'customer_question'
    when p_words ~ '(^| )(quiero|preciso|necesito|gostaria|quisiera|quiero saber|me interesa|tenho interesse|eu quero|pode me|pod[ée]s pasar)( |$)' then 'message_review'
    else null end
from (select trim(regexp_replace(lower(coalesce(p_text, '')), '[^[:alnum:] ?]+', ' ', 'g')) as p_words) w;
$reason$;

revoke all on function public.atendimento_pending_reason(text, text) from public, anon, authenticated;
grant execute on function public.atendimento_pending_reason(text, text) to authenticated;

-- Independent cursor for the old slice: page through at most 120 indexed
-- conversation candidates in each call, ordered by oldest activity first.
-- The candidate cursor remains available even if a slice has no matching cards.
create function public.atendimento_older_pending(
  p_tenant uuid, p_cursor_time timestamptz, p_cursor_id uuid
)
returns jsonb language sql stable security invoker set search_path = pg_catalog, public
as $older$
with context as materialized (
  select now() as at
  where auth.jwt()->>'source' = 'authenticated_request'
    and auth.jwt()->>'tenant_id' = p_tenant::text
    and auth.jwt()->>'app_role' in ('operator','manager','admin','saas_admin')
), candidates as materialized (
  select c.id, c.phone, c.name, c.updated_at
  from public.conversations c cross join context x
  where c.tenant_id = p_tenant and c.archived_at is null
    and c.updated_at between x.at - interval '7 days' and x.at
    and (p_cursor_time is null or (c.updated_at, c.id) > (p_cursor_time, p_cursor_id))
  order by c.updated_at, c.id
  limit 121
), batch as materialized (
  select * from candidates order by updated_at, id limit 120
), matching as materialized (
  select c.id, c.phone, left(coalesce(nullif(c.name, ''), c.phone), 80) as name,
    left(nullif(s.assigned_operator, ''), 80) as responsible, m.created_at as at,
    m.reason, true as "hasConversation", m.id as "anchorMessageId", c.updated_at
  from batch c
  cross join context x
  cross join lateral (
    select m.id, m.created_at, m.sender, public.atendimento_pending_reason(m.type, m.text) as reason
    from public.messages m
    where m.tenant_id = p_tenant and m.conversation_id = c.id
      and m.created_at between x.at - interval '7 days' and x.at
      and m.type <> 'reaction'
      and not (m.type = 'text' and coalesce(m.text, '') ~* 'reagiu a uma mensagem|reaccion(ó|o) a un mensaje')
    order by m.created_at desc, m.id desc
    limit 1
  ) m
  left join public.atendimento_pending_resolutions r
    on r.tenant_id = p_tenant and r.conversation_id = c.id
  left join public.crm_lead_state s on s.tenant_id = p_tenant and s.phone = c.phone
  where m.sender = 'lead' and m.reason is not null and m.created_at < x.at - interval '24 hours'
    and (r.anchor_at is null or (m.created_at, m.id) > (r.anchor_at, r.anchor_message_id))
  order by c.updated_at, c.id
  limit 13
), items as materialized (
  select * from matching order by updated_at, id limit 12
)
select jsonb_build_object(
  'items', coalesce((select jsonb_agg(to_jsonb(i) - 'updated_at' order by i.updated_at, i.id) from items i), '[]'::jsonb),
  'next', case
    when (select count(*) from matching) > 12 then
      (select jsonb_build_object('updatedAt', i.updated_at, 'conversationId', i.id) from items i order by i.updated_at desc, i.id desc limit 1)
    when (select count(*) from candidates) > 120 then
      (select jsonb_build_object('updatedAt', b.updated_at, 'conversationId', b.id) from batch b order by b.updated_at desc, b.id desc limit 1)
    else null
  end
)
from context;
$older$;

revoke all on function public.atendimento_older_pending(uuid, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.atendimento_older_pending(uuid, timestamptz, uuid) to authenticated;

-- The row ID is supplied by the authenticated UI as a compare-and-set anchor.
-- This statement only recognizes the current actionable inbound message in the
-- selected tenant's active conversation. A concurrent incoming message cannot
-- disappear: following reads compare its timestamp/ID to the saved watermark.
create function public.atendimento_resolve_pending(
  p_tenant uuid, p_conversation uuid, p_anchor text
)
returns boolean language sql volatile security invoker set search_path = pg_catalog, public
as $resolve$
with selected as (
  select c.id as conversation_id, latest.id as message_id, latest.created_at as anchor_at
  from public.conversations c
  cross join lateral (
    select m.id, m.created_at, m.sender, m.type, m.text
    from public.messages m
    where m.tenant_id = p_tenant and m.conversation_id = c.id
      and m.created_at between now() - interval '7 days' and now()
      and m.type <> 'reaction'
      and not (m.type = 'text' and coalesce(m.text, '') ~* 'reagiu a uma mensagem|reaccion(ó|o) a un mensaje')
    order by m.created_at desc, m.id desc limit 1
  ) latest
  where c.tenant_id = p_tenant and c.id = p_conversation and c.archived_at is null
    and latest.id = p_anchor and latest.sender = 'lead'
    and public.atendimento_pending_reason(latest.type, latest.text) is not null
    and auth.jwt()->>'source' = 'authenticated_request'
    and auth.jwt()->>'tenant_id' = p_tenant::text
    and auth.jwt()->>'app_role' in ('operator','manager','admin','saas_admin')
    and nullif(auth.jwt()->>'sub', '') is not null
), saved as (
  insert into public.atendimento_pending_resolutions as prior
    (tenant_id, conversation_id, anchor_message_id, anchor_at, resolved_by)
  select p_tenant, conversation_id, message_id, anchor_at, auth.jwt()->>'sub'
  from selected
  on conflict (tenant_id, conversation_id) do update set
    anchor_message_id = excluded.anchor_message_id,
    anchor_at = excluded.anchor_at,
    resolved_at = case when prior.anchor_message_id = excluded.anchor_message_id then prior.resolved_at else now() end,
    resolved_by = case when prior.anchor_message_id = excluded.anchor_message_id then prior.resolved_by else excluded.resolved_by end
  where (prior.anchor_at, prior.anchor_message_id) <= (excluded.anchor_at, excluded.anchor_message_id)
  returning 1
)
select exists (select 1 from saved);
$resolve$;

revoke all on function public.atendimento_resolve_pending(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.atendimento_resolve_pending(uuid, uuid, text) to authenticated;

-- Preserve the previous snapshot and grants. Only the reply stage changes:
-- share the classifier, expose the compare-and-set token, honor resolutions.
create or replace function public.atendimento_today_pilot(p_tenant uuid, p_show_bookings boolean)
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog, public
as $body$
with context as materialized (
  select now() as at,
         now() at time zone 'America/Asuncion' as local_now,
         p_show_bookings is true and coalesce(auth.jwt()->>'app_role' in ('manager', 'admin', 'saas_admin'), false) as show_bookings
  where auth.jwt()->>'source' = 'authenticated_request'
    and auth.jwt()->>'tenant_id' = p_tenant::text
), recent as materialized (
  select c.id, c.phone, c.name
  from public.conversations c cross join context x
  where c.tenant_id = p_tenant and c.archived_at is null and c.updated_at >= x.at - interval '24 hours'
  order by c.updated_at desc, c.id
  limit 120
), recent_message as (
  select c.id, c.phone, c.name, m.id as message_id, m.created_at, m.sender, m.reason
  from recent c
  cross join context x
  cross join lateral (
    select m.id, m.created_at, m.sender, public.atendimento_pending_reason(m.type, m.text) as reason
    from public.messages m
    where m.tenant_id = p_tenant and m.conversation_id = c.id
      and m.created_at between x.at - interval '24 hours' and x.at
      and m.type <> 'reaction'
      and not (m.type = 'text' and coalesce(m.text, '') ~* 'reagiu a uma mensagem|reaccion(ó|o) a un mensaje')
    order by m.created_at desc, m.id desc
    limit 1
  ) m
), reply_rows as (
  select m.id::text as id, m.phone, left(coalesce(nullif(m.name, ''), m.phone), 80) as name,
    left(nullif(s.assigned_operator, ''), 80) as responsible, m.created_at as at,
    m.reason, true as "hasConversation", m.message_id as "anchorMessageId"
  from recent_message m
  left join public.crm_lead_state s on s.tenant_id = p_tenant and s.phone = m.phone
  left join public.atendimento_pending_resolutions r
    on r.tenant_id = p_tenant and r.conversation_id = m.id
  where m.sender = 'lead' and m.reason is not null
    and (r.anchor_at is null or (m.created_at, m.message_id) > (r.anchor_at, r.anchor_message_id))
  order by m.created_at asc, m.id
  limit 13
), task_input as (
  select s.phone, s.name, s.assigned_operator, j.task, coalesce(j.task->>'dueDate', '') as due
  from public.crm_lead_state s cross join context x
  cross join lateral jsonb_array_elements(
    case when jsonb_typeof(s.tasks) = 'array' then s.tasks else '[]'::jsonb end
  ) j(task)
  where s.tenant_id = p_tenant and j.task->'completed' = 'false'::jsonb
    and nullif(btrim(j.task->>'id'), '') is not null
    and nullif(btrim(j.task->>'title'), '') is not null
), task_dated as (
  select t.*,
    case
      when t.due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and pg_input_is_valid(t.due, 'date')
        then t.due::date::timestamp at time zone 'America/Asuncion'
      when t.due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+-][0-9]{2}:[0-9]{2})$'
           and pg_input_is_valid(t.due, 'timestamp with time zone')
        then t.due::timestamptz
      else null
    end as due_at,
    t.due ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' as date_only
  from task_input t
), task_rows as (
  select left(t.task->>'id', 100) as id, t.phone, left(coalesce(nullif(c.name, ''), nullif(t.name, ''), t.phone), 80) as name,
    left(coalesce(nullif(t.task->>'assignedOperator', ''), nullif(t.assigned_operator, '')), 80) as responsible,
    t.due_at as at, left(btrim(t.task->>'title'), 120) as title, t.date_only as "dateOnly",
    case when (t.date_only and (t.due_at at time zone 'America/Asuncion')::date < x.local_now::date)
           or (not t.date_only and t.due_at < x.at)
         then 'overdue' else 'due_today' end as reason,
    c.id is not null as "hasConversation"
  from task_dated t cross join context x
  left join public.conversations c on c.tenant_id = p_tenant and c.phone = t.phone
  where (t.due_at at time zone 'America/Asuncion')::date <= x.local_now::date
  order by t.due_at, t.phone, t.task->>'id'
  limit 13
), appointment_state as (
  select a.phone, a.event_id, a.held_until, a.summary, a.payment_status, a.payment_verified_at,
    case
      when a.start_iso ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*(Z|[+-][0-9]{2}:[0-9]{2})$'
           and pg_input_is_valid(a.start_iso, 'timestamp with time zone') then a.start_iso::timestamptz
      when a.start_iso ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?$'
           and pg_input_is_valid(a.start_iso, 'timestamp without time zone') then a.start_iso::timestamp at time zone 'America/Asuncion'
      else null
    end as scheduled_at,
    case
      when a.payment_status = 'awaiting_payment' and a.event_id is null and a.held_until > x.at then 'hold_waiting_deposit'
      when a.payment_status = 'pending_verification' and a.payment_proof_message_id is not null then
        case when a.event_id is null then 'proof_review_no_calendar' else 'proof_review_with_calendar' end
      when a.payment_status = 'verified' and a.payment_verified_at is not null then
        case when a.event_id is null then 'deposit_verified_no_calendar' else 'deposit_verified_with_calendar' end
      else null
    end as reason
  from public.appointments a cross join context x
  where x.show_bookings and a.tenant_id = p_tenant
    and a.payment_status in ('awaiting_payment', 'pending_verification', 'verified')
), booking_rows as (
  select a.phone as id, a.phone, left(coalesce(nullif(c.name, ''), nullif(s.name, ''), a.phone), 80) as name,
    left(nullif(s.assigned_operator, ''), 80) as responsible, a.scheduled_at as at,
    left(nullif(a.summary, ''), 100) as title, a.reason,
    case when a.reason = 'hold_waiting_deposit' then a.held_until end as "heldUntil",
    c.id is not null as "hasConversation"
  from appointment_state a cross join context x
  left join public.conversations c on c.tenant_id = p_tenant and c.phone = a.phone
  left join public.crm_lead_state s on s.tenant_id = p_tenant and s.phone = a.phone
  where a.reason is not null
    and a.scheduled_at between x.at - interval '48 hours' and x.at + interval '7 days'
    and (a.reason <> 'hold_waiting_deposit' or a.scheduled_at >= x.at)
  order by a.scheduled_at, a.phone
  limit 13
)
select jsonb_build_object(
  'generatedAt', x.at,
  'bookingsAvailable', x.show_bookings,
  'reply', coalesce((select jsonb_agg(to_jsonb(r) order by r.at, r.id) from reply_rows r), '[]'::jsonb),
  'followUp', coalesce((select jsonb_agg(to_jsonb(t) order by t.at, t.phone, t.id) from task_rows t), '[]'::jsonb),
  'booking', coalesce((select jsonb_agg(to_jsonb(b) order by b.at, b.id) from booking_rows b), '[]'::jsonb)
)
from context x;
$body$;

revoke all on function public.atendimento_today_pilot(uuid, boolean) from public, anon, authenticated;
grant execute on function public.atendimento_today_pilot(uuid, boolean) to authenticated;
