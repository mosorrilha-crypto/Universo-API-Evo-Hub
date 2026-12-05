import { Router, type RequestHandler } from 'express';
import { listCrmConversationSummaries } from '../services/conversationStore';
import { readCrmConversationAiPause, getCrmFollowUpState, listCrmContactOptions, listCrmLeadStates, upsertCrmLeadState, deleteCrmLeadState, CrmConflictError, type CrmLeadState } from '../services/crmStore';
import type { AuthenticatedRequest } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';
import { resolveTenantId } from '../middleware/rbac';
import { recordQualityAuditEvent } from '../services/qualityAuditStore';

interface CrmRouterDeps {
  authenticateToken: RequestHandler;
}

/** tenantId de verdade da requisição — vem do JWT, exceto pra saas_admin usando o seletor de tenant do painel (ver resolveTenantId em middleware/rbac.ts). */
function tenantOf(req: AuthenticatedRequest): string {
  return resolveTenantId(req);
}

/**
 * Achado real em produção: o CRM (OperatorCRM.tsx) era 100% mock/localStorage
 * — leads reais que já chegam via WhatsApp (server/routes/conversations.ts)
 * nunca apareciam lá, a menos que um operador cadastrasse cada um na mão. Ver
 * supabase/migrations/0013_crm_lead_state.sql pro design completo.
 */
/** Fechamento comercial não cria cobrança. O operador registra no Financeiro. */
export function createCrmRouter({ authenticateToken }: CrmRouterDeps): Router {
  const router = Router();

  // Combina toda conversa real com o estado de CRM já registrado (se houver)
  // + leads cadastrados manualmente sem conversa nenhuma ainda. Conversa sem
  // linha em crm_lead_state recebe um estágio "novo" só na resposta — nada é
  // gravado até o operador interagir de verdade (ver comentário na migration).
  router.get('/api/crm/leads', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const tenantId = tenantOf(req);
    const [conversations, crmStates] = await Promise.all([
      listCrmConversationSummaries(tenantId),
      listCrmLeadStates(tenantId),
    ]);

    const crmByPhone = new Map(crmStates.map((s) => [s.phone, s]));
    const leads: Array<CrmLeadState & { hasConversation: boolean; crmVersion?: string | null; lastMessage?: string }> = [];

    for (const conv of conversations) {
      const state = crmByPhone.get(conv.phone);
      leads.push({
        phone: conv.phone,
        // Nome da conversa real sempre prevalece sobre o que foi digitado
        // manualmente no cadastro de CRM (fonte da verdade, nunca diverge).
        name: conv.name || state?.name,
        email: state?.email,
        stage: state?.stage || 'novo',
        dealValue: state?.dealValue,
        assignedOperator: state?.assignedOperator,
        notes: state?.notes || [],
        tasks: state?.tasks || [],
        updatedAt: state?.updatedAt || conv.updatedAt,
        crmVersion: state?.updatedAt || null,
        hasConversation: true,
        lastMessage: conv.lastMessage,
      });
      crmByPhone.delete(conv.phone);
    }

    // Sobrou aqui só quem foi cadastrado manualmente e ainda não tem
    // conversa real nenhuma associada.
    for (const state of crmByPhone.values()) {
      leads.push({ ...state, crmVersion: state.updatedAt, hasConversation: false });
    }

    res.json({ leads });
  }));

  router.get('/api/crm/contact-options', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.json({ contacts: await listCrmContactOptions(tenantOf(req)) });
  }));

  router.get('/api/crm/leads/:phone/ai-pause', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const phone = req.params.phone;
    if (!phone || phone.length > 50) return res.status(400).json({ error: 'Telefone inválido.' });
    const paused = await readCrmConversationAiPause(tenantOf(req), phone);
    if (paused === null) return res.status(404).json({ error: 'Conversa não encontrada.' });
    res.json({ paused });
  }));

  router.get('/api/crm/leads/:phone', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    if (!req.params.phone || req.params.phone.length > 50) {
      return res.status(400).json({ error: 'Telefone inválido.' });
    }
    res.json({ lead: await getCrmFollowUpState(tenantOf(req), req.params.phone) });
  }));

  router.patch('/api/crm/leads/:phone', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    const { name, email, stage, dealValue, assignedOperator, notes, tasks } = req.body || {};
    const patch: Parameters<typeof upsertCrmLeadState>[2] = {};
    if (typeof name === 'string') patch.name = name;
    if (typeof email === 'string') patch.email = email;
    if (typeof stage === 'string') patch.stage = stage;
    if (dealValue !== undefined) patch.dealValue = dealValue === null ? null : Number(dealValue);
    if (assignedOperator !== undefined) patch.assignedOperator = assignedOperator;
    if (Array.isArray(notes)) patch.notes = notes;
    if (Array.isArray(tasks)) patch.tasks = tasks;

    const tenantId = tenantOf(req);
    const expected = req.body?.expectedUpdatedAt;
    if (expected !== null && (typeof expected !== 'string' || !Number.isFinite(Date.parse(expected)))) {
      res.status(428).json({ error: 'Recarregue o CRM antes de salvar: versão do contato ausente.' });
      return;
    }
    let state: CrmLeadState;
    try {
      state = await upsertCrmLeadState(tenantId, req.params.phone, patch, req.user?.id, expected);
    } catch (err) {
      if (err instanceof CrmConflictError) { res.status(409).json({ error: err.message }); return; }
      throw err;
    }

    try {
      await recordQualityAuditEvent({
        tenantId,
        eventType: 'crm_lead_updated',
        source: 'crm_panel',
        entityType: 'crm_lead',
        entityId: state.phone,
        conversationPhone: state.phone,
        actorId: req.user?.id,
        payload: {
          changedFields: Object.keys(patch),
          stage: state.stage,
          dealValue: state.dealValue ?? null,
        },
      });
    } catch (err: any) {
      console.warn(`⚠️ [Auditoria] Falha ao registrar atualização de CRM (tenant=${tenantId}, phone=${state.phone}):`, err?.message || err);
    }

    res.json({ leadState: state });
  }));

  router.delete('/api/crm/leads/:phone', authenticateToken, asyncHandler(async (req: AuthenticatedRequest, res) => {
    await deleteCrmLeadState(tenantOf(req), req.params.phone);
    res.json({ success: true });
  }));

  return router;
}
