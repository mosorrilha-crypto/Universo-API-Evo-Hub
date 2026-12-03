/**
 * Cobranças/transações financeiras por tenant — ver
 * supabase/migrations/0024_financial_transactions.sql pro raciocínio completo
 * (achado real: FinancialDashboard.tsx era 100% mock/localStorage, cobrança
 * gerada nunca sobrevivia a um cache limpo nem aparecia pra outro operador).
 */
import { getDb } from './db';

export type PaymentMethod = 'PIX' | 'Transferência Bancária' | 'Cartão de Crédito' | 'Boleto Bancário' | 'Link WhatsApp';
export type PaymentStatus = 'pago' | 'pendente' | 'atrasado' | 'cancelado';
export type FinancialEntryType = 'income' | 'expense';

export interface FinancialTransactionRecord {
  id: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  productName: string;
  amount: number;
  /** Total acordado no atendimento, separado do valor do comprovante. */
  appointmentTotalAmount?: number;
  verifiedPaymentAt?: string;
  paymentMethod: PaymentMethod;
  status: PaymentStatus;
  date: string;
  operatorName?: string;
  channel?: string;
  pixQrCode?: string;
  paymentLinkUrl?: string;
  /** Referência estável da origem (ex: "apt:<eventId do Google Calendar>") — só presente em transação criada automaticamente pelo verify-payment (ver conversations.ts). undefined pra qualquer transação registrada manualmente. Único por tenant (migration 0037) — garante que reenviar/reprocessar o mesmo verify-payment nunca duplica a transação. */
  sourceRef?: string;
  /** Receita vinculada a uma venda/agendamento ou despesa operacional avulsa. */
  entryType: FinancialEntryType;
  categoryId?: string;
  accountId?: string;
  notes?: string;
  /**
   * TASK-0389 — snapshot do agendamento vinculado manualmente (ex: um
   * comprovante marcado no chat pra um agendamento JÁ realizado, fora do
   * ciclo curto de aprovação que `sourceRef: "apt:<eventId>"` cobre).
   * Deliberadamente separado de `sourceRef` (que tem índice único por
   * tenant) — nunca compete por esse valor nem participa da deduplicação
   * do verify-payment. É um snapshot, não uma FK: `appointments` guarda só
   * a linha "atual" por telefone, então um id sozinho se perderia assim
   * que o contato tivesse um agendamento novo.
   */
  linkedAppointmentEventId?: string;
  linkedAppointmentSummary?: string;
  linkedAppointmentStartIso?: string;
}

type FinancialTransactionRow = {
  id: string;
  lead_id: string;
  lead_name: string;
  lead_phone: string;
  product_name: string;
  amount: number;
  appointment_total_amount: number | null;
  verified_payment_at: string | null;
  payment_method: PaymentMethod;
  status: PaymentStatus;
  date: string;
  operator_name: string | null;
  channel: string | null;
  pix_qr_code: string | null;
  payment_link_url: string | null;
  source_ref: string | null;
  entry_type: FinancialEntryType | null;
  category_id: string | null;
  account_id: string | null;
  notes: string | null;
  linked_appointment_event_id: string | null;
  linked_appointment_summary: string | null;
  linked_appointment_start_iso: string | null;
};

const FINANCIAL_TRANSACTION_COLUMNS =
  'id, lead_id, lead_name, lead_phone, product_name, amount, appointment_total_amount, verified_payment_at, payment_method, status, date, operator_name, channel, pix_qr_code, payment_link_url, source_ref, entry_type, category_id, account_id, notes, linked_appointment_event_id, linked_appointment_summary, linked_appointment_start_iso';

function toFinancialTransactionRecord(row: FinancialTransactionRow): FinancialTransactionRecord {
  return {
    id: row.id,
    leadId: row.lead_id,
    leadName: row.lead_name,
    leadPhone: row.lead_phone,
    productName: row.product_name,
    amount: row.amount,
    appointmentTotalAmount: row.appointment_total_amount ?? undefined,
    verifiedPaymentAt: row.verified_payment_at ?? undefined,
    paymentMethod: row.payment_method,
    status: row.status,
    date: row.date,
    operatorName: row.operator_name ?? undefined,
    channel: row.channel ?? undefined,
    pixQrCode: row.pix_qr_code ?? undefined,
    paymentLinkUrl: row.payment_link_url ?? undefined,
    sourceRef: row.source_ref ?? undefined,
    entryType: row.entry_type || 'income',
    categoryId: row.category_id ?? undefined,
    accountId: row.account_id ?? undefined,
    notes: row.notes ?? undefined,
    linkedAppointmentEventId: row.linked_appointment_event_id ?? undefined,
    linkedAppointmentSummary: row.linked_appointment_summary ?? undefined,
    linkedAppointmentStartIso: row.linked_appointment_start_iso ?? undefined,
  };
}

/** Todas as cobranças/transações já registradas pro tenant, mais recentes primeiro. */
export async function listFinancialTransactions(tenantId: string): Promise<FinancialTransactionRecord[]> {
  return (await listFinancialTransactionSnapshot(tenantId)).transactions;
}

/** Detect a truncated PostgREST response rather than presenting partial totals as a close. */
export async function listFinancialTransactionSnapshot(tenantId: string) {
  const db = getDb();
  const { data, error, count } = await db
    .from('financial_transactions')
    .select(FINANCIAL_TRANSACTION_COLUMNS, { count: 'exact' })
    .eq('tenant_id', tenantId)
    .order('date', { ascending: false });
  if (error) throw error;
  const transactions = (data as FinancialTransactionRow[]).map(toFinancialTransactionRecord);
  return { transactions, complete: typeof count === 'number' ? count === transactions.length : transactions.length < 1000 };
}

export interface CreateFinancialTransactionInput {
  id: string;
  leadId: string;
  leadName: string;
  leadPhone: string;
  productName: string;
  amount: number;
  /** Total acordado no atendimento, separado do valor do comprovante. */
  appointmentTotalAmount?: number;
  verifiedPaymentAt?: string;
  paymentMethod: PaymentMethod;
  status: PaymentStatus;
  date: string;
  operatorName?: string;
  channel?: string;
  pixQrCode?: string;
  paymentLinkUrl?: string;
  sourceRef?: string;
  entryType?: FinancialEntryType;
  categoryId?: string;
  accountId?: string;
  notes?: string;
  linkedAppointmentEventId?: string;
  linkedAppointmentSummary?: string;
  linkedAppointmentStartIso?: string;
}

/** true quando o erro é a constraint única (tenant_id, source_ref) da migration 0037 — sinal de que essa transação já foi criada antes (reentrega/retry), nunca um erro real. Quem chama pra criação automática (ver conversations.ts verify-payment) deve tratar isso como sucesso silencioso, não propagar. */
export function isDuplicateSourceRefError(err: unknown): boolean {
  return (err as { code?: string })?.code === '23505';
}

/**
 * Insere uma cobrança nova. `id` vem do cliente (o app já monta o objeto
 * completo antes de enviar, mesmo padrão de outras entidades desta base) —
 * não é um upsert, uma cobrança nunca deveria ser "atualizada" na criação.
 */
export async function createFinancialTransaction(
  tenantId: string,
  input: CreateFinancialTransactionInput
): Promise<FinancialTransactionRecord> {
  const db = getDb();
  const { data, error } = await db
    .from('financial_transactions')
    .insert({
      id: input.id,
      tenant_id: tenantId,
      lead_id: input.leadId,
      lead_name: input.leadName,
      lead_phone: input.leadPhone,
      product_name: input.productName,
      amount: input.amount,
      appointment_total_amount: input.appointmentTotalAmount,
      verified_payment_at: input.verifiedPaymentAt,
      payment_method: input.paymentMethod,
      status: input.status,
      date: input.date,
      operator_name: input.operatorName,
      channel: input.channel,
      pix_qr_code: input.pixQrCode,
      payment_link_url: input.paymentLinkUrl,
      source_ref: input.sourceRef,
      entry_type: input.entryType || 'income',
      category_id: input.categoryId,
      account_id: input.accountId,
      notes: input.notes,
      linked_appointment_event_id: input.linkedAppointmentEventId,
      linked_appointment_summary: input.linkedAppointmentSummary,
      linked_appointment_start_iso: input.linkedAppointmentStartIso,
    })
    .select(FINANCIAL_TRANSACTION_COLUMNS)
    .single();
  if (error) throw error;
  return toFinancialTransactionRecord(data as FinancialTransactionRow);
}

/** Atualiza só o status (ex: "Confirmar Pgto" no painel) — nunca reescreve o resto da cobrança. */
export async function updateFinancialTransactionStatus(
  tenantId: string,
  id: string,
  status: PaymentStatus
): Promise<FinancialTransactionRecord | null> {
  const db = getDb();
  const { data, error } = await db
    .from('financial_transactions')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('tenant_id', tenantId)
    .eq('id', id)
    .select(FINANCIAL_TRANSACTION_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data ? toFinancialTransactionRecord(data as FinancialTransactionRow) : null;
}

export async function deleteFinancialTransaction(tenantId: string, id: string): Promise<void> {
  const db = getDb();
  const { error } = await db.from('financial_transactions').delete().eq('tenant_id', tenantId).eq('id', id);
  if (error) throw error;
}

/** Atualiza valor/forma/status de uma transação já lançada, pelo `sourceRef` (ex: "apt:<eventId>") — usado pra editar um pagamento direto do card da Agenda sem duplicar o lançamento. Só altera os campos passados. */
export async function updateFinancialTransactionBySourceRef(
  tenantId: string,
  sourceRef: string,
  updates: { amount?: number; paymentMethod?: PaymentMethod; status?: PaymentStatus }
): Promise<FinancialTransactionRecord | null> {
  const db = getDb();
  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (updates.amount !== undefined) patch.amount = updates.amount;
  if (updates.paymentMethod !== undefined) patch.payment_method = updates.paymentMethod;
  if (updates.status !== undefined) patch.status = updates.status;
  const { data, error } = await db
    .from('financial_transactions')
    .update(patch)
    .eq('tenant_id', tenantId)
    .eq('source_ref', sourceRef)
    .select(FINANCIAL_TRANSACTION_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data ? toFinancialTransactionRecord(data as FinancialTransactionRow) : null;
}

/** Transações cujo `sourceRef` bate com um dos valores dados — usado pra anexar o status financeiro (pago/pendente/valor) direto nos cards da Agenda, sem virar N requisições (uma por evento). */
export async function listFinancialTransactionsBySourceRefs(tenantId: string, sourceRefs: string[]): Promise<FinancialTransactionRecord[]> {
  if (sourceRefs.length === 0) return [];
  const db = getDb();
  const { data, error } = await db
    .from('financial_transactions')
    .select(FINANCIAL_TRANSACTION_COLUMNS)
    .eq('tenant_id', tenantId)
    .in('source_ref', sourceRefs);
  if (error) throw error;
  return (data as FinancialTransactionRow[]).map(toFinancialTransactionRecord);
}

/** Confirma apenas uma cobrança ainda em aberto; nunca altera uma baixa anterior. */
export async function confirmPendingAppointmentTransaction(
  tenantId: string,
  sourceRef: string,
  amountReceived: number,
  totalAmount: number | undefined,
  verifiedAt: string,
): Promise<FinancialTransactionRecord | null> {
  const db = getDb();
  const { data, error } = await db
    .from('financial_transactions')
    .update({
      amount: amountReceived,
      appointment_total_amount: totalAmount ?? null,
      verified_payment_at: verifiedAt,
      date: verifiedAt,
      status: 'pago',
      updated_at: verifiedAt,
    })
    .eq('tenant_id', tenantId)
    .eq('source_ref', sourceRef)
    .is('verified_payment_at', null)
    .in('status', ['pendente', 'atrasado'])
    .select(FINANCIAL_TRANSACTION_COLUMNS)
    .maybeSingle();
  if (error) throw error;
  return data ? toFinancialTransactionRecord(data as FinancialTransactionRow) : null;
}
