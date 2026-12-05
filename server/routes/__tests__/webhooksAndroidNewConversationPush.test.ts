import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

const mocks = vi.hoisted(() => ({
  tenant: 'pilot-tenant',
  generate: vi.fn(),
  sendNotification: vi.fn(async (..._args: unknown[]) => undefined),
  sendBubbles: vi.fn(),
}));

vi.mock('web-push', () => ({ default: { setVapidDetails: vi.fn(), sendNotification: mocks.sendNotification } }));
vi.mock('../../services/autoReply', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/autoReply')>(), generateAutoReplyForText: mocks.generate,
}));
// The in-memory DB cannot model the nested PostgREST operator-message filters.
vi.mock('../../services/conversationStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/conversationStore')>(),
  getConversationSendState: vi.fn(async () => ({ messages: [] })),
}));
vi.mock('../../services/sendBubbles', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/sendBubbles')>(), sendBubbles: mocks.sendBubbles,
}));
vi.mock('../../services/tenantResolver', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/tenantResolver')>(),
  resolveTenantByEvolutionInstance: vi.fn(async (instance: string) => ({
    tenantId: instance === 'other' ? 'other-tenant' : mocks.tenant, provider: 'evolution', evolutionInstanceName: instance,
  })),
}));

const { createWebhooksRouter } = await import('../webhooks');
const { initDb } = await import('../../services/db');
const { initWebPush } = await import('../../services/webPush');
const { notifyNewConversationNeedingHuman } = await import('../../services/newConversationPush');
const { requestsStudioAttention, PRIVATE_ATTENTION_PUSH } = await import('../../services/newConversationPushPolicy');

const phone = '595900000001';
const request = 'Buenas, ¿cuánto cuesta la micropigmentación de cejas?';
let db: ReturnType<typeof createFakeSupabase>;
let claimWriteError: string | undefined;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.generate.mockReset().mockResolvedValue(null);
  vi.stubEnv('NEW_CONVERSATION_ANDROID_PUSH_TENANT_IDS', mocks.tenant);
  vi.stubEnv('RECEPTION_CONTEXT_TENANT_IDS', '');
  claimWriteError = undefined;
  db = createFakeSupabase({
    agent_status: [{ tenant_id: mocks.tenant, status: 'paused' }, { tenant_id: 'other-tenant', status: 'paused' }],
    push_subscriptions: [
      { tenant_id: mocks.tenant, endpoint: 'https://push.example/android', user_agent: 'Mozilla Android', p256dh: 'pub', auth: 'auth' },
      { tenant_id: mocks.tenant, endpoint: 'https://push.example/desktop', user_agent: 'Mozilla Linux', p256dh: 'pub', auth: 'auth' },
      { tenant_id: 'other-tenant', endpoint: 'https://push.example/other', user_agent: 'Mozilla Android', p256dh: 'pub', auth: 'auth' },
    ],
  });
  // Use the real store and simulate the production primary-key constraint in
  // the otherwise permissive in-memory test DB.
  const originalFrom = db.from;
  const seen = new Set<string>();
  db.from = table => {
    const query = originalFrom(table);
    if (table === 'processed_webhook_messages') {
      const originalInsert = query.insert;
      query.insert = payload => {
        const key = String((payload as { message_id: string }).message_id);
        const errorCode = key.startsWith('new-conversation-android-push:') && claimWriteError
          ? claimWriteError : seen.has(key) ? '23505' : undefined;
        if (errorCode) return Promise.resolve({ error: { code: errorCode } }) as unknown as ReturnType<typeof originalInsert>;
        seen.add(key);
        return originalInsert(payload);
      };
    }
    return query;
  };
  initDb(db);
  initWebPush({ vapidPublicKey: 'fake-public', vapidPrivateKey: 'fake-private', vapidSubject: 'mailto:example@example.test' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

function makeRoute(hasAi = true) {
  const router = createWebhooksRouter({ metaWebhookVerifyToken: 'test', getAi: hasAi ? () => ({} as any) : undefined });
  return router.stack.find((layer: any) => layer.route?.path === '/api/webhooks/evolution' && layer.route.methods.post)!.route!;
}

async function post(route: ReturnType<typeof makeRoute>, id: string, message: Record<string, unknown>, opts: { contact?: string; age?: number; instance?: string } = {}) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  await route.stack[0].handle({ headers: {}, body: {
    event: 'messages.upsert', instance: opts.instance || 'monique',
    data: {
      key: { id, remoteJid: (opts.contact || phone) + '@s.whatsapp.net', fromMe: false },
      messageTimestamp: Math.floor(Date.now() / 1000) - (opts.age ?? 2),
      message,
    },
  } } as any, res as any, vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(res.status).toHaveBeenCalledWith(200);
}

const androidPushes = () => mocks.sendNotification.mock.calls.filter(args =>
  (args[0] as { endpoint: string }).endpoint.endsWith('/android')
);

describe('Webhook Evolution do piloto Android', () => {
  it('notifica só após o buffer, uma vez, sem IA, sem WhatsApp e só no Android inscrito', async () => {
    const route = makeRoute();
    await post(route, 'fresh', { conversation: request });
    expect(mocks.sendNotification).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_100);
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.sendBubbles).not.toHaveBeenCalled();
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1);
    expect(JSON.parse(androidPushes()[0][1] as string)).toEqual(PRIVATE_ATTENTION_PUSH);
    expect(androidPushes()[0][2]).toEqual({ TTL: 300, timeout: 5000 });
    await post(route, 'fresh', { conversation: request });
    await post(route, 'second-message', { conversation: 'Quisiera turno para cejas' });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(mocks.sendNotification).toHaveBeenCalledTimes(1);
  });

  it('aguarda resultado terminal da geração existente e não duplica seu push no Android', async () => {
    db.__tables.agent_status[0].status = 'active';
    let finish!: (value: null) => void;
    mocks.generate.mockImplementation(() => new Promise<null>(resolve => { finish = resolve; }));
    const route = makeRoute();
    await post(route, 'fresh', { conversation: request });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.sendNotification).not.toHaveBeenCalled();
    finish(null);
    await vi.advanceTimersByTimeAsync(300);
    expect(androidPushes()).toHaveLength(1);
    expect(mocks.sendBubbles).not.toHaveBeenCalled();
    expect(db.__tables.escalations).toHaveLength(1);
    expect(mocks.sendNotification.mock.calls).toHaveLength(2); // existing desktop escalation plus the pilot Android notice
    for (const [, body] of mocks.sendNotification.mock.calls) {
      expect(String(body)).not.toContain(phone);
      expect(String(body)).not.toContain('micropigmentaci');
      expect(String(body)).not.toContain('IA não conseguiu');
    }
  });

  it('avisa em atendimento manual sem provedor de IA configurado', async () => {
    await post(makeRoute(false), 'fresh', { conversation: request });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(androidPushes()).toHaveLength(1);
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it('avisa quando uma primeira conversa realmente não lida está em pausa individual', async () => {
    db.__tables.agent_status[0].status = 'active';
    const createdAt = new Date().toISOString();
    db.__tables.conversations = [{ id: 'c1', phone, tenant_id: mocks.tenant, created_at: createdAt, last_read_at: createdAt, ai_blocked_at: createdAt }];
    await post(makeRoute(), 'fresh', { conversation: request });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(androidPushes()).toHaveLength(1);
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it('não alerta para agradecimento, promessa de retorno, reação, atraso ou outro tenant', async () => {
    const route = makeRoute();
    await post(route, 'q1', { conversation: 'Gracias, te escribo yo para las cejas' });
    await post(route, 'q2', { reactionMessage: { key: { id: 'previous' }, text: '❤️' } }, { contact: '595900000002' });
    await post(route, 'q3', { conversation: request }, { contact: '595900000003', age: 3600 });
    await post(route, 'q4', { conversation: request }, { instance: 'other' });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(mocks.sendNotification).not.toHaveBeenCalled();
  });

  it('continua salvando a mensagem com a flag desligada, sem aviso novo', async () => {
    vi.stubEnv('NEW_CONVERSATION_ANDROID_PUSH_TENANT_IDS', '');
    await post(makeRoute(), 'fresh', { conversation: request });
    await vi.advanceTimersByTimeAsync(10_100);
    expect(mocks.sendNotification).not.toHaveBeenCalled();
    expect(db.__tables.messages).toHaveLength(1);
  });
});

describe('Gates de primeiro atendimento e idempotência', () => {
  function seed(firstId = 'fresh') {
    const createdAt = new Date().toISOString();
    db.__tables.conversations = [{ id: 'c1', phone, tenant_id: mocks.tenant, created_at: createdAt, last_read_at: createdAt }];
    db.__tables.messages = [{ id: firstId, conversation_id: 'c1', tenant_id: mocks.tenant, sender: 'lead', type: 'text', created_at: new Date(Date.now() - 2000).toISOString() }];
    return { tenantId: mocks.tenant, phone, firstMessageId: 'fresh', text: request };
  }

  it('permite timestamp padrão de criação, mas uma chamada concorrente não alerta de novo', async () => {
    const input = seed();
    await Promise.all([notifyNewConversationNeedingHuman(input), notifyNewConversationNeedingHuman(input)]);
    expect(androidPushes()).toHaveLength(1);
    const marker = db.__tables.processed_webhook_messages[0].message_id;
    expect(marker).toMatch(/^new-conversation-android-push:[0-9a-f]{64}$/);
    expect(marker).not.toContain(phone);
  });
  it('nega mensagem posterior, conversa lida ou já respondida, e falha no marcador', async () => {
    await notifyNewConversationNeedingHuman(seed('old-first'));
    const input = seed();
    db.__tables.conversations[0].last_read_at = new Date(Date.now() + 1000).toISOString();
    await notifyNewConversationNeedingHuman(input);
    seed();
    db.__tables.messages.push({ id: 'reply', conversation_id: 'c1', tenant_id: mocks.tenant, sender: 'agent', created_at: new Date().toISOString() });
    await notifyNewConversationNeedingHuman(input);
    seed();
    claimWriteError = '08000';
    await notifyNewConversationNeedingHuman(input);
    expect(mocks.sendNotification).not.toHaveBeenCalled();
  });
  it.each(['❤️', 'Dale gracias', 'Te escribo yo', 'Gracias', 'Solo te aviso luego lo de cejas', 'Hola', '¿Cuánto cuesta el auto?'])('nega mensagens indefinidas: %s', text => {
    expect(requestsStudioAttention(text)).toBe(false);
  });
  it.each(['¡Hola! Quiero más información', 'Quisiera un turno', '¿Cuánto cuesta la micropigmentación de labios?', 'Quero saber o preço de micropigmentação'])('aceita intenção explícita: %s', text => {
    expect(requestsStudioAttention(text)).toBe(true);
  });
});
