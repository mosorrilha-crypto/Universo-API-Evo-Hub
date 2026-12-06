import { Router, type RequestHandler } from 'express';
import { asyncHandler } from '../middleware/asyncHandler';
import type { AuthenticatedRequest } from '../middleware/auth';
import { requireRole, resolveTenantId } from '../middleware/rbac';
import { isAgendaModuleEnabledForCurrentTenant } from '../services/agendaModuleAccess';
import {
  isAtendimentoAnchor, isAtendimentoConversationId, isAtendimentoTodayEnabled,
  parseAtendimentoOlderCursor, readAtendimentoOlderPending, readAtendimentoToday, resolveAtendimentoPending,
} from '../services/atendimentoToday';

export function createAtendimentoTodayRouter({ authenticateToken }: { authenticateToken: RequestHandler }): Router {
  const router = Router();
  router.get('/api/atendimento/today', authenticateToken, requireRole('operator'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const tenantId = resolveTenantId(req);
    if (!isAtendimentoTodayEnabled(tenantId)) return res.status(404).json({ error: 'Hoje não está disponível nesta empresa.' });
    try {
      const agendaRole = req.user?.role === 'manager' || req.user?.role === 'admin' || req.user?.role === 'saas_admin';
      const bookingsAvailable = agendaRole && await isAgendaModuleEnabledForCurrentTenant();
      res.json(await readAtendimentoToday(tenantId, bookingsAvailable));
    } catch {
      res.status(503).json({ error: 'Não foi possível consultar Hoje. Tente novamente.' });
    }
  }));
  router.get('/api/atendimento/today/older', authenticateToken, requireRole('operator'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const tenantId = resolveTenantId(req);
    if (!isAtendimentoTodayEnabled(tenantId)) return res.status(404).json({ error: 'Hoje não está disponível nesta empresa.' });
    const cursor = parseAtendimentoOlderCursor(req.query.cursor);
    if (cursor === undefined) return res.status(400).json({ error: 'Página de pendências inválida.' });
    try {
      res.json(await readAtendimentoOlderPending(tenantId, cursor));
    } catch {
      res.status(503).json({ error: 'Não foi possível consultar pendências antigas. Tente novamente.' });
    }
  }));

  router.post('/api/atendimento/today/resolve', authenticateToken, requireRole('operator'), asyncHandler(async (req: AuthenticatedRequest, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const tenantId = resolveTenantId(req);
    if (!isAtendimentoTodayEnabled(tenantId)) return res.status(404).json({ error: 'Hoje não está disponível nesta empresa.' });
    if (!req.is('application/json')) return res.status(415).json({ error: 'Envie a pendência em JSON.' });
    const { conversationId, anchorMessageId } = req.body ?? {};
    if (!isAtendimentoConversationId(conversationId) || !isAtendimentoAnchor(anchorMessageId)) {
      return res.status(400).json({ error: 'Pendência inválida.' });
    }
    try {
      if (!(await resolveAtendimentoPending(tenantId, conversationId, anchorMessageId))) {
        return res.status(409).json({ error: 'A pendência mudou. Atualize o Hoje antes de continuar.' });
      }
      res.json({ resolved: true });
    } catch {
      res.status(503).json({ error: 'Não foi possível resolver a pendência. Tente novamente.' });
    }
  }));
  return router;
}
