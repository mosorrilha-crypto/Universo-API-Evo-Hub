import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initDb } from '../db';
import { getReceptionGuards, getReceptionHistoryBefore, RECEPTION_HISTORY_LIMIT, usesReceptionHistory } from '../receptionHistory';
import { createFakeSupabase } from './fakeSupabase';

const T = 'tenant-daniel';
const C = 'clinic-conversation';
const P = '5500000000000';
const date = (minute: number) => new Date(Date.UTC(2026, 11, 4, 14, minute)).toISOString();
const message = (id: string, min: number, fields = {}) => ({
  id, tenant_id: T, conversation_id: C, sender: 'lead', sent_by: null, created_at: date(min), type: 'text', text: id, ...fields,
});

beforeEach(() => {
  const old = Array.from({ length: 45 }, (_, i) => message(`m-${String(i).padStart(2, '0')}`, i));
  const db = createFakeSupabase({
    conversations: [
      { id: C, tenant_id: T, phone: P, name: 'Teste', updated_at: date(47), ai_blocked_at: date(50) },
      { id: 'other', tenant_id: 'other-tenant', phone: P, name: 'Outra conta' },
    ],
    messages: [
      message('old-operator', -1, { sender: 'agent', sent_by: 'operator' }),
      ...old,
      message('a-tie', 45), message('b-anchor', 45), message('c-tie-after', 45),
      message('arrived-later', 47),
      message('recent-operator', 48, { sender: 'agent', sent_by: 'operator' }),
      message('foreign-tenant', 45, { tenant_id: 'other-tenant' }),
      message('foreign-conversation', 44, { conversation_id: 'other' }),
    ],
  });
  initDb(db);
});
afterEach(() => vi.unstubAllEnvs());

describe('recepção com histórico compacto', () => {
  it('ativa somente nas contas explicitamente autorizadas', () => {
    vi.stubEnv('RECEPTION_CONTEXT_TENANT_IDS', ' other, tenant-daniel ');
    expect(usesReceptionHistory(T)).toBe(true);
    expect(usesReceptionHistory('tenant-danie')).toBe(false);
  });

  it('preserva a primeira mensagem, o bloqueio e o operador mais recente sem ler textos', async () => {
    const result = await getReceptionGuards(T, P);
    expect(result?.firstMessage).toMatchObject({ id: 'old-operator', sentBy: 'operator', text: undefined });
    expect(result?.conversation.aiBlockedAt).toBe(date(50));
    expect(result?.conversation.messages).toEqual([expect.objectContaining({ id: 'recent-operator', sentBy: 'operator', text: undefined })]);
    expect(await getReceptionGuards('unrelated', P)).toBeNull();
  });

  it('lê no máximo a janela cronológica antes do ID do lote, inclusive empates de horário', async () => {
    const result = await getReceptionHistoryBefore(T, C, 'b-anchor');
    expect(result?.map(({ id }) => id)).toEqual([
      ...Array.from({ length: RECEPTION_HISTORY_LIMIT - 1 }, (_, i) => `m-${22 + i}`),
      'a-tie',
    ]);
  });

  it('distingue primeiro contato de âncora desconhecida e não usa mensagem de outra conversa', async () => {
    await expect(getReceptionHistoryBefore(T, C, 'old-operator')).resolves.toEqual([]);
    await expect(getReceptionHistoryBefore(T, C, 'foreign-tenant')).resolves.toBeNull();
    await expect(getReceptionHistoryBefore(T, C, 'foreign-conversation')).resolves.toBeNull();
    await expect(getReceptionHistoryBefore(T, C)).resolves.toBeNull();
  });
});
