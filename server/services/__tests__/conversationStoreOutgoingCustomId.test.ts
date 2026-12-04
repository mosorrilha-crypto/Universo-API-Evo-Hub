/**
 * recordOutgoingMessage precisa aceitar um id pré-gerado (customId) — é o
 * que permite ao chamador (POST /send-media em conversations.ts) salvar a
 * mídia real (mediaImageStore) sob o MESMO id da mensagem gravada, pra
 * poder buscá-la de volta depois via GET /api/media/:messageId. Sem isso, o
 * áudio/imagem que o operador envia pelo painel nunca teria como ser
 * associado à mensagem gravada (achado real: "o áudio não fica na
 * conversa").
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { initDb } from '../db';
import { createFakeSupabase } from './fakeSupabase';
import { persistOutgoingMessage, recordOutgoingMessage } from '../conversationStore';

const TENANT_A = '11111111-1111-1111-1111-111111111111';

let supabase: ReturnType<typeof createFakeSupabase>;

beforeEach(() => {
  supabase = createFakeSupabase();
  initDb(supabase);
});

// fakeSupabase não emula o embedded select `messages(...)` que a query real
// do Supabase faz (só o Postgres real resolve esse join) — por isso os
// testes conferem a tabela crua (__tables.messages) em vez de
// conv.messages, igual outros testes de rota já fazem pra tabelas novas.
describe('recordOutgoingMessage — customId', () => {
  it('usa o customId fornecido em vez de gerar um novo', async () => {
    await recordOutgoingMessage(
      TENANT_A,
      '595981111111',
      { type: 'audio', text: '🎤 Áudio enviado', timestamp: '10:00' },
      'operator',
      undefined,
      undefined,
      'meu-id-fixo-123'
    );
    const rows = supabase.__tables.messages;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe('meu-id-fixo-123');
  });

  it('sem customId, continua gerando um id automático (compatibilidade)', async () => {
    await recordOutgoingMessage(TENANT_A, '595981111111', { type: 'text', text: 'oi', timestamp: '10:00' }, 'operator');
    const rows = supabase.__tables.messages;
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toMatch(/^wa-/);
  });
});

describe('persistOutgoingMessage — hot path without a conversation snapshot', () => {
  it('persists an AI message and reconciles its provider echo without fetching history', async () => {
    const conversationSelects: string[] = [];
    const tracked = {
      ...supabase,
      from(table: string) {
        const query = supabase.from(table);
        if (table === 'messages') {
          const insert = query.insert.bind(query);
          query.insert = ((row: { id: string }) => (
            supabase.__tables.messages?.some((existing) => existing.id === row.id)
              ? Promise.resolve({ data: null, error: { code: '23505' } })
              : insert(row)
          )) as typeof query.insert;
        }
        if (table !== 'conversations') return query;
        const select = query.select.bind(query);
        query.select = ((columns: string) => {
          conversationSelects.push(columns);
          return select(columns);
        }) as typeof query.select;
        return query;
      },
    };
    initDb(tracked);
    const id = 'evo:example:MESSAGE-ID';
    const phone = '595981111111';
    const message = { type: 'text' as const, text: 'Olá! Como posso ajudar?', timestamp: '10:00' };

    // The provider echo can be persisted before acknowledgement of the AI send.
    await persistOutgoingMessage(TENANT_A, phone, message, 'operator', undefined, undefined, id);
    await persistOutgoingMessage(TENANT_A, phone, message, 'ai', undefined, undefined, id);

    expect(supabase.__tables.messages).toHaveLength(1);
    expect(supabase.__tables.messages[0]).toMatchObject({ id, tenant_id: TENANT_A, sender: 'agent', sent_by: 'ai' });
    expect(conversationSelects.length).toBeGreaterThan(0);
    expect(conversationSelects.some((columns) => /messages\s*\(/.test(columns))).toBe(false);

    const returned = await recordOutgoingMessage(TENANT_A, phone, message, 'operator');
    expect(returned.phone).toBe(phone);
    expect(conversationSelects.some((columns) => /messages\s*\(/.test(columns))).toBe(true);
  });
});
