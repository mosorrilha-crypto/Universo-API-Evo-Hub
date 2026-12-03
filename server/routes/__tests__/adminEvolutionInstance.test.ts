/**
 * Epic 4.6 (Porta A — Evolution API, QR Code): provisionamento de instância
 * nova pro tenant (POST) e renovação do QR Code (GET), sem exigir Business
 * Manager verificado pela Meta. A resposta real da Evolution API varia por
 * versão do servidor — os testes cobrem o "melhor esforço" de extrair
 * hash/QR de formatos conhecidos, e que a credencial sempre é persistida por
 * tenant (não mais uma instância global única).
 */
import express from 'express';
import type { Server } from 'http';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAdminRouter } from '../admin';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

const TENANT_ID = 'tenant-evo-1';
const EVOLUTION_API_URL = 'https://evolution.example.com';
const EVOLUTION_API_KEY = 'admin-global-key';
const PUBLIC_BASE_URL = 'https://universo.example.com';

let server: Server;
let baseUrl: string;
let supabase: ReturnType<typeof createFakeSupabase>;
const realFetch = global.fetch;

function fakeAuthenticateToken(req: any, _res: any, next: any) {
  req.user = { id: 'op-admin', tenantId: TENANT_ID, role: 'saas_admin' };
  next();
}

function startServer(
  deps: { evolutionApiUrl?: string; evolutionApiKey?: string } = { evolutionApiUrl: EVOLUTION_API_URL, evolutionApiKey: EVOLUTION_API_KEY },
  authenticateToken: any = fakeAuthenticateToken
) {
  const app = express();
  app.use(express.json());
  app.use(
    createAdminRouter({
      authenticateToken,
      supabase: supabase as any, jwtSecret: 'test-secret', isProduction: false,
      publicBaseUrl: PUBLIC_BASE_URL,
      ...deps,
    })
  );
  return new Promise<{ server: Server; baseUrl: string }>((resolve) => {
    const s = app.listen(0, () => {
      const address = s.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      resolve({ server: s, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

beforeEach(() => {
  supabase = createFakeSupabase({
    tenants: [{ id: TENANT_ID, slug: 'cliente-novo', name: 'Cliente Novo' }],
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  global.fetch = realFetch;
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('POST /api/admin/tenants/:id/evolution-instance', () => {
  it('cria a instância na Evolution API, persiste a credencial por tenant e configura o webhook de volta pro Universo', async () => {
    let webhookCall: { url: string; body: any } | undefined;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        return {
          ok: true,
          json: async () => ({ hash: { apikey: 'instance-specific-key' }, qrcode: { base64: 'data:image/png;base64,ABC123' } }),
        } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) {
        webhookCall = { url: urlStr, body: JSON.parse(options.body) };
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;

    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.qrCodeBase64).toBe('data:image/png;base64,ABC123');
    expect(data.instanceName).toMatch(/^cliente-novo-/);
    expect(data.warning).toBeUndefined();

    const rows = supabase.__tables.tenant_evolution_credentials;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenant_id: TENANT_ID, api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' });

    expect(webhookCall?.url).toBe(`${EVOLUTION_API_URL}/webhook/set/${data.instanceName}`);
    expect(webhookCall?.body).toEqual({
      webhook: { enabled: true, url: `${PUBLIC_BASE_URL}/api/webhooks/evolution`, events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE'] },
    });
  });

  it('bug real (12/08/2026): instância criada mas webhook não configurado — devolve warning em vez de deixar a instância muda pra sempre', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        return { ok: true, json: async () => ({ hash: { apikey: 'instance-specific-key' }, qrcode: { base64: 'data:image/png;base64,ABC123' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;

    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.qrCodeBase64).toBe('data:image/png;base64,ABC123');
    expect(data.warning).toMatch(/webhook/i);

    // A instância e a credencial continuam salvas mesmo com o webhook falho
    // — reabrir o QR Code (rota GET .../qrcode) tenta configurar de novo.
    expect(supabase.__tables.tenant_evolution_credentials).toHaveLength(1);
  });

  it('devolve 404 pra tenant inexistente', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => (String(url).startsWith(baseUrl) ? realFetch(url, options) : { ok: true, json: async () => ({}) })) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/nao-existe/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(404);
  });

  it('devolve 502 e não persiste nada quando a Evolution API recusa a criação', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => {
      if (String(url).startsWith(baseUrl)) return realFetch(url, options);
      return { ok: false, status: 500, json: async () => ({ error: 'instance limit reached' }) } as any;
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(502);
    expect(supabase.__tables.tenant_evolution_credentials || []).toHaveLength(0);
  });

  it('503 quando o servidor não tem EVOLUTION_API_URL/KEY configurados', async () => {
    ({ server, baseUrl } = await startServer({}));
    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(503);
  });

  it('bug real (12/08/2026): tenant que já tem instância — reusa em vez de tentar criar outra e quebrar com "duplicate key"', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    let createCalled = false;
    let webhookCall: { url: string; body: any } | undefined;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        createCalled = true;
        return { ok: true, json: async () => ({ hash: { apikey: 'outra-key' }, qrcode: { base64: 'NAO-DEVERIA-CRIAR' } }) } as any;
      }
      if (urlStr === `${EVOLUTION_API_URL}/instance/connect/cliente-novo-abc123`) {
        return { ok: true, json: async () => ({ base64: 'data:image/png;base64,QR-REUSADO' }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) {
        webhookCall = { url: urlStr, body: JSON.parse(options.body) };
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.instanceName).toBe('cliente-novo-abc123');
    expect(data.qrCodeBase64).toBe('data:image/png;base64,QR-REUSADO');
    expect(createCalled).toBe(false);
    expect(webhookCall?.url).toBe(`${EVOLUTION_API_URL}/webhook/set/cliente-novo-abc123`);

    // Continua uma credencial só — nenhuma segunda instância/linha criada.
    expect(supabase.__tables.tenant_evolution_credentials).toHaveLength(1);
  });

  it('incidente real (15/08/2026, Clic Piscinas): credencial aponta pra instância que já não existe (404 no connect) — se autocura criando uma nova em vez de devolver 502 pra sempre', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-morta' },
    ];
    let createdInstanceName: string | undefined;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/connect/45dbb383-dgshl7`) {
        return { ok: false, status: 404, json: async () => ({ status: 404, error: 'Not Found', response: { message: ['The "45dbb383-dgshl7" instance does not exist'] } }) } as any;
      }
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        const body = JSON.parse(options.body);
        expect(body.instanceName).toMatch(/^45dbb383-dgshl7-[a-z0-9]+$/);
        createdInstanceName = body.instanceName;
        return { ok: true, json: async () => ({ hash: { apikey: 'key-nova' }, qrcode: { base64: 'data:image/png;base64,AUTOCURA' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) return { ok: true, json: async () => ({}) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.instanceName).toBe(createdInstanceName);
    expect(data.qrCodeBase64).toBe('data:image/png;base64,AUTOCURA');

    const rows = supabase.__tables.tenant_evolution_credentials;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenant_id: TENANT_ID, instance_name: createdInstanceName, api_key: 'key-nova' });
  });

  it('falha que NÃO é 404 no connect continua devolvendo 502 normalmente (não tenta se autocurar à toa)', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    let createCalled = false;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/connect/cliente-novo-abc123`) {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as any;
      }
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        createCalled = true;
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(502);
    expect(createCalled).toBe(false);
  });
});

describe('GET /api/admin/tenants/:id/evolution-instance/qrcode', () => {
  it('busca um QR Code novo pra instância já criada e reafirma o webhook', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    let webhookCall: { url: string; body: any } | undefined;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/connect/cliente-novo-abc123`) {
        return { ok: true, json: async () => ({ base64: 'data:image/png;base64,NOVOQR' }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) {
        webhookCall = { url: urlStr, body: JSON.parse(options.body) };
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/qrcode`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.qrCodeBase64).toBe('data:image/png;base64,NOVOQR');
    expect(data.warning).toBeUndefined();
    expect(webhookCall?.url).toBe(`${EVOLUTION_API_URL}/webhook/set/cliente-novo-abc123`);
    expect(webhookCall?.body).toEqual({
      webhook: { enabled: true, url: `${PUBLIC_BASE_URL}/api/webhooks/evolution`, events: ['MESSAGES_UPSERT', 'MESSAGES_UPDATE'] },
    });
  });

  it('bug real (12/08/2026): reabrir o QR de uma instância criada ANTES da correção também conserta o webhook dela', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/connect/cliente-novo-abc123`) {
        return { ok: true, json: async () => ({ base64: 'data:image/png;base64,NOVOQR' }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) {
        return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/qrcode`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.qrCodeBase64).toBe('data:image/png;base64,NOVOQR');
    expect(data.warning).toMatch(/webhook/i);
  });

  it('incidente real (15/08/2026, Clic Piscinas): 404 no connect também se autocura aqui, não só na rota POST', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-morta' },
    ];
    let createdInstanceName: string | undefined;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/connect/45dbb383-dgshl7`) {
        return { ok: false, status: 404, json: async () => ({ response: { message: ['The "45dbb383-dgshl7" instance does not exist'] } }) } as any;
      }
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        createdInstanceName = JSON.parse(options.body).instanceName;
        return { ok: true, json: async () => ({ hash: { apikey: 'key-nova' }, qrcode: { base64: 'data:image/png;base64,AUTOCURA2' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) return { ok: true, json: async () => ({}) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/qrcode`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.instanceName).toBe(createdInstanceName);
    expect(data.qrCodeBase64).toBe('data:image/png;base64,AUTOCURA2');
    expect(supabase.__tables.tenant_evolution_credentials[0].instance_name).toBe(createdInstanceName);
  });

  it('sem EVOLUTION_API_URL/KEY globais configurados, 404 no connect não tenta se autocurar — só devolve o erro original', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-morta' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/connect/45dbb383-dgshl7`) {
        return { ok: false, status: 404, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer({}));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/qrcode`);
    expect(res.status).toBe(502);
  });

  it('404 quando o tenant ainda não tem instância criada', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => (String(url).startsWith(baseUrl) ? realFetch(url, options) : { ok: true, json: async () => ({}) })) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/qrcode`);
    expect(res.status).toBe(404);
  });
});

describe('POST /api/admin/tenants/:id/evolution-instance/recreate', () => {
  it('achado real (15/08/2026, Clic Piscinas): apaga a instância antiga e recria com um NOME NOVO — a Evolution API recusa reusar o nome antigo (HTTP 403 "already in use") mesmo já apagado', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-antiga' },
    ];
    const calls: string[] = [];
    let createdInstanceName: string | undefined;
    let webhookCall: { url: string; body: any } | undefined;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      calls.push(`${options?.method || 'GET'} ${urlStr}`);
      if (urlStr === `${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`) {
        return { ok: true, json: async () => ({}) } as any;
      }
      if (urlStr === `${EVOLUTION_API_URL}/instance/delete/45dbb383-dgshl7`) {
        return { ok: true, json: async () => ({}) } as any;
      }
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        const body = JSON.parse(options.body);
        // Nome novo, derivado do antigo, mas NUNCA igual ao antigo — reusar
        // o mesmo nome é exatamente o bug real que isso corrige.
        expect(body.instanceName).toMatch(/^45dbb383-dgshl7-[a-z0-9]+$/);
        expect(body.instanceName).not.toBe('45dbb383-dgshl7');
        createdInstanceName = body.instanceName;
        return { ok: true, json: async () => ({ hash: { apikey: 'key-nova' }, qrcode: { base64: 'data:image/png;base64,QRNOVO' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) {
        webhookCall = { url: urlStr, body: JSON.parse(options.body) };
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/recreate`, { method: 'POST' });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.instanceName).toBe(createdInstanceName);
    expect(data.qrCodeBase64).toBe('data:image/png;base64,QRNOVO');
    expect(data.warning).toBeUndefined();

    expect(calls).toEqual([
      `DELETE ${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`,
      `DELETE ${EVOLUTION_API_URL}/instance/delete/45dbb383-dgshl7`,
      `POST ${EVOLUTION_API_URL}/instance/create`,
      `POST ${EVOLUTION_API_URL}/webhook/set/${createdInstanceName}`,
    ]);
    expect(webhookCall?.url).toBe(`${EVOLUTION_API_URL}/webhook/set/${createdInstanceName}`);

    // instance_name E api_key atualizados pros da instância nova.
    const rows = supabase.__tables.tenant_evolution_credentials;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenant_id: TENANT_ID, instance_name: createdInstanceName, api_key: 'key-nova' });
  });

  it('segue pro recreate mesmo se a instância já não existir mais do lado da Evolution API (delete 404)', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-antiga' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`) return { ok: false, status: 404, json: async () => ({}) } as any;
      if (urlStr === `${EVOLUTION_API_URL}/instance/delete/45dbb383-dgshl7`) return { ok: false, status: 404, json: async () => ({}) } as any;
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        return { ok: true, json: async () => ({ hash: { apikey: 'key-nova' }, qrcode: { base64: 'data:image/png;base64,QRNOVO' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) return { ok: true, json: async () => ({}) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/recreate`, { method: 'POST' });
    expect(res.status).toBe(200);
  });

  it('devolve 502 e NÃO recria quando apagar a instância falha de verdade (não é só 404)', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-antiga' },
    ];
    let createCalled = false;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`) return { ok: true, json: async () => ({}) } as any;
      if (urlStr === `${EVOLUTION_API_URL}/instance/delete/45dbb383-dgshl7`) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as any;
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        createCalled = true;
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/recreate`, { method: 'POST' });
    expect(res.status).toBe(502);
    expect(createCalled).toBe(false);
    // Credencial antiga intacta — nada foi trocado já que a recriação não avançou.
    expect(supabase.__tables.tenant_evolution_credentials[0].api_key).toBe('key-antiga');
  });

  it('404 quando o tenant ainda não tem instância criada', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => (String(url).startsWith(baseUrl) ? realFetch(url, options) : { ok: true, json: async () => ({}) })) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/recreate`, { method: 'POST' });
    expect(res.status).toBe(404);
  });
});

// TASK-0397 (pedido direto: "tem que ter esse botão se um tenant quiser
// desconectar") — só desloga a sessão (logout), sem apagar/recriar a
// instância, diferente de /recreate acima.
describe('POST /api/admin/tenants/:id/evolution-instance/disconnect', () => {
  it('desloga a instância com sucesso e não mexe no registro da credencial', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-atual' },
    ];
    const calls: string[] = [];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      calls.push(`${options?.method || 'GET'} ${urlStr}`);
      if (urlStr === `${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`) {
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/disconnect`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
    expect(calls).toEqual([`DELETE ${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`]);

    // Credencial/instância continuam registradas — só a sessão foi encerrada.
    const rows = supabase.__tables.tenant_evolution_credentials;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7' });
  });

  it('trata logout 404 (instância já deslogada/inexistente do lado da Evolution API) como sucesso', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-atual' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`) return { ok: false, status: 404, json: async () => ({}) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/disconnect`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true });
  });

  it('502 quando o logout falha de verdade (não é só 404)', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: '45dbb383-dgshl7', api_url: EVOLUTION_API_URL, api_key: 'key-atual' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/logout/45dbb383-dgshl7`) return { ok: false, status: 500, json: async () => ({ error: 'boom' }) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/disconnect`, { method: 'POST' });
    expect(res.status).toBe(502);
  });

  it('404 quando o tenant ainda não tem instância Evolution criada', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => (String(url).startsWith(baseUrl) ? realFetch(url, options) : { ok: true, json: async () => ({}) })) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/disconnect`, { method: 'POST' });
    expect(res.status).toBe(404);
  });

  it('403 pra operator/manager — só admin+ consegue desconectar', async () => {
    function fakeAuthenticateTokenAsOperator(req: any, _res: any, next: any) {
      req.user = { id: 'op-comum', tenantId: TENANT_ID, role: 'operator' };
      next();
    }
    global.fetch = vi.fn(async (url: any, options?: any) => (String(url).startsWith(baseUrl) ? realFetch(url, options) : { ok: true, json: async () => ({}) })) as any;
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsOperator));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/disconnect`, { method: 'POST' });
    expect(res.status).toBe(403);
  });
});

describe('GET /api/admin/tenants/:id/evolution-instance/status', () => {
  it('devolve connected=true quando o estado da instância é "open"', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      if (String(url).startsWith(baseUrl)) return realFetch(url, options);
      expect(String(url)).toBe(`${EVOLUTION_API_URL}/instance/connectionState/cliente-novo-abc123`);
      return { ok: true, json: async () => ({ instance: { instanceName: 'cliente-novo-abc123', state: 'open' } }) } as any;
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/status`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ state: 'open', connected: true });
  });

  it('devolve connected=false enquanto o estado ainda é "connecting"', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      if (String(url).startsWith(baseUrl)) return realFetch(url, options);
      return { ok: true, json: async () => ({ state: 'connecting' }) } as any;
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/status`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toMatchObject({ state: 'connecting', connected: false });
  });

  it('404 quando o tenant ainda não tem instância criada', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => (String(url).startsWith(baseUrl) ? realFetch(url, options) : { ok: true, json: async () => ({}) })) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/status`);
    expect(res.status).toBe(404);
  });
});

// Pedido real (15/08/2026, incidente Clic Piscinas): admin comum (não
// saas_admin) do próprio tenant também precisa conseguir reconectar via QR
// Code, sem depender de alguém com saas_admin. As três rotas acima passaram
// de requireRole('saas_admin') pra requireRole('admin') + resolveEvolutionTenantId,
// que ignora o :id da URL pra quem não é saas_admin e sempre usa o tenantId
// do JWT — os testes abaixo provam que um admin não consegue usar essa rota
// pra mexer na conexão de OUTRO tenant só trocando o :id na URL.
describe('escopo por tenant pra admin comum (não saas_admin)', () => {
  const OTHER_TENANT_ID = 'tenant-de-outra-empresa';

  function fakeAuthenticateTokenAsAdmin(req: any, _res: any, next: any) {
    req.user = { id: 'op-admin-comum', tenantId: TENANT_ID, role: 'admin' };
    next();
  }

  it('POST .../evolution-instance com :id de OUTRO tenant na URL ainda assim cria a instância no tenant do próprio JWT', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        return { ok: true, json: async () => ({ hash: { apikey: 'instance-specific-key' }, qrcode: { base64: 'data:image/png;base64,ABC123' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) {
        return { ok: true, json: async () => ({}) } as any;
      }
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${OTHER_TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(201);

    const rows = supabase.__tables.tenant_evolution_credentials;
    expect(rows).toHaveLength(1);
    expect(rows[0].tenant_id).toBe(TENANT_ID);
    expect(rows[0].tenant_id).not.toBe(OTHER_TENANT_ID);
  });

  it('GET .../evolution-instance/status com :id de OUTRO tenant na URL consulta o tenant do próprio JWT, não o da URL', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'minha-instancia', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
      { tenant_id: OTHER_TENANT_ID, instance_name: 'instancia-de-outra-empresa', api_url: EVOLUTION_API_URL, api_key: 'outra-key' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      if (String(url).startsWith(baseUrl)) return realFetch(url, options);
      expect(String(url)).toBe(`${EVOLUTION_API_URL}/instance/connectionState/minha-instancia`);
      return { ok: true, json: async () => ({ instance: { state: 'open' } }) } as any;
    }) as any;
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${OTHER_TENANT_ID}/evolution-instance/status`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.instanceName).toBe('minha-instancia');
  });

  it('403 pra operator/manager — só admin+ consegue reconectar', async () => {
    function fakeAuthenticateTokenAsOperator(req: any, _res: any, next: any) {
      req.user = { id: 'op-comum', tenantId: TENANT_ID, role: 'operator' };
      next();
    }
    global.fetch = vi.fn(async (url: any, options?: any) => (String(url).startsWith(baseUrl) ? realFetch(url, options) : { ok: true, json: async () => ({}) })) as any;
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsOperator));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(403);
  });

  it('POST .../evolution-instance/disconnect com :id de OUTRO tenant na URL ainda assim desconecta o tenant do próprio JWT', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'minha-instancia', api_url: EVOLUTION_API_URL, api_key: 'minha-key' },
      { tenant_id: OTHER_TENANT_ID, instance_name: 'instancia-de-outra-empresa', api_url: EVOLUTION_API_URL, api_key: 'outra-key' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      expect(urlStr).toBe(`${EVOLUTION_API_URL}/instance/logout/minha-instancia`);
      return { ok: true, json: async () => ({}) } as any;
    }) as any;
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${OTHER_TENANT_ID}/evolution-instance/disconnect`, { method: 'POST' });
    expect(res.status).toBe(200);
  });
});

// TASK-0371 (pedido direto, print real do painel SaaS Admin: tenant "Dr.
// Daniel" com "Sem conexão" — só saas_admin conseguia iniciar a primeira
// conexão via QR, apesar de POST .../evolution-instance já aceitar admin
// comum). Esse endpoint decide se o botão self-service aparece pro admin.
describe('GET /api/admin/tenants/:id/evolution-instance/available', () => {
  function fakeAuthenticateTokenAsAdmin(req: any, _res: any, next: any) {
    req.user = { id: 'op-admin-comum', tenantId: TENANT_ID, role: 'admin' };
    next();
  }

  it('true (já conectado) quando o tenant já tem credencial Evolution', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'minha-instancia', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/available`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: true, alreadyConnected: true });
  });

  it('true (primeira conexão) quando o tenant não tem NENHUMA credencial própria e o servidor tem EVOLUTION_API_URL/KEY', async () => {
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/available`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: true, alreadyConnected: false });
  });

  it('false quando o tenant já tem credencial Meta própria configurada (canal escolhido deliberadamente)', async () => {
    supabase.__tables.tenant_meta_credentials = [{ tenant_id: TENANT_ID, phone_number_id: 'pn-real-123' }];
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/available`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false, alreadyConnected: false });
  });

  it('false quando o servidor não tem EVOLUTION_API_URL/KEY configurados, mesmo sem credencial Meta', async () => {
    ({ server, baseUrl } = await startServer({}, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/available`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ available: false, alreadyConnected: false });
  });

  it('ignora o :id da URL pra admin comum — sempre resolve pelo tenantId do JWT', async () => {
    const OTHER_TENANT_ID = 'tenant-de-outra-empresa';
    supabase.__tables.tenant_meta_credentials = [{ tenant_id: OTHER_TENANT_ID, phone_number_id: 'pn-de-outra-empresa' }];
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsAdmin));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${OTHER_TENANT_ID}/evolution-instance/available`);
    expect(res.status).toBe(200);
    // Não bate na credencial Meta de OTHER_TENANT_ID — resolve pro tenant do JWT (TENANT_ID), sem credencial nenhuma.
    expect(await res.json()).toEqual({ available: true, alreadyConnected: false });
  });

  it('403 pra operator/manager', async () => {
    function fakeAuthenticateTokenAsOperator(req: any, _res: any, next: any) {
      req.user = { id: 'op-comum', tenantId: TENANT_ID, role: 'operator' };
      next();
    }
    ({ server, baseUrl } = await startServer(undefined, fakeAuthenticateTokenAsOperator));

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/available`);
    expect(res.status).toBe(403);
  });
});

// TASK-0374 (pedido direto): pairing code como alternativa ao QR — WhatsApp
// > Aparelhos conectados > Conectar com número de telefone, sem escanear
// nada. A Evolution API devolve `pairingCode` em vez de (ou junto com)
// `qrcode.base64` quando um `number` é passado na criação/reconexão.
describe('pairing code (conectar por número, sem QR)', () => {
  it('POST .../evolution-instance repassa "number" no corpo do /instance/create e devolve o pairingCode recebido', async () => {
    let createBody: any;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        createBody = JSON.parse(options.body);
        return { ok: true, json: async () => ({ hash: { apikey: 'instance-specific-key' }, qrcode: { pairingCode: 'ABCD-1234' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) return { ok: true, json: async () => ({}) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number: '+55 (67) 9924-9351' }),
    });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.pairingCode).toBe('ABCD-1234');
    // Normalizado (só dígitos) antes de mandar pra Evolution API.
    expect(createBody.number).toBe('556799249351');
  });

  it('GET .../qrcode repassa "number" como query string pro /instance/connect e devolve o pairingCode', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    let connectUrl: URL | undefined;
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/instance/connect/cliente-novo-abc123`)) {
        connectUrl = new URL(urlStr);
        return { ok: true, json: async () => ({ pairingCode: 'WXYZ-5678' }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) return { ok: true, json: async () => ({}) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/qrcode?number=556799249351`);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.pairingCode).toBe('WXYZ-5678');
    expect(connectUrl?.searchParams.get('number')).toBe('556799249351');
  });

  it('sem "number", o comportamento de QR Code normal continua igual (sem pairingCode)', async () => {
    global.fetch = vi.fn(async (url: any, options?: any) => {
      const urlStr = String(url);
      if (urlStr.startsWith(baseUrl)) return realFetch(url, options);
      if (urlStr === `${EVOLUTION_API_URL}/instance/create`) {
        return { ok: true, json: async () => ({ hash: { apikey: 'instance-specific-key' }, qrcode: { base64: 'data:image/png;base64,ABC123' } }) } as any;
      }
      if (urlStr.startsWith(`${EVOLUTION_API_URL}/webhook/set/`)) return { ok: true, json: async () => ({}) } as any;
      throw new Error(`URL inesperada no teste: ${urlStr}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, { method: 'POST' });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.qrCodeBase64).toBe('data:image/png;base64,ABC123');
    expect(data.pairingCode).toBeUndefined();
  });

  it('400 quando "number" não é um número plausível (poucos dígitos)', async () => {
    ({ server, baseUrl } = await startServer());
    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ number: '123' }),
    });
    expect(res.status).toBe(400);
  });

  it('400 no GET .../qrcode quando "number" na query é inválido, sem chegar a chamar a Evolution API', async () => {
    supabase.__tables.tenant_evolution_credentials = [
      { tenant_id: TENANT_ID, instance_name: 'cliente-novo-abc123', api_url: EVOLUTION_API_URL, api_key: 'instance-specific-key' },
    ];
    global.fetch = vi.fn(async (url: any, options?: any) => {
      if (String(url).startsWith(baseUrl)) return realFetch(url, options);
      throw new Error(`não deveria chamar a Evolution API: ${url}`);
    }) as any;
    ({ server, baseUrl } = await startServer());

    const res = await fetch(`${baseUrl}/api/admin/tenants/${TENANT_ID}/evolution-instance/qrcode?number=abc`);
    expect(res.status).toBe(400);
  });
});
