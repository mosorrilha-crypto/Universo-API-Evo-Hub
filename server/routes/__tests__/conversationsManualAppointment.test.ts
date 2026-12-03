/**
 * Issue #182 — operador cadastra manualmente um agendamento fechado fora da
 * IA (WhatsApp pessoal, telefone, presencial). Cobre: cria evento real no
 * Google Calendar + linha em appointments com source='manual'; recusa
 * quando o contato já tem agendamento ativo; recusa quando o horário está
 * ocupado; 400 em campos faltando; 503 sem Google Calendar configurado.
 *
 * TASK-0433 (achado real, pedido direto: "o botão de registrar agora não
 * funciona se já existe o agendamento manual pois ele aparece já agendado
 * mas não tem como marcar que é deste serviço o comprovante") — o 409 de
 * horário ocupado agora tenta trazer o evento real que colide
 * (`conflictingEvent`), best-effort, pra o frontend oferecer "vincular a
 * este agendamento existente" em vez de um beco sem saída.
 */
import express from 'express';
import type { Server } from 'http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const checkFreeBusy = vi.fn(async () => true);
const createCalendarEvent = vi.fn(async (_tenantId: string, _cfg: unknown, _title: string, _description: string, _startIso: string, _endIso: string, _timezone: string) => 'evt-manual-123');
const listUpcomingEvents = vi.fn(async () => [] as Array<{ id: string; summary: string; startIso: string; endIso?: string }>);
vi.mock('../../services/googleCalendar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/googleCalendar')>();
  return { ...actual, checkFreeBusy, createCalendarEvent, listUpcomingEvents };
});

const { createConversationsRouter } = await import('../conversations');
const { localNaiveToUtcIso } = await import('../../services/googleCalendar');
const { initDb } = await import('../../services/db');
const { createFakeSupabase } = await import('../../services/__tests__/fakeSupabase');

const TENANT_ID = 'tenant-a';
const PHONE = '595981111111';
const CALENDAR_DEPS = { googleClientId: 'id', googleClientSecret: 'secret', googleRedirectUri: 'https://x/redirect' };

let server: Server;
let baseUrl: string;
let supabase: ReturnType<typeof createFakeSupabase>;
let authenticatedRole: 'operator' | 'saas_admin' = 'operator';
let agendaModuleEnabled = true;

function fakeAuthenticateToken(req: any, _res: any, next: any) {
  req.user = { id: 'op-1', tenantId: TENANT_ID, role: authenticatedRole };
  next();
}

function startServer(deps: Record<string, any> = CALENDAR_DEPS) {
  const app = express();
  app.use(express.json());
  app.use(
    createConversationsRouter({
      authenticateToken: fakeAuthenticateToken as any,
      jwtSecret: 'test-secret',
      metaAccessToken: 'tok',
      metaPhoneNumberId: 'pn',
      isAgendaModuleEnabled: async () => agendaModuleEnabled,
      ...deps,
    })
  );
  return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
    const s = app.listen(0, () => {
      const address = s.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server: s, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

beforeEach(() => {
  authenticatedRole = 'operator';
  agendaModuleEnabled = true;
  vi.clearAllMocks();
  checkFreeBusy.mockResolvedValue(true);
  createCalendarEvent.mockResolvedValue('evt-manual-123');
  listUpcomingEvents.mockResolvedValue([]);
  supabase = createFakeSupabase();
  initDb(supabase);
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('POST /api/conversations/:phone/manual-appointment', () => {
  it('recusa agendamento manual quando Agenda está desabilitada para o tenant', async () => {
    agendaModuleEnabled = false;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });

    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'agenda_module_disabled' });
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('permite ao SaaS Admin cadastrar na Agenda bloqueada para o tenant', async () => {
    authenticatedRole = 'saas_admin';
    agendaModuleEnabled = false;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });

    expect(res.status).toBe(201);
  });

  it('cria o evento real no Calendar e a linha em appointments com source=manual', async () => {
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.appointment).toMatchObject({ eventId: 'evt-manual-123', summary: 'Microlips', source: 'manual' });
    expect(createCalendarEvent).toHaveBeenCalledWith(TENANT_ID, expect.anything(), 'Microlips', expect.any(String), '2026-08-15T10:00:00', '2026-08-15T11:30:00', 'America/Asuncion');

    const rows = supabase.__tables.appointments;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phone: PHONE, source: 'manual', event_id: 'evt-manual-123' });
  });

  it('inclui a observação do operador na descrição do evento, junto da tag fixa', async () => {
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00', notes: 'Cliente quer levar acompanhante' }),
    });
    expect(res.status).toBe(201);
    const description = createCalendarEvent.mock.calls[0][3];
    expect(description).toContain('Agendado manualmente pelo operador no painel.');
    expect(description).toContain('Cliente quer levar acompanhante');
  });

  it('sem observação, a descrição fica só com a tag fixa', async () => {
    ({ server, baseUrl } = await startServer());

    await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(createCalendarEvent.mock.calls[0][3]).toBe('Agendado manualmente pelo operador no painel.');
  });

  it('400 quando falta serviceName/startIso/endIso', async () => {
    ({ server, baseUrl } = await startServer());
    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips' }),
    });
    expect(res.status).toBe(400);
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('409 quando o contato já tem um agendamento ativo', async () => {
    // Datas calculadas a partir de "agora" (não hardcoded) — um horário
    // fixo no passado vira "já passou" conforme os dias avançam, e o gate
    // 409 (Date.parse(endIso) > Date.parse(now)) some de baixo do teste
    // sem nenhuma mudança de código, só o calendário virando (achado real:
    // "2026-08-14T09:00:00" foi escrito como data futura e virou passado).
    const futureStartIso = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 19);
    const futureEndIso = new Date(Date.now() + 25 * 60 * 60 * 1000).toISOString().slice(0, 19);
    supabase.__tables.appointments = [
      { tenant_id: TENANT_ID, phone: PHONE, event_id: 'evt-existente', summary: 'Cejas', start_iso: futureStartIso, end_iso: futureEndIso, created_at: new Date().toISOString(), source: 'ai' },
    ];
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(409);
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('permite agendar quando o único existente já passou, e reseta o estado de pagamento (mesmo bug real do PR #203, corrigido aqui pro caminho manual)', async () => {
    supabase.__tables.appointments = [
      {
        tenant_id: TENANT_ID, phone: PHONE, event_id: 'evt-antigo', summary: 'Cejas', start_iso: '2020-01-01T09:00:00', end_iso: '2020-01-01T10:00:00',
        created_at: new Date().toISOString(), source: 'ai', payment_status: 'confirmed',
      },
    ];
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(201);
    expect(createCalendarEvent).toHaveBeenCalledTimes(1);

    const rows = supabase.__tables.appointments;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ phone: PHONE, source: 'manual', event_id: 'evt-manual-123', payment_status: null });
  });

  it('paymentReceived=true marca o comprovante como verificado direto na criação', async () => {
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00', paymentReceived: true, paymentAmountReceived: 50000 }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.appointment).toMatchObject({ paymentStatus: 'verified', paymentVerifiedBy: 'op-1' });

    const rows = supabase.__tables.appointments;
    expect(rows[0]).toMatchObject({ payment_status: 'verified', payment_verified_by: 'op-1' });
  });

  it('sem paymentReceived (default), o agendamento fica sem status de pagamento', async () => {
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.appointment.paymentStatus).toBeUndefined();
  });

  it('409 quando o horário está ocupado na agenda', async () => {
    checkFreeBusy.mockResolvedValue(false);
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(409);
    expect(createCalendarEvent).not.toHaveBeenCalled();
  });

  it('409 traz o evento real que colide (conflictingEvent), pra o frontend oferecer "vincular" (TASK-0433)', async () => {
    checkFreeBusy.mockResolvedValue(false);
    const evStartIso = localNaiveToUtcIso('2026-08-15T10:00:00', 'America/Asuncion');
    const evEndIso = localNaiveToUtcIso('2026-08-15T11:00:00', 'America/Asuncion');
    listUpcomingEvents.mockResolvedValue([
      { id: 'evt-existente-real', summary: 'Efecto Volumen Brasileño', startIso: evStartIso, endIso: evEndIso },
    ]);
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.conflictingEvent).toEqual({ eventId: 'evt-existente-real', summary: 'Efecto Volumen Brasileño', startIso: evStartIso, endIso: evEndIso });
  });

  it('409 sem conflictingEvent quando nenhum evento na janela realmente colide (não impede o operador de ver o erro original)', async () => {
    checkFreeBusy.mockResolvedValue(false);
    const otherDayIso = localNaiveToUtcIso('2026-08-20T10:00:00', 'America/Asuncion');
    listUpcomingEvents.mockResolvedValue([
      { id: 'evt-outro-dia', summary: 'Cejas', startIso: otherDayIso, endIso: localNaiveToUtcIso('2026-08-20T11:00:00', 'America/Asuncion') },
    ]);
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.conflictingEvent).toBeUndefined();
  });

  it('409 continua respondendo normalmente mesmo se a busca do evento que colide falhar (best-effort, nunca derruba o erro original)', async () => {
    checkFreeBusy.mockResolvedValue(false);
    listUpcomingEvents.mockRejectedValue(new Error('Google Calendar fora do ar'));
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(409);
    const data = await res.json();
    expect(data.error).toBe('Esse horário já está ocupado na agenda.');
    expect(data.conflictingEvent).toBeUndefined();
  });

  it('503 quando o Google Calendar não está configurado neste servidor', async () => {
    ({ server, baseUrl } = await startServer({}));

    const res = await fetch(`${baseUrl}/api/conversations/${PHONE}/manual-appointment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serviceName: 'Microlips', startIso: '2026-08-15T10:00:00', endIso: '2026-08-15T11:30:00' }),
    });
    expect(res.status).toBe(503);
  });
});
