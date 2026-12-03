import { getDb, getPlatformDb } from './db';
import { evolutionMessageId } from './evolutionMessageId';

export type MessageDeliveryStatus = 'submitted' | 'delivered' | 'read' | 'failed';
export const deliveryOrder: Record<MessageDeliveryStatus, number> = { submitted: 1, failed: 2, delivered: 3, read: 4 };
export type DeliveryReceipt = {
  provider: 'meta' | 'evolution'; channel: string; id: string; phone: string; status: MessageDeliveryStatus;
};

function boundedId(raw: unknown): string | undefined {
  return typeof raw === 'string' && /^[a-zA-Z0-9_.~+/%=:-]{1,220}$/.test(raw) ? raw : undefined;
}

export function metaDeliveryReceipt(channelValue: unknown, raw: any): DeliveryReceipt | undefined {
  const channel = boundedId(channelValue), id = boundedId(raw?.id);
  const phone = typeof raw?.recipient_id === 'string' ? raw.recipient_id : '';
  const status = raw?.status === 'sent' ? 'submitted' : raw?.status;
  if (!channel || !id?.startsWith('wamid.') || !/^\d{7,16}$/.test(phone) || !Object.hasOwn(deliveryOrder, status)) return;
  return { provider: 'meta', channel, id, phone, status };
}

const evolutionStatuses: Record<string, MessageDeliveryStatus> = {
  '0': 'failed', ERROR: 'failed', '2': 'submitted', SERVER_ACK: 'submitted',
  '3': 'delivered', DELIVERY_ACK: 'delivered', '4': 'read', READ: 'read', '5': 'read', PLAYED: 'read',
};

export function evolutionDeliveryReceipt(instance: unknown, raw: any): DeliveryReceipt | undefined {
  const channel = boundedId(instance), id = boundedId(raw?.key?.id ?? raw?.keyId);
  if (!channel || !id || (raw?.key?.fromMe ?? raw?.fromMe) !== true) return;
  const candidates = [raw?.key?.remoteJid, raw?.remoteJid, raw?.key?.remoteJidAlt, raw?.remoteJidAlt];
  const phone = candidates.map(jid => typeof jid === 'string' ? /^(\d{7,16})(?::\d+)?@s\.whatsapp\.net$/.exec(jid)?.[1] : undefined).find(Boolean);
  const rawStatus = String(raw?.update?.status ?? raw?.status ?? '').toUpperCase();
  const status = Object.hasOwn(evolutionStatuses, rawStatus) ? evolutionStatuses[rawStatus] : undefined;
  if (!phone || !status) return;
  return { provider: 'evolution', channel, id: evolutionMessageId(channel, id), phone, status };
}

export async function persistDeliveryReceipt(tenantId: string, receipt: DeliveryReceipt): Promise<boolean> {
  const { data, error } = await getPlatformDb().rpc('advance_message_delivery', {
    p_tenant: tenantId, p_message: receipt.id, p_phone: receipt.phone, p_provider: receipt.provider,
    p_channel: receipt.channel, p_status: receipt.status,
  });
  if (error) throw new Error('Não foi possível registrar confirmação de entrega do WhatsApp.');
  return data === receipt.status;
}

export async function readDeliveryStatuses(tenantId: string, phone: string, ids: string[]): Promise<Map<string, MessageDeliveryStatus>> {
  const result = new Map<string, MessageDeliveryStatus>();
  const candidates = ids.filter(id => id.startsWith('wamid.') || id.startsWith('evo:'));
  if (!candidates.length) return result;
  const { data, error } = await getDb().from('message_delivery_receipts').select('message_id,status')
    .eq('tenant_id', tenantId).eq('recipient_phone', phone).in('message_id', candidates);
  if (error) return result; // legado/rollout: ausência do recibo nunca conta como entrega
  for (const row of data ?? []) {
    const status = row.status as MessageDeliveryStatus;
    const previous = result.get(row.message_id);
    if (Object.hasOwn(deliveryOrder, status) && (!previous || deliveryOrder[status] > deliveryOrder[previous])) result.set(row.message_id, status);
  }
  return result;
}
