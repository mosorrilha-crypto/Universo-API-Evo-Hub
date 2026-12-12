import { getDb } from './db';

const MAX_AGE_MS = 5 * 60_000;
const FUTURE_TOLERANCE_MS = 60_000;

export function guardsEvolutionReplyFreshness(tenantId: string): boolean {
  const scopedTenant = process.env.EVOLUTION_FRESH_REPLY_TENANT_ID?.trim();
  return Boolean(scopedTenant && tenantId === scopedTenant);
}

// Never infer freshness from when the webhook or worker happened to receive the event.
export function isFreshEvolutionTimestamp(providerTimestamp: string | undefined, now = Date.now()): boolean {
  if (!providerTimestamp) return false;
  const timestamp = Date.parse(providerTimestamp);
  return Number.isFinite(timestamp) && timestamp >= now - MAX_AGE_MS && timestamp <= now + FUTURE_TOLERANCE_MS;
}

// Check both ends: a recovered batch may combine a new message with older fragments.
export async function isFreshEvolutionReplyBatch(
  tenantId: string, messageCount: number, firstId?: string, lastId?: string,
): Promise<boolean> {
  if (!guardsEvolutionReplyFreshness(tenantId)) return true;
  if (!lastId || (!firstId && messageCount !== 1)) return false;
  const ids = [...new Set([firstId || lastId, lastId])];
  try {
    const { data, error } = await getDb().from('messages').select('id,created_at')
      .eq('tenant_id', tenantId).eq('sender', 'lead').in('id', ids);
    if (error || !data || data.length !== ids.length) return false;
    const now = Date.now();
    return data.every((row) => isFreshEvolutionTimestamp(row.created_at, now));
  } catch {
    return false; // A lookup failure must never release an automatic reply.
  }
}
