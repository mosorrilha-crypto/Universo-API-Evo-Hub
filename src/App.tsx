import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { Loader2 } from 'lucide-react';
import {
  ActiveTab,
  Tenant,
  UserProfile,
  LeadInfo,
  FinancialTransaction,
  RecurringExpense,
  AgentKnowledgeBase,
  BusinessHours,
  SavedTranscriptItem,
  EscalationInfo,
  SystemIncidentInfo
} from './types';
import { stripLegacyImageBase64FromProduct } from './lib/knowledgeBaseImageCache';
import { Header } from './components/Header';
import { WhatsAppLeadsSim } from './components/WhatsAppLeadsSim';
import AtendimentoWorkspaceFrame from './components/AtendimentoWorkspaceFrame';
import OperationsModuleFrame from './components/OperationsModuleFrame';
import { emptyKnowledgeBase } from './lib/emptyKnowledgeBase';
import { TenantActivationChecklist } from './components/TenantActivationChecklist';
import { evaluateTenantActivation } from './lib/tenantActivation';
import { FloatingAttendanceButton } from './components/FloatingAttendanceButton';
import { LazyTabErrorBoundary } from './components/LazyTabErrorBoundary';
// TASK-0376 (pedido direto, "o carregamento das páginas pode ficar mais
// rápido"): o bundle inicial do frontend passava de 1,9MB porque toda aba —
// mesmo as que um operador comum nunca abre (Empresas, Qualidade, Logs do
// Sistema, Disparo em Massa, Anúncios...) — vinha junto no mesmo arquivo
// carregado por QUALQUER pessoa, em QUALQUER aba. Diferente da aba
// Atendimento (que precisa ficar sempre montada — ver comentário mais
// abaixo, perto de `canSeeConversations &&`), todas as abas abaixo já
// desmontam de verdade ao trocar (`{activeTab === 'x' && <Componente/>}`),
// então `React.lazy` é seguro aqui: o código só baixa na primeira vez que a
// aba é aberta, sem perder nenhum estado que já não seria perdido mesmo sem
// lazy (a troca de aba já desmontava o componente antes desta mudança).
const SaaSAdminDashboard = lazy(() => import('./components/SaaSAdminDashboard').then((m) => ({ default: m.SaaSAdminDashboard })));
const CrmWorkspace = lazy(() => import('./components/CrmWorkspace').then((m) => ({ default: m.CrmWorkspace })));
const EscalationsPanel = lazy(() => import('./components/EscalationsPanel').then((m) => ({ default: m.EscalationsPanel })));
const SystemLogsPanel = lazy(() => import('./components/SystemLogsPanel').then((m) => ({ default: m.SystemLogsPanel })));
const BroadcastAdminPanel = lazy(() => import('./components/BroadcastAdminPanel').then((m) => ({ default: m.BroadcastAdminPanel })));
const NotificationsSettingsPanel = lazy(() => import('./components/NotificationsSettingsPanel').then((m) => ({ default: m.NotificationsSettingsPanel })));
const AgendaWorkspace = lazy(() => import('./components/AgendaWorkspace').then((m) => ({ default: m.AgendaWorkspace })));
const FinancialWorkspace = lazy(() => import('./components/FinancialWorkspace').then((m) => ({ default: m.FinancialWorkspace })));
const AdAttributionCAPI = lazy(() => import('./components/AdAttributionCAPI').then((m) => ({ default: m.AdAttributionCAPI })));
const AgentKnowledgeBaseView = lazy(() => import('./components/AgentKnowledgeBase').then((m) => ({ default: m.AgentKnowledgeBaseView })));
const PublicCatalogSettings = lazy(() => import('./components/PublicCatalogSettings').then((m) => ({ default: m.PublicCatalogSettings })));
const QualityAuditCenter = lazy(() => import('./components/QualityAuditCenter').then((m) => ({ default: m.QualityAuditCenter })));

// Fallback simples e consistente enquanto o código de uma aba ainda não
// carregada baixa — aparece só na primeira troca pra cada aba, o navegador
// cacheia o chunk depois disso.
const TabLoadingFallback: React.FC = () => (
  <div className="flex min-h-[40vh] items-center justify-center text-slate-400">
    <Loader2 className="h-6 w-6 animate-spin" />
  </div>
);
import { AtendimentoSecondaryNav } from './components/AtendimentoSecondaryNav';
import { LoginModal } from './components/LoginModal';
import { ChangePasswordModal } from './components/ChangePasswordModal';
import { setUnauthorizedHandler, apiFetch, setTenantOverride } from './lib/apiClient';
import { ACTIVE_TAB_STORAGE_KEY, parseStoredActiveTab } from './lib/activeTab';
import type { FinanceDataStatus } from './components/financial/FinanceDashboard';
import { startVisiblePolling } from './lib/visiblePolling';
import { hasRoleAtLeast } from './lib/roles';
import {
  EMPTY_TENANT_NAVIGATION_CAPABILITIES,
  resolveTenantNavigationCapabilities,
} from './lib/tenantCapabilities';

import { INITIAL_TENANTS } from './data/mockTenants';

// Placeholder usado só como prop enquanto a tela de login (bloqueante,
// isForcedLogin={!currentUser} logo abaixo) está aberta por cima do painel —
// evita quebrar componentes que ainda exigem currentUser não-nulo, sem
// representar nenhuma conta real ou de demonstração.
const GUEST_USER: UserProfile = {
  id: 'guest',
  tenantId: '',
  name: 'Convidado',
  email: '',
  role: 'operator',
  avatar: '',
  department: '',
};

/**
 * Bug real em produção (12/08/2026): `localStorage.setItem` sem try/catch
 * pra cachear o estado do painel — assim que a base de conhecimento real (com
 * fotos de exemplo em base64, Epic 4.5.2) passou a caber no cache, estourou a
 * cota do navegador (~5-10MB por origem) e o `QuotaExceededError` não tratado
 * derrubava a árvore de componentes inteira (tela em branco). O cache é só
 * uma otimização de carregamento a frio — se não couber, segue sem ele em vez
 * de quebrar a tela.
 */
function safeSetLocalStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    console.warn(`⚠️  Falha ao salvar cache local "${key}" (provavelmente localStorage cheio) — segue funcionando só com os dados em memória:`, err);
  }
}

// Chave onde o saas_admin persiste a empresa escolhida manualmente no
// seletor do Header — sem isso, um F5 recarregava `currentUser` do
// localStorage e o efeito de sincronização (linha ~154) tratava isso como um
// "novo login", voltando `activeTenant` pro tenant do próprio login do
// saas_admin em vez de manter a empresa selecionada (bug real relatado
// 18/08/2026: seletor "não fixa" a troca de empresa a cada refresh).
const ACTIVE_TENANT_OVERRIDE_KEY = 'saas_active_tenant_override';

// Bug real relatado junto com o anterior (18/08/2026): a base de
// conhecimento cacheada em localStorage usava uma chave única global
// (`saas_agent_kb`), então trocar de tenant no seletor sobrescrevia o cache
// do tenant anterior com o do novo — reabrir a empresa anterior mostrava por
// um instante a base de conhecimento errada até o fetch real terminar,
// dando a sensação de bases "se misturando". Uma chave por tenant elimina a
// colisão.
const kbCacheKey = (tenantId: string) => `saas_agent_kb_${tenantId}`;

// Bug real relatado (18/08/2026): o cache de leads do CRM (`saas_crm_leads`)
// também usava uma chave única global — e pior, o efeito que busca leads
// reais (fetchCrmLeads, abaixo) nunca removia do estado um lead que não veio
// mais na resposta atual (só ADICIONA/ATUALIZA por id), diferente do
// equivalente em WhatsAppLeadsSim.tsx (fetchRealConversations), que já poda
// corretamente. Resultado: trocar de tenant no seletor acumulava leads reais
// de todos os tenants já vistos no navegador, gravados na mesma chave global
// que WhatsAppLeadsSim.tsx também lê ao montar — contato de um tenant
// aparecia na lista de outro. Chave por tenant + poda corrigem os dois lados.
const leadsCacheKey = (tenantId: string) => `saas_crm_leads_${tenantId}`;

export const App: React.FC = () => {
  // Navigation & View State
  // Atendimento (WhatsApp) é a página principal pra qualquer papel, inclusive
  // saas_admin (pedido direto, 19/08/2026) — o Painel Multi-Tenant saiu da
  // faixa de abas e virou um botão próprio no cabeçalho (ver Header.tsx),
  // acessado sob demanda em vez de ser a tela de entrada.
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => {
    try {
      return parseStoredActiveTab(localStorage.getItem(ACTIVE_TAB_STORAGE_KEY));
    } catch {
      return 'whatsapp';
    }
  });
  // Lead a abrir automaticamente ao entrar na aba WhatsApp — usado pelo
  // botão "Voltar pra conversa" do card de Escalonamento. requestId muda a
  // cada clique (mesmo pro mesmo telefone), pra garantir que clicar de novo
  // no mesmo lead depois de já ter navegado manualmente pra outra conversa
  // sempre reabra o lead certo.
  const [whatsAppOpenLead, setWhatsAppOpenLead] = useState<{ phone: string; requestId: number } | undefined>(undefined);
  
  // Tenants & Active Company
  const [tenants, setTenants] = useState<Tenant[]>(() => {
    const saved = localStorage.getItem('saas_tenants');
    if (!saved) return INITIAL_TENANTS;
    // Migração antiga (07/08/2026) filtrava o cache pra manter só o ID
    // fictício da Monique (tenant_004), descartando qualquer outro tenant —
    // isso resolvia o problema de então (tenants 100% fictícios do template
    // original: Drogaria, MetaLeads, FitLife) mas também descarta tenants
    // REAIS cacheados (ex: Clic Piscinas, IDs UUID de verdade vindos de
    // /api/admin/tenants — ver efeito abaixo) a cada reload, fazendo o
    // seletor de empresa (saas_admin) nunca conseguir mostrar/marcar um
    // tenant real como ativo. Cache velho de tenant fictício, se sobrar
    // algum, se autocorrige assim que o efeito abaixo buscar a lista real.
    const parsed = JSON.parse(saved) as Tenant[];
    return parsed.length ? parsed : INITIAL_TENANTS;
  });
  const [activeTenant, setActiveTenant] = useState<Tenant>(tenants[0] || INITIAL_TENANTS[0]);

  // Auth User
  const [currentUser, setCurrentUser] = useState<UserProfile | null>(() => {
    const saved = localStorage.getItem('saas_current_user');
    // Antes, sem sessão salva, o app assumia SAAS_DEMO_USERS[0] (Monique,
    // admin) como logado por padrão — abrindo o painel inteiro sem exigir
    // login nenhum. null aciona a tela de login forçada já existente logo
    // abaixo (isForcedLogin={!currentUser}).
    return saved ? JSON.parse(saved) : null;
  });
  const [isLoginModalOpen, setIsLoginModalOpen] = useState<boolean>(false);
  const [isChangePasswordModalOpen, setIsChangePasswordModalOpen] = useState<boolean>(false);
  // Um perfil em localStorage só melhora a continuidade visual; nunca libera
  // a plataforma SaaS até que a sessão seja confirmada pelo servidor.
  const [isSaasSessionConfirmed, setIsSaasSessionConfirmed] = useState(false);
  // Impersonação (TASK-0363, "saas_admin acessa como um operador") — vem de
  // GET /api/auth/session.impersonation, nunca inferido no cliente. Alimenta
  // a faixa de aviso persistente + "Voltar para admin" logo abaixo.
  const [impersonation, setImpersonation] = useState<{ active: boolean; byOperatorId?: string; byOperatorName?: string }>({ active: false });
  const [isEndingImpersonation, setIsEndingImpersonation] = useState(false);
  const handleEndImpersonation = async () => {
    setIsEndingImpersonation(true);
    try {
      const res = await apiFetch('/api/auth/end-impersonation', { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      window.location.href = '/';
    } catch {
      setIsEndingImpersonation(false);
      alert('Não foi possível voltar para a conta de admin agora. Tente de novo.');
    }
  };

  // TASK-0311 (TASK-0249 item 1): a sessão virou cookie httpOnly — o
  // frontend não tem mais como saber, antes de perguntar, se existe uma
  // sessão válida (o valor é invisível pro JS por desenho). Antes havia um
  // guard aqui (`if (!getAuthToken())`) pra nem tentar `/api/auth/session`
  // sem token; agora sempre tenta, e deixa o backend decidir (cookie
  // ausente/inválido cai direto no `.catch`/no ramo de campos faltando
  // abaixo, que já tratavam esse caso).
  useEffect(() => {
    let cancelled = false;

    apiFetch('/api/auth/session')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (cancelled) return;
        const operator = data?.operator;
        if (!operator?.id || !operator?.tenantId || !operator?.role) {
          setCurrentUser(null);
          return;
        }
        setCurrentUser((previous) => ({
          id: operator.id,
          tenantId: operator.tenantId,
          name: operator.name || previous?.name || 'Operador',
          email: operator.email || previous?.email || '',
          role: operator.role,
          avatar: previous?.avatar || 'https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&auto=format&fit=crop&q=80',
          department: previous?.department || 'Operador',
        }));
        setIsSaasSessionConfirmed(operator.role === 'saas_admin');
        setImpersonation(data?.impersonation?.active ? data.impersonation : { active: false });
      })
      .catch(() => {
        if (cancelled) return;
        setIsSaasSessionConfirmed(false);
        setCurrentUser(null);
        setImpersonation({ active: false });
      });

    return () => { cancelled = true; };
  }, []);

  // Persiste a última aba escolhida para que um refresh seja apenas um
  // refresh: o operador volta ao mesmo contexto em vez de cair sempre em
  // "home". O valor é validado por allowlist em activeTab.ts.
  const handleSetActiveTab = (tab: ActiveTab) => {
    setActiveTab(tab);
    safeSetLocalStorage(ACTIVE_TAB_STORAGE_KEY, tab);
  };

  // Cada tela operacional exige o papel adequado E a capacidade contratada
  // para a empresa ativa. A verificação é repetida no conteúdo, pois ocultar
  // apenas o botão do menu não impede uma aba restaurada do localStorage.
  const [tenantCapabilitiesState, setTenantCapabilitiesState] = useState(() => ({
    tenantId: null as string | null,
    values: EMPTY_TENANT_NAVIGATION_CAPABILITIES,
  }));
  const tenantCapabilities = tenantCapabilitiesState.tenantId === activeTenant.id
    ? tenantCapabilitiesState.values
    : EMPTY_TENANT_NAVIGATION_CAPABILITIES;
  // Achado real, 30/08/2026 (pedido direto do dono do produto): o SaaS
  // Admin usa o seletor de empresas pra entrar no contexto de um tenant
  // específico e ver a operação exatamente como aquela empresa a vê —
  // inclusive os recursos que ELA não tem liberados. Um commit anterior
  // ("fix: preserva acesso do saas admin aos recursos", 27/08/2026) tinha
  // feito o SaaS Admin ignorar `tenantCapabilities` e ver tudo sempre,
  // achando que isso era necessário "para auditoria" — na prática isso
  // quebrou exatamente a função de pré-visualizar uma empresa (ex: Clic
  // Piscinas, que só tem 6 recursos liberados, mostrava todos). Revertido:
  // a única coisa exclusiva do SaaS Admin continua sendo o próprio seletor
  // de empresas pra voltar à conta principal (`canSeeSaasMaster`, usado em
  // `canAccessSaasAdmin`/`canSwitchTenant` abaixo) — cada recurso
  // operacional individual volta a depender só do papel + do que a empresa
  // ATIVA tem contratado, igual pra qualquer tenant admin.
  const canSeeSaasMaster = isSaasSessionConfirmed && hasRoleAtLeast(currentUser?.role, 'saas_admin');
  const canSeeConversations = hasRoleAtLeast(currentUser?.role, 'operator') && tenantCapabilities.conversations;
  const canSeeCrm = hasRoleAtLeast(currentUser?.role, 'operator') && tenantCapabilities.crm;
  const canSeeAgenda = hasRoleAtLeast(currentUser?.role, 'manager') && tenantCapabilities.agenda;
  const canSeeFinancial = hasRoleAtLeast(currentUser?.role, 'manager') && tenantCapabilities.financial;
  const canSeeAdminTools = hasRoleAtLeast(currentUser?.role, 'admin');
  const canSeeGrowth = canSeeAdminTools && tenantCapabilities.growth;
  const canManageAgent = canSeeAdminTools && tenantCapabilities.agent;
  const canSeeCatalog = canSeeAdminTools && tenantCapabilities.catalog;
  const canSeeQuality = canSeeAdminTools && tenantCapabilities.quality;
  // Recurso novo: SaaS Admin sempre audita; admins de tenant só acessam após
  // liberação explícita no Centro de Controle para a empresa ativa.
  const canSeeSystemLogs = canSeeAdminTools && (hasRoleAtLeast(currentUser?.role, 'saas_admin') || tenantCapabilities.systemLogs);
  // Mesmo padrão de canSeeSystemLogs: TASK-0252, módulo opt-in por tenant.
  const canSeeBroadcast = canSeeAdminTools && (hasRoleAtLeast(currentUser?.role, 'saas_admin') || tenantCapabilities.broadcast);
  // Notificações/alertas (número que recebe agente pausado/conexão caiu/erro
  // de sistema via WhatsApp) — configuração operacional básica, não um
  // recurso premium opt-in por tenant (diferente de growth/quality/etc.),
  // então só depende do papel, igual business-hours.
  const canSeeAlerts = canSeeAdminTools;

  // Volta pra Atendimento se o usuário logado (ou a troca de conta) não tem
  // mais permissão pra ver a aba em que estava — cobre re-login com outro
  // papel no meio da sessão, sem depender de um reload de página completo.
  useEffect(() => {
    // Durante o carregamento/login não redireciona a preferência restaurada.
    // A permissão é verificada assim que o usuário real estiver disponível.
    if (!currentUser) return;
    // Achado real, 29/08/2026 (pedido do dono do produto: "quando recarrego
    // a página ela volta pra página inicial, não permanece onde está"):
    // `canSeeConversations`/`canSeeCrm`/etc. dependem de `tenantCapabilities`,
    // que só chega depois de um fetch assíncrono (/api/me/entitlements) —
    // antes dele resolver, `tenantCapabilitiesState.tenantId` ainda não bate
    // com `activeTenant.id` e todas as capacidades ficam `false` por padrão
    // (EMPTY_TENANT_NAVIGATION_CAPABILITIES), mesmo pra quem tem permissão de
    // verdade. Como este efeito rodava mesmo nessa janela, ele confundia
    // "ainda carregando" com "sem permissão" e chamava handleSetActiveTab
    // ('home') — que também GRAVA 'home' no localStorage, apagando de vez a
    // aba salva (ex: Atendimento) a cada recarregamento de página.
    if (tenantCapabilitiesState.tenantId !== activeTenant.id) return;
    const blocked =
      (activeTab === 'saas' && !canSeeSaasMaster) ||
      (activeTab === 'whatsapp' && !canSeeConversations) ||
      (activeTab === 'crm' && !canSeeCrm) ||
      (activeTab === 'agenda' && !canSeeAgenda) ||
      (activeTab === 'financial' && !canSeeFinancial) ||
      (activeTab === 'attribution' && !canSeeGrowth) ||
      (activeTab === 'knowledge' && !canManageAgent) ||
      (activeTab === 'catalog' && !canSeeCatalog) ||
      (activeTab === 'quality' && !canSeeQuality) ||
      (activeTab === 'system_logs' && !canSeeSystemLogs) ||
      (activeTab === 'broadcast' && !canSeeBroadcast) ||
      (activeTab === 'alerts' && !canSeeAlerts);
    if (blocked) handleSetActiveTab('whatsapp');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, canManageAgent, canSeeAgenda, canSeeCatalog, canSeeConversations, canSeeCrm, canSeeFinancial, canSeeGrowth, canSeeQuality, canSeeSaasMaster, canSeeSystemLogs, canSeeBroadcast, canSeeAlerts, currentUser?.role, tenantCapabilitiesState.tenantId, activeTenant.id]);

  // A decisão vem do contrato self-scoped do tenant e falha fechada. O estado
  // carrega o tenant de origem, evitando que uma troca de empresa mostre por
  // um instante os recursos da empresa anterior.
  useEffect(() => {
    let cancelled = false;
    const tenantId = activeTenant.id;
    if (!currentUser) {
      setTenantCapabilitiesState({ tenantId: null, values: EMPTY_TENANT_NAVIGATION_CAPABILITIES });
      return () => { cancelled = true; };
    }
    const refreshEntitlements = () => {
      apiFetch('/api/me/entitlements')
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (cancelled) return;
          setTenantCapabilitiesState({
            tenantId,
            values: resolveTenantNavigationCapabilities(data?.entitlements),
          });
        })
        .catch(() => {
          if (!cancelled) setTenantCapabilitiesState({ tenantId, values: EMPTY_TENANT_NAVIGATION_CAPABILITIES });
        });
    };
    refreshEntitlements();
    const onEntitlementsChanged = (event: Event) => {
      const changedTenantId = (event as CustomEvent<{ tenantId?: string }>).detail?.tenantId;
      if (!changedTenantId || changedTenantId === tenantId) refreshEntitlements();
    };
    window.addEventListener('universo:entitlements-changed', onEntitlementsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('universo:entitlements-changed', onEntitlementsChanged);
    };
  }, [activeTenant.id, currentUser?.id]);

  // Bug real relatado em produção: o badge de "empresa ativa" no cabeçalho
  // (e tudo que depende de `activeTenant`, como o polling de CRM leads —
  // ver `[activeTenant.id]` abaixo) nunca era sincronizado com o usuário que
  // de fato logou. `activeTenant` nascia sempre com `tenants[0]` e só mudava
  // via seletor manual (saas_admin) — então um operador da Clic Piscinas
  // logando no mesmo aparelho onde antes tinha logado um operador da
  // Monique via a tela inteira mostrando "Monique Sorrilha" no cabeçalho,
  // mesmo com os dados reais (que sempre resolvem o tenant pelo JWT no
  // backend) corretos por baixo — a sensação de "cache misturando tenant"
  // vinha metade daqui, metade do merge de conversas nunca descartar leads
  // antigos (ver WhatsAppLeadsSim.tsx). Roda só quando `currentUser` muda
  // (login/logout/troca de conta) — nunca sobrescreve uma escolha manual do
  // seletor de tenant do saas_admin feita depois do login.
  useEffect(() => {
    if (!currentUser) return;
    setActiveTenant((prev) => {
      if (prev.id === currentUser.tenantId) return prev;
      const matching = tenants.find((t) => t.id === currentUser.tenantId);
      return matching || prev;
    });

    // Achado real em produção (13/08/2026): a busca acima nunca encontra
    // nada de verdade — `tenants` só carrega o mock local (INITIAL_TENANTS,
    // 1 registro fictício da Monique com id "tenant_004"), nunca os tenants
    // reais do Supabase (só o painel SaaS Master, restrito a saas_admin,
    // busca a lista real via /api/admin/tenants). Sem isso, o badge do
    // cabeçalho ficava preso no nome do mock pra qualquer operador que não
    // fosse saas_admin, mesmo depois do fix acima.
    apiFetch('/api/tenant')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!data?.tenant?.id) return;
        // Achado real em produção (18/08/2026): esta chamada e a de
        // /api/admin/tenants logo abaixo (que restaura a escolha manual do
        // seletor) disparam juntas, sem ordem garantida entre si. Quando
        // /api/admin/tenants resolvia primeiro e restaurava, por exemplo,
        // "Clic Piscinas", ESTA promise podia resolver depois e sobrescrever
        // `activeTenant` de volta pro tenant do próprio login do saas_admin
        // (ex: Monique) — indo contra o que o comentário acima já dizia ser
        // a intenção ("nunca sobrescrever uma escolha manual"), só que sem
        // checar isso de verdade. Resultado: o seletor no cabeçalho mudava
        // de novo sozinho, e a tela toda (leads, conversas, CRM) passava a
        // mostrar os dados do tenant errado outra vez. Só aplica o tenant
        // do próprio login se não houver uma escolha manual salva apontando
        // pra outro tenant.
        const savedOverrideId = currentUser.role === 'saas_admin' ? localStorage.getItem(ACTIVE_TENANT_OVERRIDE_KEY) : null;
        if (savedOverrideId && savedOverrideId !== data.tenant.id) return;
        // Segundo achado real (04/09/2026, TASK-0264, encontrado testando o
        // app de verdade num F5): GET /api/tenant NÃO é imune ao seletor de
        // tenant do saas_admin como o comentário acima (removido) afirmava —
        // ele usa exatamente o mesmo `tenantOf()`/`resolveTenantId()` de
        // qualquer outra rota tenant-scoped, então também respeita o header
        // `X-Tenant-Id` (ver conversations.ts). No F5, `activeTenant` nasce
        // do primeiro item de `tenants` (cache local, ordem arbitrária vinda
        // de /api/admin/tenants — não necessariamente o tenant de login) até
        // este efeito corrigir; nesse intervalo, `setTenantOverride` (chamado
        // a cada render, ver mais abaixo) já mandou esse id ERRADO pro
        // apiFetch, e ESTA chamada específica saiu com o `X-Tenant-Id`
        // errado ainda grudado, embora o bloco síncrono logo acima já tivesse
        // corrigido `activeTenant` corretamente pro tenant de login. Quando a
        // resposta chega, ela then reflete o tenant ERRADO (não o de login) —
        // aplicá-la sem checar desfaz a correção síncrona, prendendo
        // `activeTenant` (e todo fetch que depende dele — conversas, CRM,
        // etc.) no tenant errado até o próximo F5 acidentalmente "acertar" a
        // ordem do cache. Nunca aplica um tenant diferente do tenant de login
        // real do operador; esta chamada só serve pra enriquecer
        // currency/locale do tenant que a correção síncrona já escolheu.
        if (data.tenant.id !== currentUser.tenantId) return;
        // currency/locale entraram aqui (19/08/2026) pro Financeiro formatar
        // valores na moeda real do tenant em vez de R$/pt-BR fixo.
        setActiveTenant((prev) =>
          prev.id === data.tenant.id && prev.name === data.tenant.name && prev.currency === data.tenant.currency && prev.locale === data.tenant.locale
            ? prev
            : { ...prev, id: data.tenant.id, name: data.tenant.name, currency: data.tenant.currency, locale: data.tenant.locale }
        );
      })
      .catch(() => {});

    // Achado real em produção (14/08/2026, print do seletor): mesmo com o
    // fix acima, o seletor de empresa (Header.tsx, só visível pra
    // saas_admin) continuava sempre mostrando só "Monique" marcada como
    // ativa — porque a LISTA do seletor (`tenants`) nunca era populada com
    // os tenants reais (ex: Clic Piscinas), só o mock local de 1 item
    // seguia ali; o id real vindo de /api/tenant acima nunca batia com
    // nenhum item da lista, mas como havia só UM item na lista mesmo assim
    // ele aparecia (visualmente) como se fosse o único/selecionado. Busca a
    // lista real (mesmo endpoint que a aba SaaS Master já usa) só pra quem
    // é saas_admin — outros papéis nem veem o seletor (ver Header.tsx).
    if (currentUser.role === 'saas_admin') {
      apiFetch('/api/admin/tenants')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          const real = (data?.tenants || []) as Array<{ id: string; name: string; slug: string; created_at?: string; whatsappConnected?: boolean }>;
          if (!real.length) return;
          const mapped = real.map((t) => ({
            id: t.id,
            name: t.name,
            slug: t.slug,
            plan: 'enterprise',
            monthlyMRR: 0,
            status: 'ativo',
            createdAt: t.created_at ? new Date(t.created_at).toLocaleDateString('pt-BR') : '',
            whatsappPhone: '',
            whatsappStatus: t.whatsappConnected ? 'conectado' : 'desconectado',
            whatsappEngine: 'meta_cloud_api',
            maxLeadsPerMonth: 0,
            currentLeadsMonth: 0,
            webhookEndpoint: '',
          }));
          setTenants(mapped);

          // Restaura a empresa escolhida manualmente no seletor antes do
          // último refresh, em vez de deixar o efeito acima (que roda
          // sempre que `currentUser` é recarregado do localStorage, inclusive
          // num F5) prender o saas_admin de volta no próprio tenant de login.
          const savedOverrideId = localStorage.getItem(ACTIVE_TENANT_OVERRIDE_KEY);
          const overrideTenant = savedOverrideId ? mapped.find((t) => t.id === savedOverrideId) : undefined;
          if (overrideTenant) {
            setActiveTenant((prev) => (prev.id === overrideTenant.id ? prev : overrideTenant));
          }
        })
        .catch(() => {});
    } else {
      // Só saas_admin usa o seletor manual — outros papéis nunca devem
      // carregar um override de sessão anterior.
      localStorage.removeItem(ACTIVE_TENANT_OVERRIDE_KEY);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentUser]);

  // Achado real em produção (15/08/2026): o seletor de tenant (Header.tsx,
  // só visível pra saas_admin) até aqui só mudava essa tela — toda chamada
  // ao backend continuava resolvendo o tenant pelo token de login, fixo
  // desde que o operador entrou (ver resolveTenantId em
  // server/middleware/rbac.ts). Um saas_admin trocou pra outro tenant no
  // seletor, salvou a Mensagem de Primeiro Contato lá, e a gravação foi
  // silenciosamente pro tenant do PRÓPRIO login — um cliente real de outro
  // tenant chegou a receber o conteúdo errado. Mantém `apiFetch` mandando o
  // tenant realmente selecionado (header X-Tenant-Id) só quando quem está
  // logado é saas_admin — pra qualquer outro papel o backend ignora esse
  // header de qualquer forma, mas nem faz sentido mandar (o seletor nem
  // aparece pra eles).
  //
  // Segundo achado real (18/08/2026, mesma classe de bug voltando de outro
  // jeito): isso estava num useEffect, e o React roda efeitos de FILHO antes
  // do PAI no mesmo commit. WhatsAppLeadsSim (filho) também tem um efeito
  // que depende de `activeTenant.id` e lê `getTenantOverride()` pra montar o
  // fetch de `/api/conversations` e a URL do EventSource — esse efeito
  // sempre rodava ANTES deste aqui, então via o override ainda apontando pro
  // tenant ANTERIOR (ou nulo, no primeiro load), caindo no tenant do próprio
  // token do saas_admin. Resultado: trocar pra "Clic Piscinas" no seletor
  // buscava e assinava (SSE) as conversas de "Monique" por engano — e como
  // não tinha reatividade nenhuma pra corrigir depois, ficava preso nesse
  // tenant errado até o próximo F5. Chamar direto no corpo do componente (em
  // vez de useEffect) roda de forma síncrona durante o render do PAI, antes
  // de qualquer efeito de filho — a leitura em WhatsAppLeadsSim já vê o
  // valor certo. É só uma atribuição de variável (sem I/O), então chamar em
  // todo render não tem custo real.
  setTenantOverride(currentUser?.role === 'saas_admin' ? activeTenant.id : null);

  // CRM Leads — bug real em produção (12/08/2026): sempre que o cache local
  // estava vazio (navegador novo, aba anônima, ou depois de limpar dados do
  // site pra corrigir outro bug), essa tela caía pro conjunto inteiro de
  // leads fictícios de demonstração em vez de começar vazia — e como o merge
  // com os leads reais (GET /api/crm/leads, abaixo) só ADICIONA por id, nunca
  // remove, os fictícios ficavam "grudados" na lista pra sempre, misturados
  // com clientes reais. Começa vazia agora.
  const [leads, setLeads] = useState<LeadInfo[]>(() => {
    const saved = localStorage.getItem(leadsCacheKey(activeTenant.id));
    return saved ? JSON.parse(saved) : [];
  });

  // Financial Transactions — achado real de auditoria (TASK-0249/TASK-0274,
  // mesmo padrão do CodeQL "Clear text storage of sensitive information" já
  // corrigido pro cache de leads em WhatsAppLeadsSim.tsx, TASK-0243): esse
  // estado chegou a persistir em localStorage (nome/telefone do lead, valor,
  // pixQrCode, paymentLinkUrl) sem nenhuma criptografia. Confirmado que era
  // só cache-pra-performance (pintura instantânea antes do fetch real
  // responder) — nenhum comportamento real dependia dele, o merge com dado
  // real (GET /api/financial/transactions abaixo) sempre sobrescreve. Lista
  // começa vazia e é populada pelo fetch real a cada carregamento/troca de
  // tenant, mesma correção aplicada ao cache de leads.
  const [transactions, setTransactions] = useState<FinancialTransaction[]>([]);
  const [financeSnapshot, setFinanceSnapshot] = useState<{ tenantId: string; status: FinanceDataStatus }>();
  const financeDataStatus = financeSnapshot?.tenantId === activeTenant.id ? financeSnapshot.status : 'loading';
  const [financeRefresh, setFinanceRefresh] = useState(0);
  const refreshFinance = () => setFinanceRefresh(value => value + 1);
  const tenantTransactions = React.useMemo(() => transactions.filter(tx => tx.tenantId === activeTenant.id), [transactions, activeTenant.id]);

  // Despesas recorrentes (TASK-0097) — cadastro, não precisa do mesmo cache
  // local otimista dos leads/transações (baixo volume, sem tela offline
  // dedicada); busca do zero a cada troca de tenant e após qualquer CRUD.
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringExpense[]>([]);

  // Agent Knowledge Base
  // Bug real (25/08/2026): usava moniqueStudioKnowledgeBase (catálogo REAL
  // da Monique, com dado bancário real dela) como fallback aqui — um tenant
  // novo, sem cache ainda, mostrava o catálogo dela como se fosse próprio.
  // emptyKnowledgeBase é o fallback correto; o catálogo de exemplo continua
  // disponível só como preset explícito (AgentKnowledgeBase.tsx).
  const [knowledgeBase, setKnowledgeBase] = useState<AgentKnowledgeBase>(() => {
    const saved = localStorage.getItem(kbCacheKey(activeTenant.id));
    return saved ? JSON.parse(saved) : emptyKnowledgeBase;
  });
  // Bug real reportado (16/08/2026): imagem de produto salva no catálogo
  // "sumia" depois de atualizar a página. Causa: o cache local acima nunca
  // guarda `exampleImageBase64` (ver comentário na sync abaixo), e
  // AgentKnowledgeBaseView captura `knowledgeBase` num useState preguiçoso só
  // na montagem — se o operador abrisse a aba antes do GET /api/knowledge-base
  // real terminar, o formulário ficava travado pra sempre no snapshot do
  // cache sem imagem, mesmo depois do fetch real chegar. `kbLoaded` trava a
  // montagem do editor até o fetch real (com imagem) ter respondido pelo
  // menos uma vez.
  const [kbLoaded, setKbLoaded] = useState(false);

  // Horário de funcionamento real do tenant (tabela `tenants`, GET/POST
  // /api/business-hours) — usado pelo agendamento automático pra nunca
  // oferecer horário fora do expediente; até aqui só existia via SQL direto,
  // sem nenhuma tela pro operador ver ou editar.
  const [businessHours, setBusinessHours] = useState<BusinessHours>({});

  // true quando uma conversa está aberta no mobile (WhatsAppLeadsSim avisa
  // via onThreadOpenChange) — usado pra esconder o cabeçalho global
  // (Header.tsx: marca, seletor de idioma/tema) e o cabeçalho fino do
  // Atendimento enquanto o operador está numa conversa, igual ao app real
  // do WhatsApp (pedido direto, 29/08/2026). Sem efeito no desktop.
  const [isMobileWhatsAppThreadOpen, setIsMobileWhatsAppThreadOpen] = useState(false);

  // TASK-0326 (pedido direto, comparando prints anotados): o botão "Agenda"
  // da barra inferior abria coisas diferentes dependendo de onde o operador
  // estava — dentro de Conversas abria um popup rápido de próximos eventos
  // (handleOpenUpcomingEvents, estado local de WhatsAppLeadsSim); dentro de
  // Pendências (AtendimentoSecondaryNav, componente irmão, fora da árvore de
  // WhatsAppLeadsSim) navegava pra página completa da Agenda. Decisão do
  // dono do produto: sempre o popup rápido, em qualquer tela. Como o popup
  // é estado local de WhatsAppLeadsSim, a única forma seguro sem içar toda a
  // lógica de Google Calendar pra cá é: navegar pra Conversas e sinalizar
  // aqui qual ação pendente ela deve dar 1 vez ao montar/perceber o sinal
  // (mesmo padrão de `openLeadRequestId` — WhatsAppLeadsSim consome e avisa
  // de volta). Também cobre "Ferramentas", que também só existia dentro de
  // Conversas e não tinha equivalente em Pendências/Agenda.
  const [pendingConversasAction, setPendingConversasAction] = useState<'openTools' | null>(null);

  // TASK-0290 (pedido direto, print do botão físico/gesto de voltar do
  // Android circulado): "esse botão minimiza o aplicativo e não volta as
  // páginas dentro do aplicativo". Achado real: o app inteiro nunca chamou
  // `history.pushState` — sem nenhuma entrada própria no histórico do
  // navegador/WebView, o botão de voltar do Android não tem nada pra
  // "desfazer" e cai direto no comportamento padrão (minimizar/fechar a
  // PWA). Corrigido empilhando uma entrada toda vez que o app fica "mais
  // fundo" (troca de aba saindo de "Hoje", ou abre uma conversa no mobile)
  // e escutando `popstate` pra desfazer exatamente um nível por vez — só
  // quando já está em "Hoje" sem conversa aberta é que sobra pro
  // comportamento nativo (minimizar), exatamente o pedido.
  const isMobileWhatsAppThreadOpenRef = useRef(isMobileWhatsAppThreadOpen);
  useEffect(() => { isMobileWhatsAppThreadOpenRef.current = isMobileWhatsAppThreadOpen; }, [isMobileWhatsAppThreadOpen]);
  const [closeThreadSignal, setCloseThreadSignal] = useState(0);
  // Evita que o próprio `setActiveTab`/fechamento disparado pelo popstate
  // empilhe uma entrada NOVA (o que faria o histórico crescer sem fim e a
  // volta nunca "andar" de verdade) — sem isso o efeito de push abaixo não
  // sabe distinguir "usuário navegou pra frente" de "voltamos por causa do
  // botão de voltar".
  const suppressTabPushRef = useRef(false);
  useEffect(() => {
    if (suppressTabPushRef.current) { suppressTabPushRef.current = false; return; }
    if (activeTab !== 'whatsapp') {
      window.history.pushState({ universoNav: 'tab', tab: activeTab }, '');
    }
  }, [activeTab]);
  useEffect(() => {
    if (isMobileWhatsAppThreadOpen) {
      window.history.pushState({ universoNav: 'thread' }, '');
    }
    // Fechar a conversa manualmente (botão "voltar pra lista" dentro do
    // app, não o botão do Android) não desempilha a entrada — aceito como
    // limitação conhecida: na pior hipótese sobra 1 aperto de voltar "à
    // toa" antes de sair de verdade, nunca uma trava sem conseguir sair.
  }, [isMobileWhatsAppThreadOpen]);
  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      if (isMobileWhatsAppThreadOpenRef.current) {
        setCloseThreadSignal((n) => n + 1);
        return;
      }
      const state = event.state as { universoNav?: string; tab?: ActiveTab } | null;
      suppressTabPushRef.current = true;
      handleSetActiveTab(state?.universoNav === 'tab' && state.tab ? state.tab : 'whatsapp');
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // TASK-0337 (pedido direto, prints reais mostrando que a TASK-0333 —
  // trocar vh por dvh — não resolveu de verdade): a "faixa vazia" embaixo
  // da barra inferior, ao abrir a Agenda, continuou aparecendo mesmo depois
  // da troca pra `dvh`. `dvh`/`svh`/`env(safe-area-inset-bottom)` têm
  // suporte inconsistente entre navegadores/skins Android (ex: MIUI) — o
  // valor que `100dvh` resolve nem sempre bate com a altura real e visível
  // da viewport nesse aparelho. Em vez de confiar só em unidades CSS,
  // mede a altura real via `window.visualViewport` (o padrão mais robusto
  // pra esse problema, atualizado a cada resize/scroll do teclado/barra do
  // navegador) e alimenta `--real-vh`, usada como valor preferido (com
  // `dvh` só de fallback) no `body` (index.css) e no wrapper raiz abaixo.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const applyRealVh = () => {
      const height = window.visualViewport?.height ?? window.innerHeight;
      document.documentElement.style.setProperty('--real-vh', `${height}px`);
    };
    applyRealVh();
    const viewport = window.visualViewport;
    if (viewport) {
      viewport.addEventListener('resize', applyRealVh);
      viewport.addEventListener('scroll', applyRealVh);
    }
    window.addEventListener('resize', applyRealVh);
    window.addEventListener('orientationchange', applyRealVh);
    return () => {
      if (viewport) {
        viewport.removeEventListener('resize', applyRealVh);
        viewport.removeEventListener('scroll', applyRealVh);
      }
      window.removeEventListener('resize', applyRealVh);
      window.removeEventListener('orientationchange', applyRealVh);
    };
  }, []);

  // Achado real, 29/08/2026 (TASK-0159 resolveu a cadeia de flex interna do
  // Atendimento, mas a lista de conversas mobile — cabeçalho global visível —
  // continuava passando um pouco da tela): o wrapper do Atendimento em
  // App.tsx usa `h-[calc(100dvh-1.5rem)]`, que só cancela o padding do
  // próprio `.app-main` — nunca soube quanto o <Header/> acima dele mede de
  // verdade (varia por breakpoint/conteúdo do seletor de empresa). Em vez de
  // chutar mais um valor fixo (mesmo erro das seis tentativas anteriores),
  // mede a altura real do Header via ResizeObserver — inclusive quando ele
  // vira `display:none` (fica 0 automaticamente) enquanto uma conversa está
  // aberta — e alimenta uma custom property CSS que o cálculo usa.
  const atendimentoHeaderRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = atendimentoHeaderRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const applyHeight = (height: number) => {
      document.documentElement.style.setProperty('--atendimento-header-h', `${height}px`);
    };
    applyHeight(el.getBoundingClientRect().height);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) applyHeight(entry.contentRect.height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Transcripts
  const [savedTranscripts, setSavedTranscripts] = useState<SavedTranscriptItem[]>([]);

  // Escalonamentos (issue #82, item 2) — backend GET/POST resolve/DELETE
  // /api/escalations já existia, sem nenhuma UI (achado real em produção: 17
  // escalonamentos acumulados no tenant real, 0 resolvidos, ninguém via).
  const [escalations, setEscalations] = useState<EscalationInfo[]>([]);
  const [systemIncidents, setSystemIncidents] = useState<SystemIncidentInfo[]>([]);
  const [systemLogsLoading, setSystemLogsLoading] = useState(false);

  // Inter-tab Selection States
  const [financialPreselectedLead, setFinancialPreselectedLead] = useState<{ tenantId: string; lead: LeadInfo } | null>(null);
  useEffect(() => {
    if (activeTab !== 'financial') setFinancialPreselectedLead(null);
  }, [activeTab]);

  // Toast Notification
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3500);
  };

  const refreshSystemIncidents = () => {
    if (!canSeeSystemLogs) return;
    const requestedTenantId = activeTenant.id;
    setSystemLogsLoading(true);
    apiFetch('/api/system-incidents?limit=200')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (requestedTenantId === activeTenant.id && data?.incidents) setSystemIncidents(data.incidents as SystemIncidentInfo[]);
      })
      .catch(() => showToast('Não foi possível carregar os Logs do Sistema.'))
      .finally(() => setSystemLogsLoading(false));
  };

  const updateSystemIncident = async (id: string, action: 'review' | 'resolve' | 'archive' | 'restore', resolutionNote?: string) => {
    try {
      const response = await apiFetch(`/api/system-incidents/${encodeURIComponent(id)}/${action}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: action === 'resolve' ? JSON.stringify({ resolutionNote }) : undefined,
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.incident) { showToast(data?.error || 'Não foi possível atualizar o incidente.'); return; }
      setSystemIncidents((previous) => previous.map((incident) => incident.id === id ? data.incident as SystemIncidentInfo : incident));
      showToast(action === 'review' ? 'Incidente marcado em revisão.' : action === 'resolve' ? 'Incidente resolvido e auditado.' : action === 'archive' ? 'Incidente arquivado.' : 'Incidente restaurado para revisão.');
    } catch {
      showToast('Não foi possível atualizar o incidente.');
    }
  };

  // A consulta é deliberadamente passiva: apenas abastece a auditoria do admin.
  // O cancelamento impede que a resposta de um tenant anterior apareça após a troca.
  useEffect(() => {
    if (!canSeeSystemLogs || activeTab !== 'system_logs') return;
    let cancelled = false;
    const tenantId = activeTenant.id;
    setSystemLogsLoading(true);
    apiFetch('/api/system-incidents?limit=200')
      .then((response) => (response.ok ? response.json() : null))
      .then((data) => {
        if (!cancelled && tenantId === activeTenant.id && data?.incidents) setSystemIncidents(data.incidents as SystemIncidentInfo[]);
      })
      .catch(() => {
        if (!cancelled) showToast('Não foi possível carregar os Logs do Sistema.');
      })
      .finally(() => { if (!cancelled) setSystemLogsLoading(false); });
    return () => { cancelled = true; };
  }, [activeTab, activeTenant.id, canSeeSystemLogs]);

  // Bug real em produção (12/08/2026): o cache local (leads, base de
  // conhecimento, faturas) nunca era limpo no logout — então trocar de conta
  // no mesmo navegador (ex: saas_admin pra um operador de outro tenant)
  // continuava mostrando, por alguns instantes, os dados em cache da conta
  // anterior até a busca real terminar, e às vezes nem terminava de limpar
  // (leads reais só são ADICIONADOS ao merge, nunca removidos). Limpa tudo
  // no logout — o próximo login sempre recomeça do zero e busca os dados
  // reais do tenant certo.
  const clearCachedTenantScopedData = () => {
    localStorage.removeItem('saas_crm_leads'); // chave antiga (pré cache por tenant) — remove se sobrar de sessão anterior
    localStorage.removeItem('saas_agent_kb'); // idem
    localStorage.removeItem('saas_transactions'); // chave antiga (pré cache por tenant)
    localStorage.removeItem(ACTIVE_TENANT_OVERRIDE_KEY);
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith('saas_agent_kb_') ||
        key.startsWith('saas_crm_leads_') ||
        key.startsWith('saas_whatsapp_leads_') ||
        key.startsWith('saas_transactions_')
      ) {
        localStorage.removeItem(key);
      }
    }
    setLeads([]);
    setTransactions([]);
    setKnowledgeBase(emptyKnowledgeBase);
    setSavedTranscripts([]);
    setEscalations([]);
  };

  // Se o servidor rejeitar explicitamente o token da sessão (403 — token
  // presente mas inválido/expirado), força um novo login com aviso — em vez
  // de deixar a tela travada mostrando dados velhos com tudo quebrado em
  // silêncio (era o que causava a sensação de "mensagens/análises não
  // atualizam", sem nenhum erro visível pro usuário).
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setCurrentUser(null);
      setIsLoginModalOpen(true);
      clearCachedTenantScopedData();
      showToast('Sessão expirada — faça login novamente.');
    });
    return () => setUnauthorizedHandler(null);
  }, []);

  // Sync state to local storage
  useEffect(() => {
    safeSetLocalStorage('saas_tenants', JSON.stringify(tenants));
  }, [tenants]);

  useEffect(() => {
    safeSetLocalStorage(leadsCacheKey(activeTenant.id), JSON.stringify(leads));
  }, [leads, activeTenant.id]);

  // Troca de tenant: carrega o cache do tenant novo (ou começa vazio) na
  // hora, em vez de deixar os leads/transações do tenant anterior visíveis
  // até o próximo tick do polling (até 8s) — mesmo raciocínio do fix de base
  // de conhecimento acima.
  useEffect(() => {
    const cachedLeads = localStorage.getItem(leadsCacheKey(activeTenant.id));
    setLeads(cachedLeads ? JSON.parse(cachedLeads) : []);
    setTransactions([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant.id]);

  // Purga ativa, uma vez por montagem (mesmo padrão de WhatsAppLeadsSim.tsx,
  // TASK-0243): navegadores que usaram o painel antes desta correção podem
  // ter transações financeiras reais em texto puro gravadas de uma sessão
  // anterior — sem isso, ficariam lá indefinidamente, já que parar de
  // escrever não apaga o que já foi escrito. Varre todos os tenants (não só
  // o ativo); a limpeza de logout (clearCachedTenantScopedData) continua
  // existindo, mas só roda no logout.
  useEffect(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('saas_transactions_')) localStorage.removeItem(key);
    }
  }, []);

  // As fotos de exemplo em Base64 legado (Epic 4.5.2) são o que estoura a
  // cota — e não precisam estar no cache: são carregadas de novo, completas,
  // do backend real logo abaixo (GET /api/knowledge-base) toda vez que a
  // página abre. O cache existe só pra evitar a tela vazia entre o primeiro
  // render e essa busca terminar, não pra guardar imagem nenhuma. Fotos já
  // migradas pro Storage (`exampleImageId` etc.) são ids curtos — seguras
  // pro cache, ficam.
  useEffect(() => {
    const cacheableKb = {
      ...knowledgeBase,
      products: knowledgeBase.products.map(stripLegacyImageBase64FromProduct),
      firstContactBlocks: knowledgeBase.firstContactBlocks?.map((block) => {
        if (block.type !== 'image') return block;
        const { imageBase64, ...rest } = block;
        return rest;
      }),
    };
    safeSetLocalStorage(kbCacheKey(activeTenant.id), JSON.stringify(cacheableKb));
  }, [knowledgeBase, activeTenant.id]);

  // Busca a base de conhecimento real salva no backend (usada pelo agente
  // automático de verdade) e sincroniza no painel, se existir.
  //
  // Bug real reportado (17/08/2026): um saas_admin trocava de tenant no
  // seletor (Header.tsx) — o header X-Tenant-Id mudava certinho (efeito
  // acima) — mas essa busca só rodava UMA VEZ, na montagem (`[]`), então o
  // painel continuava mostrando a base de conhecimento do tenant anterior
  // até um F5 na página. Depende de `activeTenant.id` agora: toda troca de
  // tenant refaz a busca pro tenant certo. Reseta `kbLoaded` antes de buscar
  // pelo mesmo motivo do fix de imagem sumindo — evita o editor capturar
  // (mesmo que por um instante) a base de conhecimento do tenant errado.
  useEffect(() => {
    // Bug real reportado (25-26/08/2026, dois prints do celular): trocar de
    // empresa no seletor mostrava o catálogo de OUTRA empresa (ex: Monique
    // selecionada, mas produtos da Clic Piscinas aparecendo). Banco de dados
    // sempre esteve correto nos dois casos (confirmado por query direta no
    // Postgres) — não é vazamento de dado nem bug de isolamento por
    // tenant_id, é uma corrida de requisições puramente no navegador: esse
    // efeito nunca verificava se a resposta que chegou ainda era da empresa
    // ativa NA HORA que ela chega. Trocar de empresa rapidamente (ou uma
    // resposta antiga demorar mais que a nova) deixava a resposta da
    // empresa ERRADA "vencer" e sobrescrever o estado, mesmo com o seletor
    // já mostrando a empresa certa. `cancelled` (mesmo padrão já usado em
    // PublicCatalogSettings.tsx) faz a resposta tardia ser ignorada assim
    // que outra troca de tenant já aconteceu.
    let cancelled = false;
    setKbLoaded(false);
    // Carrega o cache do TENANT NOVO (ou o placeholder padrão) na hora —
    // sem isso a tela continuava mostrando, por um instante, a base de
    // conhecimento do tenant anterior (ainda em memória) até essa busca real
    // terminar, o que dava a sensação de bases "se misturando" ao trocar de
    // empresa no seletor.
    // Bug real (25/08/2026): um tenant novo, criado agora, sem cache local
    // ainda, caía no fallback moniqueStudioKnowledgeBase — o admin via o
    // catálogo REAL da Monique (produtos, preços, dado bancário dela) como
    // se fosse do tenant novo, por um instante até GET /api/knowledge-base
    // responder (e, se a resposta real vier vazia — tenant sem linha em
    // knowledge_base ainda — o guard abaixo nem troca esse estado, então
    // ficava assim pra sempre, não só "por um instante"). emptyKnowledgeBase
    // é o fallback correto.
    const tenantId = activeTenant.id;
    const cachedForTenant = localStorage.getItem(kbCacheKey(tenantId));
    setKnowledgeBase(cachedForTenant ? JSON.parse(cachedForTenant) : emptyKnowledgeBase);
    const fetchKnowledgeBase = () => {
      apiFetch('/api/knowledge-base')
        .then((r) => r.ok ? r.json() : null)
        .then((data) => {
          if (cancelled) return;
          if (data?.knowledgeBase) {
            setKnowledgeBase((prev) => ({
              ...prev,
              ...data.knowledgeBase,
              products: data.knowledgeBase.products || prev.products || [],
              businessRules: data.knowledgeBase.businessRules || prev.businessRules || [],
              faqs: data.knowledgeBase.faqs || prev.faqs || [],
              documents: data.knowledgeBase.documents || prev.documents || [],
            }));
          }
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setKbLoaded(true);
        });
    };
    fetchKnowledgeBase();
    // TASK-0308: o editor tipado (AgentKnowledgeBase.tsx) publica direto,
    // sem nunca remontar esta tela — sem isso, este estado (usado por
    // WhatsAppLeadsSim e PublicCatalogSettings) só refletia uma publicação
    // depois de um F5 ou de trocar de tenant. Mesmo formato do listener de
    // universo:entitlements-changed acima, agora com um dispatcher real do
    // outro lado (ver handlePublishTypedDrafts).
    const onKnowledgeBasePublished = (event: Event) => {
      const publishedTenantId = (event as CustomEvent<{ tenantId?: string }>).detail?.tenantId;
      if (publishedTenantId === tenantId) fetchKnowledgeBase();
    };
    window.addEventListener('universo:knowledge-base-published', onKnowledgeBasePublished);
    return () => {
      cancelled = true;
      window.removeEventListener('universo:knowledge-base-published', onKnowledgeBasePublished);
    };
  }, [activeTenant.id]);

  // Busca o horário de funcionamento real salvo no backend (usado pelo
  // agendamento automático de verdade) e sincroniza no painel, se existir.
  // TASK-0306 (achado real, pedido direto: "já fizemos várias tentativas mas
  // os horários ainda não persistem"): confirmado no Supabase que o valor
  // estava salvo corretamente no tenant (seg-sáb 09:00-18:00) — o problema
  // nunca foi a gravação, e sim esta busca. Ela tinha `useEffect(..., [])`,
  // sem depender de `currentUser`: dispara uma ÚNICA vez, no mount, usando o
  // token/`X-Tenant-Id` que existir NAQUELE instante — se rodar antes da
  // sessão terminar de resolver (ou antes do saas_admin trocar de empresa),
  // a resposta vem vazia/errada e NUNCA tenta de novo pelo resto da sessão,
  // mesmo depois do login terminar ou da troca de tenant. Mesma classe de
  // bug já encontrada e corrigida 3x neste mesmo arquivo (linhas ~246, ~281,
  // ~327) — todas guardam com `if (!currentUser) return;` e reagem a
  // `currentUser`/`activeTenant.id` nas deps; esta busca era a única que
  // ainda faltava esse tratamento. Também passa a resetar pra `{}` quando o
  // backend não devolve nada (antes só atualizava se viesse algo, então uma
  // troca de tenant sem horário configurado continuava mostrando o horário
  // do tenant anterior).
  useEffect(() => {
    if (!currentUser) return;
    apiFetch('/api/business-hours')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        setBusinessHours(data?.businessHours || {});
      })
      .catch(() => {});
  }, [currentUser?.id, activeTenant.id]);

  // [CRM] Achado real em produção: OperatorCRM.tsx era 100% mock/localStorage
  // — leads reais que já chegam via WhatsApp nunca apareciam no CRM a menos
  // que alguém cadastrasse cada um manualmente. Busca GET /api/crm/leads
  // (combina conversas reais + estado de CRM já persistido, ver
  // server/routes/crm.ts) e mescla no state local sem NUNCA sobrescrever
  // leads de exemplo locais (mesmo padrão de merge por id já usado em
  // WhatsAppLeadsSim.tsx pra conversas reais).
  useEffect(() => {
    let cancelled = false;
    const fetchCrmLeads = () => {
      return apiFetch('/api/crm/leads')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data?.leads || cancelled) return;
          // Poda leads reais que não vêm mais nesta resposta (ex: sobraram
          // de um tenant anterior, ver leadsCacheKey acima) — mesmo padrão
          // de currentRealIds em WhatsAppLeadsSim.tsx.fetchRealConversations.
          const currentRealIds = new Set((data.leads as any[]).map((crmLead) => `real-${crmLead.phone}`));
          setLeads((prev) => {
            const byId = new Map<string, LeadInfo>(
              prev.filter((l) => !(l as any).isReal || currentRealIds.has(l.id)).map((l) => [l.id, l])
            );
            for (const crmLead of data.leads as any[]) {
              const id = `real-${crmLead.phone}`;
              const existing = byId.get(id);
              byId.set(id, {
                ...(existing || {}),
                id,
                tenantId: activeTenant.id,
                name: crmLead.name || crmLead.phone,
                phone: crmLead.phone,
                email: crmLead.email,
                avatarUrl: (existing as any)?.avatarUrl || 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=150&auto=format&fit=crop&q=80',
                timestamp: crmLead.updatedAt,
                status: 'transcribed',
                crmStage: crmLead.stage,
                dealValue: crmLead.dealValue,
                assignedOperator: crmLead.assignedOperator,
                crmNotes: crmLead.notes,
                crmTasks: crmLead.tasks,
                crmVersion: crmLead.crmVersion,
                isReal: true,
                hasConversation: crmLead.hasConversation,
              } as LeadInfo);
            }
            return Array.from(byId.values());
          });
        })
        .catch(() => {});
    };
    const stop = startVisiblePolling(fetchCrmLeads, 8000);
    return () => { cancelled = true; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant.id]);

  // The same tenant-scoped snapshot feeds Financeiro and the contact profile.
  const financeInUse = activeTab === 'financial' || activeTab === 'whatsapp';
  useEffect(() => {
    if (!canSeeFinancial) {
      setTransactions([]);
      setFinanceSnapshot(undefined);
      return;
    }
    if (!financeInUse) return;
    let cancelled = false;
    const fetchFinancialTransactions = async () => {
      try {
        const response = await apiFetch('/api/financial/transactions');
        if (!response.ok) throw new Error('Finance request rejected');
        const data = await response.json();
        if (!Array.isArray(data?.transactions)) throw new Error('Invalid finance response');
        if (cancelled) return;
        setTransactions(data.transactions.map((tx: FinancialTransaction) => ({ ...tx, tenantId: activeTenant.id, isReal: true })));
        setFinanceSnapshot({ tenantId: activeTenant.id, status: data.complete === false ? 'incomplete' : 'ready' });
      } catch {
        if (!cancelled) setFinanceSnapshot({ tenantId: activeTenant.id, status: 'error' });
      }
    };
    const stop = startVisiblePolling(fetchFinancialTransactions, 30_000);
    return () => { cancelled = true; stop(); };
  }, [activeTenant.id, canSeeFinancial, financeInUse, financeRefresh]);

  // Despesas recorrentes (TASK-0097) — baixo volume/baixa frequência de
  // mudança, não precisa do polling de 8s dos leads/transações; refetchRecurringExpenses
  // é chamada de novo depois de qualquer CRUD abaixo.
  const refetchRecurringExpenses = React.useCallback(() => {
    apiFetch('/api/financial/recurring-expenses')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.recurringExpenses) setRecurringExpenses(data.recurringExpenses as RecurringExpense[]);
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    refetchRecurringExpenses();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant.id]);

  useEffect(() => {
    let cancelled = false;
    const fetchEscalations = () => {
      return apiFetch('/api/escalations?includeArchived=true')
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!data?.escalations || cancelled) return;
          setEscalations(data.escalations);
        })
        .catch(() => {});
    };
    const stop = startVisiblePolling(fetchEscalations, 8000);
    return () => { cancelled = true; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant.id]);

  useEffect(() => {
    if (currentUser) {
      safeSetLocalStorage('saas_current_user', JSON.stringify(currentUser));
    } else {
      localStorage.removeItem('saas_current_user');
    }
  }, [currentUser]);

  // Handlers for Data Updates
  // Upsert: o CRM (OperatorCRM) reaproveita este handler tanto pra editar um
  // lead existente quanto pra inserir um novo (modal "+ Novo Lead Real") — um
  // `.map()` puro nunca casa com um ID novo, então o lead recém-criado
  // desaparecia em silêncio (bug real encontrado na auditoria pré-lançamento).
  const handleUpdateLead = async (updatedLead: LeadInfo) => {
    // [CRM] Leads reais (isReal — vieram de GET /api/crm/leads ou foram
    // cadastrados via "+ Novo Lead Real") persistem de verdade no servidor
    // antes de atualizar a tela — nunca aplica localmente primeiro e torce
    // pra dar certo depois (mesmo padrão de WhatsAppLeadsSim.handleUpdateConversationState,
    // pra nunca parecer salvo sem ter salvado de verdade).
    if (updatedLead.isReal) {
      try {
        const res = await apiFetch(`/api/crm/leads/${encodeURIComponent(updatedLead.phone)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            expectedUpdatedAt: updatedLead.crmVersion ?? null,
            name: updatedLead.name,
            email: updatedLead.email,
            stage: updatedLead.crmStage,
            dealValue: updatedLead.dealValue ?? null,
            assignedOperator: updatedLead.assignedOperator,
            notes: updatedLead.crmNotes,
            tasks: updatedLead.crmTasks,
          }),
        });
        const saved = await res.json();
        if (!res.ok) throw new Error(saved.error || `HTTP ${res.status}`);
        updatedLead = { ...updatedLead, crmVersion: saved.leadState.updatedAt };
      } catch (err) {
        console.error('Falha ao salvar CRM no servidor:', err);
        showToast(err instanceof Error ? err.message : 'Não foi possível salvar essa alteração no servidor.');
        return false;
      }
    }
    setLeads((prev) => {
      const exists = prev.some((l) => l.id === updatedLead.id);
      return exists ? prev.map((l) => (l.id === updatedLead.id ? updatedLead : l)) : [updatedLead, ...prev];
    });
    return true;
  };

  const handleDeleteLead = async (leadId: string) => {
    const lead = leads.find((l) => l.id === leadId);
    if (lead?.isReal) {
      try {
        const res = await apiFetch(`/api/crm/leads/${encodeURIComponent(lead.phone)}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao remover CRM no servidor:', err);
        showToast('Não foi possível remover esse lead no servidor. Tente de novo.');
        return;
      }
    }
    setLeads((prev) => prev.filter((l) => l.id !== leadId));
    showToast('Lead removido do CRM');
  };

  const handleResolveEscalation = async (id: string) => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/resolve`, { method: 'POST' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
    } catch (err) {
      console.error('Falha ao marcar escalonamento como resolvido:', err);
      showToast('Não foi possível marcar como resolvido. Tente de novo.');
    }
  };

  const handleAssignEscalationToSelf = async (id: string) => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/assign`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
      showToast('Você assumiu este escalonamento.');
    } catch (err) {
      console.error('Falha ao assumir escalonamento:', err);
      showToast('Não foi possível assumir esse caso agora. Tente novamente.');
    }
  };

  // Issue #97 — operador deixa uma orientação em vez de assumir a conversa
  // pessoalmente; o backend decide se a IA já responde agora (dentro da
  // janela de 24h) ou manda o template de reengajamento (fora dela).
  const handleSubmitOperatorReply = async (id: string, reply: string) => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/operator-reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reply }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
      if (data.outcome?.sent && data.outcome.viaTemplate) {
        showToast('Fora da janela de 24h — mandamos um convite pro cliente responder. A IA usa sua orientação assim que ele voltar a escrever.');
      } else if (data.outcome?.sent) {
        showToast('A IA já respondeu ao cliente com base na sua orientação.');
      } else {
        showToast(data.outcome?.reason || 'Orientação salva, mas não deu pra enviar agora. Tente de novo.');
      }
    } catch (err) {
      console.error('Falha ao enviar orientação do operador:', err);
      showToast('Não foi possível enviar sua orientação agora. Tente de novo.');
    }
  };

  const handleGenerateReplySuggestion = async (id: string): Promise<EscalationInfo | null> => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/reply-suggestion`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
      showToast('Sugestão segura gerada. Revise antes de copiar; nada foi enviado.');
      return data.escalation as EscalationInfo;
    } catch (err: any) {
      console.error('Falha ao gerar sugestão supervisionada:', err);
      showToast(err?.message || 'Não foi possível gerar a sugestão agora. O bloqueio permanece.');
      return null;
    }
  };

  const handleReplySuggestionFeedback = async (
    id: string,
    suggestion: string,
    status: 'edited' | 'copied' | 'discarded',
  ): Promise<EscalationInfo | null> => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/reply-suggestion-feedback`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ suggestion, status }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
      if (status === 'edited') showToast('Edição da sugestão salva para auditoria.');
      if (status === 'copied') showToast('Resposta copiada. Revise novamente antes de qualquer envio.');
      if (status === 'discarded') showToast('Sugestão descartada; o bloqueio continua registrado.');
      return data.escalation as EscalationInfo;
    } catch (err) {
      console.error('Falha ao registrar feedback da sugestão supervisionada:', err);
      showToast('Não foi possível registrar essa ação da sugestão. Tente novamente.');
      return null;
    }
  };

  // Verificação de pagamento unificada aqui (pedido real do dono do
  // produto, 12/08/2026) — antes existiam dois lugares desconectados pro
  // mesmo caso: o banner Confirmar/Rejeitar dentro da conversa, e este
  // escalonamento gerado automaticamente pro mesmo comprovante.
  const handleResolvePaymentEscalation = async (id: string, phone: string, status: 'verified' | 'rejected', reply?: string, amountReceived?: number, totalAmount?: number) => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/resolve-payment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, status, reply, amountReceived, totalAmount }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      if (data.escalation) {
        setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
      }
      if (data.outcome?.sent && data.outcome.viaTemplate) {
        showToast('Pagamento rejeitado — fora da janela de 24h, mandamos um convite pro cliente responder antes de explicar o motivo.');
      } else if (data.outcome?.sent) {
        showToast(status === 'verified' ? 'Pagamento confirmado e cliente avisado.' : 'Pagamento rejeitado e cliente avisado do motivo.');
      } else if (status === 'verified') {
        const payment = data.payment;
        if (payment) {
          const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: activeTenant.currency || 'PYG' });
          const received = money.format(payment.amountReceived);
          showToast(payment.remainingAmount === null
            ? `Recebido: ${received}. Total acordado não informado.`
            : `Recebido: ${received}. Saldo: ${money.format(payment.remainingAmount)}.`);
        } else {
          showToast(data.alreadyVerified ? 'Este pagamento já estava confirmado.' : 'Pagamento confirmado.');
        }
      } else {
        showToast('Pagamento rejeitado.');
      }
      return true;
    } catch (err) {
      console.error('Falha ao resolver verificação de pagamento:', err);
      showToast(err instanceof Error ? err.message : 'Não foi possível concluir a verificação.');
      return false;
    }
  };

  const handleDeleteEscalation = async (id: string) => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // Arquiva sem apagar (deleteEscalation no backend) — fica visível na
      // aba Arquivados em vez de sumir da lista local até o próximo poll.
      setEscalations((prev) => prev.map((e) => (e.id === id ? { ...e, status: 'archived' } : e)));
    } catch (err) {
      console.error('Falha ao remover escalonamento:', err);
      showToast('Não foi possível remover esse escalonamento. Tente de novo.');
    }
  };

  // Restrito a saas_admin (checado de novo no backend, ver requireRole na
  // rota) — apaga o caso e o histórico de auditoria de vez, sem passar pela
  // aba Arquivados. Pedido do gestor (28/08/2026): testes do próprio time
  // (ex: número pessoal usado pra testar o agente) contaminavam a fila real
  // de escalonamentos e o "Arquivar" normal não tirava o caso de circulação
  // de verdade.
  const handlePermanentlyDeleteEscalation = async (id: string, contactLabel: string) => {
    if (!window.confirm(`Excluir definitivamente o escalonamento de "${contactLabel}"? Essa ação não pode ser desfeita e não fica na aba Arquivados.`)) return;
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/permanent`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setEscalations((prev) => prev.filter((e) => e.id !== id));
      showToast('Escalonamento excluído definitivamente.');
    } catch (err) {
      console.error('Falha ao excluir escalonamento definitivamente:', err);
      showToast('Não foi possível excluir esse escalonamento. Tente de novo.');
    }
  };

  const handleRestoreEscalation = async (id: string) => {
    try {
      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/restore`, { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
      showToast('Escalonamento restaurado para a fila.');
    } catch (err) {
      console.error('Falha ao restaurar escalonamento:', err);
      showToast('Não foi possível restaurar esse escalonamento. Tente de novo.');
    }
  };

  // Envia o texto aprovado (rascunho bloqueado ou sugestão, como está ou
  // editado) pelo mesmo caminho real de envio do operador (POST .../send) —
  // só depois de confirmado que a mensagem saiu de verdade é que o
  // escalonamento fecha e vira exemplo aprovado pro agente (TASK-0093).
  const handleApproveAndSendEscalation = async (id: string, phone: string, text: string): Promise<boolean> => {
    try {
      const sendRes = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        // escalationId: evita que o envio já auto-resolva este caso (achado
        // real, 29/08/2026 — ver resolveOpenEscalationsAfterManualReply em
        // conversations.ts) — a chamada seguinte fecha com o código e o
        // exemplo aprovado corretos.
        body: JSON.stringify({ text, escalationId: id }),
      });
      const sendData = await sendRes.json().catch(() => null);
      if (!sendRes.ok) throw new Error(sendData?.error || `HTTP ${sendRes.status}`);

      const res = await apiFetch(`/api/escalations/${encodeURIComponent(id)}/approve-and-resolve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvedReply: text }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      setEscalations((prev) => prev.map((e) => (e.id === id ? data.escalation : e)));
      showToast('Resposta aprovada enviada e caso resolvido. O exemplo já vale para conversas parecidas.');
      return true;
    } catch (err: any) {
      console.error('Falha ao aprovar e enviar resposta:', err);
      showToast(err?.message || 'Não foi possível enviar a resposta agora. Tente de novo.');
      return false;
    }
  };

  // Toda cobrança criada pelo botão "Registrar Transferência / Venda" do
  // painel é uma ação real de operador — persiste no servidor sempre, mesmo
  // padrão de handleUpdateLead: nunca aplica local antes de confirmar.
  // Devolve true/false pro chamador (AgendaFinanceiroCenter.tsx, via
  // onAddTransaction) saber se deve mostrar a tela de sucesso — achado real
  // testando: antes disso o modal mostrava "Registrado com sucesso" mesmo
  // quando o POST falhava (ex: 401), porque a chamada era fire-and-forget e
  // o componente nunca esperava o resultado.
  const handleAddTransaction = async (newTx: FinancialTransaction): Promise<boolean> => {
    try {
      const res = await apiFetch('/api/financial/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: newTx.id,
          leadId: newTx.leadId,
          leadName: newTx.leadName,
          leadPhone: newTx.leadPhone,
          productName: newTx.productName,
          amount: newTx.amount,
          paymentMethod: newTx.paymentMethod,
          status: newTx.status,
          date: newTx.date,
          operatorName: newTx.operatorName,
          channel: newTx.channel,
          pixQrCode: newTx.pixQrCode,
          paymentLinkUrl: newTx.paymentLinkUrl,
          entryType: newTx.entryType,
          sourceRef: newTx.sourceRef,
          linkedAppointmentEventId: newTx.linkedAppointmentEventId,
          linkedAppointmentSummary: newTx.linkedAppointmentSummary,
          linkedAppointmentStartIso: newTx.linkedAppointmentStartIso,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao salvar cobrança no servidor:', err);
      showToast('Não foi possível salvar essa cobrança no servidor. Tente de novo.');
      return false;
    }
    setTransactions((prev) => [{ ...newTx, tenantId: activeTenant.id, isReal: true }, ...prev]);
    refreshFinance();
    showToast('Transação registrada com sucesso!');
    return true;
  };

  const handleUpdateTransactionStatus = async (id: string, newStatus: any) => {
    const tx = transactions.find((t) => t.id === id);
    if (tx?.isReal) {
      try {
        const res = await apiFetch(`/api/financial/transactions/${encodeURIComponent(id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: newStatus }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao atualizar status da cobrança no servidor:', err);
        showToast('Não foi possível atualizar o status no servidor. Tente de novo.');
        return;
      }
    }
    setTransactions((prev) => prev.map((t) => (t.id === id ? { ...t, status: newStatus } : t)));
    refreshFinance();
    showToast('Status do pagamento atualizado');
  };

  const handleDeleteTransaction = async (txId: string) => {
    const tx = transactions.find((t) => t.id === txId);
    if (tx?.isReal) {
      try {
        const res = await apiFetch(`/api/financial/transactions/${encodeURIComponent(txId)}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao remover cobrança no servidor:', err);
        showToast('Não foi possível remover essa cobrança no servidor. Tente de novo.');
        return;
      }
    }
    setTransactions((prev) => prev.filter((t) => t.id !== txId));
    refreshFinance();
    showToast('Fatura excluída');
  };

  // Despesas recorrentes (TASK-0097) — sempre persiste no servidor primeiro
  // (mesmo padrão de handleAddTransaction acima), depois refaz a busca em
  // vez de aplicar local: baixo volume, sem necessidade de otimismo aqui.
  const handleAddRecurringExpense = async (input: { description: string; amount: number; paymentMethod: FinancialTransaction['paymentMethod']; dayOfMonth: number }): Promise<boolean> => {
    try {
      const res = await apiFetch('/api/financial/recurring-expenses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao cadastrar despesa recorrente:', err);
      showToast('Não foi possível cadastrar a despesa recorrente. Tente de novo.');
      return false;
    }
    refetchRecurringExpenses();
    showToast('Despesa recorrente cadastrada.');
    return true;
  };

  const handleToggleRecurringExpense = async (id: string, active: boolean) => {
    try {
      const res = await apiFetch(`/api/financial/recurring-expenses/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ active }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao pausar/retomar despesa recorrente:', err);
      showToast('Não foi possível atualizar a despesa recorrente. Tente de novo.');
      return;
    }
    setRecurringExpenses((prev) => prev.map((r) => (r.id === id ? { ...r, active } : r)));
    showToast(active ? 'Despesa recorrente retomada.' : 'Despesa recorrente pausada.');
  };

  const handleDeleteRecurringExpense = async (id: string) => {
    try {
      const res = await apiFetch(`/api/financial/recurring-expenses/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao excluir despesa recorrente:', err);
      showToast('Não foi possível excluir a despesa recorrente. Tente de novo.');
      return;
    }
    setRecurringExpenses((prev) => prev.filter((r) => r.id !== id));
    showToast('Despesa recorrente excluída.');
  };

  const handleSelectTenant = (tenant: Tenant) => {
    setActiveTenant(tenant);
    safeSetLocalStorage(ACTIVE_TENANT_OVERRIDE_KEY, tenant.id);
    showToast(`Empresa alterada para: ${tenant.name}`);
  };

  // TASK-0331 (pedido direto): extraído de dentro do JSX do <Header> pra
  // ser reaproveitado também por <WhatsAppLeadsSim> — o botão "Sair" saiu
  // do menu ⋮ (eliminado) e mudou pra dentro da gaveta Ferramentas.
  const handleLogout = () => {
    // TASK-0311 (TASK-0249 item 1): o cookie httpOnly não pode ser
    // apagado pelo JS — precisa desse POST pro backend limpar de
    // verdade (senão a sessão "volta" no próximo reload).
    void apiFetch('/api/auth/logout', { method: 'POST' });
    handleSetActiveTab('whatsapp');
    setCurrentUser(null);
    setIsSaasSessionConfirmed(false);
    setIsLoginModalOpen(true);
    clearCachedTenantScopedData();
    showToast('Sessão encerrada');
  };

  // Tab Cross-Navigation Handlers
  const handleNavigateToFinancial = (lead: LeadInfo) => {
    if (!canSeeFinancial) {
      showToast('O módulo Financeiro não está habilitado para esta empresa.');
      return;
    }
    setFinancialPreselectedLead({ tenantId: activeTenant.id, lead });
    handleSetActiveTab('financial');
  };

  return (
    // TASK-0333 (pedido direto, prints comparando Escalonamentos/Conversas
    // "normais" com uma faixa vazia embaixo da barra inferior ao abrir
    // Agenda/Ferramentas no mobile): `min-h-screen` (100vh) não acompanha o
    // chrome dinâmico do navegador mobile — o resto do app já mede altura
    // via `dvh` (App.tsx mais abaixo, .atendimento-workspace etc.), que
    // encolhe/cresce junto quando a barra de endereço reaparece/some. Como
    // este wrapper raiz ficava preso em `100vh` (o valor "grande", medido
    // com a barra escondida), sobrava um vão do tamanho da diferença sempre
    // que algo (como os popups fixed em tela cheia de Agenda/Ferramentas)
    // fazia o navegador reexibir a barra — exatamente a "faixa embaixo"
    // relatada. Trocado por `min-h-dvh` — mas isso sozinho não resolveu de
    // verdade em todo aparelho Android (ver TASK-0337 acima, `--real-vh`
    // medido via `visualViewport`, mais robusto que `dvh` puro).
    <div className="min-h-[var(--real-vh,100dvh)] bg-slate-950 text-slate-100 font-sans selection:bg-emerald-500 selection:text-slate-950">

      {/* Faixa de aviso persistente de impersonação (TASK-0363) — fora do
          wrapper que se esconde com uma conversa aberta no mobile (abaixo),
          de propósito: quem está impersonando precisa SEMPRE conseguir ver
          que está numa sessão emprestada e voltar, em qualquer tela/aba. */}
      {impersonation.active && (
        <div className="sticky top-0 z-[60] flex flex-wrap items-center justify-center gap-2 bg-amber-500 px-3 py-2 text-center text-xs font-semibold text-slate-950">
          <span>
            Você está vendo como <strong>{currentUser?.name || 'este usuário'}</strong>
            {impersonation.byOperatorName ? ` (impersonado por ${impersonation.byOperatorName})` : ''}.
          </span>
          <button
            type="button"
            onClick={handleEndImpersonation}
            disabled={isEndingImpersonation}
            className="rounded-lg bg-slate-950 px-2.5 py-1 text-[11px] font-bold text-amber-300 transition hover:bg-slate-900 disabled:opacity-50"
          >
            {isEndingImpersonation ? 'Voltando...' : 'Voltar para admin'}
          </button>
        </div>
      )}

      {/* Header Navigation — escondido no mobile enquanto uma conversa está
          aberta no Atendimento (pedido direto, 29/08/2026: "esse menu e
          cabeçalho não precisa em cima"; o seletor de idioma/tema também
          sai daqui, junto do resto do Header). No desktop continua sempre
          visível — as três colunas do Atendimento já ficam lado a lado lá,
          então não existe o "modo conversa em tela cheia" que faz sentido
          só no mobile. */}
      <div ref={atendimentoHeaderRef} className={isMobileWhatsAppThreadOpen ? 'hidden lg:block' : ''}>
      <Header
        activeTab={activeTab}
        setActiveTab={handleSetActiveTab}
        savedCount={savedTranscripts.length}
        currentUser={currentUser}
        onOpenLoginModal={() => setIsLoginModalOpen(true)}
        onLogout={handleLogout}
        tenants={tenants}
        activeTenant={activeTenant}
        onSelectTenant={handleSelectTenant}
                capabilities={tenantCapabilities}
        canAccessSaasAdmin={canSeeSaasMaster}
        escalationsPendingCount={escalations.filter((e) => !e.resolved && e.status !== 'archived').length}
        onOpenChangePasswordModal={() => setIsChangePasswordModalOpen(true)}
        onToast={showToast}
      />
      </div>
      {/* TASK-0319 (pedido direto, 2 prints anotados do celular): em
          Escalonamentos/Agenda o `AtendimentoSecondaryNav` abaixo já cobre
          a volta pra Conversas com o mesmo "menu de baixo" que o usuário
          pediu de volta — manter o atalho flutuante redundante ali também
          só duplicaria/sobreporia UI no mobile (os dois são `fixed` perto
          do rodapé). Nos demais módulos (CRM, Financeiro, Qualidade, Logs,
          Disparo) o atalho continua sendo o único caminho de volta. */}
      {activeTab !== 'whatsapp' && activeTab !== 'escalations' && activeTab !== 'agenda' && canSeeConversations && (
        <FloatingAttendanceButton
          storageKey={`floating_attendance_position:${currentUser?.id || 'guest'}`}
          onOpen={() => handleSetActiveTab('whatsapp')}
        />
      )}
      {(activeTab === 'escalations' || activeTab === 'agenda') && canSeeConversations && (
        <AtendimentoSecondaryNav
          activeTab={activeTab}
          onGoToConversas={() => handleSetActiveTab('whatsapp')}
          onGoToEscalations={() => handleSetActiveTab('escalations')}
          onGoToAgenda={canSeeAgenda ? () => handleSetActiveTab('agenda') : undefined}
          onGoToTools={() => { handleSetActiveTab('whatsapp'); setPendingConversasAction('openTools'); }}
          escalationsPendingCount={escalations.filter((e) => !e.resolved && e.status !== 'archived').length}
        />
      )}

      {/* Main Content Area */}
      {/* app-main--atendimento — achado real, 29/08/2026: o
          .atendimento-chat-shell já é desenhado pra ir de ponta a ponta na
          tela (border-0 rounded-none, fundo #111b21 igual ao WhatsApp real),
          mas o padding horizontal do .app-main (herdado por TODAS as abas)
          nunca era zerado — sobrava uma faixa da cor de fundo do app
          (--surface-deep, quase preto) nas duas laterais, exatamente onde o
          WhatsApp real não deixa nenhuma. Escopo ampliado (TASK-0163
          cobria só a conversa aberta): o dono do produto apontou que a
          MESMA faixa lateral aparece na lista de conversas também, ao redor
          da barra de abas inferior (.atendimento-bottom-nav, que tem seu
          próprio fundo --surface-panel) — por isso a condição não depende
          mais de `isMobileWhatsAppThreadOpen`, só da aba ativa.

          TASK-0221 (03/09/2026): o zeramento que até aqui só cobria
          mobile/tablet (padding lateral sempre, padding vertical só abaixo
          de `lg`) passou a valer em qualquer largura — `.app-main.app-main
          --atendimento` no index.css agora também zera `max-width` (a
          classe utilitária `max-w-7xl` acima é herdada por TODAS as abas,
          mas some pro Atendimento) e todo o padding, inclusive em `lg`, a
          pedido direto do dono do produto pra ocupar 100% da tela também
          em desktop, sem cartão flutuante nem faixas de fundo nas
          laterais.

          TASK-0231 (pedido direto, 03/09/2026): mesmo tratamento
          estendido pra aba "Qualidade da IA" — `.app-main--quality` reusa
          a MESMA regra CSS de `.app-main--atendimento` (index.css, `.app-
          main.app-main--atendimento, .app-main.app-main--quality { max-
          width: none; padding: 0; }`), zerando padding/max-width só
          nessa aba. `OperationsModuleFrame` (que envolve o conteúdo desta
          aba) já tem seu próprio card com padding/borda/cantos
          arredondados — não depende do padding do `.app-main` pra ter
          respiro, então zerar aqui é seguro (mesma lógica já validada no
          Atendimento). */}
      <main className={`app-main mx-auto w-full max-w-7xl space-y-5 p-3 sm:p-6 lg:p-8${
        activeTab === 'whatsapp' ? ' app-main--atendimento'
        : activeTab === 'quality' ? ' app-main--quality'
        // TASK-0319 (pedido direto, "o sistema utiliza páginas de borda a
        // borda" comparando Escalonamentos com Atendimento/Qualidade da
        // IA): mesmo tratamento — `OperationsModuleFrame` (hideHeader) já
        // dá o próprio respiro via card com borda/padding, então zerar o
        // padding do `.app-main` aqui é seguro (mesma lógica das duas
        // abas acima). `pb-*` extra (regra dedicada em index.css) evita o
        // `AtendimentoSecondaryNav` fixo cobrir o fim da lista no mobile.
        : activeTab === 'escalations' ? ' app-main--escalations'
        // Agenda não pediu tratamento borda a borda — só precisa do
        // mesmo respiro extra embaixo pro AtendimentoSecondaryNav fixo.
        : activeTab === 'agenda' ? ' pb-24 lg:pb-8'
        : ''
      }`}>
        <LazyTabErrorBoundary>
        {/* Toast Alert */}
        {toastMsg && (
          <div className="app-toast fixed right-3 top-3 z-[80] flex items-center gap-2 rounded-xl border border-emerald-400 bg-emerald-600 px-3 py-2 text-xs font-bold text-slate-950 shadow-xl animate-fade-in sm:right-4 sm:top-4">
            <span>{toastMsg}</span>
          </div>
        )}

        {/* TASK-0301 (pedido direto): o painel "Hoje" (Prioridades/Atalhos/
            Configurar) saiu — Atendimento agora é a tela padrão do sistema.
            Só a etapa "Configurar" sobrevive, focada na ativação de um tenant
            novo (checklist de canal/contexto/agenda/serviços) — mora agora
            dentro de Empresas, visível só pra quem já enxerga essa aba
            (saas_admin). Prioridades/Atalhos (fila de pendências, métricas,
            acessos rápidos) foram excluídos por pedido direto — "vamos
            refinar isso futuramente". */}
        {activeTab === 'saas' && canSeeSaasMaster && (
          <>
            <TenantActivationChecklist
              status={evaluateTenantActivation(activeTenant, knowledgeBase, businessHours)}
              canConfigure={canSeeAdminTools}
              onNavigate={handleSetActiveTab}
            />
            <Suspense fallback={<TabLoadingFallback />}>
              <SaaSAdminDashboard
                tenants={tenants}
                activeTenant={activeTenant}
                onSelectTenant={handleSelectTenant}
                onEnterTenant={(tenant) => {
                  handleSelectTenant(tenant);
                  handleSetActiveTab('whatsapp');
                }}
                onAddTenant={(newT) => {
                  setTenants((prev) => [newT, ...prev]);
                  showToast(`Nova empresa ${newT.name} cadastrada`);
                }}
                onUpdateTenant={(updatedT) => {
                  setTenants((prev) => prev.map((t) => (t.id === updatedT.id ? updatedT : t)));
                  if (activeTenant.id === updatedT.id) setActiveTenant(updatedT);
                  showToast('Empresa atualizada');
                }}
                currentUser={currentUser || GUEST_USER}
              />
            </Suspense>
          </>
        )}

        {/* Sempre montado (visibilidade controlada por CSS, não por
            montagem/desmontagem condicional) — desmontar ao trocar de aba e
            remontar ao voltar fazia o componente reconstruir seu estado a
            partir do localStorage desatualizado (`saas_crm_leads`),
            perdendo temporariamente mensagens reais recém-chegadas do
            polling até o próximo ciclo de 8s. Bug real relatado em
            produção: mensagem aparecia e sumia da conversa. */}
        {/* flex flex-col + altura explícita: sem isso, o
            .atendimento-chat-shell interno (WhatsAppLeadsSim) não tem uma
            altura real de referência pra se basear e sobrava/faltava
            espaço em telas reais — achado real em produção, 29/08/2026,
            depois de três rodadas anteriores tentando acertar com valores
            fixos de dvh (TASK-0150/0153/0157).

            Achado real, 29/08/2026 (TASK-0162): esse cálculo nunca soube
            quanto o <Header/> global mede quando está visível (lista de
            conversas, sem conversa aberta) — sobrava exatamente essa altura
            embaixo da tela, mesmo depois da TASK-0159 corrigir a cadeia de
            flex interna. var(--atendimento-header-h) é medida de verdade via
            ResizeObserver (ver useEffect perto de isMobileWhatsAppThreadOpen)
            — 0px quando o Header está escondido (conversa aberta), altura
            real caso contrário. Sem isso, mais um valor chutado igual às
            seis tentativas anteriores.

            Achado real, 01/09/2026 (TASK-0184): até aqui o cálculo também
            subtraía 1.5rem (mobile) / 3rem (sm), pra cancelar o padding
            vertical do .app-main (p-3/sm:p-6) que sobrava como faixa preta
            acima e abaixo da tela. Em vez de cancelar o padding só na
            altura, ele foi zerado na raiz (ver
            `.app-main.app-main--atendimento` no index.css, abaixo de
            1024px) — nada a subtrair abaixo de `lg`.

            Achado real, 01/09/2026 (TASK-0212): até aqui, em `lg` (desktop),
            a aba escapava pro fluxo normal (`lg:block lg:h-auto`) e o
            `.atendimento-chat-shell` tentava se virar sozinho com uma altura
            fixa chutada (`lg:h-[calc(100dvh-154px)]`) — nunca soube que era
            irmã da caixa de ferramentas acima dela nem que o `.app-main`
            mantém o padding vertical em `lg` (só é zerado abaixo de 1024px;
            em `lg` fica de propósito, pra dar respiro ao redor do card
            arredondado da conversa — diferente do mobile "edge to edge").
            Resultado: a soma de tudo passava de `100dvh`, gerando rolagem
            na página inteira (pedido direto pra eliminar, comparando com o
            WhatsApp Web). Agora a aba fica com altura limitada em QUALQUER
            largura — sem escape pra `lg:h-auto` — e o `lg:h-[...]` extra
            subtrai também o padding vertical de `.app-main` nesse breakpoint
            (`lg:p-8` = 2rem de cada lado = 4rem no total) já que ele
            continua existindo ali. O `.atendimento-chat-shell` (WhatsAppLeadsSim)
            passou de altura fixa pra `lg:flex-1 lg:min-h-0`, dividindo esse
            espaço já correto via flexbox em vez de mais um número mágico.

            Achado real, 03/09/2026 (TASK-0221): o "respiro" de `lg:p-8` em
            `.app-main` (que motivava a subtração extra de `4rem` só em `lg`,
            acima) foi removido — `.app-main.app-main--atendimento` agora
            zera padding em qualquer largura (index.css), pedido direto do
            dono do produto pra página ocupar 100% da tela em desktop
            também, sem cartão flutuante. Sem mais padding pra cancelar, a
            mesma fórmula da TASK-0162 (sem a subtração extra) já serve pra
            qualquer largura — removida a variante `lg:` diferente. */}
        {canSeeConversations && <div className={activeTab === 'whatsapp' ? 'flex flex-col h-[calc(100dvh-var(--atendimento-header-h,0px))]' : 'hidden'}>
          <AtendimentoWorkspaceFrame>
          <WhatsAppLeadsSim
            key={activeTenant.id}
            knowledgeBase={knowledgeBase}
            activeTenant={activeTenant}
            onSaveTranscript={(item) => {
              setSavedTranscripts((prev) => [item, ...prev]);
              showToast('Atendimento salvo no histórico');
            }}
            onAddNewLead={(newLead) => {
              setLeads((prev) => [newLead, ...prev]);
              showToast(`Lead ${newLead.name} cadastrado no CRM`);
            }}
            onDeleteLead={handleDeleteLead}
            escalationsPendingCount={escalations.filter((e) => !e.resolved && e.status !== 'archived').length}
            // TASK-0187 (pedido direto, 01/09/2026): antes só o número
            // agregado chegava aqui — o alerta de escalonamento específico
            // de UMA conversa aberta só existia como um evento SSE
            // transitório (aiReplyStatusByPhone, some sozinho em 9s, real
            // incidente relatado: "não consigo perceber" quando o revisor
            // trava a resposta ou vira escalonamento). Agora a lista real
            // (persistida) desce inteira, pra WhatsAppLeadsSim conseguir
            // achar e manter visível o escalonamento aberto do lead atual.
            escalations={escalations}
            onGoToEscalations={() => handleSetActiveTab('escalations')}
            onGoToAgenda={canSeeAgenda ? () => handleSetActiveTab('agenda') : undefined}
            onGoToCrm={canSeeCrm ? () => handleSetActiveTab('crm') : undefined}
            onGoToFinancial={canSeeFinancial ? () => { setFinancialPreselectedLead(null); handleSetActiveTab('financial'); } : undefined}
            onOpenContactFinance={canSeeFinancial ? handleNavigateToFinancial : undefined}
            onFinanceChanged={canSeeFinancial ? refreshFinance : undefined}
            financeDataStatus={canSeeFinancial ? financeDataStatus : undefined}
            openLeadPhone={whatsAppOpenLead?.phone}
            openLeadRequestId={whatsAppOpenLead?.requestId}
            onThreadOpenChange={setIsMobileWhatsAppThreadOpen}
            financialModuleEnabled={canSeeFinancial}
            onAddTransaction={handleAddTransaction}
            transactions={tenantTransactions}
            operatorName={currentUser?.name}
            closeThreadSignal={closeThreadSignal}
            pendingConversasAction={pendingConversasAction}
            onPendingConversasActionHandled={() => setPendingConversasAction(null)}
            onToast={showToast}
            onSelectTab={handleSetActiveTab}
            canSeeGrowth={canSeeGrowth}
            canManageAgent={canManageAgent}
            canSeeCatalog={canSeeCatalog}
            canSeeQuality={canSeeQuality}
            canSeeSystemLogs={canSeeSystemLogs}
            canSeeBroadcast={canSeeBroadcast}
            canSeeAlerts={canSeeAlerts}
            canSeeSaasMaster={canSeeSaasMaster}
            tenants={tenants}
            onSelectTenant={handleSelectTenant}
            onLogout={handleLogout}
          />
          </AtendimentoWorkspaceFrame>
                </div>}
        {activeTab === 'crm' && canSeeCrm && (
          <OperationsModuleFrame title="CRM e Vendas" eyebrow="Relacionamento comercial" description="Acompanhe oportunidades, clientes e próximas ações em uma visão conectada ao atendimento." accent="blue" compact>
          <Suspense fallback={<TabLoadingFallback />}>
            <CrmWorkspace
              leads={leads}
              onUpdateLead={handleUpdateLead}
              onDeleteLead={handleDeleteLead}
              onClearAllLeads={() => {
                setLeads([]);
                showToast('Leads limpos do CRM');
              }}
              currentUser={currentUser || GUEST_USER}
              onNavigateToFinancial={handleNavigateToFinancial}
              escalations={escalations}
              transactions={tenantTransactions}
              onGoToEscalations={() => handleSetActiveTab('escalations')}
            />
          </Suspense>
          </OperationsModuleFrame>
        )}
        {activeTab === 'agenda' && canSeeAgenda && (
          <OperationsModuleFrame
            title="Agenda"
            eyebrow="Vendas e atendimento"
            description="Transforme oportunidades em horários confirmados e acompanhe a próxima ação comercial."
            accent="green"
            compact
            hideHeader
          >
          <Suspense fallback={<TabLoadingFallback />}>
            <AgendaWorkspace
              transactions={tenantTransactions}
              onAddTransaction={handleAddTransaction}
              onUpdateTransactionStatus={handleUpdateTransactionStatus}
              onDeleteTransaction={handleDeleteTransaction}
              leads={leads}
              currentUser={currentUser || GUEST_USER}
              currency={activeTenant.currency}
              locale={activeTenant.locale}
              financialModuleEnabled={canSeeFinancial}
              onToast={showToast}
              catalogProducts={knowledgeBase.products}
            />
          </Suspense>
          </OperationsModuleFrame>
        )}
        {activeTab === 'financial' && canSeeFinancial && (
          <OperationsModuleFrame
            title="Financeiro"
            eyebrow="Caixa e recebimentos"
            description="Acompanhe receitas, despesas e cobranças em aberto em uma área dedicada."
            accent="blue"
            compact
            hideHeader
          >
          <Suspense fallback={<TabLoadingFallback />}>
            <FinancialWorkspace
              key={`${activeTenant.id}:${financialPreselectedLead?.lead.id || 'all'}`}
              transactions={tenantTransactions}
              preselectedLead={financialPreselectedLead?.tenantId === activeTenant.id ? financialPreselectedLead.lead : null}
              dataStatus={financeDataStatus}
              onRefresh={refreshFinance}
              onClearContact={() => setFinancialPreselectedLead(null)}
              onOpenConversation={canSeeConversations ? (phone) => {
                setWhatsAppOpenLead({ phone, requestId: Date.now() });
                handleSetActiveTab('whatsapp');
              } : undefined}
              onAddTransaction={handleAddTransaction}
              onUpdateTransactionStatus={handleUpdateTransactionStatus}
              onDeleteTransaction={handleDeleteTransaction}
              leads={leads}
              currentUser={currentUser || GUEST_USER}
              currency={activeTenant.currency}
              locale={activeTenant.locale}
              onToast={showToast}
              recurringExpenses={recurringExpenses}
              onAddRecurringExpense={handleAddRecurringExpense}
              onToggleRecurringExpense={handleToggleRecurringExpense}
              onDeleteRecurringExpense={handleDeleteRecurringExpense}
            />
          </Suspense>
          </OperationsModuleFrame>
        )}
        {activeTab === 'attribution' && canSeeGrowth && (
          <Suspense fallback={<TabLoadingFallback />}>
            <AdAttributionCAPI
              leads={leads}
              onTriggerCAPIEvent={(lead, eventName) => {
                showToast(`Evento Meta CAPI [${eventName}] enviado para ${lead.name}`);
              }}
              onAddNewAttributedLead={(newLead) => {
                setLeads((prev) => [newLead, ...prev]);
                showToast(`Lead ${newLead.name} adicionado via simulador CAPI`);
              }}
            />
          </Suspense>
        )}

        {activeTab === 'knowledge' && canManageAgent && !kbLoaded && (
          <div className="p-6 text-sm text-slate-400">Carregando base de conhecimento…</div>
        )}

        {activeTab === 'knowledge' && canManageAgent && kbLoaded && (
          <Suspense fallback={<TabLoadingFallback />}>
          <AgentKnowledgeBaseView
            knowledgeBase={knowledgeBase}
            activeTenantId={activeTenant.id}
            canManageWhatsAppConnection={canSeeAdminTools}
            usesPublishedKnowledgeBase
            businessHours={businessHours}
            onSaveBusinessHours={async (updatedHours) => {
              try {
                const res = await apiFetch('/api/business-hours', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ businessHours: updatedHours }),
                });
                if (!res.ok) throw new Error(`HTTP ${res.status}`);
                setBusinessHours(updatedHours);
                showToast('Horário de funcionamento salvo!');
                return true;
              } catch (err) {
                console.error('Falha ao salvar horário de funcionamento no backend:', err);
                showToast('Não foi possível salvar o horário — o agendamento automático pode continuar usando o horário antigo. Tente novamente.');
                return false;
              }
            }}
            canUseBusinessTemplates={canSeeSaasMaster}
            publicCatalogSlug={activeTenant.slug}
            onGoToWhatsAppSim={() => handleSetActiveTab('whatsapp')}
            // Pedido real do saas_admin (18/08/2026): os "Modelos de Negócio
            // Prontos" são fixos em código — isso deixa carregar a Base de
            // Conhecimento REAL de outro tenant como ponto de partida pra
            // configurar um tenant novo. Só saas_admin vê essa opção (outras
            // tenants são dado de outro cliente); a rota no backend também
            // exige esse papel.
            copyableTenants={canSeeSaasMaster ? tenants.filter((t) => t.id !== activeTenant.id) : []}
            onFetchTenantKnowledgeBase={async (sourceTenantId) => {
              try {
                const res = await apiFetch(`/api/admin/tenants/${encodeURIComponent(sourceTenantId)}/knowledge-base`);
                if (!res.ok) {
                  const data = await res.json().catch(() => null);
                  showToast(data?.error || 'Não foi possível carregar a base de conhecimento desse tenant.');
                  return null;
                }
                const data = await res.json();
                return data.knowledgeBase as AgentKnowledgeBase;
              } catch (err) {
                console.error('Falha ao buscar base de conhecimento de outro tenant:', err);
                showToast('Não foi possível carregar a base de conhecimento desse tenant. Tente de novo.');
                return null;
              }
            }}
          />
          </Suspense>
        )}

        {activeTab === 'catalog' && canSeeCatalog && (
          <Suspense fallback={<TabLoadingFallback />}>
          <PublicCatalogSettings
            tenantSlug={activeTenant.slug}
            tenantName={activeTenant.name}
            products={knowledgeBase.products || []}
            activeProductCount={(knowledgeBase.products || []).filter((product) => product.active !== false).length}
            onGoToKnowledgeBase={() => handleSetActiveTab('knowledge')}
            onGoToConversation={(phone) => {
              setWhatsAppOpenLead({ phone, requestId: Date.now() });
              handleSetActiveTab('whatsapp');
            }}
          />
          </Suspense>
        )}

        {activeTab === 'system_logs' && canSeeSystemLogs && (
          <OperationsModuleFrame title="Logs do Sistema" eyebrow="Auditoria técnica" description="Incidentes técnicos por empresa, com recorrência e sugestões para decisão humana — sem alertas automáticos." accent="blue">
            <Suspense fallback={<TabLoadingFallback />}>
              <SystemLogsPanel
                incidents={systemIncidents}
                isLoading={systemLogsLoading}
                onRefresh={refreshSystemIncidents}
                onReview={(id) => void updateSystemIncident(id, 'review')}
                onResolve={(id, note) => void updateSystemIncident(id, 'resolve', note)}
                onArchive={(id) => void updateSystemIncident(id, 'archive')}
                onRestore={(id) => void updateSystemIncident(id, 'restore')}
              />
            </Suspense>
          </OperationsModuleFrame>
        )}

        {activeTab === 'broadcast' && canSeeBroadcast && (
          <OperationsModuleFrame title="Disparo em Massa" eyebrow="Marketing via WhatsApp" description="Campanhas de disparo com aquecimento guiado, deduplicação e integração com o Atendimento." accent="blue">
            <Suspense fallback={<TabLoadingFallback />}>
              <BroadcastAdminPanel tenantName={activeTenant?.name} />
            </Suspense>
          </OperationsModuleFrame>
        )}

        {activeTab === 'alerts' && canSeeAlerts && (
          <OperationsModuleFrame title="Notificações" eyebrow="Painel de comando" description="Escolha quais alertas chegam pro seu WhatsApp e quais mensagens automáticas a plataforma manda pros seus clientes — o quê, quando e se quer enviar." accent="blue" compact>
            <Suspense fallback={<TabLoadingFallback />}>
              <NotificationsSettingsPanel />
            </Suspense>
          </OperationsModuleFrame>
        )}

        {activeTab === 'escalations' && (
          // TASK-0319 (pedido direto, print anotado — "tira o cabeçalho
          // duplo, coloca a descrição de cima no de baixo"): `EscalationsPanel`
          // já renderiza o próprio `<header>` (título + descrição + filtros),
          // igual Agenda/Financeiro fazem com `AgendaFinanceiroCenter`/
          // `FinancialWorkspace` — mesmo `hideHeader` usado lá. A descrição
          // deste frame ("Resolva pendências...") migrou pro header interno
          // do EscalationsPanel em vez de sumir.
          <OperationsModuleFrame title="Escalonamentos" eyebrow="Decisões humanas" description="Resolva pendências e retome a conversa no ponto exato em que a operação precisa de você." accent="green" compact hideHeader>
          <Suspense fallback={<TabLoadingFallback />}>
          <EscalationsPanel
            escalations={escalations}
            onResolve={handleResolveEscalation}
            onDelete={handleDeleteEscalation}
            onAssignSelf={handleAssignEscalationToSelf}
            onSubmitOperatorReply={handleSubmitOperatorReply}
            onGenerateReplySuggestion={handleGenerateReplySuggestion}
            onReplySuggestionFeedback={handleReplySuggestionFeedback}
            onResolvePayment={handleResolvePaymentEscalation}
            onApproveAndSend={handleApproveAndSendEscalation}
            onRestore={handleRestoreEscalation}
            onPermanentDelete={currentUser?.role === 'saas_admin' ? handlePermanentlyDeleteEscalation : undefined}
            onGoToConversation={(phone) => {
              setWhatsAppOpenLead({ phone, requestId: Date.now() });
              handleSetActiveTab('whatsapp');
            }}
                    />
          </Suspense>
          </OperationsModuleFrame>
        )}
        {activeTab === 'quality' && canSeeQuality && (
          <OperationsModuleFrame title="Qualidade da IA" eyebrow="Aprendizado operacional" description="Transforme revisões humanas em regras e melhorias consistentes para o atendimento." accent="green">
            <Suspense fallback={<TabLoadingFallback />}>
              <QualityAuditCenter onToast={showToast} />
            </Suspense>
          </OperationsModuleFrame>
        )}
        </LazyTabErrorBoundary>
      </main>

      {/* Login / Switch Profile Modal */}
      <LoginModal
        isOpen={isLoginModalOpen || !currentUser}
        isForcedLogin={!currentUser}
        onClose={() => {
          if (currentUser) setIsLoginModalOpen(false);
        }}
        onLogin={(usr) => {
          // TASK-0311 (TASK-0249 item 1): a sessão já chega via cookie
          // httpOnly no próprio `Set-Cookie` da resposta de login — não
          // existe mais token pro frontend guardar/repassar.
          setCurrentUser(usr);
          setIsSaasSessionConfirmed(usr.role === 'saas_admin');
          setIsLoginModalOpen(false);
          showToast(`Bem-vindo, ${usr.name}!`);
        }}
      />

      <ChangePasswordModal
        isOpen={isChangePasswordModalOpen}
        onClose={() => setIsChangePasswordModalOpen(false)}
      />

    </div>
  );
};

export default App;
