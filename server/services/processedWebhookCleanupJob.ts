import { getPlatformDb } from './db';
import { startPeriodicJob } from './periodicJob';

const RETENTION_DAYS = 30;
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export async function cleanupProcessedWebhookMessages(): Promise<number> {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const { data, error } = await getPlatformDb()
    .from('processed_webhook_messages')
    .delete()
    .lt('created_at', cutoff)
    .select('message_id');
  if (error) throw error;
  const budgetCutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const { error: budgetError } = await getPlatformDb()
    .from('ai_daily_spend_reservations')
    .delete()
    .lt('created_at', budgetCutoff);
  if (budgetError) throw budgetError;
  return data?.length || 0;
}

export function startProcessedWebhookCleanupJob(): void {
  startPeriodicJob(
    'processed-webhook-cleanup',
    CLEANUP_INTERVAL_MS,
    async () => {
      const deleted = await cleanupProcessedWebhookMessages();
      if (deleted) console.log(`🧹 [Idempotência] removidos ${deleted} marcadores com mais de ${RETENTION_DAYS} dias.`);
    },
    (error) => console.warn('⚠️ [Idempotência] falha na limpeza de marcadores antigos:', error instanceof Error ? error.message : String(error)),
  );
}
