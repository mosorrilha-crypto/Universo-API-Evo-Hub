import type { AtendimentoTodaySnapshot } from '../../src/lib/atendimentoToday';
import { getDb } from './db';

const SECTION_LIMIT = 12;
export function isAtendimentoTodayEnabled(tenantId: string): boolean {
  return Boolean(tenantId) && (process.env.ATENDIMENTO_TODAY_TENANT_IDS ?? '').split(',').some(id => id.trim() === tenantId);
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
