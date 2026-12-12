-- Shadow only: existing list still reads the legacy view. No activation/backfill.
set lock_timeout = '2s';

alter table public.conversations add column if not exists atendimento_card_v2 jsonb;

create table if not exists public.atendimento_projection_pilots (
  tenant_id uuid primary key references public.tenants(id) on delete cascade
);
alter table public.atendimento_projection_pilots enable row level security;
revoke all on public.atendimento_projection_pilots from public, anon, authenticated;
grant select on public.atendimento_projection_pilots to authenticated;
grant select, insert, delete on public.atendimento_projection_pilots to service_role;
create policy atendimento_projection_read_own on public.atendimento_projection_pilots
  for select to authenticated
  using (tenant_id::text = (select auth.jwt() ->> 'tenant_id'));

create schema if not exists atendimento_internal;
revoke all on schema atendimento_internal from public, anon;
grant usage on schema atendimento_internal to authenticated, service_role;

create function atendimento_internal.refresh_card(p_tenant uuid, p_conversation uuid)
returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_read_at timestamptz;
  v_card jsonb;
begin
  if current_user = 'anon' then return; end if;
  if not exists (select from public.atendimento_projection_pilots where tenant_id = p_tenant) then return; end if;

  -- Serialize recomputes per conversation; fresh statements after acquiring
  -- the lock see other message commits before building the card.
  select last_read_at into v_read_at from public.conversations
    where tenant_id = p_tenant and id = p_conversation for no key update;
  if not found then return; end if;

  select jsonb_build_object(
    'lastMessageId', last_message.id, 'sender', last_message.sender,
    'type', last_message.type, 'sentBy', last_message.sent_by,
    'preview', case when last_message.type = 'text'
      and coalesce(last_message.text, '') not like 'data:%'
      then left(last_message.text, 160) else null end,
    'lastMessageAt', last_message.created_at, 'lastLeadAt', lead_message.created_at,
    'replyToMessageId', last_message.reply_to_message_id,
    'forwardedFromMessageId', last_message.forwarded_from_message_id,
    'reactions', last_message.reactions,
    'unread', (select count(*) from public.messages m where m.tenant_id = p_tenant
      and m.conversation_id = p_conversation and m.sender = 'lead' and m.created_at > v_read_at)
  ) into v_card
  from (values (1)) as root(dummy)
  left join lateral (
    select m.id, m.sender, m.type, m.sent_by, m.text, m.created_at, m.reply_to_message_id, m.forwarded_from_message_id, m.reactions
    from public.messages m where m.tenant_id = p_tenant and m.conversation_id = p_conversation
    order by m.created_at desc, m.id desc limit 1
  ) last_message on true
  left join lateral (
    select m.created_at from public.messages m
    where m.tenant_id = p_tenant and m.conversation_id = p_conversation and m.sender = 'lead'
    order by m.created_at desc, m.id desc limit 1
  ) lead_message on true;

  update public.conversations set atendimento_card_v2 = v_card
    where id = p_conversation and tenant_id = p_tenant
      and atendimento_card_v2 is distinct from v_card;
end $$;

create function atendimento_internal.on_message_card()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    perform atendimento_internal.refresh_card(old.tenant_id, old.conversation_id);
  elsif tg_op = 'UPDATE' and (old.tenant_id, old.conversation_id) is distinct from (new.tenant_id, new.conversation_id) then
    if (old.tenant_id, old.conversation_id) < (new.tenant_id, new.conversation_id) then
      perform atendimento_internal.refresh_card(old.tenant_id, old.conversation_id);
      perform atendimento_internal.refresh_card(new.tenant_id, new.conversation_id);
    else
      perform atendimento_internal.refresh_card(new.tenant_id, new.conversation_id);
      perform atendimento_internal.refresh_card(old.tenant_id, old.conversation_id);
    end if;
  else
    perform atendimento_internal.refresh_card(new.tenant_id, new.conversation_id);
  end if;
  return null;
end $$;

create function atendimento_internal.on_read_card()
returns trigger
language plpgsql security invoker set search_path = ''
as $$
begin
  perform atendimento_internal.refresh_card(new.tenant_id, new.id);
  return null;
end $$;

revoke all on all functions in schema atendimento_internal from public, anon;
grant execute on function atendimento_internal.refresh_card(uuid, uuid),
  atendimento_internal.on_message_card(), atendimento_internal.on_read_card()
  to authenticated, service_role;

create trigger atendimento_card_message after insert or delete
  or update of tenant_id, conversation_id, id, created_at, sender, sent_by, type, text, reply_to_message_id, forwarded_from_message_id, reactions
  on public.messages for each row execute function atendimento_internal.on_message_card();

create trigger atendimento_card_read after update of last_read_at
  on public.conversations for each row
  when (old.last_read_at is distinct from new.last_read_at)
  execute function atendimento_internal.on_read_card();

-- The phone refresh reads both activation and the card in one round-trip;
-- removing the pilot entry immediately hides even previously built cards.
create view public.atendimento_projected_phone_cards with (security_invoker = true) as
  select c.id, c.tenant_id, c.phone, c.name, c.geo_restriction, c.updated_at,
    c.archived_at, c.pinned_at, c.muted, c.manually_unread, c.ad_headline,
    c.ai_blocked_at, c.ad_greeting_matched_at, c.last_read_at,
    c.phone_number_id, c.atendimento_card_v2
  from public.conversations c
  join public.atendimento_projection_pilots p on p.tenant_id=c.tenant_id
  where c.atendimento_card_v2 is not null;

revoke all on public.atendimento_projected_phone_cards from public, anon, authenticated;
grant select on public.atendimento_projected_phone_cards to authenticated, service_role;

reset lock_timeout;
