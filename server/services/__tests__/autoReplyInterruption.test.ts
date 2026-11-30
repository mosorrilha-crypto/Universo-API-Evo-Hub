import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredConversation } from '../conversationStore';
const getConversation = vi.fn();
const isAgentPaused = vi.fn(async () => false);
vi.mock('../conversationStore', () => ({ getConversation }));
vi.mock('../agentStatus', () => ({ isAgentPaused }));
const { createAutoReplyInterruptionGuard, AutoReplyInterruptedError } = await import('../autoReplyInterruption');
const snapshot = (messages: any[] = [], extra = {}) => ({ phone: '123', messages, updatedAt: '', unreadCount: 0, ...extra }) as StoredConversation;
const operator = (id: string, age = 0) => ({ id, sender: 'agent', sentBy: 'operator', timestamp: new Date(Date.now() - age).toISOString() });
afterEach(() => { vi.resetAllMocks(); isAgentPaused.mockResolvedValue(false); vi.useRealTimers(); });
describe('Interrupção por conversa/tenant', () => {
  it('revalida o tenant e o contato corretos em cada chamada', async () => {
    const conversation = snapshot(); getConversation.mockResolvedValue(conversation);
    const guard = createAutoReplyInterruptionGuard('tenant-a', '123', conversation);
    await guard(); await guard();
    expect(getConversation.mock.calls).toEqual([['tenant-a', '123'], ['tenant-a', '123']]);
  });
  it('mensagem manual ativa pausa 5min, e ciclo novo respeita liberação explícita', async () => {
    const message = operator('op'); const conversation = snapshot([message]);
    getConversation.mockResolvedValue(conversation);
    await expect(createAutoReplyInterruptionGuard('a', '123', conversation)()).rejects.toBeInstanceOf(AutoReplyInterruptedError);
    const released = snapshot([message], { operatorAiReleaseAt: new Date().toISOString() });
    getConversation.mockResolvedValue(released);
    await expect(createAutoReplyInterruptionGuard('a', '123', released)()).resolves.toBeUndefined();
  });
  it('uma intervenção durante o ciclo invalida o rascunho mesmo após devolver à IA', async () => {
    const initial = snapshot(); const guard = createAutoReplyInterruptionGuard('a', '123', initial);
    getConversation.mockResolvedValue(initial); await guard();
    const intervened = snapshot([operator('new')], { operatorAiReleaseAt: new Date().toISOString() });
    getConversation.mockResolvedValue(intervened);
    await expect(guard()).rejects.toMatchObject({ reason: 'operator_intervened' });
    getConversation.mockResolvedValue(initial);
    await expect(guard()).rejects.toMatchObject({ reason: 'operator_intervened' });
  });
  it('após 5min um ciclo novo pode prosseguir sem liberação', async () => {
    const conversation = snapshot([operator('old', 301000)]); getConversation.mockResolvedValue(conversation);
    await expect(createAutoReplyInterruptionGuard('a', '123', conversation)()).resolves.toBeUndefined();
  });
  it('bloqueio individual ou pausa global também interrompem', async () => {
    getConversation.mockResolvedValue(snapshot([], { aiBlockedAt: new Date().toISOString() }));
    await expect(createAutoReplyInterruptionGuard('a', '123', snapshot())()).rejects.toMatchObject({ reason: 'blocked' });
    getConversation.mockResolvedValue(snapshot()); isAgentPaused.mockResolvedValue(true);
    await expect(createAutoReplyInterruptionGuard('a', '123', snapshot())()).rejects.toMatchObject({ reason: 'paused' });
  });
  it('não presume permissão quando a revalidação falha ou a conversa desaparece', async () => {
    getConversation.mockRejectedValueOnce(new Error('db unavailable'));
    await expect(createAutoReplyInterruptionGuard('a', '123', snapshot())()).rejects.toThrow('db unavailable');
    getConversation.mockResolvedValue(undefined);
    await expect(createAutoReplyInterruptionGuard('a', '123', snapshot())()).rejects.toMatchObject({ reason: 'blocked' });
  });
});
