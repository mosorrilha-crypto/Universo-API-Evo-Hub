-- Standalone minimal fixture: use only in an empty ephemeral Postgres.
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; grant usage on schema auth to authenticated;
create function auth.jwt() returns jsonb language sql stable as
  'select coalesce(nullif(current_setting(''request.jwt.claims'', true), ''''), ''{}'')::jsonb';
create table public.tenants (id uuid primary key);
create table public.conversations (id uuid primary key, tenant_id uuid not null references public.tenants,
 last_read_at timestamptz, updated_at timestamptz not null default now(),
 phone text, name text, geo_restriction jsonb, archived_at timestamptz, pinned_at timestamptz,
 muted boolean, manually_unread boolean, ad_headline text, ai_blocked_at timestamptz,
 ad_greeting_matched_at timestamptz, phone_number_id text);
create table public.messages (id text primary key, tenant_id uuid not null references public.tenants,
 conversation_id uuid not null references public.conversations on delete cascade,
 sender text, type text, sent_by text, text text, created_at timestamptz not null,
 reply_to_message_id text, forwarded_from_message_id text, reactions jsonb);
grant select, insert, update, delete on public.conversations, public.messages to authenticated, service_role;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
create policy isolation on public.conversations to authenticated using (tenant_id::text=auth.jwt()->>'tenant_id');
create policy isolation on public.messages to authenticated using (tenant_id::text=auth.jwt()->>'tenant_id');

-- The test runner applies the migration between schema and cases.
-- CASES
insert into public.tenants values ('10000000-0000-0000-0000-000000000001'), ('10000000-0000-0000-0000-000000000002');
insert into public.conversations (id,tenant_id,last_read_at) values
 ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','2026-01-01Z'),
 ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','2026-01-01Z');

insert into public.messages values
 ('off', '10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', 'lead','text',null,'old','2026-01-02Z');
do $$ begin
  assert (select count(*) from public.conversations where atendimento_card_v2 is not null)=0;
end $$;
insert into public.atendimento_projection_pilots values ('10000000-0000-0000-0000-000000000001');
set role authenticated;
select set_config('request.jwt.claims','{"tenant_id":"10000000-0000-0000-0000-000000000001"}',false);
insert into public.messages values
 ('new','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','lead','text',null,repeat('x',220),'2026-01-04Z'),
 ('late','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','lead','text',null,'late','2026-01-03Z');
insert into public.messages values
 ('new','10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','lead','text',null,'duplicate','2026-01-04Z') on conflict do nothing;

do $$ declare card jsonb; begin
  select atendimento_card_v2 into card from public.conversations;
  assert card->>'lastMessageId'='new';
  assert length(card->>'preview')=160;
  assert (card->>'unread')::int=3;
  assert (select count(*) from public.conversations)=1;
  assert (select count(*) from public.atendimento_projection_pilots)=1;
  assert (select count(*) from public.atendimento_projected_phone_cards)=1;
end $$;

update public.messages set text='edited' where id='new';
update public.conversations set last_read_at='2026-01-04Z';
do $$ begin
  assert (select atendimento_card_v2->>'preview' from public.conversations)='edited';
  assert (select atendimento_card_v2->>'unread' from public.conversations)='0';
end $$;
delete from public.messages where id='new';
do $$ begin
  assert (select atendimento_card_v2->>'lastMessageId' from public.conversations)='late';
end $$;
reset role;
insert into public.messages values
 ('control','10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','lead','text',null,'control','2026-01-04Z');
do $$ begin
  assert (select count(*) from public.conversations where atendimento_card_v2 is not null)=1;
end $$;

delete from public.atendimento_projection_pilots;
do $$ begin
  assert (select count(*) from public.atendimento_projected_phone_cards)=0;
  assert (select count(*) from public.messages)=3;
end $$;
