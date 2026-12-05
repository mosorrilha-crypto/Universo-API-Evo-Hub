import express from 'express';
import type { Server } from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createConversationsRouter } from '../conversations';
import { initDb } from '../../services/db';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
let server: Server;
let base: string;
const traces: { labelIds: string[][]; logical: string[]; labelRead: number } = { labelIds: [], logical: [], labelRead: 0 };
const row = (id: string, phone: string, tenantId = A) => ({
  id, tenant_id: tenantId, phone, name: id, updated_at: '2026-10-01T11:00:00Z',
});

beforeAll(async () => {
  const app = express();
  app.use(createConversationsRouter({
    authenticateToken: (req: any, _res: any, next: any) => {
      req.user = { id: 'operator', tenantId: A, role: 'operator' };
      next();
    },
    jwtSecret: 'test',
    metaAccessToken: 'token',
    metaPhoneNumberId: 'line',
  }));
  await new Promise<void>((resolve) => { server = app.listen(0, () => resolve()); });
  const address = server.address();
  base = 'http://127.0.0.1:' + (typeof address === 'object' && address ? address.port : 0) + '/api/conversations';
});
afterAll(() => server.close());

beforeEach(() => {
  traces.labelIds = [];
  traces.logical = [];
  traces.labelRead = 0;
  const fake = createFakeSupabase({
    conversations: [
      { ...row('pinned', '595111'), pinned_at: '2026-10-01T10:00:00Z', updated_at: '2026-10-01T08:00:00Z' },
      row('tie-a', '595222'),
      row('tie-b', '595333'),
      { ...row('archived', '595444'), archived_at: '2026-10-01T11:00:00Z' },
      row('hidden', '595555', B),
    ],
    conversation_labels: [
      { tenant_id: A, conversation_id: 'pinned', label: 'primeira' },
      { tenant_id: A, conversation_id: 'tie-a', label: 'segunda' },
      { tenant_id: B, conversation_id: 'pinned', label: 'não deve vazar' },
    ],
  });
  initDb({
    ...fake,
    from(table: string) {
      const source = fake.from(table);
      return {
        ...source,
        select(columns: string) {
          const query = source.select(columns);
          if (table === 'conversation_labels') {
            traces.labelRead++;
            const original = query.in.bind(query);
            query.in = (column: string, ids: string[]) => {
              traces.labelIds.push(ids);
              return original(column, ids);
            };
          }
          if (table === 'conversation_list_summaries') {
            query.or = (value: string) => {
              traces.logical.push(value);
              return query;
            };
          }
          return query;
        },
      };
    },
  });
});

describe('GET /api/conversations: bounded panel list', () => {
  it('pages active rows, orders pinned first, scopes labels, and uses a stable tie-breaker', async () => {
    const first = await fetch(base + '?pageSize=2&scope=active', { headers: { 'x-tenant-id': B } });
    expect(first.status).toBe(200);
    const a = await first.json();
    expect(a.nextOffset).toBe(2);
    expect(a.conversations.map((c: any) => c.phone)).toEqual(['595111', '595333']);
    expect(a.conversations[0].labels).toEqual(['primeira']);
    expect(traces.labelIds).toEqual([['pinned', 'tie-b']]);
    const b = await (await fetch(base + '?pageSize=2&scope=active&offset=2')).json();
    expect(b.conversations.map((c: any) => c.phone)).toEqual(['595222']);
    expect(b.nextOffset).toBeNull();
  });

  it('loads archived separately and does not read labels for a missing exact contact', async () => {
    const archived = await (await fetch(base + '?pageSize=1&scope=archived')).json();
    expect(archived.conversations.map((c: any) => c.phone)).toEqual(['595444']);
    traces.labelRead = 0;
    const missing = await (await fetch(base + '?pageSize=1&scope=all&phone=595555')).json();
    expect(missing).toEqual({ conversations: [], nextOffset: null });
    expect(traces.labelRead).toBe(0);
  });

  it('quotes search text in fixed columns and pushes the unread filter to PostgREST', async () => {
    const q = 'Ana", (João) 30%';
    const result = await fetch(base + '?' + new URLSearchParams({ pageSize: '2', filter: 'unread', q }));
    expect(result.status).toBe(200);
    const bs = String.fromCharCode(92);
    const escaped = '"%Ana' + bs + '", (João) 30' + bs + bs + '%%"';
    expect(traces.logical).toEqual([
      'name.ilike.' + escaped + ',phone.ilike.' + escaped + ',last_message_text.ilike.' + escaped,
      'unread_count.gt.0,manually_unread.eq.true',
    ]);
  });

  it('rejects invalid pages and preserves the legacy contract for existing callers', async () => {
    expect((await fetch(base + '?pageSize=1000')).status).toBe(400);
    const legacy = await (await fetch(base)).json();
    expect(legacy.nextOffset).toBeUndefined();
    expect(new Set(legacy.conversations.map((c: any) => c.phone))).toEqual(new Set(['595111', '595222', '595333']));
    const legacyArchived = await (await fetch(base + '?archived=true')).json();
    expect(legacyArchived.conversations.map((c: any) => c.phone)).toContain('595444');
  });
});
