/**
 * Estado de CRM por lead (estágio do funil, valor do negócio, operador
 * responsável, notas, tarefas) — ver supabase/migrations/0013_crm_lead_state.sql
 * pro raciocínio completo de design (achado real: OperatorCRM.tsx era 100%
 * mock/localStorage, leads reais nunca apareciam lá).
 */
import { getDb } from './db';
import { recordCrmStageChange } from './contactJourneyStore';

export interface CrmNote {
  id: string;
  authorName: string;
  text: string;
  createdAt: string;
}

export interface CrmTask {
  id: string;
  title: string;
  dueDate: string;
  completed: boolean;
  assignedOperator: string;
}

export interface CrmLeadState {
  phone: string;
  name?: string;
  email?: string;
  stage: string;
  dealValue?: number;
  assignedOperator?: string;
  notes: CrmNote[];
  tasks: CrmTask[];
  updatedAt: string;
}

type CrmLeadStateRow = {
  phone: string;
  name: string | null;
  email: string | null;
  stage: string;
  deal_value: number | null;
  assigned_operator: string | null;
  notes: CrmNote[] | null;
  tasks: CrmTask[] | null;
  updated_at: string;
};

const CRM_LEAD_STATE_COLUMNS = 'phone, name, email, stage, deal_value, assigned_operator, notes, tasks, updated_at';

function toCrmLeadState(row: CrmLeadStateRow): CrmLeadState {
  return {
    phone: row.phone,
    name: row.name ?? undefined,
    email: row.email ?? undefined,
    stage: row.stage,
    dealValue: row.deal_value ?? undefined,
    assignedOperator: row.assigned_operator ?? undefined,
    notes: row.notes || [],
    tasks: row.tasks || [],
    updatedAt: row.updated_at,
  };
}

/** Todas as linhas de CRM já registradas pro tenant — só leads em que um operador já interagiu de verdade (mudou estágio, notou algo, criou tarefa ou definiu valor), ou cadastrou manualmente. */
export async function listCrmLeadStates(tenantId: string): Promise<CrmLeadState[]> {
  const db = getDb();
  const { data, error } = await db
    .from('crm_lead_state')
    .select(CRM_LEAD_STATE_COLUMNS)
    .eq('tenant_id', tenantId);
  if (error) throw error;
  return (data as CrmLeadStateRow[]).map(toCrmLeadState);
}

/** Exact contact lookup for the Atendimento follow-up form. */
export async function getCrmFollowUpState(tenantId: string, phone: string) {
  const { data, error } = await getDb().from('crm_lead_state')
    .select('phone, assigned_operator, tasks, updated_at')
    .eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  return { phone: data.phone, assignedOperator: data.assigned_operator, tasks: data.tasks || [], crmVersion: data.updated_at };
}

/** Reading pause from CRM never fetches contacts in bulk or their messages. */
export async function readCrmConversationAiPause(tenantId: string, phone: string): Promise<boolean | null> {
  const { data, error } = await getDb().from('conversations').select('ai_blocked_at')
    .eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
  if (error) throw error;
  return data ? Boolean(data.ai_blocked_at) : null;
}

/** Scheduling and revenue forms need labels, not CRM notes, tasks or message history. */
export async function listCrmContactOptions(tenantId: string) {
  const db = getDb();
  const [conversations, manual] = await Promise.all([
    db.from('conversations').select('phone, name').eq('tenant_id', tenantId).order('updated_at', { ascending: false }),
    db.from('crm_lead_state').select('phone, name').eq('tenant_id', tenantId),
  ]);
  if (conversations.error) throw conversations.error;
  if (manual.error) throw manual.error;
  const choices = new Map<string, { phone: string; name: string }>();
  const names = new Map<string, string | null>((manual.data || []).map(row => [row.phone, row.name]));
  for (const row of conversations.data || []) choices.set(row.phone, { phone: row.phone, name: row.name || names.get(row.phone) || row.phone });
  for (const row of manual.data || []) if (!choices.has(row.phone)) choices.set(row.phone, { phone: row.phone, name: row.name || row.phone });
  return [...choices.values()];
}

export interface CrmLeadStatePatch {
  name?: string;
  email?: string;
  stage?: string;
  dealValue?: number | null;
  assignedOperator?: string | null;
  notes?: CrmNote[];
  tasks?: CrmTask[];
}

export class CrmConflictError extends Error {
  constructor() { super('Este contato foi alterado por outro operador. Recarregue antes de salvar novamente.'); this.name = 'CrmConflictError'; }
}

/**
 * Upsert de verdade (cria se não existir, atualiza se existir) — diferente
 * de updateConversationState (que exige a conversa já existir), porque um
 * lead de CRM pode ser cadastrado manualmente ("+ Novo Lead Real") antes de
 * qualquer conversa real acontecer nesse telefone.
 */
export async function upsertCrmLeadState(tenantId: string, phone: string, patch: CrmLeadStatePatch, changedBy?: string, expectedUpdatedAt?: string | null): Promise<CrmLeadState> {
  const db = getDb();
  let previousStage: string | undefined;
  if (patch.stage !== undefined) {
    const { data: existing } = await db.from('crm_lead_state').select('stage').eq('tenant_id', tenantId).eq('phone', phone).maybeSingle();
    previousStage = (existing as { stage: string } | null)?.stage;
  }

  const update: Record<string, any> = { tenant_id: tenantId, phone, updated_at: new Date().toISOString() };
  if (patch.name !== undefined) update.name = patch.name;
  if (patch.email !== undefined) update.email = patch.email;
  if (patch.stage !== undefined) update.stage = patch.stage;
  if (patch.dealValue !== undefined) update.deal_value = patch.dealValue;
  if (patch.assignedOperator !== undefined) update.assigned_operator = patch.assignedOperator;
  if (patch.notes !== undefined) update.notes = patch.notes;
  if (patch.tasks !== undefined) update.tasks = patch.tasks;

  // A comparação e a escrita são uma única operação no Postgres.
  // null significa que o formulário foi carregado antes de existir estado CRM.
  if (typeof expectedUpdatedAt === 'string') {
    update.updated_at = new Date(Math.max(Date.now(), Date.parse(expectedUpdatedAt) + 1)).toISOString();
  }
  const query = expectedUpdatedAt === undefined
    ? db.from('crm_lead_state').upsert(update, { onConflict: 'tenant_id,phone' })
    : expectedUpdatedAt === null
      ? db.from('crm_lead_state').insert(update)
      : db.from('crm_lead_state').update(update).eq('tenant_id', tenantId).eq('phone', phone).eq('updated_at', expectedUpdatedAt);
  const { data, error } = await query.select(CRM_LEAD_STATE_COLUMNS).maybeSingle();
  if (error?.code === '23505' && expectedUpdatedAt === null) throw new CrmConflictError();
  if (error) throw error;
  if (!data) throw new CrmConflictError();

  if (patch.stage !== undefined && patch.stage !== previousStage) {
    await recordCrmStageChange(tenantId, phone, previousStage, patch.stage, changedBy);
  }

  return toCrmLeadState(data as CrmLeadStateRow);
}

/** Remove o estado de CRM de um lead (não apaga a conversa/mensagens — só a organização do funil). */
export async function deleteCrmLeadState(tenantId: string, phone: string): Promise<void> {
  const db = getDb();
  const { error } = await db.from('crm_lead_state').delete().eq('tenant_id', tenantId).eq('phone', phone);
  if (error) throw error;
}
