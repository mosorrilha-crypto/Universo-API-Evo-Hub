import express from 'express';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createConversationsRouter } from '../conversations';
import { initDb } from '../../services/db';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

const tenantId = 'tenant-test';
const contact = '595981234567';
const now = Date.now();
const age = (days: number) => new Date(now - days * 86400000).toISOString();
let server: Server;
let base: string;
let reads: Array<{ table: string; columns?: string; options?: { count?: string; head?: boolean } }>;

beforeAll(async () => {
  const app = express();
  app.use(createConversationsRouter({
    authenticateToken: (req: any, res, next) => {
      if (!req.headers.authorization) return res.sendStatus(401);
      req.user = { id: 'test', tenantId, role: 'operator' };
      next();
    },
    jwtSecret: 'test-only', metaAccessToken: '', metaPhoneNumberId: '', getAi: () => null,
  }));
  await new Promise<void>(resolve => { server = app.listen(0, () => resolve()); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('local HTTP server unavailable');
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(() => server.close());

beforeEach(() => {
  const ticket = (id: string, fields: Record<string, unknown> = {}) => ({
    id, tenant_id: tenantId, contact_name: 'Test', phone: '595979000000', reason: 'Test',
    status: 'open', resolved: false, created_at: age(3), deleted_at: null, ...fields,
  });
  const fake = createFakeSupabase({
    escalations: [
      ...Array.from({ length: 1050 }, (_, n) => ticket('ticket-' + String(n).padStart(4, '0'))),
      ticket('older-contact-pending', { phone: contact, created_at: age(9), due_at: age(1) }),
      ticket('contact-assigned', { phone: contact, status: 'assigned', due_at: age(2) }),
      ticket('resolved-legacy', { phone: contact, status: 'assigned', resolved: true }),
      ticket('resolved-by-status', { phone: contact, status: 'resolved', resolved: false }),
      ticket('archived-contact', { phone: contact, status: 'archived', deleted_at: age(1) }),
      ticket('other-tenant', { phone: contact, tenant_id: 'other-tenant', due_at: age(4) }),
    ],
    conversations: [{ id: 'contact-thread', tenant_id: tenantId, phone: contact }],
    messages: [{ id: 'recent-inbound', tenant_id: tenantId, conversation_id: 'contact-thread', sender: 'lead', created_at: age(0) }],
  });
  reads = [];
  const from = fake.from;
  fake.from = table => {
    const builder = from(table);
    const select = builder.select;
    builder.select = (columns, options) => {
      reads.push({ table, columns, options });
      return select(columns, options);
    };
    return builder;
  };
  initDb(fake);
});

const get = (path: string, headers = { Authorization: 'Bearer test' }) => fetch(base + '/api/escalations/' + path, { headers });

describe('Escalonamentos com contador e páginas', () => {
  it('retorna contagem exata acima de 1000 somente por HEAD e respeita tenant e autenticação', async () => {
    expect((await get('summary', {} as { Authorization: string })).status).toBe(401);
    expect(await (await get('summary')).json()).toEqual({ pending: 1052 });
    expect(reads).toEqual([{ table: 'escalations', columns: 'id', options: { count: 'exact', head: true } }]);
  });

  it('classifica SLA antes de paginar e enriquece só a página aberta', async () => {
    const page = await (await get('page?pageSize=2')).json();
    expect(page).toMatchObject({
      total: 1052, nextOffset: 2, overdue: 2, escalations: [
        { id: 'contact-assigned', withinServiceWindow: true },
        { id: 'older-contact-pending', withinServiceWindow: true },
      ],
    });
    expect(reads.filter(r => r.table === 'conversation_list_summaries')).toHaveLength(1);
    const next = await (await get('page?pageSize=2&offset=2')).json();
    expect(next.escalations.map((e: { id: string }) => e.id)).toEqual(['ticket-0000', 'ticket-0001']);
    expect(next.nextOffset).toBe(4);
  });

  it('inclui resolvidos legados, arquivados e a idade sem baixar outras abas', async () => {
    const old = await (await get('page?age=old')).json();
    expect(old.escalations.map((e: { id: string }) => e.id)).toEqual(['older-contact-pending']);
    const resolved = await (await get('page?filter=resolved')).json();
    expect(resolved.escalations.map((e: { id: string }) => e.id)).toEqual(['resolved-by-status', 'resolved-legacy']);
    const archive = await (await get('page?filter=archived')).json();
    expect(archive.escalations.map((e: { id: string }) => e.id)).toEqual(['archived-contact']);
    expect(archive.nextOffset).toBeNull();
  });

  it('mantém pendência e histórico do contato isolados com paginação e sem baixar outros dados', async () => {
    const result = await (await get(`page?phone=${contact}&filter=pending&pageSize=1`)).json();
    expect(result.escalations.map((e: { id: string }) => e.id)).toEqual(['contact-assigned']);
    const history = await (await get(`page?phone=${contact}&filter=all&pageSize=1`)).json();
    expect(history.escalations).toHaveLength(1);
    expect(history.nextOffset).toBe(1);
    expect(reads.map(r => r.table)).toEqual(['escalations', 'escalations']);
    for (const path of ['page?filter=all', 'page?phone=', 'page?offset=NaN', 'page?pageSize=61']) {
      expect((await get(path)).status).toBe(400);
    }
  });
});
