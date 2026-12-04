import { getDb } from './db';
import type { StoredConversation, StoredMessage } from './conversationStore';

export const RECEPTION_HISTORY_LIMIT = 24;
const GUARD_COLUMNS = 'id,sender,sent_by,created_at';
const HISTORY_COLUMNS = GUARD_COLUMNS + ',type,text';

type GuardRow = { id: string; sender: StoredMessage['sender']; sent_by: StoredMessage['sentBy'] | null; created_at: string };
type HistoryRow = GuardRow & { type: StoredMessage['type']; text: string | null };

function toMessage(row: GuardRow, history?: HistoryRow): StoredMessage {
  return {
    id: row.id, sender: row.sender, sentBy: row.sent_by ?? undefined,
    timestamp: row.created_at, type: history?.type ?? 'text', text: history?.text ?? undefined,
  };
}

export function usesReceptionHistory(tenantId: string): boolean {
  return Boolean(tenantId) && (process.env.RECEPTION_CONTEXT_TENANT_IDS ?? '').split(',').some((id) => id.trim() === tenantId);
}

/**
 * Read guards independently from the prompt window: its first message and last
 * operator can be older than any recent-history cap. No texts needed here.
 */
export async function getReceptionGuards(tenantId: string, phone: string) {
  const db = getDb();
  const { data: row, error } = await db.from('conversations')
    .select('id,phone,name,updated_at,ad_headline,ad_greeting_matched_at,ai_blocked_at,operator_ai_release_at,specialist_invoked_at,interest')
    .eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  if (error) throw error;
  if (!row) return null;
  const query = () => db.from('messages').select(GUARD_COLUMNS).eq('tenant_id', tenantId).eq('conversation_id', row.id);
  const [first, latestOperator] = await Promise.all([
    query().order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1).maybeSingle(),
    query().eq('sender', 'agent').eq('sent_by', 'operator').order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle(),
  ]);
  if (first.error) throw first.error;
  if (latestOperator.error) throw latestOperator.error;

  const conversation: StoredConversation = {
    phone: row.phone, name: row.name ?? undefined, updatedAt: row.updated_at, unreadCount: 0,
    adHeadline: row.ad_headline ?? undefined, adGreetingMatchedAt: row.ad_greeting_matched_at ?? undefined,
    aiBlockedAt: row.ai_blocked_at ?? undefined, operatorAiReleaseAt: row.operator_ai_release_at ?? undefined,
    specialistInvokedAt: row.specialist_invoked_at ?? undefined, interest: row.interest ?? undefined,
    messages: latestOperator.data ? [toMessage(latestOperator.data as GuardRow)] : [],
  };
  return { id: row.id as string, conversation, firstMessage: first.data ? toMessage(first.data as GuardRow) : undefined };
}

export async function getReceptionMessageAnchor(tenantId: string, conversationId: string, messageId?: string) {
  if (!messageId) return null;
  const result = await getDb().from('messages').select('id,created_at')
    .eq('tenant_id', tenantId).eq('conversation_id', conversationId).eq('id', messageId).maybeSingle();
  if (result.error) throw result.error;
  return result.data as { id: string; created_at: string } | null;
}

/** Returns null for a missing/legacy anchor so callers preserve the former fallback. */
export async function getReceptionHistoryBefore(tenantId: string, conversationId: string, messageId?: string): Promise<StoredMessage[] | null> {
  const anchor = await getReceptionMessageAnchor(tenantId, conversationId, messageId);
  if (!anchor) return null;
  const read = () => getDb().from('messages').select(HISTORY_COLUMNS)
    .eq('tenant_id', tenantId).eq('conversation_id', conversationId);
  // Same-timestamp IDs need a stable tie-breaker; separate filters avoid embedding
  // arbitrary provider IDs in PostgREST logical syntax. Usually only a few tie.
  const [sameTime, previous] = await Promise.all([
    read().eq('created_at', anchor.created_at).lt('id', anchor.id)
      .order('id', { ascending: false }).limit(RECEPTION_HISTORY_LIMIT),
    read().lt('created_at', anchor.created_at)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(RECEPTION_HISTORY_LIMIT),
  ]);
  if (sameTime.error) throw sameTime.error;
  if (previous.error) throw previous.error;
  return [...(sameTime.data ?? []), ...(previous.data ?? [])].slice(0, RECEPTION_HISTORY_LIMIT)
    .reverse().map((value) => {
      const row = value as unknown as HistoryRow;
      return toMessage(row, row);
    });
}
