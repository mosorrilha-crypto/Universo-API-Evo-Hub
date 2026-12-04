import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

const tenantId = 'tenant-reception';
const generateAutoReplyForText = vi.fn(async () => null);
vi.mock('../../services/autoReply', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/autoReply')>(), generateAutoReplyForText,
}));
const getConversation = vi.fn();
vi.mock('../../services/conversationStore', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/conversationStore')>(), getConversation,
}));
const sendBubbles = vi.fn(async (_channel, _phone, bubbles, persist) => {
  for (const bubble of bubbles) await persist(bubble);
});
vi.mock('../../services/sendBubbles', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/sendBubbles')>(), sendBubbles,
}));
vi.mock('../../services/tenantResolver', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/tenantResolver')>(),
  resolveTenantByEvolutionInstance: vi.fn(async (instance: string) => ({
    tenantId, provider: 'evolution', evolutionInstanceName: instance,
  })),
}));
vi.mock('../../services/tenantDbContext', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../services/tenantDbContext')>(),
  runWithTenantDbContext: (_ctx: unknown, fn: () => unknown) => fn(),
}));

const { createWebhooksRouter } = await import('../webhooks');
const { initDb } = await import('../../services/db');

let db: ReturnType<typeof createFakeSupabase>;
beforeEach(() => {
  db = createFakeSupabase();
  initDb(db);
  vi.clearAllMocks();
  vi.stubEnv('RECEPTION_CONTEXT_TENANT_IDS', tenantId);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

function makeRoute() {
  const router = createWebhooksRouter({ metaWebhookVerifyToken: 'test', getAi: () => ({} as any) });
  return router.stack.find((layer: any) => layer.route?.path === '/api/webhooks/evolution' && layer.route.methods.post)!.route;
}

async function post(route: ReturnType<typeof makeRoute>, phone: string, id: string, text: string, ageSeconds: number) {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis() };
  await route!.stack[0].handle({ headers: {}, body: {
    event: 'messages.upsert', instance: 'reception',
    data: {
      key: { id, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
      messageTimestamp: Math.floor(Date.now() / 1000) - ageSeconds,
      message: { conversation: text },
    },
  } } as any, res as any, vi.fn());
  await vi.advanceTimersByTimeAsync(10_100);
  expect(res.status).toHaveBeenCalledWith(200);
}

describe('Webhook Evolution: recepção compacta', () => {
  it('encaminha um pedido explícito, sem IA nem releitura integral', async () => {
    vi.useFakeTimers();
    const route = makeRoute();
    const phone = '595900000010';
    await post(route, phone, 'fresh', 'Quero agendar uma consulta', 2);
    await post(route, phone, 'again', 'Quero agendar uma consulta', 2);
    expect(db.__tables.escalations).toHaveLength(1);
    expect(db.__tables.escalations[0]).toMatchObject({ phone, occurrence_count: 2 });
    expect(sendBubbles).toHaveBeenCalledTimes(1);
    expect(getConversation).not.toHaveBeenCalled();
    expect(generateAutoReplyForText).not.toHaveBeenCalled();
  });

  it('ignora pedido antigo que o operador já respondeu', async () => {
    vi.useFakeTimers();
    const route = makeRoute();
    const phone = '595900000012';
    const conversation = { id: 'already-answered', phone, tenant_id: tenantId, updated_at: new Date().toISOString() };
    await db.from('conversations').insert(conversation);
    await db.from('messages').insert({
      id: 'operator-message', conversation_id: conversation.id, tenant_id: tenantId,
      sender: 'agent', sent_by: 'operator', type: 'text', created_at: new Date(Date.now() - 20 * 60_000).toISOString(),
    });
    await post(route, phone, 'already-late', 'Quero agendar uma consulta', 3_900);
    expect(db.__tables.escalations || []).toHaveLength(0);
    expect(sendBubbles).not.toHaveBeenCalled();
  });

  it('encaminha mensagem atrasada sem confirmação automática', async () => {
    vi.useFakeTimers();
    await post(makeRoute(), '595900000011', 'late', 'Quero agendar uma consulta', 3_900);
    expect(db.__tables.escalations).toHaveLength(1);
    expect(sendBubbles).not.toHaveBeenCalled();
  });
});
