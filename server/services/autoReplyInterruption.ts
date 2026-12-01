import { getConversationSendState, type StoredConversation } from './conversationStore';
import { isAgentPaused } from './agentStatus';
import { isOperatorActivelyEngaged } from './operatorEngagement';

export class AutoReplyInterruptedError extends Error {
  sentBubbles = 0;
  constructor(readonly reason: 'operator_active' | 'operator_intervened' | 'paused' | 'blocked') {
    super(`Resposta automática interrompida: ${reason}`);
    this.name = 'AutoReplyInterruptedError';
  }
}
export type BeforeAutomaticSend = () => Promise<void>;
const lastOperator = (conversation?: Pick<StoredConversation, 'messages'> | null) => [...(conversation?.messages || [])]
  .reverse().find(message => message.sender === 'agent' && message.sentBy === 'operator');
const operatorMarker = (conversation?: Pick<StoredConversation, 'messages'> | null) => {
  const message = lastOperator(conversation);
  return message ? `${message.id}:${message.timestamp}` : undefined;
};

/** Uma intervenção invalida este rascunho, mesmo se a IA for liberada em seguida.
 * Um ciclo novo usa um snapshot novo e respeita normalmente a liberação explícita.
 * Erros de leitura propagam: não se presume autorização para enviar sem revalidar. */
export function createAutoReplyInterruptionGuard(tenantId: string, phone: string, initial?: StoredConversation | null): BeforeAutomaticSend {
  const marker = operatorMarker(initial);
  let interrupted: AutoReplyInterruptedError | undefined;
  return async () => {
    if (interrupted) throw interrupted;
    let reason: AutoReplyInterruptedError['reason'] | undefined;
    if (await isAgentPaused(tenantId)) reason = 'paused';
    const current = await getConversationSendState(tenantId, phone);
    if ((initial && !current) || current?.aiBlockedAt) reason = 'blocked';
    else if (operatorMarker(current) !== marker) reason = 'operator_intervened';
    else if (isOperatorActivelyEngaged(current)) reason = 'operator_active';
    if (reason) { interrupted = new AutoReplyInterruptedError(reason); throw interrupted; }
  };
}
