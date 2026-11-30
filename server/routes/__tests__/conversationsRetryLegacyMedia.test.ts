import express from 'express';
import type { Server } from 'http';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { initDb } from '../../services/db';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';
const id = 'evo:inst-a:original-id';
const mocks = vi.hoisted(() => ({ conversation: vi.fn(), resolve: vi.fn(), download: vi.fn(), save: vi.fn(), status: vi.fn() }));
vi.mock('../../services/conversationStore', async original => ({ ...await original<typeof import('../../services/conversationStore')>(), getConversation: mocks.conversation, updateMessageMediaStatus: mocks.status }));
vi.mock('../../services/tenantResolver', async original => ({ ...await original<typeof import('../../services/tenantResolver')>(), resolveTenantByEvolutionInstance: mocks.resolve }));
vi.mock('../../services/mediaDownload', async original => ({ ...await original<typeof import('../../services/mediaDownload')>(), downloadEvolutionMedia: mocks.download }));
vi.mock('../../services/mediaImageStore', async original => ({ ...await original<typeof import('../../services/mediaImageStore')>(), saveMediaImage: mocks.save }));
const { createConversationsRouter } = await import('../conversations');
let server: Server;
let base: string;
let db: ReturnType<typeof createFakeSupabase>;
beforeAll(async () => {
  const app = express(); app.use(express.json());
  app.use(createConversationsRouter({ authenticateToken: ((req: any, _res: any, next: any) => { req.user = { id: 'op', tenantId: 'a', role: 'admin' }; next(); }) as any, jwtSecret: 'test', getAi: () => null }));
  await new Promise<void>(resolve => { server = app.listen(0, () => resolve()); });
  const address = server.address() as { port: number }; base = `http://127.0.0.1:${address.port}`;
});
afterAll(() => server.close());
beforeEach(() => {
  vi.clearAllMocks();
  db = createFakeSupabase({ messages: [{ id, tenant_id: 'a', media_attempts: 1 }] }); initDb(db);
  mocks.conversation.mockResolvedValue({ phone: '123', messages: [{ id, type: 'image' }] });
  mocks.resolve.mockResolvedValue({ tenantId: 'a', evolutionInstanceName: 'inst-a', evolutionApiUrl: 'https://evo.example', evolutionApiKey: 'test-key' });
  mocks.download.mockResolvedValue({ base64: 'ZmFrZQ==', mimeType: 'image/webp' }); mocks.save.mockResolvedValue(true);
});
const retry = () => fetch(`${base}/api/conversations/123/messages/${encodeURIComponent(id)}/retry-media`, { method: 'POST' });
it('recupera origem do namespace, valida a empresa e salva a referência após recuperar a imagem', async () => {
  expect((await retry()).status).toBe(200);
  expect(mocks.download).toHaveBeenCalledWith({ id: 'original-id' }, 'inst-a', 'https://evo.example', 'test-key');
  expect(db.__tables.messages[0].media_source_ref).toEqual({ instanceName: 'inst-a', messageKey: { id: 'original-id' } });
});
it('não usa credenciais de outra empresa nem grava uma referência não validada', async () => {
  mocks.resolve.mockResolvedValue({ tenantId: 'b' });
  expect((await retry()).status).toBe(409);
  expect(mocks.download).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  expect(db.__tables.messages[0].media_source_ref).toBeUndefined();
});
