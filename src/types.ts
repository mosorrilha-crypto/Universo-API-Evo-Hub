export type ActiveTab = 'whatsapp' | 'crm' | 'agenda' | 'financial' | 'saas' | 'attribution' | 'knowledge' | 'catalog' | 'escalations' | 'quality' | 'system_logs' | 'broadcast' | 'alerts';

export type UserRole = 'operator' | 'manager' | 'admin' | 'saas_admin';

export type TenantPlan = 'starter' | 'pro' | 'enterprise';
export type TenantStatus = 'ativo' | 'trial' | 'suspenso' | 'cancelado';

export type WhatsAppEngineType = 'evolution_vps' | 'zapi_managed' | 'meta_cloud_api';

export interface Tenant {
  id: string;
  name: string;
  slug: string
  logoUrl?: string;
  plan: TenantPlan;
  monthlyMRR: number; // in BRL
  status: TenantStatus;
  createdAt: string;
  whatsappPhone: string;
  whatsappStatus: 'conectado' | 'desconectado' | 'qr_pendente';
  whatsappEngine: WhatsAppEngineType; // Strategy Engine
  evolutionInstanceName?: string;
  zapiInstanceId?: string;
  zapiToken?: string;
  metaCloudPhoneId?: string;
  failoverEnabled?: boolean;
  autoReconnectCount?: number;
  maxLeadsPerMonth: number;
  currentLeadsMonth: number;
  customGeminiKey?: string;
  metaPixelId?: string;
  webhookEndpoint: string;
  /** Moeda real do negócio deste tenant (ex: "PYG") — vem de GET /api/tenant. Financeiro usa isso pra formatar valores em vez de R$/pt-BR fixo. Ausente até essa chamada resolver, então todo consumidor precisa de um fallback. */
  currency?: string;
  /** Locale pra Intl.NumberFormat junto de `currency` (ex: "es-PY"). */
  locale?: string;
}

export interface UserProfile {
  id: string;
  tenantId: string;
  name: string;
  email: string;
  role: UserRole;
  avatar: string;
  department: string;
  shift?: string;
  isActive?: boolean;
}

export type CRMStage = 'novo' | 'contato' | 'proposta' | 'negociacao' | 'ganho' | 'perdido';

export interface CRMOperatorNote {
  id: string;
  authorName: string;
  text: string;
  createdAt: string;
}

export interface CRMTask {
  id: string;
  title: string;
  dueDate: string;
  completed: boolean;
  assignedOperator: string;
}

export type PaymentMethod = 'PIX' | 'Transferência Bancária' | 'Cartão de Crédito' | 'Boleto Bancário' | 'Link WhatsApp';
export type PaymentStatus = 'pago' | 'pendente' | 'atrasado' | 'cancelado';

export interface FinancialTransaction {
  id: string;
  tenantId?: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  productName: string;
  /** Valor na moeda do tenant (Tenant.currency) — nunca assuma BRL, ver AgendaFinanceiroCenter.tsx pra formatação. */
  amount: number;
  appointmentTotalAmount?: number;
  verifiedPaymentAt?: string;
  paymentMethod: PaymentMethod;
  status: PaymentStatus;
  date: string;
  operatorName: string;
  channel: string;
  pixQrCode?: string;
  paymentLinkUrl?: string;
  /** true quando veio de GET /api/financial/transactions (registro real persistido no servidor) — distingue de dado de demonstração local, mesmo papel que LeadInfo.isReal. */
  isReal?: boolean;
  /** Referência estável da origem (ex: "apt:<eventId>") — só presente em transação criada automaticamente pelo backend quando um comprovante é aprovado. undefined em transação registrada manualmente. */
  sourceRef?: string;
  /** Receita vinculada a atendimento/cobrança ou despesa operacional avulsa. Registros legados são receita por padrão. */
  entryType?: 'income' | 'expense';
  /** Classificação e conta selecionadas no módulo Financeiro, quando aplicáveis. */
  categoryId?: string;
  accountId?: string;
  notes?: string;
  /** TASK-0389: snapshot do agendamento vinculado manualmente (ex: um comprovante marcado no chat pra um agendamento já realizado) — sempre os 3 juntos ou nenhum. Não é uma FK: `appointments` guarda só a linha "atual" por telefone. */
  linkedAppointmentEventId?: string;
  linkedAppointmentSummary?: string;
  linkedAppointmentStartIso?: string;
}

/** Despesa fixa (aluguel, assinatura...) cadastrada uma vez — o job diário gera a FinancialTransaction correspondente sozinho todo mês no dia de vencimento (dayOfMonth). Ver server/services/recurringExpenseJob.ts. */
export interface RecurringExpense {
  id: string;
  tenantId?: string;
  description: string;
  amount: number;
  paymentMethod: PaymentMethod;
  /** Dia do mês de vencimento, 1 a 28 (evita cair em meses mais curtos). */
  dayOfMonth: number;
  active: boolean;
  /** "YYYY-MM" do último mês em que o job já gerou o lançamento — só informativo no painel. */
  lastGeneratedMonth?: string | null;
}

export type LeadSourceChannel = 'meta_ads' | 'instagram_ads' | 'google_ads' | 'instagram_organic' | 'google_organic' | 'whatsapp_direct';

export interface UTMParams {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  fbclid?: string;
  gclid?: string;
}

export interface AdDetails {
  campaignName?: string;
  adSetName?: string;
  adName?: string;
  adId?: string;
  spendEstimate?: number;
}

export interface MetaCAPIEvent {
  id: string;
  leadId: string;
  leadName: string;
  eventName: 'Lead' | 'Contact' | 'QualifiedLead' | 'Schedule' | 'PurchaseIntention' | 'Purchase';
  eventTime: string;
  pixelId: string;
  status: 'sent' | 'simulated_ok' | 'error';
  testEventCode?: string;
  /** Meta não retorna essa métrica síncrona na resposta da Conversions API — só fica visível no Events Manager. Ausente em eventos reais. */
  matchQualityScore?: number;
  userHash: {
    phoneHash: string;
    emailHash?: string;
    fbc?: string;
    fbp?: string;
  };
  eventValue?: number;
  responsePayload?: any;
}

export interface CAPIConfig {
  pixelId: string;
  accessToken: string;
  testEventCode: string;
  autoSendOnQualification: boolean;
  enabled: boolean;
}

export interface LeadAttribution {
  sourceChannel: LeadSourceChannel;
  channelLabel: string;
  campaignName?: string;
  adName?: string;
  utmParams?: UTMParams;
  adDetails?: AdDetails;
  capiEvents?: MetaCAPIEvent[];
}

/** Par comparativo real, sempre com foto anterior e posterior do mesmo procedimento. */
export interface BeforeAfterPair {
  id: string;
  /** Foto "antes" no Storage (server/services/knowledgeBaseImageStore.ts) — preferida sobre beforeImageBase64 quando presente. */
  beforeImageId?: string;
  beforeImageFileName?: string;
  beforeImageSizeBytes?: number;
  /** @deprecated legado; não deve ser produzido por novos uploads — ver beforeImageId. */
  beforeImageBase64?: string;
  beforeImageMimeType?: string;
  /** Foto "depois" no Storage — preferida sobre afterImageBase64 quando presente. */
  afterImageId?: string;
  afterImageFileName?: string;
  afterImageSizeBytes?: number;
  /** @deprecated legado; não deve ser produzido por novos uploads — ver afterImageId. */
  afterImageBase64?: string;
  afterImageMimeType?: string;
  /** Contexto opcional e não identificável do resultado, como técnica ou efeito. */
  caption?: string;
}

/** Uma variante de tamanho/modelo dentro de um produto unificado — ver AgentProduct.variants. */
export interface ProductVariant {
  /** Nome/código da variante — o que o agente cita pro cliente e usa pra bater com o nome do serviço pedido (ex: "AC F400" num catálogo de piscinas, ou "Lash Lift" numa família de serviços). */
  code: string;
  /** Explica o benefício, efeito ou diferença desta variação específica, sem repetir a descrição geral da família. */
  description?: string;
  /** Foto exclusiva da variação, usada no catálogo e no envio manual quando o cliente pede exatamente este efeito/modelo. Storage (knowledgeBaseImageStore.ts) — preferida sobre exampleImageBase64 quando presente. */
  exampleImageId?: string;
  exampleImageFileName?: string;
  exampleImageSizeBytes?: number;
  /** @deprecated legado; não deve ser produzido por novos uploads — ver exampleImageId. */
  exampleImageBase64?: string;
  exampleImageMimeType?: string;
  /** Vídeo exclusivo da variação; o binário permanece no Storage e a KB guarda somente a referência. */
  exampleVideoId?: string;
  exampleVideoMimeType?: string;
  exampleVideoFileName?: string;
  exampleVideoSizeBytes?: number;
  /** Texto pré-preenchido no WhatsApp quando o catálogo público recebe uma consulta por esta variação. `{produto}` é substituído pelo nome exibido. */
  whatsappMessage?: string;
  /** Resultados comparativos cadastrados exclusivamente para esta variação. */
  beforeAfter?: BeforeAfterPair[];
  dimensions?: string;
  litros?: number;
  price: string;
  priceAmount?: number;
  /** Preço promocional específico desta variação, ativo somente até promoUntil. */
  promoPrice?: string;
  promoPriceAmount?: number;
  promoUntil?: string;
  /** Duração real desta variante em minutos — quando ausente, cai pro durationMinutes do produto pai (ver findProductDurationMinutes em knowledgeBaseStore.ts). Necessário quando variantes da mesma família têm durações diferentes (ex: Lash Lift 90min vs Efecto Delineado 120min). */
  durationMinutes?: number;
  /** false = esta variante específica não é agendável sozinha, mesmo que o produto pai seja. Quando ausente, cai pro bookable do produto pai. */
  bookable?: boolean;
}

export interface AgentProduct {
  id: string;
  name: string;
  /** Nomes comerciais alternativos, usados para reconhecer campanhas e a forma como a cliente nomeia o serviço. */
  aliases?: string[];
  price: string;
  description: string;
  /** Agrupamento pro prompt do agente e pra listagem do painel (ex: "Pestañas", "Cejas") — opcional, catálogos pequenos podem ficar sem (ver server/services/knowledgeBaseStore.ts formatKnowledgeBaseForPrompt). */
  category?: string;
  /** Tamanhos/modelos dessa família, cada um com preço próprio (ver server/services/knowledgeBaseStore.ts). */
  variants?: ProductVariant[];
  /** Foto de exemplo no Storage (server/services/knowledgeBaseImageStore.ts) — preferida sobre exampleImageBase64 quando presente. */
  exampleImageId?: string;
  exampleImageFileName?: string;
  exampleImageSizeBytes?: number;
  /** @deprecated legado; não deve ser produzido por novos uploads — ver exampleImageId. Causou o incidente real de produção documentado em App.tsx (base64 de imagem estourando a cota de localStorage). */
  exampleImageBase64?: string;
  exampleImageMimeType?: string;
  /**
   * Vídeo de exemplo do serviço — o vídeo fica no Storage do backend
   * (server/services/knowledgeBaseVideoStore.ts) e aqui só guarda a
   * referência (id opaco).
   */
  exampleVideoId?: string;
  exampleVideoMimeType?: string;
  exampleVideoFileName?: string;
  exampleVideoSizeBytes?: number;
  /** Resultados comparativos da família, exibidos quando não houver um par específico da variação. */
  beforeAfter?: BeforeAfterPair[];
  promoPrice?: string;
  promoUntil?: string;
  /** Valor numérico do preço regular (Etapa 2 do roadmap) — opcional, fonte de verdade pra cálculo quando preenchido. */
  priceAmount?: number;
  currency?: string;
  /** Duração real da sessão em minutos — usada pro agente calcular o fim do evento no Google Calendar em vez de um fallback fixo. */
  durationMinutes?: number;
  /** false = não é um serviço agendável por si só (ex: Retoque). Default true (undefined = agendável). */
  bookable?: boolean;
  /** false = item pausado/descontinuado — some do catálogo que vai pro prompt do agente (nunca ofertado/cotado/agendado). Default true (undefined = ativo). */
  active?: boolean;
}

export type FirstContactBlockType = 'text' | 'image' | 'video' | 'file';

/**
 * Um passo da sequência de "1º contato" — enviado automaticamente na 1ª
 * mensagem de uma conversa nova, em vez da pergunta de triagem padrão da IA
 * (ver server/services/firstContactMessage.ts). `firstContactBlocks`
 * (abaixo) é um array ORDENADO: a sequência de envio real segue a ordem do
 * array, permitindo intercalar texto/vídeo/texto/arquivo do jeito que o
 * tenant quiser. Cada bloco só usa os campos do seu próprio `type`. Array
 * vazio/ausente = comportamento de sempre (a IA responde a 1ª mensagem
 * normalmente).
 */
export interface FirstContactBlock {
  id: string;
  type: FirstContactBlockType;
  text?: string;
  /** Imagem do bloco no Storage (server/services/knowledgeBaseImageStore.ts) — preferida sobre imageBase64 quando presente. */
  imageId?: string;
  imageFileName?: string;
  imageSizeBytes?: number;
  /** @deprecated legado; não deve ser produzido por novos uploads — ver imageId. */
  imageBase64?: string;
  imageMimeType?: string;
  videoId?: string;
  videoMimeType?: string;
  videoFileName?: string;
  videoSizeBytes?: number;
  /** Legenda opcional do vídeo — vai na MESMA mensagem de mídia (caption real), não como um bloco de texto separado. */
  videoCaption?: string;
  /** Arquivo genérico (ex: catálogo em PDF) — Storage (knowledgeBaseDocumentStore.ts), aqui só a referência. Desacoplado de AgentFileDoc/"Documentos Anexados": nunca vira contexto de leitura da IA, só é enviado como arquivo real pro cliente. */
  fileId?: string;
  fileMimeType?: string;
  fileName?: string;
  fileSizeBytes?: number;
}

export interface AgentFAQ {
  id: string;
  question: string;
  answer: string;
}

export interface AgentFileDoc {
  id: string;
  fileName: string;
  fileSize: string;
  /** Tamanho real em bytes — usado só pra somar o total ocupado pelo tenant na UI. */
  sizeBytes?: number;
  mimeType?: string;
  uploadDate: string;
  status: 'Processado' | 'Pendente';
  /** Presença indica que o agente consegue usar o conteúdo deste documento como contexto real (ver formatKnowledgeBaseForPrompt no backend) — ausente pra tipos sem extração (ex: DOCX), aí o documento fica só como anexo. */
  extractedText?: string;
}

/** "HH:mm" de abertura/fechamento de um dia específico. */
export interface DayHours {
  open: string;
  close: string;
}

/** Chaveado por dia da semana ("0" domingo .. "6" sábado) — dia ausente = tenant não atende nesse dia. Mesmo formato de server/services/tenantProfileStore.ts. */
export type BusinessHours = Partial<Record<string, DayHours>>;

export interface AgentKnowledgeBase {
  companyName: string;
  agentGoal: string;
  toneOfVoice: string;
  businessModel: string;
  pricingAndPolicies: string;
  products: AgentProduct[];
  businessRules: string[];
  faqs: AgentFAQ[];
  documents: AgentFileDoc[];
  /** Link de localização (Google Maps) que o agente manda quando o cliente pede o endereço — ver server/services/knowledgeBaseStore.ts. */
  locationMapsUrl?: string;
  /** TASK-0286 (pedido direto): dados de pagamento (PIX/conta bancária) em
      texto livre, mandado MANUALMENTE pelo operador quando o cliente pede —
      mesmo padrão do `locationMapsUrl` (mensagem pronta, nunca inventada;
      só aparece no menu de anexos da conversa quando o tenant configura).
      Nunca usado pela IA/agente automático — dado financeiro sensível
      demais pra automação, decisão deliberada. */
  paymentDetailsText?: string;
  firstContactBlocks?: FirstContactBlock[];
  lastSaved?: string;
}

export type MessageSender = 'lead' | 'agent' | 'system';
export type MessageType = 'text' | 'audio' | 'image' | 'file';

export interface MessageReaction {
  emoji: string;
  by: 'agent' | 'lead';
  at: string;
}

export interface ChatMessage {
  id: string;
  deliveryStatus?: 'submitted' | 'failed' | 'delivered' | 'read';
  sender: MessageSender;
  type: MessageType;
  text?: string;
  audioDuration?: number;
  mediaUrl?: string;
  mediaBase64?: string;
  mimeType?: string;
  /** Estado do pipeline do binário no backend. */
  mediaStatus?: 'pending' | 'stored' | 'failed';
  mediaError?: string;
  fileName?: string;
  timestamp: string;
  /** TASK-0281 — timestamp ISO cru (com data completa), só pra mensagens reais de WhatsApp — `timestamp` acima já vem formatado só como "HH:MM" pra exibição, e usar ele pra decidir separador de dia faz qualquer mensagem antiga (de dias atrás) parecer "de hoje" (ver src/lib/chatDate.ts). `undefined` pras mensagens de demonstração/mock, que continuam usando o fallback "sempre hoje" de propósito. */
  rawTimestamp?: string;
  /** true quando o envio real via Meta Cloud API falhou — a mensagem ficou só local, o cliente nunca recebeu. */
  sendFailed?: boolean;
  /** id de outra mensagem desta conversa que esta responde (quote) — quando a mensagem citada tem id real de provedor, também chega no WhatsApp real do cliente (ver server/services/conversationStore.ts). */
  replyToMessageId?: string;
  /** id da mensagem original de onde esta foi encaminhada — metadado só do painel. */
  forwardedFromMessageId?: string;
  reactions?: MessageReaction[];
  /** Só presente quando sender='agent' — distingue resposta automática da IA, mensagem digitada manualmente por um operador no painel, ou envio automático de campanha de disparo em massa. */
  sentBy?: 'ai' | 'operator' | 'campaign';
  /** TASK-0370 — nome do operador que digitou (snapshot no momento do envio). Só presente quando `sentBy === 'operator'`; `undefined` em mensagens antigas ou quando o painel ainda não sabe identificar quem escreveu. */
  operatorName?: string;
}

export interface ExtractedCRMData {
  budget?: string;
  timeline?: string;
  productsOfInterest?: string[];
  keyObjections?: string[];
  decisionCriteria?: string;
}

export interface FullConversationAnalysis {
  leadStage: string;
  dealProbability: number; // 0 to 100
  overallSentiment: 'Positivo' | 'Neutro' | 'Dúvida' | 'Urgente' | 'Objeção' | 'Frustrado' | string;
  urgencyLevel: number; // 1 to 5
  detectedLanguage?: string; // e.g. "Inglês (English)", "Espanhol (Spanish)", "Português"
  conversationSummary: string;
  extractedCRMData: ExtractedCRMData;
  keyTopicsDiscussed: string[];
  multiModalInsights: string[];
  /** Objetivo operacional conciso da próxima ação, apresentado como decisão para o atendente. */
  actionObjective?: string;
  /** Evidência da conversa que sustenta a ação recomendada. */
  actionRationale?: string;
  /** Limite que a resposta não pode ultrapassar sem uma confirmação real ou humana. */
  actionGuardrail?: string;
  recommendedNextAction: string;
  suggestedSmartReply: string;
  suggestedSmartReplyTranslation?: string; // Tradução/Explicação em Português para análise prévia do atendente
  lastUpdated?: string;
  /** Origem efetiva do modelo; fallback nunca substitui uma análise persistida confiável. */
  source?: 'groq' | 'gemini' | 'fallback';
  persistence?: {
    generatedAt: string;
    messageCount: number;
    contextHash?: string;
    model?: string;
    newMessages?: number;
    isFresh: boolean;
  };
}

export interface ContactContextOpenLoop {
  kind: 'agenda' | 'payment' | 'escalation' | 'follow_up';
  summary: string;
  status?: 'open' | 'awaiting_customer' | 'awaiting_human';
}

/** Payload redigido de GET /api/conversations/:phone/context. Não inclui mensagens, prompts, mídias, comprovantes ou credenciais. */
export interface ContactAiReadiness {
  state: 'ready' | 'busy' | 'blocked' | 'conditional' | 'unknown';
  reason: string;
  checkedAt: string;
  validUntil: string;
}

export interface ContactAgentContext {
  aiReadiness?: ContactAiReadiness | null;
  available: boolean;
  unavailable: { memory: boolean; trace: boolean };
  memory: {
    preferredLanguage: string | null;
    preferredName: string | null;
    currentIntent: string | null;
    serviceInterest: string | null;
    objections: string[];
    openLoops: ContactContextOpenLoop[];
    nextBestAction: string | null;
    conversationSummary: string | null;
    updatedAt: string;
    updatedBy: 'system' | 'operator';
  } | null;
  latestDecision: {
    createdAt: string;
    routerDecision: string;
    reasoningSummary: string | null;
    contextPackVersion: string;
    selectedFacts: Record<string, unknown>;
    toolSummaries: string[];
    needsHumanConfirmation: boolean;
    outcome: string | null;
  } | null;
  serviceWindow?: {
    withinWindow: boolean;
    hoursRemaining: number;
    lastLeadMessageAt: string | null;
    windowExpiresAt: string | null;
  } | null;
}

/**
 * Item da jornada do contato (GET /api/conversations/:phone/journey) — log
 * append-only mesclando agendamentos e mudanças de estágio do CRM, mais
 * recente primeiro. Sem backfill: só eventos gravados a partir do deploy da
 * TASK que criou essa rota em diante (ver server/services/contactJourneyStore.ts).
 */
export type ContactJourneyEvent =
  | {
      kind: 'appointment';
      id: string;
      eventType: 'created' | 'rescheduled' | 'cancelled' | 'completed' | 'no_show' | 'payment_verified';
      serviceSummary?: string;
      scheduledStart?: string;
      scheduledEnd?: string;
      paymentStatus?: string;
      eventId?: string;
      actor: 'ai' | 'operator' | 'system';
      createdAt: string;
    }
  | {
      kind: 'stage_change';
      id: string;
      fromStage?: string;
      toStage: string;
      changedBy?: string;
      createdAt: string;
    };

export interface LeadInfo {
  id: string;
  tenantId?: string;
  name: string;
  phone: string;
  avatarUrl?: string;
  timestamp: string;
  /** Só em leads reais (isReal): updatedAt cru do backend (ISO completo), pra ordenar por atividade de verdade — `timestamp` acima já vem formatado só como "HH:MM" pra exibição, e não dá pra reconstruir uma data válida a partir disso (ver bug real: lista real nunca ordenava, `new Date("14:32")` é Invalid Date). */
  updatedAtIso?: string;
  audioDuration?: number; // in seconds
  audioUrl?: string;
  audioBlob?: Blob;
  status: 'pending' | 'processing' | 'transcribed' | 'error';
  sampleType?: string;
  messages?: ChatMessage[];
  fullAnalysis?: FullConversationAnalysis;
  attribution?: LeadAttribution;
  // CRM Operator specific fields
  crmVersion?: string | null;
  crmStage?: CRMStage;
  dealValue?: number;
  assignedOperator?: string;
  crmNotes?: CRMOperatorNote[];
  crmTasks?: CRMTask[];
  tags?: string[];
  /**
   * Etiquetas livres da conversa (tipo WhatsApp Business, ver
   * server/services/conversationLabelStore.ts) — diferente de `tags` acima,
   * que é do estágio único do CRM (OperatorCRM.tsx, ainda só localStorage).
   */
  conversationLabels?: string[];
  // Organização de conversas (arquivar, fixar, silenciar, não lida manual) —
  // metadados só do painel, ver server/services/conversationStore.ts.
  archivedAt?: string;
  pinnedAt?: string;
  muted?: boolean;
  manuallyUnread?: boolean;
  /** Lead não qualificado/insistente — IA para de responder só pra esse número (ver server/services/conversationStore.ts). */
  aiBlockedAt?: string;
  /** Título do anúncio Clique para WhatsApp que originou a conversa, quando a Meta enviou referral real. É metadado da conversa, não uma mensagem enviada pelo agente. */
  adHeadline?: string;
  /** Marca de conversa identificada como lead de anúncio por gatilho de texto ou ação explícita do operador. */
  adGreetingMatchedAt?: string;
  /** true = lead vindo do backend real (conversa de WhatsApp e/ou estado de CRM em server/services/crmStore.ts), nunca dado de exemplo local. Ações de CRM (App.tsx handleUpdateLead) persistem de verdade só quando true. */
  isReal?: boolean;
  /** true = existe conversa real de WhatsApp pra esse telefone (ver GET /api/crm/leads) — false quando o lead foi cadastrado manualmente no CRM e ainda não trocou mensagem nenhuma. */
  hasConversation?: boolean;
  email?: string;
  /** TASK-0243 — timestamp da última mensagem do LEAD (não da conversa em geral) — usado pra filtrar "dentro/fora da janela de 24h da Meta" na lista, sem abrir cada conversa. `undefined` = lead nunca escreveu. */
  lastLeadMessageAt?: string;
  /** Número do tenant que esta conversa usa — presente só em conversas do canal Meta Cloud API (nunca em Evolution/Instagram, ver server/services/conversationStore.ts). A restrição de janela de 24h/template só existe pra esse canal. */
  phoneNumberId?: string | null;
}

export interface TranscriptionResult {
  transcription: string;
  language: string;
  summary: string;
  intent: string;
  sentiment: 'Positivo' | 'Neutro' | 'Dúvida' | 'Urgente' | 'Objeção' | 'Frustrado' | string;
  keyPoints: string[];
  suggestedReply: string;
  urgencyScore: number; // 1 to 5
  source?: 'gemini' | 'fallback'; // 'fallback' = Gemini indisponível, resposta simulada
}

export interface SavedTranscriptItem {
  id: string;
  title: string;
  source: 'microphone' | 'file_upload' | 'whatsapp_webhook';
  leadName?: string;
  leadPhone?: string;
  audioUrl?: string;
  audioDuration: number; // in seconds
  mimeType: string;
  createdAt: string;
  result: TranscriptionResult;
}

export interface WebhookConfig {
  webhookUrl: string;
  verifyToken: string;
  apiKey: string;
  autoReplyEnabled: boolean;
  minUrgencyForAlert: number;
}

/** Espelha ProviderTokenBreakdown (server/services/tokenUsageStore.ts). */
export interface ProviderTokenBreakdown {
  tokens: number;
  requests: number;
  costUSD: number;
}

/** Espelha ProviderBreakdown (server/services/tokenUsageStore.ts) — router fallback Groq: quanto do total veio de cada provedor. */
export interface ProviderBreakdown {
  gemini: ProviderTokenBreakdown;
  groq: ProviderTokenBreakdown;
}

/** Espelha TenantTokenSummary (server/services/tokenUsageStore.ts).
 * `estimatedCostUSD`/`cacheSavingsUSD`: calculados a partir do preço
 * confirmado do modelo em uso (server/services/modelPricing.ts) — sempre um
 * número, o backend nunca omite este campo (ver
 * server/routes/__tests__/telemetryShape.test.ts, que trava isso). Um
 * incidente real em produção (13/08/2026) veio do caminho oposto: este
 * campo existia só no frontend, sem o backend nunca enviá-lo —
 * `tRecord.estimatedCostUSD.toFixed(5)` lançava sobre `undefined` assim que
 * telemetria real chegava, sem Error Boundary pra conter o crash. */
export interface TenantTokenTelemetry {
  tenantId: string;
  tenantName: string;
  promptTokens: number;
  candidatesTokens: number;
  totalTokens: number;
  requestCount: number;
  cachedTokensSaved: number;
  estimatedCostUSD: number;
  cacheSavingsUSD: number;
  lastRequestAt: string;
  providerBreakdown: ProviderBreakdown;
}

export interface QueueSystemStatus {
  activeJobs: number;
  waitingJobs: number;
  completedJobs: number;
  failedJobs: number;
  rateLimitRPM: number;
}

/** Backlog técnico real do produto (aba "Roadmap Técnico & Backlog", server/services/roadmapStore.ts) — não é por tenant. */
export type RoadmapPriority = 'alta' | 'media' | 'baixa';
export type RoadmapStatus = 'pendente' | 'concluido';

export interface RoadmapItem {
  id: string;
  title: string;
  description: string;
  priority: RoadmapPriority;
  status: RoadmapStatus;
  imageBase64: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface BatchAnalysisJob {
  id: string;
  tenantId: string;
  totalItems: number;
  processedItems: number;
  status: 'pending' | 'processing' | 'completed' | 'failed';
  tokensUsed: number;
  discountPercentage: number;
  createdAt: string;
  completedAt?: string;
}

/**
 * Escalonamento pra atendimento humano — "isso precisa de você" (ver
 * server/services/escalationStore.ts e GET/POST/DELETE /api/escalations em
 * server/routes/conversations.ts). Achado real em produção (issue #82, item
 * 2): esse backend existia e funcionava, mas não tinha NENHUMA UI — 17
 * escalonamentos acumulados no tenant real, 0 resolvidos, ninguém via.
 */
export interface EscalationInfo {
  id: string;
  phone: string;
  contactName?: string;
  reason: string;
  lastMessage?: string;
  country: string;
  /** Compatibilidade com o fluxo existente; `status` é a fonte de verdade para a fila. */
  resolved: boolean;
  createdAt: string;
  status?: 'open' | 'assigned' | 'awaiting_customer' | 'resolved' | 'archived';
  priority?: 'critical' | 'high' | 'medium' | 'low';
  dueAt?: string;
  assignedOperatorId?: string;
  assignedAt?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionCode?: string;
  resolutionNote?: string;
  sourceKey?: string;
  occurrenceCount?: number;
  /** Orientação que o operador deixou pra IA usar ao retomar. */
  operatorReply?: string;
  operatorReplyAt?: string;
  operatorReplyConsumedAt?: string;
  guidanceExpiresAt?: string;
  guidanceContextHash?: string;
  lastAlertAttemptAt?: string;
  lastAlertStatus?: 'sent' | 'failed' | string;
  /** true = ainda dentro da janela de 24h da Meta (desde a última mensagem do lead). */
  withinServiceWindow?: boolean;
  serviceWindowExpiresAt?: string;
  /** Casos de pagamento, revisão do dono e retorno de cliente usam políticas e SLA distintos. */
  kind?: 'general' | 'payment_proof' | 'owner_review' | 'customer_reply';
  /** Rascunho que a IA tentou mandar e o revisor pré-envio bloqueou (TASK-0093). */
  blockedDraft?: string;
  /** Sugestão corrigida gerada sob demanda; nunca enviada automaticamente. */
  suggestedReply?: string;
  suggestedReplyAt?: string;
  suggestedReplyStatus?: 'generated' | 'edited' | 'copied' | 'discarded';
  suggestedReplySource?: 'groq-suggestion' | 'gemini-suggestion';
}

/** Incidente técnico auditável por tenant. Sugestões são somente orientações para revisão humana. */
export interface SystemIncidentInfo {
  id: string;
  tenantId: string;
  sourceKey: string;
  category: 'runtime' | 'knowledge_base' | 'authentication' | 'catalog' | 'media' | 'integration' | 'availability';
  severity: 'critical' | 'high' | 'medium' | 'low';
  status: 'open' | 'reviewed' | 'resolved' | 'archived';
  title: string;
  detail: string;
  suggestedAction: string;
  metadata: Record<string, unknown>;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  resolvedAt?: string;
  resolvedBy?: string;
  resolutionNote?: string;
}

export interface Operator {
  id?: string;
  name: string;
  email: string;
  role: 'operator' | 'admin' | 'saas_admin';
  tenantId: string;
}
