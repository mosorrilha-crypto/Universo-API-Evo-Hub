/**
 * Achado real (26/08/2026): quando o operador deixa uma orientação
 * ("Orientar IA") e a IA monta uma mensagem de retomada com base nela, o
 * revisor pré-envio pode bloquear esse rascunho — e antes disso, o
 * bloqueio só virava um toast passageiro no painel, sem nenhum jeito de
 * revisar/editar/enviar o texto que a IA tentou mandar. Corrigido
 * reaproveitando o mesmo mecanismo do bloqueio normal (logEscalation com
 * o mesmo sourceKey do webhooks.ts), pra que o card ganhe um blockedDraft
 * revisável em "Aprovar e enviar" em vez de sumir.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest';
import { initDb } from '../db';
import { createFakeSupabase } from './fakeSupabase';
import { logEscalation, getEscalation, reviewerEscalationSourceKey } from '../escalationStore';

vi.mock('../conversationStore', () => ({
  getConversation: vi.fn().mockResolvedValue({ messages: [] }),
  recordOutgoingMessage: vi.fn().mockResolvedValue(undefined),
  inferCountryFromPhone: vi.fn().mockReturnValue('Paraguai'),
}));
vi.mock('../metaSend', () => ({
  sendWhatsAppTextMessage: vi.fn().mockResolvedValue(undefined),
  sendWhatsAppTemplateMessage: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../evolutionSend', () => ({
  sendEvolutionTextMessage: vi.fn().mockResolvedValue('wamid-evo'),
}));
vi.mock('../replySafetyGate', () => ({
  reviewAutoReplyBeforeSend: vi.fn(),
}));

import { recordOutgoingMessage } from '../conversationStore';
import { sendWhatsAppTextMessage, sendWhatsAppTemplateMessage } from '../metaSend';
import { sendEvolutionTextMessage } from '../evolutionSend';
import { reviewAutoReplyBeforeSend } from '../replySafetyGate';
import { sendOperatorGuidedFollowUp, getCustomerServiceWindowStatus } from '../operatorFollowUpService';
import { getDb } from '../db';
import { getPendingOperatorGuidance, submitOperatorReply } from '../escalationStore';

const TENANT_A = '11111111-1111-1111-1111-111111111111';
const PHONE = '556798038466';

beforeEach(() => {
  initDb(createFakeSupabase());
  vi.clearAllMocks();
});

async function seedEscalationWithinWindow() {
  return logEscalation(
    TENANT_A,
    PHONE,
    'Lucas',
    'Revisor pré-envio bloqueou a resposta automática: motivo original',
    'Eu só posso depois das 18:00',
    'general',
    { sourceKey: reviewerEscalationSourceKey(PHONE), priority: 'high', blockedDraft: 'Infelizmente não temos horários disponíveis depois das 18:00.' }
  );
}

describe('sendOperatorGuidedFollowUp — retomada guiada bloqueada pelo revisor', () => {
  it('quando o revisor bloqueia o rascunho de retomada, atualiza o mesmo escalonamento com o novo blockedDraft (não fica só num toast perdido)', async () => {
    const seeded = await seedEscalationWithinWindow();
    const withGuidance = await (await import('../escalationStore')).submitOperatorReply(TENANT_A, seeded.id, 'Podemos abrir uma exceção para esta cliente');
    expect(withGuidance).toBeTruthy();

    // Dentro da janela de 24h: getConversation mockado retorna uma mensagem recente do lead.
    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({
      messages: [{ id: 'wamid.test-inbound', sender: 'lead', text: 'Eu só posso depois das 18:00', timestamp: new Date().toISOString() }],
    });

    (reviewAutoReplyBeforeSend as any).mockResolvedValue({ approved: false, source: 'gemini-reviewer', severity: 'medium', reason: 'Exceção de horário não confirmada na base.' });

    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: '¡Buenísimo! Podemos hacer una excepción para vos, ¿te sirve a las 18:30?' }) } } as any;

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai,
      metaAccessToken: 'token',
      metaPhoneNumberId: 'phone-id',
      tenantName: 'Monique',
    });

    expect(outcome.sent).toBe(false);
    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
    expect(recordOutgoingMessage).not.toHaveBeenCalled();

    const updated = await getEscalation(TENANT_A, seeded.id);
    expect(updated?.blockedDraft).toContain('excepción para vos');
    expect(updated?.reason).toContain('retomada guiada pela orientação do operador');
    expect(updated?.resolved).toBe(false);
  });

  it('quando o revisor aprova, envia normalmente e marca a orientação como consumida', async () => {
    const seeded = await seedEscalationWithinWindow();
    const withGuidance = await (await import('../escalationStore')).submitOperatorReply(TENANT_A, seeded.id, 'Podemos abrir uma exceção para esta cliente');

    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({
      messages: [{ id: 'wamid.test-inbound', sender: 'lead', text: 'Eu só posso depois das 18:00', timestamp: new Date().toISOString() }],
    });
    (reviewAutoReplyBeforeSend as any).mockResolvedValue({ approved: true, source: 'gemini-reviewer', severity: 'low', reason: 'ok' });

    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: '¡Buenísimo! Podemos hacer una excepción para vos.' }) } } as any;

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai,
      metaAccessToken: 'token',
      metaPhoneNumberId: 'phone-id',
      tenantName: 'Monique',
    });

    expect(outcome.sent).toBe(true);
    expect(sendWhatsAppTextMessage).toHaveBeenCalled();
    const updated = await getEscalation(TENANT_A, seeded.id);
    expect(updated?.operatorReplyConsumedAt).toBeTruthy();
    expect(updated?.resolved).toBe(true);
  });

  it('quando o Gemini falha/demora ao gerar a retomada, retorna erro tratado em vez de propagar exceção (achado real 27/08/2026, Gemini demorou >20s)', async () => {
    const seeded = await seedEscalationWithinWindow();
    const withGuidance = await (await import('../escalationStore')).submitOperatorReply(TENANT_A, seeded.id, 'Podemos abrir uma exceção para esta cliente');

    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({
      messages: [{ id: 'wamid.test-inbound', sender: 'lead', text: 'Eu só posso depois das 18:00', timestamp: new Date().toISOString() }],
    });

    const ai = { models: { generateContent: vi.fn().mockRejectedValue(new Error('Gemini demorou mais de 20000ms — abortando.')) } } as any;

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai,
      metaAccessToken: 'token',
      metaPhoneNumberId: 'phone-id',
      tenantName: 'Monique',
    });

    expect(outcome.sent).toBe(false);
    expect((outcome as { reason: string }).reason).toContain('demorou demais ou falhou');
    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();
    expect(reviewAutoReplyBeforeSend).not.toHaveBeenCalled();

    const updated = await getEscalation(TENANT_A, seeded.id);
    expect(updated?.resolved).toBe(false);
    expect(updated?.operatorReplyConsumedAt).toBeFalsy();
  });

  // TASK-0316 (pedido direto, mesmo achado da TASK-0315: "as vezes me
  // parecem fora de contexto com o histórico do chat, principalmente o de
  // retomada") — achado real: esta retomada é AUTOMÁTICA (vai direto pro
  // cliente dentro da janela de 24h, sem revisão manual do texto), e o
  // prompt que a GERA nunca recebia o histórico da conversa — só o
  // revisor de segurança via depois. Este teste garante que o histórico
  // chega no prompt enviado ao Gemini, formatado cronologicamente.
  it('o prompt que gera a retomada inclui o histórico cronológico da conversa, não só a orientação do operador', async () => {
    const seeded = await seedEscalationWithinWindow();
    const withGuidance = await (await import('../escalationStore')).submitOperatorReply(TENANT_A, seeded.id, 'Podemos abrir uma exceção para esta cliente');

    // Timestamps recentes (não fixos no passado) — a janela de 24h da Meta
    // (getCustomerServiceWindowStatus) é calculada contra Date.now(), então
    // uma data fixa antiga cairia fora da janela e mandaria template em vez
    // de gerar via IA.
    const now = Date.now();
    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({
      messages: [
        { id: 'wamid.test-inbound', sender: 'lead', text: 'Eu só posso depois das 18:00', timestamp: new Date(now - 60_000).toISOString() },
        { sender: 'agent', text: 'Vou verificar e te aviso', timestamp: new Date(now - 30_000).toISOString() },
      ],
    });
    (reviewAutoReplyBeforeSend as any).mockResolvedValue({ approved: true, source: 'gemini-reviewer', severity: 'low', reason: 'ok' });

    const generateContent = vi.fn().mockResolvedValue({ text: '¡Buenísimo! Podemos hacer una excepción para vos.' });
    const ai = { models: { generateContent } } as any;

    await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai,
      metaAccessToken: 'token',
      metaPhoneNumberId: 'phone-id',
      tenantName: 'Monique',
    });

    expect(generateContent).toHaveBeenCalledTimes(1);
    const sentPrompt = generateContent.mock.calls[0][0].contents[0].text as string;
    expect(sentPrompt).toContain('1. CLIENTE: Eu só posso depois das 18:00');
    expect(sentPrompt).toContain('2. ATENDIMENTO: Vou verificar e te aviso');
  });
});

/**
 * TASK-0399 (12/09/2026): reativação automática fora da janela de 24h
 * (`abandonedConversationReactivation`, migration 0089) ganhou liga/desliga
 * por tenant. Cobre: default (tenant sem preferência salva) continua
 * mandando o template, exatamente como antes desta tarefa; desligado pula o
 * template SEM perder a orientação do operador — a próxima mensagem do
 * cliente ainda consome a mesma orientação via getPendingOperatorGuidance.
 */
describe('sendOperatorGuidedFollowUp — preferência de reativação fora da janela de 24h', () => {
  async function seedEscalationOutsideWindow() {
    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({
      messages: [{ id: 'wamid.test-inbound', sender: 'lead', text: 'oi', timestamp: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString() }, { id: 'evolution-recent', sender: 'lead', text: 'oi', timestamp: new Date().toISOString() }], // 30h atrás — fora da janela de 24h
    });
    return logEscalation(TENANT_A, PHONE, 'Lucas', 'Cliente sumiu', 'oi', 'general');
  }

  it('regressão: sem preferência salva, continua mandando o template de reativação (comportamento de antes desta tarefa)', async () => {
    const seeded = await seedEscalationOutsideWindow();
    const withGuidance = await submitOperatorReply(TENANT_A, seeded.id, 'Avisa que ainda temos horário essa semana');

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai: null,
      metaAccessToken: 'token',
      metaPhoneNumberId: 'phone-id',
      tenantName: 'Monique',
    });

    expect(outcome).toEqual({ sent: true, viaTemplate: true });
    expect(sendWhatsAppTemplateMessage).toHaveBeenCalledTimes(1);
  });

  it('desligado (abandonedConversationReactivation.enabled = false): não manda o template, mas a orientação do operador continua disponível pro próximo contato do cliente', async () => {
    initDb(createFakeSupabase({
      tenants: [{ id: TENANT_A, name: 'Monique', customer_notification_preferences: { abandonedConversationReactivation: { enabled: false } } }],
    }));
    const seeded = await seedEscalationOutsideWindow();
    const withGuidance = await submitOperatorReply(TENANT_A, seeded.id, 'Avisa que ainda temos horário essa semana');

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai: null,
      metaAccessToken: 'token',
      metaPhoneNumberId: 'phone-id',
      tenantName: 'Monique',
    });

    expect(outcome.sent).toBe(false);
    expect((outcome as any).skippedByPreference).toBe(true);
    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();

    // A orientação nunca se perde: getPendingOperatorGuidance ainda a encontra.
    const pending = await getPendingOperatorGuidance(TENANT_A, PHONE);
    expect(pending?.operatorReply).toBe('Avisa que ainda temos horário essa semana');
  });
});

/**
 * TASK-0400 (12/09/2026, achado real reportado ao vivo — os dois tenants
 * reais hoje, Daniel e Monique, usam Evolution, não Meta): antes desta
 * correção, esta função SEMPRE tentava mandar pelas funções da Meta,
 * mesmo pro canal Evolution — sem credencial Meta compartilhada
 * configurada, `sendWhatsAppTextMessage`/`sendWhatsAppTemplateMessage`
 * lançam erro ("META_PHONE_NUMBER_ID ou META_ACCESS_TOKEN ausentes"), e a
 * requisição inteira falhava mesmo com a orientação do operador já salva.
 * A "janela de 24h" também é uma regra específica da Meta — não existe no
 * Evolution (Baileys), então o "convite" via template nem deveria existir
 * nesse canal: o texto livre baseado na orientação do operador deve sair
 * na hora, sempre, independente de quanto tempo faz desde a última
 * mensagem do cliente.
 */
describe('sendOperatorGuidedFollowUp — canal Evolution (TASK-0400)', () => {
  async function seedEvolutionTenant() {
    await getDb().from('tenant_evolution_credentials').insert({
      tenant_id: TENANT_A,
      instance_name: 'inst-daniel',
      api_url: 'https://evo.example.com',
      api_key: 'evo-key',
    });
  }

  it('responde na hora pelo Evolution mesmo com a última mensagem do cliente há mais de 24h (sem conceito de janela nesse canal)', async () => {
    initDb(createFakeSupabase());
    await seedEvolutionTenant();
    const seeded = await logEscalation(TENANT_A, PHONE, 'Cliente Teste', 'Cliente sumiu', 'oi', 'general');
    const withGuidance = await submitOperatorReply(TENANT_A, seeded.id, 'Avisa que ainda temos horário essa semana');

    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({
      messages: [{ id: 'wamid.test-inbound', sender: 'lead', text: 'oi', timestamp: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString() }], // 30h atrás
    });
    (reviewAutoReplyBeforeSend as any).mockResolvedValue({ approved: true, source: 'gemini-reviewer', severity: 'low', reason: 'ok' });
    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: 'Oi! Ainda temos horário essa semana.' }) } } as any;

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai,
      metaAccessToken: 'token',
      metaPhoneNumberId: 'phone-id',
      evolutionApiUrl: 'https://shared.example.com',
      evolutionApiKey: 'shared-key',
      evolutionInstanceName: 'shared-instance',
      tenantName: 'Daniel',
    });

    expect(outcome).toEqual({ sent: true, viaTemplate: false, message: 'Oi! Ainda temos horário essa semana.' });
    expect(sendEvolutionTextMessage).toHaveBeenCalledTimes(1);
    expect(sendEvolutionTextMessage).toHaveBeenCalledWith('inst-daniel', 'https://evo.example.com', 'evo-key', PHONE, 'Oi! Ainda temos horário essa semana.');
    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
    expect(sendWhatsAppTextMessage).not.toHaveBeenCalled();

    const updated = await getEscalation(TENANT_A, seeded.id);
    expect(updated?.operatorReplyConsumedAt).toBeTruthy();
    expect(updated?.resolved).toBe(true);
  });

  it('responde na hora pelo Evolution mesmo sem NENHUMA mensagem anterior do cliente (fora da "janela" por definição, mas Evolution não tem janela)', async () => {
    initDb(createFakeSupabase());
    await seedEvolutionTenant();
    const seeded = await logEscalation(TENANT_A, PHONE, 'Cliente Teste', 'Cliente sumiu', undefined, 'general');
    const withGuidance = await submitOperatorReply(TENANT_A, seeded.id, 'Avisa que ainda temos horário essa semana');

    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({ messages: [] });
    (reviewAutoReplyBeforeSend as any).mockResolvedValue({ approved: true, source: 'gemini-reviewer', severity: 'low', reason: 'ok' });
    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: 'Oi! Ainda temos horário essa semana.' }) } } as any;

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai,
      evolutionApiUrl: 'https://shared.example.com',
      evolutionApiKey: 'shared-key',
      evolutionInstanceName: 'shared-instance',
      tenantName: 'Daniel',
    });

    expect(outcome.sent).toBe(true);
    expect(sendEvolutionTextMessage).toHaveBeenCalledTimes(1);
    expect(sendWhatsAppTemplateMessage).not.toHaveBeenCalled();
  });

  it('desligar abandonedConversationReactivation NÃO afeta o canal Evolution — a resposta sai igual, essa preferência só vale pra Meta', async () => {
    initDb(createFakeSupabase({
      tenants: [{ id: TENANT_A, name: 'Daniel', customer_notification_preferences: { abandonedConversationReactivation: { enabled: false } } }],
    }));
    await seedEvolutionTenant();
    const seeded = await logEscalation(TENANT_A, PHONE, 'Cliente Teste', 'Cliente sumiu', 'oi', 'general');
    const withGuidance = await submitOperatorReply(TENANT_A, seeded.id, 'Avisa que ainda temos horário essa semana');

    const conversationStoreMock = await import('../conversationStore');
    (conversationStoreMock.getConversation as any).mockResolvedValue({
      messages: [{ id: 'wamid.test-inbound', sender: 'lead', text: 'oi', timestamp: new Date(Date.now() - 30 * 60 * 60 * 1000).toISOString() }],
    });
    (reviewAutoReplyBeforeSend as any).mockResolvedValue({ approved: true, source: 'gemini-reviewer', severity: 'low', reason: 'ok' });
    const ai = { models: { generateContent: vi.fn().mockResolvedValue({ text: 'Oi! Ainda temos horário essa semana.' }) } } as any;

    const outcome = await sendOperatorGuidedFollowUp(TENANT_A, withGuidance!, {
      ai,
      evolutionApiUrl: 'https://shared.example.com',
      evolutionApiKey: 'shared-key',
      evolutionInstanceName: 'shared-instance',
      tenantName: 'Daniel',
    });

    expect(outcome.sent).toBe(true);
    expect((outcome as any).skippedByPreference).toBeUndefined();
    expect(sendEvolutionTextMessage).toHaveBeenCalledTimes(1);
  });
});
