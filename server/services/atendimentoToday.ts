import type { AtendimentoTodaySnapshot } from '../../src/lib/atendimentoToday';
import { getDb } from './db';

const SECTION_LIMIT = 12;
export function isAtendimentoTodayEnabled(tenantId: string): boolean {
  return Boolean(tenantId) && (process.env.ATENDIMENTO_TODAY_TENANT_IDS ?? '').split(',').some(id => id.trim() === tenantId);
}

// Hide only the redundant summary in the inbox; shared CRM and agenda data stay intact.
export function isAtendimentoContactSummaryHidden(tenantId: string): boolean {
  return Boolean(tenantId) && (process.env.ATENDIMENTO_HIDE_CONTACT_SUMMARY_TENANT_IDS ?? '')
    .split(',').some(id => id.trim() === tenantId);
}

export async function readAtendimentoToday(tenantId: string, bookingsAvailable: boolean): Promise<AtendimentoTodaySnapshot> {
  // The dedicated RPC is SECURITY INVOKER and requires a matching, authenticated
  // request claim. Never swap getDb() for the platform-wide bypass client.
  const { data, error } = await getDb().rpc('atendimento_today_pilot', {
    p_tenant: tenantId, p_show_bookings: bookingsAvailable,
  });
  if (error) throw error;
  const snapshot = data as Omit<AtendimentoTodaySnapshot, 'more'> | null;
  if (!snapshot || !Array.isArray(snapshot.reply) || !Array.isArray(snapshot.followUp) || !Array.isArray(snapshot.booking)) {
    throw new Error('Não foi possível consultar a fila de Hoje.');
  }
  const showBookings = bookingsAvailable && snapshot.bookingsAvailable === true;
  return {
    generatedAt: snapshot.generatedAt,
    bookingsAvailable: showBookings,
    reply: snapshot.reply.slice(0, SECTION_LIMIT),
    followUp: snapshot.followUp.slice(0, SECTION_LIMIT),
    booking: showBookings ? snapshot.booking.slice(0, SECTION_LIMIT) : [],
    more: {
      reply: snapshot.reply.length > SECTION_LIMIT,
      followUp: snapshot.followUp.length > SECTION_LIMIT,
      booking: showBookings && snapshot.booking.length > SECTION_LIMIT,
    },
  };
}

const OLDER_LOOKBACK_DAYS = 7;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURSOR_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

type OlderCursor = { updatedAt: string; conversationId: string };

export function isAtendimentoConversationId(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isAtendimentoAnchor(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 &&
    value === value.trim() && !/[\u0000-\u001f\u007f]/u.test(value);
}

function isOlderCursor(value: unknown): value is OlderCursor {
  if (!value || typeof value !== 'object') return false;
  const { updatedAt, conversationId } = value as Partial<OlderCursor>;
  return typeof updatedAt === 'string' && CURSOR_TIME_PATTERN.test(updatedAt) &&
    Number.isFinite(Date.parse(updatedAt)) && isAtendimentoConversationId(conversationId);
}

export function parseAtendimentoOlderCursor(value: unknown): OlderCursor | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 180 || !/^[A-Za-z0-9_-]+$/.test(value)) return undefined;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    return isOlderCursor(parsed) ? { updatedAt: parsed.updatedAt, conversationId: parsed.conversationId } : undefined;
  } catch {
    return undefined;
  }
}

export async function readAtendimentoOlderPending(tenantId: string, cursor: OlderCursor | null) {
  const { data, error } = await getDb().rpc('atendimento_older_pending', {
    p_tenant: tenantId, p_cursor_time: cursor?.updatedAt ?? null, p_cursor_id: cursor?.conversationId ?? null,
  });
  if (error) throw error;
  const page = data as { items?: AtendimentoTodaySnapshot['reply']; next?: OlderCursor | null } | null;
  if (!page || !Array.isArray(page.items) || page.items.length > SECTION_LIMIT ||
      (page.next !== null && !isOlderCursor(page.next))) {
    throw new Error('Não foi possível consultar pendências antigas.');
  }
  return {
    items: page.items,
    nextCursor: page.next ? Buffer.from(JSON.stringify(page.next), 'utf8').toString('base64url') : null,
    lookbackDays: OLDER_LOOKBACK_DAYS,
  };
}

export async function resolveAtendimentoPending(tenantId: string, conversationId: string, anchorMessageId: string): Promise<boolean> {
  const { data, error } = await getDb().rpc('atendimento_resolve_pending', {
    p_tenant: tenantId, p_conversation: conversationId, p_anchor: anchorMessageId,
  });
  if (error) throw error;
  if (typeof data !== 'boolean') throw new Error('Não foi possível resolver esta pendência.');
  return data;
}

export function isAtendimentoMobileEnabled(tenantId: string): boolean {
  return isAtendimentoTodayEnabled(tenantId) &&
    (process.env.ATENDIMENTO_MOBILE_TENANT_IDS ?? '').split(',').some(id => id.trim() === tenantId);
}

// Preview is opt-in per company and management session, independent of rollout.
export function canPreviewAtendimentoMobile(tenantId: string, role: unknown): boolean {
  return (role === 'manager' || role === 'admin' || role === 'saas_admin') &&
    isAtendimentoTodayEnabled(tenantId) && !isAtendimentoMobileEnabled(tenantId) &&
    (process.env.ATENDIMENTO_MOBILE_PREVIEW_TENANT_IDS ?? '').split(',').some(id => id.trim() === tenantId);
}
