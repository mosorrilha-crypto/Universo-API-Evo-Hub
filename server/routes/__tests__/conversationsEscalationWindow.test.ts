import express from 'express';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConversationsRouter } from '../conversations';
import { initDb } from '../../services/db';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

const tenantId = 'tenant-test';
const phone = (n: number) => `59598${String(n).padStart(7, '0')}`;
const hour = 60 * 60 * 1000;
let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(createConversationsRouter({
    authenticateToken: (req: any, _res, next) => { req.user = { id: 'test', tenantId, role: 'manager' }; next(); },
    jwtSecret: 'test-only', metaAccessToken: '', metaPhoneNumberId: '', getAi: () => null,
  }));
  await new Promise<void>(resolve => { server = app.listen(0, () => resolve()); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('local HTTP server unavailable');
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(() => server.close());

function seed({ missingView = false, onlyInactive = false } = {}) {
  const recent = new Date(Date.now() - hour).toISOString();
  const old = new Date(Date.now() - 48 * hour).toISOString();
  const ticket = (id: string, index: number, status = 'open') => ({
    id, tenant_id: tenantId, phone: phone(index), status, resolved: status === 'resolved',
    contact_name: 'Test', reason: 'Test', country: 'Paraguay', created_at: recent,
  });
  const fake = createFakeSupabase({
    conversations: Array.from({ length: 1105 }, (_, n) => ({
      id: `conv-${n}`, tenant_id: tenantId, phone: phone(n), updated_at: recent,
    })).concat([{ id: 'different-tenant', tenant_id: 'other-tenant', phone: phone(1104), updated_at: recent }]),
    messages: [
      { id: 'recent', tenant_id: tenantId, conversation_id: 'conv-1100', created_at: recent, sender: 'lead' },
      { id: 'older', tenant_id: tenantId, conversation_id: 'conv-1100', created_at: old, sender: 'lead' },
      { id: 'old', tenant_id: tenantId, conversation_id: 'conv-1101', created_at: old, sender: 'lead' },
      { id: 'out', tenant_id: tenantId, conversation_id: 'conv-1101', created_at: recent, sender: 'agent' },
      { id: 'other', tenant_id: 'other-tenant', conversation_id: 'different-tenant', created_at: recent, sender: 'lead' },
    ],
    escalations: (onlyInactive ? [] : [
      ticket('recent', 1100), ticket('duplicate-contact', 1100), ticket('old', 1101), ticket('no-lead', 1104),
      ticket('no-conversation', 1199),
    ]).concat([ticket('archived', 1102, 'archived'), ticket('resolved', 1103, 'resolved')]),
  });
  const queries: Array<{ table: string; select?: string; inValues?: string[] }> = [];
  const from = fake.from;
  fake.from = table => {
    const builder = from(table);
    const select = builder.select;
    builder.select = columns => {
      const record: (typeof queries)[number] = { table, select: columns };
      queries.push(record);
      const query = select(columns);
      if (table === 'conversation_list_summaries') {
        if (missingView) return { eq: () => ({ in: async () => ({ data: null, error: { code: 'PGRST205' } }) }) } as unknown as typeof query;
        const inFilter = query.in.bind(query);
        query.in = (column, values) => {
          record.inValues = [...values] as string[];
          return inFilter(column, values);
        };
        query.limit(1000);
      }
      return query;
    };
    return builder;
  };
  initDb(fake);
  return { queries, recent };
}

async function getQueue() {
  const res = await fetch(`${base}/api/escalations?includeArchived=true`);
  expect(res.status).toBe(200);
  return Object.fromEntries((await res.json()).escalations.map((e: any) => [e.id, e]));
}

describe('GET /api/escalations — buy only the timestamp, not whole histories', () => {
  it('retains a contact beyond the 1,000-row cap and only requests pending contacts once', async () => {
    const { queries, recent } = seed();
    const results = await getQueue();
    expect(results.recent).toMatchObject({ withinServiceWindow: true, serviceWindowExpiresAt: new Date(Date.parse(recent) + 24 * hour).toISOString() });
    expect(results['duplicate-contact']).toMatchObject({ withinServiceWindow: true });
    expect(results.old).toMatchObject({ withinServiceWindow: false, serviceWindowExpiresAt: expect.any(String) });
    for (const id of ['no-lead', 'no-conversation']) expect(results[id]).toMatchObject({ withinServiceWindow: false, serviceWindowExpiresAt: null });
    expect(results.archived.withinServiceWindow).toBeUndefined();
    expect(results.resolved.withinServiceWindow).toBeUndefined();
    expect(queries).toEqual([
      { table: 'escalations', select: '*' },
      { table: 'conversation_list_summaries', select: 'phone, last_lead_message_at', inValues: expect.arrayContaining([phone(1100), phone(1101), phone(1104), phone(1199)]) },
    ]);
    expect(queries[1].inValues).toHaveLength(4);
  });

  it('retains the correct window without the view, using only IDs and one lead timestamp per contact', async () => {
    const { queries } = seed({ missingView: true });
    const results = await getQueue();
    expect(results.recent.withinServiceWindow).toBe(true);
    expect(results.old.withinServiceWindow).toBe(false);
    expect(results['no-lead'].serviceWindowExpiresAt).toBeNull();
    expect(queries.filter(q => q.table === 'messages').map(q => q.select)).toEqual(['created_at', 'created_at', 'created_at']);
    expect(queries.filter(q => q.table === 'conversations').map(q => q.select)).toEqual(['id', 'id', 'id', 'id']);
    expect(queries.some(q => q.table === 'conversation_labels')).toBe(false);
  });

  it('does not attempt any window read when there are only archived or resolved escalations', async () => {
    const { queries } = seed({ onlyInactive: true });
    const results = await getQueue();
    expect(Object.keys(results)).toHaveLength(2);
    expect(queries).toEqual([{ table: 'escalations', select: '*' }]);
  });
});
