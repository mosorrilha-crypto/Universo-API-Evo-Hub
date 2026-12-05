/**
 * [CRM] GET/PATCH/DELETE /api/crm/leads — conecta o OperatorCRM aos leads
 * reais. Achado real em produção: o painel de CRM era 100% mock/localStorage,
 * leads reais de conversas do WhatsApp nunca apareciam lá sozinhos.
 */
import express from 'express';
import type { Server } from 'http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCrmRouter } from '../crm';
import { initDb } from '../../services/db';
import { createFakeSupabase } from '../../services/__tests__/fakeSupabase';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';

let server: Server;
let baseUrl: string;
let supabase: ReturnType<typeof createFakeSupabase>;

function fakeAuthenticateToken(req: any, _res: any, next: any) {
  req.user = { id: 'op-1', tenantId: TENANT_A, role: 'admin' };
  next();
}

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use(createCrmRouter({ authenticateToken: fakeAuthenticateToken as any }));
  app.use((err: any, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(err);
    res.status(500).json({ error: err?.message || 'Erro interno do servidor.' });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => resolve());
  });
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  server.close();
});

const NOW = new Date().toISOString();

beforeEach(() => {
  supabase = createFakeSupabase({
    conversations: [
      // Conversa real sem nenhum estado de CRM ainda registrado.
      { id: 'conv-1', tenant_id: TENANT_A, phone: '595981111111', name: 'Clarice', updated_at: NOW, geo_restriction: null },
      // Conversa real com estado de CRM já registrado (operador já interagiu).
      { id: 'conv-2', tenant_id: TENANT_A, phone: '595982222222', name: 'Resquin', updated_at: NOW, geo_restriction: null },
    ],
    messages: [
      { id: 'msg-1', tenant_id: TENANT_A, conversation_id: 'conv-1', sender: 'lead', type: 'text', text: 'Oi', created_at: NOW, reply_to_message_id: null, forwarded_from_message_id: null, edited_at: null, reactions: null },
    ],
    crm_lead_state: [
      { id: 'crm-1', tenant_id: TENANT_A, phone: '595982222222', name: null, email: null, stage: 'proposta', deal_value: 500000, assigned_operator: 'Ana', notes: [], tasks: [], updated_at: NOW },
      // Lead cadastrado manualmente, ainda sem nenhuma conversa real.
      { id: 'crm-2', tenant_id: TENANT_A, phone: '595983333333', name: 'Cliente Manual', email: 'cliente@exemplo.com', stage: 'novo', deal_value: null, assigned_operator: null, notes: [], tasks: [], updated_at: NOW },
    ],
  });
  initDb(supabase);
});

describe('scoped CRM reads for connected workflows', () => {
  it('reads only the actual conversation pause state and isolates it by tenant', async () => {
    supabase.__tables.conversations[0].ai_blocked_at = NOW;
    supabase.__tables.conversations.push({ tenant_id: TENANT_B, phone: 'other', ai_blocked_at: NOW });
    const query = (phone: string) => fetch(`${baseUrl}/api/crm/leads/${phone}/ai-pause`, { headers: { 'X-Tenant-Id': TENANT_B } });
    expect(await (await query('595981111111')).json()).toEqual({ paused: true });
    expect(await (await query('595982222222')).json()).toEqual({ paused: false });
    expect((await query('595983333333')).status).toBe(404); // manual CRM lead without a conversation
    expect((await query('other')).status).toBe(404);
  });

  it('looks up one follow-up state and does not honor another tenant header', async () => {
    supabase.__tables.crm_lead_state.push({ id: 'crm-other', tenant_id: TENANT_B, phone: 'other', assigned_operator: 'Other', updated_at: NOW });
    const found = await fetch(`${baseUrl}/api/crm/leads/595982222222`, { headers: { 'X-Tenant-Id': TENANT_B } });
    expect(await found.json()).toEqual({ lead: { phone: '595982222222', assignedOperator: 'Ana', tasks: [], crmVersion: NOW } });
    const absent = await fetch(`${baseUrl}/api/crm/leads/other`, { headers: { 'X-Tenant-Id': TENANT_B } });
    expect(await absent.json()).toEqual({ lead: null });
  });

  it('returns distinct conversation and manual contacts, without notes or message history', async () => {
    supabase.__tables.conversations.push({ tenant_id: TENANT_B, phone: 'other', name: 'Other company', updated_at: NOW });
    const response = await fetch(`${baseUrl}/api/crm/contact-options`, { headers: { 'X-Tenant-Id': TENANT_B } });
    expect(await response.json()).toEqual({ contacts: [
      { phone: '595981111111', name: 'Clarice' },
      { phone: '595982222222', name: 'Resquin' },
      { phone: '595983333333', name: 'Cliente Manual' },
    ] });
  });
});

describe('GET /api/crm/leads', () => {
  it('conversa real sem estado de CRM aparece com estágio "novo" por padrão (sem gravar nada)', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads`);
    expect(res.status).toBe(200);
    const data = await res.json();
    const lead = data.leads.find((l: any) => l.phone === '595981111111');
    expect(lead).toBeTruthy();
    expect(lead.stage).toBe('novo');
    expect(lead.hasConversation).toBe(true);
    expect(lead.name).toBe('Clarice');
    // Nada foi gravado em crm_lead_state só por ter sido listado.
    expect(supabase.__tables.crm_lead_state).toHaveLength(2);
  });

  it('conversa real com estado de CRM já registrado usa o estágio/valor reais, nunca "novo"', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads`);
    const data = await res.json();
    const lead = data.leads.find((l: any) => l.phone === '595982222222');
    expect(lead.stage).toBe('proposta');
    expect(lead.dealValue).toBe(500000);
    expect(lead.assignedOperator).toBe('Ana');
    expect(lead.name).toBe('Resquin'); // nome da conversa real prevalece
  });

  it('lead cadastrado manualmente sem conversa real aparece com hasConversation:false', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads`);
    const data = await res.json();
    const lead = data.leads.find((l: any) => l.phone === '595983333333');
    expect(lead).toBeTruthy();
    expect(lead.hasConversation).toBe(false);
    expect(lead.name).toBe('Cliente Manual');
  });
});

describe('PATCH /api/crm/leads/:phone', () => {
  it('cria/atualiza o estado de CRM de verdade', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads/595981111111`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedUpdatedAt: null, stage: 'contato', dealValue: 200000 }),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.leadState.stage).toBe('contato');
    expect(data.leadState.dealValue).toBe(200000);

    const listRes = await fetch(`${baseUrl}/api/crm/leads`);
    const listData = await listRes.json();
    const lead = listData.leads.find((l: any) => l.phone === '595981111111');
    expect(lead.stage).toBe('contato');
  });
});

describe('PATCH /api/crm/leads/:phone — fechamento separado do Financeiro', () => {
  it('marcar um lead como "ganho" com valor negociado salva o fechamento sem criar cobrança', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads/595981111111`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedUpdatedAt: null, stage: 'ganho', dealValue: 300000 }),
    });
    expect(res.status).toBe(200);

    const rows = supabase.__tables.financial_transactions || [];
    expect(rows).toHaveLength(0);
    const state = (await res.json()).leadState;
    expect(state.stage).toBe('ganho');
    expect(state.dealValue).toBe(300000);
  });

  it('não gera cobrança quando o lead ainda não tem valor negociado', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads/595981111111`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedUpdatedAt: null, stage: 'ganho' }),
    });
    expect(res.status).toBe(200);
    const rows = (supabase as any).__tables.financial_transactions || [];
    expect(rows).toHaveLength(0);
  });

  it('mover pra qualquer outro estágio nunca gera cobrança automática', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads/595981111111`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expectedUpdatedAt: null, stage: 'negociacao', dealValue: 300000 }),
    });
    expect(res.status).toBe(200);
    const rows = (supabase as any).__tables.financial_transactions || [];
    expect(rows).toHaveLength(0);
  });
});

describe('CRM — fechamento, tarefas e valores independentes de cobranças', () => {
  it('preserva transações existentes e não gera outra cobrança em novas edições do ganho', async () => {
    const existing = { id: 'financeiro-existente', tenant_id: TENANT_A, amount: 50000, status: 'pendente' };
    supabase.__tables.financial_transactions = [existing];
    for (const patch of [{ stage: 'ganho', dealValue: 300000 }, { stage: 'ganho', dealValue: 400000, notes: [] }]) {
      const res = await fetch(`${baseUrl}/api/crm/leads/595981111111`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...patch, expectedUpdatedAt: supabase.__tables.crm_lead_state.find((row: any) => row.phone === '595981111111')?.updated_at ?? null }) });
      expect(res.status).toBe(200);
    }
    expect(supabase.__tables.financial_transactions).toEqual([existing]);
  });
  it('mantém o prazo ISO da tarefa ao salvar e listar novamente', async () => {
    const tasks = [{ id: 'retorno', title: 'Revisar proposta', dueDate: '2026-11-24T18:30:00.000Z', completed: false, assignedOperator: 'Ana' }];
    const res = await fetch(`${baseUrl}/api/crm/leads/595981111111`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedUpdatedAt: null, tasks }) });
    expect(res.status).toBe(200);
    const list = await (await fetch(`${baseUrl}/api/crm/leads`)).json();
    expect(list.leads.find((item: any) => item.phone === '595981111111').tasks).toEqual(tasks);
  });
});

describe('DELETE /api/crm/leads/:phone', () => {
  it('remove o estado de CRM (a conversa em si não é afetada)', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads/595982222222`, { method: 'DELETE' });
    expect(res.status).toBe(200);

    const listRes = await fetch(`${baseUrl}/api/crm/leads`);
    const listData = await listRes.json();
    const lead = listData.leads.find((l: any) => l.phone === '595982222222');
    // Conversa real continua aparecendo, agora com estágio "novo" de novo.
    expect(lead.hasConversation).toBe(true);
    expect(lead.stage).toBe('novo');
  });
});

describe('isolamento entre tenants', () => {
  it('tenant B nunca vê leads/estado de CRM do tenant A', async () => {
    function otherTenantAuth(req: any, _res: any, next: any) {
      req.user = { id: 'op-2', tenantId: TENANT_B, role: 'admin' };
      next();
    }
    const app2 = express();
    app2.use(express.json());
    app2.use(createCrmRouter({ authenticateToken: otherTenantAuth as any }));
    const server2 = await new Promise<Server>((resolve) => {
      const s = app2.listen(0, () => resolve(s));
    });
    const address = server2.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    const res = await fetch(`http://127.0.0.1:${port}/api/crm/leads`);
    const data = await res.json();
    expect(data.leads).toHaveLength(0);
    server2.close();
  });
});


describe('CRM — controle de concorrência', () => {
  it('recusa gravação sem versão para não sobrescrever dados de outra tela', async () => {
    const res = await fetch(`${baseUrl}/api/crm/leads/595982222222`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ notes: [] }) });
    expect(res.status).toBe(428);
  });
  it('duas telas não conseguem gravar com a mesma versão', async () => {
    const save = (notes: unknown[]) => fetch(`${baseUrl}/api/crm/leads/595982222222`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedUpdatedAt: NOW, notes }) });
    const note = { id: 'new', text: 'Não sobrescrever', authorName: 'Ana', createdAt: NOW };
    expect((await save([note])).status).toBe(200);
    expect((await save([])).status).toBe(409);
    expect(supabase.__tables.crm_lead_state.find((row: any) => row.phone === '595982222222')?.notes).toEqual([note]);
  });
});
