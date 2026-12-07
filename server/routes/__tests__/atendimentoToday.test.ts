import express, { type RequestHandler } from 'express';
import type { Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAtendimentoTodayRouter } from '../atendimentoToday';
import type { AuthenticatedRequest } from '../../middleware/auth';
import { isAtendimentoContactSummaryHidden, canPreviewAtendimentoMobile, isAtendimentoMobileEnabled } from '../../services/atendimentoToday';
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
  app.use(express.json());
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

describe('Pendências antigas e resolução', () => {
  const CONVERSATION = '33333333-3333-3333-3333-333333333333';
  const anchorMessageId = 'evo:instance:WA-MESSAGE';
  const post = (payload: unknown, authorization = 'pilot') => fetch(`${url}/resolve`, {
    method: 'POST', headers: { authorization, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });

  it('gates the mobile design separately from Hoje', () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    expect(isAtendimentoMobileEnabled(PILOT)).toBe(false);
    vi.stubEnv('ATENDIMENTO_MOBILE_TENANT_IDS', `${PILOT},${OTHER}`);
    expect(isAtendimentoMobileEnabled(PILOT)).toBe(true);
    expect(isAtendimentoMobileEnabled(OTHER)).toBe(false);
  });

  it('offers a separate preview only to management of the enabled pilot', () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    vi.stubEnv('ATENDIMENTO_MOBILE_TENANT_IDS', '');
    vi.stubEnv('ATENDIMENTO_MOBILE_PREVIEW_TENANT_IDS', '');
    expect(canPreviewAtendimentoMobile(PILOT, 'manager')).toBe(false);
    vi.stubEnv('ATENDIMENTO_MOBILE_PREVIEW_TENANT_IDS', `${PILOT},${OTHER}`);
    expect(canPreviewAtendimentoMobile(PILOT, 'manager')).toBe(true);
    expect(canPreviewAtendimentoMobile(PILOT, 'saas_admin')).toBe(true);
    expect(canPreviewAtendimentoMobile(PILOT, 'operator')).toBe(false);
    expect(canPreviewAtendimentoMobile(PILOT, undefined)).toBe(false);
    expect(canPreviewAtendimentoMobile(OTHER, 'manager')).toBe(false);
    expect(isAtendimentoMobileEnabled(PILOT)).toBe(false);
    vi.stubEnv('ATENDIMENTO_MOBILE_TENANT_IDS', PILOT);
    expect(canPreviewAtendimentoMobile(PILOT, 'manager')).toBe(false);
  });

  it('returns an opaque cursor even on an empty candidate window and preserves microseconds across pages', async () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    const next = { updatedAt: '2026-12-05T17:00:00.000001+00:00', conversationId: CONVERSATION };
    const rpc = vi.fn().mockResolvedValueOnce({ data: { items: [], next }, error: null })
      .mockResolvedValueOnce({ data: { items: [{ ...card, id: CONVERSATION, anchorMessageId }], next: null }, error: null });
    vi.mocked(getDb).mockReturnValue({ rpc } as unknown as ReturnType<typeof getDb>);
    const headers = { authorization: 'pilot', 'X-Tenant-Id': OTHER };
    const first = await fetch(`${url}/older`, { headers });
    expect(first.headers.get('cache-control')).toBe('private, no-store');
    const firstPage = await first.json();
    expect(firstPage).toEqual({ items: [], nextCursor: expect.any(String), lookbackDays: 7 });
    const result = await fetch(`${url}/older?cursor=${firstPage.nextCursor}`, { headers });
    expect(await result.json()).toEqual({ items: [{ ...card, id: CONVERSATION, anchorMessageId }], nextCursor: null, lookbackDays: 7 });
    expect(rpc).toHaveBeenNthCalledWith(1, 'atendimento_older_pending', { p_tenant: PILOT, p_cursor_time: null, p_cursor_id: null });
    expect(rpc).toHaveBeenNthCalledWith(2, 'atendimento_older_pending', { p_tenant: PILOT, p_cursor_time: next.updatedAt, p_cursor_id: CONVERSATION });
  });

  it('rejects bad input, HTML forms, unauthenticated and non-pilot calls before SQL', async () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    expect((await fetch(`${url}/older`)).status).toBe(401);
    expect((await fetch(`${url}/older?cursor=invalid&cursor=other`, { headers: { authorization: 'pilot' } })).status).toBe(400);
    expect((await fetch(`${url}/older?cursor=invalid`, { headers: { authorization: 'pilot' } })).status).toBe(400);
    expect((await fetch(`${url}/older`, { headers: { authorization: 'other', 'X-Tenant-Id': PILOT } })).status).toBe(404);
    expect((await post({ conversationId: CONVERSATION, anchorMessageId }, 'other')).status).toBe(404);
    expect((await post({ conversationId: 'not-a-uuid', anchorMessageId })).status).toBe(400);
    expect((await post({ conversationId: CONVERSATION, anchorMessageId: 'x'.repeat(513) })).status).toBe(400);
    expect((await fetch(`${url}/resolve`, { method: 'POST', headers: { authorization: 'pilot' }, body: new URLSearchParams({ conversationId: CONVERSATION, anchorMessageId }) })).status).toBe(415);
    expect(getDb).not.toHaveBeenCalled();
  });

  it('resolves only the session tenant and returns conflict instead of silently resolving a newer message', async () => {
    vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', PILOT);
    const rpc = vi.fn().mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: false, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: '503' } });
    vi.mocked(getDb).mockReturnValue({ rpc } as unknown as ReturnType<typeof getDb>);
    const body = { conversationId: CONVERSATION, anchorMessageId, tenantId: OTHER };
    expect(await (await post(body)).json()).toEqual({ resolved: true });
    expect((await post(body)).status).toBe(409);
    expect((await post(body)).status).toBe(503);
    expect(rpc).toHaveBeenCalledWith('atendimento_resolve_pending', {
      p_tenant: PILOT, p_conversation: CONVERSATION, p_anchor: anchorMessageId,
    });
  });
});

it('oculta o resumo só para empresas configuradas, independentemente do piloto Hoje', () => {
  vi.stubEnv('ATENDIMENTO_TODAY_TENANT_IDS', '');
  vi.stubEnv('ATENDIMENTO_HIDE_CONTACT_SUMMARY_TENANT_IDS', '');
  expect(isAtendimentoContactSummaryHidden(PILOT)).toBe(false);
  vi.stubEnv('ATENDIMENTO_HIDE_CONTACT_SUMMARY_TENANT_IDS', ` , ${PILOT} , `);
  expect(isAtendimentoContactSummaryHidden(PILOT)).toBe(true);
  expect(isAtendimentoContactSummaryHidden(OTHER)).toBe(false);
  expect(isAtendimentoContactSummaryHidden('')).toBe(false);
});
