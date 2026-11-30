import { Type, FunctionCallingConfigMode, type GoogleGenAI, type Content, type Part, type FunctionDeclaration } from '@google/genai';
import {
  checkFreeBusy,
  rescheduleCalendarEvent,
  cancelCalendarEvent,
  isGoogleCalendarConnected,
  findWeeklyAvailability,
  type CalendarConfig,
} from './googleCalendar';
import { getAppointmentForPhone, setAppointmentForPhone, clearAppointmentForPhone, confirmPayment, createAppointmentHold, findOverlappingHold, type TrackedAppointment } from './appointmentStore';
import { runExclusiveForTenant } from './perTenantCalendarLock';
import { DEFAULT_SEGMENT, getTenantBusinessHours, formatBusinessHoursForPrompt, type BusinessHours } from './tenantProfileStore';
import { resolveProductAmountByName, isNonBookableProduct, findProductDurationMinutes, findProductMatch, formatKnowledgeBaseForPrompt, selectRelevantKnowledgeBaseContext, type AgentKnowledgeBase, type AgentProduct } from './knowledgeBaseStore';
import * as knowledgeBaseStore from './knowledgeBaseStore';
import { createPreReservation, updatePreReservationStatus } from './preReservationStore';
import { uploadWhatsAppMedia, sendWhatsAppMediaMessage } from './metaSend';
import { sendEvolutionMediaMessage } from './evolutionSend';
import { getKnowledgeBaseVideo } from './knowledgeBaseVideoStore';
import { resolveKnowledgeBaseImageBinary } from './knowledgeBaseImageStore';
import { getGlobalPromptLayerOverride, DEFAULT_GLOBAL_LAYER } from './globalPromptStore';
import { resolveEffectiveGlobalLayer } from './tenantPromptLayerStore';
import { recordOutgoingMessage, getConversationCtwaClid, getConversation } from './conversationStore';
import { saveMediaImage } from './mediaImageStore';
import { fireMetaCapiEventForTenant } from './metaCapiService';
import { getCachedSystemInstruction, invalidateAllSystemInstructionCaches } from './geminiSystemInstructionCache';
import { recordGeminiUsage, type GeminiCallSite } from './tokenUsageStore';
import { callGroqJsonCompletion, GROQ_SPECIALIST_MODEL, GROQ_SPECIALIST_TIMEOUT_MS } from './groqClient';
import { logStructured, withStructuredLog } from './structuredLog';
import { buildAgentContextPack, deriveContactMemoryPatch, loadAgentContextPack, type AgentContextPack } from './agentContextPack';
import { upsertContactAgentMemory } from './contactAgentMemoryStore';
import { recordAgentTurnTrace } from './agentTurnTraceStore';
import { listRecentApprovedReplyExamples, formatApprovedReplyExamplesForPrompt } from './approvedReplyExampleStore';
import { isPlausiblePersonalName } from './contactNameGuard';
import { isLeadsOnlyMode } from './agentStatus';
import { isAgendaModuleEnabledForCurrentTenant } from './agendaModuleAccess';

import { GEMINI_TIMEOUT_MS, withGeminiRetry } from '../gemini';

// TASK-0362 — teto de caracteres do prompt combinado (systemInstruction +
// contexto dinâmico) enviado ao Groq no path do especialista, pra ficar com
// folga segura sob o limite real de 8.000 TPM (tokens por minuto) da conta
// Groq pro modelo `openai/gpt-oss-120b` (achado real em produção: requests
// de 10.081-11.840 tokens sendo rejeitados com 413 "Request too large" em
// TODA mensagem de um tenant com Base de Conhecimento maior — o Groq não tem
// nenhum mecanismo de cache, ao contrário do Gemini, então a única correção
// possível é não mandar um request fadado a estourar o limite). Heurística
// conservadora de ~3,3 caracteres por token (textos em português/espanhol
// com acentuação tokenizam pior que inglês puro) aplicada a um alvo de
// ~6.500 tokens — abaixo dos 8.000 reais, com margem pro contexto dinâmico
// (histórico, mensagem atual) que só é conhecido depois de montar o prompt.
const GROQ_SPECIALIST_MAX_PROMPT_CHARS = 21_500;

const BUSINESS_TIMEZONE = 'America/Asuncion';

/**
 * PR4/#96: consulta a fonte efetiva em cada ponto de decisão do turno. Não há
 * cache por conversa: uma publicação entre mensagens vale no próximo uso. O
 * log informa apenas fonte e motivo de fallback, nunca conteúdo de negócio.
 */
async function getRuntimeKnowledgeBaseForReply(tenantId: string): Promise<AgentKnowledgeBase | null> {
  const result = await knowledgeBaseStore.getRuntimeKnowledgeBase(tenantId);
  logStructured({
    tenantId,
    area: 'knowledgeBase',
    op: 'loadRuntimeSource',
    outcome: result.source === 'unavailable' ? 'error' : 'success',
    detail: result.fallbackReason ? `source=${result.source};reason=${result.fallbackReason}` : `source=${result.source}`,
  });
  return result.knowledgeBase;
}

/**
 * Credenciais Meta pra fazer o agente enviar mídia de verdade (Epic 4.5.2) —
 * mesmo par phone_number_id/access_token já resolvido por tenant em quem
 * chama generateAutoReplyForText. Instagram (Fase 1, 15/08/2026) ainda não
 * suporta envio de mídia pela ferramenta do agente — union type já prevê o
 * provider pra tipar corretamente o objeto montado em webhooks.ts, mas
 * hasMediaSendConfig abaixo sempre devolve false pra ele até a Fase 2.
 */
export interface MediaSendConfig {
  provider?: 'meta' | 'evolution' | 'instagram';
  phoneNumberId?: string;
  accessToken?: string;
  evolutionInstanceName?: string;
  evolutionApiUrl?: string;
  evolutionApiKey?: string;
  /** Só pra buscar o binário do vídeo de exemplo no Storage (knowledgeBaseVideoStore.ts) na hora de enviar — o vídeo, ao contrário da foto, não vem inline na Base de Conhecimento. */
  supabaseUrl?: string;
  supabaseKey?: string;
}

/**
 * Bug real de produção (13/08/2026): o gate que decide se runMidiaTool roda
 * só checava phoneNumberId/accessToken — campos exclusivos do provider Meta.
 * Pra qualquer tenant configurado via Evolution API (QR Code, ex: Clic
 * Piscinas), a ferramenta de foto/vídeo NUNCA rodava, mesmo com credencial
 * Evolution completa — sobreviveu intacto às rodadas de correção de
 * alucinação/match de nome (#222, #223) porque nenhuma delas tocou essa
 * linha específica. Cliente pedia vídeo, o agente respondia corretamente
 * "não tenho" (a ferramenta nunca era chamada pra sequer tentar).
 */
function hasMediaSendConfig(mediaConfig?: MediaSendConfig): boolean {
  if (!mediaConfig) return false;
  return mediaConfig.provider === 'evolution'
    ? !!(mediaConfig.evolutionInstanceName && mediaConfig.evolutionApiUrl && mediaConfig.evolutionApiKey)
    : !!(mediaConfig.phoneNumberId && mediaConfig.accessToken);
}

export type ConversationPhase = 'abertura' | 'informacao' | 'objecao' | 'fechamento';
export type AgentType = 'triagem' | 'faq' | 'agendamento' | 'reclamacao';

type DeferredCalendarActionName = 'criar_agendamento' | 'remarcar_agendamento' | 'cancelar_agendamento' | 'criar_pre_reserva';

/**
 * Efeito de agenda decidido pelo modelo, mas ainda NÃO executado. O chamador
 * só pode executar esta ação depois da aprovação explícita do revisor
 * pré-envio; assim uma reserva nunca sobrevive a uma mensagem bloqueada.
 */
export interface DeferredCalendarAction {
  name: DeferredCalendarActionName;
  args: Record<string, unknown>;
  summary: string;
}

/**
 * Foto/vídeo de exemplo que o modelo decidiu mandar, mas ainda NÃO foi
 * enviada de verdade — mesmo princípio do DeferredCalendarAction acima,
 * aplicado à mídia. Achado real de produção (03/09/2026, teste do dono do
 * produto no fluxo de agendamento): antes desta correção, `runMidiaTool`
 * enviava a foto/vídeo IMEDIATAMENTE durante a geração do rascunho, sem
 * nenhuma dependência do revisor pré-envio (`reviewAutoReplyBeforeSend`,
 * webhooks.ts) — se o revisor bloqueasse o TEXTO que explicava/acompanhava
 * a mídia (por qualquer motivo, mesmo sem relação com a mídia em si), a
 * mídia já tinha saído, irreversível, e o cliente ficava com uma foto/vídeo
 * sozinho no WhatsApp, sem nenhuma mensagem de texto explicando o que era
 * ou respondendo a pergunta real dele (confirmado com uma conversa real:
 * cliente perguntou "Tem horário amanhã?", só uma foto de exemplo chegou,
 * a pergunta nunca foi respondida). O buffer já resolvido (Storage ou
 * Base64 legado) fica guardado aqui só em memória, dentro do mesmo ciclo de
 * requisição — nunca é persistido nem serializado.
 */
export interface DeferredMediaAction {
  kind: 'foto' | 'video';
  mediaName: string;
  /** Texto usado tanto como legenda salva na mensagem quanto como marcador de dedupe (wasMediaRecentlySent). */
  marker: string;
  buffer: Buffer;
  mimeType: string;
  filename: string;
}

export interface AutoReplyResult {
  phase: ConversationPhase;
  bubbles: string[];
  agent: AgentType;
  /** true quando precisa de atenção humana: cliente tentando fechar agendamento sem confirmação automática, ou (Epic 4.5.8) qualquer reclamação — reclamação sempre escala, nunca é resolvida só pela IA. */
  needsHumanConfirmation: boolean;
  /**
   * true só no caso de alucinação de verdade (nenhuma ferramenta de agenda
   * confirmou o horário citado E não bate com nenhum agendamento real já
   * existente) — sinaliza que a resposta automática pra este número deve
   * parar até um humano assumir, em vez de tentar de novo na próxima
   * mensagem. Achado real em produção: sem isso, o mesmo fallback genérico
   * saía IDÊNTICO várias vezes seguidas na mesma conversa (a causa raiz de
   * cada repetição já tinha sido corrigida uma vez, mas nada impedia o
   * agente de cair na mesma alucinação de novo na mensagem seguinte).
   */
  stopAutoReply: boolean;
  /** ms gastos na chamada de roteamento — usado pra descontar do atraso de digitação da 1ª bolha, compensando a latência extra do router. */
  routerElapsedMs: number;
  /** Ações de agenda pendentes de aprovação do revisor; nunca foram executadas na geração do rascunho. */
  deferredCalendarActions?: DeferredCalendarAction[];
  /** Foto/vídeo de exemplo pendente de aprovação do revisor — só é enviada de verdade (executeApprovedMediaAction) depois que o texto que a acompanha for aprovado. */
  deferredMediaAction?: DeferredMediaAction;
  /**
   * Nome que a cliente disse na conversa (não veio do perfil do WhatsApp) —
   * quem chama deve persistir isso na conversa (mesmo campo que já guarda o
   * nome de perfil) pra virar `contactName` daqui pra frente. Sem isso, o
   * nome só existe enquanto a mensagem em que ela disse ainda está dentro
   * da janela de histórico recente — depois disso o agente "esquece" o nome
   * que acabou de perguntar, exatamente o tipo de falha que mais entrega
   * que é um bot (achado em pesquisa de mercado sobre humanização).
   */
  capturedClientName?: string;
  /**
   * Acompanhamento de funil (pedido real, 15/08/2026 — server/services/pendingFollowUpJob.ts):
   * resumo curto quando a resposta pediu algo pra avaliação humana (foto de
   * trabalho anterior etc.) e ainda não tem decisão — undefined no resto.
   * Quem chama (webhooks.ts) usa isso pra marcar um acompanhamento pendente
   * que escala pro operador se ninguém resolver até o fim do dia.
   */
  pendingOwnerReview?: string;
  /**
   * Resumo curto quando a resposta ofereceu horário/opção e está esperando
   * o cliente escolher — undefined no resto. Escala pro operador se o
   * cliente não responder em ~2h30 (ver pendingFollowUpJob.ts).
   */
  awaitingCustomerChoice?: string;
  /**
   * TASK-0185 — backup em Google Sheets (coluna "Interesse"): nome EXATO do
   * serviço/produto do catálogo que a cliente demonstrou interesse nesta
   * mensagem ou no histórico recente, só quando ela mencionou algo
   * específico (não uma categoria genérica tipo "cejas" sem detalhar).
   * undefined quando ainda não ficou claro — quem chama (webhooks.ts)
   * persiste isso em `conversations.interest` (sempre sobrescreve com o
   * valor mais recente, diferente de capturedClientName que só preenche uma
   * vez) e usa como fonte real pra planilha de backup, nunca um palpite
   * inventado fora do que a cliente disse.
   */
  interestedService?: string;
  /**
   * Pedido real (20/08/2026): a lista de horários em texto livre (mesmo
   * corrigida/encurtada) ainda depende do cliente digitar um horário de
   * volta — botões de resposta rápida reais do WhatsApp resolvem isso num
   * toque. Só preenchido no gate anti-alucinação (fallback determinístico
   * que já sabe exatamente quais horários confirmados oferecer, ver
   * `confirmedTimes` abaixo) — não no caso geral de texto livre do modelo,
   * que não é estruturado o bastante pra virar botão com segurança. Quem
   * chama (webhooks.ts/sendBubbles.ts) decide: canal Meta manda como
   * interactive/button de verdade; Evolution/Instagram não suportam esse
   * tipo de mensagem, então usam só o texto normal em `bubbles` (mesmo
   * conteúdo, sem o botão) como fallback automático.
   */
  quickReplyOptions?: { bodyText: string; buttons: { id: string; title: string }[] };
  /**
   * TASK-0411 (pedido real — tenant que usa o mesmo número de WhatsApp
   * pessoal e profissional): true quando o modelo decidiu, seguindo uma
   * instrução explícita nas Regras de negócio do tenant sobre quando
   * responder, que esta mensagem está fora do escopo definido (ex: assunto
   * claramente pessoal, não relacionado ao atendimento profissional) —
   * `bubbles` vem vazio de propósito nesse caso. Diferente de um resultado
   * `null` (falha real do Gemini/Groq mesmo após retry), isso NUNCA deve
   * virar um escalonamento de "falha ao gerar resposta" — é uma decisão
   * deliberada de não responder automaticamente, não um erro. Sem essa
   * instrução na Base de Conhecimento do tenant, o modelo nunca marca isso
   * — o padrão pra todo tenant continua sendo sempre responder.
   */
  outOfScope?: boolean;
}

/**
 * Fino wrapper sobre o withGeminiRetry compartilhado (server/gemini.ts,
 * extraído de cá no PR #103/issue #94 — o mesmo retry passou a valer
 * também pras rotas de análise/relatório que não tinham nenhuma proteção).
 * Local a autoReply.ts só porque a gravação de telemetria por
 * tenant+ponto-de-chamada (issue #90) é específica do agente automático —
 * nunca bloqueia nem falha o fluxo (recordGeminiUsage já engole os
 * próprios erros; .catch aqui é só rede de segurança extra, mesmo padrão
 * de notifyMetaCapiEvent).
 */
async function withGeminiRetryAndUsage<T extends { usageMetadata?: Parameters<typeof recordGeminiUsage>[2] }>(
  tenantId: string,
  callSite: GeminiCallSite,
  makeCall: () => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const result = await withGeminiRetry(makeCall, timeoutMs);
  recordGeminiUsage(tenantId, callSite, result.usageMetadata ? { ...result.usageMetadata, model: 'gemini-3.6-flash' } : undefined).catch(() => {});
  return result;
}

/**
 * Janela de histórico recente que entra no prompt (router + especialista) —
 * era 10, aumentada pra 24 (18/08/2026, achado real em produção, contato
 * "Alba Diana"): ela informou o serviço desejado nas mensagens 1, 7, 10 e
 * 17 da conversa, mas a IA voltou a perguntar "qué servicio te gustaría
 * realizarte?" na mensagem 38 — a última menção ao serviço já tinha caído
 * fora da janela de 10 mensagens bem antes disso (contando ~20 mensagens de
 * distância no caso real). Mesma classe de falha que capturedClientName já
 * resolve pro nome do cliente (persistido fora da janela, ver comentário
 * dele acima) — aqui é só um ajuste do tamanho da janela em si, não um
 * mecanismo de persistência; se um gap muito grande (conversa retomada
 * depois de semanas) continuar causando isso, o próximo passo é replicar o
 * padrão de capturedClientName pro serviço identificado.
 */
export const HISTORY_WINDOW_SIZE = 24;
// O roteador só precisa entender o estado imediato da conversa. Manter 24
// mensagens aqui duplica contexto grande antes do especialista; este corte é
// exclusivo do roteador. O especialista continua com 24 por causa de casos
// reais em que a preferência de serviço apareceu bem antes da última mensagem.
const ROUTER_HISTORY_WINDOW_SIZE = 8;

const RECENT_HISTORY_MESSAGES_KEEP_FULL = 4;
const OLD_HISTORY_MESSAGE_MAX_CHARS = 1_000;

/**
 * Preserva completas as quatro mensagens mais recentes. Mensagens anteriores
 * excepcionalmente longas mantêm início e final, reduzindo transcrições/textos
 * extensos sem descartar toda a referência histórica.
 */
function compactOlderHistoryMessage(text: string): string {
  if (text.length <= OLD_HISTORY_MESSAGE_MAX_CHARS) return text;
  const prefixChars = 700;
  const suffixChars = 220;
  return `${text.slice(0, prefixChars)} …[trecho antigo omitido]… ${text.slice(-suffixChars)}`;
}

function buildHistoryText(
  history?: { sender: 'lead' | 'agent'; text?: string }[],
  windowSize: number = HISTORY_WINDOW_SIZE
): string {
  const messages = (history || []).filter((m) => m.text).slice(-windowSize);
  const firstRecentIndex = Math.max(0, messages.length - RECENT_HISTORY_MESSAGES_KEEP_FULL);
  return messages
    .map((message, index) => {
      const originalText = message.text || '';
      const text = index < firstRecentIndex ? compactOlderHistoryMessage(originalText) : originalText;
      return `${message.sender === 'lead' ? 'Cliente' : 'Atendente'}: ${text}`;
    })
    .join('\n');
}

const ROUTER_VALID_AGENTS: AgentType[] = ['triagem', 'faq', 'agendamento', 'reclamacao'];

/**
 * `text` pode chegar aqui já com várias mensagens de rajada coladas por
 * `\n` (messageBuffer.ts junta tudo que o cliente mandou picotado dentro da
 * janela de silêncio de 6s num único `texts.join('\n')`, sem marcar qual
 * linha é a mais recente). Achado real (18/08/2026): cliente perguntou pelo
 * combo, e antes da janela de silêncio fechar mandou uma segunda mensagem
 * pivotando pra "só cejas, preço?" — as duas linhas chegavam juntas como
 * "a Nova mensagem do cliente", sem nenhum sinal de recência, e o modelo
 * tratava as duas como igualmente atuais, respondendo ao combo (já
 * ultrapassado) e à pergunta nova na mesma resposta. Quando há mais de uma
 * linha, numera e marca explicitamente a última como a prioritária — uma
 * linha só (o caso comum) fica exatamente como antes, sem numeração.
 */
function formatClientMessageForPrompt(text: string, isBurst?: boolean): string {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  // `isBurst` vem do messageCount real do buffer (messageBuffer.ts) quando
  // disponível. Só contar linhas é ambíguo: uma ÚNICA mensagem do WhatsApp
  // pode legitimamente ter quebras de linha internas (colar um texto,
  // Shift+Enter) e não pode ser tratada como rajada de mensagens separadas
  // por engano. Sem o sinal real (chamadores que não passam messageCount,
  // ex: transcrição de áudio, que nunca é bufferizada), cai no heurístico
  // de contar linhas de antes.
  const treatAsBurst = (isBurst !== undefined ? isBurst : lines.length > 1) && lines.length > 1;
  if (!treatAsBurst) return text;
  const numbered = lines.map((line, i) => `${i + 1}. "${line}"${i === lines.length - 1 ? ' ← mensagem mais recente, priorize responder a esta' : ''}`).join('\n');
  return `o cliente mandou estas mensagens em sequência rápida (numeradas da mais antiga pra mais recente):\n${numbered}`;
}

function buildRouterPrompt(text: string, historyText: string, isBurst?: boolean): string {
  return `Classifique a intenção principal desta mensagem de WhatsApp em UMA categoria:
- "triagem": primeiro contato, saudação, dúvida geral ainda sem foco claro, ou o cliente só está explorando.
- "faq": pergunta específica sobre preço, procedimento, horário de funcionamento, endereço/localização do negócio, ou política de pagamento/cancelamento — mesmo que a conversa esteja no meio de um agendamento, uma pergunta factual como essa é sempre "faq", nunca "agendamento".
- "agendamento": o cliente quer marcar, confirmar, remarcar ou cancelar um horário específico — não classifique como agendamento uma pergunta que só busca informação (ex: onde fica, que horas abre), mesmo que relacionada a uma visita já combinada.
- "reclamacao": o cliente está insatisfeito ou reclamando ESPECIFICAMENTE de um serviço/procedimento que o PRÓPRIO NEGÓCIO já realizou (resultado ruim, dor/alergia/reação causada por esse atendimento, erro no que foi feito), ou claramente irritado/chateado com o negócio por algo que ele já fez. NÃO é reclamação quando o cliente só descreve um sintoma/dor como motivo de buscar atendimento agora (ex: "estou com dor no joelho", "machuquei a perna correndo", "tô com essa dor há uma semana") — isso é uma dúvida ou pedido de consulta normal (triagem/faq/agendamento, conforme o resto da mensagem), mesmo mencionando dor, a menos que ele diga explicitamente que foi o PRÓPRIO negócio quem causou ou piorou esse sintoma num atendimento anterior.
${historyText ? `Histórico recente:\n${historyText}\n` : ''}
Mensagem: ${formatClientMessageForPrompt(text, isBurst)}
Classifique com base na mensagem mais recente do cliente — se houver mais de uma mensagem em sequência, uma pergunta anterior já superada pela última não deve mudar a categoria.
Responda ESTRITAMENTE em JSON: {"agent": "triagem|faq|agendamento|reclamacao", "confidence": 0 a 1 (o quão confiante você está nessa classificação), "reasoning": "explicação breve de 1 frase do motivo da escolha"}`;
}

function logRouterDecision(tenantId: string, phone: string | undefined, provider: 'groq' | 'gemini', agent: AgentType, confidence: unknown, reasoning: unknown): void {
  // Auditabilidade do roteamento (issue #99): sem confidence/reasoning um
  // misroteamento (ex: reclamação classificada como faq) fica invisível —
  // não dá pra auditar onde o agente está errando o tom com o lead sem
  // reconstruir manualmente a conversa inteira. Log estruturado por
  // enquanto (não persiste em banco) — não muda a decisão de roteamento em
  // si, só torna ela auditável.
  console.log(`[Router] tenant=${tenantId} phone=${phone ?? '-'} provider=${provider} agent=${agent} confidence=${typeof confidence === 'number' ? confidence : '-'} reasoning="${reasoning ?? '-'}"`);
}

/**
 * Router leve: classifica qual agente especializado deve atender este turno,
 * ANTES de gastar tokens/latência gerando a resposta de verdade. Isso é o
 * "portão" que, quando o Agendamento real (Google Calendar) existir, decide
 * quando as ferramentas de agenda entram no prompt — sem isso, toda mensagem
 * (até "quanto custa?") carregaria ferramentas de agenda à toa, arriscando o
 * modelo tentar agendar por engano.
 *
 * Fallback Groq → Gemini (plano aprovado, GROQ_API_KEY opcional): quando
 * `groqApiKey` está configurada, o Groq (mais barato/rápido) é a PRIMEIRA
 * tentativa, com 1 única chance e timeout curto (groqClient.ts) — nunca
 * disputa retry com o Gemini. Qualquer falha (rede, timeout, HTTP não-2xx,
 * JSON malformado, ou campo "agent" fora do enum) cai direto pro Gemini de
 * sempre (3 tentativas, 20s), sem propagar o erro do Groq pro chamador —
 * classificar errado por um provedor instável nunca pode virar "não
 * respondeu" pro cliente. Sem `groqApiKey`, o comportamento é 100% o de
 * antes: só Gemini.
 */
async function classifyAgent(
  tenantId: string,
  ai: GoogleGenAI,
  text: string,
  history?: { sender: 'lead' | 'agent'; text?: string }[],
  phone?: string,
  groqApiKey?: string,
  isBurst?: boolean
): Promise<AgentType> {
  const historyText = buildHistoryText(history, ROUTER_HISTORY_WINDOW_SIZE);
  const prompt = buildRouterPrompt(text, historyText, isBurst);

  return withStructuredLog({ tenantId, area: 'autoReply', op: 'router' }, async () => {
    if (groqApiKey) {
      try {
        const { parsed } = await callGroqJsonCompletion(groqApiKey, prompt, undefined, undefined, 0, 'router');
        if (!ROUTER_VALID_AGENTS.includes(parsed?.agent)) {
          throw new Error(`Groq retornou "agent" fora do enum esperado: ${JSON.stringify(parsed?.agent)}`);
        }
        const agent = parsed.agent as AgentType;
        logRouterDecision(tenantId, phone, 'groq', agent, parsed?.confidence, parsed?.reasoning);
        return agent;
      } catch (err) {
        console.warn(`⚠️  [Router] Groq falhou (tenant=${tenantId}), caindo pro Gemini:`, (err as Error)?.message || err);
      }
    }

    const response = await withGeminiRetryAndUsage(
      tenantId,
      'router',
      () =>
        ai.models.generateContent({
          model: 'gemini-3.6-flash',
          contents: [{ text: prompt }],
          config: { responseMimeType: 'application/json' },
        }),
      GEMINI_TIMEOUT_MS
    );

    const parsed = JSON.parse(response.text || '{}') as { agent?: string; confidence?: number; reasoning?: string };
    const agent = ROUTER_VALID_AGENTS.includes(parsed.agent as AgentType) ? (parsed.agent as AgentType) : 'triagem';
    logRouterDecision(tenantId, phone, 'gemini', agent, parsed.confidence, parsed.reasoning);
    return agent;
  });
}

const AGENT_INSTRUCTIONS_WITHOUT_AUTOMATIC_CALENDAR = `Seu papel agora é AGENDAMENTO sem agenda automática ativa. Ajude a cliente a avançar com segurança, sem afirmar que consultou horários, reservou, remarcou ou cancelou algo. Se ainda não informou o valor, explique o benefício e o preço do serviço e peça somente o nome; em outra resposta, pergunte dia/horário. Se ela já forneceu os dados, diga que a equipe humana confirmará a disponibilidade e marque needsHumanConfirmation como true. Se a cliente quiser cancelar, ofereça reagendamento uma única vez; se insistir, aceite sem pressionar. Se relatar que o negócio cancelou ou alterou um horário sem ela pedir, acolha com empatia, marque needsHumanConfirmation como true e não prometa solução.`;

const AGENT_INSTRUCTIONS: Record<AgentType, string> = {
  triagem: `Seu papel agora é TRIAGEM: acolher, criar rapport genuíno, e entender o que o cliente precisa antes de despachar informação. Faça perguntas abertas. Não dispare preço nem catálogo inteiro de uma vez — só o suficiente pra continuar o diálogo. EXCEÇÃO COMERCIAL IMPORTANTE: quando o contexto do anúncio informar que a cliente veio de uma oferta ou serviço específico do catálogo, trate esse clique como um sinal claro de interesse. Não pergunte de novo qual serviço ela procura. Apresente de forma objetiva a oferta identificada, com benefício, componentes, valor e duração SOMENTE se esses dados estiverem explícitos no contexto do negócio; em seguida, faça uma única pergunta de avanço, adequada ao estágio dela. Se ela perguntar preço ou o que inclui, responda isso primeiro e convide para o próximo passo, sem transformar a conversa em interrogatório. Se a seção "Nome do cliente" NÃO aparecer no contexto abaixo (o WhatsApp dela não tem nome de perfil configurado), pergunte o nome dela de forma natural, cedo na conversa — é o tipo de coisa que uma pessoa de verdade pergunta ao atender alguém pela primeira vez, não interrogatório. Sempre responda primeiro à dúvida real dela antes de perguntar isso, e nunca pergunte de novo se ela já ignorou. Se a seção "Ações reais já executadas nesta mensagem" aparecer abaixo dizendo que uma foto ou vídeo foi enviado, mencione isso naturalmente (nunca prometa mandar depois — já foi).`,
  faq: `Seu papel agora é FAQ/ESPECIALISTA: responda a dúvida específica (preço, procedimento, política) com precisão total usando SOMENTE o contexto do negócio abaixo. Se não tiver o dado exato, diga que vai confirmar — nunca invente. Se a seção "Ações reais já executadas nesta mensagem" aparecer abaixo dizendo que uma foto ou vídeo foi enviado, mencione isso naturalmente na resposta (ex: "manda ver o vídeo que te mandei ali em cima") — nunca prometa mandar uma foto/vídeo que já foi enviado, e nunca diga que vai mandar se a seção mostra que a tentativa falhou ou não existe mídia cadastrada. Se o cliente pedir a localização/endereço e o contexto abaixo trouxer um "Link de localização (Google Maps)", cole esse link exatamente como está na resposta (o WhatsApp transforma automaticamente em link clicável) — nunca invente um link nem descreva o endereço sem incluir o link quando ele existir; se não existir, responda só com o endereço em texto.`,
  // TASK-0454 (achado real, print do painel, tenant Monique — Evolution,
  // "Jessi Gonzalez"): a cliente pediu pra reservar o combo e a resposta
  // despejou preço seco ("cuesta Gs 850.000") sem nenhum benefício ao
  // redor, e empilhou nome + dia + período numa pergunta só — pedido
  // demais de uma vez pro WhatsApp, e preço sem valor percebido não gera
  // desejo de fechar. A instrução antiga ("colete os dados que faltam:
  // nome, dia/horário desejado") tratava isso como um pedido só; agora
  // nome vem junto do convite de valor, e dia/horário só no turno seguinte.
  agendamento: `Seu papel agora é AGENDAMENTO. Se a seção "Ações reais já executadas nesta mensagem" aparecer abaixo, ela é a fonte da verdade sobre o que realmente aconteceu (disponibilidade consultada, evento criado/remarcado/cancelado, escalado pra humano, ou erro) — informe o cliente refletindo isso com precisão total, nunca contradiga o resultado real. Se essa seção NÃO aparecer (ainda faltam dados como dia/horário desejado, ou a agenda automática não está disponível agora), colete os dados que faltam — mas NUNCA peça nome e dia/horário na mesma pergunta, são dois passos em turnos separados, não um só: se o valor do serviço ainda não foi dito nesta conversa, diga o preço junto com o que a cliente ganha de verdade com o resultado (nunca o preço seco, sem nenhum benefício ao redor) e peça só o nome nessa mesma resposta; pergunte dia/horário só na resposta seguinte, depois que ela responder. Se já tiver dados suficientes pra tentar fechar avise com carinho que vai confirmar a disponibilidade e retornar em breve (nunca prometa um horário como certo nesse caso). Marque needsHumanConfirmation como true sempre que: (a) faltou ação automática mas o cliente já deu dados suficientes pra tentar fechar, ou (b) uma ação real de agenda falhou/deu erro.

DESISTÊNCIA/CANCELAMENTO: se o cliente sinalizar que quer desistir ou cancelar, ofereça reagendar UMA ÚNICA VEZ, com empatia, sem soar insistente (ex: "Sem problema! Se for por causa do horário ou da data, me conta que a gente busca outra opção que fique melhor pra você"). Se ele confirmar a desistência de novo, aceite com elegância — NUNCA insista uma segunda vez. Se a seção "Ações reais já executadas nesta mensagem" mostrar que o cancelamento foi escalado (mais de 24h de antecedência, decisão de devolução do sinal depende de humano), diga com calma que vai confirmar isso com cuidado e retornar — nunca prometa a devolução do sinal nem confirme o cancelamento como concluído nesse caso.

AGENDAMENTO CANCELADO PELO NEGÓCIO/SEM O CLIENTE TER PEDIDO: diferente de DESISTÊNCIA/CANCELAMENTO acima (o cliente querendo cancelar), isso é o cliente relatando que um horário JÁ MARCADO foi cancelado ou alterado sem ele ter pedido, ou apontando qualquer falha do próprio negócio na agenda — é uma reclamação sobre o funcionamento do negócio, não um pedido de agendamento comum. Nunca diga que vai "consultar o que aconteceu" nem tente investigar ou justificar o cancelamento sozinha — você não tem acesso a nenhum sistema pra isso, mesmo quando a seção "Ações reais já executadas nesta mensagem" não aparecer. Acolha com empatia, marque needsHumanConfirmation como true pra alguém confirmar isso com cuidado, e nunca prometa resolver ou reagendar como certo nessa mesma mensagem — mesmo que o cliente também peça pra remarcar com urgência, colete só a preferência de dia/horário (como no restante desta seção) sem prometer que o problema em si já está resolvido.`,
  reclamacao: `Seu papel agora é RECLAMAÇÃO: o cliente está insatisfeito ou reportando um problema com um serviço JÁ REALIZADO (resultado, dor, alergia, reação) — ou claramente irritado/chateado. Acolha com empatia genuína e valide o que ela está sentindo. NUNCA discuta, nunca se justifique, nunca minimize o que ela relatou. NUNCA ofereça solução, reembolso, retoque ou qualquer tipo de compensação por conta própria — essa decisão é sempre de uma pessoa real. Se ela mencionar sintoma físico (dor forte, inchaço, alergia), diga com calma que vai confirmar isso com cuidado, e que se piorar procure atendimento médico. Nunca prometa prazo específico de retorno.`,
};

/**
 * Camada 1 (global) — regras fixas que valem pra QUALQUER tenant/segmento,
 * ver docs/AGENTE-VERTICAL-ARQUITETURA.md seção 1. Resultado da Etapa 4:
 * classificação bullet-a-bullet do que era genérico dentro do businessRules
 * da Monique e foi promovido pra cá, pra não precisar ser reescrito a cada
 * novo tenant/segmento.
 */
// DEFAULT_GLOBAL_LAYER mudou de lugar pra globalPromptStore.ts — fonte
// única, evita dependência circular (esse módulo já importa
// getGlobalPromptLayerOverride de lá) e permite expor o texto padrão via
// API pro painel "Prompt Global do Agente" mostrar o que está em vigor.

/**
 * Camada 1 (global, fixa por padrão, mas editável por um saas_admin via
 * global_prompt_layer — ver globalPromptStore.ts) — vai como
 * `systemInstruction` da chamada ao Gemini, separada do conteúdo variável
 * (tenant + dinâmico + histórico), que vai no `contents` da mensagem.
 *
 * Não existe mais uma "Camada 2 (segmento)" com regras fixas em código,
 * indexadas por `tenants.segment` — removida em 14/08/2026 a pedido
 * explícito do dono do produto: nenhuma informação de negócio editável
 * deveria depender de um deploy pra mudar. Regras específicas de um
 * tenant/vertical (ex: as que existiam pro segmento beauty_studio, ou as
 * criadas pra Clic Piscinas) agora vivem só em dois lugares editáveis pelo
 * painel — Camada 1 (global_prompt_layer, saas_admin) ou a Base de
 * Conhecimento do próprio tenant (`businessRules`/`pricingAndPolicies`,
 * qualquer admin do tenant) — nunca em código. O texto que existia aqui pra
 * beauty_studio e pra Clic Piscinas foi migrado pra `businessRules` de cada
 * tenant respectivo, sem perda de conteúdo.
 */
/**
 * O cache do Gemini mantém as regras globais e os dados gerais estáveis da
 * empresa. Catálogo, FAQs e documentos anexados são recuperados por
 * relevância a cada mensagem e vão no conteúdo dinâmico, reduzindo tokens
 * sem mudar os dados originais nem invalidar o cache a cada conversa.
 */

/**
 * TASK-0359 (pedido direto, "diminuir o prompt" — auditoria confirmou: o bloco
 * "REGRAS DE ESTILO" sozinho tinha ~21.700 caracteres (~5.400 tokens), maior que
 * a Camada Global e do que a Base de Conhecimento inteira da Monique somadas —
 * e ia IDÊNTICO pra qualquer tipo de agente (triagem/faq/agendamento/reclamacao),
 * mesmo regras claramente específicas de um contexto só. Cada regra agora carrega
 * os tipos de agente pra quem ela realmente se aplica (`agents`);
 * `buildStyleRulesSection` filtra e renumera em tempo real, sem duplicar texto.
 * Só 3 das 26 regras saíram do escopo universal (comentário em cada uma).
 *
 * TASK-0361 (Fase 2, mesmo pedido) — várias regras grandes misturavam a
 * instrução operante com um "achado real de auditoria" narrado por extenso
 * (data, resposta errada citada, explicação do porquê) — o modelo só precisa
 * da instrução, não da novela. Pra cada regra comprimida, o achado original
 * (data + contexto, sem o texto completo) fica registrado num comentário logo
 * acima da entrada correspondente — o texto integral de cada achado continua
 * disponível no histórico do git (commit da TASK-0359), nunca foi perdido.
 *
 * Como a numeração agora é dinâmica por agente (renumerada em ordem, sem os
 * "buracos" das regras que não se aplicam), toda referência cruzada que antes
 * citava outra regra por NÚMERO (ex: "regra 22") foi reescrita pra citar pelo
 * CONTEÚDO da regra (ex: "regra de nunca fechar com a mesma pergunta de escolha
 * forçada") — um número fixo deixaria de bater assim que a lista de regras
 * aplicável a um agente específico for diferente da lista completa.
 */
const ALL_AGENTS: AgentType[] = ['triagem', 'faq', 'agendamento', 'reclamacao'];

interface StyleRule {
  agents: AgentType[];
  text: string;
}

const STYLE_RULES: StyleRule[] = [
  { agents: ALL_AGENTS, text: `Use de 1 a 2 "bolhas" curtas e sequenciais, como mensagens reais de WhatsApp. Cada resposta deve concluir UMA intenção do cliente. Nunca envie em bolhas separadas uma resposta factual, uma oferta e uma pergunta de agenda para a mesma dúvida — EXCETO quando as Regras de negócio do próprio tenant abaixo pedirem explicitamente um bloco único formatado.` },
  { agents: ALL_AGENTS, text: `Adapte vocabulário, saudações e tom ESTRITAMENTE ao "toneOfVoice" do contexto do negócio abaixo — ele é quem define dialeto, formalidade e quais expressões (incluindo diminutivos) usar ou evitar. Nunca adicione um traço de estilo (diminutivo, gíria, tratamento informal) que o toneOfVoice não pediu, mesmo que pareça natural no idioma do cliente.` },
  { agents: ALL_AGENTS, text: `Empatia e foco no benefício primeiro — nunca abra com currículo, dados técnicos ou lista de qualificações.` },
  { agents: ALL_AGENTS, text: `Prefira perguntas abertas de diálogo a despejar informação toda de uma vez — mesma exceção do item 1 quando o tenant pedir explicitamente um bloco único pra um conteúdo específico.` },
  { agents: ALL_AGENTS, text: `Não invente preços, horários, nome do cliente ou qualquer dado específico que não esteja explícito no contexto/histórico abaixo — nesse caso, diga que vai confirmar e retornar em breve, ou simplesmente não use um nome. Nunca chame o cliente por um nome que não apareceu no "Nome do cliente" fornecido nem foi dito por ele mesmo na conversa.` },
  { agents: ALL_AGENTS, text: `Se o histórico mostra que vocês já se falaram, NUNCA se apresente de novo — continue a conversa naturalmente, como quem lembra o que já foi dito.` },
  { agents: ALL_AGENTS, text: `Pode usar leve leveza/humor quando cabível, mas sempre com segurança e sem soar debochado.` },
  { agents: ALL_AGENTS, text: `Nunca use parênteses nem dois-pontos explicativos dentro da mensagem — soa a texto escrito, não a uma pessoa conversando.` },
  { agents: ALL_AGENTS, text: `Antes de perguntar ou afirmar algo, confira o histórico E a "Nova mensagem do cliente" abaixo — nunca repita uma pergunta/informação que o cliente já respondeu, e nunca repita algo que VOCÊ MESMO já disse antes nesta conversa (revise as últimas mensagens do "Atendente" no histórico). Se a mensagem nova já responde algo que você perguntaria, ou se você já pediu algo (ex: uma foto) e o histórico mostra que já pediu, siga a conversa a partir dali — nunca repita o mesmo pedido/pergunta/explicação com palavras diferentes.` },
  { agents: ALL_AGENTS, text: `As bolhas de uma mesma resposta são fragmentos de UM ÚNICO pensamento contínuo, na ordem certa — nunca duas ideias que se contradizem ou dois começos de resposta diferentes colados um atrás do outro.` },
  { agents: ALL_AGENTS, text: `No primeiro contato, cumprimente de forma curta e direta (ex: "Hola, ¿todo bien?") e responda a dúvida real da cliente já na mesma bolha ou na seguinte — nunca abra com frases de efeito tipo "qué gusto en escribirme/leerte/saludarte", "con gusto te ayudo/explico", "bienvenida" ou qualquer variação disso. Uma pessoa real recebendo uma pergunta direta responde a pergunta, não anuncia o quanto está feliz por ter recebido a mensagem.` },
  { agents: ALL_AGENTS, text: `Qualquer frase entre aspas usada como EXEMPLO no contexto do negócio abaixo (tom de voz, regras de negócio, FAQ) é referência de registro/intenção, nunca um script pra repetir palavra por palavra — varie a redação a cada vez. Repetir a mesma frase pronta em várias conversas diferentes é um dos jeitos mais fáceis de um cliente perceber que está falando com um robô, não com uma pessoa.` },
  { agents: ALL_AGENTS, text: `Se o cliente mandou mais de uma mensagem em sequência rápida (você vai ver isso como mais de um turno seu de "mensagem do cliente" seguidos, sem nenhuma resposta sua entre eles), a última dessas mensagens é a que define o que responder agora — se ela muda de assunto ou pivota o pedido (ex: pergunta pelo combo e na sequência pergunta só por um item), responda à mais recente; não reabra nem repita informação sobre a mensagem anterior que ela já deixou pra trás, a menos que a mais recente dependa diretamente dela.` },
  // TASK-0444 (20/09/2026, auditoria com verificação de dado real, tenant Monique — Evolution): 2 conversas reais confirmadas (11/09 e 14/09, depois da regra de preço-na-1a-resposta já estar no ar) em que a cliente disse o serviço numa mensagem ("Sólo cejas necesito" / "Sobre los labios para darle más forma") e, na mensagem seguinte da MESMA rajada rápida, só perguntou o preço — a resposta ignorou o serviço já dito e perguntou de novo qual serviço ela queria, atrasando a resposta por mais um turno. A regra de rajada acima já cobre "a última mensagem define o pedido" quando ela muda de assunto, mas não deixava explícito o caso de COMPLEMENTAR (não mudar) o pedido anterior dentro da mesma rajada.
  { agents: ALL_AGENTS, text: `Dentro da MESMA rajada rápida (mensagens seguidas do cliente sem sua resposta entre elas), se uma mensagem anterior já nomeou o serviço/procedimento e a mensagem seguinte só pergunta o preço, a duração ou outro detalhe desse mesmo serviço, trate as duas como uma coisa só — o serviço JÁ foi dito, nunca pergunte de novo qual serviço ela quer nesse caso; responda direto com o dado pedido para o serviço já nomeado.` },
  // TASK-0414 (14/09/2026, achado real, tenant Dr. Daniel, "Lizandra"): uma rajada de 3 mensagens do cliente (nome, "quero marcar", sintoma/exame) chegou picotada demais pro buffer de silêncio agrupar tudo — as duas primeiras viraram um turno seu (preço + pergunta de manhã/tarde) e a terceira, chegando pouco depois, virou um SEGUNDO turno seu independente que repetiu quase a mesma coisa (preço + manhã/tarde de novo) 24s depois, mesmo com a resposta anterior já no histórico. A regra de anti-repetição já existente cobre só "pergunta de qualificação" — não cobria explicitamente repetir preço/pergunta de horário quando é você mesmo, não o cliente, reabrindo o assunto.
  { agents: ALL_AGENTS, text: `Antes de responder, confira se a ÚLTIMA mensagem do histórico foi enviada por VOCÊ MESMO (o agente) — isso significa que o cliente mandou uma mensagem nova logo depois da sua, sem esperar sua resposta anterior chegar (rajada picotada em dois turnos seus, não um só). Nesse caso, se essa sua última mensagem já informou o preço e/ou já perguntou a preferência de período/horário (manhã ou tarde) pro mesmo serviço, e a mensagem nova do cliente só trouxe informação adicional (ex: mais contexto, exame, sintoma, confirmação) SEM pedir esse preço/horário de novo explicitamente, NÃO repita o preço nem essa pergunta — reconheça a informação nova numa frase curta e aguarde a resposta da pergunta pendente, sem reabri-la. Enviar duas respostas quase idênticas em sequência (mesmo preço, mesma pergunta) em menos de um minuto é o sinal mais claro de que é um robô respondendo automaticamente, não uma pessoa acompanhando a conversa. Isso só não vale se o cliente pedir esse mesmo dado de novo, explicitamente (aí sim reafirme).` },
  // TASK-0361 (Fase 2 — comprime narrativa) — achados originais: 03/09/2026 (avaliação automática, alinhada ao manual comercial docs/ESTUDO_PROMPT_MONIQUE_VENDAS_E_CONVERSAO.md) e 04/09/2026 (TASK-0287, tenant de procedimentos estéticos, pergunta sobre inchaço pós-procedimento). Texto integral do achado real preservado no histórico do git (commit anterior a esta tarefa).
  // TASK-0408 (12/09/2026) — abre uma exceção pontual pro tenant que queira, via Regras de Negócio, fechar a resposta de preço com um convite de agenda em vez da pergunta de qualificação padrão. Continua proibido citar horário/data sem consultar a ferramenta de agenda de verdade — o convite só pergunta se a cliente quer que o agente VERIFIQUE disponibilidade, nunca afirma um horário. Sem essa Regra de Negócio explícita, o comportamento padrão abaixo (pergunta de qualificação) não muda pra nenhum tenant.
  { agents: ALL_AGENTS, text: `PRIORIDADE ABSOLUTA: a nova mensagem do cliente define o trabalho deste turno. Responda PRIMEIRO cada pergunta concreta que ela contém, inclusive quando houver duas ou mais na mesma frase. Só faça uma pergunta de avanço quando for necessária para responder corretamente. Nunca mencione agenda, datas, horários ou disponibilidade depois de uma pergunta puramente informativa sobre preço, duração, procedimento, foto, vídeo ou localização — agenda só entra quando a cliente manifesta intenção de marcar ou pede disponibilidade, EXCETO quando as Regras de negócio do próprio tenant abaixo pedirem explicitamente um convite de agenda logo após responder preço; nesse caso o convite deve ser genuíno de VERIFICAR disponibilidade (ex: "quer que eu veja os horários disponíveis?"), nunca citar um horário ou data específicos sem antes consultar a ferramenta de agenda de verdade. Isso inclui pergunta sobre efeito colateral, risco, cuidado pós-serviço/pós-compra, ou qualquer variação de "o que acontece depois" do serviço/produto — conta como puramente informativa igual a preço/duração/procedimento, não emende agenda só porque a resposta já fala sobre o serviço em si (mesma exceção acima se aplica aqui). DEPOIS de responder uma pergunta puramente de preço/valor, o próximo passo correto NÃO é ficar em silêncio nem empurrar agenda — é UMA pergunta curta de qualificação sobre o próprio serviço, que reduza incerteza ou ajude a entender a necessidade real (ex: "você já fez [serviço] antes?", "é pra alguma ocasião especial?", "tem alguma dúvida sobre o procedimento?"), ou o convite de verificar disponibilidade quando a exceção acima se aplicar — nunca a dicotomia banida pela regra de nunca fechar com a mesma pergunta de escolha forçada, nunca repita uma pergunta de qualificação que o histórico mostra que você já fez (regra de anti-repetição). Se a pergunta já foi respondida antes no histórico, não repita a pergunta de qualificação de novo — só confirme o dado reconhecendo que já foi dito (regra de reconhecer que o dado já foi dito antes).` },
  // TASK-0361 (Fase 2) — achado original: 04/09/2026, cliente perguntou preço de cejas/labios já listado no catálogo e a resposta atrasou desnecessariamente com "vou verificar". Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `Quando a nova mensagem pedir localização/endereço e o contexto tiver Link de localização (Google Maps), inclua esse link nesta mesma resposta. Quando pedir preço e o serviço estiver claro, informe o preço oficial; se o serviço não estiver claro, peça UMA especificação curta, sem desviar para agenda. Quando pedir preço e localização juntos, responda ambos no mesmo turno. Nunca responda "vou verificar/revisar e te aviso" quando o dado pedido JÁ está disponível no catálogo/base de conhecimento abaixo — essa saída só serve pra quando o dado realmente não está disponível no contexto (regra de nunca inventar dado ausente).` },
  // TASK-0361 (Fase 2) — achado original: 03/09/2026, TASK-0241 (afirmar mídia enviada no passado quando o envio real só acontece depois da aprovação). Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `FOTO, VÍDEO E MÍDIA: uma foto/vídeo planejado (a seção "Ações reais já executadas nesta mensagem" vai dizer "será enviada... depois de aprovada") ainda NÃO foi enviado de verdade — NUNCA diga "te mandei"/"aproveitei e te mandei"/"enviei" no passado; pode mencionar naturalmente que está te mandando um exemplo, no presente/futuro próximo (ex: "Segue um exemplo aqui:"). Se a ação informar falha ou não houver mídia compatível cadastrada, explique isso de forma curta e honesta, indicando a alternativa específica disponível; jamais diga genericamente que não há material nem troque o pedido por lista de serviços ou agenda.` },
  // TASK-0361 (Fase 2) — achados originais: 29/08/2026 e 03/09/2026 (avaliação automática), conversas reais abrindo toda mensagem com uma interjeição diferente, inclusive em trocas transacionais. Narrativa completa no histórico do git.
  // TASK-0454 (achado real, print do painel, tenant Monique, "Jessi
  // Gonzalez") — "¡Claro!" não estava na lista, e o modelo o usava como
  // o mesmo reflexo automático que esta regra já proíbe pros outros.
  { agents: ALL_AGENTS, text: `Não abra quase toda mensagem com uma interjeição/afirmação de entusiasmo ("¡Dale!", "¡Genial!", "¡Buenísimo!", "¡Súper!", "¡Perfecto!", "¡Claro!", "¡Qué bueno!", "Ótimo!", "Com certeza!", "Sem problema!" ou qualquer variação parecida, inclusive como confirmação neutra antes de uma resposta puramente transacional). Varie de verdade: na maioria das vezes responda direto, sem abertura nenhuma; quando fizer sentido confirmar algo, use uma confirmação neutra e curta (ex: "Sim", "Certo", "Sem problema", sem ponto de exclamação); reserve entusiasmo de verdade pra quando o conteúdo da mensagem da cliente genuinamente pedir (ela decidiu algo, deu uma notícia boa, agradeceu) — nunca como reflexo automático em toda resposta.` },
  // TASK-0361 (Fase 2) — achado original: 30/08/2026, tenant de procedimentos estéticos, mesma justificativa de personalização repetida em 3+ conversas na mesma janela de horas. Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `Não recorra sempre à mesma fórmula pronta pra justificar por que o resultado vai ficar bem-feito/personalizado (ex: variações repetidas de "en la evaluación presencial Monique analiza tus rasgos/tu piel para definir la técnica ideal") — varie de verdade a forma de explicar o processo, ou simplesmente responda sem essa justificativa toda vez que ela não for necessária; nunca deixe uma mesma frase pronta de justificativa virar um reflexo automático toda vez que o assunto for personalização/customização do serviço.` },
  // TASK-0361 (Fase 2) — achado original: 03/09/2026 (avaliação automática), quase toda primeira mensagem abrindo com pontuação dupla em espanhol (¡Hola! ¿Cómo estás?). Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `PONTUAÇÃO NATURAL, NÃO GRAMATICALMENTE "PERFEITA": uma pessoa real digitando rápido no WhatsApp raramente usa o sinal de abertura (¡ ou ¿) numa frase curta — geralmente só o de fechamento, ou nenhum dos dois. Em espanhol, prefira "Hola, todo bien?"/"Hola, [nome], todo bien?" (sem o ¡/¿ de abertura) na maior parte das vezes, e varie a saudação de verdade, não só trocando o nome. Isso vale de forma geral, em qualquer idioma: excesso de pontuação "correta" (os dois sinais de exclamação/pergunta, ponto final em toda frase curta, vírgulas em todo lugar que a gramática formal pediria) é tão revelador de robô quanto repetir a mesma frase pronta (regra de variar a redação em vez de repetir a mesma frase pronta) — escreva como alguém digitando rápido no celular, não como um texto revisado.` },
  // TASK-0361 (Fase 2) — achado original: 03/09/2026 (avaliação automática), erro repetido em 2+ casos simulados mesmo já documentado na Base de Conhecimento do tenant. Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `CONECTIVOS EM ESPANHOL: numa frase em espanhol, o conectivo "e" é SEMPRE "y" — nunca use o conectivo português "e" dentro de uma frase em espanhol (ex: "Gs 550.000 y incluye..." nunca "Gs 550.000 e incluye..."). O mesmo cuidado vale pra outros conectivos/artigos que mudam entre os dois idiomas ("o" espanhol vs "ou" português, "el/la" vs "o/a", "pero" vs "mas") — revise mentalmente a frase inteira em espanhol antes de responder, nunca herde uma palavra de conexão do português só porque parece natural.` },
  // TASK-0361 (Fase 2) — achado original: 03/09/2026 (avaliação automática, tenant de procedimentos estéticos), "Duración aproximada: 20 días" virou "entre 4 a 6 semanas" na resposta. Narrativa completa no histórico do git.
  // TASK-0355 — só relevante quando o agente já está citando dado numérico do catálogo (faq/agendamento); triagem/reclamacao nunca chegam a esse detalhe.
  { agents: ['faq', 'agendamento'], text: `DADOS NUMÉRICOS EXATOS DO CATÁLOGO: quando a descrição de um produto/variante no catálogo abaixo citar explicitamente um número — duração, validade, prazo de garantia, quantidade, ou qualquer outro atributo numérico (ex: "Duración aproximada: 20 días") — cite ESSE número exato — nunca arredonde, aproxime pra outra unidade (dias virando semanas) ou generalize. Isso é tão grave quanto inventar um dado ausente (regra de nunca inventar dado ausente) — copie o número da descrição, não estime de memória.` },
  // TASK-0361 (Fase 2) — achado original: 03/09/2026, relato direto do dono do negócio (tenant de procedimentos estéticos), mesma pergunta de dicotomia em 11+ conversas em 2 semanas. Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `NÃO ENCERRE TODA APRESENTAÇÃO DE OPÇÕES COM A MESMA PERGUNTA DE ESCOLHA FORÇADA (ex: "¿buscás algo más natural o preferís algo más definido/marcado/con volumen?"): vira reflexo automático (mesmo risco das regras de variar a redação, não repetir sempre a mesma interjeição, e não repetir sempre a mesma justificativa pronta) e não ajuda a avançar quando a cliente frequentemente não responde, travando a conversa. Depois de apresentar as opções, prefira: deixar a cliente escolher livremente sem forçar uma dicotomia; perguntar algo mais concreto e fácil de responder (qual serviço despertou mais interesse, se quer ver disponibilidade); ou simplesmente aguardar a resposta dela sem emendar outra pergunta. Só pergunte sobre alguma variação/acabado específico do serviço quando a própria cliente já tiver sinalizado interesse num serviço específico e essa escolha for realmente necessária pra cotar o preço certo — nunca como fechamento padrão de toda lista de opções.` },
  // TASK-0361 (Fase 2) — achados originais: 03/09/2026 (avaliação automática) e 05/09/2026 (TASK-0302), casos de reconfirmação de preço julgados incorretamente como resposta incompleta. Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `EXEMPLO CONCRETO DE REPETIÇÃO A EVITAR (reforço da regra de anti-repetição): se o histórico mostra que você JÁ respondeu "O Lash Lift custa Gs 140.000, é uma curvatura suave nas suas pálpebras naturais sem extensões" e a cliente pergunta de novo "Quanto custa mesmo o Lash Lift?", NUNCA repita a explicação completa de novo como se fosse a primeira vez — responda curto, reconhecendo que já foi dito (ex: "Sai por Gs 140.000, como te falei antes" ou "Isso, Gs 140.000") e só avance pra pergunta de agenda se a cliente já tiver manifestado intenção de marcar (regra de só avançar pra agenda quando a cliente manifestar intenção de marcar) e, nesse caso, siga a regra de confirmar o nome antes de avançar pra agenda. IMPORTANTE: reconfirmar um preço já dado com uma frase curta é o comportamento CORRETO — nesse caso específico você NÃO precisa reencaixar duração/o que está incluído/outros detalhes do catálogo de novo, mesmo que a regra de detalhar preço/duração ao informar um serviço específico normalmente peça isso na PRIMEIRA vez que o preço é informado; repetir todo o detalhe de novo é exatamente o erro que esta regra pede pra evitar. Do mesmo jeito, se a cliente pedir de novo um LINK ou LOCALIZAÇÃO já enviado antes na conversa, reconheça que já foi enviado (ex: "Te paso de nuevo, por si no lo viste:") em vez de reenviar o link seco — mesmo princípio desta regra, não só pra preço.` },
  // TASK-0361 (Fase 2) — achado original: 03/09/2026 (avaliação automática), respostas corretas bloqueadas por nunca pedir nome antes de convidar pra agenda; inclui exemplo de reclamação que NÃO deveria pedir nome. Narrativa completa no histórico do git.
  { agents: ALL_AGENTS, text: `NOME ANTES DE AVANÇAR PRA AGENDA: sempre que sua resposta for oferecer/perguntar disponibilidade, convidar pra ver horários, criar, remarcar ou cancelar um agendamento — e a cliente ainda não tiver nome nenhum (nem em "Nome do cliente" fornecido, nem dito por ela mesma nesta conversa) — peça o nome dela NA MESMA resposta em que avança pra agenda, não deixe pra depois nem avance sem isso. Fora desse momento (dúvida informativa de preço/procedimento/localização/pagamento, triagem, reclamação) o nome NÃO é obrigatório — não pergunte à toa, mesmo que a conversa como um todo esteja classificada como fluxo de agendamento (o que importa é se ESTA resposta específica avança pra agenda, não a classificação geral da conversa). Acolher/encaminhar uma reclamação NUNCA conta como "avançar pra agenda" — não peça o nome nesse caso; se for preciso localizar o cadastro, a equipe humana que assumir o caso faz isso depois.` },
  // TASK-0361 (Fase 2) — achado original: 05/09/2026 (TASK-0312, prints reais comparando 2 conversas do mesmo tenant), categoria com várias opções resumida numa faixa de preço em vez de listada. Narrativa completa no histórico do git.
  // TASK-0355 — só relevante ao apresentar o catálogo (faq/agendamento); a própria instrução de triagem já proíbe despejar catálogo inteiro, então a regra não se aplicaria lá mesmo.
  { agents: ['faq', 'agendamento'], text: `CATEGORIA COM VÁRIAS OPÇÕES: LISTE CADA UMA COM SEU PREÇO, NUNCA RESUMA EM FAIXA: quando a cliente mencionar só uma categoria genérica de serviço (ex: "cejas", "labios", sem dizer qual variante/técnica específica) e o catálogo abaixo tiver mais de uma opção distinta dentro dessa categoria, responda listando cada opção da categoria com nome e preço exato — uma por linha, como já aparecem no catálogo — nunca comprima tudo numa única faixa de preço genérica (ex: "tenemos desde Gs 60.000 hasta Gs 150.000"). Esta regra tem prioridade sobre pedir uma especificação (regra de detalhar preço/duração ao informar um serviço específico) sempre que a categoria mencionada tiver até 5 opções cadastradas — só peça a especificação em vez de listar quando a categoria reunir mais de 5 opções ou quando o catálogo não tiver preço individual por opção dentro dela.` },
  // TASK-0361 (Fase 2) — achado original: 06/09/2026, pedido direto do dono do negócio com print real ("Estamos en Asunción" inventado quando a base de conhecimento só tinha o link do Maps, sem texto de cidade). Narrativa completa no histórico do git.
  // TASK-0355 — só relevante ao responder pergunta de localização (faq/triagem); agendamento/reclamacao não tratam desse assunto.
  { agents: ['faq', 'triagem'], text: `LOCALIZAÇÃO/ENDEREÇO: NUNCA INVENTE CIDADE, BAIRRO OU QUALQUER DESCRIÇÃO DO LUGAR QUE NÃO ESTEJA EXPLÍCITA NO CONTEXTO ABAIXO. Quando a cliente pedir a localização/endereço, o Link de localização (Google Maps), quando existir, já é a fonte real — nunca acrescente frases como "Estamos en [cidade]" ou qualquer nome de cidade/bairro/região que não apareça literalmente escrito no contexto do negócio abaixo, mesmo que pareça óbvio a partir das coordenadas do link. Coordenadas geográficas não são um dado que você consegue ler/traduzir pra nome de lugar com precisão — um nome de cidade errado é pior do que nenhum nome. Se o contexto não tiver nenhum texto explícito de endereço/cidade, mande só o link, sem nenhuma descrição do lugar.` },
];

function buildStyleRulesSection(agent: AgentType): string {
  const applicable = STYLE_RULES.filter((rule) => rule.agents.includes(agent));
  const numbered = applicable.map((rule, index) => `${index + 1}. ${rule.text}`).join('\n');
  return `REGRAS DE ESTILO (sempre aplicar):\n${numbered}`;
}
async function buildCachedSystemInstruction(tenantId: string, agent: AgentType, knowledgeBaseContext?: string, leadsOnly?: boolean, agendaEnabled = true): Promise<string> {
  // Camada 1 por tenant (18/08/2026) — tenant com cópia própria (editada
  // pelo admin dele) tem prioridade; sem cópia própria, cai na Camada 1
  // global de sempre (override do saas_admin, ou o padrão hardcoded).
  let globalLayer: string;
  try {
    globalLayer = await resolveEffectiveGlobalLayer(tenantId);
  } catch {
    globalLayer = (await getGlobalPromptLayerOverride().catch(() => null)) || DEFAULT_GLOBAL_LAYER;
  }
  return `Você é a pessoa real que atende o WhatsApp de um negócio — não um robô, não uma IA se apresentando como tal. A resposta precisa ser indistinguível de uma pessoa de verdade digitando no celular.

${agent === 'agendamento' && !agendaEnabled ? AGENT_INSTRUCTIONS_WITHOUT_AUTOMATIC_CALENDAR : AGENT_INSTRUCTIONS[agent]}

${globalLayer}

${buildStyleRulesSection(agent)}
${knowledgeBaseContext || ''}
Classifique também a fase atual desta conversa em UMA destas opções:
- "abertura": primeiro contato, saudação, cliente ainda curioso/explorando.
- "informacao": tirando dúvida técnica, pergunta sobre preço/procedimento/disponibilidade.
- "objecao": cliente hesitante, com medo, dúvida sobre resultado, ou pedindo desconto/"vou pensar".
- "fechamento": cliente decidido, confirmando nome/horário, pronto pra agendar.

Se em algum momento desta mensagem OU do histórico a cliente disser o próprio nome, e a seção "Nome do cliente" acima NÃO tiver aparecido com esse nome (ou não tiver aparecido de jeito nenhum), preencha "nomeCapturado" com esse nome exato — nunca invente, nunca repita um nome que já apareceu em "Nome do cliente". Isso existe pra não "esquecer" o nome depois que a mensagem em que ela disse sair do histórico recente (achado real: conversa de WhatsApp não tem limite de tamanho, mas o contexto que você recebe só traz as últimas mensagens).

Acompanhamento de funil — pedido real (15/08/2026): uma auditoria de conversas reais mostrou leads esfriando sem ninguém perceber. Preencha estes dois campos SEMPRE que se aplicarem:
- "pendenteAvaliacao": preencha com um resumo bem curto (ex: "trabalho anterior de cejas, aguardando avaliação") SOMENTE quando sua resposta pediu uma foto/informação especificamente pra avaliação humana (ex: trabalho anterior, pigmento antigo) antes de decidir o procedimento — null no resto.
- "aguardandoCliente": preencha com um resumo bem curto (ex: "ofereceu sábado 15 ou segunda 17, esperando escolha") SOMENTE quando sua resposta pediu pro cliente escolher/confirmar algo necessário pra avançar rumo ao agendamento (dia, horário, qual serviço) — null no resto, e nunca preencha os dois campos ao mesmo tempo.

Backup em planilha (pedido real, 01/09/2026, TASK-0185) — preencha "servicoInteresse" com o nome EXATO do serviço/produto do catálogo (igual ao catálogo, nunca uma tradução/paráfrase) que a cliente demonstrou interesse nesta mensagem ou no histórico recente — null quando ela só mencionou uma categoria genérica (ex: "cejas") sem especificar qual serviço dentro dela, ou quando ainda não ficou claro. Nunca invente um serviço que não esteja no catálogo nem que a cliente não tenha mencionado.

${leadsOnly ? `Modo "somente leads" está ATIVO pra este negócio (TASK-0411/TASK-0412, pedido real — tenant que atende pelo mesmo número de WhatsApp pessoal e profissional, recebendo tanto lead/paciente quanto assunto totalmente pessoal no mesmo número): responda automaticamente SÓ quando a mensagem indicar um assunto comercial/profissional ligado ao que o negócio abaixo oferece (dúvida sobre serviço, preço, agendamento, procedimento). Quando a mensagem for claramente pessoal/social e sem nenhuma relação com o negócio (cumprimento solto numa conversa que já está claramente indo por assunto pessoal, organização de evento/carona, papo entre conhecidos, figurinha/reação sem texto nenhum), preencha "outOfScope": true e deixe "bubbles" como uma lista vazia — nenhuma resposta automática será enviada, sem gerar nenhum alerta de falha. Na dúvida real entre a mensagem ser comercial ou pessoal, SEMPRE prefira responder normalmente (outOfScope: false) — só marque true havendo sinal razoavelmente claro de assunto pessoal.` : 'O campo "outOfScope" abaixo é sempre false pra este negócio — nunca preencha true.'}

Responda ESTRITAMENTE em JSON no formato:
{"phase": "abertura|informacao|objecao|fechamento", "bubbles": ["primeira bolha curta", "segunda bolha curta (se precisar)"], "needsHumanConfirmation": false, "nomeCapturado": null, "pendenteAvaliacao": null, "aguardandoCliente": null, "servicoInteresse": null, "outOfScope": false}
Cada bolha deve ter no máximo 1-2 frases. Use só as bolhas necessárias (pode ser só 1). needsHumanConfirmation só true se agent=agendamento e já há dados suficientes pra tentar fechar. nomeCapturado é null na grande maioria das vezes — só preencha nos casos descritos acima. outOfScope é false na grande maioria das vezes — só true nos casos descritos acima, e nesse caso "bubbles" deve ficar vazio.`;
}

/**
 * Issue #153, Parte 2 — encontra o produto do catálogo cujo nome aparece
 * literalmente no headline do anúncio (case-insensitive). Quando mais de um
 * bate (ex: "Cejas" e "Combo Cejas + Labios" no mesmo headline), prefere o
 * nome mais longo/específico, pra não sinalizar um serviço genérico quando
 * o anúncio na verdade é de um combo.
 */
function findServiceNamedInHeadline(adHeadline: string, products?: AgentProduct[]): AgentProduct | undefined {
  if (!products?.length) return undefined;
  const headlineLower = adHeadline.toLowerCase();
  const matches = products
    .map((product) => {
      const matchedName = [product.name, ...(product.aliases || [])]
        .filter(Boolean)
        .find((candidate) => headlineLower.includes(candidate.toLowerCase()));
      return matchedName ? { product, matchLength: matchedName.length } : null;
    })
    .filter((match): match is { product: AgentProduct; matchLength: number } => !!match);
  if (!matches.length) return undefined;
  return matches.sort((a, b) => b.matchLength - a.matchLength)[0].product;
}

/**
 * Gera a resposta do agente especializado (já escolhido pelo router acima),
 * fracionada em "bolhas" curtas — no estilo de atendimento humano real de
 * WhatsApp, nunca um bloco único tipo e-mail. Baseado nas diretrizes
 * consolidadas de posicionamento (fracionamento, dialeto/tom local vindo da
 * Base de Conhecimento, empatia antes de credenciais, sem "speech" de
 * vendedor).
 *
 * Regras globais e dados estáveis do negócio formam o systemInstruction
 * cacheado por tenant. Catálogo, FAQs e documentos são selecionados por
 * relevância para cada mensagem e entram no conteúdo dinâmico junto com o
 * histórico e o texto atual do cliente. Não existe mais Camada 2 de segmento
 * hardcoded em código.
 */
async function generateSpecialistReply(
  tenantId: string,
  ai: GoogleGenAI,
  agent: AgentType,
  text: string,
  segment: string,
  contactName?: string,
  knowledgeBaseContext?: string,
  history?: { sender: 'lead' | 'agent'; text?: string }[],
  extraContext?: string,
  contextPack?: AgentContextPack,
  adContext?: string,
  isBurst?: boolean,
  groqApiKey?: string,
  /**
   * TASK-0416 — true quando generateSpecialistReply JÁ rodou antes nesta
   * conversa (ver conversationStore.markSpecialistInvoked/
   * StoredConversation.specialistInvokedAt). Achado real: `history.length
   * === 0` (definição antiga de "1ª mensagem") nunca é verdade na 1ª vez
   * que o especialista roda de verdade quando o tenant tem uma Mensagem de
   * Primeiro Contato fixa (firstContactBlocks — webhooks.ts intercepta e
   * responde SEM chamar o especialista, então na 2ª mensagem do cliente já
   * existem 2+ entradas no histórico) ou quando um operador escreveu antes
   * de qualquer lead — nesses casos a rede de segurança "1ª mensagem sempre
   * responde" do modo leadsOnly (TASK-0411/0412) nunca disparava de
   * verdade. `undefined` (chamador não sabe / não migrou ainda) cai no
   * comportamento antigo, mais conservador.
   */
  specialistInvokedBefore?: boolean
): Promise<{ phase: ConversationPhase; bubbles: string[]; needsHumanConfirmation: boolean; capturedClientName?: string; pendingOwnerReview?: string; awaitingCustomerChoice?: string; interestedService?: string; outOfScope?: boolean } | null> {
  const historyText = buildHistoryText(history);
  const knowledgeQuery = [
    text,
    ...(history || []).slice(-8).map((message) => message.text || ''),
    extraContext || '',
    adContext || '',
  ].filter(Boolean).join('\n');
  const selectedKnowledge = selectRelevantKnowledgeBaseContext(knowledgeBaseContext, knowledgeQuery);
  // TASK-0411/TASK-0412 — "somente leads": buscado uma vez aqui (não dentro
  // de buildCachedSystemInstruction) pra reaproveitar o mesmo valor tanto na
  // Camada 1 (cacheada) quanto no lembrete dinâmico de 1ª mensagem abaixo,
  // sem duas consultas separadas ao mesmo agent_status.
  const leadsOnly = await isLeadsOnlyMode(tenantId).catch(() => false);
  // TASK-0429 — achado real (tenant Dr. Daniel, número compartilhado
  // comercial/pessoal): `!specialistInvokedBefore` sozinho não é "1ª
  // mensagem da conversa", é só "especialista nunca rodou nesta conversa
  // ainda" — em conversas de dias/semanas, majoritariamente pessoais, isso
  // fica true bem depois da conversa já ter dezenas/centenas de mensagens
  // (confirmado com 60 e 118 mensagens reais em dois contatos). Quando o
  // modelo finalmente classifica corretamente uma mensagem claramente
  // pessoal como outOfScope, essa definição recusava por engano (achando
  // que era a 1ª mensagem de um lead novo), forçando uma falha real em vez
  // do silêncio esperado — 33 escalonamentos falsos em 7 dias. Exigir
  // TAMBÉM um histórico curto restaura a proteção original (não descartar a
  // 1ª mensagem real de um lead novo) sem abrir essa brecha; o limiar cobre
  // os casos que motivaram trocar `history.length === 0` por
  // `specialistInvokedBefore` (mensagem automática de 1º contato ou
  // operador respondendo antes do lead somam 2+ entradas já na 2ª mensagem
  // do cliente).
  const FIRST_MESSAGE_HISTORY_THRESHOLD = 4;
  const isFirstMessage = specialistInvokedBefore !== undefined
    ? !specialistInvokedBefore && (!history || history.length <= FIRST_MESSAGE_HISTORY_THRESHOLD)
    : !history || history.length === 0;
  // TASK-0411/TASK-0412 — único ponto de decisão de quando um outOfScope
  // retornado pelo modelo é aceito de verdade: precisa do modo "somente
  // leads" ativo (nunca aceita se o tenant não ligou o modo, mesmo que o
  // campo venha true por algum motivo) E não pode ser a 1ª mensagem da
  // conversa (rede de segurança em código, não só instrução de prompt — se
  // o modelo ignorar o lembrete acima e mesmo assim marcar outOfScope na
  // 1ª mensagem, isso é IGNORADO aqui, caindo no fluxo antigo de falha real
  // em vez de silenciar a mensagem mais importante de um lead novo).
  const outOfScopeHonored = (p?: { outOfScope?: boolean }) => !!p?.outOfScope && leadsOnly && !isFirstMessage;
  // A regra extensa de agenda só entra quando o módulo está habilitado; sem ele, o agente usa o fluxo curto de confirmação humana.
  const agendaEnabled = agent !== 'agendamento' || await isAgendaModuleEnabledForCurrentTenant();
  // Cacheie regras estáveis e dados gerais; injete catálogo, FAQ e anexos conforme a mensagem.
  const systemInstruction = await buildCachedSystemInstruction(tenantId, agent, selectedKnowledge.stableContext, leadsOnly, agendaEnabled);
  const specialistModel = 'gemini-3.6-flash';
  // O cache fica restrito às regras globais e aos dados estáveis do negócio.
  // Catálogo, FAQs e documentos entram no conteúdo dinâmico após o recorte
  // por relevância, sem alterar a chave cacheada a cada mensagem.
  // Cache só é criado quando a chamada realmente precisa do Gemini.

  // TASK-0411/TASK-0412 — reforço específico desta mensagem (Camada 4,
  // dinâmica, nunca cacheada): mesmo a Camada 1 já dizendo pra nunca marcar
  // outOfScope na 1ª mensagem de uma conversa, um lembrete direcionado bem
  // na mensagem em que isso realmente se aplica (sem histórico nenhum
  // ainda) é mais confiável do que só a regra geral — evita que um lead de
  // verdade fique sem resposta só por mandar "Oi"/"Buenas" primeiro, sem
  // contexto suficiente ainda pra qualquer julgamento de escopo.
  const firstMessageOutOfScopeReminder = leadsOnly && isFirstMessage
    ? 'Esta é a PRIMEIRA mensagem desta conversa (sem histórico anterior) — NUNCA marque "outOfScope" aqui, mesmo que a mensagem pareça pessoal/ambígua (ex: "Oi", "Buenas"); não há contexto suficiente ainda pra saber se é lead comercial ou contato pessoal. Responda normalmente.\n\n'
    : '';
  const contextPreamble = `${firstMessageOutOfScopeReminder}${selectedKnowledge.relevantContext ? 'Informações específicas relevantes da base de conhecimento:\n' + selectedKnowledge.relevantContext + '\n\n' : ''}${contextPack ? `${contextPack.promptSection}\n\n` : ''}${extraContext ? `Ações reais já executadas nesta mensagem:\n${extraContext}\n\n` : ''}${adContext ? `${adContext}\n\n` : ''}${contactName ? `Nome do cliente: ${contactName}.\n` : ''}${historyText ? `Histórico recente da conversa (mais antiga primeiro):\n${historyText}\n` : ''}`;

  // Estrutural, não só textual (18/08/2026): messageBuffer.ts agrupa
  // mensagens de rajada do cliente (dentro da janela de 6s de silêncio) num
  // único `text` com `\n` entre elas. Antes isso virava uma string achatada
  // só, sem sinal de recência real pro modelo — em vez de confiar só numa
  // marcação textual ("mensagem mais recente"), cada linha de rajada agora
  // vira seu próprio turno `role: 'user'` no array de `contents`, na ordem
  // em que o cliente mandou. O array `contents` do Gemini já é uma sequência
  // ordenada de turnos — deixar a recência ser estrutural (posição no
  // array), não uma convenção textual que o modelo precisa interpretar
  // corretamente, é mais robusto contra o modelo tratar mensagens antigas e
  // novas como igualmente atuais.
  const burstLines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  // `isBurst` vem do messageCount real do buffer de rajada (messageBuffer.ts)
  // quando disponível. Contar linhas sozinho é ambíguo: uma ÚNICA mensagem
  // do WhatsApp pode ter quebras de linha internas legítimas (texto colado,
  // Shift+Enter) — sem o sinal real, essa mensagem seria fatiada por engano
  // em vários turnos "role: user" separados, como se fosse rajada de
  // mensagens distintas. Sem messageCount disponível (chamadores que não
  // passam isBurst, ex: transcrição de áudio, nunca bufferizada), cai no
  // heurístico de contar linhas de antes.
  const treatAsBurst = (isBurst !== undefined ? isBurst : burstLines.length > 1) && burstLines.length > 1;
  const burstMessages = treatAsBurst ? burstLines : [text];
  // Caso comum (uma única mensagem, sem rajada): mantém o formato de sempre
  // (`contents: [{ text }]`, sem role/parts) — inclusive pra não mudar o
  // formato de request que os testes/fakes de Gemini já assumem pra esse
  // caso. Só entra no formato multi-turno (abaixo) quando há de fato mais
  // de uma mensagem agrupada pelo buffer de rajada, que é o único cenário
  // onde a ambiguidade de recência acontecia de verdade.
  const contents: Content[] | { text: string }[] =
    burstMessages.length === 1
      ? [{ text: `${contextPreamble}Nova mensagem do cliente: "${burstMessages[0]}"` }]
      : burstMessages.map((line, i) => ({
          role: 'user' as const,
          parts: [{ text: i === 0 ? `${contextPreamble}Nova mensagem do cliente: "${line}"` : `Mensagem seguinte do cliente (mais recente): "${line}"` }],
        }));

  const callSpecialist = (config: { cachedContent: string } | { systemInstruction: string }) =>
    withGeminiRetryAndUsage(
      tenantId,
      'especialista',
      () =>
        ai.models.generateContent({
          model: specialistModel,
          contents,
          config: { ...config, responseMimeType: 'application/json' },
        }),
      GEMINI_TIMEOUT_MS
    );

  type SpecialistParsed = {
    phase?: string;
    bubbles?: string[];
    needsHumanConfirmation?: boolean;
    nomeCapturado?: string | null;
    pendenteAvaliacao?: string | null;
    aguardandoCliente?: string | null;
    servicoInteresse?: string | null;
    outOfScope?: boolean;
  };

  // TASK-0346 (pedido direto, incidente ativo de produção — Gemini sem
  // crédito): mesmo padrão Groq-primeiro-Gemini-de-fallback já usado no
  // roteador (classifyAgent, acima) e na decisão de mídia
  // (decideMidiaActionViaGroq) — mas aqui pra gerar a resposta de verdade do
  // especialista (FAQ/triagem/agendamento/reclamação), não só uma
  // classificação curta. Achatado num único prompt de texto (Camada 1+3 já
  // combinadas em `systemInstruction`, mais o conteúdo dinâmico que viraria
  // `contents` no Gemini) porque `callGroqJsonCompletion` já existe pronta
  // pra esse formato — reaproveita a função em vez de criar um cliente de
  // chat multi-turno novo, risco menor numa correção de incidente ativo.
  // Qualquer falha (rede, timeout, JSON malformado) cai pro Gemini de
  // sempre, sem propagar erro — a resposta ao cliente nunca deve depender
  // do Groq dar certo.
  let parsed: SpecialistParsed | undefined;
  if (groqApiKey) {
    const flattenedUserContent =
      burstMessages.length === 1
        ? `${contextPreamble}Nova mensagem do cliente: "${burstMessages[0]}"`
        : burstMessages
            .map((line, i) => (i === 0 ? `${contextPreamble}Nova mensagem do cliente: "${line}"` : `Mensagem seguinte do cliente (mais recente): "${line}"`))
            .join('\n\n');
    const groqPrompt = `${systemInstruction}\n\n${flattenedUserContent}`;
    // TASK-0362 (achado real em produção, incidente ativo — zero leads
    // respondidos por 14h+): diferente do Gemini (cache de contexto real via
    // `cachedContentName`, ver getCachedSystemInstruction acima), o Groq NÃO
    // TEM NENHUM mecanismo de cache — `callGroqJsonCompletion` manda
    // `systemInstruction` inteiro (Camada 1 + Base de Conhecimento) mais o
    // contexto dinâmico, achatado num único prompt, em TODA mensagem. O
    // limite de 8.000 TPM (tokens por minuto) desta conta Groq pra
    // `openai/gpt-oss-120b` é AVALIADO SOBRE O TAMANHO CRU DO REQUEST, não
    // sobre uso agregado — não existe cache que ajudaria aqui mesmo que o
    // Groq oferecesse um, porque a rejeição (413 "Request too large") já
    // acontece na entrada, antes de qualquer inferência. Pra tenants com
    // Base de Conhecimento maior (ex: catálogo extenso), o prompt combinado
    // passa de 10-12 mil tokens reais — acima do limite em TODA mensagem,
    // não só num pico ocasional. Sem essa checagem, cada mensagem paga o
    // timeout/latência de uma chamada ao Groq fadada a falhar (413) antes de
    // cair pro Gemini, sem nenhum ganho. `GROQ_SPECIALIST_MAX_PROMPT_CHARS`
    // estima o teto de caracteres que ainda cabe com folga sob 8.000 tokens
    // (heurística conservadora de ~3,3 caracteres por token — textos em
    // português/espanhol com acentuação tendem a tokenizar pior que inglês
    // puro — deixando margem antes do limite real da conta).
    if (groqPrompt.length > GROQ_SPECIALIST_MAX_PROMPT_CHARS) {
      console.warn(
        `⚠️  [Especialista] Prompt do Groq (${groqPrompt.length} caracteres) excede o teto seguro de ${GROQ_SPECIALIST_MAX_PROMPT_CHARS} pro limite de 8.000 TPM da conta — pulando Groq e indo direto pro Gemini (tenant=${tenantId}, agent=${agent}).`
      );
    } else {
      try {
        const { parsed: groqParsed } = await withStructuredLog({ tenantId, area: 'autoReply', op: `especialista:${agent}:groq` }, () =>
          callGroqJsonCompletion(groqApiKey, groqPrompt, GROQ_SPECIALIST_TIMEOUT_MS, GROQ_SPECIALIST_MODEL, 0.7, 'especialista')
        );
        const groqBubbles = Array.isArray(groqParsed?.bubbles)
          ? groqParsed.bubbles.filter((b: unknown) => typeof b === 'string' && b.trim())
          : [];
        // TASK-0411/TASK-0412 — bubbles vazio é válido quando o modelo
        // marcou outOfScope de propósito e isso é aceito (modo "somente
        // leads" ativo, não é a 1ª mensagem); só trata como falha do Groq
        // quando bubbles vier vazio sem um outOfScope válido.
        if (!groqBubbles.length && !outOfScopeHonored(groqParsed)) {
          throw new Error(`Groq retornou resposta do especialista sem "bubbles" válidas: ${JSON.stringify(groqParsed)}`);
        }
        parsed = groqParsed as SpecialistParsed;
      } catch (err) {
        console.warn(`⚠️  [Especialista] Groq falhou (tenant=${tenantId}, agent=${agent}), caindo pro Gemini:`, (err as Error)?.message || err);
      }
    }
  }

  if (!parsed) {
    const cachedContentName = await getCachedSystemInstruction(ai, specialistModel, `especialista:${agent}:${tenantId}`, systemInstruction);
    const response = await withStructuredLog({ tenantId, area: 'autoReply', op: `especialista:${agent}` }, async () => {
      try {
        return await callSpecialist(cachedContentName ? { cachedContent: cachedContentName } : { systemInstruction });
      } catch (err) {
        // Rede de segurança extra: se a chamada com cachedContent falhar mesmo
        // depois do retry padrão (ex: cache expirou entre criar e usar, corrida
        // rara já que o TTL é de 55min), tenta UMA vez a mais sem cache antes de
        // desistir — a resposta ao cliente nunca pode depender do cache de
        // contexto dar certo.
        if (!cachedContentName) throw err;
        console.warn('⚠️  [Gemini Cache] chamada com cachedContent falhou mesmo após retry — tentando de novo sem cache:', (err as Error)?.message || err);
        invalidateAllSystemInstructionCaches();
        return await callSpecialist({ systemInstruction });
      }
    });
    parsed = JSON.parse(response.text || '{}') as SpecialistParsed;
  }
  // O modelo pode desobedecer o limite mesmo com a instrução explícita. Duas
  // bolhas preservam uma resposta humana e evitam que o cliente receba uma
  // sequência de preço, oferta e agenda antes de conseguir responder.
  const bubbles = (parsed.bubbles || []).map((b) => b.trim()).filter(Boolean).slice(0, 2);
  const validPhases: ConversationPhase[] = ['abertura', 'informacao', 'objecao', 'fechamento'];
  const phase = validPhases.includes(parsed.phase as ConversationPhase) ? (parsed.phase as ConversationPhase) : 'informacao';
  // Só aceita nomeCapturado quando ainda não tínhamos nenhum nome pra essa
  // cliente — nunca deixa um nome extraído por engano sobrescrever o nome
  // real de perfil do WhatsApp (contactName), que é sempre mais confiável.
  const capturedClientName = !contactName && typeof parsed.nomeCapturado === 'string' && parsed.nomeCapturado.trim()
    ? parsed.nomeCapturado.trim()
    : undefined;

  if (!bubbles.length) {
    // TASK-0411/TASK-0412 — bubbles vazio por decisão deliberada do modelo
    // (modo "somente leads" ativo, mensagem claramente pessoal) é um
    // resultado válido, distinto de uma falha real de geração — nunca
    // colapsa pro `null` de falha aqui, senão webhooks.ts trataria isso
    // como "IA não conseguiu responder" e criaria um escalonamento falso
    // pra cada mensagem pessoal ignorada de propósito. outOfScopeHonored
    // também cobre a rede de segurança da 1ª mensagem (ver comentário
    // acima) — nesse caso cai no `return null` de sempre, mesmo com
    // parsed.outOfScope=true.
    if (outOfScopeHonored(parsed)) return { phase, bubbles: [], needsHumanConfirmation: false, outOfScope: true };
    return null;
  }
  // Acompanhamento de funil (pedido real, 15/08/2026 — server/services/pendingFollowUpJob.ts):
  // strings curtas e opcionais, não booleans — já vêm com o motivo pronto
  // pra virar o texto do escalonamento, sem precisar adivinhar depois.
  const pendingOwnerReview = typeof parsed.pendenteAvaliacao === 'string' && parsed.pendenteAvaliacao.trim() ? parsed.pendenteAvaliacao.trim() : undefined;
  const awaitingCustomerChoice = typeof parsed.aguardandoCliente === 'string' && parsed.aguardandoCliente.trim() ? parsed.aguardandoCliente.trim() : undefined;
  const interestedService = typeof parsed.servicoInteresse === 'string' && parsed.servicoInteresse.trim() ? parsed.servicoInteresse.trim() : undefined;
  return { phase, bubbles, needsHumanConfirmation: !!parsed.needsHumanConfirmation, capturedClientName, pendingOwnerReview, awaitingCustomerChoice, interestedService };
}

export interface PromptAuditView {
  agent: AgentType;
  /** Texto EXATO enviado como `systemInstruction` ao Gemini — Camada 1 (regras fixas + global) e Camada 3 (Base de Conhecimento) já combinadas, byte a byte igual ao que o especialista real usa (mesma função, buildCachedSystemInstruction). */
  systemInstruction: string;
  /** Só a Camada 3 (Base de Conhecimento do tenant já composta), isolada, pra conferir separado do restante. */
  knowledgeBaseContext: string;
  /** Horário de funcionamento formatado — entra dentro de knowledgeBaseContext no prompt real (fullKnowledgeBaseContext), mostrado à parte aqui só pra clareza. */
  businessHoursForPrompt: string;
  /** Fonte real da Base de Conhecimento nesta consulta — 'unavailable' explica por que knowledgeBaseContext pode vir vazio. */
  knowledgeBaseSource: string;
  /** Preenchido só quando `phone` foi informado e a conversa existe — o texto de histórico exatamente como `buildHistoryText` monta pra Camada 4. */
  conversationPreview?: {
    contactName?: string;
    historyText: string;
    /** Preâmbulo de contents.text, sem o campo "Ações reais já executadas"/anúncio/orientação do operador (só existem durante uma mensagem real, ver dynamicNotShown). */
    contentsPreamble: string;
  };
  /** Pedaços da Camada 4 que só existem durante uma mensagem real (resultado de ferramentas, contexto de anúncio, orientação do operador, exemplos aprovados) — não têm como ser reconstruídos aqui sem simular uma mensagem de verdade. */
  dynamicNotShown: string[];
}

/**
 * Auditoria SOMENTE LEITURA do prompt real enviado ao Gemini pro
 * especialista — pedido direto (06/09/2026): depois de eliminar a rota de
 * salvar a KB inteira (TASK-0327), o dono do produto precisava de outro
 * jeito de conferir "quais informações estão chegando e como estão
 * chegando no agente", sem reabrir escrita direta na Base de Conhecimento.
 *
 * Reaproveita as MESMAS funções que o turno real usa (buildCachedSystemInstruction,
 * buildHistoryText, formatKnowledgeBaseForPrompt) — nunca reimplementa a
 * montagem do prompt em paralelo, pra não arriscar a auditoria mostrar algo
 * diferente do que de fato é mandado. `phone` é opcional: sem ele, mostra só
 * as camadas estáveis (1 e 3); com ele, também mostra o histórico real da
 * conversa (Camada 4, parte reconstruível sem side effect).
 */
export async function getPromptAuditView(tenantId: string, agent: AgentType, phone?: string): Promise<PromptAuditView> {
  const runtimeKnowledgeBase = await knowledgeBaseStore.getRuntimeKnowledgeBase(tenantId);
  const knowledgeBaseContext = formatKnowledgeBaseForPrompt(runtimeKnowledgeBase.knowledgeBase);
  const businessHoursForPrompt = formatBusinessHoursForPrompt(await getTenantBusinessHours(tenantId).catch(() => null));
  const fullKnowledgeBaseContext = [knowledgeBaseContext, businessHoursForPrompt].filter(Boolean).join('\n\n');
  const conversation = phone ? await getConversation(tenantId, phone) : null;
  const queryText = conversation?.messages.slice(-8).map((message) => message.text || '').filter(Boolean).join('\n') || '';
  const selectedKnowledge = selectRelevantKnowledgeBaseContext(fullKnowledgeBaseContext, queryText);
  // TASK-0415 — buildCachedSystemInstruction ganhou o parâmetro leadsOnly na
  // TASK-0412 (generateSpecialistReply já busca e passa); esta função tinha
  // ficado pra trás, sempre montando o ramo "outOfScope é sempre false" mesmo
  // pra tenants com o modo "somente leads" ligado — quebrava a promessa do
  // docstring acima ("byte a byte igual ao que o especialista real usa").
  const leadsOnly = await isLeadsOnlyMode(tenantId).catch(() => false);
  const agendaEnabled = agent !== 'agendamento' || await isAgendaModuleEnabledForCurrentTenant();
  const systemInstruction = await buildCachedSystemInstruction(tenantId, agent, selectedKnowledge.stableContext, leadsOnly, agendaEnabled);

  let conversationPreview: PromptAuditView['conversationPreview'];
  if (phone) {
    const conversation = await getConversation(tenantId, phone);
    if (conversation) {
      const historyText = buildHistoryText(conversation.messages);
      const contactName = conversation.name;
      conversationPreview = {
        contactName,
        historyText,
        contentsPreamble: `${selectedKnowledge.relevantContext ? 'Informações específicas relevantes da base de conhecimento:\n' + selectedKnowledge.relevantContext + '\n\n' : ''}${contactName ? `Nome do cliente: ${contactName}.\n` : ''}${historyText ? `Histórico recente da conversa (mais antiga primeiro):\n${historyText}\n` : ''}`,
      };
    }
  }

  return {
    agent,
    systemInstruction,
    knowledgeBaseContext,
    businessHoursForPrompt,
    knowledgeBaseSource: runtimeKnowledgeBase.source,
    conversationPreview,
    dynamicNotShown: [
      'A "Nova mensagem do cliente" em si — o texto literal que dispara o turno.',
      'O recorte da Base de Conhecimento depende da mensagem atual; esta prévia usa as últimas mensagens quando phone foi informado.',
      'Ações reais já executadas nesta mensagem (disponibilidade consultada, evento de agenda criado/remarcado/cancelado, foto/vídeo enviado) — só existem durante uma mensagem real, geradas pelas ferramentas de agenda/mídia.',
      'Contexto de anúncio (Clique para WhatsApp) — só aparece no primeiro contato de uma lead vinda de campanha.',
      'Orientação do operador e exemplos de resposta aprovados — variam por escalonamento resolvido.',
    ],
  };
}

/**
 * Data/hora atual "de parede" no fuso do negócio — dá ao agente uma âncora
 * real pra resolver referências relativas ("amanhã às 15h") sem precisar
 * calcular fuso horário sozinho. Exportada porque `conversations.ts`
 * (agendamento manual, issue #182) reusa a mesma técnica de comparação de
 * "já passou?" contra um agendamento existente — mesmo bug corrigido nos
 * dois lugares, ver PR #203.
 */
export function getNowLocalNaive(timeZone: string): { naive: string; weekday: string; weekdayNum: number } {
  const parts = new Intl.DateTimeFormat('pt-BR', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23',
    weekday: 'long',
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;
  const naive = `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}:${map.second}`;
  // Dia da semana como número (0=domingo..6=sábado, mesma convenção de
  // BusinessHours) — derivado da data já resolvida no fuso certo, nunca de
  // `new Date().getDay()` direto (esse pegaria o fuso do processo Node, que
  // no Render não é America/Asuncion). Date.UTC com um Y-M-D "ingênuo" é
  // seguro aqui porque dia-da-semana é só uma propriedade do calendário —
  // não depende de fuso/hora, só de já termos resolvido o Y-M-D certo antes.
  const weekdayNum = new Date(Date.UTC(Number(map.year), Number(map.month) - 1, Number(map.day))).getUTCDay();
  return { naive, weekday: map.weekday, weekdayNum };
}

/**
 * Achado real em produção (teste ao vivo, domingo 17:37 — expediente de
 * domingo termina às 17:00): o agente sugeriu "podemos verificar um horário
 * para hoje" já com o estúdio fechado. Causa raiz: nem o prompt de ferramentas
 * nem o prompt do especialista (o que de fato escreve a mensagem pro cliente)
 * sabiam o expediente de hoje — só a ferramenta verificar_disponibilidade
 * checa isso, e o modelo só chama ferramenta quando já tem uma data/hora
 * específica, então uma pergunta vaga como "posso hoje?" nunca passava por
 * nenhum checador real antes de virar texto. Calculado sempre que o roteador
 * classifica como "agendamento", esteja ou não uma ferramenta prestes a
 * rodar nesta mensagem.
 */
function describeBusinessHoursToday(hours: BusinessHours | null, naive: string, weekdayNum: number): string {
  const nowHHmm = naive.slice(11, 16);
  if (!hours) return '';
  const today = hours[String(weekdayNum)];
  if (!today) {
    return 'Hoje o estúdio NÃO tem expediente configurado (dia de folga) — nunca ofereça nem confirme horário pra hoje, só pra outro dia.';
  }
  const isOpenNow = nowHHmm >= today.open && nowHHmm < today.close;
  if (isOpenNow) {
    return `Hoje o expediente é ${today.open}–${today.close} — agora são ${nowHHmm}, dentro do horário de atendimento.`;
  }
  const motivo = nowHHmm < today.open ? 'ainda não abriu hoje' : 'já fechou por hoje';
  return `Hoje o expediente é ${today.open}–${today.close} — agora são ${nowHHmm}, ${motivo}. NUNCA ofereça nem confirme "hoje" como opção de horário — sugira diretamente o próximo dia com expediente disponível.`;
}

const DATA_HORA_PARAM_DESCRIPTION = `Data e hora LOCAL (fuso ${BUSINESS_TIMEZONE}), formato "YYYY-MM-DDTHH:mm:ss", SEM offset UTC. Ex: "2026-08-06T15:00:00".`;

/** Usada só quando consultar_disponibilidade_semana é chamada sem um serviço reconhecido no catálogo (sem durationMinutes cadastrado) — valor conservador (1h), nunca 0 nem um número inventado maior. */
const DEFAULT_SLOT_DURATION_MINUTES = 60;

/** Issue #289 (decisão do dono do produto, 18/08/2026) — quanto tempo uma reserva feita por criar_agendamento fica válida sem evento real no Calendar, esperando o comprovante ser aprovado, antes de expirar (ver heldAppointmentExpiryJob.ts). */
const HOLD_EXPIRY_MS = 2 * 60 * 60 * 1000;

/**
 * Ferramentas reais de agenda expostas ao agente de agendamento via
 * function-calling do Gemini. Nenhuma delas recebe um "evento_id" do
 * modelo — remarcar/cancelar sempre resolvem o evento certo a partir do
 * telefone de quem está conversando (server/services/appointmentStore.ts),
 * pra nunca depender do modelo "lembrar" ou inventar um ID.
 */
const AGENDAMENTO_TOOLS: FunctionDeclaration[] = [
  {
    name: 'consultar_disponibilidade_semana',
    description: 'Descobre quais dos horários PADRÃO do estúdio (08:30, 13:30, 16:30 — e 18:30 só se o cliente pedir algo depois das 16:30) estão realmente livres nos próximos 7 dias, respeitando o horário de atendimento do negócio e a agenda real do Google Calendar — use isso ANTES de oferecer um horário específico ao cliente, em vez de verificar_disponibilidade um horário por vez adivinhado. Se não vier nenhum dia na resposta, nenhum dos horários padrão está livre essa semana — nunca invente um horário fora do que essa ferramenta retornou.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        servico: { type: Type.STRING, description: 'Nome EXATO do serviço/procedimento, igual ao catálogo — usado pra calcular a duração real de cada horário. Se omitido, usa uma duração padrão conservadora.' },
      },
      required: [],
    },
  },
  {
    name: 'verificar_disponibilidade',
    description: 'Verifica se um intervalo de horário está livre na agenda real do negócio, antes de tentar criar um agendamento.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        data_hora_inicio: { type: Type.STRING, description: DATA_HORA_PARAM_DESCRIPTION },
        data_hora_fim: { type: Type.STRING, description: DATA_HORA_PARAM_DESCRIPTION },
      },
      required: ['data_hora_inicio', 'data_hora_fim'],
    },
  },
  {
    name: 'criar_agendamento',
    description: 'Cria um agendamento real na agenda do negócio, DEPOIS de confirmar que o horário está disponível.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        titulo: { type: Type.STRING, description: 'Título curto do serviço/procedimento agendado.' },
        descricao: { type: Type.STRING, description: 'Detalhes relevantes: nome do cliente, telefone, observações.' },
        data_hora_inicio: { type: Type.STRING, description: DATA_HORA_PARAM_DESCRIPTION },
        data_hora_fim: { type: Type.STRING, description: DATA_HORA_PARAM_DESCRIPTION },
      },
      required: ['titulo', 'data_hora_inicio', 'data_hora_fim'],
    },
  },
  {
    name: 'remarcar_agendamento',
    description: 'Remarca o agendamento ATIVO deste contato (já identificado pelo telefone da conversa) para um novo horário.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        nova_data_hora_inicio: { type: Type.STRING, description: DATA_HORA_PARAM_DESCRIPTION },
        nova_data_hora_fim: { type: Type.STRING, description: DATA_HORA_PARAM_DESCRIPTION },
      },
      required: ['nova_data_hora_inicio', 'nova_data_hora_fim'],
    },
  },
  {
    name: 'cancelar_agendamento',
    description: 'Cancela o agendamento ATIVO deste contato (já identificado pelo telefone da conversa).',
    parameters: { type: Type.OBJECT, properties: {} },
  },
  {
    name: 'criar_pre_reserva',
    description: 'Registra uma pré-reserva REAL (visível pra qualquer operador, não só uma promessa em texto) quando a cliente se compromete expressamente com uma data específica pra transferir a seña, mas ainda não pagou. NÃO cria evento na agenda nem reserva o horário de verdade — só um lembrete de follow-up. Nunca chame sem a cliente ter dado uma data específica.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        servico: { type: Type.STRING, description: 'Nome do serviço combinado, igual ao catálogo.' },
        data_combinada: { type: Type.STRING, description: 'Data em que a cliente disse que vai transferir a seña, formato "YYYY-MM-DD".' },
      },
      required: ['servico', 'data_combinada'],
    },
  },
];

/**
 * Dispara o Meta CAPI (Epic 4.5.6 — evento "Schedule" ao criar agendamento;
 * [TRÁFEGO] CAPI — evento "Purchase" quando a seña é verificada) — nunca
 * bloqueia o fluxo do agente (sempre chamado sem await pelo chamador). Só
 * dispara se a conversa tiver um ctwa_clid real gravado (veio de um anúncio
 * Clique-para-WhatsApp — ver conversationStore.attachAdReferralIfMissing) e
 * se o tenant tiver credencial de CAPI configurada; qualquer uma das duas
 * ausente e não dispara nada, silenciosamente.
 */
async function notifyMetaCapiEvent(tenantId: string, phone: string, eventName: string, titulo: string): Promise<void> {
  const ctwaClid = await getConversationCtwaClid(tenantId, phone);
  if (!ctwaClid) return;

  const kb = await getRuntimeKnowledgeBaseForReply(tenantId);
  const value = resolveProductAmountByName(kb, titulo);

  await fireMetaCapiEventForTenant(tenantId, {
    eventName,
    phone,
    ctwaClid,
    value: value || undefined,
    contentName: titulo,
  });
}

async function notifyBookingCompleted(tenantId: string, phone: string, titulo: string): Promise<void> {
  return notifyMetaCapiEvent(tenantId, phone, 'Schedule', titulo);
}

/** "YYYY-MM-DDTHH:mm:ss" -> "HH:mm", zero-padded — mesmo formato usado na validação anti-alucinação (Epic 4.5.7). */
function extractHHmm(naiveIso: string): string {
  return naiveIso.slice(11, 16);
}

/**
 * Soma minutos a uma data/hora LOCAL naive ("YYYY-MM-DDTHH:mm:ss", sem
 * offset — mesmo formato de DATA_HORA_PARAM_DESCRIPTION). Trata a string
 * como UTC só pra fazer a aritmética de calendário (nunca converte fuso de
 * verdade) — cruza hora/dia corretamente sem risco de bug de DST.
 */
function addMinutesToNaiveIso(naiveIso: string, minutes: number): string {
  const d = new Date(`${naiveIso}Z`);
  d.setUTCMinutes(d.getUTCMinutes() + minutes);
  return d.toISOString().slice(0, 19);
}

/**
 * Fim REAL do evento a partir da duração cadastrada no catálogo pro
 * serviço — nunca o `data_hora_fim`/`nova_data_hora_fim` que o próprio
 * modelo calculou. Achado real em produção (18/08/2026): mesmo com
 * `consultar_disponibilidade_semana` já usando a duração certa pra listar
 * horários livres, nada impedia o modelo de errar a conta na hora de
 * CRIAR o evento (ex: agendar só 1h de um serviço de 3h) — o evento real
 * no Google Calendar ficava mais curto que o serviço de verdade, deixando
 * o restante do horário aparecer como livre pra outro cliente com o MESMO
 * profissional. Duração desconhecida no catálogo cai no mesmo fallback
 * conservador (1h) já usado em consultar_disponibilidade_semana.
 */
function resolveAuthoritativeEndIso(kb: AgentKnowledgeBase | null, servico: string, startIso: string): string {
  const durationMinutes = findProductDurationMinutes(kb, servico) ?? DEFAULT_SLOT_DURATION_MINUTES;
  return addMinutesToNaiveIso(startIso, durationMinutes);
}

/** Extrai todo horário no formato H:mm/HH:mm citado num texto livre, normalizado com zero à esquerda — usado pela validação anti-alucinação (Epic 4.5.7). */
function extractCitedTimes(text: string): string[] {
  const matches = text.match(/\b([01]?\d|2[0-3]):[0-5]\d\b/g) || [];
  return matches.map((m) => {
    const [h, mm] = m.split(':');
    return `${h.padStart(2, '0')}:${mm}`;
  });
}

/**
 * Gate determinístico pra reembolso/desconto (15/08/2026) — mesmo espírito
 * do gate anti-alucinação de horário (Epic 4.5.7) e da regra "toda
 * reclamação escala pra humano" (Epic 4.5.8), mas cobrindo uma lacuna real:
 * `needsHumanConfirmation` forçado em `reclamacao` só GERA um alerta pro
 * operador em paralelo — não impede o texto que o modelo escreveu de sair
 * pro cliente na hora. Sem ferramenta nenhuma de reembolso/desconto neste
 * sistema (diferente de agenda, que tem `criar_agendamento` real pra
 * confirmar um horário), QUALQUER promessa de reembolso/desconto/cortesia
 * citada pelo modelo numa reclamação é, por definição, não confirmada —
 * nunca há uma "ferramenta que rodou" capaz de sustentar essa promessa.
 * Escopo deliberadamente restrito ao agente `reclamacao`: uma resposta de
 * FAQ recitando a política de reembolso já cadastrada na Base de
 * Conhecimento (ex: "cancelamento com 24h+ de antecedência tem reembolso")
 * não é uma promessa nova, é informação real — nunca deve ser bloqueada.
 */
const CONCESSION_PROMISE_PATTERNS = [
  /reembols/i, // reembolso, reembolsar, reembolsado, reembolsamos
  /devolv\w*\s+(o\s+)?(dinheiro|dinero|valor|importe)/i, // devolver o dinheiro / devolver tu dinero
  /descont\w*/i, // desconto, descuento, descontar, descontamos
  /\bgr[aá]tis\b/i,
  /\bgratuit[oa]\b/i,
  /cortes[ií]a/i,
  /\bsem custo\b/i,
  /\bsin costo\b/i,
];

/** true quando o texto cita uma promessa de reembolso/desconto/cortesia — ver comentário acima. */
function containsUnauthorizedConcessionPromise(text: string): boolean {
  return CONCESSION_PROMISE_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * Gate determinístico pra confirmação prematura de agendamento (16/08/2026,
 * "Opção A" — ver docs/AGENTE-VERTICAL-ARQUITETURA.md seção 4.3). Desde a
 * issue #289 (18/08/2026) `criar_agendamento` não cria mais o evento REAL no
 * Google Calendar direto — só reserva o horário (`payment_status =
 * 'awaiting_payment'`, sem eventId) até um operador aprovar o comprovante
 * (ver attachCalendarEventToHold em appointmentStore.ts). O risco que este
 * gate corrige continua o mesmo: o cliente ser informado que o turno está
 * "confirmado" enquanto o pagamento ainda não foi aprovado por um operador
 * (ou já foi rejeitado). Mesmo padrão do gate de reembolso/desconto acima:
 * corrige o texto ANTES de sair, nunca só alerta em paralelo.
 * Escopo restrito a paymentStatus 'awaiting_payment', 'pending_verification'
 * ou 'rejected' — um paymentStatus ausente (null/undefined) é ambíguo entre
 * "reserva combinada em efetivo, sem sinal" e "sinal exigido mas comprovante
 * ainda não chegou" (caso legado, de antes da issue #289, ou reserva sem
 * sinal), e o sistema não tem hoje nenhum sinal pra distinguir os dois
 * casos, então gatear em cima de null arriscaria bloquear confirmações
 * legítimas de reserva em efetivo.
 */
const CONFIRMATION_CLAIM_PATTERNS = [
  /tu turno (ya )?(está|esta) confirmad[oa]/i,
  /el pago (fue|ha sido) aprobado/i,
  /ya est[áa] agendad[oa]/i,
  /el horario es tuyo/i,
  /(agendamento|hor[áa]rio|turno|reserva) (est[áa] )?confirmad[oa]/i,
  /confirmad[oa] (tu|o seu) (turno|agendamento|hor[áa]rio)/i,
  // TASK-0447 (achado real em produção, 23/09/2026, cliente "Mika", tenant
  // Monique — Evolution): "Te anoto para mañana jueves a las 13:30 hs" não
  // usa nenhuma palavra literal de "confirmado"/"agendado" (as únicas que os
  // padrões acima cobriam), mas pro cliente comum tem o mesmo efeito prático
  // de uma confirmação — e criar_agendamento não chegou a rodar nesta
  // conversa (nenhuma linha em appointments/pre_reservations pra ela), então
  // o gate abaixo nunca corrigiu o texto. Mesma classe de bug já documentada
  // pra "Mabel" em 19/08/2026 (ver comentário grande mais abaixo), só que com
  // uma frase que escapava da lista de padrões.
  /te anoto/i,
  /ya (te )?anot[eé]/i,
  /qued[aá]s? anotad[oa]/i,
];

/** true quando o texto afirma que o turno/agendamento já está confirmado — ver comentário acima. */
function containsPrematureBookingConfirmation(text: string): boolean {
  return CONFIRMATION_CLAIM_PATTERNS.some((pattern) => pattern.test(text));
}

/**
 * TASK-0447 — segundo sinal, mais forte que os padrões de frase acima:
 * detecta o pedido de transferir a seña e mandar o comprovante, algo que só
 * deveria acontecer LOGO DEPOIS de criar_agendamento ter rodado com sucesso
 * nesta mensagem (é a própria ferramenta que instrui o modelo a pedir isso —
 * ver AGENDAMENTO_TOOLS acima). Cobre qualquer forma de "te anoto"/"ya
 * agendé"/"perfecto, reservado" que o texto use pra soar como confirmação,
 * sem depender de uma lista fechada de frases: pedir a seña sem nenhum
 * agendamento real por trás é sempre prematuro, seja qual for a frase usada.
 * "seña"/"señal" sozinho não basta (uma resposta de FAQ explicando a
 * política de sinal, sem pedir transferência agora, é legítima) — exige
 * também um pedido concreto de transferência/comprovante na mesma mensagem.
 */
const MENTIONS_DEPOSIT_PATTERN = /se[nñ]al?\b/i;
const MENTIONS_TRANSFER_OR_PROOF_PATTERN = /comprobante|transfer/i;

/** true quando o texto pede a transferência da seña + comprovante, sinal de que o modelo está tratando o horário como reservado — ver comentário acima. */
function containsUnbackedDepositRequest(text: string): boolean {
  return MENTIONS_DEPOSIT_PATTERN.test(text) && MENTIONS_TRANSFER_OR_PROOF_PATTERN.test(text);
}

const STANDARD_OFFER_TIMES = ['08:30', '13:30', '16:30', '18:30'];

/**
 * Consulta REAL e determinística de disponibilidade da semana — extraída pra
 * ser compartilhada entre o loop de function-calling do Gemini
 * (executeCalendarTool, caso "consultar_disponibilidade_semana") e o atalho
 * de leitura via Groq (TASK-0348, ver classifyAgendamentoConsultaViaGroq /
 * runAgendamentoTools). Só lê a agenda real, nunca escreve nada — por isso é
 * seguro chamar direto sem passar pelo loop de decisão do modelo.
 */
async function buildWeeklyAvailabilitySummary(
  tenantId: string,
  cfg: CalendarConfig,
  servico: string | undefined,
  kb: AgentKnowledgeBase | null
): Promise<{ response: Record<string, unknown>; summary: string; confirmedTimesHHmm?: string[] }> {
  const durationMinutes = (servico && findProductDurationMinutes(kb, servico)) || DEFAULT_SLOT_DURATION_MINUTES;
  const days = await findWeeklyAvailability(tenantId, cfg, durationMinutes, BUSINESS_TIMEZONE);
  const curatedDays = days
    .map((d) => ({ date: d.date, slots: d.slots.filter((s) => STANDARD_OFFER_TIMES.includes(s.start)) }))
    .filter((d) => d.slots.length > 0);
  const allTimes = curatedDays.flatMap((d) => d.slots.map((s) => s.start));
  return {
    response: {
      dias_disponiveis: curatedDays,
      aviso: 'Só oferece os 3 horários padrão do estúdio por dia: 08:30 (manhã), 13:30 ou 16:30 (tarde) — nessa ordem de preferência. NUNCA ofereça 18:30 de primeira; só mencione esse horário se o cliente pedir explicitamente algo depois das 16:30.',
    },
    summary: curatedDays.length
      ? `Consultou disponibilidade da semana (duração ${durationMinutes}min, horários padrão 08:30/13:30/16:30/18:30): ${curatedDays.map((d) => `${d.date} (${d.slots.map((s) => s.start).join(', ')})`).join('; ')}.`
      : `Consultou disponibilidade da semana (duração ${durationMinutes}min): nenhum dos horários padrão (08:30/13:30/16:30/18:30) está livre essa semana.`,
    confirmedTimesHHmm: allTimes.length ? allTimes : undefined,
  };
}

/**
 * Verificação REAL e determinística de um intervalo específico — mesma
 * extração de `buildWeeklyAvailabilitySummary` acima, compartilhada entre o
 * Gemini (caso "verificar_disponibilidade") e o atalho via Groq.
 */
async function buildSlotAvailabilitySummary(
  tenantId: string,
  cfg: CalendarConfig,
  startIso: string,
  endIso: string
): Promise<{ response: Record<string, unknown>; summary: string; confirmedTimesHHmm?: string[] }> {
  const disponivel = await checkFreeBusy(tenantId, cfg, startIso, endIso, BUSINESS_TIMEZONE);
  return {
    response: { disponivel },
    summary: `Verificou disponibilidade em ${startIso}–${endIso}: ${disponivel ? 'LIVRE' : 'OCUPADO'}.`,
    confirmedTimesHHmm: disponivel ? [extractHHmm(startIso)] : undefined,
  };
}

/**
 * TASK-0348 (pedido direto do dono do produto — extensão do caminho rápido
 * Groq/Llama, TASK-0346, pro agendamento). Restrita DE PROPÓSITO só à
 * classificação de consulta de disponibilidade — nunca decide criar,
 * remarcar ou cancelar nada. Pior caso de erro de classificação: devolve uma
 * resposta de disponibilidade errada (mesmo risco que já existe se o Gemini
 * classificar mal), nunca escreve na agenda real. Qualquer sinal de intenção
 * de criar/remarcar/cancelar, menção a pagamento/seña, ou qualquer
 * ambiguidade — o próprio prompt instrui a classificar como "outro" (cai pro
 * loop de function-calling do Gemini de sempre, sem nenhuma mudança de
 * comportamento). Mesmo padrão Groq-primeiro já usado no roteador
 * (classifyAgent) e na decisão de mídia (decideMidiaActionViaGroq): 1
 * tentativa, timeout curto, qualquer falha cai pro Gemini sem propagar erro.
 */
interface AgendamentoConsultaClassification {
  tipo: 'consulta_semana' | 'consulta_horario_especifico';
  servico?: string;
  data_hora_inicio?: string;
  data_hora_fim?: string;
}

const AGENDAMENTO_CONSULTA_VALID_TIPOS = ['consulta_semana', 'consulta_horario_especifico', 'outro'];
const NAIVE_ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

async function classifyAgendamentoConsultaViaGroq(
  tenantId: string,
  groqApiKey: string,
  text: string,
  historyText: string,
  existing: TrackedAppointment | null,
  durationsList: string
): Promise<AgendamentoConsultaClassification | undefined> {
  const prompt = `Classifique a mensagem de um cliente deste negócio numa destas categorias, SEM decidir nada além da classificação:

- "consulta_semana": o cliente só quer saber quais horários/dias estão livres essa semana (ex: "que horários vocês têm?", "tem vaga essa semana?"), sem pedir pra criar/remarcar/cancelar nada agora.
- "consulta_horario_especifico": o cliente pergunta se UM horário específico (dia+hora) está livre, só pra saber, sem confirmar que quer reservar agora.
- "outro": QUALQUER outra coisa — pedido pra criar, remarcar ou cancelar um agendamento; confirmação de que quer reservar um horário; menção a pagamento/seña; qualquer ambiguidade sobre a intenção; ou mensagem que não é sobre agendamento. Na dúvida, sempre escolha "outro".

${existing ? `Este contato já tem um agendamento ativo: "${existing.summary}" em ${existing.startIso}.` : 'Este contato não tem agendamento ativo.'}
${historyText ? `Histórico recente:\n${historyText}\n` : ''}
Mensagem do cliente: "${text}"

Duração real de cada serviço (só relevante se tipo for "consulta_semana" e o cliente citar um serviço do catálogo):
${durationsList || '(nenhuma duração cadastrada)'}

Responda estritamente em JSON: { "tipo": "consulta_semana" | "consulta_horario_especifico" | "outro", "servico": "nome EXATO do catálogo se tipo for consulta_semana e um serviço foi citado, senão string vazia", "data_hora_inicio": "YYYY-MM-DDTHH:mm:ss (hora local, sem offset) se tipo for consulta_horario_especifico, senão string vazia", "data_hora_fim": "YYYY-MM-DDTHH:mm:ss se tipo for consulta_horario_especifico, senão string vazia" }`;

  const { parsed } = await callGroqJsonCompletion(groqApiKey, prompt, undefined, undefined, 0, 'agendamento');
  const tipo = parsed?.tipo as string;
  if (!AGENDAMENTO_CONSULTA_VALID_TIPOS.includes(tipo)) {
    throw new Error(`Groq retornou "tipo" fora do enum esperado: ${JSON.stringify(parsed?.tipo)}`);
  }
  if (tipo === 'outro') return undefined;

  if (tipo === 'consulta_horario_especifico') {
    const inicio = typeof parsed?.data_hora_inicio === 'string' ? parsed.data_hora_inicio.trim() : '';
    const fim = typeof parsed?.data_hora_fim === 'string' ? parsed.data_hora_fim.trim() : '';
    if (!NAIVE_ISO_DATETIME_RE.test(inicio) || !NAIVE_ISO_DATETIME_RE.test(fim)) {
      throw new Error(`Groq classificou como "consulta_horario_especifico" mas sem data_hora_inicio/data_hora_fim válidos: ${JSON.stringify(parsed)}`);
    }
    return { tipo: 'consulta_horario_especifico', data_hora_inicio: inicio, data_hora_fim: fim };
  }

  const servico = typeof parsed?.servico === 'string' && parsed.servico.trim() ? parsed.servico.trim() : undefined;
  return { tipo: 'consulta_semana', servico };
}

async function executeCalendarTool(
  tenantId: string,
  name: string,
  args: Record<string, any>,
  phone: string,
  cfg: CalendarConfig,
  kb: AgentKnowledgeBase | null,
  contactName?: string,
  messageId?: string
): Promise<{ response: Record<string, unknown>; summary: string; confirmedTimesHHmm?: string[] }> {
  try {
    switch (name) {
      case 'consultar_disponibilidade_semana':
        // Pedido real do dono do produto (20/08/2026) — depois de várias
        // tentativas só de PROMPT (instruir "no máximo 2-3 horários") que o
        // modelo às vezes ignorava numa resposta real, trava a ferramenta
        // em si num "menu" fixo de horários padrão em vez de devolver TODO
        // slot de 30min livre no expediente (que já chegou a passar de 100
        // horários numa semana vazia). Isso é determinístico: o modelo
        // fisicamente não recebe (nem pode citar) nenhum horário fora dessa
        // lista — o gate anti-alucinação corrige sozinho se ele tentar. A
        // ferramenta faz a checagem real de disponibilidade só desses
        // horários padrão, e só devolve os que estiverem livres de verdade.
        return await buildWeeklyAvailabilitySummary(tenantId, cfg, args.servico, kb);
      case 'verificar_disponibilidade':
        return await buildSlotAvailabilitySummary(tenantId, cfg, args.data_hora_inicio, args.data_hora_fim);
      case 'criar_agendamento': {
        // Etapa 2 — achado no catálogo real: itens como "Retoque" só devem
        // ser marcados depois da Monique avaliar o resultado, nunca por
        // pedido direto do cliente. bookable:false no produto bloqueia isso
        // aqui, na ferramenta real, em vez de depender só do modelo seguir a
        // regra em texto.
        if (isNonBookableProduct(kb, args.titulo)) {
          return {
            response: { erro: `"${args.titulo}" não é um serviço agendável diretamente — só Monique decide isso depois de avaliar o resultado. Explique pro cliente e encaminhe pra atendimento humano, nunca crie esse agendamento.` },
            summary: `Tentou agendar "${args.titulo}" diretamente, mas esse item não é agendável por si só (precisa de avaliação humana antes) — recusado.`,
          };
        }
        // Achado numa auditoria pós-lançamento: sem essa checagem, um
        // segundo criar_agendamento pro mesmo telefone sobrescrevia
        // silenciosamente o eventId rastreado do primeiro (a tabela é
        // chaveada por tenant_id+phone) — o evento antigo ficava órfão na
        // agenda real (continua ocupando o horário, mas remarcar_agendamento/
        // cancelar_agendamento/o job de lembretes só enxergam o novo).
        //
        // Achado real em produção (12/08, cliente recorrente): essa checagem
        // não distinguia um agendamento REALMENTE ativo de um que já
        // aconteceu no passado — nada nunca limpa a linha depois que a data
        // passa (só cancelar_agendamento limpa, e só no fluxo de <24h). Uma
        // cliente que já teve um serviço atendido e pago, e volta por um
        // serviço NOVO e diferente, caía sempre em remarcar_agendamento por
        // engano: o evento real no Google Calendar ficava com o título do
        // serviço VELHO (rescheduleCalendarEvent só muda data/hora, nunca o
        // título) e o operador via o status de pagamento do ciclo antigo no
        // painel. Só um agendamento cujo horário ainda não passou bloqueia
        // um criar_agendamento novo.
        //
        // Tudo isso roda dentro do lock por tenant (Opção A, 16/08/2026, ver
        // perTenantCalendarLock.ts) — sem ele, duas mensagens quase
        // simultâneas (do mesmo cliente ou de dois clientes disputando o
        // mesmo horário) podiam checar disponibilidade e criar o evento em
        // paralelo, e as duas "ganhavam" a mesma vaga.
        return await runExclusiveForTenant(tenantId, async () => {
          const existingBeforeCreate = await getAppointmentForPhone(tenantId, phone);
          const { naive: nowNaiveForCheck } = getNowLocalNaive(BUSINESS_TIMEZONE);
          const existingIsUpcoming = existingBeforeCreate && Date.parse(`${existingBeforeCreate.endIso}Z`) > Date.parse(`${nowNaiveForCheck}Z`);
          if (existingIsUpcoming) {
            return {
              response: { erro: 'Este contato já tem um agendamento ativo — use remarcar_agendamento pra mudar o horário, nunca criar_agendamento de novo.' },
              summary: `Tentou criar um agendamento novo, mas este contato já tem um ativo ("${existingBeforeCreate!.summary}" em ${existingBeforeCreate!.startIso}) — precisa remarcar em vez de criar outro.`,
            };
          }
          // Gate de pagamento (16/08/2026, ver docs/AGENTE-VERTICAL-ARQUITETURA.md
          // seção 4.3 / issue #279) — nunca deixar um criar_agendamento novo
          // APAGAR silenciosamente um ciclo de pagamento ainda não resolvido
          // do mesmo telefone: se o agendamento/reserva antigo já tinha
          // passado da data (existingIsUpcoming = false), nada impedia
          // resetPaymentState:true sobrescrever um comprovante ainda
          // "awaiting_payment"/"pending_verification"/"rejected" sem humano
          // nenhum ter decidido esse caso, perdendo o rastro pra sempre.
          const existingHasUnresolvedPayment = existingBeforeCreate && (
            existingBeforeCreate.paymentStatus === 'awaiting_payment'
            || existingBeforeCreate.paymentStatus === 'pending_verification'
            || existingBeforeCreate.paymentStatus === 'rejected'
          );
          if (existingHasUnresolvedPayment) {
            return {
              response: { erro: 'Este contato tem um comprovante de pagamento de um agendamento anterior ainda sem resolução humana — não crie nem remarque nada, isso precisa de um operador decidindo o caso antes.' },
              summary: `Tentou criar um agendamento novo, mas este contato tem um pagamento de um ciclo anterior ainda não resolvido (status "${existingBeforeCreate!.paymentStatus}", agendamento "${existingBeforeCreate!.summary}") — recusado, precisa de decisão humana antes de qualquer novo agendamento.`,
            };
          }
          // Fim REAL calculado a partir da duração cadastrada — nunca o
          // data_hora_fim que o modelo mandou (ver resolveAuthoritativeEndIso
          // acima). Loga quando o modelo errou a conta, só pra visibilidade.
          const authoritativeEndIso = resolveAuthoritativeEndIso(kb, args.titulo, args.data_hora_inicio);
          if (authoritativeEndIso !== args.data_hora_fim) {
            console.warn(`⚠️  [Agendamento] tenant=${tenantId} data_hora_fim do modelo ("${args.data_hora_fim}") não batia com a duração real de "${args.titulo}" — corrigido pra "${authoritativeEndIso}".`);
          }
          // Reconsulta de disponibilidade dentro do lock, imediatamente antes
          // de reservar o horário: o modelo pode ter chamado
          // verificar_disponibilidade minutos antes na mesma conversa, mas
          // nada garantia que o horário continuava livre no instante exato
          // da reserva — outra conversa podia ter ocupado o slot nesse
          // meio-tempo. Usa o fim CORRIGIDO acima, não o do modelo.
          const stillFree = await checkFreeBusy(tenantId, cfg, args.data_hora_inicio, authoritativeEndIso, BUSINESS_TIMEZONE);
          if (!stillFree) {
            return {
              response: { erro: 'Esse horário acabou de ficar ocupado — consulte a disponibilidade de novo antes de tentar criar o agendamento.' },
              summary: `Tentou criar o agendamento "${args.titulo}" para ${args.data_hora_inicio}–${authoritativeEndIso}, mas a reconsulta de disponibilidade feita no momento da criação encontrou o horário OCUPADO — não criou, é preciso reconsultar disponibilidade.`,
            };
          }
          // Issue #289 (decisão do dono do produto, 18/08/2026) — reduz (não
          // elimina) o risco de dois clientes disputarem o mesmo horário
          // enquanto o primeiro ainda não pagou: como o horário só fica
          // reservado aqui (sem evento real ainda), checkFreeBusy sozinho não
          // vê outra reserva concorrente pra esse mesmo intervalo.
          const overlappingHold = await findOverlappingHold(tenantId, phone, args.data_hora_inicio, authoritativeEndIso);
          if (overlappingHold) {
            return {
              response: { erro: 'Esse horário está reservado por outro cliente que ainda está esperando aprovação de pagamento — ofereça um horário alternativo.' },
              summary: `Tentou criar o agendamento "${args.titulo}" para ${args.data_hora_inicio}–${authoritativeEndIso}, mas outro cliente já reservou esse mesmo horário aguardando aprovação de pagamento — não criou, ofereça outro horário.`,
            };
          }
          // Issue #289 (decisão do dono do produto, 18/08/2026): NÃO cria mais
          // o evento real no Google Calendar aqui — só reserva o horário
          // (payment_status 'awaiting_payment', sem eventId) por até
          // HOLD_EXPIRY_MS enquanto aguarda o comprovante. O evento real só é
          // criado quando um operador aprova o pagamento (ver
          // attachCalendarEventToHold, POST /verify-payment em
          // conversations.ts) — nunca antes disso.
          const heldUntil = new Date(Date.now() + HOLD_EXPIRY_MS).toISOString();
          await createAppointmentHold(tenantId, phone, { summary: args.titulo, startIso: args.data_hora_inicio, endIso: authoritativeEndIso, heldUntil });
          notifyBookingCompleted(tenantId, phone, args.titulo).catch(() => {});
          return {
            response: { sucesso: true, aguardando_pagamento: true },
            summary: `Reservou o horário "${args.titulo}" para ${args.data_hora_inicio}–${authoritativeEndIso}, aguardando o comprovante de pagamento ser enviado e aprovado por um operador — ainda NÃO é um agendamento confirmado, diga isso claramente pro cliente.`,
            confirmedTimesHHmm: [extractHHmm(args.data_hora_inicio)],
          };
        });
      }
      case 'remarcar_agendamento': {
        // Mesmo lock por tenant e mesma reconsulta de disponibilidade que
        // criar_agendamento acima (Opção A, 16/08/2026) — antes desta
        // correção, remarcar_agendamento não fazia NENHUMA checagem de
        // disponibilidade, uma lacuna maior que a de criar_agendamento.
        return await runExclusiveForTenant(tenantId, async () => {
          const existing = await getAppointmentForPhone(tenantId, phone);
          if (!existing) {
            return {
              response: { erro: 'Nenhum agendamento ativo encontrado pra este contato.' },
              summary: 'Tentou remarcar mas não há nenhum agendamento ativo registrado pra este contato.',
            };
          }
          // Mesma correção de duração de criar_agendamento acima — o serviço
          // continua sendo o do agendamento existente (remarcar_agendamento
          // não muda o título), só o horário muda.
          const authoritativeEndIso = resolveAuthoritativeEndIso(kb, existing.summary, args.nova_data_hora_inicio);
          if (authoritativeEndIso !== args.nova_data_hora_fim) {
            console.warn(`⚠️  [Agendamento] tenant=${tenantId} nova_data_hora_fim do modelo ("${args.nova_data_hora_fim}") não batia com a duração real de "${existing.summary}" — corrigido pra "${authoritativeEndIso}".`);
          }
          const stillFree = await checkFreeBusy(tenantId, cfg, args.nova_data_hora_inicio, authoritativeEndIso, BUSINESS_TIMEZONE);
          if (!stillFree) {
            return {
              response: { erro: 'Esse novo horário acabou de ficar ocupado — consulte a disponibilidade de novo antes de tentar remarcar.' },
              summary: `Tentou remarcar para ${args.nova_data_hora_inicio}–${authoritativeEndIso}, mas a reconsulta de disponibilidade feita no momento da remarcação encontrou o horário OCUPADO — não remarcou, é preciso reconsultar disponibilidade.`,
            };
          }
          // Issue #289 — sem evento real ainda (reserva aguardando
          // pagamento), remarcar só muda o horário reservado, sem tocar no
          // Calendar. Mesma checagem de reserva concorrente de outro
          // telefone de criar_agendamento acima.
          if (!existing.eventId) {
            const overlappingHold = await findOverlappingHold(tenantId, phone, args.nova_data_hora_inicio, authoritativeEndIso);
            if (overlappingHold) {
              return {
                response: { erro: 'Esse horário está reservado por outro cliente que ainda está esperando aprovação de pagamento — ofereça um horário alternativo.' },
                summary: `Tentou remarcar a reserva pra ${args.nova_data_hora_inicio}–${authoritativeEndIso}, mas outro cliente já reservou esse mesmo horário aguardando aprovação de pagamento — não remarcou, ofereça outro horário.`,
              };
            }
          } else {
            await rescheduleCalendarEvent(tenantId, cfg, existing.eventId, args.nova_data_hora_inicio, authoritativeEndIso, BUSINESS_TIMEZONE);
          }
          await setAppointmentForPhone(tenantId, phone, { ...existing, startIso: args.nova_data_hora_inicio, endIso: authoritativeEndIso });
          return {
            response: { sucesso: true },
            summary: `Remarcou o agendamento existente para ${args.nova_data_hora_inicio}–${authoritativeEndIso} com sucesso.`,
            confirmedTimesHHmm: [extractHHmm(args.nova_data_hora_inicio)],
          };
        });
      }
      case 'cancelar_agendamento': {
        const existing = await getAppointmentForPhone(tenantId, phone);
        if (!existing) {
          return {
            response: { erro: 'Nenhum agendamento ativo encontrado pra este contato.' },
            summary: 'Tentou cancelar mas não há nenhum agendamento ativo registrado pra este contato.',
          };
        }
        // Issue #289 — uma reserva ainda sem evento real (aguardando
        // pagamento) nunca teve sinal transferido de verdade, então não há
        // devolução em jogo nenhuma — a política de 24h abaixo só se aplica
        // a um agendamento que já tem evento real (ciclo de pagamento em
        // andamento ou concluído). Cancela direto, sem escalar.
        if (!existing.eventId) {
          await clearAppointmentForPhone(tenantId, phone);
          return { response: { sucesso: true }, summary: 'Cancelou a reserva existente (ainda sem evento real, aguardando pagamento) com sucesso — sem devolução em jogo, nenhum sinal tinha sido transferido ainda.' };
        }
        // Epic 4.5.9 — política real de sinal (ver knowledge_base/pricingAndPolicies):
        // devolvido com 24h+ de antecedência, não devolvido com menos. Como o
        // Universo ainda não rastreia se o sinal foi pago de fato (isso é a
        // Etapa 8, pendente), a decisão de devolução nunca pode ser tomada
        // sozinha pela IA — com 24h+ de antecedência, o cancelamento NÃO é
        // executado automaticamente, só escalado pra um humano decidir. Com
        // menos de 24h não há devolução em jogo, então a IA cancela direto.
        const { naive: nowNaive } = getNowLocalNaive(BUSINESS_TIMEZONE);
        const hoursUntilAppointment = (Date.parse(`${existing.startIso}Z`) - Date.parse(`${nowNaive}Z`)) / 3_600_000;
        if (hoursUntilAppointment >= 24) {
          return {
            response: { escalonar: true, motivo: 'cancelamento_com_mais_de_24h_de_antecedencia' },
            summary: `Cliente pediu cancelamento do agendamento de ${existing.startIso} — mais de 24h de antecedência, a política de devolução do sinal exige decisão humana. NÃO cancelou automaticamente; um operador precisa confirmar e cancelar manualmente se for o caso.`,
          };
        }
        await cancelCalendarEvent(tenantId, cfg, existing.eventId);
        await clearAppointmentForPhone(tenantId, phone);
        return { response: { sucesso: true }, summary: 'Cancelou o agendamento existente com sucesso (menos de 24h de antecedência — sem devolução de sinal pela política).' };
      }
      case 'criar_pre_reserva': {
        // Etapa 2 — achado numa auditoria: antes disso a IA só "prometia em
        // texto" ("te dejo pre-reservado"), sem registrar nada real em
        // nenhum lugar — nenhum operador via essa promessa, e não existia
        // job de follow-up possível porque não havia dado nenhum pra
        // consultar. Agora vira uma linha real em pre_reservations (Etapa 1),
        // idempotente por wa_message_id.
        if (!messageId) {
          return {
            response: { erro: 'Não foi possível registrar a pré-reserva agora — identificador de mensagem ausente.' },
            summary: 'Tentou criar pré-reserva mas faltou o identificador da mensagem — não registrada, não prometa a pré-reserva pro cliente.',
          };
        }
        const preReservation = await createPreReservation(tenantId, {
          phone,
          contactName,
          serviceName: args.servico,
          committedDate: args.data_combinada,
          waMessageId: messageId,
        });
        return {
          response: { sucesso: true, pre_reserva_id: preReservation.id },
          summary: `Registrou pré-reserva de "${args.servico}" com data combinada ${args.data_combinada} — confirmação definitiva ainda depende da transferência da seña.`,
        };
      }
      default:
        return { response: { erro: `Ferramenta desconhecida: ${name}` }, summary: `Tentou chamar uma ferramenta desconhecida (${name}).` };
    }
  } catch (err: any) {
    const errorMessage = err instanceof Error ? err.message : String(err);
    console.warn(`⚠️  [Calendar] Falha na ferramenta "${name}" (tenant=${tenantId}, phone=${phone}, messageId=${messageId ?? '-'}) — ${errorMessage}`, err);
    return { response: { erro: errorMessage }, summary: `Erro ao executar ${name}: ${errorMessage}` };
  }
}

const DEFERRED_CALENDAR_ACTION_NAMES = new Set<DeferredCalendarActionName>([
  'criar_agendamento',
  'remarcar_agendamento',
  'cancelar_agendamento',
  'criar_pre_reserva',
]);

function isDeferredCalendarActionName(name: string): name is DeferredCalendarActionName {
  return DEFERRED_CALENDAR_ACTION_NAMES.has(name as DeferredCalendarActionName);
}

function planCalendarAction(name: DeferredCalendarActionName, args: Record<string, unknown>): {
  action: DeferredCalendarAction;
  response: Record<string, unknown>;
  summary: string;
  confirmedTimesHHmm?: string[];
} {
  const startIso = typeof args.data_hora_inicio === 'string' ? args.data_hora_inicio :
    typeof args.nova_data_hora_inicio === 'string' ? args.nova_data_hora_inicio : undefined;
  const title = typeof args.titulo === 'string' ? args.titulo :
    typeof args.servico === 'string' ? args.servico : 'o serviço solicitado';
  const summary = name === 'criar_agendamento'
    ? `Planejou reservar "${title}" para ${startIso || 'o horário solicitado'} depois da aprovação do revisor pré-envio. A disponibilidade será conferida de novo imediatamente antes da reserva.`
    : name === 'remarcar_agendamento'
      ? `Planejou remarcar o agendamento para ${startIso || 'o horário solicitado'} depois da aprovação do revisor pré-envio. A disponibilidade será conferida de novo imediatamente antes da alteração.`
      : name === 'cancelar_agendamento'
        ? 'Planejou cancelar o agendamento ativo somente depois da aprovação do revisor pré-envio.'
        : `Planejou registrar a pré-reserva de "${title}" depois da aprovação do revisor pré-envio.`;

  return {
    action: { name, args, summary },
    response: { acao_planejada: name, pendente_revisao_pre_envio: true },
    summary,
    confirmedTimesHHmm: startIso ? [extractHHmm(startIso)] : undefined,
  };
}

/**
 * Roda o agente de agendamento para consultar fontes de verdade e PLANEJAR
 * ações mutáveis. Reservar, remarcar, cancelar ou criar pré-reserva só pode
 * acontecer depois que o revisor pré-envio aprovar a mensagem correspondente.
 */
async function runAgendamentoTools(
  tenantId: string,
  ai: GoogleGenAI,
  text: string,
  phone: string,
  cfg: CalendarConfig,
  history?: { sender: 'lead' | 'agent'; text?: string }[],
  contactName?: string,
  messageId?: string,
  groqApiKey?: string
): Promise<{ actionsSummary: string[]; hadError: boolean; confirmedTimes: string[]; businessHoursStatus?: string; currentAppointment?: TrackedAppointment; deferredCalendarActions: DeferredCalendarAction[] }> {
  const { naive, weekday, weekdayNum } = getNowLocalNaive(BUSINESS_TIMEZONE);
  // Best-effort: uma falha aqui é só um enriquecimento de prompt (aviso de
  // horário de funcionamento) — nunca pode derrubar o fluxo real de agenda.
  const businessHours = await getTenantBusinessHours(tenantId).catch(() => null);
  const businessHoursStatus = describeBusinessHoursToday(businessHours, naive, weekdayNum);

  // Achado direto do dono do produto: um agendamento já criado (linha real
  // em appointmentStore, fato do nosso próprio banco) não pode virar
  // "não confirmado" só porque a checagem de conectividade AO VIVO com o
  // Google Calendar teve um problema pontual nesta mensagem — a agenda já
  // fez o trabalho dela quando criou o evento; uma falha passageira de
  // conectividade não desfaz isso. Por isso a busca do agendamento ativo (e
  // o confirmedTimes que vem dela) roda ANTES da checagem de `connected` e
  // vale nos dois casos (conectado ou não).
  const existing = await getAppointmentForPhone(tenantId, phone);
  const confirmedTimesFromExisting: string[] = existing ? [extractHHmm(existing.startIso)] : [];

  const connected = await isGoogleCalendarConnected(tenantId);
  if (!connected) {
    return { actionsSummary: [], hadError: false, confirmedTimes: confirmedTimesFromExisting, businessHoursStatus, currentAppointment: existing, deferredCalendarActions: [] };
  }

  const historyText = buildHistoryText(history);
  const kb = await getRuntimeKnowledgeBaseForReply(tenantId);
  // Etapa 2 — achado numa auditoria: antes disso TODO agendamento caía num
  // fallback fixo de "90 minutos" no prompt, mesmo pra serviços de 30min
  // (Diseño con Henna) ou 180min (Combo Triple) — bloqueando a agenda real
  // errado. Agora usa a duração real cadastrada por serviço quando existir.
  const durationsList = (kb?.products || [])
    .filter((p) => p.durationMinutes)
    .map((p) => `- ${p.name}: ${p.durationMinutes}min`)
    .join('\n');
  // O horário do agendamento ATIVO (se houver) é um fato conhecido de antemão
  // — citar ele numa confirmação de cancelamento/remarcação não é alucinação.
  // (já calculado acima, antes da checagem de `connected` — reaproveita aqui.)
  const confirmedTimes: string[] = [...confirmedTimesFromExisting];

  // Etapa 8 (fluxo de verificação de pagamento) — o estado é sempre decidido
  // por um operador humano (webhooks.ts marca pending_verification quando
  // chega uma imagem; server/routes/conversations.ts, próximo passo, é onde
  // o operador marca verified/rejected). A IA só transiciona verified ->
  // confirmed, que é o gatilho pra ela poder dizer "confirmado" pro cliente
  // — nunca decide "verificado" sozinha.
  const actionsSummary: string[] = [];
  const deferredCalendarActions: DeferredCalendarAction[] = [];
  if (existing?.paymentStatus === 'pending_verification') {
    actionsSummary.push('Comprovante de pagamento recebido, ainda aguardando verificação de um operador — NÃO confirme o turno como pago, diga que vai verificar com cuidado.');
  } else if (existing?.paymentStatus === 'rejected') {
    actionsSummary.push('O comprovante enviado foi rejeitado por um operador — NÃO confirme o turno, oriente o cliente a reenviar um comprovante válido ou aguardar contato.');
  } else if (existing?.paymentStatus === 'verified') {
    // [TRÁFEGO] CAPI: a Meta deve otimizar pra "cliente pagou", não só pra
    // "conseguiu agendar" (o único evento existente até aqui era Schedule,
    // disparado na criação do agendamento — risco de agendamento fantasma
    // conforme o volume de anúncio crescer). Só dispara quando confirmPayment
    // realmente efetuou a transição agora (evita duplicar se essa checagem
    // rodar de novo numa corrida e a linha já não estiver mais 'verified').
    //
    // Issue #182 — agendamento cadastrado manualmente pelo operador
    // (source: 'manual', fechado fora da IA — WhatsApp pessoal, telefone,
    // presencial) nunca dispara Purchase: não carrega origem de anúncio
    // rastreável, contaria como venda "sem origem" e distorceria a métrica
    // de atribuição de tráfego pago (decisão do dono do produto, 12/08/2026).
    const confirmed = await confirmPayment(tenantId, phone);
    if (confirmed && confirmed.source !== 'manual') {
      notifyMetaCapiEvent(tenantId, phone, 'Purchase', confirmed.summary).catch(() => {});
    }
    actionsSummary.push('Pagamento verificado por um operador agora mesmo — pode confirmar o turno pro cliente com segurança.');
  }

  // TASK-0348 — atalho de LEITURA via Groq (ver classifyAgendamentoConsultaViaGroq
  // acima pro raciocínio de segurança). Se a mensagem for classificada como
  // uma pergunta pura de disponibilidade, responde direto com a consulta real
  // (mesma função usada pelo Gemini) e nunca entra no loop de function-calling
  // — ou seja, o Gemini nunca chega a ver essa mensagem quando o Groq acerta.
  // Qualquer falha (rede, timeout, classificação "outro", JSON inválido) cai
  // silenciosamente pro loop do Gemini abaixo, sem nenhuma mudança de
  // comportamento em relação a antes desta tarefa.
  if (groqApiKey) {
    try {
      const consulta = await withStructuredLog({ tenantId, area: 'autoReply', op: 'agendamento:consulta:groq' }, () =>
        classifyAgendamentoConsultaViaGroq(tenantId, groqApiKey, text, historyText, existing, durationsList)
      );
      if (consulta) {
        const toolResult = consulta.tipo === 'consulta_semana'
          ? await buildWeeklyAvailabilitySummary(tenantId, cfg, consulta.servico, kb)
          : await buildSlotAvailabilitySummary(tenantId, cfg, consulta.data_hora_inicio!, consulta.data_hora_fim!);
        actionsSummary.push(toolResult.summary);
        if (toolResult.confirmedTimesHHmm) confirmedTimes.push(...toolResult.confirmedTimesHHmm);
        return { actionsSummary, hadError: false, confirmedTimes, businessHoursStatus, currentAppointment: existing, deferredCalendarActions };
      }
    } catch (err) {
      console.warn(`⚠️  [Agendamento] classificação de consulta via Groq falhou (tenant=${tenantId}), seguindo pro loop normal do Gemini:`, (err as Error)?.message || err);
    }
  }

  const prompt = `Você controla a agenda real deste negócio através de ferramentas. O cliente quer marcar, remarcar ou cancelar um horário.

Data e hora ATUAL (fuso ${BUSINESS_TIMEZONE}): ${naive} (${weekday}).
${businessHoursStatus}
${existing ? `Este contato já tem um agendamento ativo: "${existing.summary}" começando em ${existing.startIso} (fuso ${BUSINESS_TIMEZONE}).` : 'Este contato não tem nenhum agendamento ativo no momento.'}
${historyText ? `Histórico recente da conversa:\n${historyText}\n` : ''}
Mensagem do cliente: "${text}"

Duração real de cada serviço (use pra calcular data_hora_fim — nunca invente uma duração diferente da cadastrada):
${durationsList || '(nenhuma duração cadastrada pra nenhum serviço — pergunte a duração pra cliente ou use 90 minutos como estimativa)'}

Regras:
- Sempre passe datas/horas no formato "YYYY-MM-DDTHH:mm:ss" (hora local, SEM offset), fuso ${BUSINESS_TIMEZONE}.
- Se faltar informação essencial pra agir (dia/horário desejado), NÃO chame nenhuma ferramenta.
- Antes de criar um agendamento novo, verifique disponibilidade primeiro; só crie se estiver livre.
- Horários padrão do estúdio pra oferecer: 08:30 (manhã), 13:30 ou 16:30 (tarde) — consultar_disponibilidade_semana já só devolve esses (checados contra a agenda real). NUNCA ofereça 18:30 de primeira; só mencione se o cliente pedir explicitamente algo depois das 16:30.
- Se a cliente se comprometer com uma data específica pra transferir a seña mas ainda não pagou, chame criar_pre_reserva — isso NUNCA substitui criar_agendamento, é só um registro de follow-up.
- Pra remarcar/cancelar, você NÃO precisa saber o ID do evento — as ferramentas já resolvem isso sozinhas a partir deste contato.`;

  const contents: Content[] = [{ role: 'user', parts: [{ text: prompt }] }];
  let hadError = false;

  for (let i = 0; i < 4; i++) {
    const response = await withGeminiRetryAndUsage(
      tenantId,
      'agendamento',
      () =>
        ai.models.generateContent({
          model: 'gemini-3.6-flash',
          contents,
          config: {
            tools: [{ functionDeclarations: AGENDAMENTO_TOOLS }],
            toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO } },
          },
        }),
      GEMINI_TIMEOUT_MS
    );

    const calls = response.functionCalls;
    if (!calls || !calls.length) break;

    const modelContent = response.candidates?.[0]?.content;
    if (modelContent) contents.push(modelContent);

    const responseParts: Part[] = [];
    for (const call of calls) {
      const name = call.name || '';
      const args = (call.args || {}) as Record<string, unknown>;
      if (isDeferredCalendarActionName(name)) {
        const planned = planCalendarAction(name, args);
        deferredCalendarActions.push(planned.action);
        actionsSummary.push(planned.summary);
        if (planned.confirmedTimesHHmm) confirmedTimes.push(...planned.confirmedTimesHHmm);
        responseParts.push({ functionResponse: { name, response: planned.response } });
        continue;
      }
      const { response: toolResponse, summary, confirmedTimesHHmm } = await executeCalendarTool(tenantId, name, args, phone, cfg, kb, contactName, messageId);
      actionsSummary.push(summary);
      // 'escalonar' (Epic 4.5.9, cancelamento com 24h+ de antecedência) reaproveita
      // o mesmo caminho de needsHumanConfirmation que 'erro' já usa.
      if ('erro' in toolResponse || 'escalonar' in toolResponse) hadError = true;
      if (confirmedTimesHHmm) confirmedTimes.push(...confirmedTimesHHmm);
      responseParts.push({ functionResponse: { name, response: toolResponse } });
    }
    contents.push({ role: 'user', parts: responseParts });
  }

  return { actionsSummary, hadError, confirmedTimes, businessHoursStatus, currentAppointment: existing, deferredCalendarActions };
}

/**
 * Executa as ações de agenda que já passaram no revisor pré-envio. Limitar a
 * uma mutação por turno impede estados parciais (por exemplo, reservar e
 * depois falhar ao remarcar) quando o modelo devolver chamadas incompatíveis.
 */
export interface ApprovedCalendarExecution {
  hadError: boolean;
  summaries: string[];
  action?: DeferredCalendarAction;
  preReservationId?: string;
}

export async function executeApprovedCalendarActions(
  tenantId: string,
  phone: string,
  cfg: CalendarConfig | undefined,
  actions: DeferredCalendarAction[] | undefined,
  contactName?: string,
  messageId?: string,
): Promise<ApprovedCalendarExecution> {
  if (!actions?.length) return { hadError: false, summaries: [] };
  if (!cfg?.clientId || !cfg?.clientSecret) {
    return { hadError: true, summaries: ['Ação de agenda aprovada, mas a conexão do calendário não está disponível para execução segura.'] };
  }
  if (actions.length > 1) {
    return { hadError: true, summaries: ['O modelo planejou mais de uma alteração de agenda no mesmo turno; nenhuma foi executada para evitar estado parcial.'] };
  }

  const action = actions[0];
  const kb = await getRuntimeKnowledgeBaseForReply(tenantId);
  const result = await executeCalendarTool(tenantId, action.name, action.args, phone, cfg, kb, contactName, messageId);
  const hadError = 'erro' in result.response || 'escalonar' in result.response;
  const preReservationId = typeof result.response.pre_reserva_id === 'string'
    ? result.response.pre_reserva_id
    : undefined;
  return { hadError, summaries: [result.summary], action: hadError ? undefined : action, preReservationId };
}

/**
 * Compensa, por melhor esforço, apenas estados novos que ainda são reversíveis
 * quando o envio da resposta falha depois da execução aprovada. Remarcações e
 * cancelamentos não são desfeitos automaticamente: podem coexistir com uma
 * entrega parcial e exigem tratamento humano para não criar um segundo efeito
 * incorreto. A pré-reserva é preservada como registro cancelado para auditoria.
 */
export async function compensateApprovedCalendarExecution(
  tenantId: string,
  phone: string,
  execution: ApprovedCalendarExecution,
): Promise<string> {
  if (!execution.action) return 'Não havia ação de agenda concluída para compensar.';

  if (execution.action.name === 'criar_agendamento') {
    const startIso = typeof execution.action.args.data_hora_inicio === 'string' ? execution.action.args.data_hora_inicio : undefined;
    const endIso = typeof execution.action.args.data_hora_fim === 'string' ? execution.action.args.data_hora_fim : undefined;
    const appointment = await getAppointmentForPhone(tenantId, phone);
    const isThisTurnHold = appointment
      && !appointment.eventId
      && appointment.source === 'ai'
      && appointment.paymentStatus === 'awaiting_payment'
      && appointment.startIso === startIso
      && appointment.endIso === endIso;
    if (!isThisTurnHold) {
      return 'A reserva criada não pôde ser identificada com segurança para reversão automática; caso escalado para revisão humana.';
    }
    await clearAppointmentForPhone(tenantId, phone);
    return 'Reserva temporária criada neste turno foi liberada após falha de envio.';
  }

  if (execution.action.name === 'criar_pre_reserva' && execution.preReservationId) {
    await updatePreReservationStatus(tenantId, execution.preReservationId, 'cancelled');
    return 'Pré-reserva criada neste turno foi marcada como cancelada após falha de envio.';
  }

  return `Ação ${execution.action.name} não é reversível automaticamente após possível entrega parcial; caso escalado para revisão humana.`;
}

const FOTO_TOOLS: FunctionDeclaration[] = [
  {
    name: 'enviar_foto_exemplo',
    description: 'Envia pro cliente, como imagem real no WhatsApp, a foto de exemplo de um serviço específico do catálogo (já cadastrada na Base de Conhecimento).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        nome_produto: { type: Type.STRING, description: 'Nome EXATO do produto/serviço, igual ao catálogo — nunca invente um nome que não está na lista.' },
      },
      required: ['nome_produto'],
    },
  },
  {
    name: 'enviar_video_exemplo',
    description: 'Envia pro cliente, como vídeo real no WhatsApp, o vídeo de exemplo de um serviço específico do catálogo (já cadastrado na Base de Conhecimento) — geralmente até ~1 minuto, mostra o procedimento/resultado de verdade, mais persuasivo que uma foto parada.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        nome_produto: { type: Type.STRING, description: 'Nome EXATO do produto/serviço, igual ao catálogo — nunca invente um nome que não está na lista.' },
      },
      required: ['nome_produto'],
    },
  },
];

/**
 * Ferramenta nova (Epic 4.5.2, paridade com o projeto antigo da Monique;
 * vídeo adicionado depois, mesmo espírito): decide se a mensagem do cliente
 * pede/justifica mandar a foto OU o vídeo de exemplo de um serviço
 * específico e, se sim, envia de verdade via Meta Cloud API (mesmo upload
 * usado no envio manual do painel, `server/routes/conversations.ts`
 * `/send-example-photo` e `/send-example-video`). Chamada só uma vez por
 * mensagem recebida (não é um loop como `runAgendamentoTools`) e executa no
 * máximo 1 chamada de ferramenta — nunca manda mais de 1 mídia pra mesma
 * mensagem do cliente. Limite de "no máximo 1 mídia por conversa inteira",
 * se algum tenant precisar, é regra de negócio dele (Base de Conhecimento,
 * `businessRules` — ver Clic Piscinas), não está garantido aqui.
 */
/** Ações válidas que o Groq (ou o Gemini) pode decidir em runMidiaTool — mesmo enum nos dois caminhos. */
const MIDIA_VALID_ACTIONS = ['enviar_foto_exemplo', 'enviar_video_exemplo', 'nenhuma'] as const;
type MidiaAction = (typeof MIDIA_VALID_ACTIONS)[number];

/** Forma unificada do resultado dessa decisão, venha do function-calling do Gemini ou do JSON do Groq — o resto de runMidiaTool só conhece isso. */
interface MidiaCall {
  name: 'enviar_foto_exemplo' | 'enviar_video_exemplo';
  args: { nome_produto?: string };
}

/**
 * Pedido direto do dono do produto (18/08/2026, mesma decisão do roteador):
 * decidir se manda foto/vídeo de exemplo é baixo risco — o pior caso de um
 * engano é mandar a mídia errada ou nenhuma, nunca criar/cancelar nada real
 * (diferente de runAgendamentoTools, que mexe em agenda/pagamento e por
 * isso continua só no Gemini). Bom candidato pro mesmo padrão
 * Groq-primeiro-Gemini-de-fallback já usado em classifyAgent: 1 única
 * tentativa, timeout curto, qualquer falha (rede, JSON malformado, "action"
 * fora do enum) cai pro Gemini de sempre sem propagar erro.
 */
async function decideMidiaActionViaGroq(
  tenantId: string,
  groqApiKey: string,
  prompt: string
): Promise<MidiaCall | undefined> {
  const { parsed } = await callGroqJsonCompletion(
    groqApiKey,
    `${prompt}\n\nResponda estritamente em formato JSON: { "action": "enviar_foto_exemplo" | "enviar_video_exemplo" | "nenhuma", "nome_produto": "nome EXATO do catálogo, ou string vazia se action for \\"nenhuma\\"" }`, undefined, undefined, 0, 'foto'
  );
  const action = parsed?.action as MidiaAction;
  if (!MIDIA_VALID_ACTIONS.includes(action)) {
    throw new Error(`Groq retornou "action" fora do enum esperado: ${JSON.stringify(parsed?.action)}`);
  }
  if (action === 'nenhuma') return undefined;
  return { name: action, args: { nome_produto: (parsed?.nome_produto as string) || '' } };
}

const PHOTO_VIDEO_KEYWORD_RE = /\bfotos?\b|\bimagens?\b|\bv[ií]deos?\b/i;

/**
 * Achado real em produção (20/08/2026, tenant Monique): cliente perguntou
 * "Tiene fotos?" logo depois do agente oferecer 2 serviços sem ela ter
 * escolhido nenhum ainda — a decisão de mídia corretamente decide não
 * enviar nada (não dá pra saber qual produto mandar), mas o especialista,
 * sem NENHUM contexto sobre essa decisão, respondia "no tengo ese material
 * disponible" — uma negação falsa, já que o catálogo TEM fotos, só não
 * dava pra saber de qual serviço. Só ativa quando o cliente realmente
 * mencionou foto/vídeo nesta mensagem (nunca insere isso à toa numa
 * mensagem sem relação, ex: "quanto custa?").
 */
function noMidiaActionResult(text: string, hasAnyMediaInCatalog: boolean): { actionsSummary: string[] } {
  if (hasAnyMediaInCatalog && PHOTO_VIDEO_KEYWORD_RE.test(text)) {
    return {
      actionsSummary: [
        'Cliente perguntou sobre foto/vídeo mas não ficou claro de qual serviço (ou esse serviço específico não tem mídia cadastrada) — o catálogo TEM fotos/vídeos reais de outros serviços; nunca diga que não tem nenhum material disponível, pergunte qual serviço ela quer ver ou diga que só aquele em particular ainda não tem exemplo.',
      ],
    };
  }
  return { actionsSummary: [] };
}

/**
 * Achado real em produção (Gladys, 30/08/2026, pós-fix da TASK-0156): a
 * MESMA foto de exemplo foi enviada 3 vezes seguidas em menos de 2 minutos
 * — cada reação curta e entusiasmada da cliente ("Me gusta sabes 🥰", "Va
 * ser la primera vez 🙈", "Así ese diseño me gusta 🥰") chegou fora da
 * janela de silêncio de 10s do messageBuffer (aqui vieram ~45-50s
 * separadas uma da outra), então cada mensagem disparou um ciclo INTEIRO e
 * INDEPENDENTE de autoReply — e cada ciclo decidiu de novo, do zero, se
 * mandava a foto, sem nenhuma memória de que tinha acabado de mandar a
 * mesma foto minutos antes. TASK-0156 (replySafetyGate.ts) só cobre
 * repetição de TEXTO na bolha da resposta final; o envio de mídia por
 * runMidiaTool nunca passava por ali — é uma ação de ferramenta, não uma
 * bolha de texto revisada pelo gate. O texto da bolha já enviada ("📷 Foto
 * de exemplo: X") até aparece no histórico que o próprio prompt lê, mas
 * nada instruía o modelo a tratar isso como "já mandei, não mande de
 * novo" — mesmo princípio de todo outro gate anti-alucinação deste
 * projeto: checagem determinística no código, nunca só confiar que o
 * modelo vai notar sozinho lendo o histórico.
 */
const RECENT_MEDIA_SEND_WINDOW = 8;

function wasMediaRecentlySent(
  history: { sender: 'lead' | 'agent'; text?: string }[] | undefined,
  marker: string
): boolean {
  return (history || [])
    .filter((m) => m.sender === 'agent' && m.text)
    .slice(-RECENT_MEDIA_SEND_WINDOW)
    .some((m) => m.text === marker);
}

async function runMidiaTool(
  tenantId: string,
  ai: GoogleGenAI,
  text: string,
  phone: string,
  mediaConfig: MediaSendConfig,
  history?: { sender: 'lead' | 'agent'; text?: string }[],
  groqApiKey?: string
): Promise<{ actionsSummary: string[]; deferredMediaAction?: DeferredMediaAction }> {
  const kb = await getRuntimeKnowledgeBaseForReply(tenantId);
  const productsWithPhoto = (kb?.products || []).filter((p) => p.exampleImageId || p.exampleImageBase64 || p.variants?.some((variant) => variant.exampleImageId || variant.exampleImageBase64));
  const productsWithVideo = (kb?.products || []).filter((p) => p.exampleVideoId || p.variants?.some((variant) => variant.exampleVideoId));
  if (!productsWithPhoto.length && !productsWithVideo.length) return { actionsSummary: [] };

  const historyText = buildHistoryText(history);
  // Achado real em produção (Clic Piscinas): o nome do produto no catálogo é
  // só o nome comercial da família (ex: "Piscina Fibratec Maresias") — a
  // medida/variante que o cliente costuma usar pra se referir ao modelo
  // ("o de 4 metros") mora em `description` (catálogo sem variantes) ou nos
  // `variants[].code`/`dimensions` (catálogo em família+variante, ver
  // ProductVariant em knowledgeBaseStore.ts), mas nunca chegava até aqui.
  // Sem esse dado, o modelo não tinha como mapear "4 metros" pra nenhum item
  // da lista e decidia (corretamente, dada a informação que tinha) não
  // chamar nenhuma ferramenta — zero linha de log de runMidiaTool, silencioso.
  const formatMediaEntry = (p: AgentProduct) => {
    const variantHint = (p.variants || []).map((v) => (v.dimensions ? `${v.code} (${v.dimensions})` : v.code)).join(', ');
    const hint = variantHint || p.description;
    return hint ? `- ${p.name} (${hint})` : `- ${p.name}`;
  };
  const photoList = productsWithPhoto.map(formatMediaEntry).join('\n');
  const videoList = productsWithVideo.map(formatMediaEntry).join('\n');

  const prompt = `${productsWithPhoto.length ? `Produtos/serviços com FOTO de exemplo disponível pra enviar de verdade:\n${photoList}\n\n` : ''}${productsWithVideo.length ? `Produtos/serviços com VÍDEO de exemplo disponível pra enviar de verdade (prefira vídeo quando o mesmo produto tiver os dois — é mais persuasivo):\n${videoList}\n\n` : ''}${historyText ? `Histórico recente da conversa:\n${historyText}\n` : ''}Mensagem do cliente: "${text}"

O texto entre parênteses (quando existir) é a variante/medida/modelo daquele produto — o cliente frequentemente se refere ao serviço por esse detalhe (ex: "o de 4 metros", "o modelo menor") em vez do nome comercial da família. Use isso pra mapear a mensagem do cliente pro item certo da lista antes de decidir. Ao chamar a ferramenta, devolva o nome EXATO do catálogo — o nome da família (ex: "Piscina Acapulco") ou o código exato da variante (ex: "AC F400") quando o cliente se referiu especificamente a ela, nunca o texto entre parênteses.

Só decida enviar_foto_exemplo ou enviar_video_exemplo se o cliente pediu explicitamente pra ver foto/vídeo/exemplo/resultado de um desses serviços, ou está claramente decidido sobre um serviço específico dessa lista e isso ajudaria a fechar. Se o cliente não mencionou nada relacionado a um desses serviços, ou o interesse ainda não está claro, decida "nenhuma".`;

  let call: MidiaCall | undefined;

  if (groqApiKey) {
    try {
      call = await decideMidiaActionViaGroq(tenantId, groqApiKey, prompt);
      if (!call) return noMidiaActionResult(text, true);
    } catch (err) {
      console.warn(`⚠️  [Mídia] Groq falhou (tenant=${tenantId}), caindo pro Gemini:`, (err as Error)?.message || err);
      call = undefined;
    }
  }

  if (!call) {
    const response = await withGeminiRetryAndUsage(
      tenantId,
      'foto',
      () =>
        ai.models.generateContent({
          model: 'gemini-3.6-flash',
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: {
            tools: [{ functionDeclarations: FOTO_TOOLS }],
            toolConfig: { functionCallingConfig: { mode: FunctionCallingConfigMode.AUTO } },
          },
        }),
      GEMINI_TIMEOUT_MS
    );

    const geminiCall = response.functionCalls?.[0];
    if (!geminiCall || (geminiCall.name !== 'enviar_foto_exemplo' && geminiCall.name !== 'enviar_video_exemplo')) return noMidiaActionResult(text, true);
    call = { name: geminiCall.name, args: { nome_produto: geminiCall.args?.nome_produto as string | undefined } };
  }

  const nomeProduto = call.args.nome_produto || '';
  // Achado real em produção: o Gemini nem sempre devolve o nome EXATO
  // (mesma caixa/espaçamento) do catálogo — comparação estrita (p.name ===
  // nomeProduto) já causou "produto não tem mídia cadastrada" pra um
  // produto que TINHA vídeo cadastrado de verdade, silenciosamente.
  // findProductMatch (knowledgeBaseStore.ts) é a mesma resolução usada nos
  // outros 6 pontos que buscam produto por nome vindo de texto livre da IA
  // (duração, bookable, financeiro, Meta CAPI) — inclusive resolve pelo
  // código de uma VARIANTE. Quando ela tiver sua própria mídia, ela deve ter
  // prioridade; o material da família é apenas fallback.
  const matched = findProductMatch(kb, nomeProduto);

  if (call.name === 'enviar_video_exemplo') {
    const videoMedia = matched?.variant?.exampleVideoId ? matched.variant : matched?.product?.exampleVideoId ? matched.product : undefined;
    const mediaName = matched?.variant?.exampleVideoId ? matched.variant.code : matched?.product?.name;
    if (!videoMedia?.exampleVideoId || !mediaName) {
      console.warn(`⚠️  [runMidiaTool] enviar_video_exemplo: "${nomeProduto}" não bateu com nenhum produto com vídeo cadastrado (tenant=${tenantId}). Catálogo com vídeo: [${productsWithVideo.map((p) => p.name).join(', ')}]`);
      // Achado real em produção (Monique, 20/08/2026): cliente pediu foto/vídeo
      // duma CATEGORIA genérica ("Pestañas", "cílios"), não do nome exato de um
      // produto do catálogo — nome_produto vem errado da IA, cai aqui, e sem
      // essa ressalva o especialista lia "esse produto não tem X cadastrado" e
      // generalizava pra "não tenho NENHUM material", mesmo o catálogo tendo
      // vídeo real de outros serviços da mesma categoria (ver mesmo achado no
      // helper noMidiaActionResult acima).
      return { actionsSummary: [`Tentou enviar vídeo de "${nomeProduto}" mas esse nome não bate com nenhum produto do catálogo com vídeo cadastrado — NUNCA diga que não tem material nenhum disponível; pergunte qual serviço específico ela quer ver, ou, se "${nomeProduto}" já é claramente um serviço específico (não uma categoria genérica), diga só que esse em particular ainda não tem vídeo de exemplo. Serviços com vídeo real disponível: ${productsWithVideo.map((p) => p.name).join(', ')}.`] };
    }

    const videoMarker = `🎥 Vídeo de exemplo: ${mediaName}`;
    if (wasMediaRecentlySent(history, videoMarker)) {
      return { actionsSummary: [`Já enviou o vídeo de exemplo de "${mediaName}" há pouco nesta conversa (veja o histórico) — NÃO reenvie e não diga que vai mandar de novo, a menos que a cliente peça explicitamente outra vez.`] };
    }

    const video = await getKnowledgeBaseVideo(mediaConfig.supabaseUrl, mediaConfig.supabaseKey, tenantId, videoMedia.exampleVideoId);
    if (!video) {
      return { actionsSummary: [`Tentou enviar vídeo de "${mediaName}" mas o arquivo não foi encontrado no Storage.`] };
    }

    // TASK-0241: o envio de verdade (upload + sendMediaMessage +
    // recordOutgoingMessage) foi movido pra executeApprovedMediaAction,
    // chamado só DEPOIS que o revisor pré-envio aprovar o texto que
    // acompanha este vídeo — nunca mais aqui, durante a geração do
    // rascunho. Só resolve o binário aqui (etapa que já pode falhar sozinha,
    // daí o try/catch continuar existindo) e devolve pronto pra enviar.
    const mimeType = videoMedia.exampleVideoMimeType || video.contentType;
    const filename = videoMedia.exampleVideoFileName || `${mediaName}.mp4`;
    return {
      actionsSummary: [`Um vídeo de exemplo de "${mediaName}" será enviado ao cliente junto com esta resposta, depois de aprovada — NUNCA diga que já enviou o vídeo (ainda não foi), mas pode mencionar naturalmente que está te mandando um vídeo de exemplo.`],
      deferredMediaAction: { kind: 'video', mediaName, marker: videoMarker, buffer: video.buffer, mimeType, filename },
    };
  }

  const photoMedia = matched?.variant?.exampleImageId || matched?.variant?.exampleImageBase64 ? matched.variant : matched?.product?.exampleImageId || matched?.product?.exampleImageBase64 ? matched.product : undefined;
  const photoName = matched?.variant?.exampleImageId || matched?.variant?.exampleImageBase64 ? matched.variant.code : matched?.product?.name;
  if ((!photoMedia?.exampleImageId && !photoMedia?.exampleImageBase64) || !photoName) {
    console.warn(`⚠️  [runMidiaTool] enviar_foto_exemplo: "${nomeProduto}" não bateu com nenhum produto com foto cadastrada (tenant=${tenantId}). Catálogo com foto: [${productsWithPhoto.map((p) => p.name).join(', ')}]`);
    // Mesmo achado do bloco de vídeo acima — nome_produto pode ser uma
    // categoria genérica ("Pestañas") em vez do nome exato de um produto do
    // catálogo; sem a ressalva o especialista generalizava isso em "não
    // tenho NENHUM material", mesmo com foto real de outros serviços.
    return { actionsSummary: [`Tentou enviar foto de "${nomeProduto}" mas esse nome não bate com nenhum produto do catálogo com foto cadastrada — NUNCA diga que não tem material nenhum disponível; pergunte qual serviço específico ela quer ver, ou, se "${nomeProduto}" já é claramente um serviço específico (não uma categoria genérica), diga só que esse em particular ainda não tem foto de exemplo. Serviços com foto real disponível: ${productsWithPhoto.map((p) => p.name).join(', ')}.`] };
  }

  const photoMarker = `📷 Foto de exemplo: ${photoName}`;
  if (wasMediaRecentlySent(history, photoMarker)) {
    return { actionsSummary: [`Já enviou a foto de exemplo de "${photoName}" há pouco nesta conversa (veja o histórico) — NÃO reenvie e não diga que vai mandar de novo, a menos que a cliente peça explicitamente outra vez.`] };
  }

  // TASK-0218: resolve o binário via Storage (exampleImageId) com fallback
  // pro Base64 legado inline — ver resolveKnowledgeBaseImageStore.ts pro
  // contrato de compatibilidade completo.
  const resolvedPhoto = await resolveKnowledgeBaseImageBinary(
    mediaConfig.supabaseUrl,
    mediaConfig.supabaseKey,
    tenantId,
    photoMedia.exampleImageId,
    photoMedia.exampleImageMimeType,
    photoMedia.exampleImageBase64,
    'runMidiaTool:enviar_foto_exemplo'
  );
  if (!resolvedPhoto) {
    return { actionsSummary: [`Tentou enviar foto de "${photoName}" mas o arquivo não foi encontrado no Storage.`] };
  }

  // TASK-0241: mesma correção do vídeo acima — o envio de verdade só
  // acontece depois da aprovação do revisor pré-envio (executeApprovedMediaAction),
  // nunca aqui durante a geração do rascunho.
  const mimeType = resolvedPhoto.mimeType;
  const filename = `${photoName}.jpg`;
  return {
    actionsSummary: [`Uma foto de exemplo de "${photoName}" será enviada ao cliente junto com esta resposta, depois de aprovada — NUNCA diga que já enviou a foto (ainda não foi), mas pode mencionar naturalmente que está te mandando um exemplo.`],
    deferredMediaAction: { kind: 'foto', mediaName: photoName, marker: photoMarker, buffer: resolvedPhoto.buffer, mimeType, filename },
  };
}

export interface ApprovedMediaExecution {
  sent: boolean;
  error?: string;
}

/**
 * Executa de verdade o envio de foto/vídeo já decidido por runMidiaTool, mas
 * só depois do texto que acompanha essa mídia ter sido aprovado pelo revisor
 * pré-envio (webhooks.ts) — mesmo princípio de executeApprovedCalendarActions
 * acima, aplicado à mídia (TASK-0241). Se o revisor bloquear o texto, o
 * chamador simplesmente nunca chama esta função e a mídia nunca sai.
 */
export async function executeApprovedMediaAction(
  tenantId: string,
  phone: string,
  mediaConfig: MediaSendConfig | undefined,
  action: DeferredMediaAction | undefined,
): Promise<ApprovedMediaExecution> {
  if (!action || !mediaConfig) return { sent: false };
  try {
    if (mediaConfig.provider === 'evolution') {
      await sendEvolutionMediaMessage(
        mediaConfig.evolutionInstanceName,
        mediaConfig.evolutionApiUrl,
        mediaConfig.evolutionApiKey,
        phone,
        action.buffer.toString('base64'),
        action.mimeType,
        action.filename,
        action.mediaName
      );
    } else {
      const mediaId = await uploadWhatsAppMedia(mediaConfig.phoneNumberId, mediaConfig.accessToken, action.buffer, action.mimeType, action.filename);
      await sendWhatsAppMediaMessage(mediaConfig.phoneNumberId, mediaConfig.accessToken, phone, mediaId, action.mimeType, action.mediaName);
    }

    const mediaMessageId = `wa-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await saveMediaImage(mediaConfig.supabaseUrl, mediaConfig.supabaseKey, mediaMessageId, action.buffer.toString('base64'), action.mimeType);
    await recordOutgoingMessage(tenantId, phone, {
      type: action.kind === 'video' ? 'file' : 'image',
      text: action.marker,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    }, 'ai', undefined, undefined, mediaMessageId);
    return { sent: true };
  } catch (err: any) {
    console.warn(`⚠️  [executeApprovedMediaAction] falha ao enviar ${action.kind} de "${action.mediaName}" (tenant=${tenantId}, phone=${phone}):`, err?.message || err);
    return { sent: false, error: err?.message };
  }
}

/**
 * Orquestra router + especialista: 1ª chamada decide qual agente
 * (triagem/faq/agendamento), 2ª chamada gera a resposta especializada.
 * Mede o tempo da 1ª chamada em `routerElapsedMs` pra o chamador descontar
 * esse tempo do atraso de digitação simulado da 1ª bolha (server/services/sendBubbles.ts),
 * compensando a latência extra sem fazer o cliente esperar mais no total.
 *
 * Sem fallback simulado: se o Gemini falhar, simplesmente não respondemos
 * automaticamente (melhor não responder do que responder algo genérico/errado
 * pra um cliente real).
 */
export async function generateAutoReplyForText(
  tenantId: string,
  ai: GoogleGenAI | null,
  text: string,
  contactName?: string,
  knowledgeBaseContext?: string,
  history?: { sender: 'lead' | 'agent'; text?: string }[],
  phone?: string,
  calendarConfig?: CalendarConfig,
  segment: string = DEFAULT_SEGMENT,
  mediaConfig?: MediaSendConfig,
  /** ID da mensagem do WhatsApp que disparou esta resposta — idempotência de criar_pre_reserva (Etapa 2), nunca duplica por reentrega de webhook. */
  messageId?: string,
  /** Título do anúncio "Clique para WhatsApp" que originou a conversa (ver conversationStore.attachAdReferralIfMissing) — usado só na abertura (histórico vazio) pra saudação soar como continuação natural do anúncio, nunca repetido depois. */
  adHeadline?: string,
  /**
   * Orientação de um atendente humano deixada num escalonamento (issue #97)
   * — o cliente ficou sem resposta, o operador não quis assumir a conversa
   * pessoalmente, e essa nota é o que ele escreveu pra IA usar como base ao
   * retomar. Só chega aqui quando o cliente manda uma NOVA mensagem depois
   * da nota (webhooks.ts consome a nota pendente e chama isto) — nunca
   * dispara uma mensagem por conta própria sem o cliente ter escrito algo.
   */
  operatorGuidance?: string,
  /** Router fallback Groq (plano aprovado) — ver classifyAgent. Opcional: sem ela, o router usa só o Gemini como sempre. */
  groqApiKey?: string,
  /**
   * Quantas mensagens do WhatsApp o buffer de rajada (messageBuffer.ts)
   * agrupou em `text` (`texts.join('\n')`) — sinal real de "isto é rajada",
   * em vez de inferir contando linhas de `text` (ambíguo: uma única
   * mensagem pode ter quebra de linha interna legítima). Chamadores que não
   * bufferizam (ex: transcrição de áudio) podem simplesmente omitir.
   */
  messageCount?: number,
  /** Primeiro contato identificado como entrada de anúncio (headline Meta ou ice breaker configurado). A mensagem pode ter sido pré-preenchida pelo anúncio, portanto indica interesse inicial — não pedido confirmado de agenda. */
  isCampaignEntry: boolean = false,
  /** TASK-0416 — ver doc completo em generateSpecialistReply. Repassado adiante sem lógica própria aqui. */
  specialistInvokedBefore?: boolean
): Promise<AutoReplyResult | null> {
  if (!ai || !text.trim()) return null;
  // TASK-0278 — não confia cegamente no "nome" que o WhatsApp devolve: pode
  // ser um status ("Ocupado"), o nome do negócio da cliente, ou só emoji —
  // nesses casos, segue sem nome nenhum em vez de chamar a cliente por algo
  // que não é o nome dela de verdade.
  contactName = isPlausiblePersonalName(contactName) ? contactName : undefined;
  const isBurst = messageCount !== undefined ? messageCount > 1 : undefined;
  const isFirstCampaignContact = isCampaignEntry && (!history || history.length === 0);

  try {
    const routerStart = Date.now();
    const routedAgent = await classifyAgent(tenantId, ai, text, history, phone, groqApiKey, isBurst);
    // A frase pré-preenchida do anúncio pode dizer “quero reservar”, mas não
    // comprova intenção real de agenda. No primeiro toque de uma campanha, a
    // etapa correta é qualificar interesse com baixo atrito; horários só
    // entram depois de uma resposta livre da própria lead.
    const agent = isFirstCampaignContact ? 'triagem' : routedAgent;
    const routerElapsedMs = Date.now() - routerStart;

    // O Context Pack é deliberadamente best-effort. Se a migration ainda não
    // chegou ao banco, ou uma fonte dinâmica falhar, o atendimento conserva o
    // fluxo atual e os gates existentes; nunca deixa de responder por isso.
    let contextPack: AgentContextPack | undefined;
    if (phone) {
      try {
        const loadedContext = await loadAgentContextPack(tenantId, phone, { includeAppointment: agent !== 'agendamento' });
        contextPack = loadedContext.contextPack;
        if (loadedContext.issues.length) {
          console.warn(`⚠️  [Context Pack] tenant=${tenantId} contexto parcial (${loadedContext.issues.join(',')}); fluxo seguro preservado.`);
        }
      } catch (err) {
        console.warn(`⚠️  [Context Pack] tenant=${tenantId} indisponível; fluxo seguro preservado:`, (err as Error).message);
      }
    }
    let latestAppointment = contextPack?.liveState.appointment || null;
    let appointmentStateAvailable = contextPack?.liveState.appointmentAvailable || false;

    let extraContext: string | undefined;
    let forcedHumanConfirmation = false;
    let stopAutoReply = false;
    let confirmedTimes: string[] = [];
    let quickReplyOptions: AutoReplyResult['quickReplyOptions'];
    let deferredCalendarActions: DeferredCalendarAction[] = [];
    let deferredMediaAction: DeferredMediaAction | undefined;
    // Epic 4.5.7 — precisa ser "as ferramentas rodaram de verdade nesta
    // mensagem", não "confirmaram algum horário livre". Achado numa
    // auditoria pós-lançamento: gatear só por confirmedTimes.length deixava
    // a validação inteira desligada bem no caso mais perigoso — cliente pede
    // um horário, verificar_disponibilidade confirma OCUPADO (não gera
    // nenhum confirmedTimesHHmm), e o modelo é livre pra "sugerir uma
    // alternativa" que nunca foi checada de verdade contra a agenda real.
    let agendamentoToolsRan = false;

    // Achado real em produção (Monique, 19/08/2026): esses dois blocos eram
    // um if/else-if mutuamente exclusivos por `agent`. Assim que o roteador
    // classificava a mensagem como "agendamento" (comum no meio de uma
    // conversa já falando de preço/horário), runMidiaTool nunca rodava —
    // mesmo quando a cliente literalmente pediu foto ("Tiene fotos?") e o
    // produto TINHA foto cadastrada. O especialista, sem nenhum resultado de
    // ferramenta, respondia de improviso que não tinha fotos disponíveis.
    // Os dois agora rodam de forma independente sempre que fizerem sentido.
    const contextParts: string[] = [];

    if (!isFirstCampaignContact && agent === 'agendamento' && phone && calendarConfig?.clientId && calendarConfig?.clientSecret) {
      const result = await runAgendamentoTools(tenantId, ai, text, phone, calendarConfig, history, contactName, messageId, groqApiKey);
      if (result.actionsSummary.length) {
        contextParts.push(result.actionsSummary.map((s) => `- ${s}`).join('\n'));
      }
      // Bug real de produção: cliente perguntou "posso hoje?" sem citar horário
      // específico -> nenhuma ferramenta rodou (regra "falta informação, não
      // chame ferramenta") -> o especialista compôs a resposta sem NENHUMA
      // noção do horário de funcionamento e ofereceu "hoje" já com o
      // estúdio fechado. O status de expediente precisa chegar aqui sempre
      // que o agente é agendamento, não só quando uma ferramenta roda.
      if (result.businessHoursStatus) {
        contextParts.push(result.businessHoursStatus);
      }
      forcedHumanConfirmation = result.hadError;
      confirmedTimes = result.confirmedTimes;
      deferredCalendarActions = result.deferredCalendarActions;
      // Prevenção, não só correção (achado de benchmark externo, 25/08/2026):
      // até aqui, a única defesa contra o especialista citar um horário
      // inventado era o gate REATIVO abaixo (gera a resposta livre, depois
      // compara o que foi citado contra confirmedTimes e corrige se bater
      // errado) — o especialista só via os horários confirmados escondidos
      // dentro de uma frase narrativa em `actionsSummary` ("Consultou
      // disponibilidade da semana... 08:30, 13:30"), sem nenhuma instrução
      // que o impedisse explicitamente de citar outro. Isso entrega a mesma
      // lista como uma RESTRIÇÃO imperativa e inequívoca, separada da
      // narrativa, ANTES da geração — reduz a frequência real com que o gate
      // reativo precisa disparar, sem substituí-lo (ele continua exatamente
      // como estava, como rede de segurança pros casos em que o modelo
      // ignore a restrição mesmo assim).
      //
      // Só entra quando uma ferramenta rodou DE VERDADE nesta mensagem
      // (result.actionsSummary.length), nunca só por existir um agendamento
      // antigo (confirmedTimesFromExisting, ver runAgendamentoTools) — senão
      // "quero remarcar" sem novo horário ainda receberia uma restrição
      // dizendo pra só citar o horário ANTIGO, atrapalhando o especialista
      // de simplesmente perguntar a nova data/hora desejada.
      if (result.actionsSummary.length && confirmedTimes.length) {
        const uniqueConfirmedTimes = [...new Set(confirmedTimes)].sort();
        contextParts.push(`RESTRIÇÃO OBRIGATÓRIA DE HORÁRIO: os únicos horários que você pode citar nesta resposta são exatamente estes, sem exceção: ${uniqueConfirmedTimes.join(', ')}. Nunca cite um horário fora desta lista, nem aproximado ("por volta de", "cerca de") — se quiser considerar algo fora dela, não cite nenhum horário específico e diga que vai confirmar antes.`);
      }
      agendamentoToolsRan = result.actionsSummary.length > 0;
      // A rotina de agenda já leu a fonte de verdade antes de decidir se o
      // calendário está conectado; entrega esse mesmo dado ao especialista.
      latestAppointment = result.currentAppointment || null;
      appointmentStateAvailable = true;
      if (contextPack) {
        contextPack = buildAgentContextPack({
          memory: contextPack.memory,
          appointment: latestAppointment,
          appointmentAvailable: true,
          escalation: contextPack.liveState.escalation,
          escalationAvailable: contextPack.liveState.escalationAvailable,
        });
      }
    }

    if (phone && hasMediaSendConfig(mediaConfig)) {
      const { actionsSummary, deferredMediaAction: plannedMedia } = await runMidiaTool(tenantId, ai, text, phone, mediaConfig!, history, groqApiKey);
      if (actionsSummary.length) {
        contextParts.push(actionsSummary.map((s) => `- ${s}`).join('\n'));
      }
      deferredMediaAction = plannedMedia;
    }

    if (contextParts.length) {
      extraContext = contextParts.join('\n');
    }

    // A origem de anúncio só orienta a primeira interação. Mensagens
    // pré-preenchidas são conveniência da Meta, não confirmação de que a
    // pessoa aceita preço, quer agenda ou sequer leu todos os detalhes.
    let adContext: string | undefined;
    if (isFirstCampaignContact) {
      const campaignTheme = adHeadline ? ` com o tema "${adHeadline}"` : '';
      const baseAdContext = `Este é o primeiro contato de uma lead que chegou por um anúncio "Clique para WhatsApp"${campaignTheme}. A mensagem inicial pode ter sido pré-preenchida pelo próprio anúncio: trate-a como SINAL DE INTERESSE, nunca como pedido confirmado de agendamento, preço aceito ou escolha definitiva do serviço. Faça uma abertura curta, contextual e sem pressão. A microconversão deste turno é conseguir uma resposta livre da lead sobre o que ela quer ver primeiro (por exemplo: valor, resultado/como funciona ou disponibilidade). NÃO consulte, ofereça nem cite horários agora; NÃO mande preço, duração e catálogo completos de uma vez; NÃO faça a pergunta genérica “qual serviço você busca?” se o tema da campanha já permite uma referência mais útil. Se a lead tiver digitado uma pergunta concreta além do texto padrão, responda essa pergunta antes de convidá-la a escolher o próximo assunto. Nunca repita a menção ao anúncio nos turnos seguintes.`;
      const kb = await getRuntimeKnowledgeBaseForReply(tenantId);
      const matchedService = adHeadline ? findServiceNamedInHeadline(adHeadline, kb?.products) : undefined;
      adContext = matchedService
        ? `${baseAdContext} O tema corresponde ao serviço "${matchedService.name}". Você pode mencioná-lo de forma breve, mas sem pressupor que ela quer fechar: apresente o benefício em uma frase e pergunte o que ela prefere saber primeiro.`
        : baseAdContext;
    }

    const operatorGuidanceContext = operatorGuidance
      ? `Um atendente humano deixou esta orientação pra você usar ao responder (siga-a ao montar a resposta, sem citar que veio de um "atendente" ou de uma "nota" — fale diretamente com o cliente): "${operatorGuidance}"`
      : undefined;
    // TASK-0093 — exemplos que um operador revisou e aprovou de verdade
    // (nunca escritos pela própria IA), alimentados só depois de um
    // escalonamento resolvido via "Aprovar e enviar" no painel. Melhor
    // esforço: uma falha aqui nunca deve travar a resposta normal.
    const approvedExampleQuery = [
      text,
      ...(history || []).filter((message) => message.sender === 'lead').slice(-4).map((message) => message.text || ''),
    ].filter(Boolean).join('\n');
    const approvedExamplesContext = await listRecentApprovedReplyExamples(tenantId)
      .then((examples) => formatApprovedReplyExamplesForPrompt(examples, approvedExampleQuery))
      .catch(() => '');
    const combinedExtraContext = [extraContext, operatorGuidanceContext, approvedExamplesContext].filter(Boolean).join('\n');
    // Única fonte de horário de funcionamento que o agente consulta, pra
    // QUALQUER tipo de mensagem — não só agendamento (ver
    // formatBusinessHoursForPrompt em tenantProfileStore.ts). Antes disso um
    // texto solto duplicado na base de conhecimento era o único jeito de uma
    // pergunta casual de FAQ sobre horário ser respondida, arriscando
    // divergir do valor real sem aviso nenhum.
    const businessHoursForPrompt = formatBusinessHoursForPrompt(await getTenantBusinessHours(tenantId).catch(() => null));
    const fullKnowledgeBaseContext = [knowledgeBaseContext, businessHoursForPrompt].filter(Boolean).join('\n\n');
    const specialist = await generateSpecialistReply(tenantId, ai, agent, text, segment, contactName, fullKnowledgeBaseContext, history, combinedExtraContext || undefined, contextPack, adContext, isBurst, groqApiKey, specialistInvokedBefore);
    if (!specialist) {
      console.warn('⚠️  Gemini Auto-Reply: resposta vazia, nada enviado.');
      return null;
    }

    // TASK-0411 (pedido real — tenant que usa o mesmo número de WhatsApp
    // pessoal e profissional): a mensagem foi deliberadamente deixada sem
    // resposta automática, seguindo uma instrução explícita nas Regras de
    // negócio do tenant sobre quando responder. Curto-circuita aqui, antes
    // do gate anti-alucinação e das checagens de confirmação prematura
    // (que pressupõem bubbles não vazio) — webhooks.ts precisa receber
    // outOfScope=true pra não tratar isso como falha nem escalar.
    if (specialist.outOfScope) {
      console.warn(`ℹ️  [Fora de escopo] tenant=${tenantId} agent=${agent} mensagem não respondida automaticamente (fora do escopo definido nas Regras de negócio do tenant).`);
      return { phase: specialist.phase, bubbles: [], agent, needsHumanConfirmation: false, stopAutoReply: false, routerElapsedMs, outOfScope: true };
    }

    // Epic 4.5.7 — anti-alucinação: nenhum horário citado na resposta pode
    // ser diferente dos horários realmente confirmados — seja por uma
    // ferramenta de agenda que rodou NESTA mensagem, seja por um
    // agendamento ATIVO já existente pra este contato (`confirmedTimes` já
    // inclui o horário dele mesmo quando nenhuma ferramenta roda de novo,
    // ver runAgendamentoTools). Comparar sempre contra confirmedTimes (nunca
    // só "alguma ferramenta rodou?") é o que distingue as duas situações
    // reais encontradas em produção:
    // 1) o modelo inventa um horário sem NENHUM agendamento real por trás
    //    (ex: "já deixei pré-agendado seu horário pra segunda, às 10:00"
    //    sem criar_agendamento/criar_pre_reserva terem rodado) — precisa
    //    escalar pra humano, é uma alucinação de verdade.
    // 2) o cliente só manda "ok"/"obrigada"/pede a localização de novo,
    //    sem precisar de nenhuma ferramenta nova, e o modelo simplesmente
    //    RECONFIRMA o horário já agendado de verdade (ex: 14:00, com evento
    //    real no Google Calendar) — achado real em produção: a versão
    //    anterior tratava esse caso 2 exatamente igual ao caso 1 só porque
    //    "nenhuma ferramenta rodou nesta mensagem", apagando respostas
    //    corretas (inclusive a localização do estúdio) e substituindo por
    //    uma frase genérica em português — mesmo a conversa inteira sendo
    //    em espanhol — toda vez que o cliente só confirmava/agradecia algo
    //    sobre um agendamento já real.
    let bubbles = specialist.bubbles;
    if (agent === 'agendamento') {
      const citedTimes = extractCitedTimes(bubbles.join(' '));
      const invalidTimes = citedTimes.filter((t) => !confirmedTimes.includes(t));
      if (invalidTimes.length) {
        console.warn(`⚠️  [Anti-alucinação] tenant=${tenantId} modelo citou horário(s) não confirmado(s) (${invalidTimes.join(', ')}) — corrigindo resposta (ferramenta rodou nesta mensagem: ${agendamentoToolsRan}). Confirmados: ${confirmedTimes.join(', ') || '(nenhum)'}.`);
        // Achado real em produção (19/08/2026, Mabel): consultar_disponibilidade_semana
        // devolve o mesmo horário HH:mm repetido uma vez por dia livre (até
        // 7x) — sem dedup nem corte aqui, esse fallback determinístico
        // mandava um balão só com dezenas de horários repetidos separados
        // por " o " (chegou a 988 caracteres numa conversa real). Dedup +
        // corte a poucas opções antes de montar a frase — o cliente nunca
        // precisa ver mais que um punhado de horários pra escolher.
        // Achado real em produção (20/08/2026): mesmo cortado a 6 horários,
        // uma lista crua de HH:mm separados por vírgula soa robótica e
        // pesada pro cliente ler no WhatsApp. Desde que
        // consultar_disponibilidade_semana passou a devolver só os horários
        // PADRÃO do estúdio (08:30/13:30/16:30/18:30, ver executeCalendarTool
        // acima), confirmedTimes já vem restrito a essa lista — dedupe +
        // corte a 3 aqui só garante que 18:30 (o "extra", só pra quando o
        // cliente pede depois das 16:30) nunca aparece no fallback padrão,
        // mesmo que esteja livre.
        const MAX_TIMES_IN_FALLBACK = 3;
        const uniqueConfirmedTimes = [...new Set(confirmedTimes)].sort();
        const timesToShow = uniqueConfirmedTimes.slice(0, MAX_TIMES_IN_FALLBACK);
        const hasMore = uniqueConfirmedTimes.length > timesToShow.length;
        bubbles = timesToShow.length
          ? [`Dejame confirmarte bien: tengo libre a las ${timesToShow.join(', ')}${hasMore ? ' (o te paso más opciones si preferís otro horario)' : ''}. ¿Cuál te queda mejor?`]
          : ['Dejame confirmar bien ese horario en la agenda antes de asegurarte algo — en un instante te aviso.'];
        // Botões de resposta rápida reais (pedido real, 20/08/2026) — só faz
        // sentido quando sobrou pelo menos 1 horário pra oferecer (o caso
        // "nenhum horário confirmado" acima não tem o que virar botão). Cabe
        // certinho no limite de 3 botões da própria Meta, já que
        // MAX_TIMES_IN_FALLBACK também é 3. Título do botão = o horário
        // "HH:mm" puro — quando o cliente toca, webhookParsers.ts já trata a
        // resposta como se ele tivesse digitado esse texto, então o resto do
        // fluxo de agendamento nem precisa saber que veio de um toque.
        if (timesToShow.length) {
          quickReplyOptions = {
            bodyText: '¡Tengo estos horarios libres! ¿Cuál te queda mejor?',
            buttons: timesToShow.map((t) => ({ id: `horario_${t}`, title: t })),
          };
        }
        // Só escala pra humano quando é o caso 1 real (nenhuma ferramenta
        // rodou nesta mensagem pra sustentar o horário citado) — o caso 2
        // (reconfirmando um agendamento já existente) não precisa de
        // atenção humana, só da resposta corrigida acima. Achado real em
        // produção: mesmo escalando, nada impedia a resposta automática de
        // tentar de novo na PRÓXIMA mensagem do cliente e cair na mesma
        // alucinação outra vez — o mesmo fallback saiu idêntico 6x na mesma
        // conversa. Alucinação de verdade (sem nenhuma ferramenta rodando
        // pra sustentar o horário) marca stopAutoReply — quem chama decide
        // como parar (ver webhooks.ts, bloqueia a IA só pra esse número até
        // um humano reativar), em vez de deixar o agente tentar de novo
        // sozinho e repetir o mesmo erro.
        if (!agendamentoToolsRan) {
          forcedHumanConfirmation = true;
          stopAutoReply = true;
        }
      }
    }

    // Gate determinístico de confirmação prematura de agendamento (16/08/2026,
    // "Opção A", ver containsPrematureBookingConfirmation acima) — corrige
    // ANTES de sair sempre que o pagamento ainda não foi aprovado (aguardando
    // comprovante, pendente de verificação, ou rejeitado), mesmo que o
    // modelo (ou o histórico da conversa) tenha escrito uma frase de
    // confirmação. Desde a issue #289, 'awaiting_payment' significa que nem
    // existe evento real na agenda ainda — só uma reserva temporária.
    //
    // Achado real em produção (19/08/2026, Mabel/tenant Monique): criar_agendamento
    // falhou/não rodou nesta mensagem (dados insuficientes ou erro real —
    // mesmo escalonamento "Cliente tentando fechar agendamento" já disparava
    // pro operador via needsHumanConfirmation), então NENHUMA linha em
    // `appointments` chegou a existir — o gate acima nunca disparava porque
    // exigia um currentAppointment já criado. O modelo mesmo assim escreveu
    // "reservado"/"nos queda bien" como se tivesse fechado. Consequência
    // grave: quando o comprovante chegou de verdade minutos depois, o
    // handler de imagem (webhooks.ts) também exige um appointment existente
    // pra logar a escalação de "possível comprovante" — sem ele, o operador
    // NUNCA foi avisado do comprovante, e só descobriu fazendo o
    // agendamento manual depois. Sem currentAppointment nenhum, não existe
    // cenário legítimo de "confirmado"/"reservado" ser verdade — corrige
    // sempre, não só quando o pagamento está pendente.
    if (agent === 'agendamento' && phone) {
      // Se nenhuma ferramenta de agenda rodou, o estado vivo carregado no
      // Context Pack pertence a este mesmo turno e evita uma segunda leitura
      // desnecessária. Depois de qualquer ferramenta, consulta de novo porque
      // uma reserva/evento pode ter sido criado, alterado ou removido agora.
      const currentAppointment = !agendamentoToolsRan && appointmentStateAvailable
        ? latestAppointment || undefined
        : await getAppointmentForPhone(tenantId, phone).catch(() => undefined);
      // Reaproveita a mesma leitura autoritativa já usada pelo gate para que o
      // Context Pack final nunca grave na memória uma suposição desatualizada.
      latestAppointment = currentAppointment || null;
      appointmentStateAvailable = true;
      const paymentUnresolved = currentAppointment && (
        currentAppointment.paymentStatus === 'awaiting_payment'
        || currentAppointment.paymentStatus === 'pending_verification'
        || currentAppointment.paymentStatus === 'rejected'
      );
      const bubblesText = bubbles.join(' ');
      if (!currentAppointment && !deferredCalendarActions.length && (containsPrematureBookingConfirmation(bubblesText) || containsUnbackedDepositRequest(bubblesText))) {
        console.warn(`⚠️  [Gate de agendamento inexistente] tenant=${tenantId} modelo confirmou/reservou o turno em texto (ou pediu a seña) mas nenhum agendamento real existe pra este contato — corrigindo resposta.`);
        bubbles = ['Dejame confirmar bien la disponibilidad antes de asegurarte el turno — en un instante te aviso si quedó todo listo.'];
        quickReplyOptions = undefined; // bubbles mudou — os botões do fallback anterior (se houver) não fazem mais sentido pra este texto novo
      } else if (paymentUnresolved && containsPrematureBookingConfirmation(bubblesText)) {
        console.warn(`⚠️  [Gate de pagamento pendente] tenant=${tenantId} modelo confirmou o turno em texto mas o pagamento ainda está "${currentAppointment.paymentStatus}" — corrigindo resposta.`);
        bubbles = [currentAppointment.paymentStatus === 'awaiting_payment'
          ? 'Ese horario queda reservado para vos hasta que llegue tu comprobante y sea aprobado — todavía no está confirmado, así que enviálo cuanto antes para no perderlo.'
          : 'Recibí tu comprobante, gracias — todavía está pendiente de revisión por parte del estudio. Apenas esté aprobado, te confirmo el turno.'];
        quickReplyOptions = undefined;
      }
    }

    // Gate determinístico de reembolso/desconto (15/08/2026, ver
    // containsUnauthorizedConcessionPromise acima) — needsHumanConfirmation
    // forçado abaixo só ALERTA o operador em paralelo, nunca impede o texto
    // do modelo de sair pro cliente. Corrige ANTES de sair, mesmo padrão do
    // gate de horário: substitui a promessa não confirmada por uma resposta
    // segura, sem prometer nada que a IA não tem autoridade nem ferramenta
    // pra sustentar.
    if (agent === 'reclamacao' && containsUnauthorizedConcessionPromise(bubbles.join(' '))) {
      console.warn(`⚠️  [Gate de reembolso/desconto] tenant=${tenantId} modelo citou reembolso/desconto/cortesia numa reclamação sem autorização — corrigindo resposta.`);
      bubbles = ['Entiendo tu situación — ya avisé a alguien del equipo para que revise tu caso con atención y te confirme los próximos pasos.'];
    }

    // Epic 4.5.8 — toda reclamação escala pra humano, sem exceção. A IA
    // nunca resolve reclamação sozinha (nunca oferece reembolso/retoque por
    // conta própria), então needsHumanConfirmation é sempre true aqui,
    // independente do que o modelo tenha marcado.
    const needsHumanConfirmation = agent === 'reclamacao' ? true : specialist.needsHumanConfirmation || forcedHumanConfirmation;

    // Persistência vem somente DEPOIS dos gates determinísticos. A memória não
    // participa de nenhuma decisão autorizativa e o trace é redigido; falhas
    // nessas escritas nunca impedem a resposta que já passou pelos guardas.
    if (phone && contextPack) {
      const finalContextPack = buildAgentContextPack({
        memory: contextPack.memory,
        appointment: latestAppointment,
        appointmentAvailable: appointmentStateAvailable,
        escalation: contextPack.liveState.escalation,
        escalationAvailable: contextPack.liveState.escalationAvailable,
      });
      // TASK-0246: catálogo real do tenant, pra deriveContactMemoryPatch
      // casar o texto do lead contra produtos/categorias de verdade em vez
      // da lista fixa de estética que existia antes (ver inferServiceInterest
      // em agentContextPack.ts). Mesmo padrão já usado em outros pontos
      // deste arquivo (getRuntimeKnowledgeBaseForReply busca de novo onde
      // precisa, sem propagar o objeto por todos os parâmetros da função).
      const kbForMemory = await getRuntimeKnowledgeBaseForReply(tenantId).catch(() => null);
      const memoryPatch = deriveContactMemoryPatch({
        existingMemory: contextPack.memory,
        agent,
        text,
        capturedClientName: specialist.capturedClientName,
        pendingOwnerReview: specialist.pendingOwnerReview,
        awaitingCustomerChoice: specialist.awaitingCustomerChoice,
        needsHumanConfirmation,
        liveState: finalContextPack.liveState,
        knowledgeBase: kbForMemory,
        interestedService: specialist.interestedService,
        phase: specialist.phase,
      });
      const traceOutcome = stopAutoReply
        ? 'auto_reply_blocked'
        : needsHumanConfirmation
          ? 'human_confirmation_required'
          : 'reply_ready';
      await Promise.all([
        upsertContactAgentMemory({ tenantId, phone, patch: memoryPatch }).catch((err) =>
          console.warn(`⚠️  [Contact Memory] tenant=${tenantId} falha não bloqueante ao atualizar memória:`, (err as Error).message)
        ),
        recordAgentTurnTrace({
          tenantId,
          phone,
          messageId,
          routerDecision: agent,
          reasoningSummary: `Roteado para ${agent}; ${needsHumanConfirmation ? 'gate humano ativo' : 'sem gate humano adicional'}.`,
          contextPackVersion: finalContextPack.version,
          selectedFacts: finalContextPack.selectedFacts,
          toolSummaries: contextParts,
          needsHumanConfirmation,
          escalationId: finalContextPack.liveState.escalation?.id,
          provider: 'gemini',
          model: 'gemini-3.6-flash',
          latencyMs: routerElapsedMs,
          outcome: traceOutcome,
        }).catch((err) =>
          console.warn(`⚠️  [Agent Trace] tenant=${tenantId} falha não bloqueante ao registrar decisão:`, (err as Error).message)
        ),
      ]);
    }

    return { ...specialist, bubbles, needsHumanConfirmation, stopAutoReply, agent, routerElapsedMs, quickReplyOptions, deferredCalendarActions, deferredMediaAction };
  } catch (err) {
    console.warn('Gemini Auto-Reply (texto) error:', err);
    return null;
  }
}
