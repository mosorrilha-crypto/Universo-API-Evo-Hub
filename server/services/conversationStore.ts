/**
 * Histórico de conversas reais de WhatsApp — alimenta a caixa de mensagens
 * do frontend (WhatsAppLeadsSim) com dados de verdade em vez do mock local.
 * Migrado do Map em memória + JSON no Supabase Storage (Bloco 2.A) pras
 * tabelas Postgres `conversations`/`messages`, particionadas por tenant_id
 * — ver supabase/migrations/0001_multi_tenant_schema.sql.
 */
import { getDb } from './db';
import { listLabels, listLabelsByConversationId } from './conversationLabelStore';
import { emitConversationUpdated } from './conversationEvents';
import { registerPendingEcho } from './outboundEchoTracker';
import { isAdsOnlyMode, getAdTriggerMessages, matchesAdTriggerMessage } from './agentStatus';
import { matchCatalogClickCode, consumeCatalogClick } from './publicCatalogClickStore';
import { deleteContactAgentMemory } from './contactAgentMemoryStore';
import { clearPendingFollowUp } from './pendingFollowUpStore';
import { readDeliveryStatuses, type MessageDeliveryStatus } from './messageDeliveryStore';

/**
 * Reação de emoji a uma mensagem — metadado só do nosso painel (a Meta
 * Cloud API não expõe reagir a mensagem já enviada do jeito que o app
 * WhatsApp faz). Upsert por ator: reagir de novo troca a reação anterior do
 * mesmo ator, nunca acumula.
 */
export interface MessageReaction {
  emoji: string;
  by: 'agent' | 'lead';
  at: string;
}

export interface StoredMessage {
  id: string;
  deliveryStatus?: MessageDeliveryStatus;
  sender: 'lead' | 'agent';
  type: 'text' | 'audio' | 'image' | 'file';
  text?: string;
  timestamp: string;
  /** id de outra mensagem desta conversa que esta responde (quote). Quando a mensagem citada tem um id real de provedor (wamid da Meta / id do Baileys, não o `wa-...` gerado localmente), o envio real (metaSend.ts/evolutionSend.ts) também manda esse contexto pra API — o cliente vê "em resposta a" de verdade no WhatsApp dele, não só no nosso painel. */
  replyToMessageId?: string;
  /** id da mensagem original de onde esta foi encaminhada — metadado só do painel. */
  forwardedFromMessageId?: string;
  reactions?: MessageReaction[];
  /** Só presente quando sender='agent' — distingue resposta automática da IA, mensagem digitada manualmente por um operador no painel (ver issue #126), ou envio automático de campanha de disparo em massa (TASK-0171). */
  sentBy?: 'ai' | 'operator' | 'campaign';
  /** TASK-0370 — nome do operador que digitou (snapshot no momento do envio, não um join ao vivo com `operators` — mostra o nome de quem mandou mesmo que o operador seja renomeado/removido depois). Só presente quando `sentBy === 'operator'`; `undefined` em mensagens antigas de antes desta coluna existir (painel cai no rótulo genérico "Você (equipe)"). */
  operatorName?: string;
  /** Estado do pipeline do binário: pending, stored ou failed. */
  mediaStatus?: 'pending' | 'stored' | 'failed';
  mediaError?: string;
}

export interface GeoRestriction {
  detectedAt: string;
  country: string;
  reason: string;
}

export interface StoredConversation {
  phone: string;
  name?: string;
  messages: StoredMessage[];
  updatedAt: string;
  geoRestriction?: GeoRestriction;
  /** Etiquetas livres (tipo WhatsApp Business) — ver conversationLabelStore.ts. */
  labels?: string[];
  /** Organização da conversa no painel — arquivar, fixar, silenciar, não lida manual (ver updateConversationState). */
  archivedAt?: string;
  pinnedAt?: string;
  muted?: boolean;
  manuallyUnread?: boolean;
  /** Título do anúncio "Clique para WhatsApp" que originou a conversa (ver attachAdReferralIfMissing) — undefined se a conversa não veio de um anúncio. */
  adHeadline?: string;
  /** TASK-0185 (parte 2) — serviço/produto do catálogo que a cliente demonstrou interesse mais recentemente, captado pelo especialista a cada turno (autoReply.ts, campo "servicoInteresse"). Sempre sobrescrito com o valor mais recente (diferente de `name`, fixo uma vez sabido) — usado como coluna "Interesse" no backup em Google Sheets quando não há adHeadline de anúncio real. */
  interest?: string;
  /** Conversa identificada como vinda de anúncio — automaticamente (ctwa_clid real ou texto batendo com um gatilho configurado, ver markAdGreetingMatched) ou manualmente pelo operador (ver updateConversationState, campo adLead). Só importa no modo "Só Anúncios" (agentStatus.isAdsOnlyMode): libera a resposta automática pra essa conversa mesmo sem referral real. */
  adGreetingMatchedAt?: string;
  /**
   * TASK-0416 — timestamp da 1ª vez que generateSpecialistReply (o
   * especialista real, autoReply.ts) foi invocado nesta conversa. Existe pra
   * separar "history vazio" (sinal de 1ª mensagem usado até aqui pela rede
   * de segurança "1ª mensagem sempre responde" do modo leadsOnly,
   * TASK-0411/0412) de "1ª vez que o especialista roda de verdade" — achado
   * real: quando o tenant tem uma Mensagem de Primeiro Contato fixa
   * (firstContactBlocks, nunca gerada pela IA — ver firstContactMessage.ts)
   * OU quando um operador manda a 1ª mensagem antes de qualquer lead
   * escrever, `history.length===0` nunca é verdade na 1ª vez que o
   * especialista de fato roda, então a rede de segurança nunca disparava
   * nesses casos (ver markSpecialistInvoked).
   */
  specialistInvokedAt?: string;
  /** IA para de responder automaticamente só pra esse número — ligado manualmente pelo operador (lead não qualificado/insistente) OU automaticamente pelo próprio autoReply.ts (alucinação de agenda sem ferramenta pra sustentar, ver stopAutoReply em autoReply.ts). O resto do atendimento automático do tenant continua normal, diferente de agent_status (pausa geral). */
  aiBlockedAt?: string;
  /** Quando o operador pediu explicitamente pra devolver o controle pra IA agora (ver ConversationStatePatch.releaseAiNow) — usado só pelo gate "operador ativo" de webhooks.ts, nunca exibido como estado persistente no painel. */
  operatorAiReleaseAt?: string;
  /** Quantidade de mensagens do lead recebidas depois da última vez que o operador abriu esta conversa (ver markConversationRead). Não confundir com manuallyUnread (override manual do operador) — o painel trata a conversa como não lida quando qualquer um dos dois é verdadeiro. */
  unreadCount: number;
  /** Só na resposta resumida da lista: identifica mudança sem transportar todo o histórico. */
  lastMessageId?: string;
  /** Número do tenant que esta conversa usa (nulo = número principal/legado) — ver resolveCredentialsForConversation. */
  phoneNumberId?: string | null;
  /** TASK-0243 — timestamp da última mensagem do LEAD (não da conversa em geral, que normalmente termina com uma resposta do agente/operador) — só na resposta resumida da lista, pra filtrar "dentro/fora da janela de 24h" em lote sem 1 consulta por conversa (ver conversation_list_summaries, migration 0076). `undefined` = lead nunca escreveu. */
  lastLeadMessageAt?: string;
}

/** Infere o país a partir do prefixo do telefone (E.164 sem "+") — só pra exibir no painel, não afeta lógica de envio. */
export function inferCountryFromPhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('55')) return 'Brasil';
  if (digits.startsWith('595')) return 'Paraguay';
  if (digits.startsWith('54')) return 'Argentina';
  return 'Desconhecido';
}

type ConversationRow = {
  id: string;
  phone: string;
  name: string | null;
  updated_at: string;
  geo_restriction: GeoRestriction | null;
  archived_at: string | null;
  pinned_at: string | null;
  muted: boolean | null;
  manually_unread: boolean | null;
  ad_headline: string | null;
  interest: string | null;
  ai_blocked_at: string | null;
  operator_ai_release_at: string | null;
  ad_greeting_matched_at: string | null;
  specialist_invoked_at: string | null;
  last_read_at: string;
  /** Qual número do tenant esta conversa usa (principal, ou um broadcast_numbers) — ver getOrCreateConversationForBroadcast/resolveCredentialsForConversation. */
  phone_number_id: string | null;
  messages?: MessageRow[];
};

type ConversationSummaryRow = Omit<ConversationRow, 'messages'> & {
  last_message_id: string | null;
  last_message_sender: MessageRow['sender'] | null;
  last_message_type: MessageRow['type'] | null;
  last_message_text: string | null;
  last_message_created_at: string | null;
  last_message_reply_to_message_id: string | null;
  last_message_forwarded_from_message_id: string | null;
  last_message_reactions: MessageReaction[] | null;
  last_message_sent_by: MessageRow['sent_by'] | null;
  unread_count: number | null;
  last_lead_message_at: string | null;
};

type MessageRow = {
  id: string;
  sender: 'lead' | 'agent';
  type: StoredMessage['type'];
  text: string | null;
  created_at: string;
  reply_to_message_id: string | null;
  forwarded_from_message_id: string | null;
  reactions: MessageReaction[] | null;
  sent_by: 'ai' | 'operator' | 'campaign' | null;
  operator_name: string | null;
  media_status: 'pending' | 'stored' | 'failed' | null;
  media_error: string | null;
};

/** Conta mensagens do lead chegadas depois de lastReadAt — extraída à parte pra ser testável sem depender do formato de embed relacional do Supabase. */
export function countUnreadMessages(messages: Pick<MessageRow, 'sender' | 'created_at'>[], lastReadAt: string): number {
  return messages.filter((m) => m.sender === 'lead' && m.created_at > lastReadAt).length;
}

function toStoredConversation(row: ConversationRow): StoredConversation {
  return {
    phone: row.phone,
    name: row.name || undefined,
    updatedAt: row.updated_at,
    geoRestriction: row.geo_restriction || undefined,
    archivedAt: row.archived_at || undefined,
    pinnedAt: row.pinned_at || undefined,
    muted: !!row.muted,
    manuallyUnread: !!row.manually_unread,
    adHeadline: row.ad_headline || undefined,
    interest: row.interest || undefined,
    aiBlockedAt: row.ai_blocked_at || undefined,
    operatorAiReleaseAt: row.operator_ai_release_at || undefined,
    adGreetingMatchedAt: row.ad_greeting_matched_at || undefined,
    specialistInvokedAt: row.specialist_invoked_at || undefined,
    phoneNumberId: row.phone_number_id ?? null,
    unreadCount: countUnreadMessages(row.messages || [], row.last_read_at),
    messages: (row.messages || [])
      .slice()
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .map((m) => ({
        id: m.id,
        sender: m.sender,
        type: m.type,
        text: m.text || undefined,
        timestamp: m.created_at,
        replyToMessageId: m.reply_to_message_id || undefined,
        forwardedFromMessageId: m.forwarded_from_message_id || undefined,
        reactions: m.reactions && m.reactions.length ? m.reactions : undefined,
        sentBy: m.sent_by || undefined,
        operatorName: m.operator_name || undefined,
        mediaStatus: m.media_status || undefined,
        mediaError: m.media_error || undefined,
      })),
  };
}

const CONVERSATION_WITH_MESSAGES = '*, messages(id, sender, type, text, created_at, reply_to_message_id, forwarded_from_message_id, reactions, sent_by, operator_name, media_status, media_error)';

// A lista é atualizada por SSE + polling de segurança. Não deve transportar o
// histórico inteiro de todas as conversas a cada rodada: a view 0041 devolve
// apenas metadados, a última mensagem e a contagem de não lidas. O histórico
// completo continua no endpoint getConversation, chamado quando o operador abre
// um atendimento.
const CONVERSATION_LIST_SUMMARY = '*';

function toStoredConversationSummary(row: ConversationSummaryRow): StoredConversation {
  const preview = row.last_message_id && row.last_message_sender && row.last_message_type && row.last_message_created_at
    ? [{
        id: row.last_message_id,
        sender: row.last_message_sender,
        type: row.last_message_type,
        text: row.last_message_text || undefined,
        timestamp: row.last_message_created_at,
        replyToMessageId: row.last_message_reply_to_message_id || undefined,
        forwardedFromMessageId: row.last_message_forwarded_from_message_id || undefined,
        reactions: row.last_message_reactions && row.last_message_reactions.length ? row.last_message_reactions : undefined,
        sentBy: row.last_message_sent_by || undefined,
      } satisfies StoredMessage]
    : [];

  const conversation = toStoredConversation({ ...row, messages: preview.map((message) => ({
    id: message.id,
    sender: message.sender,
    type: message.type,
    text: message.text || null,
    created_at: message.timestamp,
    reply_to_message_id: message.replyToMessageId || null,
    forwarded_from_message_id: message.forwardedFromMessageId || null,
    reactions: message.reactions || null,
    sent_by: message.sentBy || null,
    // A view de lista (conversation_list_summaries) não expõe operator_name —
    // só a mensagem completa (getConversation/paginação) carrega isso; o
    // preview da lista nunca precisou do nome específico do operador.
    operator_name: null,
    media_status: null,
    media_error: null,
  })) });
  conversation.unreadCount = row.unread_count || 0;
  conversation.lastMessageId = row.last_message_id || undefined;
  conversation.lastLeadMessageAt = row.last_lead_message_at || undefined;
  return conversation;
}

/** Resolve o telefone da conversa a partir do id (usado por mutações que só têm o id da mensagem, não o telefone) e dispara o evento. */
async function emitUpdatedByConversationId(tenantId: string, conversationId: string): Promise<void> {
  const db = getDb();
  const { data: conv } = await db.from('conversations').select('phone').eq('id', conversationId).maybeSingle();
  if (conv?.phone) emitConversationUpdated(tenantId, conv.phone);
}

/**
 * Marca a conversa como lida agora — mensagens do lead recebidas antes deste
 * instante deixam de contar em unreadCount. Chamado quando o operador abre a
 * conversa no painel (WhatsAppLeadsSim). Sem-op silencioso se a conversa
 * ainda não existir (nada pra marcar como lido).
 */
export async function markConversationRead(tenantId: string, phone: string): Promise<void> {
  const db = getDb();
  await db
    .from('conversations')
    .update({ last_read_at: new Date().toISOString() })
    .eq('tenant_id', tenantId)
    .eq('phone', phone);
  emitConversationUpdated(tenantId, phone);
}

/**
 * `phoneNumberId` (opcional, TASK-0171) só é usado na CRIAÇÃO — protege o
 * caso raro de alguém mandar mensagem pra um número de disparo antes de
 * qualquer campanha ter existido (a conversa ainda não existiria). Uma
 * conversa já existente nunca tem esse campo alterado aqui.
 */
async function getOrCreateConversationRow(tenantId: string, phone: string, name?: string, phoneNumberId?: string): Promise<{ id: string }> {
  const db = getDb();
  const { data: existing } = await db
    .from('conversations')
    .select('id, name')
    .eq('tenant_id', tenantId)
    .eq('phone', phone)
    .maybeSingle();

  if (existing) {
    if (name && !existing.name) {
      await db.from('conversations').update({ name }).eq('id', existing.id);
    }
    return existing;
  }

  const { data: created, error } = await db
    .from('conversations')
    .insert({ tenant_id: tenantId, phone, name: name || null, phone_number_id: phoneNumberId || null })
    .select('id')
    .single();
  if (error) {
    if (error.code === '23505') {
      // race: outra chamada concorrente (ex: attachAdReferralIfMissing vs
      // recordIncomingMessage, ambas pro mesmo tenant_id+phone novo) já
      // criou essa conversa entre o SELECT e o INSERT acima — busca a linha
      // real em vez de propagar o erro de constraint única e perder a
      // mensagem do lead.
      const { data: existingAfterRace } = await db
        .from('conversations')
        .select('id, name')
        .eq('tenant_id', tenantId)
        .eq('phone', phone)
        .maybeSingle();
      if (existingAfterRace) return existingAfterRace;
    }
    throw error;
  }
  return created;
}

/**
 * TASK-0171 (disparo em massa) — mesmo achar-ou-criar de
 * `getOrCreateConversationRow`, mas grava `phone_number_id` SÓ na criação.
 * Uma conversa já existente (contato já conhecido do tenant, ex: já
 * conversa pelo número operacional do agente) nunca tem seu `phone_number_id`
 * sobrescrito por um envio de campanha — é exatamente essa reatribuição
 * silenciosa que quebraria o roteamento de uma relação já em andamento (ver
 * "Deduplicação e colisão com contato existente" no planejamento da
 * feature). O chamador usa o `phoneNumberId` retornado (não necessariamente
 * o do broadcast_number original) para resolver as credenciais de envio via
 * `resolveCredentialsForConversation`.
 */
export async function getOrCreateConversationForBroadcast(
  tenantId: string,
  phone: string,
  name: string | null,
  // TASK-0367: `null` pra campanhas via Evolution API — não existe "número
  // de disparo" separado do operacional pra Evolution (Baileys só tem UM
  // número por instância), então a conversa fica sem phone_number_id
  // próprio e sai pelo operacional de sempre via resolveCredentialsForConversation
  // (mesmo comportamento de uma conversa comum, nunca criada por disparo).
  broadcastPhoneNumberId: string | null
): Promise<{ id: string; phoneNumberId: string | null }> {
  const db = getDb();
  const { data: existing } = await db
    .from('conversations')
    .select('id, phone_number_id')
    .eq('tenant_id', tenantId)
    .eq('phone', phone)
    .maybeSingle();
  if (existing) {
    return { id: existing.id, phoneNumberId: existing.phone_number_id ?? null };
  }

  const { data: created, error } = await db
    .from('conversations')
    .insert({ tenant_id: tenantId, phone, name: name || null, phone_number_id: broadcastPhoneNumberId })
    .select('id, phone_number_id')
    .single();
  if (error) {
    if (error.code === '23505') {
      // race: outra chamada concorrente já criou essa conversa entre o
      // SELECT e o INSERT acima — busca a linha real (com o phone_number_id
      // que ela ficou tendo de verdade) em vez de propagar o erro.
      const { data: existingAfterRace } = await db
        .from('conversations')
        .select('id, phone_number_id')
        .eq('tenant_id', tenantId)
        .eq('phone', phone)
        .maybeSingle();
      if (existingAfterRace) return { id: existingAfterRace.id, phoneNumberId: existingAfterRace.phone_number_id ?? null };
    }
    throw new Error(`Falha ao criar/buscar conversa pra disparo em massa: ${error.message}`);
  }
  return { id: created.id, phoneNumberId: created.phone_number_id ?? null };
}

export interface AdReferral {
  ctwaClid?: string;
  adSourceId?: string;
  adHeadline?: string;
}

/**
 * Grava o `ctwa_clid` (clique no anúncio "Clique para WhatsApp") na
 * conversa, uma única vez — é o clique que originou a conversa, nunca deve
 * ser sobrescrito por mensagens posteriores sem referral. Usado pelo Meta
 * Conversions API (Epic 4.5.6) pra amarrar eventos de conversão ao anúncio
 * real; sem isso gravado, o CAPI nunca dispara pra essa conversa (nunca
 * manda atribuição incompleta/inventada).
 *
 * TASK-0364: `ctwaClid` sozinho deixou de ser exigido — a Evolution API
 * (self-hosted, sem o conceito de ctwa_clid da Meta Cloud API) só entrega
 * `adHeadline`/`adSourceId` na maioria dos casos (ver
 * extractEvolutionAdReferral em webhookParsers.ts). Exigir ctwaClid faria
 * TODA atribuição de anúncio via Evolution nunca ser gravada, mesmo tendo
 * título real disponível pro operador ver de qual anúncio o lead veio. O
 * CAPI continua seguro: `fireMetaConversionEvent` (metaCapiService.ts) já
 * checa `ctwaClid` antes de disparar e não faz nada sem ele — gravar
 * headline/sourceId sem ctwaClid não muda esse comportamento.
 */
export async function attachAdReferralIfMissing(tenantId: string, phone: string, referral: AdReferral | undefined): Promise<void> {
  if (!referral?.ctwaClid && !referral?.adSourceId && !referral?.adHeadline) return;
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone);
  const { data: existing } = await db.from('conversations').select('ctwa_clid, ad_headline').eq('id', conv.id).maybeSingle();
  if (existing?.ctwa_clid || existing?.ad_headline) return;
  await db
    .from('conversations')
    .update({ ctwa_clid: referral.ctwaClid || null, ad_source_id: referral.adSourceId || null, ad_headline: referral.adHeadline || null })
    .eq('id', conv.id);
}

/**
 * Grava o nome que a cliente disse na própria conversa (não veio do perfil
 * do WhatsApp) — reaproveita a mesma coluna `name` que já guarda o nome de
 * perfil, então a partir daqui ele vira `contactName` normalmente em todo
 * turno seguinte, sem depender da janela de histórico recente pra "lembrar"
 * dele (achado em pesquisa de mercado: perder o nome do cliente depois de
 * algumas mensagens é um dos sinais mais claros de que é um bot, não uma
 * pessoa). Só grava se ainda não existir nome nenhum pra essa conversa —
 * nunca sobrescreve um nome de perfil real do WhatsApp, que é sempre mais
 * confiável que um nome extraído de texto livre pela IA.
 */
export async function setConversationNameIfMissing(tenantId: string, phone: string, name: string): Promise<void> {
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone);
  const { data: existing } = await db.from('conversations').select('name').eq('id', conv.id).maybeSingle();
  if (existing?.name) return;
  await db.from('conversations').update({ name }).eq('id', conv.id);
  emitConversationUpdated(tenantId, phone);
}

/**
 * TASK-0185 (parte 2) — diferente de setConversationNameIfMissing acima,
 * SEMPRE sobrescreve com o valor mais recente: uma cliente pode mudar de
 * ideia sobre qual serviço quer no meio da conversa, e a planilha de backup
 * deve refletir o interesse atual, não o primeiro que apareceu.
 */
export async function updateConversationInterest(tenantId: string, phone: string, interest: string): Promise<void> {
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone);
  await db.from('conversations').update({ interest }).eq('id', conv.id);
}

/**
 * Marca essa conversa como vinda de anúncio pelo texto da mensagem bater
 * com um dos gatilhos configurados (ver matchesAdTriggerMessage em
 * agentStatus.ts) — complementa o ctwa_clid pra quando a Meta não manda
 * esse dado no referral. Idempotente: só grava a primeira vez, nunca
 * sobrescreve (mesmo padrão de attachAdReferralIfMissing acima).
 */
export async function markAdGreetingMatched(tenantId: string, phone: string): Promise<void> {
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone);
  const { data: existing } = await db.from('conversations').select('ad_greeting_matched_at').eq('id', conv.id).maybeSingle();
  if (existing?.ad_greeting_matched_at) return;
  await db.from('conversations').update({ ad_greeting_matched_at: new Date().toISOString() }).eq('id', conv.id);
}

/** true se essa conversa já foi identificada como vinda de anúncio pelo texto da mensagem (ver markAdGreetingMatched). */
export async function getConversationAdGreetingMatched(tenantId: string, phone: string): Promise<boolean> {
  const db = getDb();
  const { data } = await db.from('conversations').select('ad_greeting_matched_at').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  return !!data?.ad_greeting_matched_at;
}

/**
 * TASK-0416 — marca que generateSpecialistReply já foi invocado ao menos
 * uma vez nesta conversa (ver StoredConversation.specialistInvokedAt acima
 * pro contexto completo do achado). Idempotente: só grava a 1ª vez, nunca
 * sobrescreve (mesmo padrão de markAdGreetingMatched).
 */
export async function markSpecialistInvoked(tenantId: string, phone: string): Promise<void> {
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone);
  const { data: existing } = await db.from('conversations').select('specialist_invoked_at').eq('id', conv.id).maybeSingle();
  if (existing?.specialist_invoked_at) return;
  await db.from('conversations').update({ specialist_invoked_at: new Date().toISOString() }).eq('id', conv.id);
}

/**
 * true = a resposta automática deve ficar em silêncio agora por causa do
 * modo "somente anúncios" (agentStatus.isAdsOnlyMode). Um lead já
 * identificado como vindo de anúncio (ctwa_clid real OU texto batendo com
 * um gatilho configurado, marcando a conversa via markAdGreetingMatched)
 * sempre passa — o gatilho de texto só precisa bater na primeira mensagem,
 * as seguintes da mesma conversa continuam liberadas. Compartilhado entre
 * o caminho de texto (webhooks.ts) e o de áudio transcrito
 * (transcriptionQueue.ts, passa a transcrição como `text`).
 */
export async function shouldBlockForAdsOnlyMode(tenantId: string, phone: string, text: string): Promise<boolean> {
  if (!(await isAdsOnlyMode(tenantId))) return false;
  if (await getConversationCtwaClid(tenantId, phone)) return false;
  if (await getConversationAdGreetingMatched(tenantId, phone)) return false;
  const triggers = await getAdTriggerMessages(tenantId);
  if (matchesAdTriggerMessage(text, triggers)) {
    await markAdGreetingMatched(tenantId, phone);
    return false;
  }
  return true;
}

/**
 * Reconhecimento por clique real no catálogo (código de emojis embutido na
 * mensagem, ver publicCatalogClickStore.ts) — chamado pra TODA mensagem de
 * lead, independente do tenant estar em modo "somente anúncios" ou não.
 * Diferente de `shouldBlockForAdsOnlyMode` (decide se a resposta automática
 * fica em silêncio), esta função só liga o clique à conversa (analytics de
 * "quantos cliques viraram conversa" — pedido real, 25/08/2026) — precisa
 * rodar mesmo em tenants sem ads_only, senão essa contagem nunca fecha pra
 * eles. Idempotente: não repete a busca se a conversa já foi ligada a um
 * clique/gatilho antes.
 */
export async function attachCatalogClickIfMatched(tenantId: string, phone: string, text: string): Promise<void> {
  if (await getConversationAdGreetingMatched(tenantId, phone)) return;
  const clickMatch = await matchCatalogClickCode(tenantId, text);
  if (!clickMatch) return;
  await consumeCatalogClick(clickMatch.id, phone);
  await markAdGreetingMatched(tenantId, phone);
}

/** ctwa_clid gravado pra essa conversa, se algum dia veio de um anúncio — null caso contrário (nunca inventar). */
export async function getConversationCtwaClid(tenantId: string, phone: string): Promise<string | null> {
  const db = getDb();
  const { data } = await db.from('conversations').select('ctwa_clid').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  return data?.ctwa_clid || null;
}

/** Horários locais legados (HH:MM) não contêm data: mantém o default do banco. */
function originalMessageTime(timestamp: string): { created_at?: string } {
  if (typeof timestamp !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(timestamp)) return {};
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? { created_at: date.toISOString() } : {};
}

export async function recordIncomingMessage(
  tenantId: string,
  phone: string,
  name: string | undefined,
  message: Omit<StoredMessage, 'id' | 'sender'>,
  customId?: string,
  replyToMessageId?: string,
  /** TASK-0171 — número (Meta) que essa mensagem chegou, só usado se a conversa ainda não existir (ver getOrCreateConversationRow). */
  phoneNumberId?: string,
  mediaStatus?: 'pending' | 'stored' | 'failed',
  mediaSource?: { provider: 'meta' | 'evolution'; ref: Record<string, unknown> }
): Promise<void> {
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone, name, phoneNumberId);
  const id = customId || `wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const mediaFields = message.type === 'image' || message.type === 'file' || message.type === 'audio'
    ? {
        media_status: mediaStatus || 'stored',
        media_updated_at: new Date().toISOString(),
        ...(mediaSource ? { media_source_provider: mediaSource.provider, media_source_ref: mediaSource.ref } : {}),
      }
    : {};
  const { error } = await db
    .from('messages')
    .upsert({ id, tenant_id: tenantId, conversation_id: conv.id, sender: 'lead', type: message.type, text: message.text ?? null, reply_to_message_id: replyToMessageId || null, ...originalMessageTime(message.timestamp), ...mediaFields }, { onConflict: 'id', ignoreDuplicates: true });
  if (error) {
    // Achado consultando uma lead real com ctwa_clid gravado mas 0 mensagens:
    // este erro só era logado, nunca relançado — o try/catch em webhooks.ts
    // que desmarca a mensagem em idempotency.ts pra permitir reentrega da
    // Meta nunca via a falha, então a mensagem do lead ficava marcada como
    // "processada" pra sempre sem nunca ter sido de fato salva. Relança pra
    // que a reentrega funcione de verdade.
    console.error(`❌ [Conversas] tenant=${tenantId} falha ao gravar mensagem RECEBIDA de ${phone} (id=${id}) — mensagem do lead perdida do histórico:`, error.message);
    throw new Error(`Falha ao gravar mensagem recebida: ${error.message}`);
  }
  await db.from('conversations').update({ updated_at: new Date().toISOString() }).eq('id', conv.id);
  emitConversationUpdated(tenantId, phone);
}

export async function updateMessageMediaStatus(
  tenantId: string,
  messageId: string,
  status: 'pending' | 'stored' | 'failed',
  details?: { error?: string; mimeType?: string; attempts?: number },
): Promise<void> {
  const db = getDb();
  const { data, error } = await db
    .from('messages')
    .update({
      media_status: status,
      media_error: details?.error ? details.error.slice(0, 500) : null,
      ...(details?.mimeType ? { media_mime_type: details.mimeType } : {}),
      ...(details?.attempts !== undefined ? { media_attempts: details.attempts } : {}),
      media_updated_at: new Date().toISOString(),
    })
    .eq('tenant_id', tenantId)
    .eq('id', messageId)
    .select('conversation_id')
    .maybeSingle();
  if (error) throw new Error(`Falha ao atualizar estado da mídia: ${error.message}`);
  if (data?.conversation_id) {
    const { data: conversation } = await db.from('conversations').select('phone').eq('id', data.conversation_id).maybeSingle();
    if (conversation?.phone) emitConversationUpdated(tenantId, conversation.phone);
  }
}

/**
 * Persiste o envio e emite suas notificações sem reler a conversa inteira.
 * Use no webhook e nas rotinas que não precisam devolver o snapshot ao painel.
 */
export async function persistOutgoingMessage(
  tenantId: string,
  phone: string,
  message: Omit<StoredMessage, 'id' | 'sender'>,
  /** Quem gerou esta mensagem de verdade — resposta automática da IA, digitada manualmente por um operador no painel (ver issue #126), ou um envio automático de campanha de disparo em massa (TASK-0171, nunca confundir com 'operator': ninguém digitou isso na hora). Sempre obrigatório: toda chamada precisa decidir explicitamente qual das três é. */
  sentBy: 'ai' | 'operator' | 'campaign',
  replyToMessageId?: string,
  forwardedFromMessageId?: string,
  /** ID pré-gerado pra essa mensagem — usado quando quem chama precisa saber o id ANTES de gravar (ex: pra salvar a mídia real sob o mesmo id em mediaImageStore, ver /send-media em conversations.ts). Sem isso, o id só existia dentro desta função e ninguém conseguia associar o áudio/imagem enviado à mensagem gravada. */
  customId?: string,
  /** TASK-0370 (pedido direto — identificar qual operador específico escreveu) — só faz sentido quando `sentBy === 'operator'`; nome já resolvido pelo chamador (ver /send em conversations.ts), gravado como snapshot (não muda se o operador for renomeado depois). */
  operatorName?: string,
  mediaStatus?: 'pending' | 'stored' | 'failed'
): Promise<void> {
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone);
  const id = customId || `wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { error } = await db
    .from('messages')
    .insert({
      id,
      tenant_id: tenantId,
      conversation_id: conv.id,
      sender: 'agent',
      ...originalMessageTime(message.timestamp),
      type: message.type,
      text: message.text ?? null,
      reply_to_message_id: replyToMessageId || null,
      forwarded_from_message_id: forwardedFromMessageId || null,
      sent_by: sentBy,
      operator_name: sentBy === 'operator' ? operatorName || null : null,
      ...(message.type === 'image' || message.type === 'file' ? { media_status: mediaStatus || 'stored', media_updated_at: new Date().toISOString() } : {}),
    });
  if (error?.code === '23505' && customId?.startsWith('evo:') && message.type === 'text') {
    // The provider's fromMe echo can win the race with the send response.
    // Reconcile only the exact same outgoing text in this tenant/conversation.
    const { data: existing, error: lookupError } = await db.from('messages')
      .select('id,type,text,sender,sent_by,operator_name')
      .eq('tenant_id', tenantId).eq('conversation_id', conv.id).eq('id', id).maybeSingle();
    if (!lookupError && existing?.sender === 'agent' && existing?.type === message.type && existing?.text === (message.text ?? null)) {
      if (sentBy !== 'operator' || operatorName) {
        const { error: updateError } = await db.from('messages')
          .update({ sent_by: sentBy, operator_name: sentBy === 'operator' ? operatorName || null : null })
          .eq('tenant_id', tenantId).eq('conversation_id', conv.id).eq('id', id);
        if (updateError) throw new Error('Não foi possível reconciliar o registro da mensagem enviada.');
        emitConversationUpdated(tenantId, phone);
      }
      if (sentBy === 'operator' && operatorName) clearPendingFollowUp(tenantId, phone, 'customer_reply').catch(() => {});
      return;
    }
  }
  if (error) {
    // Mesmo bug do recordIncomingMessage (ver comentário lá): engolir o erro
    // aqui faz o chamador (ex: triggerAutoReply em webhooks.ts) achar que a
    // resposta do agente foi salva quando não foi — relança pra que o
    // try/catch de quem chama trate de verdade (ex: registrar escalonamento).
    console.error('❌ [Conversas] falha ao gravar mensagem ENVIADA — resposta do agente perdida do histórico:', { tenantId, phone, id, message: error.message });
    throw new Error(`Falha ao gravar mensagem enviada: ${error.message}`);
  }
  await db.from('conversations').update({ updated_at: new Date().toISOString() }).eq('id', conv.id);
  emitConversationUpdated(tenantId, phone);
  // Registra a marca de eco DEPOIS do envio real (webhooks.ts/conversations.ts
  // sempre chamam recordOutgoingMessage só após a chamada de envio ter tido
  // sucesso) — só pra tenant conectado via Evolution API o eco fromMe:true
  // chega de volta; pra Meta essa marca simplesmente nunca é
  // consumida e expira sozinha (sem custo real). Ver outboundEchoTracker.ts.
  // A namespaced Evolution ID already reconciles the echo exactly.
  if (!customId?.startsWith('evo:')) {
    registerPendingEcho(tenantId, phone, message.type, message.type === 'text' ? message.text : undefined).catch(() => {});
  }
  // TASK-0423 — achado real (tenant Monique, conversa com Ruth Gonzalez,
  // 16/09/2026): um operador respondeu manualmente pelo painel (19:35) a um
  // cliente com uma pendência de reengajamento 'customer_reply' aberta, mas
  // resolveOpenEscalationsAfterManualReply (conversations.ts) só resolve
  // ESCALONAMENTOS — nunca cancelava a pendência do funil. O job automático
  // (pendingFollowUpJob.ts) não sabe que um humano já reengajou o cliente,
  // então disparou por conta própria ~7min depois (19:42) uma mensagem quase
  // idêntica, redundante. Só operador (sentBy='operator') conta como reengajamento
  // de verdade — 'campaign' é envio em massa automático, não alguém cuidando
  // desta conversa específica. Best-effort: nunca derruba o envio real por
  // causa disso.
  if (sentBy === 'operator') {
    clearPendingFollowUp(tenantId, phone, 'customer_reply').catch(() => {});
  }
}

/** Mantém o retorno completo usado pelas ações do painel que pedem o snapshot. */
export async function recordOutgoingMessage(...args: Parameters<typeof persistOutgoingMessage>): Promise<StoredConversation> {
  await persistOutgoingMessage(...args);
  return (await getConversation(args[0], args[1]))!;
}

/**
 * Encaminha uma mensagem existente pra outro contato — sempre dentro do
 * MESMO tenant, nunca cross-tenant: tanto a busca da mensagem original
 * quanto o destino (toPhone) são resolvidos com o tenantId do JWT, nunca
 * com um id vindo do body. Grava como nova mensagem enviada (sender=
 * 'agent'), com forwarded_from_message_id apontando pra original —
 * metadado só do painel, não reflete no WhatsApp real via Meta Cloud API.
 */
export async function forwardMessage(tenantId: string, messageId: string, toPhone: string): Promise<StoredConversation> {
  const db = getDb();
  const { data: original } = await db.from('messages').select('id, type, text').eq('tenant_id', tenantId).eq('id', messageId).maybeSingle();
  if (!original) throw new Error('Mensagem original não encontrada.');
  return recordOutgoingMessage(
    tenantId,
    toPhone,
    { type: original.type, text: original.text ?? undefined, timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) },
    'operator', // encaminhar é sempre uma ação manual do operador clicando no painel
    undefined,
    original.id
  );
}

/**
 * Reage a uma mensagem com um emoji — upsert por ator: reagir de novo troca
 * a reação anterior do mesmo ator, nunca acumula infinito. Metadado só do
 * painel (a Meta Cloud API não expõe reagir a mensagem já enviada).
 */
export async function reactToMessage(tenantId: string, messageId: string, emoji: string, by: 'agent' | 'lead'): Promise<MessageReaction[]> {
  const db = getDb();
  const { data: existing } = await db.from('messages').select('id, reactions, conversation_id').eq('tenant_id', tenantId).eq('id', messageId).maybeSingle();
  if (!existing) throw new Error('Mensagem não encontrada.');
  const reactions: MessageReaction[] = ((existing.reactions as MessageReaction[]) || []).filter((r) => r.by !== by);
  reactions.push({ emoji, by, at: new Date().toISOString() });
  await db.from('messages').update({ reactions }).eq('id', existing.id);
  await emitUpdatedByConversationId(tenantId, existing.conversation_id);
  return reactions;
}

export interface MessageForReply {
  id: string;
  sender: 'lead' | 'agent';
  type: StoredMessage['type'];
  text?: string;
}

/**
 * Busca só os campos necessários pra montar o contexto de "responder a"
 * numa API real (Meta `context.message_id` / Evolution `quoted`) — nunca
 * cross-tenant. Ver server/routes/conversations.ts (POST /send).
 */
export async function getMessageForReply(tenantId: string, messageId: string): Promise<MessageForReply | undefined> {
  const db = getDb();
  const { data } = await db.from('messages').select('id, sender, type, text').eq('tenant_id', tenantId).eq('id', messageId).maybeSingle();
  if (!data) return undefined;
  return { id: data.id, sender: data.sender, type: data.type, text: data.text ?? undefined };
}

/** Atualiza o texto de uma mensagem já registrada (ex: placeholder de áudio → transcrição real). */
export async function updateMessageText(tenantId: string, phone: string, id: string, newText: string): Promise<void> {
  const db = getDb();
  await db.from('messages').update({ text: newText }).eq('tenant_id', tenantId).eq('id', id);
  const { data: existing } = await db.from('conversations').select('id').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  if (existing) await db.from('conversations').update({ updated_at: new Date().toISOString() }).eq('id', existing.id);
  emitConversationUpdated(tenantId, phone);
}

/**
 * Ordena conversas fixadas primeiro (mais recentemente fixada primeiro),
 * depois pela última atividade — mesma regra pra ativas e arquivadas.
 */
function sortConversations(a: StoredConversation, b: StoredConversation): number {
  if (a.pinnedAt && b.pinnedAt) return b.pinnedAt.localeCompare(a.pinnedAt);
  if (a.pinnedAt) return -1;
  if (b.pinnedAt) return 1;
  return b.updatedAt.localeCompare(a.updatedAt);
}

/**
 * Por padrão, exclui conversas arquivadas da lista principal — pra elas
 * aparecerem, passe includeArchived (usado pela seção "Arquivadas" do
 * painel). Testado em conversationStoreOrganization.test.ts.
 */
export async function listConversations(tenantId: string, opts: { includeArchived?: boolean } = {}): Promise<StoredConversation[]> {
  const db = getDb();
  let data: any[] | null;
  let error: any;
  ({ data, error } = await db
    .from('conversation_list_summaries')
    .select(CONVERSATION_LIST_SUMMARY)
    .eq('tenant_id', tenantId)
    .order('updated_at', { ascending: false }));

  let rowsWithIds: Array<{ rowId: string; conversation: StoredConversation }>;
  const missingSummaryView = error && (
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    String(error.message || '').includes('conversation_list_summaries')
  );
  if (missingSummaryView) {
    // Compatibilidade durante a janela entre deploy e aplicação da migration.
    // Assim a aplicação continua funcionando, mas volta temporariamente ao
    // caminho caro até a view 0041 existir no Supabase.
    const fallback = await db
      .from('conversations')
      .select(CONVERSATION_WITH_MESSAGES)
      .eq('tenant_id', tenantId)
      .order('updated_at', { ascending: false });
    if (fallback.error) throw fallback.error;
    rowsWithIds = (fallback.data as unknown as ConversationRow[]).map((row) => ({
      rowId: row.id,
      conversation: toStoredConversation(row),
    }));
  } else {
    if (error) throw error;
    const rows = (data || []) as unknown as ConversationSummaryRow[];
    rowsWithIds = rows.map((row) => ({
      rowId: row.id,
      conversation: toStoredConversationSummary(row),
    }));
  }

  // Uma query só pras etiquetas de todas as conversas do tenant, em vez de
  // N+1 (uma por conversa) — agrupa por conversation_id em memória.
  const labelsByConversationId = await listLabelsByConversationId(tenantId);
  const all = rowsWithIds.map(({ rowId, conversation }) => ({
    ...conversation,
    labels: labelsByConversationId.get(rowId) || [],
  }));
  const visible = opts.includeArchived ? all : all.filter((c) => !c.archivedAt);
  return visible.sort(sortConversations);
}

export interface ConversationListPageOptions {
  limit: number;
  offset: number;
  scope: 'active' | 'archived' | 'all';
  filter?: 'unread' | 'window_open' | 'window_closed';
  search?: string;
  phone?: string;
}

// The existing phone refresh can read one projected card. Never use the partial
// shadow projection for the main page, searches, or filters: untouched rows
// are intentionally not backfilled and must remain visible on the old path.
const PROJECTED_PHONE_FIELDS = 'id,tenant_id,phone,name,geo_restriction,updated_at,archived_at,pinned_at,muted,manually_unread,ad_headline,ai_blocked_at,ad_greeting_matched_at,last_read_at,phone_number_id,atendimento_card_v2';
type ProjectedPhoneCard = {
  lastMessageId: string | null;
  sender: MessageRow['sender'] | null;
  type: MessageRow['type'] | null;
  sentBy: MessageRow['sent_by'] | null;
  preview: string | null;
  lastMessageAt: string | null;
  lastLeadAt: string | null;
  unread: number;
  replyToMessageId: string | null;
  forwardedFromMessageId: string | null;
  reactions: MessageReaction[] | null;
};

async function getProjectedPhoneSummary(tenantId: string, options: ConversationListPageOptions): Promise<ConversationSummaryRow | undefined> {
  if (process.env.ATENDIMENTO_PROJECTED_PHONE_TENANT_ID !== tenantId ||
      options.limit !== 1 || options.offset !== 0 || options.scope !== 'all' ||
      !options.phone || options.search || options.filter) return;

  // The scoped view enforces the DB switch in the same request.
  const projected = await getDb().from('atendimento_projected_phone_cards').select(PROJECTED_PHONE_FIELDS)
    .eq('tenant_id', tenantId).eq('phone', options.phone).maybeSingle();
  if (projected.error || !projected.data) return;
  const { atendimento_card_v2: card, ...row } = projected.data as unknown as
    Omit<ConversationRow, 'messages'> & { atendimento_card_v2: ProjectedPhoneCard | null };

  // V1 of the projection intentionally excludes non-text media metadata.
  // Keep the verified legacy contract for those cards during this pilot.
  if (!card || card.type !== 'text' || typeof card.preview !== 'string') return;

  return {
    ...row,
    last_message_id: card.lastMessageId,
    last_message_sender: card.sender,
    last_message_type: card.type,
    last_message_text: card.preview,
    last_message_created_at: card.lastMessageAt,
    last_message_reply_to_message_id: card.replyToMessageId,
    last_message_forwarded_from_message_id: card.forwardedFromMessageId,
    last_message_reactions: card.reactions,
    last_message_sent_by: card.sentBy,
    unread_count: card.unread,
    last_lead_message_at: card.lastLeadAt,
  };
}

export async function listConversationPage(tenantId: string, options: ConversationListPageOptions): Promise<{
  conversations: StoredConversation[];
  nextOffset: number | null;
}> {
  const limit = Math.max(1, Math.min(100, options.limit));
  const offset = Math.max(0, options.offset);
  const card = await getProjectedPhoneSummary(tenantId, options);
  if (card) {
    const labels = await listLabelsByConversationId(tenantId, [card.id]);
    return { conversations: [{ ...toStoredConversationSummary(card), labels: labels.get(card.id) || [] }], nextOffset: null };
  }
  let query = getDb().from('conversation_list_summaries').select(CONVERSATION_LIST_SUMMARY).eq('tenant_id', tenantId);
  if (options.scope === 'active') query = query.is('archived_at', null);
  if (options.scope === 'archived') query = query.not('archived_at', 'is', null);
  if (options.phone) query = query.eq('phone', options.phone);
  if (options.search) {
    // Quote the literal at the PostgREST grammar boundary, including LIKE metacharacters.
    const literal = options.search.replace(/[\\%_*]/g, (value) => '\\' + (value === '*' ? '%' : value));
    const pattern = '"%' + literal.replace(/[\\"]/g, (value) => '\\' + value) + '%"';
    query = query.or('name.ilike.' + pattern + ',phone.ilike.' + pattern + ',last_message_text.ilike.' + pattern);
  }
  if (options.filter === 'unread') query = query.or('unread_count.gt.0,manually_unread.eq.true');
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  if (options.filter === 'window_open') query = query.gt('last_lead_message_at', cutoff);
  if (options.filter === 'window_closed') query = query.or('last_lead_message_at.lte.' + cutoff + ',last_lead_message_at.is.null');

  const { data, error } = await query
    .order('pinned_at', { ascending: false, nullsFirst: false })
    .order('updated_at', { ascending: false })
    .order('id', { ascending: false })
    .range(offset, offset + limit);
  if (error) throw error;
  const rows = (data || []) as unknown as ConversationSummaryRow[];
  const page = rows.slice(0, limit);
  const labels = await listLabelsByConversationId(tenantId, page.map((row) => row.id));
  return {
    conversations: page.map((row) => ({ ...toStoredConversationSummary(row), labels: labels.get(row.id) || [] })),
    nextOffset: rows.length > limit ? offset + limit : null,
  };
}

/**
 * Leitura enxuta para o CRM. O CRM precisa apenas dos dados de identificação
 * e da última mensagem; carregar etiquetas, contadores de não lidas e o
 * histórico inteiro cria trabalho desnecessário numa tela que lista todos os
 * contatos do tenant.
 */
export async function listCrmConversationSummaries(tenantId: string): Promise<Array<{
  phone: string;
  name?: string;
  updatedAt: string;
  lastMessage?: string;
}>> {
  const db = getDb();
  const { data, error } = await db
    .from('conversation_list_summaries')
    .select('phone, name, updated_at, archived_at, last_message_text')
    .eq('tenant_id', tenantId)
    .order('updated_at', { ascending: false });

  const missingSummaryView = error && (
    error.code === 'PGRST205' ||
    error.code === '42P01' ||
    String(error.message || '').includes('conversation_list_summaries')
  );
  if (missingSummaryView) {
    // Compatibilidade temporária enquanto a view 0041 ainda não existe no
    // ambiente. O caminho normal acima nunca carrega o histórico completo.
    return (await listConversations(tenantId, { includeArchived: true })).map((conversation) => ({
      phone: conversation.phone,
      name: conversation.name,
      updatedAt: conversation.updatedAt,
      lastMessage: conversation.messages[conversation.messages.length - 1]?.text,
    }));
  }
  if (error) throw error;

  return ((data || []) as Array<{
    phone: string;
    name: string | null;
    updated_at: string;
    archived_at: string | null;
    last_message_text: string | null;
  }>)
    .map((row) => ({
      phone: row.phone,
      name: row.name || undefined,
      updatedAt: row.updated_at,
      lastMessage: row.last_message_text || undefined,
    }));
}

/** Read timestamps only for contacts that actually have an active escalation.
 * Bounded batches keep the request URL and PostgREST row count below their limits.
 * A null value is authoritative: no customer message is available for that phone.
 */
export async function listLastLeadMessageTimestamps(
  tenantId: string,
  phones: Iterable<string>,
): Promise<Map<string, string | null>> {
  const requested = [...new Set(phones)].filter(Boolean);
  const timestamps = new Map<string, string | null>(requested.map(phone => [phone, null]));
  if (requested.length === 0) return timestamps;

  const db = getDb();
  const batchSize = 100;
  for (let offset = 0; offset < requested.length; offset += batchSize) {
    const batch = requested.slice(offset, offset + batchSize);
    const { data, error } = await db
      .from('conversation_list_summaries')
      .select('phone, last_lead_message_at')
      .eq('tenant_id', tenantId)
      .in('phone', batch);
    const missingSummaryView = error && (
      error.code === 'PGRST205' || error.code === '42P01' ||
      error.code === '42703' || error.code === 'PGRST204'
    );
    if (missingSummaryView) {
      // Legacy installations without the view still read at most one
      // timestamp per contact, never the messages or conversation labels.
      // Keep compatibility bounded in concurrency as well as response size.
      for (let index = offset; index < requested.length; index += 8) {
        await Promise.all(requested.slice(index, index + 8).map(async phone => {
          const { data: conversation, error: conversationError } = await db
            .from('conversations').select('id').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
          if (conversationError) throw conversationError;
          if (!conversation) return;
          const { data: lead, error: messageError } = await db
            .from('messages').select('created_at').eq('tenant_id', tenantId)
            .eq('conversation_id', conversation.id).eq('sender', 'lead')
            .order('created_at', { ascending: false }).limit(1).maybeSingle();
          if (messageError) throw messageError;
          timestamps.set(phone, lead?.created_at ?? null);
        }));
      }
      return timestamps;
    }
    if (error) throw error;
    for (const row of data || []) timestamps.set(row.phone, row.last_lead_message_at ?? null);
  }
  return timestamps;
}

/**
 * Consulta leve (sem histórico de mensagens) só do `phone_number_id` da
 * conversa — usado antes de qualquer envio de resposta (manual ou da IA)
 * pra saber qual número usar (ver `resolveCredentialsForConversation`).
 * `null` tanto pra conversa legada (nunca setou) quanto pra conversa
 * inexistente ainda — em ambos os casos o resolvedor cai no número
 * operacional do tenant, que é o comportamento de sempre.
 */
export async function getConversationPhoneNumberId(tenantId: string, phone: string): Promise<string | null> {
  const db = getDb();
  const { data } = await db.from('conversations').select('phone_number_id').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  return data?.phone_number_id ?? null;
}

export function getConversation(tenantId: string, phone: string): Promise<StoredConversation | undefined>;
export function getConversation(tenantId: string, phone: string, options: { onlyName: true }): Promise<Pick<StoredConversation, 'name'> | undefined>;
export async function getConversation(tenantId: string, phone: string, options?: { onlyName: true }): Promise<StoredConversation | Pick<StoredConversation, 'name'> | undefined> {
  const db = getDb();
  if (options?.onlyName) {
    const { data } = await db.from('conversations').select('name').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
    return data ? { name: data.name || undefined } : undefined;
  }
  const { data } = await db
    .from('conversations')
    .select(CONVERSATION_WITH_MESSAGES)
    .eq('tenant_id', tenantId)
    .eq('phone', phone)
    .maybeSingle();
  if (!data) return undefined;
  const conv = toStoredConversation(data as unknown as ConversationRow);
  conv.labels = await listLabels(tenantId, phone);
  return conv;
}

export async function getConversationSendState(
  tenantId: string,
  phone: string,
): Promise<Pick<StoredConversation, 'aiBlockedAt' | 'operatorAiReleaseAt' | 'messages'> | undefined> {
  const { data, error } = await getDb()
    .from('conversations')
    .select('ai_blocked_at, operator_ai_release_at, messages(id, created_at)')
    .eq('tenant_id', tenantId)
    .eq('phone', phone)
    .eq('messages.sender', 'agent')
    .eq('messages.sent_by', 'operator')
    .order('created_at', { ascending: false, referencedTable: 'messages' })
    .order('id', { ascending: false, referencedTable: 'messages' })
    .limit(1, { referencedTable: 'messages' })
    .maybeSingle();
  if (error) throw error;
  if (!data) return undefined;

  return {
    aiBlockedAt: data.ai_blocked_at || undefined,
    operatorAiReleaseAt: data.operator_ai_release_at || undefined,
    messages: (data.messages || []).map((message) => ({
      id: message.id,
      timestamp: message.created_at,
      sender: 'agent',
      sentBy: 'operator',
      type: 'text',
    })),
  };
}

const MESSAGE_PAGE_COLUMNS = 'id, sender, type, text, created_at, reply_to_message_id, forwarded_from_message_id, reactions, sent_by, operator_name';

function toStoredMessages(rows: MessageRow[]): StoredMessage[] {
  return rows.map((m) => ({
    id: m.id,
    sender: m.sender,
    type: m.type,
    text: m.text || undefined,
    timestamp: m.created_at,
    replyToMessageId: m.reply_to_message_id || undefined,
    forwardedFromMessageId: m.forwarded_from_message_id || undefined,
    reactions: m.reactions && m.reactions.length ? m.reactions : undefined,
    sentBy: m.sent_by || undefined,
    operatorName: m.operator_name || undefined,
  }));
}

export interface ConversationMessagesPage {
  messages: StoredMessage[];
  /** Só relevante numa página "mais antigas" (beforeTimestamp) — indica se ainda existe histórico anterior a paginar. */
  hasMore: boolean;
}

/**
 * Página de mensagens — achado real, 04/09/2026 ("Carregando histórico
 * completo" toda vez que abre uma conversa, demora e atrapalha em rede
 * fraca): `getConversation` acima carrega TODO o histórico de uma vez, e o
 * painel chamava ele inteiro só pra abrir o chat. Este endpoint busca uma
 * janela por vez, igual ao WhatsApp real — as mais recentes na abertura,
 * mensagens antigas conforme o operador rola pra cima (`beforeTimestamp`), e
 * as novas que chegam com a conversa já aberta (`afterTimestamp`, usado pelo
 * SSE em vez de recarregar a página inteira de novo).
 * `getConversation` continua intacto e usado pelos outros consumidores
 * (prompt da IA, backup em planilha, retry de transcrição) que precisam do
 * histórico completo pra funcionar direito — nunca trocar esses pela versão
 * paginada.
 */
export async function getConversationMessagesPage(
  tenantId: string,
  phone: string,
  opts: { limit?: number; beforeTimestamp?: string; afterTimestamp?: string } = {}
): Promise<ConversationMessagesPage> {
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
  const db = getDb();
  const { data: convRow } = await db
    .from('conversations')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('phone', phone)
    .maybeSingle();
  if (!convRow) return { messages: [], hasMore: false };

  const forward = Boolean(opts.afterTimestamp);
  let query = db
    .from('messages')
    .select(MESSAGE_PAGE_COLUMNS)
    .eq('tenant_id', tenantId)
    .eq('conversation_id', convRow.id);
  if (opts.afterTimestamp) {
    query = query.gt('created_at', opts.afterTimestamp);
  } else if (opts.beforeTimestamp) {
    query = query.lt('created_at', opts.beforeTimestamp);
  }

  const { data, error } = await query
    .order('created_at', { ascending: forward })
    .order('id', { ascending: forward })
    .limit(forward ? limit : limit + 1);
  if (error) throw error;

  const rows = (data || []) as MessageRow[];
  const page = rows.slice(0, limit);
  if (!forward) page.reverse();
  const messages = toStoredMessages(page);
  const delivery = await readDeliveryStatuses(tenantId, phone, messages.filter(m => m.sender === 'agent').map(m => m.id));
  for (const message of messages) {
    const status = delivery.get(message.id);
    if (status && message.sender === 'agent') message.deliveryStatus = status;
  }
  return { messages, hasMore: !forward && rows.length > limit };
}

/**
 * Marca a conversa como bloqueada por restrição geográfica da Meta (erro
 * 130497 — negócio ainda não passou pela Verificação de Negócio). Chamado
 * quando um envio falha por esse motivo específico, pra o painel mostrar um
 * aviso visível em vez do erro ficar só no log do servidor.
 */
export async function markGeoRestricted(tenantId: string, phone: string, reason: string): Promise<void> {
  const db = getDb();
  const conv = await getOrCreateConversationRow(tenantId, phone);
  const geoRestriction: GeoRestriction = { detectedAt: new Date().toISOString(), country: inferCountryFromPhone(phone), reason };
  await db.from('conversations').update({ geo_restriction: geoRestriction }).eq('id', conv.id);
  emitConversationUpdated(tenantId, phone);
}

export interface ConversationStatePatch {
  archived?: boolean;
  pinned?: boolean;
  muted?: boolean;
  unread?: boolean;
  /** Identifica o lead — troca/adiciona o nome de exibição do contato (a Meta só manda o nome do perfil de WhatsApp quando o cliente define um; muitos leads chegam só com o número). Sempre uma ação explícita do operador, nunca sobrescrita automaticamente. */
  name?: string;
  /** true pausa a IA só pra esse número (agentStatus.ts continua controlando o resto do tenant normalmente). O operador pode responder manualmente à vontade; só a resposta automática para. Origem: ação explícita do operador (lead não qualificado/insistente) OU automática, disparada por autoReply.ts (stopAutoReply) quando a IA aluciona um agendamento sem nenhuma ferramenta pra sustentar — evita repetir o mesmo erro mensagem após mensagem até um humano assumir. */
  aiBlocked?: boolean;
  /** Pedido real (20/08/2026): no modo "Só Anúncios", um lead real de anúncio às vezes chega sem ctwa_clid e sem bater em nenhum gatilho de texto configurado — a IA fica calada e o operador precisa assumir manualmente (ex: Olga Ayala, conversa iniciada por "Buenas precio??" sem referral nenhum). Deixa o operador sinalizar manualmente "esse lead é de anúncio, pode liberar a IA" sem precisar configurar um gatilho novo — mesmo efeito de markAdGreetingMatched, só que via ação humana em vez do texto batendo automaticamente. Sempre true (não existe "desmarcar" — mesma semântica idempotente/nunca-sobrescreve do resto do fluxo de ad referral). */
  adLead?: true;
  /**
   * TASK-0181 (parte 2) — pedido real do operador (01/09/2026): o gate
   * "operador ativo = IA cede a vez" (webhooks.ts, TASK-0177) pausa a IA por
   * 5min a partir da ÚLTIMA mensagem manual do operador nesta conversa —
   * numa troca rápida com o cliente, cada resposta manual renova os 5min e a
   * IA nunca recupera a vez sozinha, sem nenhum jeito de liberar na hora.
   * Sempre true (idempotente, sem "desmarcar" — mesmo padrão de adLead
   * acima): registra em operator_ai_release_at que o operador pediu
   * explicitamente pra devolver o controle agora. O gate ignora a pausa
   * automática quando esse timestamp for mais recente que a última mensagem
   * manual do operador; uma nova mensagem manual dele depois disso volta a
   * pausar normalmente (o "release" não desativa o gate pra sempre).
   */
  releaseAiNow?: true;
}

/**
 * Atualiza os estados de organização da conversa (arquivar, fixar, silenciar,
 * marcar como não lida, nome de exibição, bloquear IA). A maioria é sempre
 * uma ação explícita do operador no painel (menu ⋮ da lista) — a exceção é
 * aiBlocked, que também pode vir automaticamente de webhooks.ts (ver
 * ConversationStatePatch.aiBlocked acima). archived_at/pinned_at guardam
 * quando cada estado foi ativado (null quando desativado), pra dar pra
 * ordenar por "há quanto tempo foi fixado" sem precisar de outra coluna.
 */
export async function updateConversationState(tenantId: string, phone: string, patch: ConversationStatePatch): Promise<StoredConversation | undefined> {
  const db = getDb();
  const { data: existing } = await db.from('conversations').select('id').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  if (!existing) return undefined;

  const update: Record<string, any> = {};
  if (patch.archived !== undefined) update.archived_at = patch.archived ? new Date().toISOString() : null;
  if (patch.pinned !== undefined) update.pinned_at = patch.pinned ? new Date().toISOString() : null;
  if (patch.muted !== undefined) update.muted = patch.muted;
  if (patch.unread !== undefined) update.manually_unread = patch.unread;
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.aiBlocked !== undefined) update.ai_blocked_at = patch.aiBlocked ? new Date().toISOString() : null;
  if (patch.releaseAiNow) update.operator_ai_release_at = new Date().toISOString();
  if (patch.adLead) await markAdGreetingMatched(tenantId, phone);

  if (Object.keys(update).length > 0) {
    const { error } = await db.from('conversations').update(update).eq('id', existing.id);
    if (error) throw error;
  }
  emitConversationUpdated(tenantId, phone);
  return getConversation(tenantId, phone);
}

/** Limpa o histórico de mensagens de um número específico, mas mantém o contato/lead (nome, telefone). */
export async function clearConversationHistory(tenantId: string, phone: string): Promise<StoredConversation | undefined> {
  const db = getDb();
  const { data: existing } = await db.from('conversations').select('id').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  if (!existing) return undefined;
  await db.from('messages').delete().eq('conversation_id', existing.id);
  await db.from('conversations').update({ updated_at: new Date().toISOString() }).eq('id', existing.id);
  emitConversationUpdated(tenantId, phone);
  return getConversation(tenantId, phone);
}

/** Remove o contato inteiro (não só as mensagens) — usado quando o operador exclui a conversa da lista. */
export async function deleteConversation(tenantId: string, phone: string): Promise<boolean> {
  const db = getDb();
  const { data, error } = await db.from('conversations').delete().eq('tenant_id', tenantId).eq('phone', phone).select('id');
  if (error) throw error;
  const deleted = !!data?.length;
  if (deleted) {
    // Achado real (04/09/2026, TASK-0260): `conversations`/`messages` são
    // apagadas aqui (cascade via FK), mas `contact_agent_memory` (intenção
    // atual, resumo, objeções, fatos confirmados — a "memória operacional"
    // que `loadAgentContextPack` recarrega a cada turno) é uma tabela à
    // parte, chaveada só por tenant_id+phone, sem FK pra `conversations` —
    // nunca era limpa. Resultado: apagar a conversa pra um teste limpo não
    // zerava o contexto de verdade; a próxima mensagem do mesmo telefone
    // ainda carregava a memória antiga. `appointments`/`escalations`
    // continuam intocados de propósito (são fonte de verdade de agenda/
    // escalonamento real, não "memória de chat" — ver comentário da
    // migration 0042).
    await deleteContactAgentMemory(tenantId, phone).catch((err) =>
      console.warn(`⚠️  [Contact Memory] tenant=${tenantId} falha não bloqueante ao apagar memória junto com a conversa:`, (err as Error).message)
    );
    emitConversationUpdated(tenantId, phone);
  }
  return deleted;
}

/** Remove uma única mensagem — usado quando o operador apaga um item específico do histórico. */
export async function deleteMessage(tenantId: string, phone: string, messageId: string): Promise<boolean> {
  const db = getDb();
  const { data, error } = await db.from('messages').delete().eq('tenant_id', tenantId).eq('id', messageId).select('id');
  if (error) throw error;
  const deleted = !!data?.length;
  if (deleted) emitConversationUpdated(tenantId, phone);
  return deleted;
}
