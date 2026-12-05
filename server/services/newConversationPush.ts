import { createHash } from 'node:crypto';
import { getDb } from './db';
import { claimProcessingMarkerOnce } from './idempotency';
import { isNewConversationPushPilot, PRIVATE_ATTENTION_PUSH, requestsStudioAttention } from './newConversationPushPolicy';
import { hasWebPushConfiguration, sendPushToTenant } from './webPush';

const MAX_AGE_MS = 15 * 60_000;

/**
 * Called only for a terminal buffered-text decision: manual intake,
 * no AI provider, or generation ended without a reply. Never creates an AI
 * turn or customer message.
 */
export async function notifyNewConversationNeedingHuman(input: {
  tenantId: string;
  phone: string;
  firstMessageId?: string;
  text: string;
}): Promise<void> {
  const { tenantId, phone, firstMessageId, text } = input;
  if (!isNewConversationPushPilot(tenantId) || !hasWebPushConfiguration()
    || !firstMessageId || !requestsStudioAttention(text)) return;

  try {
    const db = getDb();
    const { data: conversation, error: conversationError } = await db.from('conversations')
      .select('id, created_at, archived_at, last_read_at')
      .eq('tenant_id', tenantId).eq('phone', phone).limit(1).maybeSingle();
    if (conversationError || !conversation?.id || conversation.archived_at) return;

    // First persisted message in this tenant and contact, not a recently seen
    // message, nor a reopened historical conversation.
    const { data: first, error: firstError } = await db.from('messages').select('id, sender, type, created_at')
      .eq('tenant_id', tenantId).eq('conversation_id', conversation.id)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(1).maybeSingle();
    if (firstError || first?.id !== firstMessageId || first.sender !== 'lead' || first.type !== 'text') return;
    const firstAt = Date.parse(first.created_at);
    const age = Date.now() - firstAt;
    if (!Number.isFinite(age) || age < 0 || age > MAX_AGE_MS) return;
    // A new row defaults last_read_at to its own creation time. That is
    // not a read receipt: a provider's first inbound often predates it.
    const lastReadAt = Date.parse(conversation.last_read_at || '');
    const openedAfterCreation = lastReadAt > Date.parse(conversation.created_at);
    if (openedAfterCreation && lastReadAt >= firstAt) return;

    const { data: reply, error: replyError } = await db.from('messages').select('id')
      .eq('tenant_id', tenantId).eq('conversation_id', conversation.id).eq('sender', 'agent')
      .limit(1).maybeSingle();
    if (replyError || reply) return;

    // Atomic one-shot claim shared by replicas and restarts. The hash does not
    // disclose a phone/name, and the existing retention comfortably exceeds
    // the 15-minute alert window. Unlike webhook ingestion, fail CLOSED on
    // any dedupe write error: missing a push is safer than repeat alerts.
    const digest = createHash('sha256').update(tenantId + ':' + conversation.id).digest('hex');
    if (!(await claimProcessingMarkerOnce('new-conversation-android-push:' + digest))) return;
    await sendPushToTenant(tenantId, PRIVATE_ATTENTION_PUSH, { audience: 'android', shortLived: true });
  } catch {
    // Alerts are best-effort: no retries, no personal data in logs, and
    // never interrupt the existing message/agent/escalation workflow.
    console.warn('[New Android conversation push] delivery check failed.');
  }
}
