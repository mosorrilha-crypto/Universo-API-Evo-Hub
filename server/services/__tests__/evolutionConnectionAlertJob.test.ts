/**
 * Investigação real (24/08/2026, tenant Monique — Lucas Gimenes): sessão
 * Baileys/Evolution caiu sem ninguém ser avisado. Cobre: só alerta depois do
 * threshold (não no 1º tick de detecção, dá chance de blip curto); não alerta
 * de novo pro mesmo episódio (idempotência); reconectar limpa os marcadores,
 * permitindo alertar de novo numa queda futura; tenant sem admin_alert_phone
 * não quebra o job; indisponibilidade persistente da API também alerta, sem afirmar logout.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { initDb, getDb } from '../db';
import { createFakeSupabase } from './fakeSupabase';
import { checkEvolutionConnectionsAndAlert } from '../evolutionConnectionAlertJob';

vi.mock('../metaSend', () => ({
  sendWhatsAppTemplateMessage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../webPush', () => ({
  sendPushToTenant: vi.fn().mockResolvedValue(undefined),
}));

import { sendWhatsAppTemplateMessage } from '../metaSend';
import { sendPushToTenant } from '../webPush';

const TENANT_A = '11111111-1111-1111-1111-111111111111';
const NOW = new Date('2026-08-24T12:00:00Z');

function minutesAgo(min: number): string {
  return new Date(NOW.getTime() - min * 60 * 1000).toISOString();
}

const fetchMock = vi.fn();

async function seedTenant(overrides: { adminAlertPhone?: string; alertPreferences?: Record<string, boolean> } = {}) {
  const db = getDb();
  await db.from('tenants').insert({ id: TENANT_A, name: 'Monique', admin_alert_phone: overrides.adminAlertPhone, alert_preferences: overrides.alertPreferences });
}

async function seedCredential(overrides: Partial<{ lastState: string | null; disconnectedSince: string | null; alertSentAt: string | null }> = {}) {
  const db = getDb();
  await db.from('tenant_evolution_credentials').insert({
    tenant_id: TENANT_A,
    instance_name: 'monique-abc123',
    api_url: 'https://evolution.example.com',
    api_key: 'evo-key',
    last_connection_state: overrides.lastState ?? 'open',
    disconnected_since: overrides.disconnectedSince ?? null,
    disconnected_alert_sent_at: overrides.alertSentAt ?? null,
  });
}

function mockConnectionState(state: string) {
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({ instance: { state }, enabled: true, url: 'https://universo.example/api/webhooks/evolution', events: ['MESSAGES_UPSERT'], webhookByEvents: false }) });
}

beforeEach(() => {
  initDb(createFakeSupabase());
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.mocked(sendWhatsAppTemplateMessage).mockClear();
  vi.mocked(sendPushToTenant).mockClear();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('evolutionConnectionAlertJob', () => {
  it('1ª detecção de queda só marca disconnected_since, ainda não alerta', async () => {
    await seedTenant({ adminAlertPhone: '5567998038466' });
    await seedCredential({ lastState: 'open' });
    mockConnectionState('close');

    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });

    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
    const { data } = await getDb().from('tenant_evolution_credentials').select('disconnected_since').eq('tenant_id', TENANT_A).maybeSingle();
    expect(data?.disconnected_since).toBeTruthy();
  });

  it('desconectado há mais tempo que o threshold alerta (push + WhatsApp) e marca disconnected_alert_sent_at', async () => {
    await seedTenant({ adminAlertPhone: '5567998038466' });
    await seedCredential({ lastState: 'close', disconnectedSince: minutesAgo(10) }); // > 5min padrão
    mockConnectionState('close');

    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });

    expect(sendPushToTenant).toHaveBeenCalledTimes(1);
    expect(sendWhatsAppTemplateMessage).toHaveBeenCalledWith('pnid', 'tok', '5567998038466', 'whatsapp_desconectado_alerta', 'pt_BR', ['Monique', '10']);

    const { data } = await getDb().from('tenant_evolution_credentials').select('disconnected_alert_sent_at').eq('tenant_id', TENANT_A).maybeSingle();
    expect(data?.disconnected_alert_sent_at).toBeTruthy();
  });

  it('desconectado há menos tempo que o threshold ainda não alerta', async () => {
    await seedTenant({ adminAlertPhone: '5567998038466' });
    await seedCredential({ lastState: 'close', disconnectedSince: minutesAgo(2) }); // < 5min padrão
    mockConnectionState('close');

    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });

    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
  });

  it('rodar o job duas vezes seguidas NÃO duplica o alerta (idempotência por episódio de queda)', async () => {
    await seedTenant({ adminAlertPhone: '5567998038466' });
    await seedCredential({ lastState: 'close', disconnectedSince: minutesAgo(10) });
    mockConnectionState('close');

    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });
    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });

    expect(sendWhatsAppTemplateMessage).toHaveBeenCalledTimes(1);
  });

  it('reconectar limpa os marcadores, permitindo alertar de novo numa queda futura', async () => {
    await seedTenant({ adminAlertPhone: '5567998038466' });
    await seedCredential({ lastState: 'close', disconnectedSince: minutesAgo(10), alertSentAt: minutesAgo(9) });
    mockConnectionState('open');

    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });

    const { data } = await getDb().from('tenant_evolution_credentials').select('disconnected_since, disconnected_alert_sent_at, last_connection_state').eq('tenant_id', TENANT_A).maybeSingle();
    expect(data?.disconnected_since).toBeNull();
    expect(data?.disconnected_alert_sent_at).toBeNull();
    expect(data?.last_connection_state).toBe('open');
    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
  });

  it('tenant que desativou este alerta em Configurações (alert_preferences.evolution_disconnected = false) só manda push', async () => {
    await seedTenant({ adminAlertPhone: '5567998038466', alertPreferences: { evolution_disconnected: false } });
    await seedCredential({ lastState: 'close', disconnectedSince: minutesAgo(10) });
    mockConnectionState('close');

    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });

    expect(sendPushToTenant).toHaveBeenCalledTimes(1);
    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
  });

  it('tenant sem admin_alert_phone configurado só manda push, não quebra o job', async () => {
    await seedTenant({});
    await seedCredential({ lastState: 'close', disconnectedSince: minutesAgo(10) });
    mockConnectionState('close');

    await expect(checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' })).resolves.not.toThrow();
    expect(sendPushToTenant).toHaveBeenCalledTimes(1);
    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
  });

  it('primeira falha da API inicia tolerância sem alertar nem afirmar que a sessão fechou', async () => {
    await seedTenant({ adminAlertPhone: '5567998038466' });
    await seedCredential({ lastState: 'open' });
    fetchMock.mockRejectedValue(new Error('timeout'));

    await expect(checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' })).resolves.not.toThrow();
    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
    const { data } = await getDb().from('tenant_evolution_credentials').select('disconnected_since').eq('tenant_id', TENANT_A).maybeSingle();
    expect(data?.disconnected_since).toBe(NOW.toISOString());
  });
  it.each(['timeout', 'HTTP 503', 'HTTP 401'])('API inacessível por %s alerta uma vez e recupera quando volta a open', async (failure) => {
    await seedTenant({ adminAlertPhone: '5567998038466' });
    await seedCredential();
    if (failure === 'timeout') fetchMock.mockRejectedValue(new Error('timeout'));
    else fetchMock.mockResolvedValue({ ok: false, status: Number(failure.slice(5)), json: async () => ({ error: 'indisponível' }) });

    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });
    expect(sendPushToTenant).not.toHaveBeenCalled();
    vi.advanceTimersByTime(6 * 60 * 1000);
    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });
    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example',  metaAccessToken: 'tok', metaPhoneNumberId: 'pnid' });
    expect(sendPushToTenant).toHaveBeenCalledTimes(1);
    expect(sendPushToTenant).toHaveBeenCalledWith(TENANT_A, expect.objectContaining({ title: '🔌 Evolution API indisponível' }));
    expect(sendWhatsAppTemplateMessage).toHaveBeenCalledTimes(1);
    const { data: down } = await getDb().from('tenant_evolution_credentials').select('*').eq('tenant_id', TENANT_A).maybeSingle();
    expect(down?.last_connection_state).toBe('api_unavailable');

    mockConnectionState('open');
    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example' });
    const { data: recovered } = await getDb().from('tenant_evolution_credentials').select('*').eq('tenant_id', TENANT_A).maybeSingle();
    expect(recovered?.last_connection_state).toBe('open');
    expect(recovered?.disconnected_since).toBeNull();
    expect(recovered?.disconnected_alert_sent_at).toBeNull();
  });

});


describe('Instância ausente no provedor', () => {
  it('distingue cadastro inexistente de indisponibilidade e não consulta webhook inexistente', async () => {
    await seedTenant(); await seedCredential();
    fetchMock.mockResolvedValue({ ok: false, status: 404, json: async () => ({ response: { message: ['The "monique-abc123" instance does not exist'] } }) });
    await checkEvolutionConnectionsAndAlert({ publicBaseUrl: 'https://universo.example' });
    const { data } = await getDb().from('tenant_evolution_credentials').select('last_connection_state').eq('tenant_id', TENANT_A).maybeSingle();
    expect(data?.last_connection_state).toBe('instance_missing');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
