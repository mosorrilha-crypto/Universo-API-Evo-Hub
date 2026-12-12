import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { initDb } from '../db';
import { listConversationPage, recordIncomingMessage } from '../conversationStore';
import { createFakeSupabase } from './fakeSupabase';

const tenantId = '11111111-1111-1111-1111-111111111111';
const otherTenant = '22222222-2222-2222-2222-222222222222';
const phone = '5550000';
const options = { limit: 1, offset: 0, scope: 'all' as const, phone };
let fake: ReturnType<typeof createFakeSupabase>;

beforeEach(async () => {
  fake = createFakeSupabase();
  initDb(fake);
  await recordIncomingMessage(tenantId, phone, 'Synthetic', { type: 'text', text: 'legacy', timestamp: '2026-12-12T10:00:00Z' });
  const row = fake.__tables.conversations[0];
  fake.__tables.atendimento_projected_phone_cards = [
    { ...row, atendimento_card_v2: { lastMessageId: 'projected', sender: 'lead', type: 'text', preview: 'card', lastMessageAt: '2026-12-12T10:00:00Z', unread: 3 } },
  ];
  vi.stubEnv('ATENDIMENTO_PROJECTED_PHONE_TENANT_ID', tenantId);
});
afterEach(() => vi.unstubAllEnvs());

it('refreshes a single card without reading the history-backed list', async () => {
  const from = vi.spyOn(fake, 'from');
  const result = await listConversationPage(tenantId, options);
  expect(result.conversations[0]).toMatchObject({ lastMessageId: 'projected', unreadCount: 3, messages: [{ text: 'card' }] });
  expect(result.nextOffset).toBeNull();
  expect(from).not.toHaveBeenCalledWith('conversation_list_summaries');
  expect(from).not.toHaveBeenCalledWith('messages');
});

it('falls back when the row has not been projected or the DB opt-in is off', async () => {
  fake.__tables.atendimento_projected_phone_cards = [];
  const result = await listConversationPage(tenantId, options);
  expect(result.conversations[0]?.messages[0]?.text).toBe('legacy');
});

it('does not query the pilot for other tenants or for full lists', async () => {
  const from = vi.spyOn(fake, 'from');
  expect((await listConversationPage(otherTenant, options)).conversations).toEqual([]);
  expect((await listConversationPage(tenantId, { ...options, phone: undefined, limit: 60 })).conversations[0]?.messages[0]?.text).toBe('legacy');
  expect(from).not.toHaveBeenCalledWith('atendimento_projected_phone_cards');
});
