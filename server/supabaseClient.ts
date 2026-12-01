import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import jwt from 'jsonwebtoken';
import type { ServerConfig } from './config';
import type { TenantDbContext } from './services/tenantDbContext';

const postgrestOperation = new AsyncLocalStorage<{ id: string; route: () => string }>();
const maximumSampleBytes = 2 * 1024 * 1024;

export function trackSampledPostgrestOperation(route: () => string, next: () => void): void {
  if (process.env.SUPABASE_EGRESS_DIAGNOSTICS !== 'true' || Math.random() >= 0.01) {
    next();
    return;
  }
  postgrestOperation.run({ id: randomUUID(), route }, next);
}

async function recordSample(response: Response, operation: { id: string; route: () => string }, resource: string, method: string, start: number) {
  const reader = response.body?.getReader();
  let decodedBytes = 0;
  let truncated = false;
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      decodedBytes += value.byteLength;
      if (decodedBytes >= maximumSampleBytes) {
        truncated = true;
        void reader.cancel().catch(() => {});
        break;
      }
    }
  }
  console.info(JSON.stringify({
    event: 'postgrest_egress_sample',
    operationId: operation.id,
    route: operation.route(),
    resource,
    method,
    status: response.status,
    decodedBytes,
    truncated,
    durationMs: Date.now() - start,
  }));
}

const samplePostgrest: typeof fetch = async (input, init) => {
  const operation = postgrestOperation.getStore();
  if (!operation) return fetch(input, init);
  const path = new URL(input instanceof Request ? input.url : input.toString()).pathname;
  const resource = /^\/rest\/v1\/(?:rpc\/)?([a-z][a-z0-9_]{0,63})$/i.exec(path)?.[1];
  if (!resource) return fetch(input, init);
  const start = Date.now();
  const response = await fetch(input, init);
  if (!response.bodyUsed) {
    const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
    void recordSample(response.clone(), operation, resource, method, start).catch(() => {});
  }
  return response;
};

const RUNTIME_TOKEN_TTL_SECONDS = 5 * 60;

/**
 * Cliente de plataforma. A chave usada aqui possui privilégios administrativos
 * e pode ignorar RLS; portanto, só é apropriada para operações explicitamente
 * cross-tenant, resolução de canais e manutenção.
 */
export function createSupabaseClientFromConfig(config: ServerConfig): SupabaseClient | null {
  const { supabaseUrl, supabaseKey } = config;

  if (supabaseUrl && supabaseKey && /^https?:\/\//i.test(supabaseUrl.trim())) {
    try {
      return createClient(supabaseUrl.trim(), supabaseKey.trim(), {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        global: { fetch: samplePostgrest },
      });
    } catch (err) {
      console.warn('⚠️ Falha ao inicializar cliente Supabase de plataforma:', err);
      return null;
    }
  }

  console.warn('⚠️ AVISO: SUPABASE_URL ou SUPABASE_KEY não configurados ou inválidos nas variáveis de ambiente. Toda rota que depender do banco vai falhar até isso ser configurado.');
  return null;
}

/**
 * Emite um JWT curto destinado exclusivamente ao PostgREST. O token não é
 * exposto ao navegador: ele carrega o tenant já validado pelo backend e faz
 * com que as policies consultem `auth.jwt()->>'tenant_id'` em vez de confiar
 * em filtros opcionais da aplicação.
 */
export function createTenantRuntimeAccessToken(config: ServerConfig, context: TenantDbContext): string {
  if (!config.supabaseJwtSecret) {
    throw new Error('SUPABASE_JWT_SECRET ausente — não é possível abrir contexto RLS de tenant.');
  }
  if (!context.tenantId) {
    throw new Error('tenantId ausente — JWT de runtime recusado.');
  }

  return jwt.sign(
    {
      aud: 'authenticated',
      role: 'authenticated',
      tenant_id: context.tenantId,
      app_role: context.role || 'system',
      source: context.source,
    },
    config.supabaseJwtSecret,
    {
      algorithm: 'HS256',
      subject: context.actorId || `tenant-runtime:${context.tenantId}`,
      expiresIn: RUNTIME_TOKEN_TTL_SECONDS,
    }
  );
}

/**
 * Cliente restrito para uma única execução tenant-scoped. A chave pública
 * identifica o projeto; o Bearer JWT contém o tenant validado e é avaliado
 * pelo PostgREST/RLS. Nunca substitua a chave pública por SUPABASE_KEY aqui.
 */
export function createTenantScopedSupabaseClient(config: ServerConfig, context: TenantDbContext): SupabaseClient {
  if (!config.supabaseUrl || !config.supabasePublishableKey) {
    throw new Error('SUPABASE_URL ou SUPABASE_PUBLISHABLE_KEY ausente — cliente RLS indisponível.');
  }

  const accessToken = createTenantRuntimeAccessToken(config, context);
  return createClient(config.supabaseUrl.trim(), config.supabasePublishableKey.trim(), {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: samplePostgrest,
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  });
}
