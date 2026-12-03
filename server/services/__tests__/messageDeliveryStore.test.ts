import { describe, expect, it, vi } from 'vitest';
import { initDb } from '../db';
import { getConversationMessagesPage, recordIncomingMessage } from '../conversationStore';
import { evolutionDeliveryReceipt, metaDeliveryReceipt } from '../messageDeliveryStore';
import { createFakeSupabase } from './fakeSupabase';

const tenant = '11111111-1111-1111-1111-111111111111';
const otherTenant = '22222222-2222-2222-2222-222222222222';
const phone = '595981234567';

describe('provider delivery receipts', () => {
  it('does not confuse Meta acceptance with delivery', () => {
    const raw = { id: 'wamid.example', recipient_id: phone };
    expect(metaDeliveryReceipt('channel-1', { ...raw, status: 'sent' })?.status).toBe('submitted');
    expect(metaDeliveryReceipt('channel-1', { ...raw, status: 'delivered' })?.status).toBe('delivered');
    expect(metaDeliveryReceipt('channel-1', { ...raw, status: 'failed' })?.status).toBe('failed');
    expect(metaDeliveryReceipt('channel-1', { ...raw, status: 'pending' })).toBeUndefined();
    expect(metaDeliveryReceipt(undefined, { ...raw, status: 'read' })).toBeUndefined();
  });

  it('validates outgoing Evolution status and keeps instance identity', () => {
    const raw = { keyId: 'one', remoteJid: phone + '@s.whatsapp.net', fromMe: true };
    expect(evolutionDeliveryReceipt('A', { ...raw, status: 2 })?.status).toBe('submitted');
    expect(evolutionDeliveryReceipt('A', { ...raw, status: 3 })).toMatchObject({ id: 'evo:A:one', status: 'delivered' });
    expect(evolutionDeliveryReceipt('B', { ...raw, status: 4 })).toMatchObject({ id: 'evo:B:one', status: 'read' });
    expect(evolutionDeliveryReceipt('A', { ...raw, status: 3, fromMe: false })).toBeUndefined();
    expect(evolutionDeliveryReceipt('A', { ...raw, status: 3, remoteJid: phone + '@lid' })).toBeUndefined();
  });

  it('hydrates only the requested tenant, contact and outgoing page', async () => {
    const common = { tenant_id: tenant, conversation_id: 'conv-1', type: 'text', text: 'Test', created_at: '2026-12-03T01:12:00Z' };
    initDb(createFakeSupabase({
      conversations: [{ id: 'conv-1', tenant_id: tenant, phone }],
      messages: [{ ...common, id: 'wamid.good', sender: 'agent' }, { ...common, id: 'wamid.unknown', sender: 'agent' }, { ...common, id: 'wamid.inbound', sender: 'lead' }],
      message_delivery_receipts: [
        { tenant_id: tenant, recipient_phone: phone, message_id: 'wamid.good', status: 'delivered' },
        { tenant_id: otherTenant, recipient_phone: phone, message_id: 'wamid.unknown', status: 'read' },
        { tenant_id: tenant, recipient_phone: phone + '1', message_id: 'wamid.unknown', status: 'read' },
        { tenant_id: tenant, recipient_phone: phone, message_id: 'wamid.inbound', status: 'read' },
      ],
    }));
    const { messages } = await getConversationMessagesPage(tenant, phone);
    expect(messages.find(m => m.id === 'wamid.good')?.deliveryStatus).toBe('delivered');
    expect(messages.find(m => m.id === 'wamid.unknown')?.deliveryStatus).toBeUndefined();
    expect(messages.find(m => m.id === 'wamid.inbound')?.deliveryStatus).toBeUndefined();
  });
});

it('stores inbound media metadata without rereading the history or labels', async () => {
  const db = createFakeSupabase();
  const from = vi.spyOn(db, 'from');
  initDb(db);
  await recordIncomingMessage(tenant, phone, 'Cliente', { type: 'image', text: 'Foto', timestamp: '10:00' }, 'test-inbound');
  expect(db.__tables.messages).toEqual([expect.objectContaining({ id: 'test-inbound', tenant_id: tenant, type: 'image' })]);
  expect(from.mock.calls.flat()).not.toContain('conversation_labels');
  expect(from.mock.calls.filter(([table]) => table === 'conversations')).toHaveLength(3);
});
