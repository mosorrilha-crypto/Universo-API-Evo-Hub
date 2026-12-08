import { evolutionMediaReference } from '../services/evolutionMessageId';
import { isAtendimentoContactSummaryHidden, canPreviewAtendimentoMobile, isAtendimentoMobileEnabled, isAtendimentoTodayEnabled } from '../services/atendimentoToday';
import { getAiReadiness } from '../services/aiReadiness';
import { Router, type RequestHandler, type Response } from 'express';
import crypto from 'crypto';
import {
  listConversations,
  listConversationPage,
  listLastLeadMessageTimestamps,
  getConversation,
  getConversationMessagesPage,
  getConversationPhoneNumberId,
  updateMessageText,
  recordOutgoingMessage,
  clearConversationHistory,
  deleteConversation,
  deleteMessage,
  markGeoRestricted,
  forwardMessage,
  reactToMessage,
  getMessageForReply,
  updateConversationState,
  markConversationRead,
  updateMessageMediaStatus,
} from '../services/conversationStore';
import { addLabel, removeLabel, listAllTenantLabels, listAllTenantLabelsWithUsage, renameLabelForTenant, deleteLabelForTenant } from '../services/conversationLabelStore';
import { sendWhatsAppTextMessage, sendWhatsAppTemplateMessage, listApprovedMetaMessageTemplates, uploadWhatsAppMedia, sendWhatsAppMediaMessage, sendWhatsAppAudioMessage, isGeoRestrictedError } from '../services/metaSend';
import { sendEvolutionTextMessage, sendEvolutionMediaMessage, sendEvolutionVoiceMessage, showEvolutionTyping, sendEvolutionStatus } from '../services/evolutionSend';
import { sendBubbles, type OutboundChannel } from '../services/sendBubbles';
import { resolveCredentialsForTenant, resolveCredentialsForConversation, resolveMetaTemplateCredentialsForTenant } from '../services/tenantResolver';
import { getAgentStatus, setAgentStatus, isAdsOnlyMode, setAdsOnlyMode, getAdTriggerMessages, setAdTriggerMessages, isLeadsOnlyMode, setLeadsOnlyMode, type AgentStatus } from '../services/agentStatus';
import {
  getRuntimeKnowledgeBase,
  formatKnowledgeBaseForPrompt,
  findProductMatch,
  getKnowledgeBaseDocumentState,
  listKnowledgeBaseDocumentEvents,
  listKnowledgeBaseDocumentStates,
  parseKnowledgeBaseDocumentType,
  publishKnowledgeBaseDocument,
  saveKnowledgeBaseDocumentDraft,
  KnowledgeBaseDocumentValidationError,
} from '../services/knowledgeBaseStore';
import { confirmPendingAppointmentTransaction, createFinancialTransaction, isDuplicateSourceRefError, listFinancialTransactionsBySourceRefs, type FinancialTransactionRecord } from '../services/financialStore';
import { runExclusiveForTenant } from '../services/perTenantCalendarLock';
import { upsertCrmLeadState } from '../services/crmStore';
import { isFinancialModuleEnabledForCurrentTenant } from '../services/financialModuleAccess';
import { isAgendaModuleEnabledForCurrentTenant } from '../services/agendaModuleAccess';
import { isSystemLogsModuleEnabledForCurrentTenant } from '../services/systemLogsModuleAccess';
import {
  getTenantBusinessHours, setTenantBusinessHours, validateBusinessHours,
  getTenantAlertSettings, setTenantAlertSettings, validateAdminAlertPhone, validateAlertPreferences,
  getTenantCustomerNotificationPreferences, setTenantCustomerNotificationPreferences, validateCustomerNotificationPreferences,
} from '../services/tenantProfileStore';
import { uploadKnowledgeBaseDocument, getKnowledgeBaseDocument, deleteKnowledgeBaseDocument, extractTextFromDocument } from '../services/knowledgeBaseDocumentStore';
import { uploadKnowledgeBaseVideo, getKnowledgeBaseVideo, ALLOWED_VIDEO_MIME_TYPES, MAX_VIDEO_BYTES, MAX_VIDEO_INPUT_BYTES } from '../services/knowledgeBaseVideoStore';
import { uploadKnowledgeBaseImage, getKnowledgeBaseImage, deleteKnowledgeBaseImage, resolveKnowledgeBaseImageBinary, isLegacyKnowledgeBaseImageRef, ALLOWED_IMAGE_MIME_TYPES, MAX_IMAGE_BYTES } from '../services/knowledgeBaseImageStore';
import { transcodeToWhatsAppVideo } from '../services/videoTranscode';
import { assignEscalation, listEscalations, countPendingEscalations, listEscalationsPage, type Escalation, getEscalation, resolveEscalation, deleteEscalation, permanentlyDeleteEscalation, restoreEscalation, submitOperatorReply, saveReplySuggestion, type ReplySuggestionStatus } from '../services/escalationStore';
import { saveApprovedReplyExample } from '../services/approvedReplyExampleStore';
import { listOperationEvents } from '../services/operationEventStore';
import { archiveSystemIncident, listSystemIncidents, resolveSystemIncident, restoreSystemIncident, reviewSystemIncident } from '../services/systemIncidentStore';
import { sendOperatorGuidedFollowUp, getCustomerServiceWindowStatus } from '../services/operatorFollowUpService';
import { getDb, getPlatformDb } from '../services/db';
import { recordQualityAuditEvent } from '../services/qualityAuditStore';
import { generateCorrectedReplySuggestion } from '../services/replySafetyGate';
import { getContactAgentMemory, OperatorContactMemoryValidationError, updateContactAgentMemoryByOperator } from '../services/contactAgentMemoryStore';
import { listContactJourney } from '../services/contactJourneyStore';
import { listAgentTurnTraces } from '../services/agentTurnTraceStore';
import { getTenantPromptLayerRow, setTenantPromptLayer, clearTenantPromptLayer } from '../services/tenantPromptLayerStore';
import bcrypt from 'bcrypt';
import { getQuickReplies, setQuickReplies } from '../services/quickRepliesStore';
import { getMediaImage, saveMediaImage } from '../services/mediaImageStore';
import { downloadMetaMedia, downloadEvolutionMedia, withMediaDownloadRetry } from '../services/mediaDownload';
import { resolveTenantByPhoneNumberId, resolveTenantByEvolutionInstance } from '../services/tenantResolver';
import { transcribeAudio, isRealTranscriptionSource } from '../services/geminiTranscription';
import { extractPaymentProofDataWithGemini } from '../services/paymentReceiptAnalysis';
import { transcodeToWhatsAppVoiceNote } from '../services/audioTranscode';
import { getAppointmentForPhone, setAppointmentForPhone, setPaymentVerification, clearAppointmentForPhone, attachCalendarEventToHold, type TrackedAppointment } from '../services/appointmentStore';
import { queueLeadSheetSync } from '../services/googleSheetsSync';
import { checkFreeBusy, createCalendarEvent, cancelCalendarEvent, listUpcomingEvents, localNaiveToUtcIso, type CalendarConfig } from '../services/googleCalendar';
import { getNowLocalNaive, getPromptAuditView, type AgentType } from '../services/autoReply';
import { getCatalogClickAnalytics } from '../services/publicCatalogClickStore';
import { TENANT_SLUG_PATTERN, TENANT_SLUG_FORMAT_ERROR, friendlyTenantSlugError } from '../services/tenantSlug';
import { subscribeTenant } from '../services/conversationEvents';
import type { AuthenticatedRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { resolveTenantId, requireRole } from '../middleware/rbac';
import { conversationsStreamRateLimiter, knowledgeBaseImageDeleteRateLimiter } from '../middleware/rateLimit';

const BUSINESS_TIMEZONE = 'America/Asuncion';

function isPaymentAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER;
}

function paymentInputError(amount: unknown, totalAmount: unknown): string | undefined {
  if (!isPaymentAmount(amount)) return 'Informe o valor efetivamente recebido no comprovante (maior que zero).';
  if (totalAmount !== undefined && (!isPaymentAmount(totalAmount) || totalAmount < amount)) {
    return 'O total acordado precisa ser um valor válido, igual ou maior que o valor recebido.';
  }
}

function paymentConflict(message: string) {
  return Object.assign(new Error(message), { statusCode: 409 });
}
const MEDIA_ROUTE_TIMEOUT_MS = 12_000;

function withMediaRouteTimeout<T>(operation: PromiseLike<T>, operationName: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`Timeout na rota de mídia (${operationName})`);
      error.name = 'MediaRouteTimeoutError';
      reject(error);
    }, MEDIA_ROUTE_TIMEOUT_MS);
    Promise.resolve(operation).then(
      (value) => { if (timer) clearTimeout(timer); resolve(value); },
      (error) => { if (timer) clearTimeout(timer); reject(error); },
    );
  });
}

interface ConversationsRouterDeps {
  authenticateToken: RequestHandler;
  jwtSecret: string;
  metaAccessToken?: string;
  metaPhoneNumberId?: string;
  evolutionApiUrl?: string;
  evolutionApiKey?: string;
  evolutionInstanceName?: string;
  supabaseUrl?: string;
  supabaseKey?: string;
  /** Issue #97 — retomada guiada pelo operador precisa da IA pra redigir a mensagem dentro da janela de 24h. */
  getAi?: () => import('@google/genai').GoogleGenAI | null;
  /** Chave opcional do Groq para primeira tentativa da sugestão supervisionada. */
  groqApiKey?: string;
  /** Issue #182 — cadastro manual de agendamento cria um evento real no Google Calendar, mesmo caminho que a ferramenta criar_agendamento da IA usa. */
  googleClientId?: string;
  /** Injeção de teste; produção resolve o entitlement no contexto RLS do tenant. */
  isFinancialModuleEnabled?: () => Promise<boolean>;
  /** Injeção de teste; produção consulta a liberação da Agenda para o tenant. */
  isAgendaModuleEnabled?: () => Promise<boolean>;
  /** Injeção de teste; produção consulta a liberação do recurso para o tenant. */
  isSystemLogsModuleEnabled?: () => Promise<boolean>;
  googleClientSecret?: string;
  googleRedirectUri?: string;
}

/**
 * tenantId de verdade da requisição — por padrão vem do JWT do operador
 * autenticado (achado numa auditoria externa: caía silenciosamente no
 * tenant legado quando o JWT não trazia tenantId, em vez de rejeitar; hoje
 * todo fluxo de emissão de token sempre inclui tenantId, então isso nunca
 * deveria disparar em uso normal, mas se disparar precisa rejeitar). Único
 * jeito de mudar isso é ser saas_admin usando o seletor de tenant do painel
 * — ver resolveTenantId em middleware/rbac.ts pro porquê disso existir
 * (achado real em produção, 15/08/2026: esse seletor era só cosmético e
 * causou uma gravação cross-tenant real).
 */
function tenantOf(req: AuthenticatedRequest): string {
  return resolveTenantId(req);
}

/** Traduz erros esperados da API tipada em respostas estáveis, sem expor stack ou detalhes do banco. */
function sendKnowledgeBaseDocumentError(res: Response, error: unknown): Response {
  if (error instanceof KnowledgeBaseDocumentValidationError) {
    return res.status(400).json({ error: error.message });
  }
  const code = (error as { code?: string } | null)?.code;
  if (code === '42501') return res.status(403).json({ error: 'Permissão insuficiente pra publicar este documento.' });
  if (code === 'P0002') return res.status(409).json({ error: 'Não existe rascunho para publicar este documento.' });
  if (code === '23505') return res.status(409).json({ error: 'Conflito de versão; atualize a tela e tente novamente.' });
  console.error('❌ [Base de Conhecimento tipada]', error);
  return res.status(500).json({ error: 'Não foi possível concluir a operação na Base de Conhecimento.' });
}

/**
 * Expõe as conversas reais de WhatsApp (recebidas via webhook) pro frontend
 * usar em vez do mock local (WhatsAppLeadsSim), permite responder de
 * verdade pelo painel (texto e mídia), e controla o status do agente
 * automático (active/paused/restricted — ver server/services/agentStatus.ts).
 */
export function createConversationsRouter({ authenticateToken, jwtSecret, metaAccessToken, metaPhoneNumberId, evolutionApiUrl, evolutionApiKey, evolutionInstanceName, supabaseUrl, supabaseKey, getAi, groqApiKey, googleClientId, googleClientSecret, googleRedirectUri, isFinancialModuleEnabled, isAgendaModuleEnabled, isSystemLogsModuleEnabled }: ConversationsRouterDeps): Router {
  const router = Router();
  const financialModuleEnabled = isFinancialModuleEnabled || isFinancialModuleEnabledForCurrentTenant;
  const agendaModuleEnabled = isAgendaModuleEnabled || isAgendaModuleEnabledForCurrentTenant;
  const systemLogsModuleEnabled = isSystemLogsModuleEnabled || isSystemLogsModuleEnabledForCurrentTenant;
  const calendarConfig: CalendarConfig | undefined = googleRedirectUri ? { clientId: googleClientId, clientSecret: googleClientSecret, redirectUri: googleRedirectUri } : undefined;

  function requireSystemLogsModule() {
    return asyncHandler(async (req: AuthenticatedRequest, res, next) => {
      tenantOf(req);
      if (req.user?.role === 'saas_admin') return next();
      if (!(await systemLogsModuleEnabled())) {
        return res.status(403).json({ error: 'Logs do Sistema ainda não estão habilitados para esta empresa. Solicite a liberação ao administrador da plataforma.', code: 'system_logs_module_disabled' });
      }
      next();
    });
  }

  function requireAgendaModule() {
    return asyncHandler(async (req: AuthenticatedRequest, res, next) => {
      tenantOf(req);
      // O SaaS Admin administra a liberação por empresa e audita o módulo.
      if (req.user?.role === 'saas_admin') return next();
      if (!(await agendaModuleEnabled())) {
        return res.status(403).json({
          error: 'Agenda não está habilitada para esta empresa. Solicite a liberação ao administrador da plataforma.',
          code: 'agenda_module_disabled',
        });
      }
      next();
    });
  }

  /**
   * Comprovante rejeitado (achado numa auditoria, 16/08/2026): setPaymentVerification
   * só grava o status no banco — nunca libera o evento real no Google
   * Calendar. Uma rejeição deixava o horário ocupado indefinidamente (só o
   * agendamento passar da data liberava esse telefone pra um novo
   * criar_agendamento, ver "existingIsUpcoming" em autoReply.ts), bloqueando
   * outras clientes reais de reservar aquele mesmo horário enquanto isso.
   * Best-effort: se o cancelamento no Calendar falhar, mantém a linha em
   * `appointments` intacta (com o eventId) pra um humano cancelar
   * manualmente depois, em vez de perder a referência de um evento órfão.
   *
   * Issue #289 (18/08/2026): uma reserva rejeitada que AINDA não tinha
   * virado evento real (criar_agendamento não cria mais o evento otimista —
   * só o operador aprovando cria) não tem nada pra cancelar no Calendar,
   * só a linha da reserva mesmo — libera direto.
   */
  async function releaseSlotOnRejectedPayment(tenantId: string, phone: string, appointment: TrackedAppointment): Promise<boolean> {
    if (!appointment.eventId) {
      await clearAppointmentForPhone(tenantId, phone);
      return false;
    }
    if (!calendarConfig) return false;
    try {
      await cancelCalendarEvent(tenantId, calendarConfig, appointment.eventId);
      await clearAppointmentForPhone(tenantId, phone);
      return true;
    } catch (err: any) {
      console.warn('⚠️  [Pagamento rejeitado] falha ao liberar o horário no Calendar:', { tenantId, phone, message: err.message });
      return false;
    }
  }

  /**
   * Avisa o painel em tempo real quando uma conversa muda, no lugar do
   * polling de 8s que existia antes — ver server/services/conversationEvents.ts.
   * EventSource (API nativa do browser pra SSE) não manda header
   * Authorization, então o token vem por query string aqui, verificado com
   * o mesmo segredo/algoritmo de authenticateToken (não dá pra reaproveitar
   * o middleware direto, que só lê do header).
   */
  // TASK-0311 (TASK-0249 item 1): até aqui esta rota tinha sua PRÓPRIA
  // verificação de JWT (não passava pelo `authenticateToken` compartilhado)
  // porque `EventSource` nativo não manda header `Authorization` — o token
  // vinha por querystring como contorno. Isso deixou de ser necessário: a
  // sessão agora é um cookie `httpOnly` (`universo_session`), que o
  // `EventSource` manda sozinho em toda conexão same-origem (mesma regra do
  // `fetch`, não precisa de `withCredentials` pra same-origin) — a rota
  // passa a usar o middleware padrão como qualquer outra rota autenticada.
  router.get('/api/conversations/stream', conversationsStreamRateLimiter, authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    // Mesma exceção de resolveTenantId (middleware/rbac.ts): só saas_admin
    // pode apontar pra outro tenant, aqui via querystring (EventSource
    // nativo não manda header customizado como X-Tenant-Id) — o painel
    // manda isso a partir do tenant selecionado no seletor.
    const requestedTenantId = typeof req.query.tenantId === 'string' ? req.query.tenantId.trim() : undefined;
    const tenantId = user.role === 'saas_admin' && requestedTenantId ? requestedTenantId : user.tenantId;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    const unsubscribe = subscribeTenant(tenantId, (phone: string, meta) => {
      res.write(`data: ${JSON.stringify({ phone, ...meta })}\n\n`);
    });

    // Mantém a conexão viva atrás de proxies com idle timeout (ex: Render) —
    // sem isso a conexão cai em silêncio depois de alguns minutos sem tráfego.
    const heartbeat = setInterval(() => res.write(': heartbeat\n\n'), 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
  }));

  // Imagem real recebida de um cliente (ex: comprovante de pagamento) —
  // nunca pública, só acessível autenticado (pode conter dado sensível).
  router.get('/api/media/:messageId', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    // Resolve o override autorizado antes de getDb(): o cliente RLS congela
    // o tenant no JWT na criação, não quando o filtro .eq() é aplicado.
    const tenantId = tenantOf(req);
    // A mídia é privada e o id é opaco, mas ainda assim validamos o tenant
    // antes de buscar o objeto para impedir acesso cruzado por id conhecido.
    let message: { id: string } | null = null;
    try {
      const result = await withMediaRouteTimeout(
        getDb()
          .from('messages')
          .select('id')
          .eq('tenant_id', tenantId)
          .eq('id', req.params.messageId)
          .maybeSingle(),
        'consulta da mensagem',
      );
      message = result.data;
    } catch (err: any) {
      console.error(`⚠️  [Mídia] Falha ao validar mensagem ${req.params.messageId}:`, err?.message || err);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(err?.name === 'MediaRouteTimeoutError' ? 504 : 500).json({ error: 'Não foi possível validar a mídia agora.' });
    }
    // TASK-0403 (achado real: imagem confirmada salva no R2 — abria normal
    // no desktop — continuava "indisponível" no celular mesmo minutos
    // depois e mesmo com o auto-retry da TASK-0401 rodando): esta rota
    // nunca dizia explicitamente que um 404 não deve ser guardado em cache.
    // Sem um `Cache-Control` no caminho de erro, um proxy transparente de
    // operadora de celular (comum em redes móveis da região, mais agressivo
    // que o proxy de qualquer rede wi-fi/desktop) pode reter esse 404 e
    // devolvê-lo de novo pras tentativas seguintes com a MESMA URL, mesmo
    // depois da mídia já estar disponível de verdade no servidor — nenhuma
    // tentativa nova do cliente chega a bater no servidor de fato. Marca os
    // dois casos de 404 como nunca-cacheáveis antes de responder.
    if (!message) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).json({ error: 'Imagem não encontrada.' }); }

    let media: { buffer: Buffer; contentType: string } | null = null;
    try {
      media = await withMediaRouteTimeout(
        getMediaImage(supabaseUrl, supabaseKey, req.params.messageId),
        'leitura do arquivo',
      );
    } catch (err: any) {
      console.error(`⚠️  [Mídia] Falha ao ler arquivo ${req.params.messageId}:`, err?.message || err);
      res.setHeader('Cache-Control', 'no-store');
      return res.status(err?.name === 'MediaRouteTimeoutError' ? 504 : 500).json({ error: 'Não foi possível carregar a mídia agora.' });
    }
    if (!media) { res.setHeader('Cache-Control', 'no-store'); return res.status(404).json({ error: 'Imagem não encontrada.' }); }
    res.setHeader('Content-Type', media.contentType);
    // Imagens e comprovantes são gravados sob um messageId estável. Cache
    // privado reduz reaberturas repetidas sem tornar o comprovante público.
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Vary', 'Authorization');
    res.send(media.buffer);
  }));

  // Retry real: reobtém os bytes no provedor original e grava novamente no
  // object storage. GET /api/media/:id sozinho só relia o mesmo objeto 404.
  router.post('/api/conversations/:phone/messages/:messageId/retry-media', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { phone, messageId } = req.params;
    const conversation = await getConversation(tenantId, phone);
    const message = conversation?.messages.find((item) => item.id === messageId);
    if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
    if (message.type !== 'image' && message.type !== 'audio') return res.status(400).json({ error: 'Esta mensagem não possui mídia recuperável.' });

    const { data: source, error } = await getDb().from('messages')
      .select('media_source_provider, media_source_ref, media_attempts')
      .eq('tenant_id', tenantId).eq('id', messageId).maybeSingle();
    if (error) throw error;
    // Registros anteriores à persistência da origem ainda preservam instância e
    // ID no namespace. A validação do tenant abaixo também vale para esse fallback.
    const legacyReference = !source?.media_source_ref ? evolutionMediaReference(messageId) : null;
    const ref = (source?.media_source_ref || legacyReference) as Record<string, any> | null;
    const sourceProvider = legacyReference ? 'evolution' : source?.media_source_provider;
    if (!ref) return res.status(409).json({ error: 'A origem da mídia não está disponível para nova tentativa.' });

    let downloaded: { base64: string; mimeType: string };
    if (sourceProvider === 'meta' && typeof ref.mediaId === 'string') {
      const resolved = await resolveTenantByPhoneNumberId(ref.phoneNumberId, { metaAccessToken, metaPhoneNumberId });
      if (!resolved.tenantId || resolved.tenantId !== tenantId || resolved.unknownChannel) {
        return res.status(409).json({ error: 'Não foi possível validar o número de origem da mídia.' });
      }
      downloaded = await withMediaDownloadRetry(() => downloadMetaMedia(ref.mediaId, resolved.metaAccessToken));
    } else if (sourceProvider === 'evolution' && typeof ref.instanceName === 'string' && ref.messageKey) {
      const resolved = await resolveTenantByEvolutionInstance(ref.instanceName, { evolutionInstanceName, evolutionApiUrl, evolutionApiKey });
      if (!resolved.tenantId || resolved.tenantId !== tenantId || resolved.unknownChannel) {
        return res.status(409).json({ error: 'Não foi possível validar a instância de origem da mídia.' });
      }
      downloaded = await withMediaDownloadRetry(() => downloadEvolutionMedia(ref.messageKey, resolved.evolutionInstanceName, resolved.evolutionApiUrl, resolved.evolutionApiKey));
    } else {
      return res.status(409).json({ error: 'A referência original da mídia está incompleta.' });
    }

    const stored = await saveMediaImage(supabaseUrl, supabaseKey, messageId, downloaded.base64, downloaded.mimeType);
    await updateMessageMediaStatus(tenantId, messageId, stored ? 'stored' : 'failed', {
      attempts: (source?.media_attempts || 0) + 1,
      mimeType: downloaded.mimeType,
      error: stored ? undefined : 'O download foi concluído, mas o armazenamento não aceitou o arquivo.',
    });
    if (!stored) return res.status(503).json({ error: 'A mídia foi baixada, mas não pôde ser salva agora.' });
    if (legacyReference) {
      const { error: referenceError } = await getDb().from('messages')
        .update({ media_source_provider: 'evolution', media_source_ref: legacyReference })
        .eq('tenant_id', tenantId).eq('id', messageId);
      if (referenceError) console.warn('[Recuperação de mídia] Não foi possível persistir a referência recuperada.');
    }
    return res.status(200).json({ success: true });
  }));

  /**
   * Refaz a transcrição de um áudio já recebido — pedido real (19/08/2026):
   * a falha original quase sempre é uma instabilidade passageira do Gemini
   * (timeout de 20s, "high demand"), não falta de crédito, então tentar de
   * novo minutos depois costuma funcionar. O áudio original já fica salvo
   * (mesmo bucket/rota da imagem, ver saveMediaImage em
   * transcriptionQueue.ts) — reusa esses bytes em vez de pedir de novo pro
   * WhatsApp. `updateMessageText` já dispara o SSE de conversas
   * (emitConversationUpdated), então o painel atualiza sozinho sem precisar
   * de nenhum estado extra aqui.
   */
  router.post('/api/conversations/:phone/messages/:messageId/retry-transcription', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { phone, messageId } = req.params;

    const conv = await getConversation(tenantId, phone);
    const message = conv?.messages.find((m) => m.id === messageId);
    if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
    if (message.type !== 'audio') return res.status(400).json({ error: 'Esta mensagem não é um áudio.' });

    const media = await getMediaImage(supabaseUrl, supabaseKey, messageId);
    if (!media) {
      return res.status(404).json({ error: 'Áudio original não está mais disponível pra reprocessar (não foi salvo ou expirou).' });
    }

    const outcome = await transcribeAudio(getAi ? getAi() : null, media.buffer.toString('base64'), media.contentType, {
      leadName: conv?.name,
      customInstructions: formatKnowledgeBaseForPrompt((await getRuntimeKnowledgeBase(tenantId)).knowledgeBase),
      groqApiKey,
    });

    // Mesmo critério de /send-media acima e de transcriptionQueue.ts: sem
    // fala real detectada, grava um texto legível em vez da string vazia.
    const hasNoDetectedSpeech = isRealTranscriptionSource(outcome.source) && !outcome.result.transcription?.trim();
    await updateMessageText(tenantId, phone, messageId, hasNoDetectedSpeech ? '[Áudio sem fala detectável]' : outcome.result.transcription);

    res.json({ success: isRealTranscriptionSource(outcome.source), source: outcome.source, transcription: outcome.result.transcription });
  }));

  // Análise sob demanda de uma imagem do chat marcada pelo operador como
  // comprovante de pagamento (menu "⋮" do balão) — TASK-0284. Só analisa e
  // devolve os campos extraídos; nunca cria/confirma nada sozinha. Mesmo
  // formato de retry-transcription acima. Gate só authenticateToken (é
  // leitura/análise, não move dinheiro) — quem efetivamente restringe é o
  // POST /api/financial/transactions (requireFinancialModule+manager) ou o
  // POST .../verify-payment (requireAgendaModule) chamados depois, quando o
  // operador de fato confirmar no modal.
  router.post('/api/conversations/:phone/messages/:messageId/analyze-payment-proof', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { messageId } = req.params;

    // Mesmo padrão de GET /api/media/:messageId acima: valida tenant direto
    // na tabela messages antes de tocar o Storage, id é opaco.
    const { data: message } = await getDb()
      .from('messages')
      .select('type')
      .eq('tenant_id', tenantId)
      .eq('id', messageId)
      .maybeSingle();
    if (!message) return res.status(404).json({ error: 'Mensagem não encontrada.' });
    if (message.type !== 'image') return res.status(400).json({ error: 'Esta mensagem não é uma imagem.' });

    const media = await getMediaImage(supabaseUrl, supabaseKey, messageId);
    if (!media) {
      return res.status(404).json({ error: 'Imagem original não está mais disponível.' });
    }

    const extraction = await extractPaymentProofDataWithGemini(getAi ? getAi() : null, media.buffer.toString('base64'), media.contentType);
    res.json({ success: !!extraction, extraction: extraction ?? null });
  }));

  router.get('/api/conversations', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const includeArchived = req.query.archived === 'true';
    const tenantId = tenantOf(req);
    const pilot = {
      ...(isAtendimentoContactSummaryHidden(tenantId) ? { hideContactSummary: true } : {}),
      ...(isAtendimentoTodayEnabled(tenantId) ? {
        todayEnabled: true,
        ...(isAtendimentoMobileEnabled(tenantId) ? { todayMobileEnabled: true } : {}),
        ...(canPreviewAtendimentoMobile(tenantId, req.user?.role) ? { todayMobilePreviewAllowed: true } : {}),
      } : {}),
    };
    if (req.query.pageSize !== undefined) {
      const { pageSize, offset: rawOffset, scope: rawScope, q, filter, phone } = req.query;
      const limit = Number(pageSize);
      const offset = rawOffset === undefined ? 0 : Number(rawOffset);
      const scope = rawScope ?? 'active';
      if (typeof pageSize !== 'string' || !Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
          (rawOffset !== undefined && typeof rawOffset !== 'string') ||
          !Number.isSafeInteger(offset) || offset < 0 ||
          (scope !== 'active' && scope !== 'archived' && scope !== 'all') ||
          (q !== undefined && (typeof q !== 'string' || q.length > 80)) ||
          (phone !== undefined && (typeof phone !== 'string' || phone.length > 80)) ||
          (filter !== undefined && filter !== 'unread' && filter !== 'window_open' && filter !== 'window_closed')) {
        return res.status(400).json({ error: 'Parâmetros inválidos para a lista de conversas.' });
      }
      const page = await listConversationPage(tenantId, {
        limit,
        offset,
        scope,
        filter: filter === 'unread' || filter === 'window_open' || filter === 'window_closed' ? filter : undefined,
        search: typeof q === 'string' ? q.trim() : undefined,
        phone: typeof phone === 'string' ? phone : undefined,
      });
      return res.json({ ...page, ...pilot });
    }
    res.json({ conversations: await listConversations(tenantId, { includeArchived }), ...pilot });
  }));

  /**
   * Contexto supervisionado do contato. Retorna apenas a memória operacional
   * compacta e a última decisão já redigida do agente; nunca devolve prompt,
   * histórico/mensagens, comprovantes, mídias, credenciais ou o telefone
   * duplicado dentro do payload. Toda busca é obrigatoriamente tenant-scoped.
   */
  router.get('/api/conversations/:phone/context', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const phone = req.params.phone;
    const tracePromise = listAgentTurnTraces(tenantId, phone, 1);
    const [memoryResult, traceResult, windowResult, readinessResult] = await Promise.allSettled([
      getContactAgentMemory(tenantId, phone),
      tracePromise,
      (async () => {
        const db = getDb();
        const { data: conversation, error: conversationError } = await db.from('conversations')
          .select('id, phone_number_id').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
        if (conversationError) throw conversationError;
        if (!conversation) return { withinWindow: false, lastLeadMessageAt: null, windowExpiresAt: null };

        const channel = await resolveCredentialsForConversation(
          tenantId,
          conversation.phone_number_id,
          { metaAccessToken, metaPhoneNumberId },
          { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
        );
        let query = db.from('messages').select('created_at')
          .eq('tenant_id', tenantId).eq('conversation_id', conversation.id).eq('sender', 'lead');
        if (channel.provider === 'meta') query = query.like('id', 'wamid.%');
        const { data: message, error } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (error) throw error;
        const lastLeadMessageAt = message?.created_at ?? null;
        const expiresAt = lastLeadMessageAt ? Date.parse(lastLeadMessageAt) + 24 * 60 * 60 * 1000 : NaN;
        return {
          withinWindow: Number.isFinite(expiresAt) && Date.now() < expiresAt,
          lastLeadMessageAt,
          windowExpiresAt: Number.isFinite(expiresAt) ? new Date(expiresAt).toISOString() : null,
        };
      })(),
      tracePromise.then(traces => getAiReadiness(tenantId, phone, {
        lastSendStatus: traces[0]?.final_send_status,
        lastDecisionAt: traces[0]?.created_at,
        aiConfigured: Boolean(getAi?.()),
        sharedMeta: { metaAccessToken, metaPhoneNumberId },
        sharedEvo: { evolutionApiUrl, evolutionApiKey, evolutionInstanceName },
      })),
    ]);
    const memory = memoryResult.status === 'fulfilled' ? memoryResult.value : null;
    const latestTrace = traceResult.status === 'fulfilled' ? traceResult.value[0] || null : null;
    const windowStatus = windowResult.status === 'fulfilled' ? windowResult.value : null;
    const hoursRemaining = windowStatus?.windowExpiresAt
      ? Math.max(0, Math.round((new Date(windowStatus.windowExpiresAt).getTime() - Date.now()) / (1000 * 60 * 60)))
      : 0;

    const unavailable = {
      memory: memoryResult.status === 'rejected',
      trace: traceResult.status === 'rejected',
      window: windowResult.status === 'rejected',
    };
    if (unavailable.memory || unavailable.trace) {
      console.warn(`⚠️  [Conversation Context] tenant=${tenantId} leitura parcial de contexto (memory=${unavailable.memory}, trace=${unavailable.trace}); painel continua em modo seguro.`);
    }

    res.json({
      aiReadiness: readinessResult.status === 'fulfilled' ? readinessResult.value : null,
      available: !unavailable.memory && !unavailable.trace,
      unavailable,
      serviceWindow: windowStatus ? {
        withinWindow: windowStatus.withinWindow,
        hoursRemaining,
        lastLeadMessageAt: windowStatus.lastLeadMessageAt,
        windowExpiresAt: windowStatus.windowExpiresAt,
      } : null,
      memory: memory ? {
        preferredLanguage: memory.preferred_language,
        preferredName: memory.preferred_name,
        currentIntent: memory.current_intent,
        serviceInterest: memory.service_interest,
        objections: memory.objections,
        openLoops: memory.open_loops,
        nextBestAction: memory.next_best_action,
        conversationSummary: memory.conversation_summary,
        updatedAt: memory.updated_at,
        updatedBy: memory.updated_by,
      } : null,
      latestDecision: latestTrace ? {
        createdAt: latestTrace.created_at,
        routerDecision: latestTrace.router_decision,
        reasoningSummary: latestTrace.reasoning_summary,
        contextPackVersion: latestTrace.context_pack_version,
        selectedFacts: latestTrace.selected_facts,
        toolSummaries: latestTrace.tool_summaries,
        needsHumanConfirmation: latestTrace.needs_human_confirmation,
        outcome: latestTrace.outcome,
      } : null,
    });
  }));

  /**
   * Lista modelos de mensagens aprovados (Meta WhatsApp Templates) para reabertura de conversas
   * fora da janela de 24 horas.
   *
   * Achado real (auditoria desta feature): a versão original desta rota
   * devolvia 4 templates FICTÍCIOS hardcoded (nomes/preço inventados) pra
   * qualquer tenant — a Meta rejeitaria o envio de verdade, porque esses
   * templates nunca existiram na conta real de ninguém, e nada isolava por
   * tenant (todo mundo via a mesma lista fixa). Agora busca de verdade na
   * conta WhatsApp Business (WABA) real do tenant via Graph API
   * (listApprovedMetaMessageTemplates). Sem WABA cadastrado (ou provider
   * Evolution, que não tem esse conceito) devolve lista vazia com o motivo —
   * nunca inventa dado de negócio.
   */
  router.get('/api/conversations/:phone/templates', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const credentials = await resolveMetaTemplateCredentialsForTenant(tenantId);
    if (!credentials) {
      return res.json({ templates: [], reason: 'waba_not_configured' });
    }
    try {
      const templates = await listApprovedMetaMessageTemplates(credentials.wabaId, credentials.accessToken);
      res.json({ templates });
    } catch (err: any) {
      console.error(`❌ [Conversas] Falha ao listar templates aprovados (tenant=${tenantId}):`, err.message);
      res.status(502).json({ templates: [], error: err.message });
    }
  }));

  /**
   * Envia um modelo aprovado de reabertura de conversa pelo WhatsApp.
   */
  router.post('/api/conversations/:phone/send-template', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { templateName, languageCode = 'pt_BR', parameters = [] } = req.body || {};
    if (!templateName || typeof templateName !== 'string') {
      return res.status(400).json({ error: 'Campo "templateName" é obrigatório.' });
    }
    const tenantId = tenantOf(req);
    const phone = req.params.phone;

    try {
      const conversationPhoneNumberId = await getConversationPhoneNumberId(tenantId, phone);
      const channel = await resolveCredentialsForConversation(
        tenantId,
        conversationPhoneNumberId,
        { metaAccessToken, metaPhoneNumberId },
        { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
      );

      const paramsArray: string[] = Array.isArray(parameters) ? parameters.map(String) : [];
      let realMessageId: string | undefined;

      if (channel.provider === 'meta') {
        const metaRes = await sendWhatsAppTemplateMessage(
          channel.metaPhoneNumberId,
          channel.metaAccessToken,
          phone,
          templateName,
          languageCode,
          paramsArray
        );
        realMessageId = metaRes.messageId;
      } else {
        const fallbackText = `[Modelo: ${templateName}] ${paramsArray.length ? paramsArray.join(' • ') : ''}`;
        realMessageId = await sendEvolutionTextMessage(
          channel.evolutionInstanceName,
          channel.evolutionApiUrl,
          channel.evolutionApiKey,
          phone,
          fallbackText
        );
      }

      const formattedText = `[Modelo: ${templateName}] ${paramsArray.length ? paramsArray.join(' • ') : ''}`;
      const conv = await recordOutgoingMessage(
        tenantId,
        phone,
        {
          type: 'text',
          text: formattedText,
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        },
        'operator',
        undefined,
        undefined,
        realMessageId
      );

      await resolveOpenEscalationsAfterManualReply(tenantId, phone, { id: req.user?.id });
      res.json({ success: true, conversation: conv, messageId: realMessageId });
    } catch (err: any) {
      console.error('❌ [Conversas] Falha ao enviar template oficial:', err.message);
      res.status(502).json({ error: err.message });
    }
  }));

  /**
   * Correção humana de memória. O contrato é uma allowlist deliberadamente
   * pequena: idioma, nome, intenção, interesse, objeções e próximo passo.
   * Pagamento, agenda, escalonamento, fatos vivos e resumo do agente não são
   * editáveis por esta rota nem aceitos silenciosamente no body.
   */
  router.patch('/api/conversations/:phone/context/memory', authenticateToken, requireRole('operator'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const phone = req.params.phone;
    try {
      const memory = await updateContactAgentMemoryByOperator({ tenantId, phone, patch: req.body });
      const changedFields = Object.keys(req.body || {}).sort();
      const latestTrace = (await listAgentTurnTraces(tenantId, phone, 1))[0] || null;

      // Auditável sem registrar o conteúdo editado, que pode incluir dados
      // pessoais do contato. O evento prova quem/quando/quais campos, não guarda
      // a conversa, prompts, comprovantes ou valores antes/depois.
      await recordQualityAuditEvent({
        tenantId,
        eventType: 'contact_memory_corrected',
        source: 'atendimento_context_panel',
        entityType: 'contact_agent_memory',
        entityId: `${tenantId}:${phone}`,
        conversationPhone: phone,
        actorId: req.user?.id,
        payload: { changedFields, updatedBy: 'operator', agentRoute: latestTrace?.router_decision || 'unknown' },
      });

      res.json({
        success: true,
        changedFields,
        memory: {
          preferredLanguage: memory.preferred_language,
          preferredName: memory.preferred_name,
          currentIntent: memory.current_intent,
          serviceInterest: memory.service_interest,
          objections: memory.objections,
          nextBestAction: memory.next_best_action,
          updatedAt: memory.updated_at,
          updatedBy: memory.updated_by,
        },
      });
    } catch (error) {
      if (error instanceof OperatorContactMemoryValidationError) {
        return res.status(400).json({ error: error.message });
      }
      throw error;
    }
  }));

  /**
   * Jornada do contato: histórico cronológico append-only de agendamentos
   * (criado/remarcado/cancelado/concluído/pagamento verificado) + mudanças de
   * estágio do CRM, pra alimentar a timeline da Ficha do Contato. Sem
   * backfill — só eventos gravados a partir do deploy desta rota em diante.
   */
  router.get('/api/conversations/:phone/journey', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const phone = req.params.phone;
    const limit = req.query.limit ? Number(req.query.limit) : undefined;
    const beforeTimestamp = typeof req.query.before === 'string' ? req.query.before : undefined;
    const events = await listContactJourney(tenantId, phone, { limit, beforeTimestamp });
    res.json({ events });
  }));

  router.get('/api/conversations/:phone', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const conv = await getConversation(tenantOf(req), req.params.phone);
    if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
    res.json({ conversation: conv });
  }));

  /**
   * TASK-0280 (pedido direto, 04/09/2026, "não precisa carregar tudo só as
   * últimas msg... antigas vai sendo carregada conforme o usuário vai
   * rolando"): página de mensagens em vez do histórico inteiro — usada pelo
   * painel ao abrir uma conversa (sem `before`/`after`, as mais recentes) e
   * ao rolar pra cima (`before`, mensagens anteriores a esse timestamp) ou
   * quando chega mensagem nova via SSE numa conversa já aberta (`after`, só
   * o que é mais novo que o já carregado — evita rebuscar tudo de novo a
   * cada mensagem). `limit` no máximo 100, padrão 30.
   */
  router.get('/api/conversations/:phone/messages', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const limitParam = Number.parseInt(String(req.query.limit ?? ''), 10);
    const limit = Number.isFinite(limitParam) && limitParam > 0 ? limitParam : 30;
    const before = typeof req.query.before === 'string' ? req.query.before : undefined;
    const after = typeof req.query.after === 'string' ? req.query.after : undefined;
    const page = await getConversationMessagesPage(tenantOf(req), req.params.phone, {
      limit,
      beforeTimestamp: before,
      afterTimestamp: after,
    });
    res.json(page);
  }));

  // Marca a conversa como lida — chamado quando o operador abre a conversa
  // no painel. Zera unreadCount pra frente (mensagens do lead já recebidas
  // até agora); não afeta mensagens que ainda vão chegar.
  router.post('/api/conversations/:phone/read', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    await markConversationRead(tenantOf(req), req.params.phone);
    res.json({ success: true });
  }));

  /**
   * Achado real de auditoria (continuação da TASK-0151, 29/08/2026): quando
   * um operador responde manualmente pelo painel — ignorando o rascunho
   * bloqueado e conduzindo a conversa por conta própria, como aconteceu de
   * verdade com uma cliente real (tenant Monique) — nenhum escalonamento
   * aberto pra esse telefone fechava sozinho, ficava "aberto" no painel
   * indefinidamente mesmo já resolvido na prática pelo humano. `payment_proof`
   * fica de fora: aquele exige a decisão explícita de aprovar/rejeitar o
   * comprovante nos botões próprios, nunca só "o operador mandou uma
   * mensagem". `skipEscalationId` existe pro fluxo "Aprovar e enviar"
   * (TASK-0093): o painel manda o texto por este mesmo endpoint e, em
   * seguida, chama /approve-and-resolve pra fechar aquele escalonamento
   * específico com o código e o exemplo aprovado corretos — sem pular aqui,
   * essa segunda chamada encontraria o caso já resolvido e devolveria 409.
   */
  async function resolveOpenEscalationsAfterManualReply(
    tenantId: string,
    phone: string,
    actor: { id?: string },
    skipEscalationId?: string
  ): Promise<void> {
    try {
      const openOnes = (await listEscalations(tenantId, { phone })).filter(
        (e) => e.phone === phone && e.kind !== 'payment_proof' && !e.resolved && e.status !== 'archived' && e.id !== skipEscalationId
      );
      await Promise.all(openOnes.map((e) => resolveEscalation(tenantId, e.id, {
        actor,
        resolutionCode: 'operator_manual_reply',
        resolutionNote: 'Resolvido automaticamente: operador respondeu manualmente pelo painel.',
      })));
    } catch (err: any) {
      console.warn('⚠️ [Conversas] Falha ao auto-resolver escalonamentos após resposta manual:', { tenantId, phone, message: err?.message || err });
    }
  }

  router.post('/api/conversations/:phone/send', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { text, replyToMessageId, escalationId } = req.body || {};
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ error: 'Campo "text" é obrigatório.' });
    }
    const tenantId = tenantOf(req);

    try {
      // TASK-0370 — nome do operador que está digitando, pra identificar
      // QUEM especificamente mandou (antes o painel só mostrava um rótulo
      // genérico "Você (equipe)" pra qualquer operador do tenant). Busca
      // avulsa (não um join na query de mensagens) porque só interessa no
      // momento do envio — fica gravado como snapshot na própria mensagem.
      const operatorName = req.user?.id
        ? (await getDb().from('operators').select('name').eq('id', req.user.id).maybeSingle()).data?.name || undefined
        : undefined;

      // TASK-0171 (disparo em massa): a conversa pode estar num número de
      // disparo, não no operacional do tenant — resolve pelo phone_number_id
      // da CONVERSA, não do tenant como um todo, senão a resposta sairia
      // por um número diferente do que o cliente conhece.
      const conversationPhoneNumberId = await getConversationPhoneNumberId(tenantId, req.params.phone);
      const channel = await resolveCredentialsForConversation(
        tenantId,
        conversationPhoneNumberId,
        { metaAccessToken, metaPhoneNumberId },
        { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
      );

      // Achado real (18/08/2026): "Responder" no painel só marcava
      // replyToMessageId no nosso banco — o cliente nunca via "em resposta
      // a X" no WhatsApp dele de verdade. Só dá pra citar de verdade quando
      // a mensagem alvo tem um id REAL de provedor (wamid da Meta / id do
      // Baileys, gravado como customId em recordIncomingMessage/
      // recordOutgoingMessage) — nunca o id local `wa-<timestamp>-...` que
      // esta mesma rota gerava antes desta correção pra mensagens enviadas
      // sem esse id real. Citar um id inválido faria a Meta rejeitar o
      // envio inteiro, então nesse caso a citação simplesmente não é
      // enviada pra API real (a marcação interna do painel continua igual).
      let replyTarget: Awaited<ReturnType<typeof getMessageForReply>> | undefined;
      if (typeof replyToMessageId === 'string' && replyToMessageId) {
        replyTarget = await getMessageForReply(tenantId, replyToMessageId);
      }
      const hasRealProviderId = !!replyTarget && !replyTarget.id.startsWith('wa-');

      // Achado real (30/08/2026): "Aprovar e enviar" um rascunho bloqueado
      // mandava o texto inteiro como UMA mensagem só, com o separador " / "
      // literal visível pro cliente — o rascunho é montado em webhooks.ts
      // como `bubbles.join(' / ')` só pra exibição no card do escalonamento
      // (ver logEscalation em webhooks.ts/transcriptionQueue.ts), mas nunca
      // era desfeito de volta em bolhas separadas na hora de enviar de
      // verdade, diferente de toda resposta automática normal (sendBubbles.ts
      // manda cada bolha como mensagem própria, com pausa de digitação entre
      // elas, exatamente como o cliente veria se fosse a IA respondendo). Só
      // desfaz o join quando o envio vem de um escalonamento (`escalationId`
      // presente) — uma mensagem digitada manualmente pelo operador com "/"
      // no meio (endereço, data) nunca deve ser partida.
      const bubbles: string[] = typeof escalationId === 'string' && escalationId
        ? text.trim().split(' / ').map((b: string) => b.trim()).filter(Boolean)
        : [text.trim()];

      let conv: Awaited<ReturnType<typeof recordOutgoingMessage>> | undefined;
      const sentMessageIds: string[] = [];
      if (bubbles.length > 1) {
        const outboundChannel: OutboundChannel = channel.provider === 'evolution'
          ? { provider: 'evolution', evolutionInstanceName: channel.evolutionInstanceName, evolutionApiUrl: channel.evolutionApiUrl, evolutionApiKey: channel.evolutionApiKey }
          : { provider: 'meta', phoneNumberId: channel.metaPhoneNumberId, accessToken: channel.metaAccessToken };
        // A citação nativa do WhatsApp ("em resposta a X") só é suportada
        // pelo envio de bolha única abaixo — sendBubbles não aceita um alvo
        // de citação. replyToMessageId continua salvo internamente (painel
        // mostra "em resposta a" mesmo assim), só a citação real na API não
        // sai nesse caminho — combinação rara (aprovar um rascunho bloqueado
        // E citar uma mensagem específica ao mesmo tempo).
        let isFirstBubble = true;
        await sendBubbles(outboundChannel, req.params.phone, bubbles, async (bubbleText, providerId) => {
          const outgoingId = providerId || `wa-${crypto.randomUUID()}`;
          conv = await recordOutgoingMessage(
            tenantId,
            req.params.phone,
            { type: 'text', text: bubbleText, timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) },
            'operator',
            isFirstBubble && typeof replyToMessageId === 'string' ? replyToMessageId : undefined,
            undefined,
            outgoingId,
            operatorName
          );
          sentMessageIds.push(outgoingId);
          isFirstBubble = false;
        });
      } else {
        let realMessageId: string | undefined;
        if (channel.provider === 'evolution') {
          realMessageId = await sendEvolutionTextMessage(
            channel.evolutionInstanceName,
            channel.evolutionApiUrl,
            channel.evolutionApiKey,
            req.params.phone,
            text.trim(),
            hasRealProviderId
              ? { id: replyTarget!.id, remoteJid: `${req.params.phone}@s.whatsapp.net`, fromMe: replyTarget!.sender === 'agent', text: replyTarget!.text }
              : undefined
          );
        } else {
          realMessageId = await sendWhatsAppTextMessage(
            channel.metaPhoneNumberId,
            channel.metaAccessToken,
            req.params.phone,
            text.trim(),
            hasRealProviderId ? replyTarget!.id : undefined
          );
        }
        const outgoingId = realMessageId || `wa-${crypto.randomUUID()}`;
        conv = await recordOutgoingMessage(
          tenantId,
          req.params.phone,
          {
            type: 'text',
            text: text.trim(),
            timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
          },
          'operator',
          typeof replyToMessageId === 'string' ? replyToMessageId : undefined,
          undefined,
          outgoingId,
          operatorName
        );
        sentMessageIds.push(outgoingId);
      }
      await resolveOpenEscalationsAfterManualReply(
        tenantId,
        req.params.phone,
        { id: req.user?.id },
        typeof escalationId === 'string' ? escalationId : undefined
      );
      res.json({ success: true, conversation: conv, sentMessageIds });
    } catch (err: any) {
      if (isGeoRestrictedError(err)) await markGeoRestricted(tenantId, req.params.phone, err.message);
      console.error('❌ [Conversas] Falha ao enviar mensagem real:', err.message);
      res.status(502).json({ error: err.message });
    }
  }));

  // Envio de arquivo/foto real (upload do dispositivo do operador, via painel)
  router.post('/api/conversations/:phone/send-media', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { base64, mimeType, filename, caption, deliveryMode } = req.body || {};
    if (!base64 || !mimeType) {
      return res.status(400).json({ error: 'Campos "base64" e "mimeType" são obrigatórios.' });
    }
    const tenantId = tenantOf(req);
    // OGG/Opus fica disponível apenas no ensaio técnico autenticado. O caminho
    // normal de produção continua usando MP3 até a conclusão da prova.
    const isOggOpusProbe = deliveryMode === 'ogg_opus_probe';
    if (isOggOpusProbe && process.env.META_OGG_OPUS_PROBE_ENABLED !== 'true') {
      return res.status(403).json({ error: 'Ensaio OGG/Opus não está habilitado neste ambiente.' });
    }

    try {
      let uploadBase64 = base64;
      let uploadMimeType = mimeType as string;
      let uploadFilename = filename || 'arquivo';
      // TASK-0171 — mesmo raciocínio do /send: resolve pelo número da
      // CONVERSA (pode ser um número de disparo), não do tenant como um todo.
      const conversationPhoneNumberId = await getConversationPhoneNumberId(tenantId, req.params.phone);
      const channel = await resolveCredentialsForConversation(
        tenantId,
        conversationPhoneNumberId,
        { metaAccessToken, metaPhoneNumberId },
        { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
      );
      const isEvolution = channel.provider === 'evolution';
      if (isOggOpusProbe && isEvolution) {
        return res.status(400).json({ error: 'O ensaio OGG/Opus exige um canal Meta Cloud API.' });
      }
      if (typeof mimeType === 'string' && mimeType.startsWith('audio/')) {
        // A Meta reconhece nota de voz somente quando o áudio é OGG/Opus mono
        // e o payload de mensagem contém `audio.voice: true`. MP3 passa a ser
        // um fallback de entrega, não mais o formato padrão desse canal.
        const applyTranscode = async (output: 'ogg_opus' | 'mp3') => {
          const transcoded = await transcodeToWhatsAppVoiceNote(base64, mimeType, output);
          uploadBase64 = transcoded.base64;
          uploadMimeType = transcoded.mimeType;
          uploadFilename = output === 'ogg_opus' ? 'voice-note.ogg' : 'voice-note.mp3';
        };

        await applyTranscode('ogg_opus');

        if (isEvolution) {
          try {
            await sendEvolutionVoiceMessage(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey, req.params.phone, uploadBase64, uploadMimeType);
          } catch (error) {
            console.warn('🎙️ [audioFallback] evolution_ogg_opus_failed', { to: req.params.phone.replace(/\D/g, '').slice(-4), reason: error instanceof Error ? error.message : String(error) });
            await applyTranscode('mp3');
            await sendEvolutionVoiceMessage(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey, req.params.phone, uploadBase64, uploadMimeType);
          }
        } else {
          const sendCurrentAudio = async (diagnosticTag?: string) => {
            const audioBuffer = Buffer.from(uploadBase64, 'base64');
            const mediaId = await sendWhatsAppAudioMessage(
              channel.metaPhoneNumberId,
              channel.metaAccessToken,
              req.params.phone,
              audioBuffer,
              uploadMimeType,
              diagnosticTag
            );
            if (diagnosticTag) {
              console.log('🔬 [audioDiagnostic]', { diagnosticTag, to: req.params.phone.replace(/\D/g, '').slice(-4), mediaId, mimeType: uploadMimeType, bytes: audioBuffer.length });
            }
          };

          try {
            await sendCurrentAudio(isOggOpusProbe ? 'oggOpusProbe' : undefined);
          } catch (error) {
            // A falha cobre tanto rejeição da Meta quanto uma eventual falha de
            // codificação OGG local. Só então entregamos MP3 como contingência.
            console.warn('🎙️ [audioFallback] ogg_opus_failed', { to: req.params.phone.replace(/\D/g, '').slice(-4), reason: error instanceof Error ? error.message : String(error) });
            await applyTranscode('mp3');
            await sendCurrentAudio('audioMp3Fallback');
          }
        }
      } else {
        const cleanBase64 = uploadBase64.replace(/^data:[^;]+;base64,/, '');
        if (isEvolution) {
          await sendEvolutionMediaMessage(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey, req.params.phone, cleanBase64, uploadMimeType, uploadFilename, caption);
        } else {
          const mediaBuffer = Buffer.from(cleanBase64, 'base64');
          const mediaId = await uploadWhatsAppMedia(channel.metaPhoneNumberId, channel.metaAccessToken, mediaBuffer, uploadMimeType, uploadFilename);
          await sendWhatsAppMediaMessage(channel.metaPhoneNumberId, channel.metaAccessToken, req.params.phone, mediaId, uploadMimeType, caption);
        }
      }

      const msgType = uploadMimeType.startsWith('image/') ? 'image' : uploadMimeType.startsWith('audio/') ? 'audio' : 'file';
      // Achado real em produção ("o áudio não fica na conversa"): a Meta
      // recebe o áudio/imagem de verdade, mas nós nunca guardávamos uma
      // cópia — só o texto placeholder ("🎤 Áudio enviado") ficava salvo, e
      // o painel não tinha como tocar de novo depois de recarregar. Gera o
      // id da mensagem ANTES de gravar pra poder salvar a mídia real sob o
      // mesmo id (mesmo bucket/rota já usados pra imagem recebida do
      // cliente, GET /api/media/:messageId).
      const messageId = `wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const conv = await recordOutgoingMessage(
        tenantId,
        req.params.phone,
        {
          type: msgType,
          text: msgType === 'audio' ? '🎤 Áudio enviado' : (caption || `📎 ${filename || 'Arquivo enviado'}`),
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        },
        'operator',
        undefined,
        undefined,
        messageId,
        undefined,
        msgType === 'image' || msgType === 'file' ? 'pending' : undefined
      );
      // Salva a versão JÁ CONVERTIDA (não o webm original) — senão o próprio
      // player de áudio do painel (GET /api/media/:messageId) herdaria o
      // mesmo problema de reprodução que motivou a conversão.
      const mediaStored = await saveMediaImage(supabaseUrl, supabaseKey, messageId, uploadBase64, uploadMimeType);
      if (msgType === 'image' || msgType === 'file') {
        await updateMessageMediaStatus(tenantId, messageId, mediaStored ? 'stored' : 'failed', {
          attempts: 1,
          mimeType: uploadMimeType,
          error: mediaStored ? undefined : 'Upload para o armazenamento de mídia não foi concluído.',
        });
      }
      // Achado real (27/08/2026): áudio ENVIADO pelo operador nunca era
      // transcrito — só o placeholder fixo "🎤 Áudio enviado" ficava salvo
      // pra sempre, diferente do áudio recebido do cliente (webhooks.ts +
      // transcriptionQueue.ts). Como autoReply.ts monta o histórico do
      // agente a partir de message.text, isso era uma brecha real de
      // contexto: uma instrução dada por voz pelo operador nunca chegava ao
      // agente. Mesmo mecanismo já usado em /retry-transcription (acima)
      // pro lado de entrada; aguardado (não fire-and-forget) porque o
      // handler já espera o envio real terminar antes de responder, e assim
      // fica determinístico — uma falha de transcrição nunca derruba a
      // resposta de sucesso, o áudio real já foi entregue ao cliente nesse
      // ponto.
      if (msgType === 'audio') {
        try {
          const outcome = await transcribeAudio(getAi ? getAi() : null, uploadBase64, uploadMimeType, {
            leadName: conv?.name,
            customInstructions: formatKnowledgeBaseForPrompt((await getRuntimeKnowledgeBase(tenantId)).knowledgeBase),
            groqApiKey,
          });
          // Achado real (29/08/2026): sem fala real detectada, transcription
          // vem vazia ("") — gravar isso direto como texto da mensagem
          // sobrescrevia o placeholder "🎤 Áudio enviado" por uma legenda em
          // branco, tão confuso quanto a transcrição alucinada que esse
          // mecanismo existe pra evitar. Mesmo texto/critério já usado em
          // transcriptionQueue.ts (áudio recebido do cliente).
          const hasNoDetectedSpeech = isRealTranscriptionSource(outcome.source) && !outcome.result.transcription?.trim();
          await updateMessageText(tenantId, req.params.phone, messageId, hasNoDetectedSpeech ? '[Áudio sem fala detectável]' : outcome.result.transcription);
        } catch (transcriptionError) {
          console.warn(`⚠️  [Conversas] Falha ao transcrever áudio enviado (messageId=${messageId}):`, (transcriptionError as Error).message);
        }
      }
      // ID exato deste upload: não inferir pela última mensagem da conversa,
      // que pode ter recebido outro envio enquanto a mídia era processada.
      res.json({ success: true, messageId, conversation: conv });
    } catch (err: any) {
      if (isGeoRestrictedError(err)) await markGeoRestricted(tenantId, req.params.phone, err.message);
      console.error('❌ [Conversas] Falha ao enviar mídia real:', err.message);
      res.status(502).json({ error: err.message });
    }
  }));

  // Pro painel saber, antes de abrir o modal, se esse tenant tem canal
  // capaz de postar Status (só Evolution API) — evita deixar o operador
  // preencher tudo pra só descobrir na hora de enviar que não dá.
  router.get('/api/status/available', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const credentials = await resolveCredentialsForTenant(
      tenantOf(req),
      { metaAccessToken, metaPhoneNumberId },
      { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
    );
    res.json({ available: credentials.provider === 'evolution' });
  }));

  // Postar Status/Stories da empresa (pedido real do dono do produto,
  // 12/08/2026: fotos de antes/depois de procedimento já aquecem lead
  // comprovadamente). Só existe pra tenants conectados via Evolution API
  // (Baileys/QR Code) — a Meta Cloud API oficial não tem Status nenhum, então
  // resolveCredentialsForTenant precisa achar provider 'evolution' pra esse
  // tenant, senão não tem como cumprir o pedido.
  router.post('/api/status', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { text, imageBase64, videoBase64, caption, backgroundColor } = req.body || {};
    const hasText = typeof text === 'string' && text.trim();
    const hasImage = typeof imageBase64 === 'string' && imageBase64.trim();
    const hasVideo = typeof videoBase64 === 'string' && videoBase64.trim();
    if (!hasText && !hasImage && !hasVideo) {
      return res.status(400).json({ error: 'Informe um texto, uma imagem ou um vídeo pro Status.' });
    }

    const tenantId = tenantOf(req);
    const credentials = await resolveCredentialsForTenant(
      tenantId,
      { metaAccessToken, metaPhoneNumberId },
      { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
    );
    if (credentials.provider !== 'evolution') {
      return res.status(400).json({ error: 'Esse número está conectado pela Meta Cloud API oficial, que não tem suporte a Status — só tenants conectados via Evolution API (QR Code) podem postar.' });
    }

    try {
      if (hasVideo) {
        await sendEvolutionStatus(credentials.evolutionInstanceName, credentials.evolutionApiUrl, credentials.evolutionApiKey, {
          type: 'video',
          content: videoBase64,
          caption: typeof caption === 'string' && caption.trim() ? caption.trim() : undefined,
        });
      } else if (hasImage) {
        await sendEvolutionStatus(credentials.evolutionInstanceName, credentials.evolutionApiUrl, credentials.evolutionApiKey, {
          type: 'image',
          content: imageBase64,
          caption: typeof caption === 'string' && caption.trim() ? caption.trim() : undefined,
        });
      } else {
        await sendEvolutionStatus(credentials.evolutionInstanceName, credentials.evolutionApiUrl, credentials.evolutionApiKey, {
          type: 'text',
          content: text.trim(),
          backgroundColor: typeof backgroundColor === 'string' && backgroundColor.trim() ? backgroundColor.trim() : undefined,
        });
      }
      res.json({ success: true });
    } catch (err: any) {
      console.error('❌ [Status] Falha ao postar Status via Evolution API:', err.message);
      res.status(502).json({ error: err.message });
    }
  }));

  // Limpa o histórico de mensagens de um número (ex: número de teste), mas
  // mantém o contato/lead — útil pra testes não ficarem contaminados pela
  // memória de conversas anteriores (o agente usa o histórico como contexto).
  router.delete('/api/conversations/:phone/history', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const conv = await clearConversationHistory(tenantOf(req), req.params.phone);
    if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
    res.json({ success: true, conversation: conv });
  }));

  // Exclui o contato inteiro (não só o histórico) — usado quando o operador
  // apaga a conversa da lista. Diferente de /history acima, que só limpa as
  // mensagens e mantém o contato.
  router.delete('/api/conversations/:phone', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const existed = await deleteConversation(tenantOf(req), req.params.phone);
    if (!existed) return res.status(404).json({ error: 'Conversa não encontrada.' });
    res.json({ success: true });
  }));

  router.delete('/api/conversations/:phone/messages/:messageId', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const existed = await deleteMessage(tenantOf(req), req.params.phone, req.params.messageId);
    if (!existed) return res.status(404).json({ error: 'Mensagem não encontrada.' });
    res.json({ success: true });
  }));

  // Encaminha uma mensagem existente pra outro contato (sempre do mesmo
  // tenant — forwardMessage nunca resolve messageId/toPhone fora do
  // tenantId do JWT). Metadado só do painel, não reflete no WhatsApp real.
  router.post('/api/conversations/:phone/messages/:messageId/forward', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { toPhone } = req.body || {};
    if (!toPhone || typeof toPhone !== 'string' || !toPhone.trim()) {
      return res.status(400).json({ error: 'Campo "toPhone" é obrigatório.' });
    }
    const conv = await forwardMessage(tenantOf(req), req.params.messageId, toPhone.trim());
    res.json({ success: true, conversation: conv });
  }));

  // Reage a uma mensagem com um emoji — upsert por ator (reagir de novo
  // troca a reação anterior do mesmo operador, não acumula).
  router.post('/api/conversations/:phone/messages/:messageId/react', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { emoji } = req.body || {};
    if (!emoji || typeof emoji !== 'string') {
      return res.status(400).json({ error: 'Campo "emoji" é obrigatório.' });
    }
    const reactions = await reactToMessage(tenantOf(req), req.params.messageId, emoji, 'agent');
    res.json({ success: true, reactions });
  }));


  // Etiquetas livres por conversa (tipo WhatsApp Business) — características/
  // sinais que se acumulam, complementares ao estágio único do CRM.
  router.post('/api/conversations/:phone/labels', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { label } = req.body || {};
    if (!label || typeof label !== 'string' || !label.trim()) {
      return res.status(400).json({ error: 'Campo "label" é obrigatório.' });
    }
    const tenantId = tenantOf(req);
    const labels = await addLabel(tenantId, req.params.phone, label);
    if (labels === undefined) return res.status(404).json({ error: 'Conversa não encontrada.' });
    try {
      await recordQualityAuditEvent({
        tenantId,
        eventType: 'conversation_label_added',
        source: 'operator_panel',
        entityType: 'conversation',
        entityId: req.params.phone,
        conversationPhone: req.params.phone,
        actorId: req.user?.id,
        payload: { label: label.trim(), labels },
      });
    } catch (err: any) {
      console.warn('⚠️ [Auditoria] Falha ao registrar etiqueta adicionada:', { tenantId, phone: req.params.phone, message: err?.message || err });
    }
    res.json({ success: true, labels });
  }));

  router.delete('/api/conversations/:phone/labels/:label', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const labels = await removeLabel(tenantId, req.params.phone, req.params.label);
    if (labels === undefined) return res.status(404).json({ error: 'Conversa não encontrada.' });
    try {
      await recordQualityAuditEvent({
        tenantId,
        eventType: 'conversation_label_removed',
        source: 'operator_panel',
        entityType: 'conversation',
        entityId: req.params.phone,
        conversationPhone: req.params.phone,
        actorId: req.user?.id,
        payload: { label: req.params.label, labels },
      });
    } catch (err: any) {
      console.warn('⚠️ [Auditoria] Falha ao registrar etiqueta removida:', { tenantId, phone: req.params.phone, message: err?.message || err });
    }
    res.json({ success: true, labels });
  }));

  // Todas as etiquetas distintas já usadas no tenant — sugestões de
  // autocomplete no painel (pra não gerar "Interesada en pestañas" e
  // "Interessada em Pestañas" como duas etiquetas por erro de digitação).
  router.get('/api/conversation-labels', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ labels: await listAllTenantLabels(tenantOf(req)) });
  }));

  // Tela "Gerenciar etiquetas" (pedido real, 20/08/2026): etiqueta não tinha
  // catálogo próprio, só existe como texto solto em cada conversation_labels
  // — sem forma de corrigir um texto digitado errado ou tirar uma etiqueta
  // obsoleta da lista de sugestões sem editar conversa por conversa. Rename e
  // delete abaixo agem em TODAS as conversas do tenant de uma vez.
  router.get('/api/conversation-labels/catalog', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ labels: await listAllTenantLabelsWithUsage(tenantOf(req)) });
  }));

  router.patch('/api/conversation-labels/:label', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { newLabel } = req.body || {};
    if (!newLabel || typeof newLabel !== 'string' || !newLabel.trim()) {
      return res.status(400).json({ error: 'Campo "newLabel" é obrigatório.' });
    }
    const result = await renameLabelForTenant(tenantOf(req), req.params.label, newLabel);
    res.json({ success: true, ...result });
  }));

  router.delete('/api/conversation-labels/:label', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const result = await deleteLabelForTenant(tenantOf(req), req.params.label);
    res.json({ success: true, ...result });
  }));

  // Organização da lista de conversas — arquivar, fixar no topo, silenciar
  // notificações, marcar como não lida manualmente, identificar o lead
  // trocando/adicionando o nome do contato, bloquear a IA pra um lead
  // específico (menu ⋮ de cada conversa no painel — muitos leads reais
  // chegam só com o número de telefone como "nome" porque a Meta só manda
  // o nome de perfil quando o cliente definiu um; e um lead claramente não
  // qualificado/insistente não deveria continuar recebendo resposta
  // automática). Uma rota só pra tudo, em vez de vários endpoints quase
  // idênticos — cada campo do body é opcional, só atualiza o que veio.
  router.patch('/api/conversations/:phone/state', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { archived, pinned, muted, unread, name, aiBlocked, adLead, releaseAiNow } = req.body || {};
    const patch: { archived?: boolean; pinned?: boolean; muted?: boolean; unread?: boolean; name?: string; aiBlocked?: boolean; adLead?: true; releaseAiNow?: true } = {};
    if (typeof archived === 'boolean') patch.archived = archived;
    if (typeof pinned === 'boolean') patch.pinned = pinned;
    if (typeof muted === 'boolean') patch.muted = muted;
    if (typeof unread === 'boolean') patch.unread = unread;
    if (typeof aiBlocked === 'boolean') patch.aiBlocked = aiBlocked;
    if (adLead === true) patch.adLead = true;
    // TASK-0181 (parte 2): botão "Devolver a IA agora" no menu ⋮ da conversa
    // — libera o gate "operador ativo" de webhooks.ts sem precisar esperar
    // os 5min de silêncio (ver conversationStore.ConversationStatePatch.releaseAiNow).
    if (releaseAiNow === true) patch.releaseAiNow = true;
    if (typeof name === 'string') {
      const trimmed = name.trim();
      if (!trimmed) return res.status(400).json({ error: 'Campo "name" não pode ser vazio.' });
      patch.name = trimmed;
    }
    if (Object.keys(patch).length === 0) {
      return res.status(400).json({ error: 'Informe ao menos um campo: archived, pinned, muted, unread, name, aiBlocked, adLead ou releaseAiNow.' });
    }
    const conv = await updateConversationState(tenantOf(req), req.params.phone, patch);
    if (!conv) return res.status(404).json({ error: 'Conversa não encontrada.' });
    res.json({ success: true, conversation: conv });
  }));

  // Envia a foto de exemplo cadastrada na Base de Conhecimento pro serviço
  // indicado — pro operador (ou futuramente o agente) responder com a foto
  // certa quando o lead perguntar sobre aquele procedimento específico.
  router.post('/api/conversations/:phone/send-example-photo', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { productName } = req.body || {};
    if (!productName) return res.status(400).json({ error: 'Campo "productName" é obrigatório.' });
    const tenantId = tenantOf(req);

    const { knowledgeBase: kb } = await getRuntimeKnowledgeBase(tenantId);
    const match = findProductMatch(kb, productName);
    const media = match?.variant?.exampleImageId || match?.variant?.exampleImageBase64 ? match.variant : match?.product;
    if (!media?.exampleImageId && !media?.exampleImageBase64) {
      return res.status(404).json({ error: 'Esse serviço não tem foto de exemplo cadastrada na Base de Conhecimento.' });
    }
    // TASK-0218: resolve o binário via Storage (exampleImageId) com fallback
    // pro Base64 legado inline — mesmo contrato usado em runMidiaTool e
    // firstContactMessage.ts.
    const resolvedPhoto = await resolveKnowledgeBaseImageBinary(
      supabaseUrl,
      supabaseKey,
      tenantId,
      media.exampleImageId,
      media.exampleImageMimeType,
      media.exampleImageBase64,
      'conversations:send-example-photo'
    );
    if (!resolvedPhoto) {
      return res.status(404).json({ error: 'A foto cadastrada não foi encontrada no Storage — tente subir de novo na Base de Conhecimento.' });
    }

    try {
      const mimeType = resolvedPhoto.mimeType;
      const photoBase64 = resolvedPhoto.buffer.toString('base64');
      const conversationPhoneNumberId = await getConversationPhoneNumberId(tenantId, req.params.phone);
      const channel = await resolveCredentialsForConversation(
        tenantId,
        conversationPhoneNumberId,
        { metaAccessToken, metaPhoneNumberId },
        { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
      );
      if (channel.provider === 'evolution') {
        await sendEvolutionMediaMessage(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey, req.params.phone, photoBase64, mimeType, `${productName}.jpg`, productName);
      } else {
        const mediaId = await uploadWhatsAppMedia(channel.metaPhoneNumberId, channel.metaAccessToken, resolvedPhoto.buffer, mimeType, `${productName}.jpg`);
        await sendWhatsAppMediaMessage(channel.metaPhoneNumberId, channel.metaAccessToken, req.params.phone, mediaId, mimeType, productName);
      }

      // Mesmo padrão do /send-media (ver comentário lá): gera o id ANTES de
      // gravar pra poder salvar a imagem real sob o mesmo id — sem isso, o
      // painel tenta buscar a mídia por messageId e nunca encontra nada
      // (achado ao extender o carregamento de imagem real pras mensagens QUE
      // NÓS enviamos, não só as do lead).
      const messageId = `wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const conv = await recordOutgoingMessage(
        tenantId,
        req.params.phone,
        {
          type: 'image',
          text: `📷 Foto de exemplo: ${productName}`,
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        },
        'operator',
        undefined,
        undefined,
        messageId
      );
      await saveMediaImage(supabaseUrl, supabaseKey, messageId, photoBase64, mimeType);
      res.json({ success: true, conversation: conv });
    } catch (err: any) {
      if (isGeoRestrictedError(err)) await markGeoRestricted(tenantId, req.params.phone, err.message);
      console.error('❌ [Conversas] Falha ao enviar foto de exemplo:', err.message);
      res.status(502).json({ error: err.message });
    }
  }));

  // Mesma ideia do /send-example-photo acima, pro vídeo de exemplo — o
  // vídeo não fica inline na base (ver knowledgeBaseVideoStore.ts), então
  // busca o binário do Storage antes de mandar. Não salva uma cópia sob o
  // messageId (diferente da foto): o histórico do painel mostra só o texto
  // placeholder — o vídeo real chega no WhatsApp do cliente, que é o canal
  // que importa aqui; tocar de novo dentro do painel fica pra uma
  // iteração futura se vier a ser pedido.
  router.post('/api/conversations/:phone/send-example-video', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { productName } = req.body || {};
    if (!productName) return res.status(400).json({ error: 'Campo "productName" é obrigatório.' });
    const tenantId = tenantOf(req);

    const { knowledgeBase: kb } = await getRuntimeKnowledgeBase(tenantId);
    const match = findProductMatch(kb, productName);
    const media = match?.variant?.exampleVideoId ? match.variant : match?.product;
    if (!media?.exampleVideoId) {
      return res.status(404).json({ error: 'Esse serviço não tem vídeo de exemplo cadastrado na Base de Conhecimento.' });
    }
    const video = await getKnowledgeBaseVideo(supabaseUrl, supabaseKey, tenantId, media.exampleVideoId);
    if (!video) {
      return res.status(404).json({ error: 'O vídeo cadastrado não foi encontrado no Storage — tente subir de novo na Base de Conhecimento.' });
    }

    try {
      const mimeType = media.exampleVideoMimeType || video.contentType;
      const filename = media.exampleVideoFileName || `${productName}.mp4`;
      const conversationPhoneNumberId = await getConversationPhoneNumberId(tenantId, req.params.phone);
      const channel = await resolveCredentialsForConversation(
        tenantId,
        conversationPhoneNumberId,
        { metaAccessToken, metaPhoneNumberId },
        { evolutionApiUrl, evolutionApiKey, evolutionInstanceName }
      );
      if (channel.provider === 'evolution') {
        await sendEvolutionMediaMessage(channel.evolutionInstanceName, channel.evolutionApiUrl, channel.evolutionApiKey, req.params.phone, video.buffer.toString('base64'), mimeType, filename, productName);
      } else {
        const mediaId = await uploadWhatsAppMedia(channel.metaPhoneNumberId, channel.metaAccessToken, video.buffer, mimeType, filename);
        await sendWhatsAppMediaMessage(channel.metaPhoneNumberId, channel.metaAccessToken, req.params.phone, mediaId, mimeType, productName);
      }

      const conv = await recordOutgoingMessage(
        tenantId,
        req.params.phone,
        {
          type: 'file',
          text: `🎥 Vídeo de exemplo: ${productName}`,
          timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        },
        'operator'
      );
      res.json({ success: true, conversation: conv });
    } catch (err: any) {
      if (isGeoRestrictedError(err)) await markGeoRestricted(tenantId, req.params.phone, err.message);
      console.error('❌ [Conversas] Falha ao enviar vídeo de exemplo:', err.message);
      res.status(502).json({ error: err.message });
    }
  }));

  // Issue #82, item 3: o fluxo de verificação de pagamento (setPaymentVerification
  // abaixo) já existia e funcionava, mas o agendamento/status de pagamento
  // nunca chegava ao frontend pra alguém ver e agir — não existia nenhuma
  // rota GET expondo isso. Achado real em produção: um agendamento com sinal
  // pago ficou preso em "pending_verification" por não ter botão nenhum no
  // produto pra confirmar.
  router.get('/api/conversations/:phone/appointment', authenticateToken, requireAgendaModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const appointment = await getAppointmentForPhone(tenantOf(req), req.params.phone);
    res.json({ appointment: appointment || null });
  }));

  // Issue #182 — agendamento fechado fora da IA (WhatsApp pessoal, telefone,
  // presencial) até aqui era invisível pro sistema inteiro: nenhuma linha em
  // appointments, nenhum lembrete automático, e o comprovante de pagamento
  // do cliente caía num "buraco" (webhooks.ts só marca pending_verification
  // quando já existe um agendamento ativo pra esse telefone). Cria um evento
  // real no Google Calendar (mesmo caminho de criar_agendamento em
  // autoReply.ts) + a linha em appointments com source='manual', pra entrar
  // no mesmo lembrete automático — mas sem disparar Purchase pro Meta CAPI
  // (decisão do dono do produto: sem origem de anúncio rastreável).
  router.post('/api/conversations/:phone/manual-appointment', authenticateToken, requireAgendaModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!calendarConfig) {
      return res.status(503).json({ error: 'Google Calendar não configurado neste servidor.' });
    }
    const tenantId = tenantOf(req);
    const phone = req.params.phone;
    const { serviceName, startIso, endIso, notes, paymentReceived, paymentAmountReceived, amount } = req.body || {};
    if (!serviceName?.trim() || !startIso || !endIso) {
      return res.status(400).json({ error: 'Campos "serviceName", "startIso" e "endIso" são obrigatórios.' });
    }
    // Pedido real (20/08/2026): quando a cliente manda um valor diferente do
    // combinado (ex: seña de Gs 50.000 mas ela transferiu outro valor), o
    // financeiro precisa refletir o valor REAL recebido, não o preço do
    // catálogo — nunca aceita um valor negativo/zero por engano.
    if (paymentAmountReceived !== undefined && !(typeof paymentAmountReceived === 'number' && paymentAmountReceived > 0)) {
      return res.status(400).json({ error: '"paymentAmountReceived", quando informado, precisa ser um número maior que zero.' });
    }
    if (amount !== undefined && !(typeof amount === 'number' && Number.isFinite(amount) && amount >= 0)) {
      return res.status(400).json({ error: '"amount", quando informado, precisa ser um número igual ou maior que zero.' });
    }
    if (paymentReceived === true) {
      const error = paymentInputError(paymentAmountReceived, amount);
      if (error) return res.status(400).json({ error });
    }

    // Mesmo bug real de produção corrigido em autoReply.ts/criar_agendamento
    // (PR #203): um agendamento antigo, já passado, nunca some da tabela
    // sozinho (só cancelar_agendamento limpa, e só no fluxo de <24h) — um
    // cliente recorrente voltando por um serviço novo não pode ser
    // bloqueado por um agendamento que já aconteceu há dias.
    const existing = await getAppointmentForPhone(tenantId, phone);
    const { naive: nowNaiveForCheck } = getNowLocalNaive(BUSINESS_TIMEZONE);
    const existingIsUpcoming = existing && Date.parse(`${existing.endIso}Z`) > Date.parse(`${nowNaiveForCheck}Z`);
    if (existingIsUpcoming) {
      return res.status(409).json({ error: `Este contato já tem um agendamento ativo ("${existing!.summary}" em ${existing!.startIso}).` });
    }

    let disponivel: boolean;
    try {
      disponivel = await checkFreeBusy(tenantId, calendarConfig, startIso, endIso, BUSINESS_TIMEZONE);
    } catch (err: any) {
      return res.status(502).json({ error: `Falha ao verificar disponibilidade na agenda: ${err.message}` });
    }
    if (!disponivel) {
      // TASK-0433 (achado real, pedido direto: "o botão de registrar agora
      // não funciona se já existe o agendamento manual pois ele aparece já
      // agendado mas não tem como marcar que é deste serviço o
      // comprovante"): até aqui, o operador batia nesse 409 e ficava sem
      // nenhum caminho — o evento real que ocupa o horário já existe na
      // agenda (criado manualmente, pela IA, ou direto no Google Calendar),
      // mas nada aqui contava o QUE é esse evento. Busca best-effort o
      // evento que realmente colide (mesma lógica de comparação usada no
      // resync acima) pra o frontend oferecer "vincular a este agendamento
      // existente" (POST link-appointment) em vez de um beco sem saída —
      // nunca deixa essa busca extra derrubar o 409 original.
      let conflictingEvent: { eventId: string; summary: string; startIso: string; endIso: string } | undefined;
      try {
        const startUtcMs = Date.parse(localNaiveToUtcIso(startIso, BUSINESS_TIMEZONE));
        const endUtcMs = Date.parse(localNaiveToUtcIso(endIso, BUSINESS_TIMEZONE));
        const windowMinIso = new Date(startUtcMs - 24 * 60 * 60 * 1000).toISOString();
        const windowMaxIso = new Date(endUtcMs + 24 * 60 * 60 * 1000).toISOString();
        const nearbyEvents = await listUpcomingEvents(tenantId, calendarConfig, windowMinIso, windowMaxIso);
        const overlapping = nearbyEvents.find((ev) => {
          const evStartMs = Date.parse(ev.startIso);
          const evEndMs = ev.endIso ? Date.parse(ev.endIso) : evStartMs;
          return evStartMs < endUtcMs && evEndMs > startUtcMs;
        });
        if (overlapping) {
          conflictingEvent = { eventId: overlapping.id, summary: overlapping.summary, startIso: overlapping.startIso, endIso: overlapping.endIso || overlapping.startIso };
        }
      } catch {
        // melhor esforço — o operador ainda recebe o 409 original, só sem a opção de vincular.
      }
      return res.status(409).json({ error: 'Esse horário já está ocupado na agenda.', conflictingEvent });
    }

    // Observação livre do operador (ex: "cliente pediu produto X junto",
    // "confirmar endereço antes") — some junto da tag fixa que já marca o
    // evento como agendamento manual, não substitui ela.
    const description = typeof notes === 'string' && notes.trim()
      ? `Agendado manualmente pelo operador no painel.\n\n${notes.trim()}`
      : 'Agendado manualmente pelo operador no painel.';

    let eventId: string;
    try {
      eventId = await createCalendarEvent(tenantId, calendarConfig, serviceName.trim(), description, startIso, endIso, BUSINESS_TIMEZONE);
    } catch (err: any) {
      return res.status(502).json({ error: `Falha ao criar o evento na agenda: ${err.message}` });
    }

    // resetPaymentState: true — o caso "já ativo" já foi recusado acima, então
    // isto é sempre um ciclo de pagamento novo (nunca deve herdar payment_status
    // de um agendamento antigo, existente ou não), mesmo raciocínio do PR #203.
    await setAppointmentForPhone(tenantId, phone, { eventId, summary: serviceName.trim(), startIso, endIso, source: 'manual' }, { resetPaymentState: true });

    // TASK-0185 — backup em Google Sheets: agendamento fechado fora do fluxo
    // de WhatsApp (manual, no painel) também precisa refletir "Agendou?"
    // sem esperar a cliente mandar uma mensagem nova.
    const conversationForSheet = await getConversation(tenantId, phone).catch(() => undefined);
    queueLeadSheetSync(tenantId, calendarConfig, {
      phone,
      name: conversationForSheet?.name,
      firstContactIso: conversationForSheet?.messages?.[0]?.timestamp || new Date().toISOString(),
      interest: conversationForSheet?.interest || conversationForSheet?.adHeadline,
      scheduled: true,
    });

    // A central cria uma cobrança pendente já no agendamento confirmado. A
    // referência apt:<eventId> é a mesma usada na aprovação do comprovante,
    // portanto nunca há lançamento duplicado quando o pagamento for baixado.
    if (typeof amount === 'number' && await financialModuleEnabled()) {
      const conversation = await getConversation(tenantId, phone);
      await createFinancialTransaction(tenantId, {
        id: crypto.randomUUID(),
        leadId: phone,
        leadName: conversation?.name || phone,
        leadPhone: phone,
        productName: serviceName.trim(),
        amount,
        paymentMethod: 'Transferência Bancária',
        status: 'pendente',
        date: new Date().toISOString(),
        operatorName: 'Central Agenda & Financeiro',
        channel: 'Agendamento manual',
        sourceRef: `apt:${eventId}`,
        entryType: 'income',
      });
    }

    // Agendamento fechado fora do WhatsApp (ex: presencial, telefone) já pode
    // vir com o comprovante conferido na hora do cadastro — sem isso não
    // havia como marcar isso no painel, e o agendamento ficava indistinguível
    // de um sem pagamento nenhum ainda verificado.
    if (paymentReceived === true) {
      await approveAppointmentPayment(tenantId, phone, req.user!.id, paymentAmountReceived, amount);
    }

    const appointment = await getAppointmentForPhone(tenantId, phone);
    res.status(201).json({ appointment });
  }));

  // TASK-0270 (pedido direto, print da Ficha do Contato de "Noelia Esquivel":
  // "Esta cliente foi agendada pelo google como eu posso vincular o
  // agendamento no sistema para aparecer aqui na ficha de acompanhamento?")
  // — um agendamento criado direto no Google Calendar (fora do WhatsApp, sem
  // passar por criar_agendamento nem pelo manual-appointment acima) nunca
  // gera uma linha em `appointments`, então a Ficha do Contato desse
  // telefone nunca sabe que ele existe ("Agendou? não", sem card em
  // AGENDAMENTOS), mesmo o evento real já estando na agenda e visível na
  // aba Agenda. Diferente do endpoint acima, este NUNCA cria um evento novo
  // (create=duplicaria o evento real que o operador está vinculando) nem
  // chama checkFreeBusy (o evento já ocupa o horário) — só grava o vínculo
  // telefone↔evento já existente, usando o eventId que o painel já tem em
  // mãos (veio da própria listagem de eventos do Google Calendar deste
  // tenant, GET /api/google-calendar/upcoming-events).
  router.post('/api/conversations/:phone/link-appointment', authenticateToken, requireAgendaModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const phone = req.params.phone;
    const { eventId, summary, startIso, endIso } = req.body || {};
    if (!eventId?.trim() || !summary?.trim() || !startIso || !endIso) {
      return res.status(400).json({ error: 'Campos "eventId", "summary", "startIso" e "endIso" são obrigatórios.' });
    }

    // Mesmo guard do manual-appointment: nunca sobrescreve silenciosamente
    // um agendamento ativo diferente já rastreado pra este telefone (evita
    // vincular o evento errado por engano e perder a referência do real).
    const existing = await getAppointmentForPhone(tenantId, phone);
    const { naive: nowNaiveForCheck } = getNowLocalNaive(BUSINESS_TIMEZONE);
    const existingIsUpcoming = existing && existing.eventId !== eventId && Date.parse(`${existing.endIso}Z`) > Date.parse(`${nowNaiveForCheck}Z`);
    if (existingIsUpcoming) {
      return res.status(409).json({ error: `Este contato já tem um agendamento ativo diferente ("${existing!.summary}" em ${existing!.startIso}).` });
    }

    await setAppointmentForPhone(tenantId, phone, { eventId: eventId.trim(), summary: summary.trim(), startIso, endIso, source: 'manual' }, { resetPaymentState: !existing });

    // TASK-0185 — mesmo backup em Google Sheets do manual-appointment: um
    // agendamento vinculado aqui também precisa refletir "Agendou?" sem
    // esperar a cliente mandar mensagem nova.
    const conversationForSheet = await getConversation(tenantId, phone).catch(() => undefined);
    queueLeadSheetSync(tenantId, calendarConfig, {
      phone,
      name: conversationForSheet?.name,
      firstContactIso: conversationForSheet?.messages?.[0]?.timestamp || new Date().toISOString(),
      interest: conversationForSheet?.interest || conversationForSheet?.adHeadline,
      scheduled: true,
    });

    const appointment = await getAppointmentForPhone(tenantId, phone);
    res.status(200).json({ appointment });
  }));

  // TASK-0292 (pedido direto, print da Ficha do Contato — "este campo não
  // está conectado a agenda, e eu não consigo editar pois a cliente
  // remarcou"): `appointments` guarda só um snapshot (startIso/endIso) do
  // evento vinculado ao telefone, atualizado apenas pelos fluxos acima
  // (criar/remarcar pela IA, manual-appointment, link-appointment). Se o
  // reagendamento aconteceu por qualquer OUTRO canal (ex.: editar o evento
  // direto no Google Calendar, fora deste app), essa linha fica congelada no
  // horário antigo e a Ficha (100% leitura) não tinha nenhum jeito de
  // corrigir. Busca o estado ATUAL do mesmo eventId já rastreado numa janela
  // ampla (não limitada ao mês em exibição na Agenda) e realinha — nunca cria
  // evento novo nem toca em pagamento (é o mesmo agendamento, só corrigindo
  // o rastreamento).
  router.post('/api/conversations/:phone/appointment/resync', authenticateToken, requireAgendaModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const phone = req.params.phone;
    const existing = await getAppointmentForPhone(tenantId, phone);
    if (!existing?.eventId) {
      return res.status(400).json({ error: 'Nenhum agendamento vinculado a este contato para ressincronizar.' });
    }
    if (!calendarConfig) {
      return res.status(503).json({ error: 'Google Calendar não configurado neste servidor.' });
    }

    const timeMinIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const timeMaxIso = new Date(Date.now() + 180 * 24 * 60 * 60 * 1000).toISOString();
    let liveEvents;
    try {
      liveEvents = await listUpcomingEvents(tenantId, calendarConfig, timeMinIso, timeMaxIso);
    } catch (err: any) {
      return res.status(502).json({ error: `Falha ao consultar a agenda: ${err.message}` });
    }

    const found = liveEvents.find((ev) => ev.id === existing.eventId);
    if (!found) {
      return res.status(404).json({ error: 'Evento não encontrado na agenda — pode ter sido excluído ou movido para fora da janela de busca.' });
    }

    const foundEndIso = found.endIso || existing.endIso;
    const changed = found.summary !== existing.summary || found.startIso !== existing.startIso || foundEndIso !== existing.endIso;
    if (changed) {
      await setAppointmentForPhone(tenantId, phone, {
        eventId: existing.eventId,
        summary: found.summary,
        startIso: found.startIso,
        endIso: foundEndIso,
        source: existing.source,
      }, { resetPaymentState: false });
    }

    const appointment = await getAppointmentForPhone(tenantId, phone);
    res.status(200).json({ appointment, changed });
  }));

  /**
   * Achado real em produção (19/08/2026, pedido direto do dono do produto):
   * o fluxo real de venda (WhatsApp → agendamento → comprovante aprovado) e
   * o Financeiro eram dois sistemas paralelos — confirmar um pagamento
   * (por qualquer um dos 3 caminhos abaixo) só atualizava o agendamento,
   * nunca virava um registro financeiro. A única forma de uma venda real
   * aparecer no Financeiro era o operador digitar tudo de novo
   * manualmente. Cria a transação automaticamente quando o comprovante é
   * aprovado, usando o preço real da Base de Conhecimento pelo nome do
   * serviço (nunca inventa valor — 0 quando o nome não bate com nenhum
   * produto do catálogo, ex: agendamento manual com descrição livre).
   *
   * Chamada pelos 3 pontos que hoje marcam um pagamento como 'verified':
   * o card de Escalonamentos (POST /api/escalations/:id/resolve-payment —
   * o caminho REAL, o único com botão no painel desde 12/08/2026, ver
   * comentário acima de verify-payment abaixo), o cadastro manual de
   * agendamento com "pagamento já recebido" marcado
   * (POST /api/conversations/:phone/manual-appointment), e o próprio
   * verify-payment abaixo (sem botão no painel hoje, mas mantido como
   * caminho de API — não removido por precaução).
   *
   * `sourceRef` (o eventId do Calendar, único por definição) faz a
   * constraint única (tenant_id, source_ref) da migration 0037 proteger
   * contra duplicar numa reentrega/retry — o erro de duplicidade é
   * engolido em silêncio (isDuplicateSourceRefError); qualquer outro erro
   * só loga, nunca derruba a resposta da ação principal que o operador
   * pediu (o registro financeiro é um efeito colateral, não pode bloquear
   * o fluxo real de pagamento).
   *
   * Achado real em produção (01/09/2026): o CRM (server/routes/crm.ts) e este
   * fluxo de pagamento eram dois sistemas paralelos — confirmar uma seña aqui
   * nunca refletia no estágio do lead no CRM, então leads com pagamento real
   * confirmado ficavam parados em 'novo'/'contato'/'proposta' a menos que um
   * operador voltasse pro CRM e marcasse 'ganho' manualmente (o que raramente
   * acontecia, já que o pagamento já tinha sido resolvido por outro caminho).
   * Por isso, depois de confirmar o pagamento com sucesso, avança o lead pro
   * estágio 'ganho' do CRM diretamente (upsertCrmLeadState) — sem chamar
   * recordFinancialTransactionForWonDeal (server/routes/crm.ts), que criaria
   * uma segunda transação financeira 'pendente' duplicada; o registro
   * financeiro real já foi feito acima. Mesmo padrão de tolerância a falha do
   * resto da função: erro no CRM só loga, nunca derruba a confirmação real do
   * pagamento.
   */
  /**
   * TASK-0421 (achado real, tenant Monique, "Johana Orue"): uma pré-reserva
   * feita pela IA fica SEM evento real no Calendar até aqui — a aprovação
   * do comprovante pelo operador é o gatilho real pra criar o evento de
   * verdade (issue #289). Esse trecho existia SÓ dentro de
   * /api/conversations/:phone/verify-payment — mas nenhum botão do painel
   * chama esse endpoint desde a unificação da verificação de pagamento
   * dentro do card de Escalonamentos (12/08/2026, ver resolve-payment
   * abaixo), que foi escrito depois e nunca ganhou esta mesma lógica.
   * Resultado real: pagamento aprovado pelo único botão que existe no
   * painel marcava `payment_status = 'verified'` sem NUNCA bloquear o
   * horário de verdade no Google Calendar da tenant — risco real de
   * overbooking, silencioso (nenhum erro aparecia pro operador; o registro
   * financeiro automático também falhava calado, porque depende do
   * `eventId` como referência estável de dedupe). Extraído aqui como
   * função compartilhada pra nunca mais divergir entre os dois caminhos
   * que aprovam pagamento — reconsulta disponibilidade na hora (o horário
   * pode ter sido ocupado por outra coisa nesse meio-tempo, ex: um
   * agendamento manual do próprio operador) antes de criar o evento.
   * Não faz nada (retorna sem lançar) quando o appointment já tem eventId.
   */
  async function ensureCalendarEventForApprovedPayment(tenantId: string, phone: string, appointment: TrackedAppointment): Promise<void> {
    if (appointment.eventId) return;
    if (!calendarConfig) {
      throw Object.assign(new Error('Google Calendar não configurado neste servidor — não é possível criar o evento real.'), { statusCode: 503 });
    }
    let disponivel: boolean;
    try {
      disponivel = await checkFreeBusy(tenantId, calendarConfig, appointment.startIso, appointment.endIso, BUSINESS_TIMEZONE);
    } catch (err: any) {
      throw Object.assign(new Error(`Falha ao verificar disponibilidade na agenda: ${err.message}`), { statusCode: 502 });
    }
    if (!disponivel) {
      throw Object.assign(new Error(`O horário reservado (${appointment.startIso}) ficou ocupado enquanto o pagamento era analisado — combine um novo horário com o cliente antes de aprovar.`), { statusCode: 409 });
    }
    let eventId: string;
    try {
      eventId = await createCalendarEvent(tenantId, calendarConfig, appointment.summary, 'Confirmado pelo agente após aprovação do comprovante de pagamento.', appointment.startIso, appointment.endIso, BUSINESS_TIMEZONE);
    } catch (err: any) {
      throw Object.assign(new Error(`Falha ao criar o evento na agenda: ${err.message}`), { statusCode: 502 });
    }
    await attachCalendarEventToHold(tenantId, phone, eventId);
  }

  function paymentSummary(transaction?: FinancialTransactionRecord) {
    if (!transaction?.verifiedPaymentAt) return undefined;
    const total = transaction.appointmentTotalAmount;
    return {
      amountReceived: transaction.amount,
      totalAmount: total ?? null,
      remainingAmount: total === undefined ? null : Math.max(0, Number((total - transaction.amount).toFixed(2))),
    };
  }

  async function recordFinancialTransactionForVerifiedPayment(
    tenantId: string,
    phone: string,
    appointment: TrackedAppointment,
    amount: number,
    statedTotal?: number,
  ): Promise<FinancialTransactionRecord | undefined> {
    if (!(await financialModuleEnabled())) return undefined;
    if (!appointment.eventId) throw paymentConflict('Vincule o agendamento à agenda antes de baixar o comprovante.');

    const sourceRef = `apt:${appointment.eventId}`;
    const read = async () => (await listFinancialTransactionsBySourceRefs(tenantId, [sourceRef]))[0];
    function assertSameReceipt(existing?: FinancialTransactionRecord) {
      if (existing?.verifiedPaymentAt && existing.amount === amount
        && (statedTotal === undefined || existing.appointmentTotalAmount === statedTotal)) return existing;
      throw paymentConflict('Já existe um lançamento para este comprovante. Confira no Financeiro sem repetir a baixa.');
    }

    const existing = await read();
    if (existing && (existing.verifiedPaymentAt || !['pendente', 'atrasado'].includes(existing.status))) {
      return assertSameReceipt(existing);
    }
    // O valor de uma cobrança aberta é o que foi efetivamente combinado, não
    // o preço atual do catálogo. Sem confirmação humana nem cobrança, total desconhecido.
    const total = statedTotal ?? (isPaymentAmount(existing?.amount) ? existing.amount : undefined);
    if (total !== undefined && total < amount) {
      throw paymentConflict('O valor recebido supera o total da cobrança. Confira o total acordado antes de aprovar.');
    }
    const verifiedAt = new Date().toISOString();

    if (existing) {
      const updated = await confirmPendingAppointmentTransaction(tenantId, sourceRef, amount, total, verifiedAt);
      return updated ?? assertSameReceipt(await read());
    }

    const conversation = await getConversation(tenantId, phone, { onlyName: true });
    try {
      return await createFinancialTransaction(tenantId, {
        id: crypto.randomUUID(),
        leadId: phone,
        leadName: conversation?.name || phone,
        leadPhone: phone,
        productName: appointment.summary,
        amount,
        appointmentTotalAmount: total,
        verifiedPaymentAt: verifiedAt,
        paymentMethod: 'Transferência Bancária',
        status: 'pago',
        date: verifiedAt,
        operatorName: 'Automático (comprovante aprovado)',
        channel: appointment.source === 'manual' ? 'Agendamento manual' : 'WhatsApp',
        sourceRef,
        entryType: 'income',
      });
    } catch (err) {
      if (!isDuplicateSourceRefError(err)) throw err;
      return assertSameReceipt(await read());
    }
  }

  /** Ambos os atalhos de aprovação têm a mesma regra e nunca rebaixam nem regravam um pagamento confirmado. */
  async function approveAppointmentPayment(
    tenantId: string, phone: string, operatorId: string, amount: number, total?: number,
  ) {
    return runExclusiveForTenant(tenantId, async () => {
      const before = await getAppointmentForPhone(tenantId, phone);
      if (!before) return undefined;
      if (before.paymentStatus === 'verified' || before.paymentStatus === 'confirmed') {
        const existing = before.eventId && await financialModuleEnabled()
          ? (await listFinancialTransactionsBySourceRefs(tenantId, [`apt:${before.eventId}`]))[0]
          : undefined;
        if (existing?.verifiedPaymentAt && (existing.amount !== amount || (total !== undefined && existing.appointmentTotalAmount !== total))) {
          throw paymentConflict('Pagamento já verificado com outro valor. Confira no Financeiro sem repetir a baixa.');
        }
        return { appointment: before, payment: paymentSummary(existing), alreadyVerified: true };
      }
      await ensureCalendarEventForApprovedPayment(tenantId, phone, before);
      const appointmentWithEvent = before.eventId ? before : await getAppointmentForPhone(tenantId, phone);
      if (!appointmentWithEvent?.eventId) throw paymentConflict('O evento ainda não foi vinculado; confira a agenda.');
      // Uma falha financeira não pode ser apresentada como pagamento aprovado.
      // Se a baixa tiver gravado antes de uma falha na etapa seguinte, o sourceRef
      // e o valor conferido permitem repetir sem reescrever ou duplicar.
      const transaction = await recordFinancialTransactionForVerifiedPayment(tenantId, phone, appointmentWithEvent, amount, total);
      const appointment = await setPaymentVerification(tenantId, phone, 'verified', operatorId);
      if (!appointment) throw paymentConflict('O agendamento mudou durante a aprovação. Confira antes de tentar novamente.');
      if (transaction) {
        try {
          await upsertCrmLeadState(tenantId, phone, { stage: 'ganho' });
        } catch (err) {
          console.warn('⚠️ [CRM] Falha ao avançar lead após pagamento verificado:', (err as Error)?.message || err);
        }
      }
      return { appointment, payment: paymentSummary(transaction), alreadyVerified: false };
    });
  }

  async function rejectAppointmentPayment(tenantId: string, phone: string, operatorId: string) {
    return runExclusiveForTenant(tenantId, async () => {
      const before = await getAppointmentForPhone(tenantId, phone);
      if (!before) return undefined;
      if (before.paymentStatus === 'verified' || before.paymentStatus === 'confirmed') {
        throw paymentConflict('Este pagamento já foi aprovado. Faça a conciliação com o Financeiro.');
      }
      if (before.eventId && await financialModuleEnabled()) {
        const [existing] = await listFinancialTransactionsBySourceRefs(tenantId, [`apt:${before.eventId}`]);
        if (existing?.status === 'pago' || existing?.verifiedPaymentAt) {
          throw paymentConflict('Já existe uma baixa vinculada a este agendamento. Confira no Financeiro.');
        }
      }
      const appointment = await setPaymentVerification(tenantId, phone, 'rejected', operatorId);
      if (!appointment) return undefined;
      return { appointment, calendarReleased: await releaseSlotOnRejectedPayment(tenantId, phone, appointment) };
    });
  }

  async function recordPaymentDecisionAudit(tenantId: string, phone: string, status: 'verified' | 'rejected', operatorId: string, appointment: TrackedAppointment): Promise<void> {
    try {
      await recordQualityAuditEvent({
        tenantId,
        eventType: 'payment_receipt_reviewed',
        source: 'operator_payment_review',
        entityType: 'appointment',
        entityId: appointment.eventId || phone,
        conversationPhone: phone,
        actorId: operatorId,
        payload: {
          decision: status,
          paymentStatus: appointment.paymentStatus || null,
          paymentProofMessageId: appointment.paymentProofMessageId || null,
          requiresHumanReview: false,
        },
      });
    } catch (err: any) {
      // Auditoria não pode desfazer uma decisão financeira já confirmada.
      console.warn('⚠️ [Auditoria] Falha ao registrar decisão do comprovante:', { tenantId, phone, message: err?.message || err });
    }
  }

  // Etapa 8 (fluxo de verificação de pagamento) — marca o comprovante que
  // chegou (webhooks.ts já grava pending_verification automaticamente
  // quando uma imagem chega com agendamento ativo sem comprovante ainda)
  // como verificado (bate com o valor/seña combinado) ou rejeitado. A IA
  // nunca chama isso — só o operador humano decide, e o agente
  // (autoReply.ts, runAgendamentoTools) lê o resultado no próximo turno pra
  // saber se já pode confirmar o turno pro cliente.
  //
  // Achado real (pedido do dono do produto, 12/08/2026): o botão
  // "Confirmar"/"Rejeitar" que chamava ESTE endpoint direto da conversa
  // (WhatsAppLeadsSim.tsx) foi removido — virava um segundo lugar
  // desconectado do escalonamento que webhooks.ts já cria automaticamente
  // pro mesmo comprovante, e confirmar por ali não avisava o cliente do
  // motivo. Unificado no card de Escalonamentos (kind: 'payment_proof' —
  // EscalationsPanel.tsx, App.tsx handleResolvePaymentEscalation), que
  // chama POST /api/escalations/:id/resolve-payment abaixo, não este.
  // Hoje NENHUM botão do painel chama este endpoint diretamente — mantido
  // como caminho de API (coberto por testes, ver
  // conversationsVerifyPayment*.test.ts) por precaução, não removido.
  router.post('/api/conversations/:phone/verify-payment', authenticateToken, requireAgendaModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { status, amountReceived, overrideAmount, totalAmount } = req.body || {};
    if (status !== 'verified' && status !== 'rejected') {
      return res.status(400).json({ error: 'Campo "status" precisa ser "verified" ou "rejected".' });
    }
    const received = amountReceived ?? overrideAmount; // compatibilidade com o painel da conversa
    if (status === 'verified') {
      const error = paymentInputError(received, totalAmount);
      if (error) return res.status(400).json({ error });
    }
    const operatorId = req.user?.id;
    if (!operatorId) return res.status(401).json({ error: 'Sessão sem operador identificado.' });

    const tenantId = tenantOf(req);
    const phone = req.params.phone;
    try {
      if (status === 'verified') {
        const approval = await approveAppointmentPayment(tenantId, phone, operatorId, received, totalAmount);
        if (!approval) return res.status(404).json({ error: 'Nenhum agendamento ativo encontrado pra este contato.' });
        if (!approval.alreadyVerified) await recordPaymentDecisionAudit(tenantId, phone, status, operatorId, approval.appointment);
        return res.json({ success: true, ...approval, calendarReleased: false });
      }
      const rejection = await rejectAppointmentPayment(tenantId, phone, operatorId);
      if (!rejection) return res.status(404).json({ error: 'Nenhum agendamento ativo encontrado pra este contato.' });
      await recordPaymentDecisionAudit(tenantId, phone, status, operatorId, rejection.appointment);
      return res.json({ success: true, ...rejection });
    } catch (err: any) {
      if (!err.statusCode) console.warn('⚠️ [Financeiro] Falha ao concluir a verificação:', err.message);
      return res.status(err.statusCode || 502).json({ error: err.statusCode ? err.message : 'Não foi possível concluir a verificação. Confira a agenda e o Financeiro antes de repetir.' });
    }
  }));

  // Status do agente automático (Epic 1.3 — pausar/restringir horário) +
  // modo "somente anúncios" (pedido real, 14/08/2026) + modo "somente
  // leads" (TASK-0411/TASK-0412, pedido real, 14/09/2026 — ver agentStatus.ts).
  router.get('/api/agent-status', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const [status, adsOnly, adTriggerMessages, leadsOnly] = await Promise.all([getAgentStatus(tenantId), isAdsOnlyMode(tenantId), getAdTriggerMessages(tenantId), isLeadsOnlyMode(tenantId)]);
    res.json({ status, adsOnly, adTriggerMessages, leadsOnly });
  }));

  router.post('/api/agent-status', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { status, adsOnly, adTriggerMessages, leadsOnly } = req.body || {};
    const tenantId = tenantOf(req);
    try {
      if (status !== undefined) await setAgentStatus(tenantId, status as AgentStatus);
      if (typeof adsOnly === 'boolean') await setAdsOnlyMode(tenantId, adsOnly);
      if (typeof leadsOnly === 'boolean') await setLeadsOnlyMode(tenantId, leadsOnly);
      if (Array.isArray(adTriggerMessages)) {
        if (!adTriggerMessages.every((m) => typeof m === 'string')) {
          return res.status(400).json({ error: 'adTriggerMessages precisa ser uma lista de textos.' });
        }
        await setAdTriggerMessages(tenantId, adTriggerMessages.map((m) => m.trim()).filter(Boolean));
      }
      const [newStatus, newAdsOnly, newAdTriggerMessages, newLeadsOnly] = await Promise.all([getAgentStatus(tenantId), isAdsOnlyMode(tenantId), getAdTriggerMessages(tenantId), isLeadsOnlyMode(tenantId)]);
      res.json({ status: newStatus, adsOnly: newAdsOnly, adTriggerMessages: newAdTriggerMessages, leadsOnly: newLeadsOnly });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  }));

  // Base de conhecimento real do agente (objetivo, regras, preços, FAQ) —
  // usada como contexto nos prompts de resposta automática. TASK-0327: fonte
  // única é getRuntimeKnowledgeBase (composição dos 8 documentos tipados
  // publicados) — a tabela legada `knowledge_base` (blob jsonb por tenant)
  // foi eliminada; escrever/editar a Base de Conhecimento agora passa sempre
  // pelo editor tipado (draft + publicação, ver as rotas
  // /api/knowledge-base/documents/:type/* abaixo).
  //
  // Cache condicional por ETag (pedido direto de chat, 25/08/2026 —
  // incidente real de cota do Supabase: a Base de Conhecimento da Monique
  // sozinha pesa ~12MB, quase tudo foto de exemplo de produto inline em
  // base64, e essa rota é chamada de novo — inteira — toda vez que a tela
  // do painel abre/recarrega. Sem lead real nenhum ainda, só recarregar o
  // painel repetidas vezes durante desenvolvimento/teste já bastou pra
  // estourar a cota gratuita de saída (egress) do projeto.
  //
  // O ETag não pode mais vir de `updated_at` (não existe mais uma única
  // linha/timestamp — a fonte é a composição de 8 documentos tipados) —
  // é um hash do CONTEÚDO devolvido, o que mantém a mesma finalidade
  // (evitar reenviar o corpo de ~12MB quando nada mudou).
  router.get('/api/knowledge-base', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { knowledgeBase } = await getRuntimeKnowledgeBase(tenantOf(req));

    const etag = `"kb-${crypto.createHash('sha256').update(JSON.stringify(knowledgeBase)).digest('hex').slice(0, 32)}"`;
    res.setHeader('ETag', etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    // Sem isso, o cache HTTP do navegador (que não varia por header custom
    // por padrão) podia devolver a Base de Conhecimento do tenant ERRADO
    // pra um saas_admin depois de trocar de empresa no seletor — mesma
    // classe de bug real já documentada (Header.tsx, achado 15/08/2026):
    // X-Tenant-Id é o único jeito de saas_admin apontar pra outro tenant
    // sem logar de novo (ver resolveTenantId em tenantContext.ts).
    res.setHeader('Vary', 'Authorization, X-Tenant-Id');
    if (req.headers['if-none-match'] === etag) {
      return res.status(304).end();
    }
    res.json({ knowledgeBase: knowledgeBase || null });
  }));

  // ISSUE-0096 / PR2 — API administrativa de documentos tipados. Por conter
  // rascunhos internos,
  // toda a superfície é exclusiva de admin/saas_admin.
  router.get('/api/knowledge-base/documents', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    try {
      res.json({ documents: await listKnowledgeBaseDocumentStates(tenantOf(req)) });
    } catch (error) {
      return sendKnowledgeBaseDocumentError(res, error);
    }
  }));

  router.get('/api/knowledge-base/documents/:documentType', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    try {
      const documentType = parseKnowledgeBaseDocumentType(req.params.documentType);
      res.json(await getKnowledgeBaseDocumentState(tenantOf(req), documentType));
    } catch (error) {
      return sendKnowledgeBaseDocumentError(res, error);
    }
  }));

  router.put('/api/knowledge-base/documents/:documentType/draft', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    try {
      const documentType = parseKnowledgeBaseDocumentType(req.params.documentType);
      const document = await saveKnowledgeBaseDocumentDraft(tenantOf(req), documentType, req.body?.data, req.user!.id);
      res.json({ document });
    } catch (error) {
      return sendKnowledgeBaseDocumentError(res, error);
    }
  }));

  router.post('/api/knowledge-base/documents/:documentType/publish', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    try {
      const documentType = parseKnowledgeBaseDocumentType(req.params.documentType);
      const document = await publishKnowledgeBaseDocument(tenantOf(req), documentType, req.user!.id);
      res.json({ document });
    } catch (error) {
      return sendKnowledgeBaseDocumentError(res, error);
    }
  }));

  router.get('/api/knowledge-base/documents/:documentType/events', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    try {
      const documentType = parseKnowledgeBaseDocumentType(req.params.documentType);
      res.json({ events: await listKnowledgeBaseDocumentEvents(tenantOf(req), documentType) });
    } catch (error) {
      return sendKnowledgeBaseDocumentError(res, error);
    }
  }));

  // Camada 1 (regras universais) por tenant (18/08/2026) — leitura sempre
  // mostra o texto EFETIVO em vigor pra este tenant (a cópia própria se
  // existir, senão a Camada 1 global herdada), pra o admin nunca duplicar
  // ou entrar em conflito com uma regra que já está coberta ali. Edição
  // exige a senha do próprio admin de novo (não é a senha de login válida
  // pra sempre — só confirma que é a mesma pessoa autenticada tentando
  // mudar uma regra que afeta TODO o comportamento de segurança do agente
  // deste tenant), e cria uma cópia independente que nunca mais herda
  // mudança futura da Camada 1 global (decisão do dono do produto).
  router.get('/api/tenant-prompt-layer', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await getTenantPromptLayerRow(tenantOf(req)));
  }));

  router.put('/api/tenant-prompt-layer', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { content, currentPassword } = req.body || {};
    if (typeof content !== 'string' || !content.trim()) {
      return res.status(400).json({ error: 'Campo "content" é obrigatório.' });
    }
    if (typeof currentPassword !== 'string' || !currentPassword) {
      return res.status(400).json({ error: 'Confirme sua senha atual pra salvar esta mudança.' });
    }
    const { data: operator, error } = await getDb().from('operators').select('password_hash').eq('id', req.user!.id).maybeSingle();
    if (error || !operator) return res.status(401).json({ error: 'Sessão inválida — faça login de novo.' });
    const validPassword = await bcrypt.compare(currentPassword, operator.password_hash as string);
    if (!validPassword) return res.status(401).json({ error: 'Senha incorreta.' });

    await setTenantPromptLayer(tenantOf(req), content, req.user!.id);
    res.json(await getTenantPromptLayerRow(tenantOf(req)));
  }));

  // "Restaurar padrão" — apaga a cópia própria, volta a herdar a Camada 1
  // global (inclusive mudanças futuras) a partir de agora.
  router.delete('/api/tenant-prompt-layer', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    await clearTenantPromptLayer(tenantOf(req));
    res.json(await getTenantPromptLayerRow(tenantOf(req)));
  }));

  // TASK-0330 — auditoria SOMENTE LEITURA do prompt real mandado ao Gemini
  // (Camada 1 fixa + Camada 3 Base de Conhecimento, já combinadas
  // idênticas ao que o especialista de verdade usa; Camada 4 real da
  // conversa quando `phone` é informado). Pedido direto: depois de eliminar
  // a rota de salvar a KB inteira (TASK-0327), o dono do produto precisava
  // de outro jeito de conferir "quais informações estão chegando e como
  // estão chegando no agente" — nunca escreve nada, só lê e reaproveita a
  // mesma montagem de prompt do turno real (getPromptAuditView).
  const VALID_AUDIT_AGENTS: AgentType[] = ['triagem', 'faq', 'agendamento', 'reclamacao'];
  router.get('/api/tenant-prompt-audit', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const agent = req.query.agent as string;
    if (!VALID_AUDIT_AGENTS.includes(agent as AgentType)) {
      return res.status(400).json({ error: `Campo "agent" precisa ser um destes: ${VALID_AUDIT_AGENTS.join(', ')}.` });
    }
    const phone = typeof req.query.phone === 'string' && req.query.phone.trim() ? req.query.phone.trim() : undefined;
    res.json(await getPromptAuditView(tenantOf(req), agent as AgentType, phone));
  }));

  // Horário de funcionamento real do tenant (tabela `tenants`, não a base de
  // conhecimento) — até aqui só existia via SQL direto; o agendamento
  // automático (autoReply.ts/googleCalendar.ts) já dependia disso pra nunca
  // oferecer horário fora do expediente, mas o operador não tinha como ver
  // nem editar. Mesmo padrão de autenticação/tenant-escopo das rotas de
  // knowledge-base acima.
  router.get('/api/business-hours', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ businessHours: await getTenantBusinessHours(tenantOf(req)) });
  }));

  router.post('/api/business-hours', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { businessHours } = req.body || {};
    if (!validateBusinessHours(businessHours)) {
      return res.status(400).json({ error: 'Campo "businessHours" inválido — cada dia precisa de open/close em formato "HH:mm", com close depois de open.' });
    }
    await setTenantBusinessHours(tenantOf(req), businessHours);
    res.json({ success: true });
  }));

  // Número que recebe os alertas operacionais reais (agente pausado/conexão
  // caiu/erro de sistema) via WhatsApp + preferência por tipo — até aqui só
  // dava pra configurar via SQL direto no Supabase (achado real: alerta de
  // um tenant chegando no número de outro). Mesmo padrão de autenticação/
  // tenant-escopo de /api/business-hours acima. Ver
  // server/services/tenantProfileStore.ts pra por que só estes 3 tipos.
  router.get('/api/alert-settings', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json(await getTenantAlertSettings(tenantOf(req)));
  }));

  router.post('/api/alert-settings', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { adminAlertPhone, preferences } = req.body || {};
    if (adminAlertPhone !== undefined && !validateAdminAlertPhone(adminAlertPhone)) {
      return res.status(400).json({ error: 'Campo "adminAlertPhone" inválido — use só o número com código do país (8 a 15 dígitos), ou null pra remover.' });
    }
    if (preferences !== undefined && !validateAlertPreferences(preferences)) {
      return res.status(400).json({ error: 'Campo "preferences" inválido — cada chave precisa ser um tipo de alerta reconhecido com valor true/false.' });
    }
    await setTenantAlertSettings(tenantOf(req), { adminAlertPhone, preferences });
    res.json(await getTenantAlertSettings(tenantOf(req)));
  }));

  // TASK-0399 (12/09/2026): mensagens automáticas pro CLIENTE FINAL (não pro
  // dono do tenant, isso é /api/alert-settings acima) — lembrete de
  // agendamento, retomada de conversa parada e reengajamento automático do
  // funil, hoje configuráveis por tenant (server/services/tenantProfileStore.ts).
  // Rota separada de /api/alert-settings de propósito: contrato bem
  // diferente (objetos aninhados com números/horário, não só booleano).
  router.get('/api/customer-notification-settings', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ preferences: await getTenantCustomerNotificationPreferences(tenantOf(req)) });
  }));

  router.post('/api/customer-notification-settings', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { preferences } = req.body || {};
    if (!validateCustomerNotificationPreferences(preferences)) {
      return res.status(400).json({ error: 'Campo "preferences" inválido — confira os tipos/faixas de cada campo (horários "HH:mm", números dentro da faixa permitida).' });
    }
    await setTenantCustomerNotificationPreferences(tenantOf(req), preferences);
    res.json({ preferences: await getTenantCustomerNotificationPreferences(tenantOf(req)) });
  }));

  // Catálogo público (contato + opt-in) — até aqui só dava pra configurar
  // via SQL direto no Supabase. Achado real (23/08/2026): a config publicada
  // pra Monique acabou presa no tenant errado — o slug "monique" tinha sido
  // reaproveitado por outro tenant num rename anterior, e quem editou via
  // SQL direto (sem essa tela) não tinha como perceber. Uma rota escopada
  // por `tenantOf(req)` (nunca por slug/id vindo do cliente) elimina essa
  // classe de erro. Mesmo padrão de autenticação/tenant-escopo das rotas de
  // knowledge-base/business-hours acima.
  router.get('/api/public-catalog-settings', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { data, error } = await getDb()
      .from('tenants')
      .select('slug, public_catalog_enabled, public_catalog_slug_locked, public_whatsapp_phone, public_instagram_url, public_location_maps_url, public_address, public_hours_label, public_whatsapp_message_general, public_whatsapp_message_product')
      .eq('id', tenantOf(req))
      .maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    res.json({
      slug: data?.slug || null,
      // Enquanto false, a tela deixa o próprio admin do tenant personalizar o
      // slug (com preview + confirmação) antes da 1ª ativação — depois de
      // true (migration 0062), o slug nunca mais pode mudar, nem desligando
      // o catálogo (ver PUT abaixo e PATCH /api/admin/tenants/:id).
      slugLocked: data?.public_catalog_slug_locked === true,
      enabled: data?.public_catalog_enabled === true,
      whatsappPhone: data?.public_whatsapp_phone || '',
      instagramUrl: data?.public_instagram_url || '',
      locationMapsUrl: data?.public_location_maps_url || '',
      address: data?.public_address || '',
      hoursLabel: data?.public_hours_label || '',
      whatsappMessageGeneral: data?.public_whatsapp_message_general || '',
      whatsappMessageProduct: data?.public_whatsapp_message_product || '',
    });
  }));

  // Relatório de "leads do catálogo" (pedido real, 25/08/2026) — aba de
  // Desempenho na tela de configuração do catálogo (PublicCatalogSettings.tsx).
  router.get('/api/public-catalog-settings/analytics', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const analytics = await getCatalogClickAnalytics(tenantOf(req));
    res.json(analytics);
  }));

  router.put('/api/public-catalog-settings', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { enabled, slug, whatsappPhone, instagramUrl, locationMapsUrl, address, hoursLabel, whatsappMessageGeneral, whatsappMessageProduct } = req.body || {};
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'Campo "enabled" precisa ser booleano.' });
    }
    const textFields = { whatsappPhone, instagramUrl, locationMapsUrl, address, hoursLabel, whatsappMessageGeneral, whatsappMessageProduct };
    for (const [field, value] of Object.entries(textFields)) {
      if (value !== undefined && value !== null && typeof value !== 'string') {
        return res.status(400).json({ error: `Campo "${field}" precisa ser string ou null.` });
      }
    }
    if (slug !== undefined && slug !== null && typeof slug !== 'string') {
      return res.status(400).json({ error: 'Campo "slug" precisa ser string ou null.' });
    }

    const { data: currentTenant, error: currentTenantError } = await getDb()
      .from('tenants')
      .select('slug, public_catalog_slug_locked')
      .eq('id', tenantOf(req))
      .maybeSingle();
    if (currentTenantError) return res.status(500).json({ error: currentTenantError.message });

    const patch: Record<string, unknown> = {
      public_catalog_enabled: enabled,
      public_whatsapp_phone: whatsappPhone?.replace(/\D/g, '') || null,
      public_instagram_url: instagramUrl?.trim() || null,
      public_location_maps_url: locationMapsUrl?.trim() || null,
      public_address: address?.trim() || null,
      public_hours_label: hoursLabel?.trim() || null,
      public_whatsapp_message_general: whatsappMessageGeneral?.trim() || null,
      public_whatsapp_message_product: whatsappMessageProduct?.trim() || null,
    };

    // Antes da 1ª ativação (public_catalog_slug_locked ainda false), o
    // próprio admin do tenant pode personalizar o slug aqui — preview +
    // confirmação ficam por conta do frontend, o backend só valida formato e
    // unicidade. Depois de travado, nunca mais aceita um valor diferente:
    // achado real (27/08/2026) de que desligar o catálogo, trocar o slug e
    // religar quebrava links já compartilhados (anúncios, favoritos) mesmo
    // com um slug em formato válido.
    if (slug !== undefined) {
      const normalizedSlug = slug?.trim() || null;
      if (currentTenant?.public_catalog_slug_locked && currentTenant.slug !== normalizedSlug) {
        return res.status(400).json({ error: 'O endereço deste catálogo já está travado — não pode mais ser alterado, pois pode estar em anúncios ou links já compartilhados.' });
      }
      if (normalizedSlug && !TENANT_SLUG_PATTERN.test(normalizedSlug)) {
        return res.status(400).json({ error: TENANT_SLUG_FORMAT_ERROR });
      }
      patch.slug = normalizedSlug;
    }

    // Fecha o outro lado da trava de server/routes/admin.ts (PATCH
    // /api/admin/tenants/:id): não dá pra ligar o catálogo sem um slug já
    // definido (seja o que já estava salvo, seja o enviado agora nesta
    // mesma chamada) — a única ordem possível vira definir slug → só depois
    // ativar o catálogo.
    const effectiveSlug = slug !== undefined ? (patch.slug as string | null) : (currentTenant?.slug || null);
    if (enabled && !effectiveSlug) {
      return res.status(400).json({ error: 'Defina um endereço (slug) pra este catálogo antes de ativar.' });
    }

    // Marca o slug como travado pra sempre assim que o catálogo é ativado
    // pela primeira vez (migration 0062) — nunca volta a false depois, nem
    // quando o catálogo é desligado, é o que impede desligar → trocar o
    // slug → religar como um jeito de burlar a trava acima.
    if (enabled) patch.public_catalog_slug_locked = true;

    // TASK-0187 (parte 2) — achado durante a investigação do bug de horários
    // de atendimento (relatado ao vivo, 01/09/2026): a tabela `tenants` só
    // tem policy RLS de SELECT pro papel `authenticated` (confirmado via
    // pg_policies), nenhuma de UPDATE — getDb() (cliente tenant-scoped)
    // nunca dava erro aqui, mas RLS filtrava pra zero linhas afetadas
    // silenciosamente, então salvar o Catálogo Público (endereço, contato,
    // mensagens do WhatsApp) nunca persistia de verdade. getPlatformDb() é
    // seguro aqui porque `tenantOf(req)` já vem do JWT autenticado.
    const { error } = await getPlatformDb()
      .from('tenants')
      .update(patch)
      .eq('id', tenantOf(req));
    if (error) return res.status(400).json({ error: friendlyTenantSlugError(error) });
    res.json({ success: true });
  }));

  // Dados básicos (id/nome) do tenant do usuário autenticado — até aqui não
  // existia rota nenhuma pra isso, e o badge de "empresa ativa" no
  // cabeçalho (Header.tsx, `activeTenant.name`) vinha só de um mock local
  // hardcoded no frontend (INITIAL_TENANTS, um único registro fictício da
  // Monique) sem nenhuma ligação com o tenant real logado. Achado real em
  // produção: um operador da Clic Piscinas logado via a tela inteira
  // mostrando "Monique Sorrilha Beauty Studio" no cabeçalho, mesmo com os
  // dados (conversas, CRM etc) todos corretos por baixo, porque essas rotas
  // sempre resolveram o tenant pelo JWT — só o badge visual dependia do
  // mock. Mesmo padrão de autenticação/tenant-escopo das rotas acima, sem
  // exigir nenhuma role (qualquer operador pode ver o nome do próprio tenant).
  router.get('/api/tenant', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    // currency/locale entraram aqui (19/08/2026) pro Financeiro conseguir
    // formatar valores na moeda real do tenant (PYG por padrão) em vez de
    // R$/pt-BR fixo — antes esses campos existiam na tabela `tenants` desde
    // sempre mas nunca chegavam ao frontend por nenhuma rota que qualquer
    // operador comum pudesse chamar (só /api/admin/tenants, restrita a
    // saas_admin, devolvia isso).
    const { data, error } = await getDb().from('tenants').select('id, name, currency, locale').eq('id', tenantOf(req)).maybeSingle();
    if (error) return res.status(500).json({ error: error.message });
    if (!data) return res.status(404).json({ error: 'Tenant não encontrado.' });
    res.json({ tenant: data });
  }));

  const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024; // mesmo limite já anunciado no painel (15MB)
  // Achado real: nada limitava quantos documentos ou quantos MB um tenant
  // podia acumular no bucket compartilhado "app-data" — um tenant sozinho
  // subindo muitos arquivos grandes consumiria o espaço de todo mundo, sem
  // aviso nenhum. Esses dois tetos por tenant existem só pra isso.
  const MAX_DOCUMENTS_PER_TENANT = 30;
  const MAX_TOTAL_BYTES_PER_TENANT = 200 * 1024 * 1024; // 200MB

  // Operação visual da Base tipada: sobe o binário sem editar knowledge_base.data.
  // A associação do arquivo acontece somente quando o formulário salva o rascunho
  // `media_assets`, preservando a publicação atual até a confirmação explícita.
  router.post('/api/knowledge-base/document-storage', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { fileName, mimeType, base64 } = req.body || {};
    if (!fileName?.trim() || !base64) {
      return res.status(400).json({ error: 'Campos "fileName" e "base64" são obrigatórios.' });
    }
    const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      return res.status(400).json({ error: `Arquivo maior que ${MAX_DOCUMENT_BYTES / (1024 * 1024)}MB.` });
    }

    const mediaAssets = await getKnowledgeBaseDocumentState(tenantId, 'media_assets');
    const data = mediaAssets.draft?.data || mediaAssets.published?.data || {};
    const existingDocs = Array.isArray(data.documents) ? data.documents as Array<{ sizeBytes?: number }> : [];
    if (existingDocs.length >= MAX_DOCUMENTS_PER_TENANT) {
      return res.status(400).json({ error: `Limite de ${MAX_DOCUMENTS_PER_TENANT} documentos atingido. Apague algum documento antigo antes de enviar um novo.` });
    }
    const existingTotalBytes = existingDocs.reduce((sum, document) => sum + (typeof document.sizeBytes === 'number' ? document.sizeBytes : 0), 0);
    if (existingTotalBytes + buffer.length > MAX_TOTAL_BYTES_PER_TENANT) {
      const remainingMb = Math.max(0, (MAX_TOTAL_BYTES_PER_TENANT - existingTotalBytes) / (1024 * 1024)).toFixed(1);
      return res.status(400).json({ error: `Limite de ${MAX_TOTAL_BYTES_PER_TENANT / (1024 * 1024)}MB no total atingido (restam ${remainingMb}MB). Apague algum documento antigo antes de enviar um novo.` });
    }

    const docId = `doc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const resolvedMimeType = mimeType || 'application/octet-stream';
    await uploadKnowledgeBaseDocument(supabaseUrl, supabaseKey, tenantId, docId, buffer, resolvedMimeType);
    const extractedText = await extractTextFromDocument(buffer, resolvedMimeType, fileName);
    res.json({
      document: {
        id: docId,
        fileName: String(fileName).trim(),
        fileSize: `${(buffer.length / (1024 * 1024)).toFixed(1)} MB`,
        sizeBytes: buffer.length,
        mimeType: resolvedMimeType,
        uploadDate: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        status: 'Processado' as const,
        extractedText,
      },
    });
  }));

  // Baixa/visualiza o arquivo real — nunca público (pode conter dado
  // sensível do negócio), mesmo padrão autenticado de GET /api/media/:messageId.
  router.get('/api/knowledge-base/documents/:docId', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const doc = await getKnowledgeBaseDocument(supabaseUrl, supabaseKey, tenantOf(req), req.params.docId);
    if (!doc) return res.status(404).json({ error: 'Documento não encontrado.' });
    res.setHeader('Content-Type', doc.contentType);
    // TASK-0074 (auditoria de egress, 25/08/2026) — mesmo padrão já usado
    // em /api/media/:messageId: o id é estável e o conteúdo não muda sem
    // reupload, então cache privado evita rebaixar de novo do Storage a
    // cada abertura/preview.
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Vary', 'Authorization');
    res.send(doc.buffer);
  }));

  // TASK-0327 — apaga só o binário do Storage. A remoção da referência em
  // `media_assets.documents` é responsabilidade do editor tipado (o cliente
  // já tira o item de formData.documents e persiste via rascunho/publicação,
  // mesmo padrão já usado por vídeo/imagem — nenhum dos dois tem rota de
  // DELETE dedicada, só esta, mantida por já apagar o Storage de fato).
  router.delete('/api/knowledge-base/documents/:docId', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    await deleteKnowledgeBaseDocument(supabaseUrl, supabaseKey, tenantOf(req), req.params.docId);
    res.json({ success: true });
  }));

  // Upload real de vídeo de exemplo de produto/serviço (pedido real do dono
  // do produto: agente/operador mandarem vídeo, não só foto). Diferente do
  // upload de documento acima: não recebe nem grava productName aqui — só
  // sobe o binário e devolve a referência (videoId), pra funcionar mesmo
  // pra um produto ainda não salvo no servidor (ver knowledgeBaseVideoStore.ts).
  // Quem associa a referência a um produto é o cliente (AgentKnowledgeBase.tsx),
  // no mesmo formData local que já guarda exampleImageBase64 — só persiste
  // de verdade quando o rascunho do documento tipado é salvo/publicado.
  router.post('/api/knowledge-base/videos', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { fileName, mimeType, base64 } = req.body || {};
    if (!fileName?.trim() || !base64 || !mimeType) {
      return res.status(400).json({ error: 'Campos "fileName", "mimeType" e "base64" são obrigatórios.' });
    }
    let resolvedMimeType = String(mimeType).split(';')[0].trim();
    if (!resolvedMimeType.startsWith('video/')) {
      return res.status(400).json({ error: `Arquivo não é um vídeo (${resolvedMimeType}).` });
    }
    let buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buffer.length > MAX_VIDEO_INPUT_BYTES) {
      return res.status(400).json({ error: `Vídeo original maior que ${MAX_VIDEO_INPUT_BYTES / (1024 * 1024)}MB — comprima antes de enviar.` });
    }

    // Formato que a Meta não aceita direto (ex: .MOV do iPhone, mimeType
    // "video/quicktime") — converte pra MP4 (H.264/AAC) via ffmpeg antes de
    // seguir, mesmo padrão de audioTranscode.ts pra nota de voz. Pedido real
    // do dono do produto: não exigir que o operador converta na mão.
    if (!ALLOWED_VIDEO_MIME_TYPES.has(resolvedMimeType)) {
      try {
        const transcoded = await transcodeToWhatsAppVideo(buffer, resolvedMimeType);
        buffer = transcoded.buffer;
        resolvedMimeType = transcoded.mimeType;
      } catch (err: any) {
        console.error('❌ [KB Vídeo] Falha ao converter vídeo pro formato aceito pela Meta:', err.message);
        return res.status(400).json({ error: `Não foi possível converter esse vídeo pro formato aceito pelo WhatsApp: ${err.message}` });
      }
    }

    if (buffer.length > MAX_VIDEO_BYTES) {
      return res.status(400).json({ error: `Vídeo maior que ${MAX_VIDEO_BYTES / (1024 * 1024)}MB (limite da Meta pra mensagem de vídeo) mesmo depois de convertido.` });
    }

    const videoId = `video-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await uploadKnowledgeBaseVideo(supabaseUrl, supabaseKey, tenantId, videoId, buffer, resolvedMimeType);

    // Issue #261 — NÃO apaga o vídeo anterior aqui. Isso era feito no
    // momento do upload (recebendo oldVideoId), mas a referência nova só é
    // persistida de fato quando "Salvar Regras no Agente" salva a KB
    // inteira (POST /api/knowledge-base abaixo) — se o operador trocasse o
    // vídeo e não salvasse depois (fechou a aba, caiu a conexão), o antigo
    // já tinha sido apagado do Storage, deixando a KB salva com uma
    // referência órfã. A limpeza do vídeo antigo agora acontece só depois
    // do save real, comparando o que deixou de ser referenciado.
    res.json({
      videoId,
      mimeType: resolvedMimeType,
      fileName: String(fileName).trim(),
      sizeBytes: buffer.length,
    });
  }));

  // Baixa/visualiza o vídeo real — nunca público (autenticado + escopado
  // por tenant já pela própria chave de Storage), mesmo padrão de
  // GET /api/knowledge-base/documents/:docId acima.
  router.get('/api/knowledge-base/videos/:videoId', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const video = await getKnowledgeBaseVideo(supabaseUrl, supabaseKey, tenantOf(req), req.params.videoId);
    if (!video) return res.status(404).json({ error: 'Vídeo não encontrado.' });
    res.setHeader('Content-Type', video.contentType);
    // TASK-0074 (auditoria de egress, 25/08/2026) — vídeo pode ter vários MB
    // e essa rota não tinha cache nenhum (diferente de /api/media/:messageId,
    // que já tinha desde antes); cada preview no painel baixava de novo do
    // Storage. Mesmo padrão de cache privado por id estável.
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Vary', 'Authorization');
    res.send(video.buffer);
  }));

  // TASK-0218 — upload real de imagem (foto de exemplo de produto/variante,
  // antes/depois, bloco de imagem do 1º contato) pro Storage, mesmo padrão
  // de POST /api/knowledge-base/videos acima: quem associa a referência
  // (imageId) a um produto/bloco é o cliente (AgentKnowledgeBase.tsx), no
  // mesmo formData local que já guarda os campos de imagem — só persiste de
  // verdade quando a base inteira é salva (POST /api/knowledge-base ou o
  // draft/publish de documentos tipados abaixo). Sem transcodificação
  // (diferente de vídeo): JPEG/PNG/WebP já são aceitos direto pela Meta.
  router.post('/api/knowledge-base/images', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { fileName, mimeType, base64 } = req.body || {};
    if (!fileName?.trim() || !base64 || !mimeType) {
      return res.status(400).json({ error: 'Campos "fileName", "mimeType" e "base64" são obrigatórios.' });
    }
    const resolvedMimeType = String(mimeType).split(';')[0].trim();
    if (!ALLOWED_IMAGE_MIME_TYPES.has(resolvedMimeType)) {
      return res.status(400).json({ error: `Formato de imagem não aceito (${resolvedMimeType}) — use JPEG, PNG ou WebP.` });
    }
    const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buffer.length > MAX_IMAGE_BYTES) {
      return res.status(400).json({ error: `Imagem maior que ${MAX_IMAGE_BYTES / (1024 * 1024)}MB (limite da Meta pra mensagem de imagem) — comprima antes de enviar.` });
    }
    if (buffer.length === 0) {
      return res.status(400).json({ error: 'Arquivo de imagem vazio.' });
    }

    const imageId = `image-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await uploadKnowledgeBaseImage(supabaseUrl, supabaseKey, tenantId, imageId, buffer, resolvedMimeType);

    // Issue #261 (mesmo padrão já usado por vídeo) — NÃO apaga a imagem
    // anterior aqui. A referência nova só é persistida de fato quando a KB
    // inteira é salva; a limpeza da imagem antiga acontece só depois do
    // save real, comparando o que deixou de ser referenciado (ver
    // POST /api/knowledge-base acima).
    res.json({
      imageId,
      mimeType: resolvedMimeType,
      fileName: String(fileName).trim(),
      sizeBytes: buffer.length,
    });
  }));

  // Baixa/visualiza a imagem real — nunca pública (autenticado + escopada
  // por tenant já pela própria chave de Storage), mesmo padrão de
  // GET /api/knowledge-base/videos/:videoId acima.
  router.get('/api/knowledge-base/images/:imageId', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const image = await getKnowledgeBaseImage(supabaseUrl, supabaseKey, tenantOf(req), req.params.imageId);
    if (!image) return res.status(404).json({ error: 'Imagem não encontrada.' });
    res.setHeader('Content-Type', image.contentType);
    // Mesmo padrão de cache privado por id estável já usado pra vídeo — o
    // id é imutável (trocar a foto gera um id novo), então 1h de cache por
    // id é seguro e reduz egress repetido do Storage.
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Vary', 'Authorization, X-Tenant-Id');
    res.send(image.buffer);
  }));

  // Remove uma foto de exemplo (produto/variante) sem precisar trocar por
  // outra — pedido direto do dono do produto: o painel só tinha "Trocar
  // foto", nunca um jeito de tirar a foto e deixar o item sem nenhuma.
  // Só apaga o binário do Storage; quem tira a referência (exampleImageId)
  // do produto/variante é o formData local no cliente (AgentKnowledgeBase.tsx),
  // mesmo desacoplamento já usado pro upload — só persiste de fato quando a
  // KB inteira é salva. Melhor esforço (deleteKnowledgeBaseImage nunca
  // lança), por isso sempre responde sucesso.
  //
  // Achado do CodeQL (path/object injection): mesmo com storagePath já
  // aplicando encodeURIComponent (isolamento por tenant já coberto pelos
  // testes de isolamento multi-tenant), o CodeQL não reconhece encoding como
  // sanitização suficiente pra um valor de :imageId usado numa chamada de
  // delete no Storage. Allowlist explícita batendo com o formato real gerado
  // no upload (`image-${Date.now()}-${random}`) fecha o alerta e rejeita
  // qualquer id malformado antes de chegar perto do Storage.
  const IMAGE_ID_PATTERN = /^image-[0-9a-z]+-[0-9a-z]+$/;
  router.delete('/api/knowledge-base/images/:imageId', knowledgeBaseImageDeleteRateLimiter, authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    // Migrated legacy blobs are immutable and can still be used by published
    // and archived versions. The editor unlinks the reference on save.
    if (isLegacyKnowledgeBaseImageRef(req.params.imageId)) return res.json({ success: true });
    if (!IMAGE_ID_PATTERN.test(req.params.imageId)) {
      return res.status(400).json({ error: 'imageId inválido.' });
    }
    await deleteKnowledgeBaseImage(supabaseUrl, supabaseKey, tenantOf(req), req.params.imageId);
    res.json({ success: true });
  }));

  // Upload de arquivo (ex: catálogo em PDF) pra um bloco tipo "file" da
  // Mensagem Inicial de Primeiro Contato (firstContactBlocks) — mesmo
  // padrão desacoplado do vídeo acima (upload só grava o binário e devolve
  // um fileId; quem associa a um bloco é o formData local no cliente,
  // AgentKnowledgeBase.tsx). Reaproveita o mesmo storage/binário de
  // knowledgeBaseDocumentStore.ts (bucket "app-data", prefixo kb-docs/),
  // mas de propósito NÃO usa a rota POST /api/knowledge-base/documents
  // acima: aquela persiste direto em kb.documents (lista "Documentos
  // Anexados" lida pela IA como contexto — ver formatKnowledgeBaseForPrompt)
  // e roda extração de texto; um catálogo de primeiro contato é só pra
  // MANDAR pro cliente, nunca deve virar contexto de prompt nem contar no
  // teto de MAX_DOCUMENTS_PER_TENANT daquela lista.
  router.post('/api/knowledge-base/first-contact-file', authenticateToken, requireRole('admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { fileName, mimeType, base64, oldFileId } = req.body || {};
    if (!fileName?.trim() || !base64) {
      return res.status(400).json({ error: 'Campos "fileName" e "base64" são obrigatórios.' });
    }
    const resolvedMimeType = mimeType || 'application/octet-stream';
    const buffer = Buffer.from(String(base64).replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (buffer.length > MAX_DOCUMENT_BYTES) {
      return res.status(400).json({ error: `Arquivo maior que ${MAX_DOCUMENT_BYTES / (1024 * 1024)}MB.` });
    }

    const fileId = `fc-file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await uploadKnowledgeBaseDocument(supabaseUrl, supabaseKey, tenantId, fileId, buffer, resolvedMimeType);

    // Substituindo o arquivo anterior do mesmo bloco — apaga o antigo do
    // Storage pra não acumular lixo a cada troca (melhor esforço, mesmo
    // padrão do vídeo acima).
    if (typeof oldFileId === 'string' && oldFileId.trim()) {
      await deleteKnowledgeBaseDocument(supabaseUrl, supabaseKey, tenantId, oldFileId.trim());
    }

    res.json({
      fileId,
      mimeType: resolvedMimeType,
      fileName: String(fileName).trim(),
      sizeBytes: buffer.length,
    });
  }));

  // Baixa/visualiza o arquivo de primeiro contato — mesmo padrão autenticado
  // de GET /api/knowledge-base/documents/:docId e /videos/:videoId acima.
  router.get('/api/knowledge-base/first-contact-file/:fileId', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const file = await getKnowledgeBaseDocument(supabaseUrl, supabaseKey, tenantOf(req), req.params.fileId);
    if (!file) return res.status(404).json({ error: 'Arquivo não encontrado.' });
    res.setHeader('Content-Type', file.contentType);
    // TASK-0074 (auditoria de egress, 25/08/2026) — mesmo padrão acima.
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Vary', 'Authorization');
    res.send(file.buffer);
  }));

  // Escalonamentos pra atendimento humano — "isso precisa de você"
  // (respostas que a IA não conseguiu gerar, bloqueios de envio, e qualquer
  // menção a pagamento/transferência, que nunca deve ser confirmada sozinha
  // pelo agente). Paraguai aparece primeiro (preferência de negócio atual).
  async function withEscalationServiceWindows(tenantId: string, escalations: Escalation[]) {
    const isPending = (e: Escalation) => !e.resolved && e.status !== 'archived';
    const pendingPhones = escalations.filter(isPending).map(e => e.phone);
    const lastLeadMessageAtByPhone = await listLastLeadMessageTimestamps(tenantId, pendingPhones);
    const now = Date.now();
    return escalations.map(e => {
      if (!isPending(e)) return e;
      const lastLeadMessageAt = lastLeadMessageAtByPhone.get(e.phone);
      const expiresAtMs = lastLeadMessageAt ? Date.parse(lastLeadMessageAt) + 24 * 60 * 60 * 1000 : NaN;
      return {
        ...e,
        withinServiceWindow: Number.isFinite(expiresAtMs) && now < expiresAtMs,
        serviceWindowExpiresAt: Number.isFinite(expiresAtMs) ? new Date(expiresAtMs).toISOString() : null,
      };
    });
  }

  router.get('/api/escalations/summary', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ pending: await countPendingEscalations(tenantOf(req)) });
  }));

  router.get('/api/escalations/page', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const { phone, filter = 'pending', age = 'all', offset = '0', pageSize = '30' } = req.query;
    if ((phone !== undefined && (typeof phone !== 'string' || !phone.trim() || phone.length > 100))
      || (filter !== 'pending' && filter !== 'resolved' && filter !== 'archived' && !(filter === 'all' && phone))
      || (age !== 'all' && age !== 'recent' && age !== 'old')
      || typeof offset !== 'string' || !/^\d+$/.test(offset) || Number(offset) > 1_000_000
      || typeof pageSize !== 'string' || !/^\d+$/.test(pageSize) || Number(pageSize) < 1 || Number(pageSize) > 60) {
      return res.status(400).json({ error: 'Filtros de escalonamento inválidos.' });
    }
    const now = Date.now();
    const page = await listEscalationsPage(tenantId, {
      status: filter, age, offset: Number(offset), pageSize: Number(pageSize), phone: typeof phone === "string" ? phone : undefined, now,
    });
    // The contact banner/history and the CRM preview do not use the service
    // window. It remains present for all actionable cards in the human queue.
    const includeWindows = !phone && req.query.preview !== 'true';
    const [escalations, overdue] = await Promise.all([
      includeWindows ? withEscalationServiceWindows(tenantId, page.escalations) : page.escalations,
      includeWindows && filter === 'pending'
        ? countPendingEscalations(tenantId, new Date(now).toISOString())
        : Promise.resolve(null),
    ]);
    return res.json({ ...page, escalations, overdue });
  }));

  // Compatibility for older clients; the current UI never polls this listing.
  router.get('/api/escalations', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const escalations = await listEscalations(tenantId, { includeArchived: req.query.includeArchived === 'true' });
    res.json({ escalations: await withEscalationServiceWindows(tenantId, escalations) });
  }));

  router.get('/api/operation-events', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const phone = typeof req.query.phone === 'string' && req.query.phone.trim() ? req.query.phone.trim() : undefined;
    const requestedLimit = Number(req.query.limit);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.floor(requestedLimit), 500)) : 200;
    const events = await listOperationEvents(tenantOf(req), { phone, limit });
    res.json({ events });
  }));

  // Logs técnicos auditáveis: a página administrativa registra revisão e resolução,
  // mas não aciona push, WhatsApp nem qualquer ação sobre conversas ou agenda.
  router.get('/api/system-incidents', authenticateToken, requireRole('admin'), requireSystemLogsModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const status = ['open', 'reviewed', 'resolved', 'archived'].includes(String(req.query.status)) ? String(req.query.status) as 'open' | 'reviewed' | 'resolved' | 'archived' : undefined;
    const requestedLimit = Number(req.query.limit);
    const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.floor(requestedLimit), 500)) : 200;
    res.json({ incidents: await listSystemIncidents(tenantOf(req), { status, limit }) });
  }));

  router.post('/api/system-incidents/:id/review', authenticateToken, requireRole('admin'), requireSystemLogsModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const incident = await reviewSystemIncident(tenantOf(req), req.params.id, { id: req.user?.id });
    if (!incident) return res.status(404).json({ error: 'Incidente não encontrado.' });
    res.json({ incident });
  }));

  router.post('/api/system-incidents/:id/resolve', authenticateToken, requireRole('admin'), requireSystemLogsModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const resolutionNote = typeof req.body?.resolutionNote === 'string' ? req.body.resolutionNote : undefined;
    const incident = await resolveSystemIncident(tenantOf(req), req.params.id, { id: req.user?.id }, resolutionNote);
    if (!incident) return res.status(404).json({ error: 'Incidente não encontrado.' });
    res.json({ incident });
  }));

  router.post('/api/system-incidents/:id/archive', authenticateToken, requireRole('admin'), requireSystemLogsModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const incident = await archiveSystemIncident(tenantOf(req), req.params.id, { id: req.user?.id });
    if (!incident) return res.status(404).json({ error: 'Incidente não encontrado.' });
    res.json({ incident });
  }));

  router.post('/api/system-incidents/:id/restore', authenticateToken, requireRole('admin'), requireSystemLogsModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const incident = await restoreSystemIncident(tenantOf(req), req.params.id, { id: req.user?.id });
    if (!incident) return res.status(404).json({ error: 'Incidente não encontrado.' });
    res.json({ incident });
  }));

  router.post('/api/escalations/:id/assign', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const operatorId = req.body?.operatorId === null ? null : (req.body?.operatorId || req.user?.id);
    if (operatorId !== null && typeof operatorId !== 'string') return res.status(400).json({ error: 'Campo "operatorId" inválido.' });
    const escalation = await assignEscalation(tenantOf(req), req.params.id, operatorId, { id: req.user?.id });
    if (!escalation) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    res.json({ escalation });
  }));

  router.post('/api/escalations/:id/resolve', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const resolutionCode = typeof req.body?.resolutionCode === 'string' ? req.body.resolutionCode.trim() : undefined;
    const resolutionNote = typeof req.body?.resolutionNote === 'string' ? req.body.resolutionNote.trim() : undefined;
    const e = await resolveEscalation(tenantOf(req), req.params.id, {
      actor: { id: req.user?.id },
      resolutionCode: resolutionCode || undefined,
      resolutionNote: resolutionNote || undefined,
    });
    if (!e) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    res.json({ escalation: e });
  }));

  router.post('/api/escalations/:id/restore', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const e = await restoreEscalation(tenantOf(req), req.params.id, { id: req.user?.id });
    if (!e) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    res.json({ escalation: e });
  }));

  // TASK-0093 — operador aprovou (como está ou editado) o rascunho que a IA
  // tentou mandar e o revisor pré-envio bloqueou; o texto já foi enviado ao
  // cliente pelo painel (mesmo caminho de POST /api/conversations/:phone/send
  // usado por qualquer resposta manual do operador) ANTES desta chamada —
  // aqui só fecha o caso e grava o exemplo aprovado, que passa a ser
  // injetado no contexto dinâmico de mensagens futuras parecidas
  // (approvedReplyExampleStore.ts). Nunca disponível pra payment_proof —
  // esse tipo já tem seus próprios botões de confirmar/rejeitar.
  router.post('/api/escalations/:id/approve-and-resolve', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const approvedReply = typeof req.body?.approvedReply === 'string' ? req.body.approvedReply.trim() : '';
    if (!approvedReply) return res.status(400).json({ error: 'Campo "approvedReply" é obrigatório.' });
    const escalation = await getEscalation(tenantId, req.params.id);
    if (!escalation) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    if (escalation.resolved) return res.status(409).json({ error: 'Este escalonamento já foi resolvido.' });
    if (escalation.kind === 'payment_proof') {
      return res.status(400).json({ error: 'Comprovantes exigem os botões de confirmar/rejeitar pagamento, não este fluxo.' });
    }
    await saveApprovedReplyExample(tenantId, {
      escalationId: escalation.id,
      customerMessage: escalation.lastMessage || '',
      approvedReply,
      reviewerReason: escalation.reason,
      actorId: req.user?.id,
    });
    const resolved = await resolveEscalation(tenantId, req.params.id, {
      actor: { id: req.user?.id },
      resolutionCode: 'approved_and_sent',
      resolutionNote: approvedReply.slice(0, 500),
    });
    if (!resolved) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    res.json({ escalation: resolved });
  }));

  // Issue #97 — operador deixa uma orientação em vez de assumir a conversa
  // pessoalmente; a IA retoma o atendimento com base nela (texto livre se
  // ainda dentro da janela de 24h da Meta, template de reengajamento se não).
  router.post('/api/escalations/:id/reply-suggestion', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const escalation = await getEscalation(tenantId, req.params.id);
    if (!escalation) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    if (escalation.resolved) return res.status(409).json({ error: 'Este escalonamento já foi resolvido; não há uma sugestão ativa para gerar.' });
    if (escalation.kind === 'payment_proof') {
      return res.status(400).json({ error: 'Comprovantes e pagamentos continuam exigindo resposta humana direta; não geramos sugestão automática para esse caso.' });
    }

    const conversation = await getConversation(tenantId, escalation.phone);
    const { knowledgeBase } = await getRuntimeKnowledgeBase(tenantId);
    const safeKnowledgeContext = knowledgeBase
      ? formatKnowledgeBaseForPrompt({
          companyName: knowledgeBase.companyName,
          toneOfVoice: knowledgeBase.toneOfVoice,
          businessModel: knowledgeBase.businessModel,
          locationMapsUrl: knowledgeBase.locationMapsUrl,
          products: (knowledgeBase.products || []).map((product) => ({
            name: product.name,
            active: product.active,
            category: product.category,
            price: product.price,
            description: product.description,
            aliases: product.aliases,
            variants: product.variants,
          })),
          faqs: knowledgeBase.faqs,
          agentGoal: undefined,
          pricingAndPolicies: undefined,
          businessRules: [],
          documents: [],
        })
      : '';
    const history = (conversation?.messages || []).slice(-12).map((message) => ({
      sender: message.sender,
      text: message.text,
      timestamp: message.timestamp,
    }));
    const customerMessage = [...history].reverse().find((message) => message.sender === 'lead' && message.text?.trim())?.text || escalation.lastMessage || '';
    const blockedDraft = escalation.reason.match(/Rascunho bloqueado:\s*(.*)$/i)?.[1] || escalation.reason;
    const suggestion = await generateCorrectedReplySuggestion({
      customerMessage,
      blockedDraft,
      reviewerReason: escalation.reason,
      history,
      knowledgeContext: safeKnowledgeContext,
    }, { ai: getAi?.() ?? null, groqApiKey });
    if (!suggestion) return res.status(503).json({ error: 'Não foi possível gerar uma sugestão agora. O bloqueio permanece e o operador pode responder manualmente.' });

    const saved = await saveReplySuggestion(tenantId, escalation.id, suggestion.text, 'generated', suggestion.source);
    if (!saved) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    await recordQualityAuditEvent({
      tenantId,
      eventType: 'reply_suggestion_generated',
      source: 'revisor-pre-envio',
      entityType: 'escalation',
      entityId: escalation.id,
      conversationPhone: escalation.phone,
      actorId: req.user?.id,
      payload: { source: suggestion.source, reviewerReasonLength: escalation.reason.length },
    });
    res.json({ escalation: saved, suggestion: { text: suggestion.text, source: suggestion.source } });
  }));

  router.post('/api/escalations/:id/reply-suggestion-feedback', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const status = req.body?.status as ReplySuggestionStatus;
    if (!['edited', 'copied', 'discarded'].includes(status)) {
      return res.status(400).json({ error: 'Status de sugestão inválido.' });
    }
    const suggestion = typeof req.body?.suggestion === 'string' ? req.body.suggestion : '';
    const saved = await saveReplySuggestion(tenantId, req.params.id, suggestion, status);
    if (!saved) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    await recordQualityAuditEvent({
      tenantId,
      eventType: `reply_suggestion_${status}`,
      source: 'operador',
      entityType: 'escalation',
      entityId: saved.id,
      conversationPhone: saved.phone,
      actorId: req.user?.id,
      payload: { suggestionLength: suggestion.trim().length },
    });
    res.json({ escalation: saved });
  }));

  router.post('/api/escalations/:id/operator-reply', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const reply: string = (req.body?.reply || '').trim();
    if (!reply) return res.status(400).json({ error: 'Campo "reply" é obrigatório.' });

    const escalation = await submitOperatorReply(tenantId, req.params.id, reply, { id: req.user?.id });
    if (!escalation) return res.status(404).json({ error: 'Escalonamento não encontrado.' });

    const { data: tenant } = await getDb().from('tenants').select('name').eq('id', tenantId).maybeSingle();
    const outcome = await sendOperatorGuidedFollowUp(tenantId, escalation, {
      ai: getAi?.() ?? null,
      metaAccessToken,
      metaPhoneNumberId,
      evolutionApiUrl,
      evolutionApiKey,
      evolutionInstanceName,
      tenantName: tenant?.name || 'nosso time',
    });
    res.json({ escalation, outcome });
  }));

  // Unifica a verificação de pagamento dentro do próprio card de
  // escalonamento (pedido real do dono do produto, 12/08/2026): antes disso
  // existiam dois lugares desconectados pro mesmo caso — o banner
  // Confirmar/Rejeitar dentro da conversa (verify-payment acima) e o
  // escalonamento gerado automaticamente pra esse mesmo comprovante
  // (kind: 'payment_proof', ver webhooks.ts). Confirmar/rejeitar E orientar
  // a IA (se rejeitado, por que) agora é uma ação só. Sem "reply": só marca
  // o pagamento e resolve o card, igual o fluxo antigo. Com "reply": além
  // de marcar o pagamento, reusa o mesmo pipeline do operator-reply acima
  // (issue #97) pra já avisar o cliente com o motivo, texto livre se dentro
  // da janela de 24h ou template de reengajamento se não.
  router.post('/api/escalations/:id/resolve-payment', authenticateToken, requireAgendaModule(), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const operatorId = req.user?.id;
    if (!operatorId) return res.status(401).json({ error: 'Sessão sem operador identificado.' });

    const { phone, status, reply, amountReceived, totalAmount } = req.body || {};
    if (!phone) return res.status(400).json({ error: 'Campo "phone" é obrigatório.' });
    if (status !== 'verified' && status !== 'rejected') {
      return res.status(400).json({ error: 'Campo "status" precisa ser "verified" ou "rejected".' });
    }

    const existingEscalation = await getEscalation(tenantId, req.params.id);
    if (!existingEscalation || existingEscalation.kind !== 'payment_proof' || existingEscalation.phone !== phone) {
      return res.status(404).json({ error: 'Escalonamento de pagamento não encontrado para este contato.' });
    }
    if (existingEscalation.resolved || existingEscalation.status === 'resolved' || existingEscalation.status === 'archived') {
      return res.status(409).json({ error: 'Este comprovante já foi encerrado.' });
    }
    if (status === 'verified') {
      const error = paymentInputError(amountReceived, totalAmount);
      if (error) return res.status(400).json({ error });
    }

    let appointment: TrackedAppointment;
    let payment: ReturnType<typeof paymentSummary>;
    let calendarReleased = false;
    let alreadyVerified = false;
    try {
      if (status === 'verified') {
        const approval = await approveAppointmentPayment(tenantId, phone, operatorId, amountReceived, totalAmount);
        if (!approval) return res.status(404).json({ error: 'Nenhum agendamento ativo encontrado pra este contato.' });
        ({ appointment, payment, alreadyVerified } = approval);
      } else {
        const rejection = await rejectAppointmentPayment(tenantId, phone, operatorId);
        if (!rejection) return res.status(404).json({ error: 'Nenhum agendamento ativo encontrado pra este contato.' });
        ({ appointment, calendarReleased } = rejection);
      }
    } catch (err: any) {
      if (!err.statusCode) console.warn('⚠️ [Financeiro] Falha ao concluir a verificação:', err.message);
      return res.status(err.statusCode || 502).json({ error: err.statusCode ? err.message : 'Não foi possível concluir a verificação. Confira a agenda e o Financeiro antes de repetir.' });
    }
    if (!alreadyVerified) await recordPaymentDecisionAudit(tenantId, phone, status, operatorId, appointment);

    const trimmedReply: string = (reply || '').trim();
    if (!trimmedReply || alreadyVerified) {
      const escalation = await resolveEscalation(tenantId, req.params.id, {
        actor: { id: operatorId },
        resolutionCode: status === 'verified' ? 'payment_verified' : 'payment_rejected',
      });
      if (!escalation) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
      return res.json({ appointment, escalation, outcome: null, calendarReleased, payment, alreadyVerified });
    }

    const escalation = await submitOperatorReply(tenantId, req.params.id, trimmedReply);
    if (!escalation) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    const { data: tenant } = await getDb().from('tenants').select('name').eq('id', tenantId).maybeSingle();
    const outcome = await sendOperatorGuidedFollowUp(tenantId, escalation, {
      ai: getAi?.() ?? null,
      metaAccessToken,
      metaPhoneNumberId,
      evolutionApiUrl,
      evolutionApiKey,
      evolutionInstanceName,
      tenantName: tenant?.name || 'nosso time',
    });
    res.json({ appointment, escalation, outcome, calendarReleased, payment });
  }));

  router.delete('/api/escalations/:id', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const deleted = await deleteEscalation(tenantOf(req), req.params.id, { id: req.user?.id });
    if (!deleted) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    res.json({ success: true });
  }));

  // Exclusão definitiva (não arquiva, apaga a linha e o histórico de auditoria) —
  // restrita a saas_admin. Pedido do gestor (28/08/2026): escalonamentos de
  // teste do próprio time contaminam a fila real (inclusive a aba Arquivados,
  // já que o DELETE normal acima só arquiva) e precisam de um jeito de sumir
  // de vez, sem valor de auditoria a preservar.
  router.delete('/api/escalations/:id/permanent', authenticateToken, requireRole('saas_admin'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    const deleted = await permanentlyDeleteEscalation(tenantOf(req), req.params.id);
    if (!deleted) return res.status(404).json({ error: 'Escalonamento não encontrado.' });
    res.json({ success: true });
  }));

  // Respostas rápidas configuráveis (lista única, compartilhada pela equipe)
  router.get('/api/quick-replies', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ quickReplies: await getQuickReplies(tenantOf(req)) });
  }));

  router.post('/api/quick-replies', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { quickReplies } = req.body || {};
    if (!Array.isArray(quickReplies)) return res.status(400).json({ error: 'Campo "quickReplies" deve ser uma lista.' });
    await setQuickReplies(tenantOf(req), quickReplies);
    res.json({ success: true });
  }));

  return router;
}
