import { Router, type RequestHandler } from 'express';
import { asyncHandler } from '../middleware/asyncHandler';
import type { AuthenticatedRequest } from '../middleware/auth';
import { requireRole, resolveTenantId } from '../middleware/rbac';
import { isAgendaModuleEnabledForCurrentTenant } from '../services/agendaModuleAccess';
import { isAtendimentoTodayEnabled, readAtendimentoToday } from '../services/atendimentoToday';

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
  return router;
}
