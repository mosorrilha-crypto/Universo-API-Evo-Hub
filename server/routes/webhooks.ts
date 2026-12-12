import { notifyNewConversationNeedingHuman } from '../services/newConversationPush';
import { isExplicitReceptionAppointment } from '../services/receptionIntent';
import { getReceptionGuards, getReceptionHistoryBefore, getReceptionMessageAnchor, usesReceptionHistory } from '../services/receptionHistory';
import { mayHaveDelivered } from '../services/sendBubbles';
import { AutoReplyInterruptedError, createAutoReplyInterruptionGuard } from '../services/autoReplyInterruption';
import { guardsEvolutionReplyFreshness, isFreshEvolutionReplyBatch, isFreshEvolutionTimestamp } from '../services/evolutionReplyFreshness';
import { isOperatorActivelyEngaged } from '../services/operatorEngagement';
import crypto from 'crypto';
import { Router } from 'express';
import { parseMetaWebhookPayload, parseEvolutionWebhookPayload, parseInstagramWebhookPayload, friendlyLabelForOtherType, type ParsedIncomingMessage } from '../services/webhookParsers';
import { markProcessedIfNew, unmarkProcessed, dedupeKeyFor } from '../services/idempotency';
import { getDb } from '../services/db';
import { evolutionMessageId } from '../services/evolutionMessageId';
import { enqueueTranscriptionJob } from '../services/transcriptionQueue';
import { recordIncomingMessage, persistOutgoingMessage, getConversation, markGeoRestricted, attachAdReferralIfMissing, updateConversationState, setConversationNameIfMissing, updateConversationInterest, shouldBlockForAdsOnlyMode, attachCatalogClickIfMatched, updateMessageText, markSpecialistInvoked, updateMessageMediaStatus, type StoredConversation } from '../services/conversationStore';
import { emitAiReplyStatus, emitMessageDelivery } from '../services/conversationEvents';
import { evolutionDeliveryReceipt, metaDeliveryReceipt, persistDeliveryReceipt } from '../services/messageDeliveryStore';
import { compensateApprovedCalendarExecution, executeApprovedCalendarActions, executeApprovedMediaAction, generateAutoReplyForText, getNowLocalNaive } from '../services/autoReply';
import { localNaiveToUtcIso } from '../services/googleCalendar';
import { markPendingFollowUp, clearPendingFollowUp } from '../services/pendingFollowUpStore';
import { sendBubbles } from '../services/sendBubbles';
import { markAsReadAndShowTyping, isGeoRestrictedError } from '../services/metaSend';
import { showEvolutionTyping } from '../services/evolutionSend';
import { showInstagramTyping } from '../services/instagramSend';
import { isAgentPaused, isLeadsOnlyMode } from '../services/agentStatus';
import { getRuntimeKnowledgeBase, formatKnowledgeBaseForPrompt } from '../services/knowledgeBaseStore';
import { transcribeAudio, isRealTranscriptionSource } from '../services/geminiTranscription';
import { hasFirstContactMessage, sendFirstContactMessage } from '../services/firstContactMessage';
import { getTenantSegment, getTenantBusinessHours, getTenantCustomerNotificationPreferences, funnelAutoFollowUpDelayMs, DEFAULT_CUSTOMER_NOTIFICATION_PREFERENCES } from '../services/tenantProfileStore';
import { runExclusive } from '../services/perPhoneQueue';
import { bufferIncomingText, startBufferRecoverySweeper, takePendingBufferTexts } from '../services/messageBuffer';
import { markGenerating, unmarkGenerating } from '../services/generatingLock';
import { logEscalation, isPaymentRelated, looksLikeHarassment, getPendingOperatorGuidance, markOperatorGuidanceConsumed, reviewerEscalationSourceKey, generationFailureEscalationSourceKey, bookingConfirmationEscalationSourceKey } from '../services/escalationStore';
import { downloadMetaMedia, downloadEvolutionMedia, withMediaDownloadRetry } from '../services/mediaDownload';
import { saveMediaImage } from '../services/mediaImageStore';
import { consumePendingEcho } from '../services/outboundEchoTracker';
import { getAppointmentForPhone, markPaymentPendingVerification } from '../services/appointmentStore';
import { analyzePaymentReceiptWithGemini } from '../services/paymentReceiptAnalysis';
import { resolveTenantByPhoneNumberId, resolveTenantByEvolutionInstance, resolveTenantByInstagramAccountId, type ResolvedTenant } from '../services/tenantResolver';
import { redactMessageForLog } from '../services/logRedaction';
import { reviewAutoReplyBeforeSend } from '../services/replySafetyGate';
import { updateAgentTurnTraceOutcome } from '../services/agentTurnTraceStore';
import { isPlausiblePersonalName } from '../services/contactNameGuard';
import { queueLeadSheetSync } from '../services/googleSheetsSync';
import { createQualityReview, recordQualityAuditEvent } from '../services/qualityAuditStore';
import { runWithTenantDbContext } from '../services/tenantDbContext';
import { logStructured } from '../services/structuredLog';
import type { GoogleGenAI } from '@google/genai';
import type { CalendarConfig } from '../services/googleCalendar';

// Acompanhamento de funil (pedido real, 15/08/2026 — server/services/pendingFollowUpJob.ts).
const BUSINESS_TIMEZONE = 'America/Asuncion';
const DEFAULT_CLOSE_TIME = '20:00';

/** Fim do dia útil de hoje (horário de fechamento cadastrado pro dia da semana atual, ou 20h se o tenant não configurou) — quando um "aguardando avaliação" vence e escala pro operador. */
async function endOfBusinessDayIso(tenantId: string): Promise<string> {
  const hours = await getTenantBusinessHours(tenantId).catch(() => null);
  const { naive, weekdayNum } = getNowLocalNaive(BUSINESS_TIMEZONE);
  const todayDateKey = naive.slice(0, 10);
  const closeTime = hours?.[String(weekdayNum)]?.close || DEFAULT_CLOSE_TIME;
  return localNaiveToUtcIso(`${todayDateKey}T${closeTime}:00`, BUSINESS_TIMEZONE);
}

interface WebhooksRouterDeps {
  metaWebhookVerifyToken: string;
  /** Segredo do App Meta para validar a assinatura dos POSTs de webhook. */
  metaAppSecret?: string;
  getAi?: () => GoogleGenAI | null;
  /** Router fallback Groq (plano aprovado) — ver classifyAgent em autoReply.ts. Opcional: sem ela, o router usa só o Gemini como sempre. */
  groqApiKey?: string;
  metaAccessToken?: string;
  metaPhoneNumberId?: string;
  /** Instância/URL/API key compartilhadas (fallback), mesmo papel de metaAccessToken/metaPhoneNumberId acima pra Porta A (Epic 4.6). */
  evolutionApiUrl?: string;
  evolutionApiKey?: string;
  evolutionInstanceName?: string;
  supabaseUrl?: string;
  supabaseKey?: string;
  googleClientId?: string;
  googleClientSecret?: string;
  googleRedirectUri?: string;
}

export function createWebhooksRouter({ metaWebhookVerifyToken, metaAppSecret, getAi, groqApiKey, metaAccessToken, metaPhoneNumberId, evolutionApiUrl, evolutionApiKey, evolutionInstanceName, supabaseUrl, supabaseKey, googleClientId, googleClientSecret, googleRedirectUri }: WebhooksRouterDeps): Router {
  const calendarConfig: CalendarConfig | undefined = googleRedirectUri
    ? { clientId: googleClientId, clientSecret: googleClientSecret, redirectUri: googleRedirectUri }
    : undefined;

  const router = Router();

  // Resposta automática pra mensagens de texto (Epic 1.3): gera e envia de
  // volta via Meta Cloud API, sem bloquear a resposta do webhook (fire-and-forget).
  //
  // resolvedTenant vem do Bloco 2.B (server/services/tenantResolver.ts) — já
  // é o tenant/credencial certos pra esse número, resolvidos por
  // phone_number_id antes de chegar aqui.
  const triggerAutoReply = (phone: string, contactName: string | undefined, text: string, messageId: string, historyExclude: number, resolvedTenant: ResolvedTenant, firstMessageId?: string) => {
    const { tenantId, metaAccessToken: token, metaPhoneNumberId: phoneNumberId } = resolvedTenant;
    const isEvolution = resolvedTenant.provider === 'evolution';
    const isInstagram = resolvedTenant.provider === 'instagram';
    const channel = isEvolution
      ? { provider: 'evolution' as const, evolutionInstanceName: resolvedTenant.evolutionInstanceName, evolutionApiUrl: resolvedTenant.evolutionApiUrl, evolutionApiKey: resolvedTenant.evolutionApiKey }
      : isInstagram
      ? { provider: 'instagram' as const, instagramAccountId: resolvedTenant.instagramAccountId, accessToken: resolvedTenant.instagramAccessToken }
      : { provider: 'meta' as const, phoneNumberId, accessToken: token };
    const notifyHumanIfNew = async () => {
      // The Evolution text path stores the original buffer IDs. Payment and
      // safety escalations have their own alerts; no second push for those.
      if (!isEvolution || isPaymentRelated(text) || looksLikeHarassment(text)) return;
      await notifyNewConversationNeedingHuman({
        tenantId, phone, text, firstMessageId: firstMessageId || (historyExclude === 1 ? messageId : undefined),
      });
    };
    if (!getAi) {
      // No provider is configured at this router: the pilot can still alert
      // the operator, without introducing any AI work for any tenant.
      void notifyHumanIfNew();
      return;
    }
    // runExclusive garante que, se a mensagem anterior desse número ainda
    // estiver gerando resposta, esta espera a vez — sem isso, uma chamada
    // lenta ao Gemini pode terminar DEPOIS de uma mais rápida disparada por
    // uma mensagem seguinte, respondendo fora de ordem (bug real observado).
    runExclusive(tenantId, phone, async () => {
      if (await isAgentPaused(tenantId)) {
        await notifyHumanIfNew();
        return;
      }
      if (isEvolution && !(await isFreshEvolutionReplyBatch(tenantId, historyExclude, firstMessageId, messageId))) return;
      // Exclui as mensagens que acabaram de ser agrupadas pelo buffer (já
      // registradas individualmente antes do flush) — o resto é histórico real.
      const reception = isEvolution && usesReceptionHistory(tenantId) ? await getReceptionGuards(tenantId, phone) : null;
      let conversation = reception?.conversation ?? await getConversation(tenantId, phone);
      const beforeAutomaticSend = createAutoReplyInterruptionGuard(tenantId, phone, conversation);
      // Conversas que o operador iniciou manualmente (por exemplo, com um
      // fornecedor, parceiro ou contato pessoal) não são leads até que o
      // operador as marque explicitamente como lead de anúncio. Sem este
      // gate, qualquer resposta recebida nessa conversa era tratada como se
      // viesse de uma cliente e a IA respondia em nome do estúdio de forma
      // inadequada. O primeiro lead real ainda pode iniciar uma conversa
      // normalmente porque a mensagem atual é registrada antes deste ponto e
      // o histórico anterior permanece vazio.
      const firstHistoricalMessage = reception ? reception.firstMessage : conversation?.messages?.[0];
      if (
        firstHistoricalMessage?.sender === 'agent'
        && firstHistoricalMessage.sentBy === 'operator'
        && !conversation?.adGreetingMatchedAt
      ) {
        return;
      }
      // Lead não qualificado/insistente que o operador bloqueou (menu ⋮ do
      // painel) — achado real em produção: um lead claramente fora do
      // público-alvo continuava recebendo resposta automática igual a
      // qualquer outro. Bloqueio é só desse número, não do tenant inteiro
      // (isAgentPaused acima continua valendo pra todos).
      if (conversation?.aiBlockedAt) {
        await notifyHumanIfNew();
        return;
      }
      // Achado real (pedido do dono do produto, 30/08/2026): quando o
      // operador está respondendo manualmente AO VIVO (contato pessoal que
      // às vezes também é cliente, mesma pessoa numa conversa mista de
      // negócio+papo pessoal), a IA continuava disparando resposta
      // automática pra cada mensagem nova do contato — cruzando com a
      // resposta do operador na mesma janela de segundos. O cliente via as
      // duas "vozes" ao mesmo tempo (uma resposta de "canal oficial de
      // atendimento" logo ao lado de "kkkk vamos sin" do operador),
      // quebrando a ilusão de atendimento humano contínuo — reproduzido
      // tanto num teste quanto observado numa conversa real. Se o operador
      // mandou uma mensagem manual pra este número nos últimos minutos, a
      // IA cede a vez nesta rodada — nenhuma resposta automática enquanto o
      // operador estiver visivelmente engajado. Reaproveita o histórico já
      // carregado, sem tabela nova: sentBy='operator' só existe pra
      // mensagens digitadas de verdade no painel (nunca resposta da IA nem
      // disparo de campanha, ver StoredMessage.sentBy).
      // TASK-0181 (parte 2) — achado real do dono do produto (01/09/2026):
      // numa troca rápida em que o operador responde manualmente várias
      // vezes seguidas, cada resposta dele RENOVA os 5min acima — a IA nunca
      // recupera a vez sozinha, e não havia nenhum jeito de liberar isso na
      // hora (só esperar o contato ficar quieto por 5min inteiros). Se o
      // operador pediu explicitamente "devolver a IA agora" (menu ⋮ da
      // conversa) DEPOIS da própria última mensagem manual dele, a pausa é
      // ignorada nesta rodada — uma nova mensagem manual dele depois disso
      // volta a pausar normalmente (o release não desativa o gate pra sempre).
      if (isOperatorActivelyEngaged(conversation)) return;
      // Modo "somente anúncios" (pedido real, 14/08/2026): quando o
      // proprietário conecta um número pessoal além do número dedicado do
      // agente (pra não perder mensagem enquanto valida confiança no
      // agente sozinho), essa chave restringe a resposta automática a
      // contatos identificados como vindos de anúncio (ctwa_clid real OU
      // texto batendo com um gatilho configurado, ver
      // shouldBlockForAdsOnlyMode) — nunca contatos pessoais. Mensagem já
      // foi gravada acima (recordIncomingMessage, antes de chegar aqui) —
      // só a resposta automática fica em silêncio, nunca perde o dado.
      //
      // attachCatalogClickIfMatched roda sempre (mesmo fora do modo
      // somente-anúncios) — liga a conversa a um clique real do catálogo
      // quando reconhece o código de emojis na mensagem, independente do
      // gate de ads_only abaixo (ver comentário na própria função).
      await attachCatalogClickIfMatched(tenantId, phone, text);
      if (await shouldBlockForAdsOnlyMode(tenantId, phone, text)) return;
      // A named, explicit appointment request can go straight to the reception
      // queue. Other messages still pass through the existing leads-only model.
      if (reception && isExplicitReceptionAppointment(text)) {
        const anchor = await getReceptionMessageAnchor(tenantId, reception.id, messageId);
        const originalTime = anchor ? Date.parse(anchor.created_at) : NaN;
        const lastOperator = reception.conversation.messages[0];
        if (lastOperator && Date.parse(lastOperator.timestamp) >= originalTime) return;
        const ageMs = Date.now() - originalTime;
        const handoff = await logEscalation(tenantId, phone, contactName,
          'Recepção: pedido explícito de consulta ou avaliação de fisioterapia, aguardando equipe.',
          undefined, 'general', { sourceKey: `reception-appointment:${phone}` });
        emitAiReplyStatus(tenantId, phone, 'awaiting_human');
        // Never send a new acknowledgement on an old or unknown event from the provider.
        if (handoff.occurrenceCount === 1 && ageMs >= 0 && ageMs <= 10 * 60_000) {
          try {
            await sendBubbles(channel, phone, ['Recebi seu pedido de agendamento e encaminhei para a recepção. A equipe continua o atendimento por aqui.'],
              async (reply, outgoingId) => {
                await persistOutgoingMessage(tenantId, phone, { type: 'text', text: reply, timestamp: new Date().toISOString() },
                  'ai', undefined, undefined, outgoingId);
              }, messageId, 'abertura', 0, undefined, beforeAutomaticSend);
          } catch (error) {
            if (!(error instanceof AutoReplyInterruptedError)) {
              console.warn('⚠️ [Recepção] confirmação não concluída; pedido mantido na fila', { tenantId });
            }
          }
        }
        return;
      }
      const runtimeKnowledgeBase = await getRuntimeKnowledgeBase(tenantId);
      const kb = runtimeKnowledgeBase.knowledgeBase;
      logStructured({
        tenantId,
        area: 'knowledgeBase',
        op: 'loadWebhookRuntimeSource',
        outcome: runtimeKnowledgeBase.source === 'unavailable' ? 'error' : 'success',
        detail: runtimeKnowledgeBase.fallbackReason
          ? `source=${runtimeKnowledgeBase.source};reason=${runtimeKnowledgeBase.fallbackReason}`
          : `source=${runtimeKnowledgeBase.source}`,
      });
      const kbContext = formatKnowledgeBaseForPrompt(kb);
      const segment = await getTenantSegment(tenantId);
      // Achado real em produção (Gladys, tenant Monique, 30/08/2026): cortar
      // por CONTAGEM (`slice(0, -historyExclude)`) supõe que nada mais foi
      // gravado desde que este lote de mensagens picotadas foi bufferizado.
      // runExclusive (perPhoneQueue.ts) serializa os ciclos por telefone,
      // mas um ciclo pode ficar PRESO na fila enquanto o cliente manda MAIS
      // mensagens — já gravadas na hora (recordIncomingMessage roda ANTES
      // de qualquer buffer/fila, ver linha ~488), independente da fila.
      // Quando isso acontece, o corte por contagem pega o lote errado:
      // inclui a própria mensagem deste ciclo (duplicada com `text`, que já
      // recebe o mesmo conteúdo) e perde mensagens novas reais. Corta por
      // IDENTIDADE (tudo antes do ID da primeira mensagem deste lote) — que
      // permanece correto mesmo com mensagens novas chegando enquanto o
      // ciclo espera a vez. Cai pro corte antigo por contagem só quando
      // firstMessageId não foi informado ou não é encontrado no histórico
      // (ex.: recuperação de um buffer persistido de antes desta correção).
      // The buffered message anchors the context even when new messages arrive while queued.
      const shortHistory = reception ? await getReceptionHistoryBefore(tenantId, reception.id, firstMessageId) : null;
      if (reception && shortHistory === null) conversation = await getConversation(tenantId, phone);
      const allMessages = conversation?.messages;
      const cutoffIndex = firstMessageId && allMessages ? allMessages.findIndex((m) => m.id === firstMessageId) : -1;
      const history = shortHistory ?? (!allMessages ? undefined : cutoffIndex !== -1 ? allMessages.slice(0, cutoffIndex) : allMessages.slice(0, -historyExclude));
      // Sinaliza pro painel (SSE) que a IA começou a processar a última
      // mensagem — ver emitAiReplyStatus em conversationEvents.ts. Emitido só
      // depois de todos os gates de silêncio acima (agente pausado, lead
      // bloqueado, modo só-anúncios): a partir daqui alguma saída SEMPRE
      // acontece (mensagem enviada ou escalonamento), então todo caminho do
      // try/catch abaixo precisa terminar com 'sent' ou 'failed'.
      emitAiReplyStatus(tenantId, phone, 'generating');
      // TASK-0432 — marca que uma geração pro MESMO telefone está em
      // andamento (server/services/generatingLock.ts): o buffer de texto
      // (e o de áudio) adiam seu próprio flush enquanto isso for true, em
      // vez de disparar por conta própria e virar um 2º ciclo independente
      // e redundante. Desmarcado no finally, cobrindo todo caminho de saída
      // (sucesso, escalonamento, erro).
      markGenerating(tenantId, phone);
      try {
        // Ativa "digitando..." já durante a chamada ao Gemini (a espera mais
        // longa), não só na hora de enviar as bolhas.
        if (isEvolution) {
          await showEvolutionTyping(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey);
        } else if (isInstagram) {
          await showInstagramTyping(resolvedTenant.instagramAccountId, resolvedTenant.instagramAccessToken, phone);
        } else {
          await markAsReadAndShowTyping(phoneNumberId, token, messageId);
        }
        // Ferramenta de envio de foto/vídeo (Epic 4.5.2) — suporta Meta e
        // Evolution. Instagram (Fase 1) ainda não — mediaConfig sem
        // phoneNumberId/accessToken pro provider 'meta' faz hasMediaSendConfig
        // (autoReply.ts) devolver false, desligando a ferramenta de mídia pra
        // esse canal até a Fase 2, sem precisar de um branch dedicado aqui.
        // supabaseUrl/supabaseKey só são usados pra buscar o binário do vídeo
        // de exemplo no Storage na hora de enviar (a foto já vem inline na
        // Base de Conhecimento, não precisa disso).
        const mediaConfig = isEvolution
          ? { provider: 'evolution' as const, evolutionInstanceName: resolvedTenant.evolutionInstanceName, evolutionApiUrl: resolvedTenant.evolutionApiUrl, evolutionApiKey: resolvedTenant.evolutionApiKey, supabaseUrl, supabaseKey }
          : isInstagram
          ? { provider: 'instagram' as const, supabaseUrl, supabaseKey }
          : { provider: 'meta' as const, phoneNumberId, accessToken: token, supabaseUrl, supabaseKey };

        // Pedido real (Clic Piscinas, 14/08/2026): em vez da pergunta de
        // triagem padrão da IA logo de cara, mandar primeiro um bloco fixo
        // (texto/imagem/vídeo, definido na Base de Conhecimento) na 1ª
        // mensagem de uma conversa NOVA — a negociação com a IA só começa a
        // partir da PRÓXIMA mensagem do cliente. `history` vazio é o único
        // sinal estrutural de "1ª mensagem de verdade" (a mensagem que
        // acabou de chegar já foi excluída dela, ver historyExclude no
        // início da função). Tenant sem nada configurado em
        // firstContactMessage mantém o comportamento de sempre.
        if (history?.length === 0 && hasFirstContactMessage(kb)) {
          await sendFirstContactMessage(tenantId, phone, kb!, mediaConfig, beforeAutomaticSend);
          emitAiReplyStatus(tenantId, phone, 'template_sent');
          return;
        }

        // Issue #97 — orientação que um operador deixou num escalonamento,
        // ainda não usada numa resposta real (ex: foi deixada fora da
        // janela de 24h, esperando o cliente escrever de novo pra reabrir a
        // janela — ver operatorFollowUpService.ts). Esta é a mensagem que
        // reabre.
        const pendingGuidance = await getPendingOperatorGuidance(tenantId, phone);
        const isCampaignEntry = Boolean(conversation?.adHeadline || conversation?.adGreetingMatchedAt);
        // TASK-0416 — ver StoredConversation.specialistInvokedAt: history
        // vazio não basta pra saber se é a 1ª vez que o especialista roda
        // (Mensagem de Primeiro Contato fixa/operador podem ter escrito
        // antes sem nunca chamar o especialista).
        const specialistInvokedBefore = !!conversation?.specialistInvokedAt;
        let result = await generateAutoReplyForText(tenantId, getAi!(), text, contactName, kbContext, history, phone, reception ? undefined : calendarConfig, segment, reception ? undefined : mediaConfig, messageId, conversation?.adHeadline, pendingGuidance?.operatorReply, groqApiKey, historyExclude, isCampaignEntry, specialistInvokedBefore);
        await markSpecialistInvoked(tenantId, phone);

        // TASK-0418 (achado real, ver messageBuffer.ts/takePendingBufferTexts):
        // a cliente pode ter mandado mais mensagens ENQUANTO esta resposta
        // era gerada (Gemini + digitação simulada, alguns segundos), fora da
        // janela de silêncio do buffer que já tinha disparado esta rodada —
        // um buffer novo e independente pra elas já existiria agora. Absorve
        // esse texto e regenera incluindo tudo, em vez de mandar uma
        // pergunta que a cliente já respondeu enquanto esperava (a regra de
        // anti-repetição não ajuda aqui: o rascunho original nunca chegou a
        // ver essa mensagem nova). Só uma rodada de absorção — uma 3ª
        // mensagem chegando durante esta 2ª geração fica pra próxima rodada.
        if (result) {
          const pendingExtra = takePendingBufferTexts(tenantId, phone);
          if (pendingExtra?.texts.length) {
            console.warn(`🔁 [Resposta Automática] tenant=${tenantId} absorveu mensagem nova de ${phone} chegada durante a geração — regenerando com o texto completo.`);
            if (messageId) await updateAgentTurnTraceOutcome({ tenantId, messageId, finalSendStatus: 'superseded' }).catch(() => {});
            text = [text, ...pendingExtra.texts].join('\n');
            messageId = pendingExtra.lastMessageId;
            historyExclude += pendingExtra.texts.length;
            result = await generateAutoReplyForText(tenantId, getAi!(), text, contactName, kbContext, history, phone, reception ? undefined : calendarConfig, segment, reception ? undefined : mediaConfig, messageId, conversation?.adHeadline, pendingGuidance?.operatorReply, groqApiKey, historyExclude, isCampaignEntry, specialistInvokedBefore);
            await markSpecialistInvoked(tenantId, phone);
          }
        }
        await beforeAutomaticSend();
        if (!result) {
          // Achado real em produção (issue #82, item 4; revisado depois de
          // uma auditoria de conversas reais): mesmo com retry
          // (autoReply.ts), o Gemini pode ficar indisponível por mais tempo.
          // Chegou a mandar uma mensagem de espera genérica ("tivemos uma
          // instabilidade...") — mas isso soa como bug pro cliente real, sem
          // agregar nada que o operador não vá dizer melhor ao assumir a
          // conversa. Escala silenciosamente: o operador vê no painel e
          // conduz a próxima resposta do zero, sem a IA ter dito nada antes.
          await logEscalation(tenantId, phone, contactName, 'IA não conseguiu gerar resposta automática (falhou mesmo com retry)', text, 'general', { sourceKey: generationFailureEscalationSourceKey(phone) });
          emitAiReplyStatus(tenantId, phone, 'escalated');
          emitAiReplyStatus(tenantId, phone, 'awaiting_human');
          await notifyHumanIfNew();
          return;
        }

        // TASK-0428 (achado real, tenant Monique, "Ninfa Oviedo"): a
        // checagem de "operador ativo" no início desta função usou um
        // snapshot da conversa capturado ANTES da geração acima (Gemini +
        // digitação simulada, alguns segundos) — se o operador respondeu
        // manualmente NESSE meio-tempo, esta resposta já nasceu stale e sai
        // por cima do que ele acabou de dizer ao vivo. Reconsulta a
        // conversa (snapshot fresco) e reaplica a mesma regra antes de
        // seguir pro envio — mesmo espírito silencioso do gate original
        // (nenhuma escalação, só cede a vez); revalidado acima.

        // TASK-0411 (pedido real — tenant que usa o mesmo número de
        // WhatsApp pessoal e profissional): a IA decidiu deliberadamente,
        // seguindo uma instrução explícita nas Regras de negócio do
        // tenant, não responder esta mensagem por ela estar fora do
        // escopo definido (ex: assunto claramente pessoal). Diferente do
        // `!result` acima (falha real), isso nunca escala nem é
        // registrado como "IA não conseguiu responder" — nenhuma mensagem
        // é enviada, nenhum alerta de falha é criado, e a conversa segue
        // sem nenhum rastro além do log informativo já emitido em
        // autoReply.ts.
        if (result.outOfScope) {
          emitAiReplyStatus(tenantId, phone, 'skipped_out_of_scope');
          return;
        }
        // TASK-0453 — contrapartida do adiamento feito lá em cima (ramo
        // msg.type === 'text'): pra tenant leadsOnly, só agora (depois que
        // o outOfScope acima confirmou que a mensagem É de verdade do
        // negócio) os gatilhos de pagamento/assédio rodam de fato, em cima
        // do mesmo texto desta rodada (já com qualquer complemento de
        // rajada absorvido acima). Pra tenant não-leadsOnly, esses
        // gatilhos já rodaram antes, imediatamente — não repete aqui.
        if (await isLeadsOnlyMode(tenantId)) {
          if (isPaymentRelated(text)) {
            await logEscalation(tenantId, phone, contactName, 'Mensagem sobre pagamento/transferência — nunca confirmar automaticamente, requer verificação humana', text);
          }
          if (looksLikeHarassment(text)) {
            await logEscalation(tenantId, phone, contactName, '🚫 Mensagem de conteúdo pessoal/romântico dirigido à assistente — possível assédio, considere bloquear a IA pra este contato (menu ⋮ na conversa)', text);
          }
        }
        emitAiReplyStatus(tenantId, phone, 'drafted');

        // Política de reclamações: a IA apenas identifica e encaminha. Não há
        // texto automático de "resolução" nem continuidade até o envio, pois
        // uma resposta imprecisa pode agravar o caso e comprometer a apuração
        // humana. A chave da mensagem torna a reentrega do webhook idempotente.
        if (result.agent === 'reclamacao') {
          await logEscalation(
            tenantId,
            phone,
            contactName,
            'Cliente com reclamação — atendimento humano obrigatório; nenhuma resposta automática foi enviada',
            text,
            'general',
            {
              sourceKey: `complaint:${messageId}`,
              priority: 'high',
              dueAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
            },
          );
          console.warn(`⚠️ [Reclamação] tenant=${tenantId} caso ${messageId} escalado para humano sem resposta automática.`);
          emitAiReplyStatus(tenantId, phone, 'escalated');
          emitAiReplyStatus(tenantId, phone, 'awaiting_human');
          return;
        }

        const safety = await reviewAutoReplyBeforeSend({
          customerMessage: text,
          draftBubbles: result.bubbles,
          history,
          knowledgeContext: kbContext,
          isBookingFlow: result.agent === 'agendamento',
          needsHumanConfirmation: result.needsHumanConfirmation,
          plannedCalendarActions: result.deferredCalendarActions?.map((action) => action.summary),
          contactName: isPlausiblePersonalName(contactName) ? contactName : undefined,
        }, { ai: getAi!(), groqApiKey });
        if (!safety.approved) {
          const blockedDraft = result.bubbles.join(' / ').slice(0, 900);
          await logEscalation(
            tenantId,
            phone,
            contactName,
            `Revisor pré-envio bloqueou a resposta automática (${safety.source}, risco ${safety.severity}): ${safety.reason} Rascunho bloqueado: ${blockedDraft}`,
            text,
            'general',
            { sourceKey: reviewerEscalationSourceKey(phone), priority: 'high', blockedDraft }
          );
          console.warn(`🛡️ [Revisor pré-envio] tenant=${tenantId} bloqueou resposta para ${phone}: ${safety.reason}`);
          emitAiReplyStatus(tenantId, phone, 'safety_blocked');
          emitAiReplyStatus(tenantId, phone, 'escalated');
          emitAiReplyStatus(tenantId, phone, 'awaiting_human');
          if (messageId) {
            await updateAgentTurnTraceOutcome({ tenantId, messageId, reviewStatus: 'blocked', finalSendStatus: 'not_sent_blocked' }).catch((err) =>
              console.warn(`⚠️  [Trace] tenant=${tenantId} falha não bloqueante ao atualizar status de entrega do trace:`, (err as Error).message)
            );
          }
          return;
        }
        // TASK-0441 (matriz de decisão de intenção de pagamento aprovada
        // pelo dono do negócio): comprovante mencionado é aprovado com um
        // reconhecimento automático (correctedBubbles), mas ainda precisa
        // de conferência humana antes de qualquer confirmação real de
        // pagamento/turno — escala em paralelo, sem bloquear o envio do
        // reconhecimento (mesmo padrão já usado abaixo pra
        // needsHumanConfirmation de agendamento).
        if (safety.stillRequiresHumanReview) {
          await logEscalation(
            tenantId,
            phone,
            contactName,
            `Cliente mencionou comprovante de pagamento — reconhecimento automático já enviado, aguardando verificação humana antes de confirmar pagamento/turno. ${safety.reason}`,
            text,
            'payment_proof',
            { sourceKey: reviewerEscalationSourceKey(phone), priority: 'high' },
          );
          emitAiReplyStatus(tenantId, phone, 'awaiting_human');
        }
        // TASK-0297: quando o revisor corrige em vez de só aprovar/bloquear
        // (hoje só remove uma bolha isolada de empurrão de agenda depois de
        // pergunta informativa), envia a versão corrigida — nunca o
        // rascunho original nesse caso.
        const bubblesToSend = safety.correctedBubbles ?? result.bubbles;
        await beforeAutomaticSend();
        const calendarExecution = await executeApprovedCalendarActions(
          tenantId,
          phone,
          calendarConfig,
          result.deferredCalendarActions,
          contactName,
          messageId,
        );
        if (calendarExecution.hadError) {
          const reason = calendarExecution.summaries.join(' ');
          await logEscalation(tenantId, phone, contactName, `Ação de agenda aprovada pelo revisor, mas não foi concluída antes do envio: ${reason}`, text, 'general', { sourceKey: bookingConfirmationEscalationSourceKey(phone) });
          console.warn(`⚠️ [Agenda pós-revisão] tenant=${tenantId} nenhuma resposta foi enviada porque a ação aprovada falhou: ${reason}`);
          emitAiReplyStatus(tenantId, phone, 'delivery_failed');
          emitAiReplyStatus(tenantId, phone, 'awaiting_human');
          if (messageId) {
            await updateAgentTurnTraceOutcome({
              tenantId,
              messageId,
              reviewStatus: safety.correctedBubbles ? 'approved_with_correction' : 'approved',
              finalSendStatus: 'not_sent_calendar_error',
            }).catch((err) => console.warn(`⚠️  [Trace] tenant=${tenantId} falha não bloqueante ao atualizar status de entrega do trace:`, (err as Error).message));
          }
          return;
        }
        if (result.agent === 'agendamento' && result.needsHumanConfirmation) {
          await logEscalation(tenantId, phone, contactName, 'Cliente tentando fechar agendamento — precisa de confirmação/atenção humana (dados insuficientes, agenda não conectada, ou falha ao agir na agenda real)', text, 'general', { sourceKey: bookingConfirmationEscalationSourceKey(phone) });
          emitAiReplyStatus(tenantId, phone, 'awaiting_human');
        }
        // TASK-0241: a foto/vídeo (quando runMidiaTool decidiu mandar uma)
        // só é enviada de verdade agora, DEPOIS do revisor pré-envio já ter
        // aprovado o texto — nunca antes. Achado real de produção: antes
        // desta correção, a mídia saía imediatamente durante a geração do
        // rascunho, então um bloqueio do revisor (por qualquer motivo,
        // mesmo sem relação com a mídia) deixava o cliente com uma foto/
        // vídeo solto, sem nenhum texto explicando ou respondendo o que ele
        // realmente perguntou.
        const sentMessageIds: string[] = [];
        let mediaMayHaveBeenSent = false;
        try {
          await beforeAutomaticSend();
          if (result.deferredMediaAction) {
            mediaMayHaveBeenSent = true; // conservador: uma falha de gravação pode ocorrer após entrega real
            const mediaExecution = await executeApprovedMediaAction(tenantId, phone, mediaConfig, result.deferredMediaAction, beforeAutomaticSend);
            if (!mediaExecution.sent) {
              throw new Error(mediaExecution.error || 'Falha ao enviar mídia aprovada');
            }
          }
          // TASK-0444: ids gerados aqui (em vez de deixar persistOutgoingMessage
          // gerar o dela mesma) só pra poder correlacionar, no trace do agente,
          // quais mensagens de saída de verdade vieram desta decisão — nunca
          // usados pra nenhuma outra lógica de envio.
          await sendBubbles(channel, phone, bubblesToSend, async (bubbleText, providerId) => {
            const outgoingId = providerId || `wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            await persistOutgoingMessage(tenantId, phone, { type: 'text', text: bubbleText, timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) }, 'ai', undefined, undefined, outgoingId);
            sentMessageIds.push(outgoingId);
            console.log(`🤖 [Resposta Automática] tenant=${tenantId} Enviado pra ${phone}: ${redactMessageForLog(bubbleText)} (agente: ${result.agent})`);
          }, messageId, result.phase, result.routerElapsedMs, result.quickReplyOptions, beforeAutomaticSend);
        } catch (sendError: any) {
          if (sendError instanceof AutoReplyInterruptedError) {
            if (calendarExecution.action) {
              const detail = sendError.sentBubbles || mediaMayHaveBeenSent
                ? 'Entrega parcial: ações de agenda preservadas para revisão do operador.'
                : await compensateApprovedCalendarExecution(tenantId, phone, calendarExecution);
              await logEscalation(tenantId, phone, contactName, `Resposta interrompida por intervenção/pausa após ação de agenda. ${detail}`, text);
            }
            if (messageId) await updateAgentTurnTraceOutcome({ tenantId, messageId, finalSendStatus: 'interrupted', outputMessageIds: sentMessageIds });
            emitAiReplyStatus(tenantId, phone, 'skipped_operator_active');
            return;
          }
          let compensation = 'Não foi possível iniciar a compensação automática.';
          try {
            compensation = mayHaveDelivered(sendError) || mediaMayHaveBeenSent
              ? 'Entrega parcial ou incerta: agenda preservada para revisão humana.'
              : await compensateApprovedCalendarExecution(tenantId, phone, calendarExecution);
          } catch (compensationError: any) {
            compensation = `A compensação automática falhou: ${compensationError instanceof Error ? compensationError.message : String(compensationError)}`;
          }
          await logEscalation(tenantId, phone, contactName, `Falha ao enviar resposta após ação de agenda aprovada: ${sendError instanceof Error ? sendError.message : String(sendError)}. ${compensation}`, text);
          console.warn(`⚠️ [Agenda pós-envio] tenant=${tenantId} ${compensation}`);
          emitAiReplyStatus(tenantId, phone, 'delivery_failed');
          emitAiReplyStatus(tenantId, phone, 'awaiting_human');
          if (messageId) {
            await updateAgentTurnTraceOutcome({
              tenantId,
              messageId,
              reviewStatus: safety.correctedBubbles ? 'approved_with_correction' : 'approved',
              finalSendStatus: 'send_failed',
              outputMessageIds: sentMessageIds,
            }).catch((err) => console.warn(`⚠️  [Trace] tenant=${tenantId} falha não bloqueante ao atualizar status de entrega do trace:`, (err as Error).message));
          }
          return;
        }
        if (messageId) {
          await updateAgentTurnTraceOutcome({
            tenantId,
            messageId,
            reviewStatus: safety.correctedBubbles ? 'approved_with_correction' : 'approved',
            finalSendStatus: 'sent',
            outputMessageIds: sentMessageIds,
          }).catch((err) => console.warn(`⚠️  [Trace] tenant=${tenantId} falha não bloqueante ao atualizar status de entrega do trace:`, (err as Error).message));
        }
        if (pendingGuidance) {
          await markOperatorGuidanceConsumed(tenantId, pendingGuidance.id);
          console.log(`🤝 [Retomada guiada] tenant=${tenantId} usou a orientação do operador pra responder ${phone} (fora da janela original, cliente reabriu agora).`);
        }
        // Achado real em produção: sem isso, uma alucinação de agenda sem
        // nenhuma ferramenta pra sustentar o horário citado (autoReply.ts,
        // stopAutoReply) mandava o MESMO fallback genérico de novo a cada
        // nova mensagem do cliente, em vez de mandar uma vez, escalar, e
        // esperar um humano — chegou a se repetir 6x idêntico na mesma
        // conversa. Reaproveita o mesmo bloqueio manual de "lead não
        // qualificado" (menu ⋮ do painel) — mecanicamente é o mesmo efeito
        // (para a resposta automática só pra este número, resto do tenant
        // continua normal), só a origem do bloqueio que agora também pode
        // ser automática.
        if (result.stopAutoReply) {
          await updateConversationState(tenantId, phone, { aiBlocked: true });
          console.warn(`🛑 [Resposta Automática] tenant=${tenantId} IA bloqueada automaticamente pra ${phone} depois de uma alucinação de agenda sem ferramenta pra sustentar — aguardando atendimento humano.`);
        }
        // A cliente disse o próprio nome na conversa (não veio do perfil do
        // WhatsApp) — grava agora pra virar contactName em todo turno
        // seguinte, sem depender da janela de histórico recente (ver
        // conversationStore.setConversationNameIfMissing).
        if (result.capturedClientName) {
          await setConversationNameIfMissing(tenantId, phone, result.capturedClientName);
        }
        // TASK-0185 (parte 2) — serviço de interesse real, classificado pelo
        // especialista a partir do que a cliente disse (nunca inventado);
        // sempre sobrescreve com o mais recente, ver updateConversationInterest.
        if (result.interestedService) {
          await updateConversationInterest(tenantId, phone, result.interestedService);
        }
        // Acompanhamento de funil (pedido real, 15/08/2026 — auditoria de
        // conversas reais mostrou lead esfriando sem ninguém perceber, ver
        // server/services/pendingFollowUpJob.ts). "owner_review" vence no
        // fim do dia útil (horário de fechamento cadastrado, ou 20h se o
        // tenant não configurou); "customer_reply" vence em ~2h30 — nenhum
        // dos dois reabre contato sozinho, só escala pro operador via
        // Escalonamentos se ninguém resolver antes.
        if (result.pendingOwnerReview) {
          await markPendingFollowUp(tenantId, phone, contactName, 'owner_review', result.pendingOwnerReview, await endOfBusinessDayIso(tenantId));
        }
        if (result.awaitingCustomerChoice) {
          // TASK-0399: mesma preferência (customer_notification_preferences.funnelAutoFollowUp,
          // migration 0089) que pendingFollowUpJob.ts usa pra recalcular o
          // prazo depois de tentar reengajar — se divergissem, o prazo
          // inicial e o "segunda chance" ficariam incoerentes assim que um
          // tenant customizasse o valor. Default reproduz os 2.5h fixos de
          // antes desta tarefa.
          const { funnelAutoFollowUp } = await getTenantCustomerNotificationPreferences(tenantId).catch(() => DEFAULT_CUSTOMER_NOTIFICATION_PREFERENCES);
          await markPendingFollowUp(tenantId, phone, contactName, 'customer_reply', result.awaitingCustomerChoice, new Date(Date.now() + funnelAutoFollowUpDelayMs(funnelAutoFollowUp)).toISOString());
        }
        // TASK-0185 — backup em Google Sheets (fire-and-forget, nunca atrasa
        // nem derruba o envio real acima). "Agendou?" consulta o agendamento
        // ativo de verdade (appointmentStore), nunca assume a partir da
        // resposta da IA; "Interesse" prioriza o serviço real captado nesta
        // rodada (result.interestedService), cai pro último já sabido
        // (conversation.interest) e só por último pro anúncio que originou o
        // lead (adHeadline) — nunca um dado inventado.
        const appointmentForSheet = await getAppointmentForPhone(tenantId, phone).catch(() => undefined);
        queueLeadSheetSync(tenantId, calendarConfig, {
          phone,
          name: contactName,
          firstContactIso: (reception ? reception.firstMessage : conversation?.messages?.[0])?.timestamp || new Date().toISOString(),
          interest: result.interestedService || conversation?.interest || conversation?.adHeadline,
          scheduled: !!appointmentForSheet,
        });
        emitAiReplyStatus(tenantId, phone, 'sent');
      } catch (err: any) {
        if (err instanceof AutoReplyInterruptedError) {
          emitAiReplyStatus(tenantId, phone, 'skipped_operator_active');
          if (messageId) await updateAgentTurnTraceOutcome({ tenantId, messageId, finalSendStatus: 'interrupted' });
          if (!err.sentBubbles && (err.reason === 'paused' || err.reason === 'blocked')) await notifyHumanIfNew();
          return;
        }
        emitAiReplyStatus(tenantId, phone, 'delivery_failed');
        if (isGeoRestrictedError(err)) {
          await markGeoRestricted(tenantId, phone, err.message);
          await logEscalation(tenantId, phone, contactName, 'Envio bloqueado por restrição geográfica — precisa de atendimento manual', text);
        } else {
          await logEscalation(tenantId, phone, contactName, `Falha ao responder automaticamente: ${err.message}`, text);
        }
        console.warn('❌ [Resposta Automática] Falhou:', err.message);
      } finally {
        unmarkGenerating(tenantId, phone);
      }
    });
  };

  // Agrupa mensagens de texto picotadas (2-3 seguidas do mesmo número) antes
  // de disparar a resposta — espera ~6s de silêncio, evitando responder cada
  // fragmento separadamente (denunciaria automação na hora).
  const handleIncomingText = (phone: string, contactName: string | undefined, text: string, messageId: string, resolvedTenant: ResolvedTenant) => {
    bufferIncomingText(phone, contactName, text, messageId, resolvedTenant, (combinedText, bufferedContactName, lastMessageId, messageCount, bufferedTenant, firstMessageId) =>
      runWithTenantDbContext(
        { tenantId: bufferedTenant.tenantId, source: 'webhook' },
        () => triggerAutoReply(phone, bufferedContactName, combinedText, lastMessageId, messageCount, bufferedTenant, firstMessageId)
      )
    );
  };

  // Recupera buffers de rajada presos por um restart de deploy no meio da
  // janela de 6s de silêncio — sem isso, a mensagem ficava perdida pra
  // sempre (achado real, 15/08/2026). Uma vez só no boot do router, o
  // próprio sweeper se reagenda periodicamente por dentro.
  startBufferRecoverySweeper((phone) => (combinedText, bufferedContactName, lastMessageId, messageCount, bufferedTenant, firstMessageId) =>
    runWithTenantDbContext(
      { tenantId: bufferedTenant.tenantId, source: 'job' },
      () => triggerAutoReply(phone, bufferedContactName, combinedText, lastMessageId, messageCount, bufferedTenant, firstMessageId)
    )
  );

  // Extrai as mensagens em um formato comum, resolve de qual tenant é cada
  // uma (Bloco 2.B — por phone_number_id, com fallback pro tenant legado +
  // credencial compartilhada se o número não estiver cadastrado ainda),
  // enfileira áudio pra transcrição (idempotente por message_id) e ignora o
  // resto (texto/imagem por ora — ver Epic 1.3 pra resposta automática).
  // Compartilhado entre os handlers de Meta/Evolution direto e o handler
  // dedicado do Evo Hub.
  const enqueueAudioMessages = async (parsedMessages: ParsedIncomingMessage[]) => {
    let enqueued = 0;
    const receivedAt = new Date().toISOString();
    for (const originalMsg of parsedMessages) {
      let msg = originalMsg;
      const messageTimestamp = msg.timestamp || receivedAt;
      // Escopado por canal/instância (ver comentário em dedupeKeyFor) — o
      // messageId cru da Evolution API não é garantido único entre
      // instâncias/tenants diferentes, só a Meta Cloud API garante isso.
      const dedupeKey = dedupeKeyFor(msg);
      if (!(await markProcessedIfNew(dedupeKey))) {
        console.log(`↩️  [Webhook ${msg.provider}] Mensagem ${msg.messageId} já processada, ignorando reentrega.`);
        continue;
      }

      // Tudo daqui pra baixo precisa de try/catch: markProcessedIfNew já
      // marcou essa mensagem como "vista" — se algo falhar sem desfazer
      // isso, a mensagem do lead some pra sempre (a reentrega da Meta, que
      // existe exatamente pra cobrir falha transitória, cai no `continue`
      // acima na próxima tentativa e nunca é gravada). Achado numa auditoria
      // pós-lançamento; corrigido pra sempre desmarcar em caso de erro real,
      // permitindo a reentrega tentar de novo.
      try {
        // Epic 4.6 — mensagem da Evolution API (Porta A) resolve o tenant
        // pela instância, não pelo phone_number_id (conceito que só existe
        // na Meta Cloud API/Porta B). Instagram DM (Fase 1, 15/08/2026) —
        // terceiro canal, resolve pela conta Instagram que recebeu a
        // mensagem, sem fallback nenhum (ver resolveTenantByInstagramAccountId).
        const resolvedTenant = msg.provider === 'evolution'
          ? await resolveTenantByEvolutionInstance(msg.instanceName, { evolutionApiUrl, evolutionApiKey, evolutionInstanceName })
          : msg.provider === 'instagram'
          ? await resolveTenantByInstagramAccountId(msg.instagramAccountId)
          : await resolveTenantByPhoneNumberId(msg.phoneNumberId, { metaAccessToken, metaPhoneNumberId });
        if (resolvedTenant.unknownChannel) {
          // O evento Evolution fica sem dedupe persistente durante a virada, permitindo replay se houver rollback.
          if (msg.provider === 'evolution') await unmarkProcessed(dedupeKey);
          // Canal não identificado (Bloco 2.B, revisão de segurança 06/08/2026):
          // nunca gravar em tenant nenhum quando não dá pra provar de quem é a
          // mensagem — evita repetir o vazamento cross-tenant que existia
          // quando isso caía silenciosamente no tenant legado.
          console.warn(`⚠️  [Webhook ${msg.provider}] Mensagem ${msg.messageId} de canal desconhecido (phone_number_id="${msg.phoneNumberId}") — descartada sem gravar em nenhum tenant.`);
          continue;
        }
        const { tenantId } = resolvedTenant;
        await runWithTenantDbContext(
          { tenantId, source: 'webhook' },
          async () => {

        if (msg.provider === 'evolution') {
          // Dedupe continua usando o ID original acima. Histórico legado fica
          // intacto; uma reentrega já salva neste tenant não cria outra bolha.
          const internalId = evolutionMessageId(resolvedTenant.evolutionInstanceName!, msg.messageId);
          const { data: legacy, error } = await getDb().from('messages').select('id')
            .eq('tenant_id', tenantId).in('id', [msg.messageId, internalId]).limit(1).maybeSingle();
          if (error) throw error;
          if (legacy) return;
          msg = { ...msg, messageId: internalId };
        }

        // Eco fromMe:true (só Evolution API — Baileys espelha TODA atividade
        // do número conectado, inclusive nosso próprio envio via API). Nunca
        // dispara resposta automática/escalonamento: ou é confirmação de
        // algo que a gente mesma já mandou e já gravou (descarta), ou foi
        // mandado direto do celular fora do painel — nesse caso vira
        // mensagem nova (sentBy='operator'), senão ficaria invisível tanto
        // pro operador quanto pro contexto futuro do agente (achado real).
        // Ver server/services/outboundEchoTracker.ts.
        if (msg.fromMe) {
          if (msg.type === 'text' || msg.type === 'audio' || msg.type === 'image') {
            const alreadyOurs = await consumePendingEcho(tenantId, msg.from, msg.type, msg.type === 'text' ? msg.text : undefined);
            if (!alreadyOurs) {
              const canTranscribeEcho = !guardsEvolutionReplyFreshness(tenantId) || isFreshEvolutionTimestamp(msg.timestamp);
              if (msg.type === 'text' && msg.text) {
                await persistOutgoingMessage(tenantId, msg.from, { type: 'text', text: msg.text, timestamp: messageTimestamp }, 'operator', undefined, undefined, msg.messageId);
              } else if (msg.type === 'audio' || msg.type === 'image') {
                const placeholderText = msg.type === 'audio' ? '🎤 Áudio enviado' : '📷 Imagem enviada';
                await persistOutgoingMessage(tenantId, msg.from, { type: msg.type, text: placeholderText, timestamp: messageTimestamp }, 'operator', undefined, undefined, msg.messageId);
                const isAudio = msg.type === 'audio';
                withMediaDownloadRetry(() =>
                  downloadEvolutionMedia(
                    msg.evolutionMessageKey ?? { id: msg.messageId, remoteJid: `${msg.from}@s.whatsapp.net` },
                    resolvedTenant.evolutionInstanceName,
                    resolvedTenant.evolutionApiUrl,
                    resolvedTenant.evolutionApiKey
                  )
                )
                  .then(async (downloaded) => {
                    await saveMediaImage(supabaseUrl, supabaseKey, msg.messageId, downloaded.base64, downloaded.mimeType);
                    // Achado real de produção (03/09/2026): áudio mandado
                    // DIRETO do celular (fora do painel) nunca era
                    // transcrito — só o placeholder fixo "🎤 Áudio enviado"
                    // ficava salvo pra sempre, diferente do áudio enviado
                    // pelo painel (/send-media em conversations.ts, que já
                    // transcreve) e do áudio recebido do cliente
                    // (transcriptionQueue.ts). Mesmo mecanismo dos outros
                    // dois casos, aplicado aqui.
                    if (!isAudio || !canTranscribeEcho) return;
                    try {
                      const outcome = await transcribeAudio(getAi ? getAi() : null, downloaded.base64, downloaded.mimeType, {
                        leadName: msg.contactName,
                        customInstructions: formatKnowledgeBaseForPrompt((await getRuntimeKnowledgeBase(tenantId)).knowledgeBase),
                        groqApiKey,
                      });
                      const hasNoDetectedSpeech = isRealTranscriptionSource(outcome.source) && !outcome.result.transcription?.trim();
                      await updateMessageText(tenantId, msg.from, msg.messageId, hasNoDetectedSpeech ? '[Áudio sem fala detectável]' : outcome.result.transcription);
                    } catch (transcriptionError: any) {
                      console.warn(`⚠️  [Eco de envio] Falha ao transcrever áudio mandado direto do celular (${msg.from}):`, transcriptionError?.message || transcriptionError);
                    }
                  })
                  .catch((err) => console.warn(`❌ [Eco de envio] Falha ao baixar mídia mandada direto do celular (${msg.from}):`, err.message));
              }
              console.log(`📱 [Eco de envio] tenant=${tenantId} mensagem mandada direto do celular (fora do painel) pra ${msg.from} — gravada como operador.`);
            }
          }
          return;
        }

        // TASK-0364: Evolution API não tem `ctwa_clid` (campo específico da
        // Meta Cloud API) — a atribuição de anúncio que ela carrega vem de
        // `contextInfo.externalAdReply` (ver extractEvolutionAdReferral em
        // webhookParsers.ts), quase sempre com título/sourceId mas sem
        // ctwaClid. Exigir só ctwaClid deixaria TODA atribuição de anúncio
        // via Evolution sem ser gravada — checa qualquer um dos três campos.
        if (msg.referral?.ctwaClid || msg.referral?.sourceId || msg.referral?.headline) {
          attachAdReferralIfMissing(tenantId, msg.from, { ctwaClid: msg.referral.ctwaClid, adSourceId: msg.referral.sourceId, adHeadline: msg.referral.headline }).catch((err) =>
            console.warn(`⚠️  [Webhook ${msg.provider}] Falha ao gravar atribuição de anúncio de ${msg.from}:`, err.message)
          );
        }

        // Acompanhamento de funil — o cliente respondeu de novo (qualquer
        // tipo de mensagem real, não eco), então "sumiu esperando escolher"
        // não se aplica mais. Só cancela 'customer_reply' (esperando
        // avaliação da dona do negócio é outra coisa, resolve só quando um
        // humano marcar o escalonamento como resolvido). Nunca lança —
        // rede de segurança extra, não pode travar o processamento real da
        // mensagem.
        clearPendingFollowUp(tenantId, msg.from, 'customer_reply').catch((err) =>
          console.warn(`⚠️  [Acompanhamento de funil] Falha ao cancelar pendência de ${msg.from}:`, err.message)
        );

        // TASK-0171 — só relevante se a conversa ainda nem existir (alguém
        // mandando mensagem direto pra um número de disparo antes de
        // qualquer campanha) — ver getOrCreateConversationRow.
        const inboundMetaPhoneNumberId = resolvedTenant.provider === 'meta' ? resolvedTenant.metaPhoneNumberId : undefined;
        const mediaSource = msg.provider === 'meta'
          ? {
              provider: 'meta' as const,
              ref: {
                phoneNumberId: msg.phoneNumberId,
                mediaId: msg.metaAudio?.mediaId || msg.metaImage?.mediaId || msg.metaSticker?.mediaId,
              },
            }
          : msg.provider === 'evolution'
          ? {
              provider: 'evolution' as const,
              ref: {
                instanceName: msg.instanceName,
                messageKey: msg.evolutionMessageKey ?? { id: msg.messageId, remoteJid: `${msg.from}@s.whatsapp.net` },
              },
            }
          : undefined;

        if (msg.type === 'audio') {
          await recordIncomingMessage(tenantId, msg.from, msg.contactName, { type: 'audio', text: '🎤 Transcrevendo áudio...', timestamp: messageTimestamp }, msg.messageId, undefined, inboundMetaPhoneNumberId, 'pending', mediaSource);
          await enqueueTranscriptionJob(msg, resolvedTenant);
          enqueued += 1;
        } else if (msg.type === 'text') {
          await recordIncomingMessage(tenantId, msg.from, msg.contactName, { type: 'text', text: msg.text, timestamp: messageTimestamp }, msg.provider === 'evolution' ? msg.messageId : undefined, undefined, inboundMetaPhoneNumberId);
          // TASK-0453 (achado de auditoria + pedido direto): em tenants
          // leadsOnly (TASK-0411/0412 — mesmo número de WhatsApp pessoal e
          // profissional), esses dois gatilhos de palavra-chave disparavam
          // em cima de mensagem puramente pessoal só por mencionar
          // "pago"/"transferir" (achado real: "te amo", conversa sobre
          // financiamento de carro, pedido de favor de um primo) —
          // inundando a fila de escalonamento com ruído e escondendo os
          // casos reais de cliente. Pra esses tenants, adia os dois checks
          // pra depois que a IA já classificou a mensagem como dentro/fora
          // do escopo (ver triggerAutoReply acima, perto de
          // result.outOfScope) — só roda aqui, imediatamente, pra quem NÃO
          // é leadsOnly (comportamento de sempre, número dedicado do
          // negócio).
          if (!(await isLeadsOnlyMode(tenantId))) {
            if (msg.text && isPaymentRelated(msg.text)) {
              await logEscalation(tenantId, msg.from, msg.contactName, 'Mensagem sobre pagamento/transferência — nunca confirmar automaticamente, requer verificação humana', msg.text);
            }
            if (msg.text && looksLikeHarassment(msg.text)) {
              await logEscalation(tenantId, msg.from, msg.contactName, '🚫 Mensagem de conteúdo pessoal/romântico dirigido à assistente — possível assédio, considere bloquear a IA pra este contato (menu ⋮ na conversa)', msg.text);
            }
          }
          const oldEvolutionMessage = msg.provider === 'evolution' && guardsEvolutionReplyFreshness(tenantId) && !isFreshEvolutionTimestamp(msg.timestamp);
          if (msg.text && !oldEvolutionMessage) handleIncomingText(msg.from, msg.contactName, msg.text, msg.messageId, resolvedTenant);
        } else if (msg.type === 'image') {
          // Achado real (28/08/2026): quando o cliente manda a foto já com uma
          // legenda digitada, o texto era descartado — a conversa mostrava só
          // "📷 Imagem recebida", sem a legenda de verdade. msg.caption (ver
          // webhookParsers.ts) preserva o que o cliente escreveu; a UI
          // (WhatsAppLeadsSim.tsx) já mostra esse texto como legenda abaixo da
          // foto, então só precisa chegar até aqui.
          await recordIncomingMessage(tenantId, msg.from, msg.contactName, { type: 'image', text: msg.caption || '📷 Imagem recebida', timestamp: messageTimestamp }, msg.messageId, undefined, inboundMetaPhoneNumberId, 'pending', mediaSource);

          // Uma única promise de download, reaproveitada abaixo (await duas
          // vezes na mesma promise não baixa a imagem de novo) — mantém o
          // salvamento da imagem incondicional (toda imagem recebida
          // continua salva pro painel exibir, igual antes) e ainda dá pra
          // reusar os mesmos bytes pra análise de comprovante sem duplicar o
          // download.
          const metaImage = msg.metaImage;
          const downloadPromise = metaImage
            ? withMediaDownloadRetry(() => downloadMetaMedia(metaImage.mediaId, resolvedTenant.metaAccessToken))
            : msg.evolutionImage
            ? withMediaDownloadRetry(() =>
                downloadEvolutionMedia(
                  msg.evolutionMessageKey ?? { id: msg.messageId, remoteJid: `${msg.from}@s.whatsapp.net` },
                  resolvedTenant.evolutionInstanceName,
                  resolvedTenant.evolutionApiUrl,
                  resolvedTenant.evolutionApiKey
                )
              )
            : null;
          if (downloadPromise) {
            void downloadPromise
              .then(async (downloaded) => {
                const attempts = 1;
                const stored = await saveMediaImage(supabaseUrl, supabaseKey, msg.messageId, downloaded.base64, downloaded.mimeType);
                await updateMessageMediaStatus(tenantId, msg.messageId, stored ? 'stored' : 'failed', {
                  attempts,
                  mimeType: downloaded.mimeType,
                  error: stored ? undefined : 'Upload para o armazenamento de mídia não foi concluído.',
                });
              })
              .catch(async (err) => {
                console.warn(`❌ [Imagem] Falha ao baixar ou salvar imagem de ${msg.from}:`, err.message);
                try {
                  await updateMessageMediaStatus(tenantId, msg.messageId, 'failed', { attempts: 1, error: err.message });
                } catch (statusErr: any) {
                  console.warn(`❌ [Imagem] Falha ao registrar estado failed (${msg.messageId}):`, statusErr?.message || statusErr);
                }
              });
          } else {
            void updateMessageMediaStatus(tenantId, msg.messageId, 'failed', { error: 'Evento de imagem não trouxe dados para download.' }).catch((err: any) => console.warn(`❌ [Imagem] Falha ao registrar estado failed (${msg.messageId}):`, err?.message || err));
          }

          // Etapa 8 (fluxo de verificação de pagamento) — uma imagem chegando
          // com um agendamento ativo ainda sem comprovante registrado é o
          // caso mais comum de "cliente mandou o comprovante da seña". Nunca
          // confirma nada sozinho: só marca pending_verification e escala pra
          // um operador olhar de verdade (ver server/services/appointmentStore.ts).
          //
          // Achado (pergunta real do dono do produto): antes disso o sistema
          // nunca olhava o CONTEÚDO da imagem, só o contexto (tem agendamento
          // ativo sem pagamento? então é "possível comprovante"). Agora, só
          // nesse caso específico (não em toda imagem — custo de Gemini
          // controlado), manda a mesma imagem já baixada pro Gemini analisar
          // e devolve uma dica curta ("parece um comprovante de Gs 50.000,
          // 12/08") pro operador decidir mais rápido — a decisão final
          // continua sendo sempre humana.
          const staleEvolutionImage = msg.provider === 'evolution' && guardsEvolutionReplyFreshness(tenantId) && !isFreshEvolutionTimestamp(msg.timestamp);
          if (!staleEvolutionImage) getAppointmentForPhone(tenantId, msg.from)
            .then(async (appointment) => {
              // Issue #289: 'awaiting_payment' é o estado normal de uma
              // reserva que ainda não tem evento real no Calendar,
              // esperando exatamente esta imagem chegar — não é "já tem
              // comprovante registrado" (esse continua sendo qualquer outro
              // valor de paymentStatus).
              if (!appointment || (appointment.paymentStatus && appointment.paymentStatus !== 'awaiting_payment')) return;
              let receiptHint: string | undefined;
              let analysis: Awaited<ReturnType<typeof analyzePaymentReceiptWithGemini>> = null;
              if (downloadPromise) {
                try {
                  const downloaded = await downloadPromise;
                  analysis = await analyzePaymentReceiptWithGemini(getAi?.() ?? null, downloaded.base64, downloaded.mimeType);
                  receiptHint = analysis?.hint || undefined;
                } catch (err: any) {
                  console.warn(`❌ [Imagem] Falha ao analisar possível comprovante de ${msg.from}:`, err.message);
                }
              }
              // Achado real (04/10/2026, auditoria + relato direto do dono do
              // produto: "fotos comuns estão sendo classificadas como
              // comprovante"): a análise de conteúdo acima já calculava
              // looksLikeReceipt, mas o resultado nunca era usado pra decidir
              // nada — só o texto da dica (hint) entrava, cosmético. Resultado:
              // QUALQUER foto (selfie, print qualquer, pet) chegando enquanto o
              // agendamento está aguardando pagamento virava "possível
              // comprovante", marcava pending_verification e escalava à toa.
              // Só trata como comprovante quando a análise não rodou/falhou
              // (fallback seguro de sempre — nunca perder um comprovante de
              // verdade por indisponibilidade do Gemini) OU quando ela roda e
              // diz que SIM parece comprovante; quando ela roda e diz
              // explicitamente que não, a imagem segue como mensagem normal,
              // sem tocar no status de pagamento nem abrir escalonamento.
              if (analysis && analysis.looksLikeReceipt === false) return;
              await markPaymentPendingVerification(tenantId, msg.from, msg.messageId, receiptHint);
              const hintSuffix = receiptHint ? ` IA: "${receiptHint}"` : '';
              await logEscalation(tenantId, msg.from, msg.contactName, `Possível comprovante de pagamento recebido (imagem com agendamento ativo) — precisa de verificação humana antes de confirmar o turno.${hintSuffix}`, '[imagem]', 'payment_proof');

              // A imagem e a dica da IA viram um item de revisão na Central de
              // Qualidade. A auditoria é efeito secundário: se a migration ainda
              // não estiver aplicada ou houver indisponibilidade temporária, o
              // comprovante continua escalado e o atendimento não é bloqueado.
              void createQualityReview({
                tenantId,
                kind: 'ai_suggestion',
                title: 'Possível comprovante recebido no WhatsApp',
                description: receiptHint || 'Imagem recebida com agendamento aguardando pagamento; validar manualmente antes de confirmar.',
                context: {
                  decision: 'pending',
                  source: 'payment_receipt',
                  messageId: msg.messageId,
                  requiresHumanReview: true,
                  mediaStored: Boolean(downloadPromise),
                },
                originalValue: receiptHint || null,
                createdBy: null,
              }).then((review) => recordQualityAuditEvent({
                tenantId,
                eventType: 'payment_receipt_detected',
                source: 'whatsapp_webhook',
                entityType: 'quality_review',
                entityId: review.id,
                conversationPhone: msg.from,
                payload: {
                  messageId: msg.messageId,
                  receiptHint: receiptHint || null,
                  paymentStatus: 'pending_verification',
                  requiresHumanReview: true,
                },
              })).catch((err) => console.warn(`⚠️ [Auditoria] Não foi possível registrar a revisão do comprovante ${msg.messageId}:`, err?.message || err));
            })
            .catch((err) => console.warn(`❌ [Pagamento] Falha ao processar possível comprovante de ${msg.from}:`, err.message));
        } else if (msg.type === 'sticker') {
          // Achado real (pedido direto: "ajusta pra abrir figurinhas") —
          // antes disso o sticker virava só o rótulo de texto "🏷️ Figurinha
          // recebida" (ramo do "else" abaixo), sem a mídia — o operador não
          // conseguia abrir/ver a figurinha de verdade. Grava como type:'image'
          // (o MessageType do painel só tem text/audio/image/file — não
          // existe um bloco de UI próprio pra sticker) pra reaproveitar o
          // MESMO player de imagem já usado pra foto (RealClientImage, GET
          // /api/media/:messageId), sem precisar de nenhuma mudança no
          // painel. downloadMetaMedia/downloadEvolutionMedia já são
          // genéricos por media_id/message key — funcionam pra sticker
          // (webp) exatamente como já funcionam pra foto. Deliberadamente
          // SEM a análise de comprovante de pagamento acima (isso é
          // específico de foto sendo comprovante — uma figurinha nunca é).
          await recordIncomingMessage(tenantId, msg.from, msg.contactName, { type: 'image', text: friendlyLabelForOtherType('sticker'), timestamp: messageTimestamp }, msg.messageId, undefined, inboundMetaPhoneNumberId, 'pending', mediaSource);
          const metaSticker = msg.metaSticker;
          const stickerDownloadPromise = metaSticker
            ? withMediaDownloadRetry(() => downloadMetaMedia(metaSticker.mediaId, resolvedTenant.metaAccessToken))
            : msg.evolutionSticker
            ? withMediaDownloadRetry(() =>
                downloadEvolutionMedia(
                  msg.evolutionMessageKey ?? { id: msg.messageId, remoteJid: `${msg.from}@s.whatsapp.net` },
                  resolvedTenant.evolutionInstanceName,
                  resolvedTenant.evolutionApiUrl,
                  resolvedTenant.evolutionApiKey
                )
              )
            : null;
          if (stickerDownloadPromise) {
            void stickerDownloadPromise
              .then(async (downloaded) => {
                const stored = await saveMediaImage(supabaseUrl, supabaseKey, msg.messageId, downloaded.base64, downloaded.mimeType);
                await updateMessageMediaStatus(tenantId, msg.messageId, stored ? 'stored' : 'failed', {
                  attempts: 1,
                  mimeType: downloaded.mimeType,
                  error: stored ? undefined : 'Upload para o armazenamento de mídia não foi concluído.',
                });
              })
              .catch(async (err) => {
                console.warn(`❌ [Figurinha] Falha ao baixar ou salvar sticker de ${msg.from}:`, err.message);
                try { await updateMessageMediaStatus(tenantId, msg.messageId, 'failed', { attempts: 1, error: err.message }); } catch {}
              });
          } else {
            void updateMessageMediaStatus(tenantId, msg.messageId, 'failed', { error: 'Evento de figurinha não trouxe dados para download.' }).catch(() => {});
          }
        } else {
          // Tipo de mensagem que não geramos resposta automática (vídeo/gif,
          // localização, reação, contato etc.) — grava com um rótulo que
          // descreve o que realmente chegou, em vez do "[video]" cru de
          // antes (achado real em produção).
          await recordIncomingMessage(tenantId, msg.from, msg.contactName, { type: 'text', text: friendlyLabelForOtherType(msg.rawType), timestamp: messageTimestamp }, undefined, undefined, inboundMetaPhoneNumberId);
        }
          }
        );
      } catch (err: any) {
        try {
          await unmarkProcessed(dedupeKey);
        } catch (unmarkErr: any) {
          console.error(`❌ [Webhook ${msg.provider}] Não foi possível liberar a chave de reentrega ${dedupeKey}:`, unmarkErr?.message || unmarkErr);
        }
        console.error(`❌ [Webhook ${msg.provider}] Falha ao processar mensagem ${msg.messageId} de ${msg.from} — desmarcada pra reentrega tentar de novo:`, err.message);
        // O provedor só repete a entrega quando recebe HTTP não-2xx. Desmarcar
        // a chave sozinho deixava a mensagem pronta para retry, mas o 200 no
        // handler escondia a falha e encerrava a tentativa no Meta/Evolution.
        throw err;
      }
    }
    return enqueued;
  };

  const handleWebhookVerification = (req: any, res: any) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];
    const verifyToken = metaWebhookVerifyToken;

    if (challenge) {
      if (mode !== 'subscribe' || !token || token !== verifyToken) {
        return res.status(403).json({ error: 'Token de verificação inválido' });
      }
      return res.status(200).send(challenge);
    }

    return res.status(200).json({
      status: 'active',
      name: process.env.EVOLUTION_INSTANCE_NAME || 'WhatsApp Universo.ai',
      url: process.env.WEBHOOK_URL || 'https://universo.ai.studio/webhook',
      key: process.env.WEBHOOK_KEY || 'https://universo.ai.studio/webhook',
      message: 'Webhook WhatsApp Universo.ai operando e pronto para receber eventos.'
    });
  };

  // `requireMetaSignature` distingue rotas que a Meta de fato assina
  // (WhatsApp Cloud API oficial, Instagram) de rotas de outras origens que
  // batem no mesmo handler genérico (Evolution API/Baileys, self-hosted).
  // Incidente real em produção (25/08/2026, ~62h de mensagens descartadas
  // em silêncio): antes desta distinção, esta checagem HMAC (fail-closed,
  // corrigida em 13/08 pra não pular a validação quando o header vem
  // ausente) rodava incondicionalmente pras 4 rotas — mas a Evolution API
  // nunca envia `x-hub-signature-256`/`x-hub-signature` (não é a Meta, é um
  // gateway próprio autenticado por `apikey`), então assim que
  // META_APP_SECRET passou a estar configurada de verdade em produção,
  // TODO webhook da Evolution começou a ser rejeitado com 403 — não só o de
  // quem tentasse forjar payload, também o tráfego real. A verificação de
  // assinatura só faz sentido pra quem a Meta realmente assina.
  const handleWebhookPayload = async (req: any, res: any, requireMetaSignature: boolean) => {
    // Achado numa auditoria externa: a checagem só rodava "se o header
    // vier" — um POST sem x-hub-signature-256/x-hub-signature pulava a
    // validação inteira e era processado como legítimo (fail-open), mesmo
    // com o app secret configurado. Isso permitia forjar mensagens de
    // WhatsApp inteiras só omitindo o header. Corrigido pra fail-closed:
    // com o secret configurado, o header é obrigatório — mas só pras
    // rotas que a Meta realmente assina (ver `requireMetaSignature` acima).
    const signatureHeader = (req.headers['x-hub-signature-256'] || req.headers['x-hub-signature']) as string | undefined;
    const appSecret = metaAppSecret;

    if (requireMetaSignature && appSecret) {
      if (!signatureHeader) {
        console.warn('❌ Webhook Meta: assinatura ausente com app secret configurado. Rejeitando requisição.');
        return res.status(403).json({ error: 'Assinatura ausente.' });
      }
      try {
        const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
        const hash = crypto.createHmac('sha256', appSecret).update(rawBody).digest('hex');
        const expectedSignature = signatureHeader.startsWith('sha256=') ? `sha256=${hash}` : hash;

        const sigBuffer = Buffer.from(signatureHeader);
        const expectedBuffer = Buffer.from(expectedSignature);

        if (sigBuffer.length !== expectedBuffer.length || !crypto.timingSafeEqual(sigBuffer, expectedBuffer)) {
          console.warn('❌ Webhook Meta: Assinatura HMAC-SHA256 inválida. Rejeitando requisição fraudulenta.');
          return res.status(403).json({ error: 'Assinatura HMAC-SHA256 inválida. Requisição rejeitada.' });
        }
      } catch (err) {
        console.error('Erro na validação HMAC do Webhook Meta:', err);
        return res.status(403).json({ error: 'Erro ao validar assinatura HMAC-SHA256.' });
      }
    }

    const body = req.body || {};

    // 1. Evolution API v2 Format (e.g. MESSAGES_UPSERT, CONNECTION_UPDATE)
    if (body.event || body.instance) {
      const eventName = body.event || 'EVOLUTION_EVENT';
      const instance = body.instance || process.env.EVOLUTION_INSTANCE_NAME || 'WhatsApp Universo.ai';
      const data = body.data || body;

      if (String(eventName).toLowerCase().replace(/_/g, '.') === 'messages.update') {
        const explicitInstance = body.instance;
        const supplied = req.headers.apikey ?? body.apikey;
        if (!requireMetaSignature && typeof explicitInstance === 'string' && explicitInstance.length > 0 && explicitInstance.length <= 220
          && typeof supplied === 'string' && supplied.length > 0 && supplied.length <= 512) {
          const tenant = await resolveTenantByEvolutionInstance(explicitInstance, { evolutionApiUrl, evolutionApiKey, evolutionInstanceName });
          const key = tenant.evolutionApiKey;
          if (tenant.tenantId && !tenant.unknownChannel && tenant.evolutionInstanceName === explicitInstance && key) {
            const actual = Buffer.from(supplied);
            const expected = Buffer.from(key);
            if (actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) {
              for (const item of Array.isArray(data) ? data : [data]) {
                const receipt = evolutionDeliveryReceipt(explicitInstance, item);
                if (receipt && await persistDeliveryReceipt(tenant.tenantId, receipt)) {
                  emitMessageDelivery(tenant.tenantId, receipt.phone, receipt.id, receipt.status);
                }
              }
            }
          }
        }
        return res.status(200).json({ success: true });
      }

      const parsedMessages = parseEvolutionWebhookPayload(body);
      const enqueued = await enqueueAudioMessages(parsedMessages);

      console.log('📱 [Evolution Webhook] Evento recebido', {
        instance, eventName, keyId: data?.key?.id, audiosEnfileirados: enqueued,
        sourceTimestamp: parsedMessages[0]?.timestamp,
        receivedAt: new Date().toISOString(),
      });

      return res.status(200).json({
        success: true,
        instance,
        event: eventName,
        message: 'Evento Evolution API processado com sucesso',
        timestamp: new Date().toISOString()
      });
    }

    // 2. Instagram DM (Fase 1, 15/08/2026) — mesma Meta App/assinatura HMAC
    // acima (a Meta assina todos os produtos de webhook igual — WhatsApp,
    // Instagram, Messenger), payload em formato "Messenger Platform"
    // (entry[].messaging[]), diferente do formato da Meta Cloud API abaixo.
    if (body?.object === 'instagram') {
      const parsedMessages = parseInstagramWebhookPayload(body);
      const enqueued = await enqueueAudioMessages(parsedMessages);

      const firstMessaging = body.entry?.[0]?.messaging?.[0];
      if (firstMessaging) {
        console.log('📸 [Webhook Instagram] Nova mensagem', {
          senderId: firstMessaging.sender?.id,
          content: firstMessaging.message?.text ? redactMessageForLog(firstMessaging.message.text) : '[Anexo]',
          audiosEnfileirados: enqueued,
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Evento do Instagram processado com sucesso',
        processedMessages: parsedMessages.length,
      });
    }

    // 3. Meta WhatsApp Cloud API Format
    if (body?.object === 'whatsapp_business_account') {
      const entry = body.entry?.[0];
      const changes = entry?.changes?.[0];
      const value = changes?.value;
      const messages = value?.messages;

      const parsedMessages = parseMetaWebhookPayload(body);
      const enqueued = await enqueueAudioMessages(parsedMessages);

      if (messages && messages.length > 0) {
        const msg = messages[0];
        // tenant ainda não resolvido neste ponto (resolução acontece por
        // mensagem dentro de enqueueAudioMessages) — log de diagnóstico do
        // payload bruto, conteúdo sempre redigido.
        console.log('📱 [Webhook Meta WhatsApp] Nova mensagem', {
          from: msg.from,
          content: msg.text?.body ? redactMessageForLog(msg.text.body) : `[Tipo: ${msg.type}]`,
          audiosEnfileirados: enqueued,
        });
      }

      // Achado ao investigar "o áudio sai mas não chega" ao vivo: o webhook
      // da Meta manda `value.statuses[]` pra reportar sent/delivered/read/
      // failed de mensagens QUE NÓS ENVIAMOS — nunca era lido, então uma
      // falha de entrega reportada pela própria Meta (ex: código de erro
      // específico) ficava invisível pra sempre, mesmo com upload+send
      // retornando 200 na hora do envio (esse 200 só confirma que entrou na
      // fila, não que chegou de verdade no destinatário).
      // Delivery is evidence only from a signed Meta callback.
      if (requireMetaSignature && appSecret && Array.isArray(body.entry)) {
        for (const receivedEntry of body.entry) {
          if (!Array.isArray(receivedEntry?.changes)) continue;
          for (const change of receivedEntry.changes) {
            const channel = change?.value?.metadata?.phone_number_id;
            const statuses = change?.value?.statuses;
            if (!Array.isArray(statuses)) continue;
            const receipts = statuses.map(item => metaDeliveryReceipt(channel, item)).filter(Boolean);
            if (!receipts.length) continue;
            const tenant = await resolveTenantByPhoneNumberId(receipts[0]!.channel, { metaAccessToken, metaPhoneNumberId });
            if (!tenant.tenantId || tenant.unknownChannel || tenant.metaPhoneNumberId !== receipts[0]!.channel) continue;
            for (const receipt of receipts) {
              if (receipt && await persistDeliveryReceipt(tenant.tenantId, receipt)) {
                if (receipt.status === 'failed') {
                  const report = statuses.find(item => item?.id === receipt.id && item?.status === 'failed');
                  const codes = Array.isArray(report?.errors) ? report.errors.map((e: any) => e?.code)
                    .filter((code: unknown) => typeof code === 'number' && Number.isSafeInteger(code)).slice(0, 5) : [];
                  console.warn('❌ [Webhook Meta WhatsApp] Falha reportada pelo provedor', { status: receipt.status, messageId: receipt.id, codes });
                }
                emitMessageDelivery(tenant.tenantId, receipt.phone, receipt.id, receipt.status);
              }
            }
          }
        }
      }

      return res.status(200).json({
        success: true,
        message: 'Evento do WhatsApp Meta processado com sucesso',
        processedMessages: messages?.length || 0,
      });
    }

    return res.status(200).json({
      success: true,
      name: process.env.EVOLUTION_INSTANCE_NAME || 'WhatsApp Universo.ai',
      url: process.env.WEBHOOK_URL || 'https://universo.ai.studio/webhook',
      message: 'Webhook recebido e processado com sucesso',
      receivedAt: new Date().toISOString()
    });
  };

  // Webhook Routes (Supports /webhook, /api/webhooks/meta, /api/webhooks/evolution, /api/webhooks/whatsapp)
  // `/api/webhooks/evolution` é a única rota que a Evolution API de fato
  // chama (ver `setEvolutionWebhook` em admin.ts) — ela nunca assina com
  // HMAC da Meta, então não exige a assinatura. As demais são rotas da
  // Meta (WhatsApp Cloud API oficial/Instagram) ou aliases legados dela,
  // que a Meta sempre assina — mantêm a exigência.
  router.get('/webhook', handleWebhookVerification);
  const postWebhook = (requireMetaSignature: boolean) => (req: any, res: any) => {
    void handleWebhookPayload(req, res, requireMetaSignature).catch((err: any) => {
      console.error('❌ Webhook: processamento incompleto; respondendo com erro para permitir reentrega:', err?.message || err);
      if (!res.headersSent) res.status(500).json({ error: 'Falha temporária ao processar webhook. Tente novamente.' });
    });
  };

  router.post('/webhook', postWebhook(true));

  router.get('/api/webhooks/meta', handleWebhookVerification);
  router.post('/api/webhooks/meta', postWebhook(true));

  router.get('/api/webhooks/evolution', handleWebhookVerification);
  router.post('/api/webhooks/evolution', postWebhook(false));

  router.get('/api/webhooks/whatsapp', handleWebhookVerification);
  router.post('/api/webhooks/whatsapp', postWebhook(true));

  // Alias só pra clareza ao cadastrar o webhook do produto Instagram no App
  // da Meta — mesmo handler genérico acima, que já despacha por body.object.
  router.get('/api/webhooks/instagram', handleWebhookVerification);
  router.post('/api/webhooks/instagram', postWebhook(true));

  return router;
}
