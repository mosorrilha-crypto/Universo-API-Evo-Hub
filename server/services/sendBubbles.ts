import { AutoReplyInterruptedError, type BeforeAutomaticSend } from './autoReplyInterruption';
import { sendWhatsAppTextMessage, sendWhatsAppInteractiveButtons, markAsReadAndShowTyping } from './metaSend';
import { sendEvolutionTextMessage, showEvolutionTyping } from './evolutionSend';
import { sendInstagramTextMessage, showInstagramTyping } from './instagramSend';
import type { ConversationPhase } from './autoReply';

/**
 * Canal de saída pra essa conversa — Porta A (Evolution, self-hosted/QR
 * Code), Porta B (Meta Cloud API oficial, Epic 4.6) ou Instagram DM (Fase 1,
 * 15/08/2026). `provider` ausente ou `'meta'` preserva o comportamento de
 * sempre (compatibilidade com quem já montava esse objeto só com
 * phoneNumberId/accessToken).
 */
export interface OutboundChannel {
  provider?: 'meta' | 'evolution' | 'instagram';
  phoneNumberId?: string;
  accessToken?: string;
  evolutionInstanceName?: string;
  evolutionApiUrl?: string;
  evolutionApiKey?: string;
  instagramAccountId?: string;
}

/**
 * Multiplicador de atraso por fase da conversa — pensado pra conversão:
 * rápido na abertura e no fechamento (onde fricção de espera custa a venda),
 * mais devagar tirando dúvida técnica ou lidando com objeção (onde parecer
 * "pensativo" transmite atenção genuína em vez de resposta automática).
 */
const PHASE_MULTIPLIER: Record<ConversationPhase, number> = {
  abertura: 0.8,
  fechamento: 0.8,
  informacao: 1.6,
  objecao: 1.9,
};

/** Atraso realista de digitação antes de cada bolha — mesma lógica usada no whatsapp-agent-monique, ajustado por fase. */
function calcularAtrasoDigitacao(texto: string, phase: ConversationPhase): number {
  const CARACTERES_POR_SEGUNDO = 12;
  const MIN_MS = 900;
  const MAX_MS = 3500;
  const estimado = (texto.length / CARACTERES_POR_SEGUNDO) * 1000 * PHASE_MULTIPLIER[phase];
  return Math.min(MAX_MS * PHASE_MULTIPLIER[phase], Math.max(MIN_MS, estimado));
}

/**
 * Envia uma resposta fracionada em várias "bolhas" curtas, uma de cada vez,
 * com um atraso entre elas que simula alguém digitando — em vez de despejar
 * tudo de uma vez (o que denunciaria na hora que é um agente automático).
 * Reativa o indicador "digitando..." antes de cada bolha (ele expira em 25s,
 * então uma resposta com várias bolhas precisa renová-lo a cada uma).
 */
export class AutomaticDeliveryError extends Error {
  readonly metaErrorCode?: number;
  constructor(public readonly originalError: unknown, public readonly sentBubbles: number, public readonly deliveryUncertain: boolean) {
    super(originalError instanceof Error ? originalError.message : String(originalError));
    this.name = 'AutomaticDeliveryError';
    if (originalError && typeof originalError === 'object' && 'metaErrorCode' in originalError && typeof originalError.metaErrorCode === 'number') this.metaErrorCode = originalError.metaErrorCode;
  }
}

export function mayHaveDelivered(error: unknown): boolean {
  return error instanceof AutomaticDeliveryError
    ? error.sentBubbles > 0 || error.deliveryUncertain
    : error instanceof AutoReplyInterruptedError && error.sentBubbles > 0;
}

export async function sendBubbles(
  channel: OutboundChannel,
  to: string,
  bubbles: string[],
  onBubbleSent: (text: string, outgoingId?: string) => void | Promise<void>,
  incomingMessageId?: string,
  phase: ConversationPhase = 'informacao',
  /** ms já gastos antes de chegar aqui (ex: chamada de roteamento) — descontado só da 1ª bolha, pra não somar a latência do router ao tempo total de resposta. */
  preElapsedMs = 0,
  /**
   * Pedido real (20/08/2026): em vez do cliente ter que digitar de volta um
   * horário oferecido em texto, manda como botões de resposta rápida reais
   * do WhatsApp. Só suportado no canal Meta (interactive/button é recurso
   * da Cloud API — Evolution/Instagram não têm equivalente) — nesses canais
   * cai pro texto normal da ÚLTIMA bolha (mesmo conteúdo dos botões, só sem
   * o toque). Substitui só a última bolha, nunca as anteriores (ex: uma
   * bolha de contexto antes da pergunta de horário continua saindo como
   * texto normal).
   */
  quickReplyOptions?: { bodyText: string; buttons: { id: string; title: string }[] },
  beforeSend?: BeforeAutomaticSend
): Promise<void> {
  const isEvolution = channel.provider === 'evolution';
  const isInstagram = channel.provider === 'instagram';
  let remainingCompensation = preElapsedMs;
  let sentBubbles = 0;
  const revalidate = async () => {
    try { await beforeSend?.(); }
    catch (error) {
      if (error instanceof AutoReplyInterruptedError) error.sentBubbles = sentBubbles;
      throw error;
    }
  };
  let deliveryUncertain = false;
  try {
    for (const [index, bubble] of bubbles.entries()) {
      if (!bubble.trim()) continue;
      await revalidate();
      if (isEvolution) {
        await showEvolutionTyping(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey);
      } else if (isInstagram) {
        await showInstagramTyping(channel.instagramAccountId, channel.accessToken, to);
      } else {
        await markAsReadAndShowTyping(channel.phoneNumberId, channel.accessToken, incomingMessageId);
      }
      const delay = Math.max(0, calcularAtrasoDigitacao(bubble, phase) - remainingCompensation);
      remainingCompensation = 0; // só desconta da primeira bolha
      await new Promise((resolve) => setTimeout(resolve, delay));
      await revalidate();
      const isLastBubble = index === bubbles.length - 1;
      if (isLastBubble && quickReplyOptions && !isEvolution && !isInstagram) {
        deliveryUncertain = true;
        const sent = await sendWhatsAppInteractiveButtons(channel.phoneNumberId, channel.accessToken, to, quickReplyOptions.bodyText, quickReplyOptions.buttons);
        deliveryUncertain = false;
        sentBubbles += 1;
        if (sent?.messageId) await onBubbleSent(quickReplyOptions.bodyText, sent.messageId);
        else await onBubbleSent(quickReplyOptions.bodyText);
        continue;
      }
      deliveryUncertain = true;
      let outgoingId: string | undefined;
      if (isEvolution) {
        outgoingId = await sendEvolutionTextMessage(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey, to, bubble);
      } else if (isInstagram) {
        await sendInstagramTextMessage(channel.instagramAccountId, channel.accessToken, to, bubble);
      } else {
        outgoingId = await sendWhatsAppTextMessage(channel.phoneNumberId, channel.accessToken, to, bubble);
      }
      deliveryUncertain = false;
      sentBubbles += 1;
      if (outgoingId) await onBubbleSent(bubble, outgoingId);
      else await onBubbleSent(bubble);
    }
  } catch (error) {
    if (error instanceof AutoReplyInterruptedError) {
      error.sentBubbles = sentBubbles;
      throw error;
    }
    throw new AutomaticDeliveryError(error, sentBubbles, deliveryUncertain);
  }
}
