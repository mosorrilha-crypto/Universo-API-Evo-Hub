import express, { type RequestHandler } from 'express';
import type { Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAtendimentoTodayRouter } from '../atendimentoToday';
import type { AuthenticatedRequest } from '../../middleware/auth';
import { getDb } from '../../services/db';
import { isAgendaModuleEnabledForCurrentTenant } from '../../services/agendaModuleAccess';

vi.mock('../../services/db', () => ({ getDb: vi.fn() }));
vi.mock('../../services/agendaModuleAccess', () => ({ isAgendaModuleEnabledForCurrentTenant: vi.fn() }));

const PILOT = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
const card = { id: 'm', name: 'Cliente', phone: '1', responsible: 'Ana', at: '2026-12-05T17:00:00Z', reason: 'price_question', hasConversation: true };
let server: Server;
let url: string;

const fixtureAuth: RequestHandler = (req, res, next) => {
  const token = req.get('authorization');
  if (!token) return res.sendStatus(401);
  (req as AuthenticatedRequest).user = { id: 'op', tenantId: token.startsWith('pilot') ? PILOT : OTHER, role: token === 'pilot-manager' ? 'manager' : 'operator' } as AuthenticatedRequest['user'];
  next();
};

beforeAll(async () => {
  const app = express();
  app.use(createAtendimentoTodayRouter({ authenticateToken: fixtureAuth }));
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('missing address');
  url = `http://127.0.0.1:${address.port}/api/atendimento/today`;
});
afterAll(() => server.close());
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); });

describe('GET /api/atendimento/today', () => {
  it('keeps non-pilot and logged out requests out without querying the database', async () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    expect((await fetch(url)).status).toBe(401);
    const spoof = await fetch(`${url}?tenant=${PILOT}`, { headers: { authorization: 'other', 'X-Tenant-Id': PILOT } });
    expect(spoof.status).toBe(404);
    expect(getDb).not.toHaveBeenCalled();
  });

  it('loads one scoped snapshot, trims sections and withholds bookings for an operator even with module entitlement', async () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    vi.mocked(isAgendaModuleEnabledForCurrentTenant).mockResolvedValue(true);
    const rpc = vi.fn().mockResolvedValue({
      data: { generatedAt: card.at, bookingsAvailable: true, reply: Array.from({ length: 13 }, () => card), followUp: [], booking: [card] },
      error: null,
    });
    vi.mocked(getDb).mockReturnValue({ rpc } as unknown as ReturnType<typeof getDb>);
    const response = await fetch(`${url}?includeBookings=true`, { headers: { authorization: 'pilot', 'X-Tenant-Id': OTHER } });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('private, no-store');
    const data = await response.json();
    expect(data.reply).toHaveLength(12);
    expect(data.more).toEqual({ reply: true, followUp: false, booking: false });
    expect(data.booking).toEqual([]);
    expect(isAgendaModuleEnabledForCurrentTenant).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledExactlyOnceWith('atendimento_today_pilot', { p_tenant: PILOT, p_show_bookings: false });
  });

  it('allows bookings for a manager only when the tenant also has the entitlement', async () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    vi.mocked(isAgendaModuleEnabledForCurrentTenant).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const booking = { ...card, reason: 'proof_review_no_calendar' };
    const rpc = vi.fn().mockResolvedValue({
      data: { generatedAt: card.at, bookingsAvailable: true, reply: [], followUp: [], booking: [booking] },
      error: null,
    });
    vi.mocked(getDb).mockReturnValue({ rpc } as unknown as ReturnType<typeof getDb>);
    const headers = { authorization: 'pilot-manager' };
    expect(await (await fetch(url, { headers })).json()).toMatchObject({ booking: [booking], bookingsAvailable: true });
    expect(await (await fetch(url, { headers })).json()).toMatchObject({ booking: [], bookingsAvailable: false });
    expect(rpc).toHaveBeenNthCalledWith(1, 'atendimento_today_pilot', { p_tenant: PILOT, p_show_bookings: true });
    expect(rpc).toHaveBeenNthCalledWith(2, 'atendimento_today_pilot', { p_tenant: PILOT, p_show_bookings: false });
  });

  it('reports unavailability instead of inventing an empty list', async () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    vi.mocked(isAgendaModuleEnabledForCurrentTenant).mockResolvedValue(true);
    vi.mocked(getDb).mockReturnValue({ rpc: vi.fn().mockResolvedValue({ data: null, error: { code: 'PGRST202' } }) } as unknown as ReturnType<typeof getDb>);
    const response = await fetch(url, { headers: { authorization: 'pilot' } });
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty('reply');
  });
});
