/**
 * DTOs e Tipos Unificados para a Central de Operação por WhatsApp (Owner Operations Panel).
 * Compatíveis com os modelos existentes do Universo API Evo Hub.
 */

export type AgentRuntimeStatus = 'active' | 'paused' | 'restricted';
export type ConversationChannel = 'whatsapp' | 'instagram' | 'unknown';
export type MessageAuthor = 'contact' | 'agent' | 'operator' | 'system';
export type MessageKind = 'text' | 'audio' | 'image' | 'video' | 'document' | 'template' | 'event';
export type DeliveryStatus = 'pending' | 'sent' | 'delivered' | 'read' | 'failed';

export interface MetaTemplateVariable {
  index: number;
  label: string;
  exampleValue?: string;
  currentValue: string;
}

/**
 * Espelha server/services/metaSend.ts (MetaMessageTemplate) — só templates
 * de verdade, buscados na conta WhatsApp Business (WABA) real do tenant via
 * GET /api/conversations/:phone/templates. Sem `estimatedCostUsd`: a Meta
 * não devolve preço nesse endpoint, e um valor chutado aqui já causou um
 * achado real de auditoria (custo fictício mostrado como se fosse real).
 */
export interface ApprovedMetaTemplate {
  id: string;
  name: string;
  category: 'MARKETING' | 'UTILITY' | 'AUTHENTICATION';
  language: string;
  bodyText: string;
  headerText?: string;
  footerText?: string;
  variableExamples?: string[];
}

export interface ServiceWindowStatus {
  withinWindow: boolean;
  hoursRemaining: number;
  lastLeadMessageAt: string | null;
  windowExpiresAt: string | null;
}

/** TASK-0410 — recorte do que a Ficha do Contato precisa mostrar de um recebimento (mesma FinancialTransaction real de src/types.ts, sem reimportar o módulo financeiro inteiro aqui). */
export interface ContactPaymentSummary {
  id: string;
  amount: number;
  paymentMethod: string;
  status: 'pago' | 'pendente' | 'atrasado' | 'cancelado';
  date: string;
  verifiedPaymentAt?: string;
  productName: string;
}

export interface ContactProfileData {
  name: string;
  phone: string;
  avatarColor?: string;
  firstContactAt?: string;
  lastActivityAt?: string;
  interest?: string;
  nextBestAction?: string;
  hasBooked?: boolean;
  notes?: string;
  funnelStage?: {
    name: string;
    currentStep: number;
    totalSteps: number;
  };
  upcomingAppointments?: Array<{
    id: string;
    date: string;
    time: string;
    title: string;
    /** 'pending_payment' = pré-reserva sem evento real na agenda ainda, aguardando aprovação de comprovante — nunca deve ser exibido como "confirmado". */
    status: 'scheduled' | 'passed' | 'cancelled' | 'pending_payment';
    /** ID do evento real no Google Calendar — ausente numa pré-reserva ainda sem comprovante aprovado. Só quando presente dá pra remarcar (ver onRescheduleAppointment). */
    eventId?: string;
    startIso?: string;
    /** Ausente pra pré-reserva recém-criada — quem remarca cai pra uma duração padrão nesse caso (mesmo fallback já usado em UpcomingEventsPanel.tsx). */
    endIso?: string;
  }>;
  /** TASK-0410 (pedido direto: "os pagamentos desta cliente devem ficar registrados na ficha e sincronizados com o financeiro") — mais recente primeiro; App.tsx/WhatsAppLeadsSim.tsx filtram a mesma lista real do Financeiro por telefone, sem endpoint novo. */
  payments?: ContactPaymentSummary[];
}
