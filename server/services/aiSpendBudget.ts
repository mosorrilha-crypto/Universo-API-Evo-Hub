import { getPlatformDb } from './db';
import { getTenantDbContext } from './tenantDbContext';
import { estimateUsageCostUSD } from './modelPricing';

export class AiDailyBudgetExceededError extends Error {
  constructor() {
    super('Teto diário de uso de IA atingido para este tenant.');
    this.name = 'AiDailyBudgetExceededError';
  }
}

export interface AiSpendReservation {
  id: string;
  estimatedUSD: number;
}

export async function reserveAiSpend(estimatedUSD: number, dailyLimitUSD?: number): Promise<AiSpendReservation | null> {
  if (!dailyLimitUSD) return null;
  const tenantId = getTenantDbContext()?.tenantId;
  if (!tenantId) throw new Error('Não há tenant autenticado para aplicar o teto diário de IA.');
  const amount = Math.max(0.000001, estimatedUSD);
  const { data, error } = await getPlatformDb().rpc('reserve_ai_daily_spend', {
    p_tenant_id: tenantId,
    p_daily_limit_usd: dailyLimitUSD,
    p_estimated_usd: amount,
  });
  if (error) throw new Error(`Não foi possível validar o teto diário de IA: ${error.message}`);
  if (!data) throw new AiDailyBudgetExceededError();
  return { id: String(data), estimatedUSD: amount };
}

export async function settleAiSpend(reservation: AiSpendReservation | null, actualUSD?: number): Promise<void> {
  if (!reservation) return;
  const amount = Number.isFinite(actualUSD) && actualUSD! >= 0 ? actualUSD! : reservation.estimatedUSD;
  const { error } = await getPlatformDb().rpc('settle_ai_daily_spend', {
    p_reservation_id: reservation.id,
    p_actual_usd: amount,
  });
  if (error) console.warn('⚠️ [Teto de IA] Falha ao fechar reserva de uso:', error.message);
}

export async function releaseAiSpend(reservation: AiSpendReservation | null): Promise<void> {
  if (!reservation) return;
  const { error } = await getPlatformDb().rpc('release_ai_daily_spend', { p_reservation_id: reservation.id });
  if (error) console.warn('⚠️ [Teto de IA] Falha ao liberar reserva de uso:', error.message);
}

export function estimateGeminiCallCost(request: any): number {
  const model = typeof request?.model === 'string' && ['gemini-3.6-flash', 'gemini-3.5-flash-lite'].includes(request.model)
    ? request.model
    : 'gemini-3.6-flash';
  let serialized = '';
  try { serialized = JSON.stringify(request?.contents ?? ''); } catch { serialized = String(request?.contents ?? ''); }
  const promptTokens = Math.max(1, Math.ceil(serialized.length / 4));
  const outputTokens = Math.max(256, Number(request?.config?.maxOutputTokens) || 2048);
  return estimateUsageCostUSD('gemini', promptTokens, outputTokens, 0, new Date().toISOString(), model);
}

export function actualGeminiCallCost(request: any, response: any): number | undefined {
  const usage = response?.usageMetadata;
  if (!usage) return undefined;
  const model = typeof request?.model === 'string' && ['gemini-3.6-flash', 'gemini-3.5-flash-lite'].includes(request.model)
    ? request.model
    : 'gemini-3.6-flash';
  const input = Number(usage.promptTokenCount) || 0;
  const output = (Number(usage.candidatesTokenCount) || 0) + (Number(usage.thoughtsTokenCount) || 0);
  const cached = Number(usage.cachedContentTokenCount) || 0;
  return estimateUsageCostUSD('gemini', input, output, cached, new Date().toISOString(), model);
}
