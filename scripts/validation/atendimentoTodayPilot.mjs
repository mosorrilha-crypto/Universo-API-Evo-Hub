// Run with PGLITE_MODULE pointing to the file URL of an isolated PGlite v0.3.x
// install (not a runtime dependency). Validates the actual migration in PG17.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const a = '11111111-1111-1111-1111-111111111111';
const b = '22222222-2222-2222-2222-222222222222';
const id = i => '11111111-aaaa-1111-1111-' + String(i).padStart(12, '0');
await db.exec(
  "create role anon; create role authenticated; create schema auth; " +
  "create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb) $$; " +
  "grant usage on schema auth to authenticated; " +
  "create table public.conversations (id uuid primary key, tenant_id uuid not null, phone text not null, name text, updated_at timestamptz not null default now(), archived_at timestamptz); " +
  "create table public.messages (id text primary key, tenant_id uuid not null, conversation_id uuid not null, type text not null, text text, sender text not null, created_at timestamptz not null); " +
  "create table public.crm_lead_state (tenant_id uuid not null, phone text not null, name text, assigned_operator text, tasks jsonb, primary key(tenant_id, phone)); " +
  "create table public.appointments (tenant_id uuid not null, phone text not null, event_id text, held_until timestamptz, summary text, payment_status text, payment_verified_at timestamptz, payment_proof_message_id text, start_iso text not null);"
);
for (const table of ['conversations', 'messages', 'crm_lead_state', 'appointments']) {
  await db.exec(
    "alter table public." + table + " enable row level security; " +
    "create policy tenant_only on public." + table + " for select to authenticated using (tenant_id::text = auth.jwt()->>'tenant_id'); " +
    "grant select on public." + table + " to authenticated;"
  );
}
await db.exec(await readFile(new URL('../../supabase/migrations/20261206002000_atendimento_today_pilot.sql', import.meta.url), 'utf8'));
const addContact = async (i, { tenant = a, archived = false } = {}) => {
  await db.query('insert into public.conversations(id,tenant_id,phone,name,archived_at) values($1,$2,$3,$4,case when $5 then now() else null end)', [id(i), tenant, String(i), 'Contato ' + i, archived]);
};
const addMessage = async (i, suffix, text, { tenant = a, sender = 'lead', type = 'text', hours = 1 } = {}) => {
  await db.query("insert into public.messages(id,tenant_id,conversation_id,type,text,sender,created_at) values($1,$2,$3,$4,$5,$6,now()-make_interval(hours => $7))",
    [id(i) + suffix, tenant, id(i), type, text, sender, hours]);
};

for (let i = 1; i <= 14; i++) await addContact(i, { tenant: i === 8 ? b : a, archived: i === 9 });
await addMessage(1, 'q', 'Cual es el precio?');
await addMessage(2, 'thanks', '¡Muchas gracias! 🙏');
await addMessage(3, 'wait', 'En la semana veo el horario, te escribo yo');
await addMessage(4, 'reaction-question', 'Quiero agendar', { hours: 2 });
await addMessage(4, 'reaction', '❤️ Reagiu a uma mensagem');
await addMessage(5, 'defer', 'Te aviso cuando pueda');
await addMessage(6, 'old-question', '¿Pueden mañana?', { hours: 2 });
await addMessage(6, 'answered', 'Ya está resuelto', { sender: 'agent' });
await addMessage(7, 'audio', null, { type: 'audio' });
await addMessage(8, 'private', 'Necesito confirmar un horario?', { tenant: b });
await addMessage(9, 'archived', 'Me puede decir el valor?');
await addMessage(10, 'old', 'Quiero reservar', { hours: 48 });
await addMessage(11, 'defer-preface', 'Gracias!! Te escribo yo y veo el turno.');
await addMessage(12, 'emoji', '💚🙏');
await addMessage(13, 'mixed-question', 'Gracias! ¿Cuál es el valor?');
await addMessage(14, 'closing', 'Listo, perfecto y gracias.');

const [{ yesterday, today, future, soon, start }] = (await db.query(
  "select ((now() at time zone 'America/Asuncion')::date-1)::text yesterday, " +
  "(now() at time zone 'America/Asuncion')::date::text today, " +
  "((now() at time zone 'America/Asuncion')::date+2)::text future, " +
  "now()+interval '5 hour' soon, now()+interval '12 hour' start"
)).rows;
const tasks = [
  { id: 'auth', title: 'Retorno manual vencido', dueDate: yesterday, completed: false, assignedOperator: 'Ana' },
  { id: 'today', title: 'Tarea para hoy', dueDate: today, completed: false },
  { id: 'future', title: 'Mais tarde', dueDate: future, completed: false },
  { id: 'done', title: 'Concluída', dueDate: yesterday, completed: true },
  { id: 'invalid', title: 'Data inválida', dueDate: '2026-99-99', completed: false },
];
await db.query("insert into public.crm_lead_state values($1,'1','Nome CRM','Monique', $3), ($2,'8','Privado','Alguém',$3), ($1,'123','Manual',null,$3)", [a,b,JSON.stringify(tasks)]);
for (const [phone, event, status, proof, verified, hold] of [
  ['1', null, 'awaiting_payment', null, null, soon],
  ['2', null, 'pending_verification', 'proof-2', null, null],
  ['3', 'calendar-3', 'pending_verification', 'proof-3', null, null],
  ['4', 'calendar-4', 'verified', 'proof-4', new Date(), null],
  ['5', null, 'verified', 'proof-5', new Date(), null],
  ['6', 'calendar-6', 'confirmed', 'proof-6', new Date(), null],
  ['7', null, 'awaiting_payment', null, null, new Date(Date.now() - 7200000)],
  ['8', null, 'pending_verification', 'only-other-tenant', null, null],
  ['9', null, 'pending_verification', null, null, null],
]) {
  await db.query("insert into public.appointments values($1,$2,$3,$4,'Atendimento',$5,$6,$7,$8)",
    [phone === '8' ? b : a, phone, event, hold, status, verified, proof, new Date(start).toISOString()]);
}

const fetchPilot = async (tenant, bookings = true) => (await db.query('select public.atendimento_today_pilot($1,$2) as payload', [tenant, bookings])).rows[0].payload;
const signed = async (claims) => db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
await db.exec('set role anon');
await assert.rejects(fetchPilot(a), error => error.code === '42501');
await db.exec('reset role; set role authenticated');
await signed({ role: 'authenticated', user_metadata: { source: 'authenticated_request', tenant_id: a } });
assert.equal(await fetchPilot(a), null, 'ordinary browser JWT has no trusted claims');
await signed({ role: 'authenticated', source: 'authenticated_request', tenant_id: 'malformed' });
assert.equal(await fetchPilot(a), null);
await signed({ role: 'authenticated', source: 'job', tenant_id: a });
assert.equal(await fetchPilot(a), null);
await signed({ role: 'authenticated', source: 'authenticated_request', tenant_id: b });
assert.equal(await fetchPilot(a), null, 'cannot name another tenant in the RPC');
await signed({ role: 'authenticated', source: 'authenticated_request', tenant_id: a, app_role: 'operator' });
const operatorView = await fetchPilot(a, true);
assert.equal(operatorView.bookingsAvailable, false, 'operator cannot force booking cards at RPC layer');
assert.equal(operatorView.booking.length, 0);
await signed({ role: 'authenticated', source: 'authenticated_request', tenant_id: a, app_role: 'manager' });
const result = await fetchPilot(a);
assert.deepEqual(result.reply.map(row => row.phone).sort(), ['1','13','4','7']);
assert.equal(result.reply.find(row => row.phone === '1')?.responsible, 'Monique');
assert.equal(result.reply.find(row => row.phone === '4')?.reason, 'schedule_question');
assert.equal(result.reply.find(row => row.phone === '7')?.reason, 'attachment_review');
assert.equal(JSON.stringify(result.reply).includes('Cual es el precio?'), false, 'never return customer message body');
assert.equal(result.followUp.length, 4);
assert.equal(result.followUp.find(row => row.phone === '123')?.hasConversation, false);
assert.equal(result.followUp.find(row => row.id === 'auth')?.reason, 'overdue');
assert.equal(result.followUp.find(row => row.id === 'today')?.reason, 'due_today');
assert.deepEqual(Object.fromEntries(result.booking.map(row => [row.phone, row.reason])), {
  1: 'hold_waiting_deposit', 2: 'proof_review_no_calendar', 3: 'proof_review_with_calendar',
  4: 'deposit_verified_with_calendar', 5: 'deposit_verified_no_calendar',
});
assert.equal(result.booking.some(row => row.payment_proof_message_id), false);
assert.equal((await fetchPilot(a, false)).booking.length, 0);
assert.equal((await fetchPilot(a, false)).bookingsAvailable, false);
await db.exec('reset role');
for (let i = 20; i < 35; i++) { await addContact(i); await addMessage(i, 'q', 'Quero saber o preço'); }
await db.exec('set role authenticated');
assert.equal((await fetchPilot(a)).reply.length, 13, 'SQL returns at most one sentinel extra record');
await db.close();
console.log('Atendimento Hoje Postgres fixture: tenant/RLS, filters, manual tasks, payment distinctions and caps pass');
