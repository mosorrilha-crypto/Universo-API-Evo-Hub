-- Provider callbacks can arrive before the local message row is committed.
create table if not exists public.message_delivery_receipts (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  message_id text not null,
  recipient_phone text not null,
  provider text not null check (provider in ('meta', 'evolution')),
  channel_id text not null,
  status text not null check (status in ('submitted', 'failed', 'delivered', 'read')),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, message_id, recipient_phone, provider, channel_id)
);
alter table public.message_delivery_receipts enable row level security;
revoke all on public.message_delivery_receipts from anon, authenticated;
grant select on public.message_delivery_receipts to authenticated;
grant select, insert, update on public.message_delivery_receipts to service_role;
create policy delivery_receipts_tenant_read on public.message_delivery_receipts for select to authenticated
  using (tenant_id = (select public.current_runtime_tenant_id()));

create or replace function public.advance_message_delivery(
  p_tenant uuid, p_message text, p_phone text, p_provider text, p_channel text, p_status text
) returns text language sql security invoker set search_path = '' as $$
  insert into public.message_delivery_receipts as existing
    (tenant_id, message_id, recipient_phone, provider, channel_id, status)
  values (p_tenant, p_message, p_phone, p_provider, p_channel, p_status)
  on conflict (tenant_id, message_id, recipient_phone, provider, channel_id)
  do update set status = excluded.status, updated_at = now()
  where array_position(array['submitted','failed','delivered','read'], excluded.status)
      > array_position(array['submitted','failed','delivered','read'], existing.status)
  returning status
$$;
revoke all on function public.advance_message_delivery(uuid,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.advance_message_delivery(uuid,text,text,text,text,text) to service_role;
