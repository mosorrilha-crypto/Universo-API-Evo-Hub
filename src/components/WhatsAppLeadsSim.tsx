import type { FinanceDataStatus } from './financial/FinanceDashboard';
import { financeContactKey } from '../lib/financeDashboard';
import { AtendimentoToday } from './chat/AtendimentoToday';
import { ResolveTodayCase } from './chat/ResolveTodayCase';
import { ManualFollowUp } from './owner-panel/ManualFollowUp';
import type { TodayResolutionAnchor } from '../lib/atendimentoToday';
import { useAtendimentoMobileChat } from '../hooks/useAtendimentoMobileChat';
import { AiReadinessBadge } from './chat/AiReadinessBadge';
import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react';
import { LeadInfo, TranscriptionResult, SavedTranscriptItem, ChatMessage, FullConversationAnalysis, AgentKnowledgeBase, Tenant, type ActiveTab, type ContactAgentContext, type ContactJourneyEvent, type EscalationInfo, type FinancialTransaction, type PaymentMethod, type PaymentStatus } from '../types';
import { blobToBase64, createSpeechAudioBlob } from '../utils/audioUtils';
import { apiFetch, getTenantOverride } from '../lib/apiClient';
import { useEscalationPage } from '../hooks/useEscalationPage';
import { formatChatDateLabel, isNewChatDateGroup } from '../lib/chatDate';
import { REENGAGEMENT_HINT } from '../lib/reengagementHint';
import { labelColorClasses, avatarColorClasses, getInitials } from '../utils/leadDisplay';
import { ConversationAnalysisPanel, type HintReplyResult, type AskAiResult } from './ConversationAnalysisPanel';
import { ContactContextPanel, type OperatorMemoryEditPayload } from './ContactContextPanel';
import { ForwardMessageModal } from './chat/ForwardMessageModal';
import { ImageLightboxModal } from './chat/ImageLightboxModal';
import { LeadListRow } from './chat/LeadListRow';
import { QuickRepliesMenu } from './chat/QuickRepliesMenu';
import { AddLeadModal } from './leads/AddLeadModal';
import { ManualAppointmentModal } from './leads/ManualAppointmentModal';
import { ManageLabelsModal, type LabelCatalogEntry } from './leads/ManageLabelsModal';
import { StatusModal } from './status/StatusModal';
import { UpcomingEventsPanel, type UpcomingEvent } from './calendar/UpcomingEventsPanel';
import { AutoResizeTextarea } from './AutoResizeTextarea';
import { ContractModal } from './contracts/ContractModal';
import { ReopenConversationModal } from './owner-panel/ReopenConversationModal';
import { ConversationContextSidebar } from './owner-panel/ConversationContextSidebar';
import type { ContactProfileData } from './owner-panel/ownerPanelTypes';
import { useAppPreferences } from '../contexts/AppPreferencesContext';
import { interpolate } from '../i18n/translations';
import { usePushNotifications } from '../hooks/usePushNotifications';
import {
  Play,
  Sparkles,
  Loader2,
  User,
  Clock,
  Send,
  AlertCircle,
  RefreshCw,
  Lock,
  Image as ImageIcon,
  Calendar as CalendarIcon,
  CalendarPlus,
  FileText,
  MapPin,
  Mic,
  Wallet,
  Volume2,
  Paperclip,
  Check,
  CheckCheck,
  Bot,
  IdCard,
  UserCheck,
  Search,
  Smile,
  MoreVertical,
  Filter,
  PanelRightOpen,
  PanelRightClose,
  X,
  CircleDashed,
  Trash2,
  Reply,
  Forward,
  Tag,
  Plus,
  Pin,
  PinOff,
  Archive,
  ArchiveRestore,
  Bell,
  BellOff,
  BellRing,
  Mail,
  ChevronUp,
  ChevronDown,
  ArrowLeft,
  ArrowDown,
  Ban,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Phone,
  Settings,
  Video,
  Copy,
  Megaphone,
  MessageCircle,
  Receipt,
  Kanban,
  Moon,
  Sun,
  Layers,
  Target,
  Brain,
  Link2,
  ShieldCheck,
  ScrollText,
  Radio,
  Settings2,
  LogOut,
  Globe
} from 'lucide-react';
import { TransactionDialog } from './financial/TransactionDialog';

// Só placeholders/exemplos pro operador do segmento beauty_studio — texto
// livre, não um enum fixo. O operador pode digitar qualquer coisa.
const BEAUTY_STUDIO_LABEL_SUGGESTIONS = [
  'Interesada en pestañas',
  'Interesada en cejas',
  'Interesada en labios',
  'Precio informado',
  'Duda sobre dolor',
  'Seña pendiente',
  'Comprobante recibido',
  'Turno confirmado',
];

// Item 3 do checklist visual (issue #100): emoji picker de verdade no
// composer, no lugar do botão de emoji que era só decoração (sem onClick).
// Curadoria curta de emojis de uso comum num atendimento (saudação,
// confirmação, agradecimento) — não é o teclado de emoji completo do
// sistema operacional, mas cobre o uso real de digitação de mensagens.
const COMPOSER_EMOJIS = [
  '😀', '😁', '😂', '🤣', '😊', '😉', '😍', '😘', '🥰', '😎',
  '🤔', '😅', '😢', '😭', '😮', '😴', '🙄', '😬', '🤗', '🥳',
  '👍', '👎', '🙏', '👏', '🙌', '💪', '🤝', '✌️', '👌', '🤞',
  '❤️', '💚', '💛', '💙', '💜', '🖤', '💕', '✨', '🎉', '🔥',
  '💇', '💅', '💄', '✂️', '💇‍♀️', '👄', '👁️', '💆', '🌸', '🌟',
  '✅', '❌', '⏰', '📅', '📍', '💰', '💳', '📷', '📄', '❓',
];

// Botão "Gerar Contrato" (pedido real, 15/08/2026): o modelo de contrato em
// ContractModal.tsx é o texto fixo específico da Clic Piscinas (compra-venda
// de piscina) — não faz sentido nenhum aparecer pra outros tenants (ex: a
// Monique, que vende serviço de estética, não piscina). Decisão explícita
// do dono do produto: só a Clic Piscinas por agora; generalizar pra modelo
// por tenant fica pra quando outro tenant precisar de contrato de verdade.
const CLIC_PISCINAS_TENANT_ID = '45dbb383-522e-400b-9804-0ea65f589d40';

// TASK-0267 (pedido direto, "gostaria de uma nova aba na ficha ia com os
// escalonamentos deste lead para facilitar a tomada de decisão") — mesmas
// legendas/cores já usadas em EscalationsPanel.tsx (fila geral de
// Pendências), reaplicadas aqui numa versão compacta e escopada a UM
// contato só, sem duplicar o componente inteiro.
const ESCALATION_STATUS_META: Record<NonNullable<EscalationInfo['status']> | 'default', { label: string; className: string }> = {
  open: { label: 'Sem responsável', className: 'border-amber-500/30 bg-amber-500/10 text-amber-200' },
  assigned: { label: 'Em atendimento', className: 'border-sky-500/30 bg-sky-500/10 text-sky-200' },
  awaiting_customer: { label: 'Aguardando cliente', className: 'border-violet-500/30 bg-violet-500/10 text-violet-200' },
  resolved: { label: 'Resolvido', className: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200' },
  archived: { label: 'Arquivado', className: 'border-slate-600 bg-slate-800 text-slate-300' },
  default: { label: 'Sem responsável', className: 'border-amber-500/30 bg-amber-500/10 text-amber-200' },
};
const ESCALATION_PRIORITY_META: Record<NonNullable<EscalationInfo['priority']>, { label: string; className: string }> = {
  critical: { label: 'Crítica', className: 'border-rose-500/30 bg-rose-500/10 text-rose-200' },
  high: { label: 'Alta', className: 'border-amber-500/30 bg-amber-500/10 text-amber-200' },
  medium: { label: 'Média', className: 'border-sky-500/30 bg-sky-500/10 text-sky-200' },
  low: { label: 'Baixa', className: 'border-slate-600 bg-slate-800 text-slate-300' },
};

interface WhatsAppLeadsSimProps {
  onSaveTranscript: (item: SavedTranscriptItem) => void;
  knowledgeBase?: AgentKnowledgeBase;
  activeTenant?: Tenant;
  onAddNewLead?: (newLead: any) => void;
  onDeleteLead?: (leadId: string) => void;
  /** Contador de escalonamentos pendentes (não resolvidos) do tenant — pro atalho na caixa de ferramentas do operador, mesmo dado que já alimenta o badge da aba "Escalonamentos" no Header. */
  escalationsPendingCount?: number;
  /** Escalonamentos do contato só quando o Atendimento está visível. */
  escalationLookupEnabled?: boolean;
  escalationRevision?: number;
  /** Troca a aba ativa do app pra "Escalonamentos" — pedido real do operador: ter um atalho aqui, sem precisar navegar pela barra de abas do topo. */
  onGoToEscalations?: () => void;
  /** Telefone de um lead pra abrir a conversa dele automaticamente — usado pelo botão "Voltar pra conversa" no card de Escalonamento (App.tsx troca a aba pra "whatsapp" e passa o telefone aqui). */
  onOpenTodayConversation?: (phone: string) => void;
  openLeadPhone?: string;
  /** Muda a cada clique em "Voltar pra conversa", mesmo pro mesmo telefone — garante que clicar de novo no mesmo lead depois de já ter navegado manualmente reabra a conversa mesmo assim. */
  openLeadRequestId?: number;
  /** Avisa App.tsx sempre que mobileThreadOpen mudar — usado pra esconder o
   * cabeçalho global (Header.tsx: marca "Universo", seletor de idioma/tema)
   * e o cabeçalho fino do Atendimento enquanto uma conversa está aberta no
   * mobile (pedido direto, 29/08/2026, com print comparando ao app real do
   * WhatsApp: "esse menu e cabeçalho não precisa em cima"). No desktop as
   * três colunas ficam sempre visíveis, então isso não afeta nada lá. */
  onThreadOpenChange?: (open: boolean) => void;
  /** TASK-0269 (pedido direto): atalho pra Agenda completa (mesma aba do
      menu superior) direto do cabeçalho da conversa aberta no mobile — antes
      só existia como botão `hidden lg:flex` (CalendarPlus, cadastro manual de
      agendamento), então no celular o operador não tinha nenhum acesso à
      Agenda sem sair da conversa e navegar pela barra de abas. Troca a aba
      ativa do app pra "agenda" (mesmo padrão de `onGoToEscalations`). App.tsx
      só passa esta prop quando o usuário logado tem permissão pra ver a
      Agenda (`canSeeAgenda`) — se vier `undefined`, o botão nem aparece. */
  onGoToAgenda?: () => void;
  /** TASK-0301 (pedido direto): CRM/Agenda/Financeiro saíram do menu
      superior (Header.tsx) — Atendimento virou a tela padrão do sistema e
      esses módulos só ficam acessíveis por dentro dele agora. Mesmo padrão
      de onGoToAgenda/onGoToEscalations: App.tsx só passa a prop quando o
      usuário logado tem permissão pra ver o módulo (canSeeCrm/
      canSeeFinancial) — se vier undefined, o atalho correspondente na
      gaveta "Ferramentas" (toolbarSettingsBody) nem aparece. */
  onGoToCrm?: () => void;
  onGoToFinancial?: () => void;
  onOpenContactFinance?: (lead: LeadInfo) => void;
  onFinanceChanged?: () => void;
  financeDataStatus?: FinanceDataStatus;
  /** TASK-0284: libera o item "Marcar como comprovante" no menu "⋮" das
      mensagens de imagem — App.tsx passa canSeeFinancial (mesmo flag que
      controla a aba Financeiro). Sem isso, nunca oferece a ação. */
  financialModuleEnabled?: boolean;
  /** Cria a transação financeira do caminho avulso do comprovante — App.tsx
      passa handleAddTransaction, a mesma função já usada pelo Financeiro. */
  onAddTransaction?: (tx: FinancialTransaction) => Promise<boolean>;
  /** TASK-0410 (pedido direto: "os pagamentos desta cliente devem ficar
      registrados na ficha e sincronizados com o financeiro") — lista
      completa do tenant (mesmo estado já usado pelo Financeiro/Agenda em
      App.tsx); filtrada por telefone aqui pra alimentar o card "Pagamentos"
      da Ficha do Contato, sem endpoint novo nem fetch duplicado. */
  transactions?: FinancialTransaction[];
  /** Nome do operador logado, só pra atribuição no lançamento avulso criado a partir de um comprovante. */
  operatorName?: string;
  /** TASK-0290 (pedido direto, print do botão "voltar" do Android circulado:
      "esse botão minimiza o aplicativo e não volta as páginas dentro do
      aplicativo") — App.tsx empilha uma entrada de histórico (History API)
      quando a conversa abre no mobile, e usa este contador (mesmo padrão de
      `openLeadRequestId`: muda de valor mesmo pro "mesmo" pedido, pra
      disparar o efeito de novo) pra mandar fechar a conversa quando o botão
      físico/gesto de voltar do Android for pressionado — sem isso, App.tsx
      não tem nenhuma forma de fechar a conversa que este componente controla
      internamente (`mobileThreadOpen`). */
  closeThreadSignal?: number;
  /** TASK-0326 — ação disparada de fora (App.tsx/AtendimentoSecondaryNav,
      barra de Pendências/Agenda) que este componente deve executar 1 vez
      assim que "Conversas" ficar ativa: 'openTools' abre a gaveta de
      Ferramentas. (Havia também 'openAgenda', que reabria o popup rápido
      de próximos eventos — removido na TASK-0343 quando a Agenda virou
      página completa em todo lugar no mobile: `AtendimentoSecondaryNav`
      agora navega direto pra `activeTab === 'agenda'`, igual ao botão
      "Agenda" da barra inferior local, em vez de voltar pra Conversas e
      reabrir o popup.) `onPendingConversasActionHandled` avisa App.tsx
      que já processou, pra ele zerar o sinal (mesmo padrão de
      `openLeadRequestId`/`closeThreadSignal`). */
  pendingConversasAction?: 'openTools' | null;
  onPendingConversasActionHandled?: () => void;
  /** TASK-0292 — confirmação/erro do botão "Ressincronizar" da Ficha do
      Contato (agendamento desatualizado). Mesmo `showToast` já usado em
      App.tsx/AgendaFinanceiroCenter; opcional pra não quebrar quem ainda não
      passa essa prop. */
  onToast?: (message: string) => void;
  /** TASK-0331 (pedido direto, prints anotados): o menu "⋮" do cabeçalho
      (Header.tsx) foi eliminado — Crescimento, a lista de "Configurar"
      (Base de Conhecimento/Catálogo público/Qualidade/Logs do sistema/
      Disparo em Massa), Empresas, o seletor de Empresa ativa, Sair e
      Notificações push mudaram todos pra dentro da gaveta "Ferramentas"
      (toolbarSettingsBody, abaixo). `onSelectTab` é a navegação genérica
      (mesmo `setActiveTab` que Header.tsx já usava) — cada `canSee*` só
      libera o item correspondente quando App.tsx manda `true` (mesmos
      flags já usados pra gatear as próprias abas em App.tsx), replicando
      o mesmo gate que Header.tsx sempre teve. */
  onSelectTab?: (tab: ActiveTab) => void;
  canSeeGrowth?: boolean;
  canManageAgent?: boolean;
  canSeeCatalog?: boolean;
  canSeeQuality?: boolean;
  canSeeSystemLogs?: boolean;
  canSeeBroadcast?: boolean;
  /** Libera "Notificações" (número que recebe alertas operacionais via WhatsApp + preferência por tipo) dentro de "Configurações". */
  canSeeAlerts?: boolean;
  /** Libera o item "Empresas" (navega pra administração de tenants) dentro
      de "Configurações", e a caixa de troca rápida "Empresa ativa" — mesmo
      papel do antigo `canSeeSaasMaster` de Header.tsx. */
  canSeeSaasMaster?: boolean;
  tenants?: Tenant[];
  onSelectTenant?: (tenant: Tenant) => void;
  onLogout?: () => void;
}

// Carrega e exibe uma imagem real que o cliente mandou pelo WhatsApp (ex:
// comprovante de pagamento) — buscada via rota autenticada (nunca pública,
// pode conter dado sensível), em vez do placeholder genérico de antes.
const RealClientImage: React.FC<{ messageId: string; phone: string; retryableSource?: boolean; mediaStatus?: 'pending' | 'stored' | 'failed'; onOpen: (url: string) => void }> = ({ messageId, phone, retryableSource = true, mediaStatus, onOpen }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  // TASK-0392 (achado real: "as imagens não estão carregando", reproduzido
  // só no celular — desktop abria a MESMA mensagem normalmente): sem
  // acesso a devtools do aparelho, "Imagem indisponível" sozinho não dava
  // pra distinguir 404 (nada salvo) de falha de rede/timeout específica
  // daquele dispositivo. Guarda o motivo real (status HTTP ou a mensagem
  // do erro) pra aparecer na própria interface — e um botão de tentar de
  // novo, já que várias causas plausíveis (rede instável, timeout) são
  // transitórias e não precisam de recarregar a página inteira.
  const [failReason, setFailReason] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [retryingSource, setRetryingSource] = useState(false);

  const retryFromProvider = async (event: React.MouseEvent) => {
    event.stopPropagation();
    if (!retryableSource) {
      setRetryToken((token) => token + 1);
      return;
    }
    setRetryingSource(true);
    try {
      const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/messages/${encodeURIComponent(messageId)}/retry-media`, { method: 'POST' });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        setFailReason(payload?.error || `HTTP ${response.status}`);
      } else {
        setFailReason(null);
      }
      setRetryToken((token) => token + 1);
    } catch (error) {
      setFailReason(error instanceof Error ? error.message : 'falha ao buscar mídia');
    } finally {
      setRetryingSource(false);
    }
  };

  // TASK-0401 (achado real: imagens de lead confirmadas salvas no R2 — no
  // desktop abriam normalmente — mas continuavam "indisponíveis" no celular
  // mesmo depois de clicar "Tentar novamente"): a mensagem aparece na
  // conversa quase instantaneamente (via SSE), enquanto o download real
  // (buscar da Evolution/Meta + subir pro R2, TASK-0398) roda em paralelo e
  // pode levar mais alguns segundos — às vezes mais do que o operador espera
  // antes de tentar de novo manualmente uma única vez. `retryToken` também
  // dobra de auto-retry aqui: enquanto ele estiver dentro do tamanho de
  // `AUTO_RETRY_DELAYS_MS`, uma falha reagenda a tentativa sozinha (mostrando
  // só "Carregando imagem...", sem expor o estado de falha); só depois de
  // esgotar essas tentativas automáticas (~29s no total) é que aparece o
  // botão manual — que ainda existe pra qualquer atraso maior que isso.
  const AUTO_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000];
  const MEDIA_REQUEST_TIMEOUT_MS = 15_000;

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    let autoRetryTimer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const requestTimeout = setTimeout(() => controller.abort(), MEDIA_REQUEST_TIMEOUT_MS);
    const mediaUrl = `/api/media/${encodeURIComponent(messageId)}?attempt=${retryToken}`;
    setFailed(false);
    setFailReason(null);
    const scheduleRetryOrGiveUp = () => {
      if (retryToken < AUTO_RETRY_DELAYS_MS.length) {
        autoRetryTimer = setTimeout(() => { if (!cancelled) setRetryToken((t) => t + 1); }, AUTO_RETRY_DELAYS_MS[retryToken]);
      } else {
        setFailed(true);
      }
    };
    apiFetch(mediaUrl, { signal: controller.signal, cache: 'no-store' })
      .then((r) => {
        if (r.ok) return r.blob();
        if (!cancelled) setFailReason(`HTTP ${r.status}`);
        return null;
      })
      .then((blob) => {
        if (cancelled) return;
        if (!blob) { scheduleRetryOrGiveUp(); return; }
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((err) => {
        if (cancelled) return;
        setFailReason(err?.name === 'AbortError' ? 'tempo limite excedido' : err instanceof Error ? err.message : String(err));
        scheduleRetryOrGiveUp();
      });
    return () => { cancelled = true; controller.abort(); clearTimeout(requestTimeout); if (objectUrl) URL.revokeObjectURL(objectUrl); if (autoRetryTimer) clearTimeout(autoRetryTimer); };
  }, [messageId, retryToken, mediaStatus]);

  if (failed) {
    return (
      <div className="w-full min-h-[5rem] bg-slate-800 rounded-lg flex flex-col items-center justify-center gap-1 text-slate-500 text-[10px] p-2">
        <span>Imagem indisponível{failReason ? ` (${failReason})` : ''}</span>
        <button
          type="button"
          onClick={retryFromProvider}
          disabled={retryingSource}
          className="text-emerald-400 hover:text-emerald-300 underline underline-offset-2"
        >
          {retryingSource ? 'Buscando original...' : 'Baixar novamente do WhatsApp'}
        </button>
      </div>
    );
  }
  if (!url) {
    return <div className="w-full h-36 bg-slate-800 rounded-lg animate-pulse flex items-center justify-center text-slate-500 text-[10px]">{mediaStatus === 'pending' ? 'Processando imagem...' : 'Carregando imagem...'}</div>;
  }
  return (
    <div onClick={() => onOpen(url)} className="relative group rounded-lg overflow-hidden cursor-pointer">
      <img src={url} alt="Imagem enviada pelo lead" className="w-full h-36 object-cover group-hover:scale-105 transition-transform duration-300" />
      <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-semibold">
        <ImageIcon className="w-4 h-4 mr-1" /> Ampliar
      </div>
    </div>
  );
};

// Achado real em produção (15/08/2026, Clic Piscinas): o vídeo (primeiro
// contato, ou exemplo de produto) abria normalmente no WhatsApp real do
// lead, mas o painel nunca tocava nada — só um card estático "Vídeo
// enviado" (ver bloco `msg.type === 'file'` abaixo). Toca o vídeo de
// verdade agora, buscando o binário salvo sob o mesmo id da mensagem
// (GET /api/media/:messageId, mesmo mecanismo de RealClientImage acima).
// Mensagens antigas (enviadas antes desta correção) nunca tiveram o
// binário salvo — cai no aviso "Vídeo indisponível" em vez de travar
// carregando pra sempre.
const RealClientVideo: React.FC<{ messageId: string }> = ({ messageId }) => {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const MEDIA_REQUEST_TIMEOUT_MS = 15_000;

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    const controller = new AbortController();
    const requestTimeout = setTimeout(() => controller.abort(), MEDIA_REQUEST_TIMEOUT_MS);
    const mediaUrl = `/api/media/${encodeURIComponent(messageId)}?attempt=0`;
    apiFetch(mediaUrl, { signal: controller.signal, cache: 'no-store' })
      .then((r) => (r.ok ? r.blob() : null))
      .then((blob) => {
        if (cancelled) return;
        if (!blob) { setFailed(true); return; }
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; controller.abort(); clearTimeout(requestTimeout); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [messageId]);

  if (failed) {
    return <div className="w-full h-36 bg-slate-800 rounded-lg flex items-center justify-center text-slate-500 text-[10px]">Vídeo indisponível (mensagem antiga, salva antes do preview existir)</div>;
  }
  if (!url) {
    return <div className="w-full h-36 bg-slate-800 rounded-lg animate-pulse flex items-center justify-center text-slate-500 text-[10px]">Carregando vídeo...</div>;
  }
  return <video src={url} controls preload="metadata" className="w-full max-h-64 rounded-lg bg-black" />;
};

export const WhatsAppLeadsSim: React.FC<WhatsAppLeadsSimProps> = ({
  onSaveTranscript,
  knowledgeBase,
  activeTenant,
  onThreadOpenChange,
  onAddNewLead,
  onDeleteLead,
  escalationsPendingCount = 0,
  escalationLookupEnabled = false,
  escalationRevision = 0,
  onGoToEscalations,
  onGoToAgenda,
  onGoToCrm,
  onGoToFinancial,
  onOpenContactFinance,
  onFinanceChanged,
  financeDataStatus,
  closeThreadSignal,
  pendingConversasAction,
  onPendingConversasActionHandled,
  onOpenTodayConversation,
  openLeadPhone,
  openLeadRequestId,
  financialModuleEnabled,
  onAddTransaction,
  transactions,
  operatorName,
  onToast,
  onSelectTab,
  canSeeGrowth,
  canManageAgent,
  canSeeCatalog,
  canSeeQuality,
  canSeeSystemLogs,
  canSeeBroadcast,
  canSeeAlerts,
  canSeeSaasMaster,
  tenants = [],
  onSelectTenant,
  onLogout,
}) => {
  const { t, language, setLanguage, theme, setTheme } = useAppPreferences();
  const isSpanish = language === 'es';
  // TASK-0331 — Notificações push mudaram do Header.tsx (menu ⋮, eliminado)
  // pra dentro da gaveta Ferramentas. Mesmo hook (usePushNotifications,
  // extraído no TASK-0284 exatamente pra ser reaproveitado em mais de um
  // lugar sem duplicar a lógica de ativar/desativar) — cada instância só
  // reflete o mesmo estado real do navegador, seguro chamar aqui de novo.
  const { pushEnabled, pushBusy, pushError, togglePush } = usePushNotifications();
  useEffect(() => {
    if (pushError) onToast?.(pushError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pushError]);
  const [isSettingsMenuOpen, setIsSettingsMenuOpen] = useState(false);
  // Bug real em produção (12/08/2026): sem cache local (navegador novo, aba
  // anônima, ou depois de limpar dados do site), essa lista caía pro
  // conjunto inteiro de leads fictícios de demonstração — e como os leads
  // reais (buscados em App.tsx e sincronizados de volta nesta mesma chave)
  // só são ADICIONADOS, nunca removidos, os fictícios ficavam misturados
  // com clientes reais pra sempre. Começa vazia agora.
  // Bug real relatado (18/08/2026): esta lista usava a MESMA chave global
  // 'saas_crm_leads' que App.tsx usa pra um formato de dado diferente (CRM),
  // e nenhuma delas era separada por tenant — trocar de empresa no seletor
  // (saas_admin) e atualizar a página podia mostrar, por um instante,
  // contatos reais de OUTRO tenant (chave própria + por tenant corrige).
  // Achado real de auditoria (CodeQL, "Clear text storage of sensitive
  // information"): esse cache guardava nome, telefone e o histórico
  // completo de mensagens de clientes reais em localStorage sem nenhuma
  // criptografia. Servia só pra pintura instantânea (nenhum caminho de
  // fallback real depende dele — ver fetchRealConversations), então a
  // correção foi parar de gravar/ler em vez de tentar reduzir campos (o
  // sink continuaria existindo) ou cifrar no cliente (a chave ficaria no
  // próprio JS, não protege de verdade). Lista começa vazia e é populada
  // pelo fetch real (/api/conversations) a cada carregamento/troca de tenant.
  const [leads, setLeads] = useState<(LeadInfo & {
    textContent: string;
    messages: ChatMessage[];
    result?: TranscriptionResult;
    fullAnalysis?: FullConversationAnalysis;
    historyLoaded?: boolean;
    historyLoading?: boolean;
    lastMessageId?: string;
    /** TASK-0280 — timestamp ISO (não formatado) da mensagem mais antiga já carregada, usado como cursor pra buscar a página anterior ao rolar pra cima. `undefined` quando ainda não sabemos (nada carregado) ou quando não há mais nada antes (oldestLoadedIsFirstEver=true). */
    oldestLoadedMessageTimestamp?: string;
    /** TASK-0280 — timestamp ISO da mensagem mais nova já carregada, usado como cursor pra buscar só o que chegou de novo (SSE) sem reler a página inteira. */
    newestLoadedMessageTimestamp?: string;
    /** TASK-0280 — false quando a página mais antiga já carregada é o começo real da conversa (não precisa mais tentar buscar mensagens anteriores). undefined = ainda não sabemos. */
    hasMoreOlderMessages?: boolean;
    /** TASK-0280 — true enquanto busca a página anterior (rolagem pro topo), separado de historyLoading (que é só a carga inicial). */
    loadingOlderMessages?: boolean;
  })[]>([]);
  // Purga ativa, uma vez por montagem: navegadores que já usaram o painel
  // antes desta correção podem ter PII de cliente em texto puro gravada de
  // uma sessão anterior — sem isso, ela ficaria lá indefinidamente, já que
  // parar de escrever não apaga o que já foi escrito. Varre todos os
  // tenants (não só o ativo), não só o do logout (clearCachedTenantScopedData
  // em App.tsx continua existindo, mas só roda no logout).
  useEffect(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('saas_whatsapp_leads_')) localStorage.removeItem(key);
    }
  }, []);
  type PanelLead = (typeof leads)[number];
  const [activeLeadId, setActiveLeadId] = useState<string | null>(null);
  // No mobile (abaixo do breakpoint lg), lista e conversa não cabem lado a
  // lado como no desktop — achado real do Lucas: com a lista cheia, o
  // operador tinha que rolar por dezenas de conversas até chegar na caixa de
  // mensagem, porque as duas colunas sempre ficavam empilhadas e montadas ao
  // mesmo tempo (grid-cols-1). Alterna via classe CSS (não desmonta nenhuma
  // coluna) qual das duas aparece no mobile, igual ao WhatsApp mobile real;
  // no desktop (lg:flex fixo) as duas colunas continuam sempre visíveis.
  const [mobileThreadOpen, setMobileThreadOpen] = useState(false);
  useEffect(() => {
    onThreadOpenChange?.(mobileThreadOpen);
  }, [mobileThreadOpen, onThreadOpenChange]);
  // TASK-0290: fecha a conversa aberta no mobile quando App.tsx avisa que o
  // botão/gesto de voltar do Android foi acionado — mesmo efeito do botão
  // "voltar pra lista" já existente no cabeçalho (linha ~3790). O `useRef`
  // evita disparar no primeiro render (closeThreadSignal nasce `undefined`
  // ou 0, igual o valor inicial — só reage a uma mudança de verdade).
  const closeThreadSignalRef = useRef(closeThreadSignal);
  useEffect(() => {
    if (closeThreadSignal === undefined || closeThreadSignal === closeThreadSignalRef.current) return;
    closeThreadSignalRef.current = closeThreadSignal;
    setMobileThreadOpen(false);
    setMobileAnalysisOpen(false);
  }, [closeThreadSignal]);
  // Achado real em produção: a coluna 3 (Ficha IA) ficou hidden no mobile
  // (PR #70, evitava sobrepor a lista) mas o botão "Ver Ficha IA" continuou
  // visível e clicável lá, sem fazer nada — parecia quebrado. Este estado é
  // só do mobile: abre a mesma análise como um painel deslizante por cima
  // da conversa, sem mexer no showRightPanel (que continua controlando só a
  // coluna fixa do desktop).
  const [mobileAnalysisOpen, setMobileAnalysisOpen] = useState(false);
  // Contexto operacional redigido: leitura exclusiva, tenant-scoped e sem
  // poder de ação. O painel nunca usa memória para confirmar agenda/pagamento.
  const [contactContext, setContactContext] = useState<ContactAgentContext | null>(null);
  const [contactContextPhone, setContactContextPhone] = useState<string | null>(null);
  const [contactContextTenantId, setContactContextTenantId] = useState<string | null>(null);
  const [isContactContextLoading, setIsContactContextLoading] = useState(false);
  // TASK-0187 (pedido direto, 01/09/2026): "x pra fechar o contexto da
  // conversa quando ele aparece". Guarda uma assinatura (telefone + horário
  // da última atualização) em vez de só um booleano — fechar não vira um
  // opt-out permanente: assim que a IA gerar uma memória/decisão NOVA pra
  // esse lead (assinatura muda), a faixa volta a aparecer sozinha.
  const [dismissedContextSignature, setDismissedContextSignature] = useState<string | null>(null);
  const contactContextRequestRef = useRef(0);
  // Jornada do contato (histórico de agendamentos + mudanças de estágio do
  // CRM) — mesmo padrão de escopo por telefone+tenant do contactContext
  // acima, pra alimentar a timeline na Ficha do Contato.
  const [contactJourney, setContactJourney] = useState<ContactJourneyEvent[]>([]);
  const [contactJourneyPhone, setContactJourneyPhone] = useState<string | null>(null);
  const [contactJourneyTenantId, setContactJourneyTenantId] = useState<string | null>(null);
  const [isContactJourneyLoading, setIsContactJourneyLoading] = useState(false);
  const contactJourneyRequestRef = useRef(0);
  const [processingLeadId, setProcessingLeadId] = useState<string | null>(null);
  const [isAnalyzingConversation, setIsAnalyzingConversation] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Achado real em produção: o aviso de erro ficava preso na tela pra sempre —
  // "Tentar Novamente" sempre reanalisava a conversa com IA, mesmo quando o
  // que falhou foi outra coisa (ex: arquivar/fixar/silenciar conversa), e não
  // havia nenhum jeito de simplesmente dispensar o aviso. Guarda a ação que
  // realmente falhou pra retentar a coisa certa; undefined = sem retry
  // específico (cai no fallback de reanalisar), null = falha já resolvida
  // (não mostra botão de retry, só dispensar).
  const [errorRetryAction, setErrorRetryAction] = useState<(() => void) | null | undefined>(undefined);

  // Auto analysis toggle — cada análise consome tokens reais do Gemini (ver
  // tokenUsageStore.ts), inclusive só de abrir uma conversa pra dar uma
  // olhada (a primeira análise de uma conversa roda sem debounce nenhum, ver
  // useEffect abaixo). Padrão agora é DESLIGADO — análise só roda quando o
  // operador pedir (botão "Analisar IA") ou ligar isso explicitamente.
  // Persiste em localStorage pra respeitar a última escolha do operador.
  const [autoAnalyze, setAutoAnalyze] = useState(() => {
    const saved = localStorage.getItem('saas_auto_analyze_ia');
    return saved === null ? false : saved === 'true';
  });

  useEffect(() => {
    localStorage.setItem('saas_auto_analyze_ia', String(autoAnalyze));
  }, [autoAnalyze]);

  // WhatsApp Web Filter & Search States
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTabFilter, setActiveTabFilter] = useState<'all' | 'unread' | 'window_open' | 'window_closed'>('all');
  // Pedido direto (04/09/2026): ícone de filtro ao lado do ícone de Status,
  // abrindo uma lista com o filtro por janela de 24h — em vez de mais uma
  // pill disputando espaço na barra (ver TASK-0279, que já tinha rebaixado
  // "Fora das 24h" por esse motivo).
  const [isWindowFilterMenuOpen, setIsWindowFilterMenuOpen] = useState(false);
  // Achado real (05/09/2026, print do dono do produto): a fileira de pills
  // (Tudo/Não lidos/filtro de 24h/etiqueta) precisa de `overflow-x-auto` pra
  // rolar horizontalmente, mas o CSS de overflow força overflow-y pro mesmo
  // valor quando só um eixo é 'visible' — então qualquer popover `absolute`
  // ancorado num botão desta fileira ficava CORTADO verticalmente pelo
  // próprio container rolável (o estado abria certinho, só que invisível).
  // Por isso os dois popovers desta fileira (filtro de 24h e etiqueta) usam
  // `position: fixed` com coordenadas calculadas no clique, em vez de
  // `absolute` dentro da fileira.
  const windowFilterBtnRef = useRef<HTMLButtonElement>(null);
  const [windowFilterMenuPos, setWindowFilterMenuPos] = useState<{ top: number; left: number } | null>(null);
  const labelFilterBtnRef = useRef<HTMLButtonElement>(null);
  const [isLabelFilterMenuOpen, setIsLabelFilterMenuOpen] = useState(false);
  const [labelFilterMenuPos, setLabelFilterMenuPos] = useState<{ top: number; left: number } | null>(null);
  // Painel lateral de contexto do contato (Referência 1: 3 colunas ativas no desktop)
  const [showRightPanel, setShowRightPanel] = useState(() => (typeof window !== 'undefined' ? window.innerWidth >= 1200 : false));
  const [rightPanelTab, setRightPanelTab] = useState<'profile' | 'analysis' | 'escalations'>('profile');
  const [isReopenModalOpen, setIsReopenModalOpen] = useState(false);
  // Se o tenant ativo tem WABA (WhatsApp Business Account) configurado —
  // usado pra bloquear "Reabrir a conversa" já na página, antes de abrir o
  // modal, quando não há como enviar nenhum modelo de verdade (achado real
  // de auditoria: o botão continuava sempre clicável mesmo sem WABA, e o
  // aviso só aparecia depois de abrir o modal). Cacheado por tenant: a
  // disponibilidade de WABA depende da conta do tenant, não da conversa.
  const [reopenAvailability, setReopenAvailability] = useState<{ tenantId: string; wabaConfigured: boolean } | null>(null);

  // Item 2 do checklist visual (issue #100): flash breve na linha da lista
  // quando chega mensagem nova do cliente — mesmo em conversa que não está
  // aberta no momento, pra chamar atenção do operador na visão periférica.
  // Guarda os ids em flash; cada um se remove sozinho via setTimeout depois
  // de ~1.4s (duração da animação `animate-flash-new-message` no CSS).
  const [flashLeadIds, setFlashLeadIds] = useState<Set<string>>(new Set());

  // Etiquetas livres por conversa (tipo WhatsApp Business) — ver
  // server/services/conversationLabelStore.ts.
  const [labelFilter, setLabelFilter] = useState<string | null>(null);
  const [tenantLabelSuggestions, setTenantLabelSuggestions] = useState<string[]>([]);
  // TASK-0190 — achado real (01/09/2026): BEAUTY_STUDIO_LABEL_SUGGESTIONS é
  // texto fixo no código (não vem do catálogo do tenant), então excluir uma
  // dessas sugestões pelo X só apagava (sem efeito nenhum, já que nunca
  // existia linha correspondente em conversation_labels) e a sugestão
  // reaparecia imediatamente no próximo render — "as etiquetas não apagam no
  // x". Guardado por navegador+tenant (não é dado real de negócio, só
  // preferência de UI) pra filtrar essas sugestões já dispensadas.
  const dismissedDefaultSuggestionsKey = (tenantId: string) => `saas_dismissed_label_suggestions_${tenantId}`;
  const [dismissedDefaultSuggestions, setDismissedDefaultSuggestions] = useState<Set<string>>(() => {
    try {
      const saved = localStorage.getItem(dismissedDefaultSuggestionsKey(activeTenant.id));
      return saved ? new Set(JSON.parse(saved)) : new Set();
    } catch {
      return new Set();
    }
  });
  const [isLabelPickerOpen, setIsLabelPickerOpen] = useState(false);
  const [newLabelInput, setNewLabelInput] = useState('');
  // Tela "{isSpanish ? 'Gestionar etiquetas' : 'Gerenciar etiquetas'}" (pedido real, 20/08/2026) — renomear/apagar
  // uma etiqueta em todas as conversas do tenant de uma vez (ver
  // ManageLabelsModal e as rotas PATCH/DELETE /api/conversation-labels/:label).
  const [isLabelManagerOpen, setIsLabelManagerOpen] = useState(false);
  const [labelCatalog, setLabelCatalog] = useState<LabelCatalogEntry[]>([]);
  const [isLoadingLabelCatalog, setIsLoadingLabelCatalog] = useState(false);

  // Organização de conversas — arquivar, fixar, silenciar, não lida manual.
  // Metadados só do painel (ver server/services/conversationStore.ts).
  const [showArchived, setShowArchived] = useState(false);
  // Renderização progressiva da lista de conversas (fase 2 do achado "app
  // lento e travando", TASK-0450 fase 1 memoizou o cálculo/recálculo da
  // lista — isto aqui ataca o outro lado: ter até ~560 linhas no DOM de uma
  // vez só, mesmo as fora da tela, custa memória/pintura/reflow real.
  // Decisão de escopo: avaliei virtualização de verdade (react-window/
  // @tanstack/react-virtual, posicionamento absoluto + medição de altura
  // por linha) e descartei — linhas têm altura variável (etiquetas da
  // conversa podem quebrar em mais de uma linha), e sem um navegador real
  // pra validar visualmente neste sandbox, o risco de sobrepor/cortar
  // conteúdo na tela mais usada do sistema (atendimento ao vivo de tenant
  // pagante) não compensa o ganho extra sobre esta alternativa mais simples.
  // Em vez disso: renderiza só um lote inicial + carrega mais conforme o
  // operador rola a lista pra baixo (mesmo padrão de "infinite scroll" já
  // usado no histórico de mensagens — handleMessagesScroll). Zero mudança
  // de estrutura DOM/CSS das linhas existentes, risco bem menor.
  const CONVERSATION_LIST_BATCH_SIZE = 60;
  type ListScope = 'active' | 'archived' | 'phone' | 'catalog';
  type ListPage = { ids: string[]; nextOffset: number | null; loaded: boolean };
  const emptyListPage = (): ListPage => ({ ids: [], nextOffset: null, loaded: false });
  const [activeListPage, setActiveListPage] = useState<ListPage>(emptyListPage);
  const [archivedListPage, setArchivedListPage] = useState<ListPage>(emptyListPage);
  const [listLoading, setListLoading] = useState(false);
  const [archivedListLoading, setArchivedListLoading] = useState(false);
  const [listSearch, setListSearch] = useState('');
  const listViewRef = useRef({ search: '', filter: activeTabFilter, label: labelFilter, showArchived: false });
  listViewRef.current = { search: listSearch, filter: activeTabFilter, label: labelFilter, showArchived };
  const fetchListPageRef = useRef<((scope: ListScope, offset?: number, phone?: string, reset?: boolean) => Promise<void>) | null>(null);
  const activeListPageRef = useRef(activeListPage);
  activeListPageRef.current = activeListPage;
  useEffect(() => {
    const timer = setTimeout(() => setListSearch(searchQuery.trim().slice(0, 80)), 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);
  useEffect(() => {
    void fetchListPageRef.current?.('active', 0, undefined, true);
  }, [listSearch, labelFilter, activeTabFilter]);
  useEffect(() => {
    if (showArchived) void fetchListPageRef.current?.('archived', 0, undefined, true);
  }, [showArchived]);

  const conversationListRef = useRef<HTMLDivElement>(null);
  const returnListPositionRef = useRef<{ tenantId: string; top: number } | null>(null);
  const restoredListTopRef = useRef<number | null>(null);
  const handleConversationListScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    // A restauração de posição não deve buscar outra página sozinha.
    const restoredTop = restoredListTopRef.current;
    restoredListTopRef.current = null;
    if (restoredTop !== null && el.scrollTop === restoredTop) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight > 400) return;
    const offset = activeListPageRef.current.nextOffset;
    if (offset !== null) void fetchListPageRef.current?.('active', offset);
  };
  const [openMenuForLeadId, setOpenMenuForLeadId] = useState<string | null>(null);
  // Achado real em produção ("botão de excluir quebrado, conectado com o
  // outro botão de excluir"): o menu ⋮ do cabeçalho da conversa aberta
  // reusava openMenuForLeadId (mesmo estado do menu ⋮ de cada linha da
  // lista). Quando a conversa aberta também aparece na lista (caso comum),
  // os dois menus checavam a mesma condição pro mesmo id — abrir um abria o
  // outro junto, entrelaçando os dois "Excluir". Estado próprio pro menu do
  // cabeçalho resolve — só existe uma conversa aberta por vez, então um
  // boolean simples basta, sem precisar de key por id.
  const [isHeaderMenuOpen, setIsHeaderMenuOpen] = useState(false);

  // Feedback supervisionado — o operador pode registrar uma melhoria ou bug
  // ligado à conversa aberta. A decisão de publicar qualquer mudança continua
  // restrita ao admin na Central de Qualidade.
  const [operatorFeedbackKind, setOperatorFeedbackKind] = useState<'bug' | 'operator_idea' | null>(null);
  const [operatorFeedbackTitle, setOperatorFeedbackTitle] = useState('');
  const [operatorFeedbackDescription, setOperatorFeedbackDescription] = useState('');
  const [isSubmittingOperatorFeedback, setIsSubmittingOperatorFeedback] = useState(false);

  // Message Sending State
  const [inputMessage, setInputMessage] = useState('');
  // Item 3 do checklist visual (issue #100): o botão de emoji do composer
  // era só decorativo (sem onClick) — clicável na aparência mas fake,
  // violando a própria regra do checklist ("nunca deixar um ícone parecer
  // clicável sem função real por trás"). Agora abre um seletor de verdade.
  const [showComposerEmojiPicker, setShowComposerEmojiPicker] = useState(false);
  // TASK-0184: anexo (arquivo real + foto/vídeo de exemplo) unificados num
  // só menu por trás do clipe, em vez de 1-2 <select> soltos disputando
  // espaço na linha de composição com o clipe de verdade (pedido direto do
  // dono do produto, comparação lado a lado com o WhatsApp Business real).
  const [showAttachMenu, setShowAttachMenu] = useState(false);
  // TASK-0299 (pedido direto, print real): antes cada produto com foto/vídeo
  // de exemplo cadastrado virava um ícone próprio nesta grade — com vários
  // produtos, a lista de "fotos de exemplo" sozinha já lotava o painel.
  // Agora é 1 ícone por tipo de mídia ("Foto de exemplo"/"Vídeo de
  // exemplo") que expande a lista de produtos embaixo da grade principal
  // sob demanda, em vez de inflar a grade com N ícones quase idênticos.
  const [expandedExampleMedia, setExpandedExampleMedia] = useState<'photo' | 'video' | null>(null);
  const composerTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [senderRole, setSenderRole] = useState<'lead' | 'agent'>('lead');

  // TASK-0259 (pedido direto): aviso de assunção de controle vira banner
  // discreto na primeira vez que o operador toca no campo de digitação,
  // em vez de ícone/parágrafo permanentes. Flag em localStorage garante
  // que só apareça uma vez por navegador.
  const [showComposerHint, setShowComposerHint] = useState(false);
  const handleComposerFirstFocus = () => {
    try {
      if (localStorage.getItem('saas_composer_takeover_hint_seen')) return;
      localStorage.setItem('saas_composer_takeover_hint_seen', '1');
    } catch {
      // localStorage indisponível (modo privado etc.) — mostra mesmo assim,
      // só não persiste a preferência de "já vi".
    }
    setShowComposerHint(true);
    window.setTimeout(() => setShowComposerHint(false), 6000);
  };

  // TASK-0184: caixa de texto dinâmica igual ao WhatsApp real — cresce com
  // o texto (até um teto) em vez do <input> de altura fixa que só rolava o
  // texto por dentro, dando a falsa impressão de pouco espaço pra digitar.
  useEffect(() => {
    const el = composerTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [inputMessage]);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [retryingTranscriptionId, setRetryingTranscriptionId] = useState<string | null>(null);
  // TASK-0284: rascunho aberto quando o operador marca uma imagem do chat
  // como comprovante — a IA já rodou (ou falhou, extraction fica null) até
  // aqui; o modal (mesmo usado no Financeiro) deixa o operador revisar/
  // editar antes de qualquer registro real acontecer.
  const [analyzingPaymentProofFor, setAnalyzingPaymentProofFor] = useState<string | null>(null);
  const [paymentProofDraft, setPaymentProofDraft] = useState<{
    /** Ausente quando aberto pela Ficha do Contato ("+ Registrar recebimento") em vez de a partir de uma imagem de comprovante no chat — nesse caso não há `sourceRef` de dedupe (ver savePaymentProofTransaction). */
    messageId?: string;
    leadName: string;
    leadPhone: string;
    extraction: {
      amount: number | null;
      method: PaymentMethod | null;
      bankOrApp: string | null;
    } | null;
  } | null>(null);
  const [submittingPaymentProof, setSubmittingPaymentProof] = useState(false);
  const [isGeneratingReengagement, setIsGeneratingReengagement] = useState(false);
  // TASK-0336 (pedido direto, print anotado): o card de aviso "mais de 24h
  // sem responder" (canal não-Meta, sem restrição técnica, só um alerta de
  // risco) não tinha como fechar — fica marcado por telefone, não global,
  // pra reaparecer normalmente numa conversa diferente (ou depois de
  // recarregar a página).
  const [dismissedReengagementWarningPhones, setDismissedReengagementWarningPhones] = useState<Set<string>>(new Set());
  // Elemento de áudio real compartilhado (Bloco de correção "áudio não fica
  // na conversa") — antes o botão só disparava speechSynthesis lendo o
  // texto/transcrição da mensagem, nunca tocava o áudio de verdade. Cache
  // evita rebaixar o mesmo clipe do servidor a cada clique.
  const realAudioRef = React.useRef<HTMLAudioElement | null>(null);
  const audioObjectUrlCacheRef = React.useRef<Map<string, string>>(new Map());
  // TASK-0425 (achado real, print do usuário): todo áudio real (recebido ou
  // enviado por WhatsApp de verdade) mostrava "15s" fixo no painel — a API
  // nunca guarda a duração real de um áudio em lugar nenhum, então o rótulo
  // caía sempre no fallback `msg.audioDuration || 15` (msg.audioDuration só
  // existe pra gravação feita na hora no navegador ou pros leads de
  // demonstração, nunca pra mensagem real vinda do banco). Em vez de inventar
  // um número, mede a duração de verdade quando o áudio é tocado pela 1ª vez
  // (metadata do próprio <audio>) e cacheia por messageId — mostra vazio até
  // então, nunca um valor fixo que quase sempre está errado.
  const [realAudioDurations, setRealAudioDurations] = useState<Record<string, number>>({});

  // New Lead Modal state
  const [showAddLead, setShowAddLead] = useState(false);
  const [newLeadName, setNewLeadName] = useState('');
  const [newLeadPhone, setNewLeadPhone] = useState('');
  const [newLeadText, setNewLeadText] = useState('');
  const [isGeneratingLead, setIsGeneratingLead] = useState(false);

  // Active Image Modal / Lightbox state
  const [viewImageUrl, setViewImageUrl] = useState<string | null>(null);

  // Ações de mensagem — responder (quote, chega no WhatsApp real quando a
  // mensagem citada tem id de provedor — ver getMessageForReply no
  // backend), encaminhar, reagir. "Editar" foi removido (18/08/2026,
  // pedido direto): só alterava nosso registro interno, nunca o que o
  // cliente já tinha recebido de verdade — só confundia o operador.
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<ChatMessage | null>(null);
  const [reactionPickerFor, setReactionPickerFor] = useState<string | null>(null);
  const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  /** Achado real (pedido direto, com print do WhatsApp de referência): a barra de ícones sempre visível no hover (Responder/Encaminhar/Reagir) mais o botão de apagar solto no rodapé do balão eram poluição visual — o WhatsApp de verdade usa um único gatilho "⋮" que abre um menu discreto, igual ao menu ⋮ do cabeçalho da conversa (ver isHeaderMenuOpen) já usado neste mesmo arquivo. Substituído por esse único estado. */
  const [openMessageMenuFor, setOpenMessageMenuFor] = useState<string | null>(null);

  const scrollToMessage = (messageId: string) => {
    document.getElementById(`msg-anchor-${messageId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  // Status do agente automático real (active/paused/restricted) — controla
  // se o backend responde sozinho às mensagens recebidas (ver Epic 1.3).
  //
  // Achado real em produção (15/08/2026): começava em 'active' e, se o GET
  // inicial falhasse (rede, token expirado etc.), o catch engolia o erro em
  // silêncio e o pill "Ativo" continuava destacado pra sempre — o operador
  // via "Ativo" enquanto o backend de verdade podia estar "Restrito"/
  // "Pausado", sem nenhum sinal de que a tela não confirmou o valor real.
  // Começa null (estado "ainda não sei") em vez de assumir 'active' — só
  // acende um dos três pills depois que o GET realmente confirma o valor.
  const [agentStatus, setAgentStatusState] = useState<'active' | 'paused' | 'restricted' | null>(null);
  const [agentStatusLoadFailed, setAgentStatusLoadFailed] = useState(false);
  // Pedido real (20/08/2026): o "digitando..." só aparecia pro lead
  // (WhatsApp), sem nenhum sinal no próprio painel de que a IA está
  // processando a última mensagem — o operador ficava sem saber se ia
  // chegar resposta em instantes ou se precisava assumir. Vem pelo mesmo SSE
  // de conversas (aiReplyStatus no payload, ver emitAiReplyStatus em
  // conversationEvents.ts). Chave = telefone; o aviso é transitório porque a
  // linha do tempo persistida e os Escalonamentos são a fonte de verdade.
  const [aiReplyStatusByPhone, setAiReplyStatusByPhone] = useState<Record<string, 'generating' | 'awaiting_human' | 'delivery_failed'>>({});

  // Modo "somente anúncios" (pedido real, 14/08/2026): quando ativo, o
  // agente só responde automaticamente contatos com atribuição de anúncio
  // real (ctwa_clid) — nunca contatos pessoais. Útil quando o dono do
  // negócio conecta o número pessoal dele além do número dedicado do
  // agente, pra não perder mensagem enquanto valida confiança no agente.
  const [adsOnly, setAdsOnlyState] = useState(false);
  // Gatilhos de texto pro modo "somente anúncios" (achado real, 15/08/2026):
  // o ctwa_clid quase nunca vem preenchido no tráfego real — o tenant
  // cadastra o texto exato do "ice breaker" que a Meta oferece no botão do
  // anúncio (ex: "Me gustaría reservar un horario para el combo de cejas y
  // labios 💕") pra identificar esses leads mesmo sem ctwa_clid (ver
  // matchesAdTriggerMessage no backend).
  const [adTriggerMessages, setAdTriggerMessagesState] = useState<string[]>([]);

  // Modo "somente leads" (TASK-0411/TASK-0412, pedido real, 14/09/2026):
  // pra tenants que atendem pelo próprio número pessoal de WhatsApp (ex: um
  // profissional autônomo que recebe tanto mensagem de paciente/cliente
  // quanto assunto pessoal no mesmo número), liga um filtro semântico — a
  // IA avalia cada mensagem e deixa de responder automaticamente as que
  // identificar como pessoais, sem gerar nenhum alerta de falha. Diferente
  // de "somente anúncios" (código puro, antes de chamar o Gemini), esse
  // julgamento só o próprio modelo consegue fazer — ver autoReply.ts.
  const [leadsOnly, setLeadsOnlyState] = useState(false);

  const loadAgentStatus = () => {
    apiFetch('/api/agent-status')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((data) => {
        setAgentStatusState(data?.status || 'active');
        if (typeof data?.adsOnly === 'boolean') setAdsOnlyState(data.adsOnly);
        if (Array.isArray(data?.adTriggerMessages)) setAdTriggerMessagesState(data.adTriggerMessages);
        if (typeof data?.leadsOnly === 'boolean') setLeadsOnlyState(data.leadsOnly);
        setAgentStatusLoadFailed(false);
      })
      .catch((err) => {
        console.error('Falha ao carregar o status real do agente:', err);
        setAgentStatusLoadFailed(true);
      });
  };

  useEffect(() => {
    loadAgentStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Respostas rápidas configuráveis — lista compartilhada pela equipe.
  const [quickReplies, setQuickRepliesState] = useState<string[]>([]);
  const [quickRepliesSaving, setQuickRepliesSaving] = useState(false);

  useEffect(() => {
    apiFetch('/api/quick-replies')
      .then((r) => r.ok ? r.json() : null)
      .then((data) => { if (Array.isArray(data?.quickReplies)) setQuickRepliesState(data.quickReplies); })
      .catch(() => {});
  }, []);

  const persistQuickReplies = async (updated: string[]) => {
    const previous = quickReplies;
    setQuickRepliesState(updated);
    setQuickRepliesSaving(true);
    try {
      const response = await apiFetch('/api/quick-replies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ quickReplies: updated }),
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error || 'Não foi possível salvar as respostas rápidas.');
      }
    } catch (error) {
      setQuickRepliesState(previous);
      throw error;
    } finally {
      setQuickRepliesSaving(false);
    }
  };

  const handleCreateQuickReply = async (text: string) => {
    const normalized = text.trim();
    if (quickReplies.some((reply) => reply.trim() === normalized)) {
      throw new Error('Essa resposta rápida já está cadastrada.');
    }
    await persistQuickReplies([...quickReplies, normalized]);
  };

  const handleUpdateQuickReply = async (index: number, text: string) => {
    const normalized = text.trim();
    if (quickReplies.some((reply, replyIndex) => replyIndex !== index && reply.trim() === normalized)) {
      throw new Error('Essa resposta rápida já está cadastrada.');
    }
    await persistQuickReplies(quickReplies.map((reply, replyIndex) => replyIndex === index ? normalized : reply));
  };

  const handleDeleteQuickReply = async (index: number) => {
    await persistQuickReplies(quickReplies.filter((_, replyIndex) => replyIndex !== index));
  };

  // Postar Status/Stories da empresa (pedido real do dono do produto,
  // 12/08/2026: fotos de antes/depois de procedimento já aquecem lead
  // comprovadamente). Só existe pra tenants conectados via Evolution API
  // (QR Code) — a Meta Cloud API oficial (canal da Monique hoje) não tem
  // Status nenhum, então o ícone fica desabilitado com tooltip explicando
  // isso em vez de "Em breve" quando não disponível.
  const [statusAvailable, setStatusAvailable] = useState(false);
  const [isStatusModalOpen, setIsStatusModalOpen] = useState(false);
  const [statusText, setStatusText] = useState('');
  const [statusBackgroundColor, setStatusBackgroundColor] = useState('#25D366');
  const [statusImageBase64, setStatusImageBase64] = useState<string | null>(null);
  const [statusImageFileName, setStatusImageFileName] = useState('');
  const [statusVideoBase64, setStatusVideoBase64] = useState<string | null>(null);
  const [statusVideoFileName, setStatusVideoFileName] = useState('');
  const [statusCaption, setStatusCaption] = useState('');
  const [isPostingStatus, setIsPostingStatus] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [statusSuccess, setStatusSuccess] = useState(false);

  useEffect(() => {
    apiFetch('/api/status/available')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setStatusAvailable(!!data?.available))
      .catch(() => {});
  }, []);

  const handleStatusImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setStatusImageBase64(await blobToBase64(file));
    setStatusImageFileName(file.name);
    setStatusVideoBase64(null);
    setStatusVideoFileName('');
  };

  const handleStatusVideoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setStatusVideoBase64(await blobToBase64(file));
    setStatusVideoFileName(file.name);
    setStatusImageBase64(null);
    setStatusImageFileName('');
  };

  const handlePostStatus = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!statusText.trim() && !statusImageBase64 && !statusVideoBase64) return;
    setIsPostingStatus(true);
    setStatusError(null);
    try {
      const res = await apiFetch('/api/status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          statusVideoBase64
            ? { videoBase64: statusVideoBase64, caption: statusCaption.trim() || undefined }
            : statusImageBase64
              ? { imageBase64: statusImageBase64, caption: statusCaption.trim() || undefined }
              : { text: statusText.trim(), backgroundColor: statusBackgroundColor }
        ),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setIsStatusModalOpen(false);
      setStatusText('');
      setStatusImageBase64(null);
      setStatusImageFileName('');
      setStatusVideoBase64(null);
      setStatusVideoFileName('');
      setStatusCaption('');
      setStatusSuccess(true);
      setTimeout(() => setStatusSuccess(false), 4000);
    } catch (err: any) {
      setStatusError(err.message || 'Não foi possível postar o Status agora.');
    } finally {
      setIsPostingStatus(false);
    }
  };

  // Conexão do backend com o Google Calendar real (usada pelo agente de
  // agendamento pra consultar disponibilidade e criar/reagendar/cancelar
  // consultas).
  const [googleCalendarConnected, setGoogleCalendarConnected] = useState<boolean | null>(null);
  // TASK-0185 — link da planilha de backup no Google Sheets, exibido no
  // painel de Agenda junto do botão de desconectar (só existe depois da
  // primeira sincronização de um lead deste tenant).
  const [backupSheetUrl, setBackupSheetUrl] = useState<string | undefined>(undefined);

  const fetchGoogleCalendarStatus = () => {
    apiFetch('/api/google-calendar/status')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => { setGoogleCalendarConnected(!!data?.connected); setBackupSheetUrl(data?.backupSheetUrl); })
      .catch(() => setGoogleCalendarConnected(false));
  };

  useEffect(() => { fetchGoogleCalendarStatus(); }, []);

  const handleConnectGoogleCalendar = async () => {
    try {
      const res = await apiFetch('/api/google-calendar/connect');
      const data = await res.json();
      if (data.url) window.open(data.url, '_blank', 'width=520,height=650');
    } catch (err) {
      console.error('Falha ao iniciar conexão com Google Calendar:', err);
    }
  };

  // Widget de agenda (atendente pedia pra ver o que a IA já marcou sem sair
  // da plataforma) — busca só quando o painel é aberto, não em polling
  // constante (é um "olhar por baixo demanda", não um dado que muda a cada
  // segundo).
  const [isUpcomingEventsPanelOpen, setIsUpcomingEventsPanelOpen] = useState(false);
  // Keep older contacts available to the forwarding and agenda pickers; the
  // directory is only requested on demand, not during inbox polling.
  useEffect(() => {
    if (isUpcomingEventsPanelOpen || forwardingMessage) void fetchListPageRef.current?.('catalog');
  }, [isUpcomingEventsPanelOpen, Boolean(forwardingMessage), activeTenant.id]);
  const [upcomingEvents, setUpcomingEvents] = useState<UpcomingEvent[]>([]);
  const [isLoadingUpcomingEvents, setIsLoadingUpcomingEvents] = useState(false);
  const [upcomingEventsError, setUpcomingEventsError] = useState<string | null>(null);
  // Mês em exibição na Agenda (pedido real, 15/08/2026: só mostrar "os
  // próximos dias a partir de agora" fazia a agenda parecer desatualizada —
  // sem jeito de olhar um mês específico, nem o corrente inteiro). `month` é
  // 1-12, igual o parâmetro que a rota espera.
  const [calendarMonth, setCalendarMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  const calendarMonthLabel = new Date(calendarMonth.year, calendarMonth.month - 1, 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });

  const fetchUpcomingEvents = (month: { year: number; month: number } = calendarMonth) => {
    setIsLoadingUpcomingEvents(true);
    setUpcomingEventsError(null);
    apiFetch(`/api/google-calendar/upcoming-events?year=${month.year}&month=${month.month}`)
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => setUpcomingEvents(data.events || []))
      .catch((err) => setUpcomingEventsError(err.message || 'Não foi possível carregar a agenda agora.'))
      .finally(() => setIsLoadingUpcomingEvents(false));
  };

  const handleOpenUpcomingEvents = () => {
    setIsToolbarSettingsOpen(false);
    setIsUpcomingEventsPanelOpen(true);
    fetchUpcomingEvents();
  };

  // TASK-0331 (pedido direto, 2 prints anotados): a Agenda e a Ferramentas
  // são dois overlays independentes (mesmo z-index, mesma faixa reservada
  // pra barra inferior) — abrir um sem fechar o outro fazia a Ferramentas
  // "abrir embaixo" da Agenda quando as duas ficavam montadas ao mesmo
  // tempo. Agora mutuamente exclusivos: abrir um sempre fecha o outro.
  // Também vira toggle (clicar de novo no ícone "Agenda" fecha), mesmo
  // padrão que "Ferramentas" já tinha — pedido direto pra tirar o X do
  // cabeçalho da Agenda e fechar só pelo ícone do menu inferior.
  const toggleUpcomingEventsPanel = () => {
    if (isUpcomingEventsPanelOpen) { setIsUpcomingEventsPanelOpen(false); return; }
    handleOpenUpcomingEvents();
  };

  const changeCalendarMonth = (delta: number) => {
    setCalendarMonth((prev) => {
      const base = new Date(prev.year, prev.month - 1 + delta, 1);
      const next = { year: base.getFullYear(), month: base.getMonth() + 1 };
      fetchUpcomingEvents(next);
      return next;
    });
  };

  const handleToggleEventCompleted = async (eventId: string, completed: boolean) => {
    setUpcomingEvents((prev) => prev.map((e) => (e.id === eventId ? { ...e, completed } : e)));
    try {
      const res = await apiFetch(`/api/google-calendar/events/${encodeURIComponent(eventId)}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao atualizar conclusão do atendimento:', err);
      setUpcomingEvents((prev) => prev.map((e) => (e.id === eventId ? { ...e, completed: !completed } : e)));
      setUpcomingEventsError('Não foi possível salvar isso no servidor agora — tente de novo.');
    }
  };

  /**
   * Corrige o título (serviço) de um evento já criado — pedido real
   * (19/08/2026): não existia nenhum jeito de editar isso depois de
   * criado. Atualiza o evento real no Google Calendar (via backend) e,
   * se der erro, propaga pro EditableSummary decidir o que mostrar (fica
   * em modo de edição, o operador tenta de novo).
   */
  const handleEditEventSummary = async (eventId: string, newSummary: string) => {
    try {
      const res = await apiFetch(`/api/google-calendar/events/${encodeURIComponent(eventId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: newSummary }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setUpcomingEvents((prev) => prev.map((e) => (e.id === eventId ? { ...e, summary: newSummary } : e)));
    } catch (err: any) {
      console.error('Falha ao editar o título do evento:', err);
      setUpcomingEventsError(err.message || 'Não foi possível corrigir o evento agora — tente de novo.');
      throw err;
    }
  };

  /**
   * Remarcar/excluir a partir do widget de agenda — pedido real (20/08/2026):
   * "hoje não consigo remarcar horário, editar ou excluir agendamento" pelo
   * painel. Ambos propagam o erro pro EventRowControls decidir o que mostrar
   * (mesmo padrão de handleEditEventSummary acima) — ex: 409 quando o novo
   * horário já está ocupado.
   */
  const handleRescheduleEvent = async (eventId: string, newStartIso: string, newEndIso: string) => {
    try {
      const res = await apiFetch(`/api/google-calendar/events/${encodeURIComponent(eventId)}/reschedule`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ newStartIso, newEndIso }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setUpcomingEvents((prev) => prev.map((e) => (e.id === eventId ? { ...e, startIso: newStartIso, endIso: newEndIso } : e)));
    } catch (err: any) {
      console.error('Falha ao remarcar o evento:', err);
      throw err;
    }
  };

  const handleDeleteEvent = async (eventId: string) => {
    try {
      const res = await apiFetch(`/api/google-calendar/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setUpcomingEvents((prev) => prev.filter((e) => e.id !== eventId));
    } catch (err: any) {
      console.error('Falha ao cancelar o evento:', err);
      setUpcomingEventsError(err.message || 'Não foi possível cancelar o agendamento agora — tente de novo.');
    }
  };

  /**
   * Registra um pagamento direto do card do agendamento na Agenda (pedido
   * real, 20/08/2026) — cria a transação financeira ligada ao evento no
   * backend e já atualiza o badge local, sem precisar sair pro Financeiro.
   */
  const handleRegisterEventPayment = async (eventId: string, amount: number, paymentMethod: string, status: string) => {
    const res = await apiFetch(`/api/google-calendar/events/${encodeURIComponent(eventId)}/payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, paymentMethod, status }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setUpcomingEvents((prev) =>
      prev.map((e) => (e.id === eventId ? { ...e, payment: { amount: data.transaction.amount, paymentMethod: data.transaction.paymentMethod, status: data.transaction.status } } : e))
    );
  };

  /** Edita um pagamento já lançado (etapa 2 do mesmo pedido, 20/08/2026) — mesmo card, agora com PATCH em vez de POST. */
  const handleEditEventPayment = async (eventId: string, amount: number, paymentMethod: string, status: string) => {
    const res = await apiFetch(`/api/google-calendar/events/${encodeURIComponent(eventId)}/payment`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount, paymentMethod, status }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    setUpcomingEvents((prev) =>
      prev.map((e) => (e.id === eventId ? { ...e, payment: { amount: data.transaction.amount, paymentMethod: data.transaction.paymentMethod, status: data.transaction.status } } : e))
    );
  };

  // Escolher um lead a partir do widget de agenda (sem conversa aberta
  // ainda) reaproveita 100% o fluxo já existente de agendamento manual —
  // só seleciona a conversa e abre o mesmo modal que já é aberto de dentro
  // dela.
  const handlePickLeadForNewAppointment = (lead: LeadInfo, prefillDateKey?: string) => {
    setIsUpcomingEventsPanelOpen(false);
    handleSelectLead(lead);
    if (prefillDateKey) setManualDate(prefillDateKey);
    setIsManualAppointmentModalOpen(true);
  };

  // Contato que veio de outra fonte (indicação, telefone, presencial) e
  // ainda não tem conversa/lead nenhum registrado aqui — achado real de uso
  // do widget de agenda: nem todo agendamento manual é de alguém que já
  // mandou mensagem no WhatsApp. Cria um lead local mínimo (mesmo padrão de
  // "+ Novo Lead", que também injeta na lista sem depender do backend) só
  // pra dar um `phone` real pro fluxo de agendamento manual já existente —
  // o backend (POST .../manual-appointment) não exige que o telefone já
  // tenha conversa ou estado de CRM.
  const handleCreateAdHocContactForAppointment = (name: string, phone: string, prefillDateKey?: string) => {
    const cleanPhone = phone.replace(/\D/g, '');
    if (!cleanPhone) return;
    const adHocLead: LeadInfo = {
      id: `manual-${cleanPhone}-${Date.now()}`,
      name: name.trim() || cleanPhone,
      phone: cleanPhone,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      status: 'transcribed',
    };
    setLeads((prev) => [adHocLead, ...prev]);
    handlePickLeadForNewAppointment(adHocLead, prefillDateKey);
  };

  const handleChangeAgentStatus = async (status: 'active' | 'paused' | 'restricted') => {
    const previous = agentStatus;
    setAgentStatusState(status);
    try {
      const res = await apiFetch('/api/agent-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao atualizar status do agente:', err);
      setAgentStatusState(previous);
      setErrorMsg('Não foi possível atualizar o status do agente no servidor — tente de novo (o agente continua com o status anterior).');
    }
  };

  const handleToggleAdsOnly = async () => {
    const previous = adsOnly;
    const next = !adsOnly;
    setAdsOnlyState(next);
    try {
      const res = await apiFetch('/api/agent-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adsOnly: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao atualizar modo somente anúncios:', err);
      setAdsOnlyState(previous);
      setErrorMsg('Não foi possível atualizar o modo "somente anúncios" no servidor — tente de novo.');
    }
  };

  const handleToggleLeadsOnly = async () => {
    const previous = leadsOnly;
    const next = !leadsOnly;
    setLeadsOnlyState(next);
    try {
      const res = await apiFetch('/api/agent-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ leadsOnly: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao atualizar modo somente leads:', err);
      setLeadsOnlyState(previous);
      setErrorMsg('Não foi possível atualizar o modo "somente leads" no servidor — tente de novo.');
    }
  };

  const [isAdTriggersModalOpen, setIsAdTriggersModalOpen] = useState(false);
  const [adTriggersDraft, setAdTriggersDraft] = useState('');
  const [isSavingAdTriggers, setIsSavingAdTriggers] = useState(false);

  const openAdTriggersModal = () => {
    setAdTriggersDraft(adTriggerMessages.join('\n'));
    setIsAdTriggersModalOpen(true);
  };

  const handleSaveAdTriggerMessages = async () => {
    const messages = adTriggersDraft.split('\n').map((m) => m.trim()).filter(Boolean);
    setIsSavingAdTriggers(true);
    try {
      const res = await apiFetch('/api/agent-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ adTriggerMessages: messages }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      setAdTriggerMessagesState(Array.isArray(data.adTriggerMessages) ? data.adTriggerMessages : messages);
      setIsAdTriggersModalOpen(false);
    } catch (err) {
      console.error('Falha ao salvar gatilhos de anúncio:', err);
      setErrorMsg('Não foi possível salvar os gatilhos de anúncio no servidor — tente de novo.');
    } finally {
      setIsSavingAdTriggers(false);
    }
  };

  // Marca uma mensagem específica como "não entregue de verdade" — usado por
  // todos os envios reais (texto/mídia/áudio/foto de exemplo) quando a
  // chamada à Meta Cloud API falha. Sem isso, a mensagem ficava só no chat
  // local parecendo entregue, e o cliente real nunca recebia nada.
  const markMessageFailed = (leadId: string, messageId: string, errorText: string) => {
    setLeads((prev) =>
      prev.map((l) =>
        l.id === leadId
          ? { ...l, messages: (l.messages || []).map((m) => (m.id === messageId ? { ...m, sendFailed: true } : m)) }
          : l
      )
    );
    setErrorMsg(errorText);
  };

  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const messagesEndRef = React.useRef<HTMLDivElement>(null);
  const messagesContainerRef = React.useRef<HTMLDivElement>(null);
  const lastMessageCountRef = React.useRef(0);
  const activeConversationForScrollRef = React.useRef<string | undefined>(undefined);
  const shouldAutoScrollRef = React.useRef(true);
  const [isAtLatestMessage, setIsAtLatestMessage] = useState(true);
  const [newMessagesWhileAway, setNewMessagesWhileAway] = useState(0);

  const scrollToLatestMessage = (behavior: ScrollBehavior = 'smooth') => {
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior });
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior, block: 'end' });
    }
    shouldAutoScrollRef.current = true;
    setIsAtLatestMessage(true);
    setNewMessagesWhileAway(0);
  };

  const handleMessagesScroll = (event: React.UIEvent<HTMLDivElement>) => {
    const container = event.currentTarget;
    const isNearBottom = container.scrollHeight - container.scrollTop - container.clientHeight <= 48;
    shouldAutoScrollRef.current = isNearBottom;
    setIsAtLatestMessage(isNearBottom);
    if (isNearBottom) setNewMessagesWhileAway(0);
    // TASK-0280 — rolar perto do topo busca a página anterior de mensagens
    // (igual ao WhatsApp real), em vez de já ter carregado o histórico
    // inteiro na abertura da conversa.
    if (container.scrollTop <= 120 && selectedLead && (selectedLead as any).isReal) {
      void loadOlderMessages(selectedLead.phone, selectedLead.id);
    }
  };

  // Achado real testando com o Lucas em produção ("dá pra otimizar as
  // caixas de ferramenta"): a barra de controles tinha 7-8 botões numa
  // linha só, quebrando em 3-4 linhas no mobile. Ações de configuração
  // pontual (limpar testes, conectar Calendar, Auto IA, notificações) —
  // usadas uma vez e esquecidas, não no dia a dia — ficam atrás deste
  // menu; só o que o operador mexe com frequência (status do agente,
  // escalonamentos, novo lead) continua sempre visível.
  const [atendimentoFlags, setAtendimentoFlags] = useState<{ tenantId: string; today: boolean; mobile: boolean; allowMobilePreview: boolean; hideContactSummary: boolean } | null>(null);
  const hideContactTab = atendimentoFlags?.tenantId === activeTenant.id && atendimentoFlags.hideContactSummary;
  const visibleRightPanelTab = hideContactTab && rightPanelTab === 'profile' ? 'analysis' : rightPanelTab;
  const atendimentoTodayEnabled = atendimentoFlags?.tenantId === activeTenant.id && atendimentoFlags.today;
  const atendimentoMobileEnabled = atendimentoFlags?.tenantId === activeTenant.id && atendimentoFlags.mobile;
  const canPreviewOnThisSession = !atendimentoMobileEnabled && atendimentoFlags?.tenantId === activeTenant.id &&
    atendimentoFlags.allowMobilePreview;
  // Intentionally ephemeral, never stored or sent to the backend.
  const [previewTenantId, setPreviewTenantId] = useState<string | null>(null);
  const mobilePreviewActive = canPreviewOnThisSession && previewTenantId === activeTenant.id;
  const [atendimentoTodayOpen, setAtendimentoTodayOpen] = useState(false);
  const [todayThreadAnchor, setTodayThreadAnchor] = useState<(TodayResolutionAnchor & { tenantId: string }) | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [followUpContact, setFollowUpContact] = useState<{ phone: string; name: string; tenantId: string } | null>(null);
  const isModernRequested = Boolean(atendimentoTodayEnabled && (atendimentoMobileEnabled || mobilePreviewActive));
  const { mobile: mobileCandidate, keyboardOpen: modernKeyboardOpen } = useAtendimentoMobileChat(
    Boolean(atendimentoTodayEnabled && (isModernRequested || canPreviewOnThisSession)), isModernRequested && mobileThreadOpen, composerFocused);
  const modernMobile = mobileCandidate && isModernRequested;
  const showingToday = atendimentoTodayEnabled && atendimentoTodayOpen;
  const [isToolbarSettingsOpen, setIsToolbarSettingsOpen] = useState(false);
  const preservePreviewQueue = modernMobile && mobilePreviewActive;
  useLayoutEffect(() => {
    if (!preservePreviewQueue) {
      returnListPositionRef.current = null;
      restoredListTopRef.current = null;
      return;
    }
    if (mobileThreadOpen || showingToday || isToolbarSettingsOpen) return;
    const previous = returnListPositionRef.current;
    returnListPositionRef.current = null;
    const list = conversationListRef.current;
    if (!list || previous?.tenantId !== activeTenant.id || list.scrollTop === previous.top) return;
    list.scrollTop = previous.top;
    restoredListTopRef.current = list.scrollTop;
  }, [preservePreviewQueue, mobileThreadOpen, showingToday, isToolbarSettingsOpen, activeTenant.id]);

  // TASK-0336 (achado real, print anotado): os overlays que reservam espaço
  // pro `.atendimento-bottom-nav` (gaveta Ferramentas aqui embaixo e o
  // popup da Agenda em UpcomingEventsPanel.tsx) chutavam a altura do nav
  // num valor fixo (4.75rem) que não batia com a altura real renderizada
  // (padding + ícone 24px + rótulo variam por escala de fonte do
  // aparelho/tema) — sobrava um vão entre o fundo do popup e o topo do nav.
  // Mesmo padrão já usado pra `--atendimento-header-h` em App.tsx: mede a
  // altura REAL via ResizeObserver (`getBoundingClientRect` já inclui o
  // `padding-bottom: env(safe-area-inset-bottom)` que o CSS do próprio nav
  // aplica — por isso os overlays não somam esse env(...) de novo) e
  // alimenta uma custom property CSS que os dois overlays passam a usar.
  const bottomNavRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = bottomNavRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const applyHeight = (height: number) => {
      if (height > 0) document.documentElement.style.setProperty('--atendimento-bottom-nav-h', `${height}px`);
    };
    applyHeight(el.getBoundingClientRect().height);
    const observer = new ResizeObserver(() => {
      // Sem usar entry.contentRect aqui de propósito: ele exclui padding e
      // borda (a altura "de conteúdo"), mas o padding-bottom do próprio nav
      // (env(safe-area-inset-bottom)) faz parte da altura real que precisa
      // ser reservada — getBoundingClientRect() mede a caixa inteira.
      applyHeight(el.getBoundingClientRect().height);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // TASK-0326 — consome a ação pendente sinalizada por App.tsx quando o
  // operador toca "Agenda"/"Ferramentas" na barra de Pendências/Agenda
  // (AtendimentoSecondaryNav, fora desta árvore de componente). Roda só
  // quando o sinal chega (não em todo render) e avisa de volta assim que
  // processa, pra App.tsx zerar o sinal (mesmo padrão de openLeadRequestId).
  useEffect(() => {
    if (!pendingConversasAction) return;
    if (pendingConversasAction === 'openTools') {
      setIsUpcomingEventsPanelOpen(false);
      setIsToolbarSettingsOpen(true);
    }
    onPendingConversasActionHandled?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingConversasAction]);

  const reconcileSentMedia = (leadId: string, optimisticId: string, requestTenantId: string, data: any) => {
    if (activeTenantIdRef.current !== requestTenantId || typeof data?.messageId !== 'string') return;
    const confirmedId: string = data.messageId;
    const confirmedMessage: ChatMessage | undefined = data.conversation?.messages?.find((m: ChatMessage) => m.id === confirmedId);
    setLeads((prev) => prev.map((lead) => {
      if (lead.id !== leadId) return lead;
      const current = lead.messages || [];
      // O SSE pode trazer a mensagem persistida antes da resposta do POST.
      // Nesse caso, preservar seus metadados e remover apenas a provisória.
      if (current.some((m) => m.id === confirmedId)) {
        return { ...lead, messages: current.filter((m) => m.id !== optimisticId) };
      }
      return { ...lead, messages: current.map((m) => m.id !== optimisticId ? m : ({
        ...(confirmedMessage || { sender: m.sender, type: m.type, text: m.text, sentBy: 'operator' as const }),
        id: confirmedId,
        fileName: confirmedMessage?.fileName || m.fileName,
        timestamp: m.timestamp,
        rawTimestamp: confirmedMessage?.timestamp,
      })) };
    }));
  };

  const handleRealFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const requestTenantId = activeTenantIdRef.current;
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedLead) return;

    const base64 = await blobToBase64(file);
    if (activeTenantIdRef.current !== requestTenantId) return;
    const newMsg: ChatMessage = {
      id: `msg-file-${Date.now()}`,
      sender: 'agent',
      type: file.type.startsWith('image/') ? 'image' : 'file',
      text: `📎 ${file.name}`,
      fileName: file.name,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    };
    setLeads((prev) => prev.map((l) => (l.id === selectedLead.id ? { ...l, messages: [...(l.messages || []), newMsg] } : l)));

    try {
      const res = await apiFetch(`/api/conversations/${encodeURIComponent(selectedLead.phone)}/send-media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ base64, mimeType: file.type, filename: file.name }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      reconcileSentMedia(selectedLead.id, newMsg.id, requestTenantId, await res.json().catch(() => null));
    } catch (err) {
      console.error('Falha ao enviar arquivo real via WhatsApp:', err);
      markMessageFailed(selectedLead.id, newMsg.id, `Falha ao enviar "${file.name}" pro cliente — ele NÃO recebeu este arquivo. Tente reenviar.`);
    }
  };

  // Gravação de voz real do operador — mesmo microfone do AudioRecorder.tsx,
  // mas enviando o áudio de verdade pro WhatsApp em vez de só transcrever.
  const [isRecordingReal, setIsRecordingReal] = useState(false);
  // Nome do lead pra quem a gravação em andamento (ou pendente de revisão) vai
  // — separado de `selectedLead` de propósito: se o operador trocar de
  // conversa no meio da gravação/revisão, o áudio ainda vai pro lead onde ela
  // começou (correto), mas sem isso não havia nenhum aviso visual de qual
  // conversa vai receber o áudio.
  const [recordingForLeadName, setRecordingForLeadName] = useState<string | null>(null);
  const mediaRecorderRef = React.useRef<MediaRecorder | null>(null);
  const audioChunksRef = React.useRef<Blob[]>([]);
  // Alvo real (id/telefone/nome) capturado no início da gravação — usado só
  // no momento de enviar/descartar, pra não depender de `selectedLead` já
  // ter mudado durante a pausa de revisão do áudio (ver pendingAudioPreview).
  const recordingTargetLeadRef = React.useRef<{ id: string; phone: string; name: string } | null>(null);
  // Achado real de produção (29/08/2026): a gravação saía pro cliente assim
  // que o operador parava de gravar, sem nenhuma chance de ouvir de volta e
  // corrigir/descartar — um áudio gravado sem querer (silêncio, corte, mic
  // não pegou a fala) já saiu de verdade pra uma cliente real antes de
  // qualquer revisão. Agora o "parar" só monta uma prévia local (player +
  // descartar/enviar); nada sai pro WhatsApp até o operador confirmar.
  const [pendingAudioPreview, setPendingAudioPreview] = useState<{ blob: Blob; url: string; mimeType: string } | null>(null);
  const [isSendingRecordedAudio, setIsSendingRecordedAudio] = useState(false);

  const handleToggleRealRecording = async () => {
    if (isRecordingReal) {
      mediaRecorderRef.current?.stop();
      setIsRecordingReal(false);
      return;
    }

    if (!selectedLead) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      // Achado numa investigação do "botão de áudio não funciona": prioriza
      // formatos que a Meta aceita nativamente como nota de voz (evita uma
      // conversão desnecessária no servidor quando o navegador já grava num
      // formato bom). Mas em navegadores como o Chrome, NENHUM desses é
      // suportado pra gravação — sempre cai em webm mesmo assim. Isso é
      // esperado e sem problema: POST /send-media agora reencoda qualquer
      // áudio não aceito pra Ogg/Opus no servidor antes de subir pra Meta
      // (server/services/audioTranscode.ts) — achado real em produção que o
      // upload de webm retornava sucesso mas o áudio nunca tocava de
      // verdade no WhatsApp do cliente, uma falha silenciosa sem erro nenhum
      // de volta.
      let mimeType = 'audio/webm';
      if (MediaRecorder.isTypeSupported('audio/mp4')) mimeType = 'audio/mp4';
      else if (MediaRecorder.isTypeSupported('audio/ogg;codecs=opus')) mimeType = 'audio/ogg;codecs=opus';
      else if (MediaRecorder.isTypeSupported('audio/ogg')) mimeType = 'audio/ogg';
      else if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) mimeType = 'audio/webm;codecs=opus';

      audioChunksRef.current = [];
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (e) => { if (e.data.size > 0) audioChunksRef.current.push(e.data); };
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        setPendingAudioPreview({ blob, url: URL.createObjectURL(blob), mimeType });
      };

      recorder.start();
      setIsRecordingReal(true);
      setRecordingForLeadName(selectedLead.name);
      recordingTargetLeadRef.current = { id: selectedLead.id, phone: selectedLead.phone, name: selectedLead.name };
    } catch (err) {
      console.error('Erro ao acessar microfone:', err);
      alert('Não foi possível acessar o microfone. Verifique as permissões do navegador.');
    }
  };

  const handleDiscardRecordedAudio = () => {
    if (pendingAudioPreview) URL.revokeObjectURL(pendingAudioPreview.url);
    setPendingAudioPreview(null);
    setRecordingForLeadName(null);
    recordingTargetLeadRef.current = null;
  };

  const handleSendRecordedAudio = async () => {
    const requestTenantId = activeTenantIdRef.current;
    const target = recordingTargetLeadRef.current;
    if (!pendingAudioPreview || !target || isSendingRecordedAudio) return;
    const { blob, mimeType, url } = pendingAudioPreview;
    setIsSendingRecordedAudio(true);
    try {
      const base64 = await blobToBase64(blob);
      if (activeTenantIdRef.current !== requestTenantId) return;
      const newMsg: ChatMessage = {
        id: `msg-audio-real-${Date.now()}`,
        sender: 'agent',
        type: 'audio',
        text: '🎤 Áudio enviado',
        audioDuration: Math.round(blob.size / 4000),
        timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      };
      setLeads((prev) => prev.map((l) => (l.id === target.id ? { ...l, messages: [...(l.messages || []), newMsg] } : l)));

      try {
        const extension = mimeType.startsWith('audio/mp4') ? 'mp4' : mimeType.startsWith('audio/ogg') ? 'ogg' : 'webm';
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(target.phone)}/send-media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ base64, mimeType, filename: `audio.${extension}` }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.error || `HTTP ${res.status}`);
        }
        reconcileSentMedia(target.id, newMsg.id, requestTenantId, await res.json().catch(() => null));
      } catch (err: any) {
        console.error('Falha ao enviar áudio real via WhatsApp:', err);
        markMessageFailed(target.id, newMsg.id, err?.message || `Falha ao enviar o áudio pro cliente ${target.name} — ele NÃO recebeu. Tente reenviar.`);
      }
    } finally {
      URL.revokeObjectURL(url);
      setPendingAudioPreview(null);
      setRecordingForLeadName(null);
      recordingTargetLeadRef.current = null;
      setIsSendingRecordedAudio(false);
    }
  };

  // Envia a foto de exemplo de um serviço (cadastrada na Base de
  // Conhecimento) pro lead selecionado — útil quando ele pergunta sobre um
  // procedimento específico e o operador quer mostrar o resultado.
  const handleSendExamplePhoto = async (productName: string) => {
    if (!selectedLead || !(selectedLead as any).isReal) return;
    const newMsg: ChatMessage = {
      id: `msg-example-photo-${Date.now()}`,
      sender: 'agent',
      type: 'image',
      text: `📷 Foto de exemplo: ${productName}`,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    };
    setLeads((prev) => prev.map((l) => (l.id === selectedLead.id ? { ...l, messages: [...(l.messages || []), newMsg] } : l)));

    try {
      const res = await apiFetch(`/api/conversations/${encodeURIComponent(selectedLead.phone)}/send-example-photo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productName }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao enviar foto de exemplo:', err);
      markMessageFailed(selectedLead.id, newMsg.id, `Falha ao enviar a foto de exemplo pro cliente — ele NÃO recebeu. Tente reenviar.`);
    }
  };

  // Mesma ideia do handleSendExamplePhoto acima, pro vídeo de exemplo de um
  // serviço (cadastrado na Base de Conhecimento, upload real no Storage —
  // ver AgentKnowledgeBase.tsx).
  const handleSendExampleVideo = async (productName: string) => {
    if (!selectedLead || !(selectedLead as any).isReal) return;
    const newMsg: ChatMessage = {
      id: `msg-example-video-${Date.now()}`,
      sender: 'agent',
      type: 'file',
      text: `🎥 Vídeo de exemplo: ${productName}`,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    };
    setLeads((prev) => prev.map((l) => (l.id === selectedLead.id ? { ...l, messages: [...(l.messages || []), newMsg] } : l)));

    try {
      const res = await apiFetch(`/api/conversations/${encodeURIComponent(selectedLead.phone)}/send-example-video`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productName }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      console.error('Falha ao enviar vídeo de exemplo:', err);
      markMessageFailed(selectedLead.id, newMsg.id, `Falha ao enviar o vídeo de exemplo pro cliente — ele NÃO recebeu. Tente reenviar.`);
    }
  };

  // A lista resumida devolve apenas a última mensagem. Um ID estável detecta
  // novidade sem transportar o histórico inteiro em cada polling.
  const lastMessageIdRef = useRef<Map<string, string | null>>(new Map());
  const activeLeadPhoneRef = useRef<string | null>(null);
  const fetchConversationsDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const historyRequestsInFlightRef = useRef<Set<string>>(new Set());
  const olderMessagesRequestsInFlightRef = useRef<Set<string>>(new Set());
  const newerMessagesRequestsInFlightRef = useRef<Set<string>>(new Set());
  // Cada request captura o tenant em que começou. Quando o operador troca de
  // empresa, respostas atrasadas do tenant anterior não podem alterar a fila,
  // o histórico aberto nem o aviso de erro do tenant novo.
  const activeTenantIdRef = useRef(activeTenant.id);
  activeTenantIdRef.current = activeTenant.id;
  // Achado real em produção (mensagem só aparecia ao sair e reabrir a
  // conversa): o handler `source.onmessage` do SSE (mais abaixo) mora num
  // `useEffect` que só reexecuta quando o tenant muda — então ele fica
  // fechado pra sempre sobre o `leads` de quando essa conexão foi aberta.
  // `loadNewerMessages` (abaixo) lia `leads.find(...)` direto desse
  // closure "congelado", então o guard `!lead?.historyLoaded` via um lead
  // desatualizado (às vezes nem encontrava o lead) e saía sem fazer nada —
  // silencioso, sem erro no console. Reabrir a conversa "funcionava" só
  // porque `handleSelectLead` é recriado a cada render, com `leads` real.
  // Mesmo padrão já usado por `activeTenantIdRef` acima: uma ref espelhando
  // o estado, sempre atualizada, imune ao closure velho do efeito do SSE.
  const leadsRef = useRef(leads);
  leadsRef.current = leads;

  // Formata pra exibição (HH:MM) mas preserva o ISO cru em rawTimestamp — os
  // cursores de paginação (oldest/newestLoadedMessageTimestamp) e o separador
  // de dia (TASK-0281, ver isNewChatDateGroup/formatChatDateLabel abaixo)
  // precisam do valor completo (data + hora), não só da hora exibida no balão.
  const formatMessagesForDisplay = (rawMessages: ChatMessage[]): ChatMessage[] =>
    rawMessages.map((message) => ({
      ...message,
      rawTimestamp: message.timestamp,
      timestamp: new Date(message.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    }));

  // TASK-0280 (achado real, "Carregando histórico completo" toda vez que
  // abre uma conversa, demora e atrapalha em rede fraca): antes buscava a
  // conversa INTEIRA (getConversation) só pra abrir o chat. Agora busca só a
  // última página (igual ao WhatsApp real) — o resto vem sob demanda em
  // loadOlderMessages, conforme o operador rola pra cima.
  const loadRealConversationHistory = async (phone: string, leadId: string) => {
    const requestTenantId = activeTenantIdRef.current;
    if (historyRequestsInFlightRef.current.has(phone)) return;
    historyRequestsInFlightRef.current.add(phone);
    setLeads((prev) => prev.map((lead) => lead.id === leadId ? { ...lead, historyLoading: true } : lead));
    try {
      const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/messages?limit=30`);
      const data = await response.json().catch(() => null);
      if (activeTenantIdRef.current !== requestTenantId || !response.ok || !data?.messages) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      const rawMessages: ChatMessage[] = data.messages;
      const messages = formatMessagesForDisplay(rawMessages);
      if (activeTenantIdRef.current !== requestTenantId) return;
      const lastMessage = messages[messages.length - 1];
      setLeads((prev) => prev.map((lead) => lead.id === leadId ? {
        ...lead,
        messages,
        textContent: lastMessage?.text || lead.textContent,
        historyLoaded: true,
        historyLoading: false,
        lastMessageId: lastMessage?.id,
        oldestLoadedMessageTimestamp: rawMessages[0]?.timestamp,
        newestLoadedMessageTimestamp: rawMessages[rawMessages.length - 1]?.timestamp,
        hasMoreOlderMessages: Boolean(data.hasMore),
      } : lead));
    } catch (err: any) {
      if (activeTenantIdRef.current !== requestTenantId) return;
      setLeads((prev) => prev.map((lead) => lead.id === leadId ? { ...lead, historyLoading: false } : lead));
      setErrorMsg(err?.message || 'Não foi possível carregar o histórico desta conversa.');
    } finally {
      historyRequestsInFlightRef.current.delete(phone);
    }
  };

  // TASK-0280 — busca a página anterior à mais antiga já carregada, disparada
  // ao rolar a conversa pro topo (ver handleMessagesScroll). Preserva a
  // posição visual: como as mensagens antigas são inseridas ANTES das que já
  // estão na tela, sem compensar o scroll o operador veria o conteúdo
  // "pular" pra baixo (a lista cresce por cima do que ele estava vendo).
  const loadOlderMessages = async (phone: string, leadId: string) => {
    const lead = leads.find((l) => l.id === leadId) as any;
    if (!lead || lead.hasMoreOlderMessages === false || lead.loadingOlderMessages) return;
    if (olderMessagesRequestsInFlightRef.current.has(phone)) return;
    const cursor = lead.oldestLoadedMessageTimestamp;
    if (!cursor) return;
    const requestTenantId = activeTenantIdRef.current;
    olderMessagesRequestsInFlightRef.current.add(phone);
    setLeads((prev) => prev.map((l) => l.id === leadId ? { ...l, loadingOlderMessages: true } : l));
    const container = messagesContainerRef.current;
    const scrollHeightBefore = container?.scrollHeight ?? 0;
    try {
      const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/messages?limit=30&before=${encodeURIComponent(cursor)}`);
      const data = await response.json().catch(() => null);
      if (activeTenantIdRef.current !== requestTenantId || !response.ok || !data?.messages) {
        throw new Error(data?.error || `HTTP ${response.status}`);
      }
      const rawOlder: ChatMessage[] = data.messages;
      const older = formatMessagesForDisplay(rawOlder);
      if (activeTenantIdRef.current !== requestTenantId) return;
      setLeads((prev) => prev.map((l) => l.id === leadId ? {
        ...l,
        messages: [...older, ...(l.messages || [])],
        loadingOlderMessages: false,
        oldestLoadedMessageTimestamp: rawOlder[0]?.timestamp ?? l.oldestLoadedMessageTimestamp,
        hasMoreOlderMessages: Boolean(data.hasMore),
      } : l));
      // Restaura a posição de leitura depois do DOM crescer por cima —
      // requestAnimationFrame garante que o navegador já recalculou o
      // scrollHeight novo antes de ajustar o scrollTop.
      requestAnimationFrame(() => {
        if (container) container.scrollTop = container.scrollHeight - scrollHeightBefore;
      });
    } catch (err: any) {
      if (activeTenantIdRef.current !== requestTenantId) return;
      setLeads((prev) => prev.map((l) => l.id === leadId ? { ...l, loadingOlderMessages: false } : l));
      setErrorMsg(err?.message || 'Não foi possível carregar mensagens anteriores desta conversa.');
    } finally {
      olderMessagesRequestsInFlightRef.current.delete(phone);
    }
  };

  // TASK-0280 — substitui a antiga recarga da conversa inteira a cada evento
  // SSE (loadRealConversationHistory de novo, que descartaria as páginas
  // antigas já carregadas pelo scroll) por buscar só o que é mais novo que o
  // já exibido e anexar ao final.
  const loadNewerMessages = async (phone: string, leadId: string) => {
    const lead = leadsRef.current.find((l) => l.id === leadId) as any;
    if (!lead?.historyLoaded || newerMessagesRequestsInFlightRef.current.has(phone)) return;
    const cursor = lead.newestLoadedMessageTimestamp;
    if (!cursor) return;
    const requestTenantId = activeTenantIdRef.current;
    newerMessagesRequestsInFlightRef.current.add(phone);
    try {
      const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/messages?after=${encodeURIComponent(cursor)}`);
      const data = await response.json().catch(() => null);
      if (activeTenantIdRef.current !== requestTenantId || !response.ok || !data?.messages) return;
      const rawNewer: ChatMessage[] = data.messages;
      if (!rawNewer.length) return;
      const newer = formatMessagesForDisplay(rawNewer);
      setLeads((prev) => prev.map((l) => {
        if (l.id !== leadId) return l;
        const existingIds = new Set((l.messages || []).map((m) => m.id));
        const toAppend = newer.filter((m) => !existingIds.has(m.id));
        if (!toAppend.length) return l;
        const lastMessage = toAppend[toAppend.length - 1];
        return {
          ...l,
          messages: [...(l.messages || []), ...toAppend],
          textContent: lastMessage?.text || l.textContent,
          lastMessageId: lastMessage?.id,
          newestLoadedMessageTimestamp: rawNewer[rawNewer.length - 1]?.timestamp,
        };
      }));
    } catch {
      // Silencioso: o poll de segurança e o próximo evento SSE cobrem uma falha pontual.
    } finally {
      newerMessagesRequestsInFlightRef.current.delete(phone);
    }
  };

  // Busca conversas reais de WhatsApp (recebidas via webhook) e mescla na
  // lista — sem substituir os leads de exemplo/simulados que já existirem.
  useEffect(() => {
    let cancelled = false;
    const requestTenantId = activeTenant.id;
    // Zera a contagem anterior a cada (re)início do efeito — inclui a troca
    // de tenant, pra não arriscar comparar a contagem de mensagens de um
    // telefone contra o valor guardado de um tenant diferente.
    lastMessageIdRef.current = new Map();
    activeLeadPhoneRef.current = null;
    // Troca de tenant: zera a lista na hora (o cache em localStorage foi
    // removido, ver achado de auditoria acima) — fica vazia até
    // fetchRealConversations() terminar logo abaixo, em vez de arriscar
    // mostrar a lista do tenant anterior.
    setLeads([]);

    setAtendimentoFlags(null);
    setPreviewTenantId(null);
    setAtendimentoTodayOpen(false);
    setTodayThreadAnchor(null);
    setFollowUpContact(null);
    setComposerFocused(false);
    setActiveListPage(emptyListPage());
    setArchivedListPage(emptyListPage());
    setListLoading(false);
    setArchivedListLoading(false);

    const requests = new Set<string>();
    const viewKey = () => JSON.stringify([listViewRef.current.search, listViewRef.current.filter, listViewRef.current.label]);
    let activeRequestVersion = 0;
    let archivedRequestVersion = 0;
    const fetchListPage = async (scope: ListScope, offset = 0, phone?: string, reset = false) => {
      const view = listViewRef.current;
      const key = scope === 'active' ? viewKey() : '';
      const legacyLabel = scope === 'active' && Boolean(view.label);
      if (reset && scope === 'active') activeRequestVersion++;
      if (reset && scope === 'archived') archivedRequestVersion++;
      const version = scope === 'active' ? activeRequestVersion : archivedRequestVersion;
      const tag = JSON.stringify([scope, offset, key, version, phone]);
      if (requests.has(tag)) return;
      requests.add(tag);
      const valid = () => !cancelled && activeTenantIdRef.current === requestTenantId &&
        (scope !== 'active' || (viewKey() === key && version === activeRequestVersion)) &&
        (scope !== 'archived' || version === archivedRequestVersion);
      const loading = scope === 'active' ? setListLoading : scope === 'archived' ? setArchivedListLoading : undefined;
      if (reset) {
        if (scope === 'active') setActiveListPage(emptyListPage());
        if (scope === 'archived') setArchivedListPage(emptyListPage());
      }
      loading?.(true);
      try {
        const params = new URLSearchParams({
          archived: 'true',
          pageSize: scope === 'phone' ? '1' : String(CONVERSATION_LIST_BATCH_SIZE),
          offset: String(offset),
          scope: scope === 'phone' || scope === 'catalog' ? 'all' : scope,
        });
        if (scope === 'active') {
          if (view.search) params.set('q', view.search);
          if (view.filter !== 'all') params.set('filter', view.filter);
        }
        if (scope === 'phone' && phone) params.set('phone', phone);
        // Label normalization still uses the legacy path until a paginated
        // directory supports it; ordinary inbox polling stays bounded.
        const response = await apiFetch(scope === 'catalog' ? '/api/conversations?archived=true' : legacyLabel ? '/api/conversations' : '/api/conversations?' + params.toString());
        if (!response.ok || !valid()) return;
        const data = await response.json();
        if (!valid()) return;
        if (scope === 'active' && offset === 0 && !legacyLabel) {
          setAtendimentoFlags({ tenantId: requestTenantId, today: data.todayEnabled === true, mobile: data.todayMobileEnabled === true,
            allowMobilePreview: data.todayMobilePreviewAllowed === true, hideContactSummary: data.hideContactSummary === true });
        }
        const realConversations: { phone: string; name?: string; messages?: ChatMessage[]; lastMessageId?: string; lastMessageSender?: ChatMessage['sender']; updatedAt: string; geoRestriction?: { detectedAt: string; country: string; reason: string }; labels?: string[]; archivedAt?: string; pinnedAt?: string; muted?: boolean; manuallyUnread?: boolean; aiBlockedAt?: string; adHeadline?: string; adGreetingMatchedAt?: string; unreadCount: number; lastLeadMessageAt?: string; phoneNumberId?: string | null }[] = data.conversations || [];
        const ids = realConversations.map((conv) => 'real-' + conv.phone);
        const nextOffset: number | null = typeof data.nextOffset === 'number' ? data.nextOffset : null;
        if (scope === 'active' || scope === 'archived') {
          const updatePage = scope === 'active' ? setActiveListPage : setArchivedListPage;
          updatePage((previous) => {
            if (offset === 0 && (reset || !previous.loaded || previous.ids.length <= CONVERSATION_LIST_BATCH_SIZE || legacyLabel)) {
              return { ids, nextOffset, loaded: true };
            }
            return {
              ids: Array.from(new Set(offset === 0 ? [...ids, ...previous.ids] : [...previous.ids, ...ids])),
              nextOffset: offset === 0 ? previous.nextOffset : nextOffset,
              loaded: true,
            };
          });
        } else if (scope === 'phone' && phone && ids.length === 0) {
          // Only a scoped lookup can distinguish deletion from movement to another page.
          const removed = 'real-' + phone;
          setActiveListPage((prev) => ({ ...prev, ids: prev.ids.filter((id) => id !== removed) }));
          setArchivedListPage((prev) => ({ ...prev, ids: prev.ids.filter((id) => id !== removed) }));
          setLeads((prev) => prev.filter((lead) => lead.id !== removed));
        }

        // Ids que ganharam mensagem nova de CLIENTE nesta rodada (não conta
        // mensagem enviada pelo próprio operador/IA, nem a primeira carga —
        // só dispara quando já existia uma contagem anterior pra comparar).
        const newlyArrivedIds: string[] = [];
        for (const conv of realConversations) {
          const id = `real-${conv.phone}`;
          const currentLastMessageId = conv.lastMessageId || conv.messages?.[0]?.id || null;
          const hadPrevious = lastMessageIdRef.current.has(id);
          const previousLastMessageId = lastMessageIdRef.current.get(id);
          const lastIncomingSender = conv.lastMessageSender || conv.messages?.[0]?.sender;
          if (hadPrevious && previousLastMessageId !== currentLastMessageId && lastIncomingSender === 'lead') {
            newlyArrivedIds.push(id);
          }
          lastMessageIdRef.current.set(id, currentLastMessageId);
        }

        setLeads((prev) => {
          // Preserve loaded chat history while scoping the visible rows to the current page set.
          const byId = new Map(prev.map((lead) => [lead.id, lead]));
          for (const conv of realConversations) {
            const id = `real-${conv.phone}`;
            const existing = byId.get(id);
            const previewMessages = conv.messages || [];
            const lastText = previewMessages[previewMessages.length - 1]?.text || '';
            byId.set(id, {
              ...(existing as any || {}),
              id,
              name: conv.name || conv.phone,
              phone: conv.phone,
              // Achado real em produção: a lista mostrava o ISO cru
              // ("2026-08-08T22:21:05.751+00:00") em vez de só o horário —
              // mesmo formato usado em todo o resto do painel (toLocaleTimeString).
              timestamp: new Date(conv.updatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
              // updatedAt cru (ISO completo) só pra ordenação — timestamp
              // acima já virou "HH:MM" pra exibição, e new Date("HH:MM") é
              // Invalid Date, então o comparador de ordenação abaixo nunca
              // conseguia comparar conversas reais de verdade (ficava sempre
              // na ordem que já estava, nunca subia a mais recente pro topo).
              updatedAtIso: conv.updatedAt,
              status: 'transcribed',
              textContent: lastText,
              // Mesmo achado do timestamp da lista (ISO cru em vez de só o
              // horário) também acontecia em CADA bolha de mensagem dentro
              // da conversa — msg.timestamp vem de created_at (Postgres) sem
              // nenhuma formatação, diferente das mensagens mock/locais que
              // já nascem formatadas via toLocaleTimeString.
              // O polling não deve apagar o histórico completo já aberto nem
              // baixá-lo novamente; para leads ainda fechados, mantém somente
              // a última mensagem da prévia.
              messages: (existing as any)?.historyLoaded
                ? ((existing as any).messages || [])
                : previewMessages.map((m) => ({
                    ...m,
                    timestamp: new Date(m.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
                  })),
              historyLoaded: Boolean((existing as any)?.historyLoaded),
              historyLoading: Boolean((existing as any)?.historyLoading),
              lastMessageId: conv.lastMessageId,
              isReal: true,
              geoRestriction: conv.geoRestriction,
              // Etiquetas e estado de organização vêm sempre do servidor
              // (fonte da verdade), igual ao geoRestriction acima —
              // sobrescreve qualquer valor otimista local a cada rodada do
              // polling.
              conversationLabels: conv.labels || [],
              archivedAt: conv.archivedAt,
              pinnedAt: conv.pinnedAt,
              muted: !!conv.muted,
              manuallyUnread: !!conv.manuallyUnread,
              aiBlockedAt: conv.aiBlockedAt,
              adHeadline: conv.adHeadline,
              adGreetingMatchedAt: conv.adGreetingMatchedAt,
              unreadCount: conv.unreadCount ?? 0,
              lastLeadMessageAt: conv.lastLeadMessageAt,
              phoneNumberId: conv.phoneNumberId ?? null,
            } as any);
          }
          return Array.from(byId.values());
        });

        if (newlyArrivedIds.length > 0) {
          setFlashLeadIds((prev) => {
            const next = new Set(prev);
            newlyArrivedIds.forEach((id) => next.add(id));
            return next;
          });
          newlyArrivedIds.forEach((id) => {
            setTimeout(() => {
              setFlashLeadIds((prev) => {
                if (!prev.has(id)) return prev;
                const next = new Set(prev);
                next.delete(id);
                return next;
              });
            }, 1400);
          });
        }
      } catch {
        // A later refresh can recover without closing the chat.
      } finally {
        requests.delete(tag);
        if (valid()) loading?.(false);
      }
    };

    fetchListPageRef.current = fetchListPage;
    const refreshFirstPages = () => {
      void fetchListPage('active');
      if (listViewRef.current.showArchived) void fetchListPage('archived');
    };
    refreshFirstPages();

    // Aviso em tempo real (SSE) no lugar do polling de 8s — ver
    // server/services/conversationEvents.ts e a rota /api/conversations/stream.
    // TASK-0311 (TASK-0249 item 1): a sessão virou cookie httpOnly —
    // EventSource manda esse cookie sozinho em toda conexão same-origem
    // (mesma regra do fetch), então a rota autentica pelo cookie igual
    // qualquer outra rota protegida; não precisa mais do token por
    // querystring (nem de checar aqui se "havia" um token antes de abrir).
    let source: EventSource | null = null;
    {
      // EventSource nativo não manda header customizado (X-Tenant-Id que
      // apiFetch já anexa sozinho) — o tenant do seletor (saas_admin) ainda
      // vai por querystring aqui, mesma exceção de resolveTenantId no backend.
      const tenantOverride = getTenantOverride();
      const streamUrl = tenantOverride
        ? `/api/conversations/stream?tenantId=${encodeURIComponent(tenantOverride)}`
        : '/api/conversations/stream';
      source = new EventSource(streamUrl);
      // O evento carrega o telefone que mudou — reaproveita o mesmo fetch da
      // lista em vez de montar um merge separado por telefone, então cobre
      // também o caso de conversa apagada. `aiReplyStatus` (opcional) é um
      // sinal à parte, não liga a nenhuma mudança de mensagem por si só —
      // ver aiReplyStatusByPhone acima.
      source.onmessage = (event) => {
        let payload;
        try { payload = JSON.parse(event.data); } catch { return; }
        const delivery = payload?.messageDelivery;
        if (delivery) {
          const rank = { submitted: 1, failed: 2, delivered: 3, read: 4 } as const;
          const status = delivery.status as keyof typeof rank;
          const phone = payload?.phone;
          if (typeof phone !== 'string' || typeof delivery.id !== 'string' || !Object.hasOwn(rank, status)) return;
          if (getTenantOverride() !== tenantOverride || activeTenantIdRef.current !== requestTenantId) return;
          setLeads(prev => prev.map(lead => {
            if (lead.phone !== phone || lead.id !== `real-${phone}`) return lead;
            const messages = lead.messages || [];
            if (!messages.some(msg => msg.id === delivery.id && msg.sender === 'agent')) return lead;
            return { ...lead, messages: messages.map(msg => msg.id === delivery.id && msg.sender === 'agent'
              && (!msg.deliveryStatus || rank[status] > rank[msg.deliveryStatus]) ? { ...msg, deliveryStatus: status } : msg) };
          }));
          return;
        }
        // Achado real de consumo de egress do Supabase (01/09/2026): cada
        // evento SSE (inclusive um simples "entregue"/"lida", sem nenhuma
        // mudança visível na lista) disparava um GET /api/conversations
        // completo — com WhatsApp real trocando mensagens o dia todo, isso
        // rebuscava a lista inteira dezenas de vezes por minuto. Um debounce
        // curto agrupa uma rajada de eventos próximos (comum quando várias
        // mensagens/status chegam quase juntos) numa única busca, sem mudar
        // o comportamento percebido — a lista já atualiza via
        // loadRealConversationHistory pra conversa aberta, então 400ms de
        // atraso na lista de fora não é perceptível.
        if (!payload?.aiReplyStatus) {
          if (fetchConversationsDebounceRef.current) clearTimeout(fetchConversationsDebounceRef.current);
          fetchConversationsDebounceRef.current = setTimeout(refreshFirstPages, 400);
        }
        try {
          const phone: string | undefined = payload?.phone;
          if (phone && !payload?.aiReplyStatus) {
            const id = 'real-' + phone;
            if (activeListPageRef.current.ids.indexOf(id) >= CONVERSATION_LIST_BATCH_SIZE || phone === activeLeadPhoneRef.current) {
              void fetchListPage('phone', 0, phone);
            }
          }
          if (phone && phone === activeLeadPhoneRef.current) {
            void loadNewerMessages(phone, `real-${phone}`);
          }
          const status: 'generating' | 'drafted' | 'safety_blocked' | 'escalated' | 'awaiting_human' | 'template_sent' | 'sent' | 'delivery_failed' | 'failed' | 'skipped_out_of_scope' | 'skipped_operator_active' | undefined = payload?.aiReplyStatus;
          if (!phone || !status) return;
          if (status === 'generating' || status === 'drafted') {
            setAiReplyStatusByPhone((prev) => ({ ...prev, [phone]: 'generating' }));
          } else if (status === 'sent' || status === 'template_sent' || status === 'skipped_out_of_scope' || status === 'skipped_operator_active') {
            // TASK-0411 — a IA decidiu de propósito não responder (fora do
            // escopo definido nas Regras de negócio do tenant); limpa o
            // spinner de "gerando" na hora, sem passar pelo alerta amarelo
            // de "aguardando humano" (que sugeriria uma falha/escalonamento
            // real, o que isso não é). TASK-0428: mesmo tratamento quando a
            // IA cedeu a vez porque o operador respondeu manualmente
            // enquanto a resposta ainda estava sendo gerada.
            setAiReplyStatusByPhone((prev) => {
              if (!(phone in prev)) return prev;
              const { [phone]: _removed, ...rest } = prev;
              return rest;
            });
          } else {
            const localStatus = status === 'delivery_failed' ? 'delivery_failed' : 'awaiting_human';
            setAiReplyStatusByPhone((prev) => ({ ...prev, [phone]: localStatus }));
            // Some sozinho depois de alguns segundos — o escalonamento e os
            // eventos persistidos permanecem disponíveis para auditoria.
            setTimeout(() => {
              setAiReplyStatusByPhone((prev) => {
                if (prev[phone] !== localStatus) return prev;
                const { [phone]: _removed, ...rest } = prev;
                return rest;
              });
            }, 9000);
          }
        } catch {
          // Heartbeat (": heartbeat\n\n") ou payload antigo sem JSON válido — ignora.
        }
      };
      // EventSource já reconecta sozinho no browser depois de erro/queda de
      // conexão — não precisa de lógica de retry manual aqui.
    }

    // Rede de segurança: cobre o intervalo entre uma queda do processo (o
    // pub/sub do SSE é em memória, ver conversationEvents.ts) e a
    // reconexão real do EventSource, sem voltar a bater a cada 8s.
    const safetyPoll = setInterval(refreshFirstPages, 90000);

    return () => {
      cancelled = true;
      fetchListPageRef.current = null;
      source?.close();
      clearInterval(safetyPoll);
      if (fetchConversationsDebounceRef.current) clearTimeout(fetchConversationsDebounceRef.current);
    };
    // `activeTenant.id` como dependência: sem isso, trocar de conta (ou o
    // saas_admin trocar de tenant) no mesmo componente montado (ele nunca
    // desmonta, ver comentário em App.tsx) deixava o fetch/SSE presos no
    // token/tenant de quando o componente montou pela primeira vez —
    // só se atualizava depois de até 90s (o poll de segurança) ou de uma
    // reconexão de SSE por acaso, nunca de forma imediata.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant.id]);

  // Sugestões de etiqueta pro autocomplete — todas as já usadas nesse tenant
  // (evita "Interesada en pestañas" e "Interessada em Pestañas" como duas
  // etiquetas por erro de digitação). Refeito depois de cada etiqueta nova.
  const refreshLabelSuggestions = async () => {
    try {
      const res = await apiFetch('/api/conversation-labels');
      if (!res.ok) return;
      const data = await res.json();
      if (Array.isArray(data.labels)) setTenantLabelSuggestions(data.labels);
    } catch {
      // silencioso — sugestões são só conveniência, não bloqueiam a função principal
    }
  };

  useEffect(() => {
    refreshLabelSuggestions();
  }, []);

  // TASK-0190 — recarrega a lista de sugestões-padrão já dispensadas ao
  // trocar de tenant (saas_admin usa o seletor de tenant no Header), senão
  // ficaria comparando o Set carregado no mount contra o tenant errado.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(dismissedDefaultSuggestionsKey(activeTenant.id));
      setDismissedDefaultSuggestions(saved ? new Set(JSON.parse(saved)) : new Set());
    } catch {
      setDismissedDefaultSuggestions(new Set());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTenant.id]);

  const openLabelManager = async () => {
    setIsLabelManagerOpen(true);
    setIsLoadingLabelCatalog(true);
    try {
      const res = await apiFetch('/api/conversation-labels/catalog');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.labels)) setLabelCatalog(data.labels);
      }
    } finally {
      setIsLoadingLabelCatalog(false);
    }
  };

  // Renomear/apagar agem em TODAS as conversas do tenant de uma vez (ver
  // renameLabelForTenant/deleteLabelForTenant em conversationLabelStore.ts).
  // fetchRealConversations vive só dentro do useEffect de polling/SSE (não dá
  // pra chamar daqui) — em vez de recarregar tudo do servidor, aplica a mesma
  // transformação direto no estado local de `leads`, já sabendo exatamente
  // qual etiqueta mudou.
  const handleRenameLabelCatalog = async (oldLabel: string, newLabel: string) => {
    const trimmedNew = newLabel.trim();
    const res = await apiFetch(`/api/conversation-labels/${encodeURIComponent(oldLabel)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newLabel: trimmedNew }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const oldKey = normalizeLabelText(oldLabel);
    setLeads((prev) => prev.map((l) => {
      const current = (l as any).conversationLabels as string[] | undefined;
      if (!current?.some((x) => normalizeLabelText(x) === oldKey)) return l;
      const alreadyHasNew = current.some((x) => normalizeLabelText(x) === normalizeLabelText(trimmedNew) && normalizeLabelText(x) !== oldKey);
      const next = alreadyHasNew
        ? current.filter((x) => normalizeLabelText(x) !== oldKey)
        : current.map((x) => (normalizeLabelText(x) === oldKey ? trimmedNew : x));
      return { ...l, conversationLabels: next } as any;
    }));
    setLabelCatalog((prev) => {
      const withoutOld = prev.filter((entry) => normalizeLabelText(entry.label) !== oldKey);
      const existingNew = prev.find((entry) => normalizeLabelText(entry.label) === normalizeLabelText(trimmedNew));
      const oldEntry = prev.find((entry) => normalizeLabelText(entry.label) === oldKey);
      const mergedCount = (existingNew?.usageCount || 0) + (oldEntry?.usageCount || 0);
      return [...withoutOld.filter((entry) => normalizeLabelText(entry.label) !== normalizeLabelText(trimmedNew)), { label: trimmedNew, usageCount: mergedCount || 1 }]
        .sort((a, b) => b.usageCount - a.usageCount);
    });
    refreshLabelSuggestions();
  };

  const handleDeleteLabelCatalog = async (label: string) => {
    const res = await apiFetch(`/api/conversation-labels/${encodeURIComponent(label)}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    const key = normalizeLabelText(label);
    setLeads((prev) => prev.map((l) => {
      const current = (l as any).conversationLabels as string[] | undefined;
      if (!current?.some((x) => normalizeLabelText(x) === key)) return l;
      return { ...l, conversationLabels: current.filter((x) => normalizeLabelText(x) !== key) } as any;
    }));
    setLabelCatalog((prev) => prev.filter((entry) => normalizeLabelText(entry.label) !== key));
    refreshLabelSuggestions();

    // TASK-0190 — se a etiqueta excluída é uma das sugestões-padrão fixas no
    // código (BEAUTY_STUDIO_LABEL_SUGGESTIONS), o DELETE acima não apaga
    // nada de verdade (nunca existiu como conversation_labels — é só texto
    // fixo) e ela reapareceria imediatamente sem isto. Guarda a dispensa por
    // navegador+tenant pra filtrar essas sugestões na renderização.
    setDismissedDefaultSuggestions((prev) => {
      const next = new Set(prev);
      next.add(key);
      try {
        localStorage.setItem(dismissedDefaultSuggestionsKey(activeTenant.id), JSON.stringify(Array.from(next)));
      } catch {
        // localStorage indisponível (modo privado, quota) — a dispensa só não sobrevive a um refresh
      }
      return next;
    });
  };

  const normalizeLabelText = (label: string) =>
    label.trim().normalize('NFD').replace(new RegExp(`[${String.fromCharCode(0x0300)}-${String.fromCharCode(0x036f)}]`, 'g'), '').toLowerCase();

  // Adiciona/remove etiqueta — metadado só do painel (conversationLabelStore.ts),
  // nunca reflete no WhatsApp real. Leads de demonstração (sem backend) só
  // atualizam o estado local, com a mesma regra de normalização de duplicata.
  const handleAddLabel = async (leadId: string, label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    const lead = leads.find((l) => l.id === leadId);
    if (!lead) return;

    if ((lead as any).isReal) {
      try {
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(lead.phone)}/labels`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ label: trimmed }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, conversationLabels: data.labels } : l)));
        refreshLabelSuggestions();
      } catch (err) {
        console.error('Falha ao adicionar etiqueta no servidor:', err);
        setErrorMsg('Não foi possível adicionar essa etiqueta no servidor. Tente de novo.');
      }
      return;
    }

    setLeads((prev) => prev.map((l) => {
      if (l.id !== leadId) return l;
      const existing = l.conversationLabels || [];
      if (existing.some((e) => normalizeLabelText(e) === normalizeLabelText(trimmed))) return l;
      return { ...l, conversationLabels: [...existing, trimmed] };
    }));
  };

  const handleRemoveLabel = async (leadId: string, label: string) => {
    const lead = leads.find((l) => l.id === leadId);
    if (!lead) return;

    if ((lead as any).isReal) {
      try {
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(lead.phone)}/labels/${encodeURIComponent(label)}`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, conversationLabels: data.labels } : l)));
      } catch (err) {
        console.error('Falha ao remover etiqueta no servidor:', err);
        setErrorMsg('Não foi possível remover essa etiqueta no servidor. Tente de novo.');
      }
      return;
    }

    setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, conversationLabels: (l.conversationLabels || []).filter((x) => x !== label) } : l)));
  };

  const selectedLead = leads.find((l) => l.id === activeLeadId) || leads[0];
  const threadResolutionAnchor = atendimentoTodayEnabled && todayThreadAnchor?.tenantId === activeTenant.id &&
    todayThreadAnchor.phone === selectedLead?.phone ? todayThreadAnchor : null;

  const refreshContactContext = React.useCallback(async (clearPrevious = true) => {
    const phone = selectedLead?.phone;
    const tenantId = activeTenant?.id;
    const isRealConversation = Boolean((selectedLead as any)?.isReal);
    const requestId = ++contactContextRequestRef.current;
    if (!phone || !tenantId || !isRealConversation) {
      setContactContext(null);
      setContactContextPhone(null);
      setContactContextTenantId(null);
      setIsContactContextLoading(false);
      return;
    }

    // Vincula o estado ao telefone E tenant antes do request. Durante a troca
    // de lead/empresa, o render nunca pode reaproveitar a memória anterior.
    setContactContextPhone(phone);
    setContactContextTenantId(tenantId);
    // Poll mantém somente o snapshot ainda válido; troca de lead/configuração limpa antes.
    if (clearPrevious) setContactContext(null);
    setIsContactContextLoading(true);
    try {
      const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/context`);
      const data = await response.json().catch(() => null);
      if (!response.ok || !data || typeof data.available !== 'boolean') throw new Error(data?.error || `HTTP ${response.status}`);
      if (requestId === contactContextRequestRef.current) setContactContext(data as ContactAgentContext);
    } catch {
      if (requestId === contactContextRequestRef.current) {
        setContactContext({ available: false, unavailable: { memory: true, trace: true }, memory: null, latestDecision: null });
      }
    } finally {
      if (requestId === contactContextRequestRef.current) setIsContactContextLoading(false);
    }
  }, [activeTenant?.id, selectedLead?.phone, (selectedLead as any)?.isReal]);

  useEffect(() => {
    void refreshContactContext();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refreshContactContext(false);
    }, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') void refreshContactContext(false); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [refreshContactContext, agentStatus, adsOnly, leadsOnly, selectedLead?.aiBlockedAt, selectedLead?.messages?.length, aiReplyStatusByPhone[selectedLead?.phone || '']]);

  const visibleContactContext = contactContextTenantId === activeTenant?.id && contactContextPhone === selectedLead?.phone ? contactContext : null;

  const refreshContactJourney = React.useCallback(async () => {
    const phone = selectedLead?.phone;
    const tenantId = activeTenant?.id;
    const isRealConversation = Boolean((selectedLead as any)?.isReal);
    const requestId = ++contactJourneyRequestRef.current;
    if (hideContactTab || !phone || !tenantId || !isRealConversation) {
      setContactJourney([]);
      setContactJourneyPhone(null);
      setContactJourneyTenantId(null);
      setIsContactJourneyLoading(false);
      return;
    }

    setContactJourneyPhone(phone);
    setContactJourneyTenantId(tenantId);
    setIsContactJourneyLoading(true);
    try {
      const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/journey`);
      const data = await response.json().catch(() => null);
      if (!response.ok || !Array.isArray(data?.events)) throw new Error(data?.error || `HTTP ${response.status}`);
      if (requestId === contactJourneyRequestRef.current) setContactJourney(data.events as ContactJourneyEvent[]);
    } catch {
      if (requestId === contactJourneyRequestRef.current) setContactJourney([]);
    } finally {
      if (requestId === contactJourneyRequestRef.current) setIsContactJourneyLoading(false);
    }
  }, [activeTenant?.id, selectedLead?.phone, (selectedLead as any)?.isReal, hideContactTab]);

  useEffect(() => {
    void refreshContactJourney();
  }, [refreshContactJourney]);

  const visibleContactJourney = contactJourneyTenantId === activeTenant?.id && contactJourneyPhone === selectedLead?.phone ? contactJourney : [];

  // Achado real (pedido do dono do produto, 04/09/2026): o badge "24h" e o
  // bloqueio de reengajamento congelavam no valor buscado quando a conversa
  // foi aberta — `serviceWindow.withinWindow`/`hoursRemaining` vêm prontos do
  // servidor e refreshContactContext só roda de novo em poucos gatilhos
  // manuais (trocar de lead, editar memória, etc.), nunca sozinho por tempo.
  // Um operador com a conversa aberta por horas via "aberta"/contagem antiga
  // mesmo depois da janela real ter fechado. Corrigido recalculando ao vivo
  // a partir de `windowExpiresAt` (timestamp absoluto, não muda) + um
  // relógio que atualiza a cada minuto, em vez de confiar nos campos
  // booleanos já calculados que o servidor devolveu no momento do fetch.
  const [windowStatusNowTick, setWindowStatusNowTick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setWindowStatusNowTick(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  const getLiveServiceWindowStatus = React.useCallback(
    (serviceWindow?: ContactAgentContext['serviceWindow'] | null): { isWindowOpen: boolean; hoursRemaining: number } => {
      if (!serviceWindow) return { isWindowOpen: true, hoursRemaining: 24 };
      if (!serviceWindow.windowExpiresAt) return { isWindowOpen: false, hoursRemaining: 0 };
      const msRemaining = new Date(serviceWindow.windowExpiresAt).getTime() - windowStatusNowTick;
      return {
        isWindowOpen: msRemaining > 0,
        hoursRemaining: Math.max(0, Math.ceil(msRemaining / (60 * 60 * 1000))),
      };
    },
    [windowStatusNowTick]
  );

  // Checa 1x por tenant se há WABA configurado, pra já bloquear "Reabrir a
  // conversa" na página quando não há (ver GET /api/conversations/:phone/templates
  // em conversations.ts — reason: 'waba_not_configured'). Falha de rede não
  // marca nada (evita bloquear a página por causa de instabilidade
  // passageira; o modal ainda mostra o estado real e permite tentar de novo).
  useEffect(() => {
    const tenantId = activeTenant?.id;
    const phone = selectedLead?.phone;
    const isRealConversation = Boolean((selectedLead as any)?.isReal);
    // Só faz sentido no canal Meta — é o único com a restrição de
    // template/WABA fora da janela de 24h (ver aviso provider-aware acima).
    const isMetaChannel = Boolean((selectedLead as any)?.phoneNumberId);
    if (!tenantId || !phone || !isRealConversation || !isMetaChannel) return;
    if (reopenAvailability?.tenantId === tenantId) return;
    let cancelled = false;
    apiFetch(`/api/conversations/${encodeURIComponent(phone)}/templates`)
      .then((res) => res.json().catch(() => ({})))
      .then((data) => {
        if (cancelled) return;
        setReopenAvailability({ tenantId, wabaConfigured: data?.reason !== 'waba_not_configured' });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [activeTenant?.id, selectedLead?.phone, (selectedLead as any)?.isReal, (selectedLead as any)?.phoneNumberId, reopenAvailability?.tenantId]);

  const isReopenBlockedByWaba = reopenAvailability?.tenantId === activeTenant?.id && reopenAvailability.wabaConfigured === false;

  const handleSaveContactMemory = React.useCallback(async (patch: Partial<OperatorMemoryEditPayload>) => {
    const phone = selectedLead?.phone;
    if (!phone || !(selectedLead as any)?.isReal) throw new Error('Selecione uma conversa real para corrigir a memória.');
    const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/context/memory`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.success) throw new Error(data?.error || 'Não foi possível salvar a correção de memória.');
    await refreshContactContext();
  }, [refreshContactContext, selectedLead?.phone, (selectedLead as any)?.isReal]);

  const openOperatorFeedback = (kind: 'bug' | 'operator_idea') => {
    setOperatorFeedbackKind(kind);
    setOperatorFeedbackTitle('');
    setOperatorFeedbackDescription('');
    setIsHeaderMenuOpen(false);
  };

  const submitOperatorFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!operatorFeedbackKind || !selectedLead || !operatorFeedbackTitle.trim() || !operatorFeedbackDescription.trim()) return;
    setIsSubmittingOperatorFeedback(true);
    try {
      const response = await apiFetch('/api/quality-audit/reviews', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: operatorFeedbackKind,
          title: operatorFeedbackTitle.trim(),
          description: operatorFeedbackDescription.trim(),
          context: {
            source: 'whatsapp_conversation',
            conversationPhone: selectedLead.phone,
            leadName: selectedLead.name,
            conversationId: selectedLead.id,
          },
        }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Não foi possível registrar o feedback.');
      setOperatorFeedbackKind(null);
      setOperatorFeedbackTitle('');
      setOperatorFeedbackDescription('');
      setErrorMsg(null);
      console.info('Feedback operacional registrado:', data?.review?.id);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível registrar o feedback. Tente de novo.');
    } finally {
      setIsSubmittingOperatorFeedback(false);
    }
  };

  // Achado a pedido do dono do tenant: numa conversa real, "Enviar como:
  // Cliente" não faz sentido nenhum — não existe como forjar uma mensagem
  // de entrada de um cliente de verdade no WhatsApp, só resta atendente.
  // Esse toggle é resquício do modo demo (simular os dois lados de uma
  // conversa de teste); trava sempre em 'agent' assim que a conversa
  // selecionada é real, pra nunca ficar num estado que não bate com o que
  // o botão de enviar realmente faz.
  useEffect(() => {
    if ((selectedLead as any)?.isReal && senderRole !== 'agent') {
      setSenderRole('agent');
    }
  }, [selectedLead?.id, (selectedLead as any)?.isReal]);

  // Rola automaticamente quando o operador está no fim ou troca de conversa.
  // Se ele subiu para ler o histórico, a chegada de novas mensagens não o
  // empurra para baixo: o botão flutuante e o contador ficam disponíveis.
  useEffect(() => {
    const conversationId = selectedLead?.id;
    const messageCount = selectedLead?.messages?.length ?? 0;
    const conversationChanged = activeConversationForScrollRef.current !== conversationId;
    const previousMessageCount = lastMessageCountRef.current;

    if (conversationChanged) {
      activeConversationForScrollRef.current = conversationId;
      lastMessageCountRef.current = 0;
      shouldAutoScrollRef.current = true;
      setIsAtLatestMessage(true);
      setNewMessagesWhileAway(0);
    }

    if (conversationChanged || shouldAutoScrollRef.current) {
      window.requestAnimationFrame(() => scrollToLatestMessage(conversationChanged ? 'auto' : 'smooth'));
    } else if (messageCount > previousMessageCount) {
      setNewMessagesWhileAway((count) => count + (messageCount - previousMessageCount));
    }

    lastMessageCountRef.current = messageCount;
  }, [selectedLead?.id, selectedLead?.messages?.length]);

  // TASK-0380 — Achado real (relato do operador, print anexado): abrir uma
  // conversa longa (semanas de histórico, muita imagem/áudio) não caía na última
  // mensagem — sempre sobrava rolar manualmente até o fim, mesmo com o
  // efeito acima chamando scrollToLatestMessage('auto') na troca de
  // conversa. Causa: aquele scroll roda num ÚNICO requestAnimationFrame,
  // mas o conteúdo pode continuar crescendo DEPOIS desse frame — um
  // histórico grande leva mais de um frame pra terminar de montar no DOM
  // em aparelhos mais lentos (a captura de tela era num Android antigo,
  // bateria em 15%), então `scrollTo({ top: scrollHeight })` acerta uma
  // altura que já ficou desatualizada assim que o resto do conteúdo entra.
  // Este observer prende a rolagem no fim enquanto o operador estiver lá
  // (`shouldAutoScrollRef` — nunca briga com quem rolou pra cima de
  // propósito pra ler o histórico, isso já desliga a flag em
  // handleMessagesScroll) toda vez que o próprio conteúdo do chat muda,
  // não só quando `messages.length` muda (cobre qualquer crescimento
  // tardio de altura, não um caso específico).
  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container || typeof MutationObserver === 'undefined') return;
    let frame: number | null = null;
    const observer = new MutationObserver(() => {
      if (!shouldAutoScrollRef.current) return;
      if (frame !== null) return;
      frame = window.requestAnimationFrame(() => {
        frame = null;
        scrollToLatestMessage('auto');
      });
    });
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [Boolean(selectedLead)]);

  // Issue #82, item 3 — o backend de verificação de pagamento
  // (setPaymentVerification/verify-payment) já existia e funcionava, mas o
  // agendamento com o status do comprovante nunca chegava até aqui: não
  // tinha botão nenhum pra confirmar.
  //
  // Achado depois (pedido real do dono do produto, 12/08/2026): o botão
  // "Confirmar"/"Rejeitar" que existia bem aqui virou um SEGUNDO lugar
  // desconectado do escalonamento que webhooks.ts já cria automaticamente
  // pro mesmo comprovante — confirmar por aqui não avisava o cliente do
  // motivo, e o operador podia se perder entre os dois lugares. Unificado
  // no card de escalonamento (kind: 'payment_proof' — ver EscalationsPanel.tsx
  // e App.tsx, handleResolvePaymentEscalation): aqui fica só o aviso,
  // sem ação, apontando pra onde decidir de verdade. paymentReceiptHint
  // (dica gerada pelo Gemini a partir da imagem, ver paymentReceiptAnalysis.ts)
  // continua exibida aqui, só como informação extra pro operador decidir
  // mais rápido lá no card.
  const [paymentAppointment, setPaymentAppointment] = useState<{ eventId?: string; summary: string; startIso: string; paymentStatus?: string; paymentReceiptHint?: string; heldUntil?: string } | null>(null);

  // Issue #182 — antes disso, um agendamento fechado fora da IA (WhatsApp
  // pessoal, telefone, presencial) era invisível pro sistema inteiro: sem
  // linha em appointments, sem lembrete automático, e o comprovante de
  // pagamento do cliente caía num "buraco" (nenhuma verificação disparava).
  // Botão só aparece quando NÃO há agendamento já rastreado pra esse
  // contato (evita tentar cadastrar dois pro mesmo número).
  const [isManualAppointmentModalOpen, setIsManualAppointmentModalOpen] = useState(false);
  const [isContractModalOpen, setIsContractModalOpen] = useState(false);
  const [manualServiceName, setManualServiceName] = useState('');
  const [isManualServiceCustom, setIsManualServiceCustom] = useState(false);
  const [manualCustomDurationMinutes, setManualCustomDurationMinutes] = useState('');
  const [manualDate, setManualDate] = useState('');
  const [manualTime, setManualTime] = useState('');
  const [manualNotes, setManualNotes] = useState('');
  const [manualPaymentReceived, setManualPaymentReceived] = useState(false);
  // Pedido real (20/08/2026): "a cliente enviar um valor diferente dos
  // 50.000 guaranis" precisa atualizar o Financeiro com o valor REAL
  // recebido, não sempre o preço do catálogo. Vazio = usa o preço do
  // catálogo (comportamento de sempre).
  const [manualPaymentAmountReceived, setManualPaymentAmountReceived] = useState('');
  const [isCreatingManualAppointment, setIsCreatingManualAppointment] = useState(false);
  const [manualAppointmentError, setManualAppointmentError] = useState<string | null>(null);
  const [manualAppointmentSuccess, setManualAppointmentSuccess] = useState(false);
  // TASK-0433 (achado real, pedido direto: "o botão de registrar agora não
  // funciona se já existe o agendamento manual pois ele aparece já agendado
  // mas não tem como marcar que é deste serviço o comprovante") — quando o
  // 409 de "horário ocupado" acima traz o evento real que colide
  // (`conflictingEvent`), guarda aqui pra oferecer "vincular este
  // agendamento existente" em vez de um beco sem saída.
  const [manualConflictingEvent, setManualConflictingEvent] = useState<{ eventId: string; summary: string; startIso: string; endIso: string } | null>(null);
  const [isLinkingConflictingAppointment, setIsLinkingConflictingAppointment] = useState(false);

  // Pedido real (20/08/2026): o operador digitava a hora "no escuro" e só
  // descobria conflito depois de tentar salvar. Busca os horários REALMENTE
  // livres (mesma lógica que a IA usa, `findAvailabilityForDate`) assim que
  // data + duração do serviço estão definidas, e mostra como botões — o
  // input de hora livre continua existindo como fallback (Google
  // desconectado, erro, ou o operador quer digitar um horário fora da
  // amostra mesmo assim).
  const [manualFreeSlots, setManualFreeSlots] = useState<string[]>([]);
  const [isLoadingManualFreeSlots, setIsLoadingManualFreeSlots] = useState(false);
  const [manualFreeSlotsError, setManualFreeSlotsError] = useState<string | null>(null);

  // Achado real (pedido direto, print anotado): "os serviços não estão
  // sincronizados com o catálogo e não preenche o preço" — o <select> deste
  // modal só listava `knowledgeBase.products` de NÍVEL SUPERIOR, nunca as
  // `variants` — pra qualquer família com variação (ex: "Pestañas" da
  // Monique, que só existe como 7 variantes: Lash Lift, Efecto Foxy...), o
  // operador só via o nome da família (sem preço concreto, só a faixa
  // "Gs 140.000 a Gs 350.000") e nenhuma opção específica pra escolher — por
  // isso caía sempre no modo "Serviço personalizado" (a caixa de texto) como
  // única saída na prática. `findProductMatch`/`findProductDurationMinutes`
  // (server/services/knowledgeBaseStore.ts) já sabem casar pelo `code` da
  // variante — só faltava o frontend oferecer essas opções e mostrar o preço
  // resolvido. Duplicado aqui (sem promoção por timezone exata, é só pra
  // exibição — o valor cobrado de verdade continua resolvido no backend).
  const manualServiceCatalogOptions = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const resolvePriceText = (entry: { price: string; promoPrice?: string; promoUntil?: string }) =>
      entry.promoPrice && entry.promoUntil && todayIso <= entry.promoUntil ? entry.promoPrice : entry.price;
    return (knowledgeBase.products || [])
      .filter((p) => p.active !== false)
      .map((p) => ({
        id: p.id,
        name: p.name,
        priceText: resolvePriceText(p),
        durationMinutes: p.durationMinutes,
        variants: (p.variants || []).map((v) => ({
          id: `${p.id}:${v.code}`,
          code: v.code,
          priceText: resolvePriceText(v),
          durationMinutes: v.durationMinutes ?? p.durationMinutes,
        })),
      }));
  }, [knowledgeBase.products]);

  const findManualServiceDurationMinutes = (serviceName: string): number | undefined => {
    for (const product of manualServiceCatalogOptions) {
      if (product.name === serviceName) return product.durationMinutes;
      const variant = product.variants.find((v) => v.code === serviceName);
      if (variant) return variant.durationMinutes;
    }
    return undefined;
  };

  const manualServiceDurationMinutes = isManualServiceCustom
    ? Number(manualCustomDurationMinutes)
    : findManualServiceDurationMinutes(manualServiceName) || 90;

  // Mesmo achado acima: sem isso, abrir o modal de um lugar diferente do
  // último (ex: cadastrar pra um contato depois de ter usado "Serviço
  // personalizado" pra outro, na mesma sessão) herdava o modo/nome/duração
  // de antes — parecia que o formulário "esqueceu" de voltar pro catálogo.
  // Sempre reseta ao ABRIR (não só ao fechar), pra qualquer um dos vários
  // pontos de entrada (Ficha do Contato, menu ⋮, "Registrar agora").
  useEffect(() => {
    if (isManualAppointmentModalOpen) {
      setIsManualServiceCustom(false);
      setManualServiceName('');
      setManualCustomDurationMinutes('');
      setManualConflictingEvent(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isManualAppointmentModalOpen]);

  useEffect(() => {
    if (!isManualAppointmentModalOpen || !manualDate || !(manualServiceDurationMinutes > 0)) {
      setManualFreeSlots([]);
      setManualFreeSlotsError(null);
      return;
    }
    let cancelled = false;
    setIsLoadingManualFreeSlots(true);
    setManualFreeSlotsError(null);
    apiFetch(`/api/google-calendar/free-slots?date=${manualDate}&durationMinutes=${manualServiceDurationMinutes}`)
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({})))?.error || `HTTP ${r.status}`);
        return r.json();
      })
      .then((data) => { if (!cancelled) setManualFreeSlots((data.slots || []).map((s: { start: string }) => s.start)); })
      .catch((err) => { if (!cancelled) { setManualFreeSlots([]); setManualFreeSlotsError(err.message || 'Não foi possível carregar os horários livres.'); } })
      .finally(() => { if (!cancelled) setIsLoadingManualFreeSlots(false); });
    return () => { cancelled = true; };
  }, [isManualAppointmentModalOpen, manualDate, manualServiceDurationMinutes]);

  const handleCreateManualAppointment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedLead?.phone || !manualServiceName || !manualDate || !manualTime) return;
    // Serviço personalizado (só pra este agendamento, nunca entra na Base
    // de Conhecimento) exige a duração digitada na hora — não tem entrada
    // no catálogo pra puxar; sem número válido, não dá pra calcular o fim
    // do evento real na agenda.
    if (isManualServiceCustom && !(Number(manualCustomDurationMinutes) > 0)) {
      setManualAppointmentError('Informe a duração (minutos) do serviço personalizado.');
      return;
    }
    if (manualPaymentReceived && (!Number.isFinite(Number(manualPaymentAmountReceived)) || Number(manualPaymentAmountReceived) <= 0)) {
      setManualAppointmentError('Informe o valor efetivamente recebido no comprovante.');
      return;
    }
    setIsCreatingManualAppointment(true);
    setManualAppointmentError(null);
    setManualConflictingEvent(null);
    try {
      const durationMinutes = manualServiceDurationMinutes;
      const startIso = `${manualDate}T${manualTime}:00`;
      const endDate = new Date(`${manualDate}T${manualTime}:00`);
      endDate.setMinutes(endDate.getMinutes() + durationMinutes);
      const endIso = `${endDate.getFullYear()}-${String(endDate.getMonth() + 1).padStart(2, '0')}-${String(endDate.getDate()).padStart(2, '0')}T${String(endDate.getHours()).padStart(2, '0')}:${String(endDate.getMinutes()).padStart(2, '0')}:00`;

      const res = await apiFetch(`/api/conversations/${encodeURIComponent(selectedLead.phone)}/manual-appointment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          serviceName: manualServiceName,
          startIso,
          endIso,
          notes: manualNotes.trim() || undefined,
          paymentReceived: manualPaymentReceived,
          paymentAmountReceived: manualPaymentReceived && manualPaymentAmountReceived.trim() ? Number(manualPaymentAmountReceived) : undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        // TASK-0433 — o 409 de horário ocupado pode trazer o evento real que
        // colide (server/routes/conversations.ts); guarda pra oferecer
        // "vincular a este agendamento existente" no modal em vez de um
        // beco sem saída.
        if (res.status === 409 && data.conflictingEvent) setManualConflictingEvent(data.conflictingEvent);
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      setPaymentAppointment(data.appointment);
      if (manualPaymentReceived) onFinanceChanged?.();
      setIsManualAppointmentModalOpen(false);
      setManualServiceName('');
      setIsManualServiceCustom(false);
      setManualCustomDurationMinutes('');
      setManualDate('');
      setManualTime('');
      setManualNotes('');
      setManualPaymentReceived(false);
      setManualPaymentAmountReceived('');
      setManualAppointmentSuccess(true);
      setTimeout(() => setManualAppointmentSuccess(false), 4000);
    } catch (err: any) {
      setManualAppointmentError(err.message || 'Não foi possível cadastrar o agendamento agora.');
    } finally {
      setIsCreatingManualAppointment(false);
    }
  };

  // TASK-0433 — vincula o evento real já existente na agenda (achado no 409
  // de "horário ocupado" acima) a este contato, reaproveitando o mesmo
  // endpoint já usado pela aba Agenda pra "evento criado direto no Google
  // Calendar" (TASK-0270, POST link-appointment — nunca cria evento novo, só
  // grava o vínculo telefone↔evento). Com "comprovante já recebido" marcado
  // no mesmo modal, também chama verify-payment logo em seguida — mesmo
  // caminho de API que resolve-payment/manual-appointment já usam pra
  // aprovar um comprovante, só sem botão próprio no painel até aqui.
  const handleLinkConflictingAppointment = async () => {
    if (!selectedLead?.phone || !manualConflictingEvent) return;
    if (manualPaymentReceived && (!Number.isFinite(Number(manualPaymentAmountReceived)) || Number(manualPaymentAmountReceived) <= 0)) {
      setManualAppointmentError('Informe o valor efetivamente recebido no comprovante.');
      return;
    }
    setIsLinkingConflictingAppointment(true);
    setManualAppointmentError(null);
    try {
      const linkRes = await apiFetch(`/api/conversations/${encodeURIComponent(selectedLead.phone)}/link-appointment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: manualConflictingEvent.eventId,
          summary: manualConflictingEvent.summary,
          startIso: manualConflictingEvent.startIso,
          endIso: manualConflictingEvent.endIso,
        }),
      });
      const linkData = await linkRes.json();
      if (!linkRes.ok) throw new Error(linkData.error || `HTTP ${linkRes.status}`);

      let finalAppointment = linkData.appointment;
      if (manualPaymentReceived) {
        const overrideAmount = manualPaymentAmountReceived.trim() ? Number(manualPaymentAmountReceived) : undefined;
        const verifyRes = await apiFetch(`/api/conversations/${encodeURIComponent(selectedLead.phone)}/verify-payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'verified', overrideAmount }),
        });
        const verifyData = await verifyRes.json();
        if (!verifyRes.ok) throw new Error(verifyData.error || `HTTP ${verifyRes.status}`);
        finalAppointment = verifyData.appointment;
        onFinanceChanged?.();
      }

      setPaymentAppointment(finalAppointment);
      setIsManualAppointmentModalOpen(false);
      setManualConflictingEvent(null);
      setManualServiceName('');
      setIsManualServiceCustom(false);
      setManualCustomDurationMinutes('');
      setManualDate('');
      setManualTime('');
      setManualNotes('');
      setManualPaymentReceived(false);
      setManualPaymentAmountReceived('');
      setManualAppointmentSuccess(true);
      setTimeout(() => setManualAppointmentSuccess(false), 4000);
    } catch (err: any) {
      setManualAppointmentError(err.message || 'Não foi possível vincular este agendamento agora.');
    } finally {
      setIsLinkingConflictingAppointment(false);
    }
  };

  const refreshPaymentAppointment = React.useCallback(async () => {
    const phone = selectedLead?.phone;
    if (!phone || !(selectedLead as any)?.isReal) {
      setPaymentAppointment(null);
      return;
    }
    try {
      const r = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/appointment`);
      const data = r.ok ? await r.json() : null;
      setPaymentAppointment(data?.appointment || null);
    } catch {
      // silencioso, igual ao comportamento anterior — a Ficha só fica sem o card de agendamento até a próxima tentativa.
    }
  }, [selectedLead?.phone, (selectedLead as any)?.isReal]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      if (!selectedLead?.phone || !(selectedLead as any)?.isReal) {
        setPaymentAppointment(null);
        return;
      }
      try {
        const r = await apiFetch(`/api/conversations/${encodeURIComponent(selectedLead.phone)}/appointment`);
        const data = r.ok ? await r.json() : null;
        if (!cancelled) setPaymentAppointment(data?.appointment || null);
      } catch {
        // silencioso — igual ao comportamento anterior.
      }
    })();
    return () => { cancelled = true; };
  }, [selectedLead?.phone, (selectedLead as any)?.isReal]);

  // TASK-0292 (pedido direto, print: "este campo não está conectado a
  // agenda, e eu não consigo editar pois a cliente remarcou") — botão
  // "Ressincronizar" na Ficha do Contato (ConversationContextSidebar).
  // Realinha `appointments` com o estado ATUAL do mesmo evento do Google
  // Calendar (POST .../appointment/resync, nunca cria evento novo nem toca
  // em pagamento), pra quando o reagendamento aconteceu fora dos fluxos que
  // já escrevem nessa tabela (ex.: editar o evento direto no Calendar).
  const [isResyncingAppointment, setIsResyncingAppointment] = useState(false);
  const handleResyncAppointment = React.useCallback(async () => {
    const phone = selectedLead?.phone;
    if (!phone || isResyncingAppointment) return;
    setIsResyncingAppointment(true);
    try {
      const res = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/appointment/resync`, { method: 'POST' });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        onToast?.(data?.error || 'Não foi possível ressincronizar o agendamento agora.');
        return;
      }
      await refreshPaymentAppointment();
      onToast?.(data?.changed ? 'Agendamento ressincronizado com o horário atual da agenda.' : 'O agendamento já estava sincronizado com a agenda.');
    } catch {
      onToast?.('Não foi possível ressincronizar o agendamento agora.');
    } finally {
      setIsResyncingAppointment(false);
    }
  }, [selectedLead?.phone, isResyncingAppointment, refreshPaymentAppointment, onToast]);

  // Achado real (print da Ficha do Contato, "Gisse" com "Agendou? sim" mas
  // "AGENDAMENTOS: Nenhum agendamento ativo"): as duas seções liam fontes
  // DIFERENTES. "Agendou?" usa `paymentAppointment` (busca dedicada,
  // GET /api/conversations/:phone/appointment — sempre atual, escopada só
  // por telefone). A lista "AGENDAMENTOS" usava só `upcomingEvents`
  // (GET /api/google-calendar/upcoming-events, escopado pelo MÊS em
  // exibição na Agenda — só populado sob demanda, quando o operador abre o
  // painel de Agenda, e só cobre o mês corrente por padrão). Se o
  // agendamento do lead cai fora desse mês (ou a Agenda nunca foi aberta
  // nesta sessão), `upcomingEvents` fica vazio/sem esse item, mesmo com
  // `paymentAppointment` confirmando um agendamento real — daí o
  // "sim"/"nenhum ativo" contraditório na mesma tela. Junta as duas fontes
  // aqui, uma vez só (usado tanto na Ficha desktop quanto na gaveta
  // mobile), evitando duplicar o mesmo item se ele já vier de
  // `upcomingEvents` (casa por horário exato). Também corrige
  // `funnelStage.name`: antes sempre dizia "Horário já passou" pra
  // qualquer `paymentAppointment`, mesmo um agendamento futuro.
  const contactFunnelInfo = useMemo(() => {
    const phone = selectedLead?.phone;
    const fromCalendar = phone
      ? upcomingEvents
          .filter((ev) => ev.phone === phone)
          .map((ev) => ({
            id: ev.id,
            date: ev.date || 'Hoje',
            time: ev.time || '12:00',
            title: ev.title || 'Consulta',
            status: 'scheduled' as const,
            eventId: ev.id,
            startIso: ev.startIso,
            endIso: ev.endIso,
          }))
      : [];
    const paymentStartMs = paymentAppointment ? new Date(paymentAppointment.startIso).getTime() : null;
    // Achado real (print da Ficha do Contato com pré-reserva "aguardando
    // comprovante" no banner, mas "Agendou? sim" / "Agendamento Confirmado" /
    // "confirmado" na lista de AGENDAMENTOS): `paymentAppointment` cobre
    // TANTO uma pré-reserva sem evento real na agenda (payment_status
    // 'awaiting_payment'/'pending_verification', ver appointmentStore.ts)
    // QUANTO um agendamento de fato confirmado — as duas fontes tratavam
    // qualquer `paymentAppointment` truthy como "confirmado", inflando a
    // etapa do funil pro passo 5/5 e criando um escalonamento com a ficha já
    // dizendo "agendado" antes de qualquer comprovante ter sido aprovado.
    const isPendingPaymentProof = paymentAppointment?.paymentStatus === 'awaiting_payment' || paymentAppointment?.paymentStatus === 'pending_verification';
    const isPast = paymentStartMs != null && paymentStartMs < Date.now();
    const alreadyListed = paymentStartMs != null && fromCalendar.some((appt) => {
      const applied = upcomingEvents.find((ev) => ev.id === appt.id);
      return applied?.startIso ? new Date(applied.startIso).getTime() === paymentStartMs : false;
    });
    const upcomingAppointments = paymentAppointment && !alreadyListed
      ? [
          ...fromCalendar,
          {
            id: 'payment-appointment',
            date: new Date(paymentAppointment.startIso).toLocaleDateString('pt-BR'),
            time: new Date(paymentAppointment.startIso).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
            title: paymentAppointment.summary || 'Consulta',
            status: (isPast ? 'passed' : isPendingPaymentProof ? 'pending_payment' : 'scheduled') as 'passed' | 'pending_payment' | 'scheduled',
          },
        ]
      : fromCalendar;
    const funnelStageName = paymentAppointment
      ? (isPast ? 'Horário já passou' : isPendingPaymentProof ? 'Pré-reserva — aguardando comprovante' : 'Agendamento Confirmado')
      : (selectedLead?.fullAnalysis?.stage || 'Em Qualificação');
    return { upcomingAppointments, funnelStageName, isPendingPaymentProof };
  }, [selectedLead?.phone, selectedLead?.fullAnalysis?.stage, paymentAppointment, upcomingEvents]);

  // TASK-0410 (pedido direto: "se eu quiser adicionar outro recebimento do
  // mesmo cliente... deve ficar registrado na ficha e sincronizado com o
  // financeiro") — filtra a lista já mantida por App.tsx (mesmo estado do
  // Financeiro/Agenda, sem endpoint nem fetch novo) pelo telefone da
  // conversa aberta, mais recente primeiro, pro card "Pagamentos" da Ficha.
  const contactPayments = React.useMemo(() => {
    const phone = financeContactKey(selectedLead?.phone);
    if (!phone || !transactions?.length) return [];
    return transactions
      .filter(tx => tx.entryType !== 'expense' && financeContactKey(tx.leadPhone) === phone)
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [selectedLead?.phone, transactions]);

  // Abre o mesmo TransactionDialog usado pro comprovante marcado no chat,
  // mas sem messageId — cobre o caso de um recebimento sem imagem (dinheiro,
  // seña anterior + resto agora) registrado direto a partir da Ficha.
  const handleOpenManualPaymentDialog = React.useCallback(() => {
    if (!selectedLead) return;
    setPaymentProofDraft({ leadName: selectedLead.name, leadPhone: selectedLead.phone, extraction: null });
  }, [selectedLead]);

  const escalationPhone = escalationLookupEnabled && selectedLead?.isReal ? selectedLead.phone : null;
  const escalationParams = escalationPhone ? new URLSearchParams({ phone: escalationPhone }).toString() : null;
  const activeContactEscalation = useEscalationPage(
    activeTenant.id, escalationParams ? `${escalationParams}&filter=pending&pageSize=1` : null, escalationRevision,
  )?.page?.escalations[0];
  const [contactHistoryOffset, setContactHistoryOffset] = useState({ phone: '', offset: 0 });
  const historyOpen = visibleRightPanelTab === 'escalations' && (showRightPanel || (mobileAnalysisOpen && mobileThreadOpen));
  const historyOffset = contactHistoryOffset.phone === escalationPhone ? contactHistoryOffset.offset : 0;
  const contactHistory = useEscalationPage(
    activeTenant.id,
    escalationParams && historyOpen ? `${escalationParams}&filter=all&pageSize=20&offset=${historyOffset}` : null,
    escalationRevision,
    30000,
  );
  const leadEscalationHistory = contactHistory?.page?.escalations || [];

  const renderEscalationHistoryPanel = () => (
    <div className="p-3 space-y-2.5 overflow-y-auto">
      {contactHistory?.failed && <p role="status" className="text-xs text-amber-300">{isSpanish ? 'No se pudo actualizar el historial.' : 'Não foi possível atualizar o histórico.'}</p>}
      {!contactHistory?.page && !contactHistory?.failed ? (
        <p role="status" className="text-xs text-slate-400">{isSpanish ? 'Cargando historial…' : 'Carregando histórico…'}</p>
      ) : leadEscalationHistory.length === 0 && !contactHistory?.failed ? (
        <p className="text-xs text-slate-500 text-center py-6">
          {isSpanish ? 'Ningún escalamiento registrado para este contacto.' : 'Nenhum escalonamento registrado para este contato.'}
        </p>
      ) : (
        leadEscalationHistory.map((esc) => {
          const isOpen = esc.status !== 'resolved' && esc.status !== 'archived' && !esc.resolved;
          const statusMeta = ESCALATION_STATUS_META[esc.status || 'default'];
          const priorityMeta = esc.priority ? ESCALATION_PRIORITY_META[esc.priority] : null;
          return (
            <div key={esc.id} className="rounded-xl border border-slate-800 bg-slate-950/40 p-3 space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${statusMeta.className}`}>{statusMeta.label}</span>
                {priorityMeta && <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${priorityMeta.className}`}>{priorityMeta.label}</span>}
              </div>
              <p className="text-xs text-slate-200 leading-relaxed">{esc.reason}</p>
              <p className="text-[10px] text-slate-500">{new Date(esc.createdAt).toLocaleString('pt-BR')}</p>
              {esc.blockedDraft && (
                <p className="text-[10px] text-amber-300/90">
                  {isSpanish ? 'Borrador bloqueado: ' : 'Rascunho bloqueado: '}"{esc.blockedDraft}"
                </p>
              )}
              {esc.resolutionNote && (
                <p className="text-[10px] text-emerald-300/90">
                  {isSpanish ? 'Resolución: ' : 'Resolução: '}{esc.resolutionNote}
                </p>
              )}
              {isOpen && onGoToEscalations && (
                <button
                  type="button"
                  onClick={onGoToEscalations}
                  className="text-[10px] font-bold text-sky-300 hover:text-sky-200 cursor-pointer"
                >
                  {isSpanish ? 'Ver en la cola de Pendencias →' : 'Ver na fila de Pendências →'}
                </button>
              )}
            </div>
          );
        })
      )}
      {escalationPhone && (historyOffset > 0 || contactHistory?.page?.nextOffset != null) && (
        <div className="flex justify-end gap-2 text-xs text-sky-300">
          {historyOffset > 0 && <button type="button" onClick={() => setContactHistoryOffset({ phone: escalationPhone, offset: Math.max(0, historyOffset - 20) })}>Anterior</button>}
          {contactHistory?.page?.nextOffset != null && <button type="button" onClick={() => setContactHistoryOffset({ phone: escalationPhone, offset: contactHistory.page.nextOffset ?? 0 })}>{isSpanish ? 'Siguiente' : 'Próxima'}</button>}
        </div>
      )}
    </div>
  );

  // Conversas arquivadas saem da lista principal e ficam numa seção própria,
  // colapsável — igual à seção "Arquivadas" do WhatsApp Web real.
  //
  // Achado real, pedido direto ("o aplicativo está um pouco lento e
  // travando"): sem useMemo, este filtro (e o de filteredLeads logo abaixo,
  // bem mais caro — percorre mensagens inteiras pra busca por texto) rodava
  // de novo a CADA renderização do componente, mesmo quando nada relevante
  // mudou — ex: cada letra digitada no campo de resposta (setInputMessage,
  // mesmo escopo deste componente) recalculava a lista de até ~560
  // conversas inteira, à toa. Memoizado por `leads` (só recalcula quando a
  // lista de conversas de fato muda — nova mensagem, SSE, poll de 8s).
  const activeListIds = useMemo(() => new Set(activeListPage.ids), [activeListPage.ids]);
  const archivedListIds = useMemo(() => new Set(archivedListPage.ids), [archivedListPage.ids]);
  const listLeads = useMemo(() => leads.filter((lead) => !lead.isReal || activeListIds.has(lead.id)), [leads, activeListIds]);
  const archivedLeads = useMemo(
    () => leads.filter((lead) => !!lead.archivedAt && (!lead.isReal || archivedListIds.has(lead.id))),
    [leads, archivedListIds],
  );

  // Contagem real de não lidas: pra conversa real, vem de unreadCount
  // (calculado no backend a partir de last_read_at — ver
  // server/services/conversationStore.ts), combinada com manuallyUnread (o
  // "Marcar como não lida" manual do menu ⋮, PR #57) — reconciliação
  // documentada na migration 0008: uma conversa conta como não lida se
  // QUALQUER um dos dois for verdadeiro, mesmo que o operador já tenha lido
  // tudo de verdade (unreadCount real 0) e só queira lembrar de voltar nela.
  // Pra lead de demonstração (sem backend por trás), não existe rastreamento
  // real de leitura — usa o status de transcrição pendente como aproximação
  // só pra manter a demonstração funcional, igual já era antes.
  const getUnreadCount = (lead: LeadInfo): number => {
    if ((lead as any).isReal) {
      const real = (lead as any).unreadCount ?? 0;
      return (lead as any).manuallyUnread ? Math.max(real, 1) : real;
    }
    return lead.status === 'pending' ? 1 : 0;
  };

  // TASK-0243 — janela de 24h desde a última mensagem do LEAD (não da
  // conversa em geral). `undefined` quando o lead nunca escreveu (conversa
  // criada manualmente/via anúncio antes de qualquer resposta) — trata como
  // fechada, igual getCustomerServiceWindowStatus no backend. Só é
  // tecnicamente uma restrição de envio no canal Meta (phoneNumberId
  // presente); em Evolution/Instagram é só informativo (ver aviso na faixa
  // de status da conversa, mais abaixo).
  const CUSTOMER_SERVICE_WINDOW_MS = 24 * 60 * 60 * 1000;
  const isWithin24hWindow = (lead: LeadInfo): boolean => {
    const lastLeadMessageAt = (lead as any).lastLeadMessageAt;
    if (!lastLeadMessageAt) return false;
    return Date.now() - new Date(lastLeadMessageAt).getTime() < CUSTOMER_SERVICE_WINDOW_MS;
  };

  // Never report a partial count as the tenant total.
  const fullActiveListLoaded = activeListPage.loaded && activeListPage.nextOffset === null &&
    !listSearch && !labelFilter && activeTabFilter === 'all';
  const unreadLeadsCount = fullActiveListLoaded ? listLeads.filter((lead) => getUnreadCount(lead) > 0).length : null;
  const windowOpenLeadsCount = fullActiveListLoaded
    ? listLeads.filter((lead) => lead.isReal && isWithin24hWindow(lead)).length : null;
  const windowClosedLeadsCount = fullActiveListLoaded
    ? listLeads.filter((lead) => lead.isReal && !isWithin24hWindow(lead)).length : null;

  // Filtered Leads according to search and WhatsApp filter tabs — memoizado
  // pelo mesmo motivo de archivedLeads acima (este é o cálculo caro de
  // verdade: busca por texto percorre TODAS as mensagens de TODOS os leads).
  const filteredLeads = useMemo(() => listLeads
    .filter((lead) => {
      if (lead.archivedAt) return false;

      const query = searchQuery.toLowerCase();
      const matchesSearch =
        lead.name.toLowerCase().includes(query) ||
        lead.phone.includes(searchQuery) ||
        lead.textContent.toLowerCase().includes(query) ||
        (lead.messages || []).some((m) => m.text?.toLowerCase().includes(query));

      if (!matchesSearch) return false;

      if (labelFilter && !(lead.conversationLabels || []).some((l) => normalizeLabelText(l) === normalizeLabelText(labelFilter))) {
        return false;
      }

      if (activeTabFilter === 'unread') {
        return getUnreadCount(lead) > 0;
      }
      if (activeTabFilter === 'window_open') {
        return Boolean((lead as any).isReal) && isWithin24hWindow(lead);
      }
      if (activeTabFilter === 'window_closed') {
        return Boolean((lead as any).isReal) && !isWithin24hWindow(lead);
      }
      return true;
    })
    // Achado a pedido do dono do tenant: a lista não se comportava como o
    // WhatsApp real — uma conversa recebendo mensagem nova não subia pro
    // topo, e conversa nova entrava no fim da lista em vez do topo. Ordena
    // pela atividade mais recente (lead.timestamp é o `updated_at` real do
    // backend pra conversas reais). Quando o timestamp não é uma data válida
    // (leads de demonstração com hora solta tipo "14:32", ou "Agora mesmo"),
    // mantém a ordem relativa em vez de embaralhar a lista.
    .sort((a, b) => {
      // Fixadas sempre primeiro (a mais recentemente fixada primeiro),
      // igual ao WhatsApp Web real — só depois disso desempata por atividade.
      if (a.pinnedAt || b.pinnedAt) {
        if (a.pinnedAt && b.pinnedAt) return b.pinnedAt.localeCompare(a.pinnedAt);
        return a.pinnedAt ? -1 : 1;
      }
      // Lead real: usa updatedAtIso (ISO completo, sortável de verdade).
      // Lead de demonstração: timestamp já vem como data completa/parseável
      // (ou "Agora mesmo"/hora solta, que cai no NaN abaixo e mantém a
      // ordem relativa de propósito).
      const dateA = new Date((a as any).updatedAtIso || a.timestamp).getTime();
      const dateB = new Date((b as any).updatedAtIso || b.timestamp).getTime();
      if (Number.isNaN(dateA) || Number.isNaN(dateB)) return 0;
      return dateB - dateA;
    }), [listLeads, searchQuery, labelFilter, activeTabFilter]);

  // Seleciona a conversa e, se for real e tiver mensagens não lidas (contagem
  // real vinda do servidor E/OU marcação manual do operador via menu ⋮),
  // zera os dois: manuallyUnread (PATCH /state, já existente) e unreadCount
  // (POST /read, zera localmente pra feedback imediato sem esperar o
  // próximo polling de 8s).
  const handleSelectLead = (lead: LeadInfo) => {
    if (preservePreviewQueue && !mobileThreadOpen && !showingToday && !isToolbarSettingsOpen && conversationListRef.current) {
      returnListPositionRef.current = { tenantId: activeTenant.id, top: conversationListRef.current.scrollTop };
      restoredListTopRef.current = null;
    }
    setActiveLeadId(lead.id);
    setMobileThreadOpen(true);
    setIsHeaderMenuOpen(false);
    activeLeadPhoneRef.current = (lead as any).isReal ? lead.phone : null;
    if ((lead as any).isReal) {
      if (!(lead as any).historyLoaded && !(lead as any).historyLoading) {
        void loadRealConversationHistory(lead.phone, lead.id);
      } else if ((lead as any).historyLoaded) {
        // TASK-0341 (achado real, "ao abrir uma conversa não abre na última
        // msg"): loadNewerMessages só era chamado pelo handler de SSE, e só
        // pra conversa ATUALMENTE aberta (`phone === activeLeadPhoneRef.current`,
        // ver useEffect do EventSource). Enquanto o operador estava em OUTRA
        // conversa, mensagens novas desta aqui nunca chegavam — e ao
        // reabri-la, o guard acima (`!historyLoaded`) nunca refazia a busca
        // (já tinha sido carregada uma vez nesta sessão), então a lista
        // ficava presa na última mensagem de quando foi vista pela ÚLTIMA
        // vez, não a real. Sincroniza pra frente (busca só o que é mais novo
        // que o já carregado, via cursor) toda vez que a conversa é
        // reaberta, não só na primeira vez.
        void loadNewerMessages(lead.phone, lead.id);
      }
      if ((lead as any).manuallyUnread) {
        handleUpdateConversationState(lead.id, { unread: false });
      }
      if ((lead as any).unreadCount > 0) {
        setLeads((prev) => prev.map((l) => (l.id === lead.id ? ({ ...l, unreadCount: 0 } as any) : l)));
        apiFetch(`/api/conversations/${encodeURIComponent(lead.phone)}/read`, { method: 'POST' }).catch((err) => {
          console.error('Falha ao marcar conversa como lida:', err);
        });
      }
    }
  };

  // Abre automaticamente a conversa de um lead quando o painel de
  // Escalonamentos manda o operador "voltar pra conversa" (App.tsx troca a
  // aba pra "whatsapp" e passa telefone + requestId). Compara com o
  // requestId (não só o telefone) num ref — sem isso, o polling de leads (a
  // cada 8s) reexecutaria o efeito à toa, E clicar de novo no mesmo lead
  // depois de já ter navegado manualmente pra outra conversa não reabriria
  // nada, porque o telefone sozinho não muda entre um clique e outro.
  const lastOpenedRequestIdRef = useRef<number | undefined>(undefined);
  const lastRequestedSummaryRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!openLeadPhone || openLeadRequestId === undefined || openLeadRequestId === lastOpenedRequestIdRef.current) return;
    const key = financeContactKey(openLeadPhone);
    const exact = leads.find(l => l.isReal && l.phone === openLeadPhone);
    const matches = key ? leads.filter(l => l.isReal && financeContactKey(l.phone) === key) : [];
    const lead = exact ?? (matches.length === 1 ? matches[0] : undefined);
    if (!lead) {
      const requestKey = activeTenant.id + ':' + openLeadRequestId;
      if (lastRequestedSummaryRef.current !== requestKey && fetchListPageRef.current) {
        lastRequestedSummaryRef.current = requestKey;
        void fetchListPageRef.current('phone', 0, openLeadPhone);
        if (key && key !== openLeadPhone) void fetchListPageRef.current('phone', 0, key);
      }
      return;
    }
    lastOpenedRequestIdRef.current = openLeadRequestId;
    if (!preservePreviewQueue || !showingToday) {
      setShowArchived(false);
      setActiveTabFilter('all');
    }
    handleSelectLead(lead);
  }, [openLeadPhone, openLeadRequestId, activeTenant.id, leads]);

  // Handlers to delete conversation, clear history, or delete single message
  const handleDeleteConversation = async (leadId: string, leadName: string) => {
    if (!window.confirm(`Tem certeza que deseja excluir permanentemente a conversa com ${leadName}?`)) return;

    const lead = leads.find((l) => l.id === leadId);
    // Numa conversa real, apaga no servidor primeiro — sem isso, o polling
    // de /api/conversations (a cada 8s) trazia a conversa de volta sozinha,
    // porque o contato continuava existindo no backend.
    if ((lead as any)?.isReal) {
      try {
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(lead!.phone)}`, { method: 'DELETE' });
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao excluir conversa real no servidor:', err);
        setErrorMsg('Não foi possível excluir a conversa no servidor — ela pode voltar a aparecer. Tente de novo.');
        return;
      }
    }

    const remaining = leads.filter((l) => l.id !== leadId);
    setLeads(remaining);
    if (onDeleteLead) {
      onDeleteLead(leadId);
    }
    if (activeLeadId === leadId) {
      setActiveLeadId(remaining.length > 0 ? remaining[0].id : null);
      // Volta pra lista no mobile — a próxima conversa não foi uma escolha
      // do operador, então não faz sentido abrir a thread dela sozinha.
      setMobileThreadOpen(false);
    }
  };

  // Arquivar/fixar/silenciar/marcar como não lida — menu ⋮ de cada conversa.
  // Metadados só do painel (server/services/conversationStore.ts), nunca
  // refletem no WhatsApp real. Leads de demonstração (sem backend) só
  // atualizam o estado local.
  const handleUpdateConversationState = async (leadId: string, patch: { archived?: boolean; pinned?: boolean; muted?: boolean; unread?: boolean; name?: string; aiBlocked?: boolean; adLead?: true; releaseAiNow?: true }): Promise<boolean> => {
    const lead = leads.find((l) => l.id === leadId);
    if (!lead) return false;

    if ((lead as any).isReal) {
      try {
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(lead.phone)}/state`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patch),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        setLeads((prev) => prev.map((l) => (l.id === leadId ? {
          ...l,
          name: data.conversation?.name || l.phone,
          archivedAt: data.conversation?.archivedAt,
          pinnedAt: data.conversation?.pinnedAt,
          muted: !!data.conversation?.muted,
          manuallyUnread: !!data.conversation?.manuallyUnread,
          aiBlockedAt: data.conversation?.aiBlockedAt,
          adGreetingMatchedAt: data.conversation?.adGreetingMatchedAt,
        } : l)));
        setErrorMsg(null);
        setErrorRetryAction(undefined);
        return true;
      } catch (err) {
        console.error('Falha ao atualizar organização da conversa no servidor:', err);
        setErrorMsg('Não foi possível salvar essa ação no servidor. Tente de novo.');
        setErrorRetryAction(() => () => handleUpdateConversationState(leadId, patch));
        return false;
      }
    }

    setLeads((prev) => prev.map((l) => {
      if (l.id !== leadId) return l;
      const updated: PanelLead = { ...l };
      if (patch.archived !== undefined) updated.archivedAt = patch.archived ? new Date().toISOString() : undefined;
      if (patch.pinned !== undefined) updated.pinnedAt = patch.pinned ? new Date().toISOString() : undefined;
      if (patch.unread !== undefined) updated.manuallyUnread = patch.unread;
      if (patch.name !== undefined) updated.name = patch.name;
      if (patch.aiBlocked !== undefined) updated.aiBlockedAt = patch.aiBlocked ? new Date().toISOString() : undefined;
      return updated;
    }));
    return true;
  };

  // Identifica o lead — troca/adiciona o nome do contato. Achado real em
  // produção: leads chegam só com o número (595985407441) porque a Meta só
  // manda o nome de perfil de WhatsApp quando o cliente tem um definido; o
  // operador precisa poder anotar o nome de verdade do cliente.
  const handleRenameLead = (leadId: string, currentName: string) => {
    const input = window.prompt('Nome do contato:', currentName);
    if (input === null) return;
    const trimmed = input.trim();
    if (!trimmed) return;
    handleUpdateConversationState(leadId, { name: trimmed });
  };

  const handleClearChatMessages = async (leadId: string) => {
    if (!window.confirm('Deseja apagar o histórico de mensagens desta conversa?')) return;

    const lead = leads.find((l) => l.id === leadId);
    if ((lead as any)?.isReal) {
      try {
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(lead!.phone)}/history`, { method: 'DELETE' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao limpar histórico real no servidor:', err);
        setErrorMsg('Não foi possível limpar o histórico no servidor — as mensagens podem voltar a aparecer. Tente de novo.');
        return;
      }
    }

    setLeads((prev) =>
      prev.map((l) => (l.id === leadId ? { ...l, messages: [], fullAnalysis: undefined } : l))
    );
  };

  const handleDeleteSingleMessage = async (leadId: string, messageId: string) => {
    const lead = leads.find((l) => l.id === leadId);
    if ((lead as any)?.isReal) {
      try {
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(lead!.phone)}/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' });
        if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao apagar mensagem real no servidor:', err);
        setErrorMsg('Não foi possível apagar a mensagem no servidor — ela pode voltar a aparecer.');
        return;
      }
    }

    setLeads((prev) =>
      prev.map((l) =>
        l.id === leadId
          ? { ...l, messages: (l.messages || []).filter((m) => m.id !== messageId) }
          : l
      )
    );
  };
  // Quantas mensagens a conversa tinha na última análise gerada, por lead —
  // sem isso, a análise só rodava na primeira vez que a conversa era aberta
  // e ficava "congelada" pra sempre depois (mesmo com mensagens novas
  // chegando de verdade pelo polling de /api/conversations a cada 8s).
  const lastAnalyzedCountRef = useRef<Record<string, number>>({});

  useEffect(() => {
    if (!selectedLead || !autoAnalyze || isAnalyzingConversation) return;
    const msgCount = selectedLead.messages?.length || 0;
    if (lastAnalyzedCountRef.current[selectedLead.id] === msgCount) return;

    // Primeira análise da conversa: roda na hora. Mensagens novas chegando
    // depois: espera um respiro de 5s, pra não reanalisar a cada mensagem
    // picotada ou a cada rodada do polling.
    const delay = selectedLead.fullAnalysis ? 5000 : 0;
    const timer = setTimeout(() => {
      handleAnalyzeConversation(selectedLead);
    }, delay);
    return () => clearTimeout(timer);
  }, [activeLeadId, selectedLead?.messages?.length, autoAnalyze, isAnalyzingConversation]);

  // Recupera a última Ficha versionada no servidor ao trocar de conversa. Isso
  // evita que uma recarga ou outro operador perca uma leitura já validada.
  useEffect(() => {
    if (!selectedLead?.phone || selectedLead.fullAnalysis || isAnalyzingConversation) return;
    let cancelled = false;
    const loadPersistedAnalysis = async () => {
      try {
        const messageCount = selectedLead.messages?.length || 0;
        const response = await apiFetch(`/api/conversation-analysis/${encodeURIComponent(selectedLead.phone)}?messageCount=${messageCount}`);
        const data = await response.json();
        if (cancelled || !response.ok || !data.success || !data.analysis || !data.persisted) return;
        const fullAnalysis: FullConversationAnalysis = {
          ...data.analysis,
          source: data.persisted.source,
          lastUpdated: new Date(data.persisted.generatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
          persistence: {
            generatedAt: data.persisted.generatedAt,
            contextHash: data.persisted.contextHash,
            messageCount: data.persisted.messageCount,
            model: data.persisted.model,
            newMessages: data.freshness?.newMessages || 0,
            isFresh: Boolean(data.freshness?.isFresh),
          },
        };
        setLeads((prev) => prev.map((lead) => lead.id === selectedLead.id ? { ...lead, fullAnalysis } : lead));
      } catch (error) {
        console.warn('Não foi possível recuperar a Ficha Inteligente persistida:', error);
      }
    };
    void loadPersistedAnalysis();
    return () => { cancelled = true; };
  }, [activeLeadId, selectedLead?.phone, selectedLead?.messages?.length, selectedLead?.fullAnalysis, isAnalyzingConversation]);

  // Full Conversation Analysis API call
  const handleAnalyzeConversation = async (
    targetLead = selectedLead,
    options: { draftAfterAnalysis?: boolean } = {}
  ) => {
    if (!targetLead) return;
    setIsAnalyzingConversation(true);
    setErrorMsg(null);

    try {
      const response = await apiFetch('/api/analyze-conversation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadInfo: {
            name: targetLead.name,
            phone: targetLead.phone,
            sampleType: targetLead.sampleType,
          },
          messages: targetLead.messages || [],
          agentKnowledgeBase: knowledgeBase,
        }),
      });

      let data;
      try {
        data = await response.json();
      } catch (jsonErr) {
        throw new Error(`Erro na resposta do servidor (${response.status}). Tente novamente.`);
      }

      if (!response.ok || !data.success) {
        throw new Error(data?.error || 'Erro ao analisar histórico da conversa.');
      }

      // Uma indisponibilidade do modelo nunca substitui a última Ficha confiável
      // por um fallback vazio: o operador mantém a leitura persistida e recebe
      // a falha para decidir se tenta de novo.
      if (data.source === 'fallback' && targetLead.fullAnalysis?.persistence) {
        setErrorMsg(data.analysis?.conversationSummary || 'A Ficha não pôde ser atualizada agora; a última leitura confiável foi preservada.');
        return;
      }

      const fullAnalysis: FullConversationAnalysis = {
        ...data.analysis,
        source: data.source,
        lastUpdated: new Date(data.persisted?.generatedAt || Date.now()).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
        persistence: data.persisted ? {
          generatedAt: data.persisted.generatedAt,
          contextHash: data.persisted.contextHash,
          messageCount: data.persisted.messageCount,
          newMessages: 0,
          isFresh: true,
        } : undefined,
      };

      setLeads((prev) =>
        prev.map((l) => (l.id === targetLead.id ? { ...l, fullAnalysis } : l))
      );

      // Continuidade assistida: o operador pode acionar a IA numa conversa
      // já existente sem esperar uma nova mensagem do lead. A análise usa o
      // histórico real e leva a resposta sugerida APENAS ao compositor,
      // mantendo revisão humana e envio explícito separados.
      if (options.draftAfterAnalysis && fullAnalysis.suggestedSmartReply?.trim()) {
        setInputMessage(fullAnalysis.suggestedSmartReply.trim());
      }
    } catch (err: any) {
      console.error('Erro ao analisar conversa completa:', err);
      setErrorMsg(err.message || 'Falha ao analisar a conversa com o Gemini IA.');
    } finally {
      // Registra a contagem mesmo quando falha — senão a reanálise automática
      // (debounce de 5s) tenta de novo pra sempre a cada erro, num loop que
      // trava o painel entre "Analisando..." e erro. Numa falha, só tenta de
      // novo quando chegar mensagem nova ou o usuário clicar "Atualizar".
      lastAnalyzedCountRef.current[targetLead.id] = (targetLead.messages || []).length;
      setIsAnalyzingConversation(false);
    }
  };

  // Single Audio Transcription API call
  const handleTranscribeLeadAudio = async (lead = selectedLead) => {
    if (!lead) return;
    setProcessingLeadId(lead.id);
    setErrorMsg(null);

    try {
      const { blob, mimeType } = await createSpeechAudioBlob(lead.textContent, 'pt-BR');
      const base64Audio = await blobToBase64(blob);

      const response = await apiFetch('/api/transcribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64: base64Audio,
          mimeType: mimeType,
          leadName: lead.name,
          leadPhone: lead.phone,
          customInstructions: `Este é um áudio simulado de um lead recebido no WhatsApp no segmento: ${lead.sampleType || 'Comercial'}.`,
        }),
      });

      let data;
      try {
        data = await response.json();
      } catch (jsonErr) {
        throw new Error(`Erro na resposta do servidor (${response.status}). Tente novamente.`);
      }

      if (!response.ok || !data.success) {
        throw new Error(data?.error || 'Erro ao processar áudio do lead.');
      }

      const res: TranscriptionResult = { ...data.result, source: data.source };

      setLeads((prev) =>
        prev.map((l) => (l.id === lead.id ? { ...l, status: 'transcribed', result: res } : l))
      );

      const savedItem: SavedTranscriptItem = {
        id: `wa-${lead.id}-${Date.now()}`,
        title: `Lead: ${lead.name}`,
        source: 'whatsapp_webhook',
        leadName: lead.name,
        leadPhone: lead.phone,
        audioDuration: lead.audioDuration,
        mimeType: mimeType,
        createdAt: new Date().toLocaleString('pt-BR'),
        result: res,
      };

      onSaveTranscript(savedItem);
    } catch (err: any) {
      console.error('Erro ao transcrever áudio do lead:', err);
      setErrorMsg(err.message || 'Falha ao processar o áudio do lead.');
    } finally {
      setProcessingLeadId(null);
    }
  };

  // Send a new Text Message to the chat
  // `overrideText` (TASK-0284) — pra mandar um texto pronto (ex: link de
  // localização fixa do negócio, ver tile "Localização" no menu de anexos)
  // sem passar pela caixa de digitação: `setInputMessage` é assíncrono, então
  // chamar `setInputMessage(texto)` seguido de `handleSendTextMessage()` na
  // mesma função enviaria o valor ANTIGO de `inputMessage` (closure velho),
  // não o texto recém-setado. Sem override, comportamento idêntico a antes.
  const handleSendTextMessage = async (e?: React.FormEvent, overrideText?: string) => {
    if (e) e.preventDefault();
    const text = overrideText ?? inputMessage.trim();
    if (!text || !selectedLead) return;

    const replyToMessageId = overrideText ? undefined : replyingTo?.id;
    const newMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      sender: senderRole,
      type: 'text',
      text,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      replyToMessageId,
    };

    const updatedLead = {
      ...selectedLead,
      messages: [...(selectedLead.messages || []), newMsg],
    };

    setLeads((prev) => prev.map((l) => (l.id === selectedLead.id ? updatedLead : l)));
    if (!overrideText) setInputMessage('');
    setReplyingTo(null);

    if (senderRole === 'agent' && (selectedLead as any).isReal) {
      sendRealWhatsAppMessage(selectedLead.id, selectedLead.phone, newMsg.id, newMsg.text!, replyToMessageId);
    }

    if (autoAnalyze) {
      handleAnalyzeConversation(updatedLead);
    }
  };

  // Envia de verdade via Meta Cloud API (só quando o lead é uma conversa real, não simulada)
  //
  // TASK-0370 (achado real, print de conversa duplicada): a bolha otimista
  // criada em handleSendTextMessage usa um id local (`msg-<timestamp>`) só
  // pra aparecer na hora, sem esperar a rede. Antes desta correção, a
  // mensagem REAL (id de verdade do WhatsApp, sentBy/operatorName
  // preenchidos) que chega depois — seja na resposta deste POST, seja via
  // loadNewerMessages disparado pelo próximo evento SSE — tinha um id
  // DIFERENTE do local, e o dedup por id em loadNewerMessages (`existingIds`)
  // nunca reconhecia as duas como a mesma mensagem: ambas ficavam na lista,
  // uma "crua" (sem rótulo de operador) e outra com o rótulo completo.
  // Corrigido substituindo a entrada otimista pela mensagem real assim que a
  // resposta deste POST chega, em vez de deixar as duas coexistirem — usa o
  // id local (já conhecido no fechamento desta função) pra achar e trocar a
  // entrada certa.
  const sendRealWhatsAppMessage = async (leadId: string, phone: string, messageId: string, text: string, replyToMessageId?: string) => {
    try {
      const res = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, ...(replyToMessageId ? { replyToMessageId } : {}) }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json().catch(() => null);
      const realMessages: ChatMessage[] = data?.conversation?.messages || [];
      const sentId = data?.sentMessageIds?.[0];
      // A resposta atual identifica a bolha exata, inclusive com dois operadores.
      // Compatibilidade temporária com servidores anteriores ao deploy.
      const realMessage = typeof sentId === 'string'
        ? realMessages.find(m => m.id === sentId)
        : [...realMessages].reverse().find(m => m.sentBy === 'operator' && m.text === text);
      if (realMessage) {
        setLeads((prev) => prev.map((l) => {
          if (l.id !== leadId) return l;
          const current = l.messages || [];
          // TASK-0417 (achado real, print de bolha duplicada): o servidor
          // publica o evento SSE assim que grava a mensagem — ANTES de esta
          // mesma requisição POST devolver a resposta pro navegador que a
          // originou. Se `loadNewerMessages` (disparado por esse SSE)
          // buscar e anexar a mensagem real (id de verdade) enquanto este
          // POST ainda está em voo, ela já existe na lista quando chegamos
          // aqui — trocar a bolha otimista por outra cópia do mesmo
          // `realMessage` criaria uma segunda bolha idêntica em vez de
          // reconciliar. Se a real já estiver presente, só remove a
          // otimista; senão, reconcilia como antes.
          const alreadyPresent = current.some((m) => m.id === realMessage.id);
          return {
            ...l,
            messages: alreadyPresent
              ? current.filter((m) => m.id !== messageId)
              : current.map((m) => (m.id === messageId ? { ...m, ...realMessage, timestamp: m.timestamp, rawTimestamp: realMessage.timestamp } : m)),
          };
        }));
      }
    } catch (err) {
      console.error('Falha ao enviar mensagem real via WhatsApp:', err);
      markMessageFailed(leadId, messageId, 'Não foi possível confirmar o envio. Confira a conversa antes de tentar novamente.');
    }
  };

  const handleReplyToMessage = (msg: ChatMessage) => {
    setReplyingTo(msg);
  };

  // Encaminha uma mensagem existente pra outro contato — metadado só do
  // painel, não reflete no WhatsApp real via Meta Cloud API.
  const handleForwardMessage = async (toLead: LeadInfo) => {
    if (!forwardingMessage || !selectedLead) return;
    if ((selectedLead as any).isReal) {
      try {
        const res = await apiFetch(
          `/api/conversations/${encodeURIComponent(selectedLead.phone)}/messages/${encodeURIComponent(forwardingMessage.id)}/forward`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ toPhone: toLead.phone }) }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao encaminhar mensagem no servidor:', err);
        setErrorMsg('Não foi possível encaminhar a mensagem. Tente de novo.');
        return;
      }
    }

    const forwardedMsg: ChatMessage = {
      id: `msg-${Date.now()}`,
      sender: 'agent',
      type: forwardingMessage.type,
      text: forwardingMessage.text,
      mediaUrl: forwardingMessage.mediaUrl,
      fileName: forwardingMessage.fileName,
      audioDuration: forwardingMessage.audioDuration,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
      forwardedFromMessageId: forwardingMessage.id,
    };

    setLeads((prev) =>
      prev.map((l) => (l.id === toLead.id ? { ...l, messages: [...(l.messages || []), forwardedMsg] } : l))
    );
    setForwardingMessage(null);
  };

  // Reage a uma mensagem com um emoji — upsert por ator: reagir de novo
  // troca a reação anterior do mesmo operador, nunca acumula.
  const handleReactToMessage = async (msg: ChatMessage, emoji: string) => {
    if (!selectedLead) return;
    setReactionPickerFor(null);
    if ((selectedLead as any).isReal) {
      try {
        const res = await apiFetch(
          `/api/conversations/${encodeURIComponent(selectedLead.phone)}/messages/${encodeURIComponent(msg.id)}/react`,
          { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emoji }) }
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      } catch (err) {
        console.error('Falha ao reagir à mensagem no servidor:', err);
        setErrorMsg('Não foi possível reagir à mensagem. Tente de novo.');
        return;
      }
    }

    setLeads((prev) =>
      prev.map((l) =>
        l.id === selectedLead.id
          ? {
              ...l,
              messages: (l.messages || []).map((m) =>
                m.id === msg.id
                  ? { ...m, reactions: [...(m.reactions || []).filter((r) => r.by !== 'agent'), { emoji, by: 'agent' as const, at: new Date().toISOString() }] }
                  : m
              ),
            }
          : l
      )
    );
  };

  /**
   * "Tentar novamente" na transcrição de um áudio que falhou (pedido real,
   * 19/08/2026): a causa mais comum não é falta de crédito, é uma
   * instabilidade passageira do Gemini (timeout de 20s) — tentar de novo
   * minutos depois costuma resolver. O áudio original já fica salvo no
   * backend (mesmo bucket da imagem recebida), então não precisa reenviar
   * nada daqui, só disparar o reprocessamento. `updateMessageText` no
   * backend já emite o SSE de conversas — o texto atualiza sozinho no
   * painel quando o evento chegar, sem precisar mexer no estado local aqui.
   */
  const handleRetryTranscription = async (msg: ChatMessage) => {
    if (!selectedLead || !(selectedLead as any).isReal) return;
    setRetryingTranscriptionId(msg.id);
    try {
      const res = await apiFetch(
        `/api/conversations/${encodeURIComponent(selectedLead.phone)}/messages/${encodeURIComponent(msg.id)}/retry-transcription`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (!data.success) {
        setErrorMsg('Ainda não foi possível transcrever este áudio — tente de novo em alguns instantes.');
      }
    } catch (err) {
      console.error('Falha ao tentar transcrever o áudio de novo:', err);
      setErrorMsg('Não foi possível tentar transcrever de novo. Tente mais tarde.');
    } finally {
      setRetryingTranscriptionId(null);
    }
  };

  // TASK-0284: operador marcou uma imagem do chat como comprovante de
  // pagamento (menu "⋮" do balão). Analisa via IA (extração estruturada,
  // nunca confirma nada sozinha) e abre o modal de lançamento financeiro
  // pré-preenchido — mesmo se a análise falhar (extraction fica null), o
  // modal abre vazio pro operador preencher à mão, nunca bloqueia o fluxo.
  const handleFlagAsPaymentProof = async (msg: ChatMessage) => {
    if (!selectedLead || !(selectedLead as any).isReal) return;
    setAnalyzingPaymentProofFor(msg.id);
    let extraction: { amount: number | null; method: PaymentMethod | null; bankOrApp: string | null } | null = null;
    try {
      const res = await apiFetch(
        `/api/conversations/${encodeURIComponent(selectedLead.phone)}/messages/${encodeURIComponent(msg.id)}/analyze-payment-proof`,
        { method: 'POST' }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
      if (data.success) extraction = data.extraction;
      else setErrorMsg('Não foi possível analisar essa imagem automaticamente — preencha os campos manualmente.');
    } catch (err) {
      console.error('Falha ao analisar comprovante:', err);
      setErrorMsg('Não foi possível analisar essa imagem agora. Tente de novo em instantes.');
    } finally {
      setAnalyzingPaymentProofFor(null);
    }
    setPaymentProofDraft({ messageId: msg.id, leadName: selectedLead.name, leadPhone: selectedLead.phone, extraction });
  };

  // TASK-0389 (achado real, print: "quando eu marco este comprovante não
  // consigo lincar com um agendamento realizado"): "Vincular a este
  // agendamento" tem duas saídas de verdade agora, escolhidas pelo estado
  // do agendamento rastreado, nunca pelo operador:
  // (1) agendamento AINDA aguardando aprovação (awaiting_payment/
  //     pending_verification) — comportamento original, intocado: confirma
  //     o pagamento de verdade pelo mesmo caminho sensível do painel de
  //     Escalonamentos (cria o evento real no Calendar quando falta,
  //     usa o valor da IA como valor REAL);
  // (2) agendamento em qualquer OUTRO estado (já verificado/confirmado, ou
  //     um agendamento manual recém-registrado por "Registrar agora") —
  //     esse ciclo já fechou, então só ANEXA um snapshot do agendamento
  //     (resumo/data/eventId) ao lançamento avulso, sem re-executar
  //     verify-payment (evitaria sobrescrever o valor de uma cobrança já
  //     resolvida com o valor deste comprovante novo, que pode ser de um
  //     serviço adicional/outra visita).
  // Sem nenhum agendamento rastreado, comportamento de sempre: lançamento
  // avulso sem vínculo nenhum.
  const savePaymentProofTransaction = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!paymentProofDraft) return;
    const form = new FormData(event.currentTarget);
    const amount = Number(form.get('amount') || 0);
    const description = String(form.get('description') || '').trim();
    const linkToAppointment = form.get('linkToAppointment') === 'on';
    if (!description || !Number.isFinite(amount) || amount <= 0) return;
    const appointmentAwaitingGate = paymentAppointment?.paymentStatus === 'awaiting_payment' || paymentAppointment?.paymentStatus === 'pending_verification';
    setSubmittingPaymentProof(true);
    try {
      if (linkToAppointment && paymentAppointment && appointmentAwaitingGate) {
        const res = await apiFetch(`/api/conversations/${encodeURIComponent(paymentProofDraft.leadPhone)}/verify-payment`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'verified', overrideAmount: amount }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        setPaymentAppointment(data.appointment);
        onFinanceChanged?.();
      } else {
        const created = await onAddTransaction?.({
          id: crypto.randomUUID(),
          leadId: selectedLead?.id || 'chat-image',
          leadName: paymentProofDraft.leadName,
          leadPhone: paymentProofDraft.leadPhone,
          productName: description,
          amount,
          ...(linkToAppointment && paymentAppointment ? {
            linkedAppointmentEventId: paymentAppointment.eventId,
            linkedAppointmentSummary: paymentAppointment.summary,
            linkedAppointmentStartIso: paymentAppointment.startIso,
          } : {}),
          paymentMethod: String(form.get('paymentMethod')) as PaymentMethod,
          status: String(form.get('status') || 'pago') as PaymentStatus,
          date: new Date().toISOString(),
          operatorName,
          channel: paymentProofDraft.messageId ? 'Comprovante via WhatsApp' : 'Registrado na Ficha do Contato',
          entryType: 'income',
          // Sem messageId (aberto pela Ficha, não a partir de uma imagem do chat) não há
          // origem única pra deduplicar — cada recebimento avulso é sua própria transação.
          sourceRef: paymentProofDraft.messageId ? `chat-image:${paymentProofDraft.messageId}` : undefined,
        } as FinancialTransaction);
        if (!created) throw new Error('Não foi possível registrar no servidor.');
      }
      setPaymentProofDraft(null);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível confirmar. Tente de novo.');
    } finally {
      setSubmittingPaymentProof(false);
    }
  };

  // Preenche o compositor para revisão humana antes de qualquer envio real.
  const handleDraftSuggestedReply = (replyText: string) => {
    if (!selectedLead) return;
    setInputMessage(replyText);
  };

  // Evolution não tem conceito de template (diferente do fluxo Meta em
  // operatorFollowUpService.ts) — o rascunho já sai pronto pro operador
  // revisar/editar antes do envio de texto livre normal.
  //
  // Achado real (04/09/2026): a versão anterior era uma frase FIXA em
  // português ("Oi {lead}! Aqui é a equipe da {tenant}..."), sem nenhuma
  // relação com o assunto da conversa nem com o idioma real do cliente —
  // pra um tenant que atende só em espanhol (Paraguai), isso saía errado
  // toda vez. Agora reaproveita o mesmo pipeline de IA do botão "Gerar
  // sugestão" (POST /api/ai/reply-from-hint) com uma instrução específica
  // de retomada, em vez de um texto fixo sem contexto — mas TASK-0385
  // (achado real, pedido direto): esse pipeline mandava as últimas 24
  // mensagens + a Base de Conhecimento inteira (catálogo, preços, FAQ)
  // pra gerar uma mensagem que é só um "oi, ainda está aí" genérico, nunca
  // enviada sem revisão manual — gasto de tokens sem necessidade real.
  // `handleGenerateReplyFromHint` reconhece este hint exato (REENGAGEMENT_HINT)
  // e usa um caminho mais leve no servidor (ver server/routes/ai.ts).
  const handleDraftReengagementMessage = async (lead: LeadInfo) => {
    setIsGeneratingReengagement(true);
    try {
      const result = await handleGenerateReplyFromHint(REENGAGEMENT_HINT);
      if (result.error || !result.reply.trim()) {
        setErrorMsg(result.error || 'Não foi possível gerar a mensagem de retomada agora.');
        return;
      }
      handleDraftSuggestedReply(result.reply);
      composerTextareaRef.current?.focus();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível gerar a mensagem de retomada agora.');
    } finally {
      setIsGeneratingReengagement(false);
    }
  };

  // Simulate sending an Audio Note from Lead or Agent
  const handleSendAudioNote = async (promptText?: string) => {
    if (!selectedLead) return;
    const spokenText = promptText || (senderRole === 'lead' 
      ? 'Gostaria de saber se vocês oferecem algum desconto para pagamento à vista no Pix ou transferência bancária.' 
      : 'Claro! Para pagamento à vista no Pix oferecemos 10% de desconto adicional imediato.');

    const newMsg: ChatMessage = {
      id: `msg-audio-${Date.now()}`,
      sender: senderRole,
      type: 'audio',
      text: spokenText,
      audioDuration: Math.max(8, Math.floor(spokenText.length / 8)),
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    };

    const updatedLead = {
      ...selectedLead,
      messages: [...(selectedLead.messages || []), newMsg],
    };

    setLeads((prev) => prev.map((l) => (l.id === selectedLead.id ? updatedLead : l)));

    if (autoAnalyze) {
      handleAnalyzeConversation(updatedLead);
    }
  };

  // Simulate attaching an Image (e.g. product picture, payment receipt)
  const handleSendSampleImage = async () => {
    if (!selectedLead) return;
    const images = [
      {
        url: 'https://images.unsplash.com/photo-1554224155-8d04cb21cd6c?w=600&auto=format&fit=crop&q=80',
        text: 'Segue a foto do comprovante de pagamento da entrada.',
        fileName: 'comprovante_pix.jpg',
      },
      {
        url: 'https://images.unsplash.com/photo-1507679799987-c73779587ccf?w=600&auto=format&fit=crop&q=80',
        text: 'Envei a foto do ambiente onde o equipamento será instalado.',
        fileName: 'foto_ambiente_instalacao.jpg',
      },
    ];
    const sample = images[Math.floor(Math.random() * images.length)];

    const newMsg: ChatMessage = {
      id: `msg-img-${Date.now()}`,
      sender: senderRole,
      type: 'image',
      text: sample.text,
      mediaUrl: sample.url,
      fileName: sample.fileName,
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    };

    const updatedLead = {
      ...selectedLead,
      messages: [...(selectedLead.messages || []), newMsg],
    };

    setLeads((prev) => prev.map((l) => (l.id === selectedLead.id ? updatedLead : l)));

    if (autoAnalyze) {
      handleAnalyzeConversation(updatedLead);
    }
  };

  // Simulate attaching a PDF Document
  const handleSendSampleFile = async () => {
    if (!selectedLead) return;
    const newMsg: ChatMessage = {
      id: `msg-doc-${Date.now()}`,
      sender: senderRole,
      type: 'file',
      text: 'Enviei a minuta da especificação técnica e termos de serviço em PDF.',
      fileName: 'especificacoes_tecnicas_v3.pdf',
      timestamp: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }),
    };

    const updatedLead = {
      ...selectedLead,
      messages: [...(selectedLead.messages || []), newMsg],
    };

    setLeads((prev) => prev.map((l) => (l.id === selectedLead.id ? updatedLead : l)));

    if (autoAnalyze) {
      handleAnalyzeConversation(updatedLead);
    }
  };

  // Play audio text speech synthesis
  const handlePlayAudioMessage = async (msgId: string, text: string) => {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      if (playingAudioId === msgId) {
        setPlayingAudioId(null);
        return;
      }
      setPlayingAudioId(msgId);
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = 'pt-BR';
      utterance.onend = () => setPlayingAudioId(null);
      utterance.onerror = () => setPlayingAudioId(null);
      window.speechSynthesis.speak(utterance);
    }
  };

  // Toca o áudio real (recebido do cliente ou gravado pelo operador),
  // buscado via rota autenticada (GET /api/media/:messageId) — corrige um
  // achado real em produção: o "player" de áudio nunca tocava o áudio de
  // verdade, só lia o texto/transcrição em voz sintetizada
  // (handlePlayAudioMessage acima), porque o áudio real nunca era salvo em
  // lugar nenhum. Só vale pra conversa real (isReal); leads de demonstração
  // continuam no fallback de speechSynthesis.
  const handlePlayRealAudioMessage = async (messageId: string) => {
    const audioEl = realAudioRef.current;
    if (!audioEl) return;

    if (playingAudioId === messageId) {
      audioEl.pause();
      setPlayingAudioId(null);
      return;
    }

    try {
      let url = audioObjectUrlCacheRef.current.get(messageId);
      if (!url) {
        const res = await apiFetch(`/api/media/${encodeURIComponent(messageId)}`);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        url = URL.createObjectURL(blob);
        audioObjectUrlCacheRef.current.set(messageId, url);
      }
      audioEl.src = url;
      audioEl.onended = () => setPlayingAudioId(null);
      audioEl.onerror = () => setPlayingAudioId(null);
      audioEl.onloadedmetadata = () => {
        if (Number.isFinite(audioEl.duration)) {
          setRealAudioDurations((prev) => ({ ...prev, [messageId]: Math.round(audioEl.duration) }));
        }
      };
      await audioEl.play();
      setPlayingAudioId(messageId);
    } catch (err) {
      console.error('Falha ao tocar áudio real:', err);
      setPlayingAudioId(null);
      setErrorMsg('Não foi possível tocar esse áudio — ele pode ainda não ter sido salvo (aguarde alguns segundos após enviar) ou o arquivo se perdeu.');
    }
  };

  // Modal handler for creating new mock lead
  const handleAddNewLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeadName || !newLeadText) return;

    setIsGeneratingLead(true);
    const newId = `lead-${Date.now()}`;
    const initialTextMsg: ChatMessage = {
      id: `msg-init-${Date.now()}`,
      sender: 'lead',
      type: 'text',
      text: newLeadText,
      timestamp: 'Agora',
    };

    const newLeadItem = {
      id: newId,
      name: newLeadName,
      phone: newLeadPhone || '+55 (11) 9' + Math.floor(10000000 + Math.random() * 90000000),
      avatarUrl: `https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?w=150&auto=format&fit=crop&q=80`,
      timestamp: 'Agora mesmo',
      audioDuration: Math.max(10, Math.floor(newLeadText.length / 10)),
      status: 'pending' as const,
      sampleType: 'Personalizado',
      textContent: newLeadText,
      messages: [initialTextMsg],
    };

    setLeads((prev) => {
      const updated = [newLeadItem, ...prev];
      return updated;
    });
    // Propaga pro state do App.tsx (usado pelo CRM/Financeiro/Atribuição) —
    // sem isso, o lead criado aqui só existia dentro deste componente e
    // sumia ao recarregar a página, nunca aparecendo no CRM.
    onAddNewLead?.(newLeadItem);
    setActiveLeadId(newId);
    setMobileThreadOpen(true);
    setShowAddLead(false);
    setNewLeadName('');
    setNewLeadPhone('');
    setNewLeadText('');
    setIsGeneratingLead(false);

    // Auto analyze initial lead conversation
    handleAnalyzeConversation(newLeadItem);
  };

  // Handle direct Meta CAPI trigger from conversation panel (botões da Ficha
  // IA). Achado real (15/08/2026): este handler nunca mandava pixelId/
  // accessToken no corpo da requisição — POST /api/meta-capi/send-event
  // sempre rejeitava com 400 ("configure pixelId e accessToken"), então o
  // botão nunca funcionou de verdade desde que foi criado. A aba "Central &
  // Disparo Meta CAPI" (AdAttributionCAPI.tsx) já salva essas credenciais em
  // localStorage sob a chave 'meta_capi_config' — reusa a mesma aqui, em vez
  // de duplicar o formulário de configuração nesta ficha.
  const handleDirectCAPI = async (eventName: string) => {
    if (!selectedLead) return;
    let pixelId = '';
    let accessToken = '';
    let testEventCode: string | undefined;
    try {
      const saved = localStorage.getItem('meta_capi_config');
      if (saved) {
        const cfg = JSON.parse(saved);
        pixelId = cfg.pixelId || '';
        accessToken = cfg.accessToken || '';
        testEventCode = cfg.testEventCode || undefined;
      }
    } catch {
      // config corrompida no localStorage — segue com campos vazios, o
      // backend recusa com a mensagem já orientando a configurar de novo.
    }
    try {
      const response = await apiFetch('/api/meta-capi/send-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventName,
          pixelId,
          accessToken,
          testEventCode,
          leadInfo: selectedLead,
          eventValue: 490,
        }),
      });
      const data = await response.json();
      if (data.success) {
        alert(`Evento Meta CAPI "${eventName}" disparado com sucesso para ${selectedLead.name}! Event ID: ${data.eventId}`);
      } else {
        alert(`Erro ao enviar CAPI: ${data.error}`);
      }
    } catch (err: any) {
      alert(`Erro CAPI: ${err.message}`);
    }
  };

  // Gerar Resposta a partir de uma Sugestão (pedido real, 15/08/2026, Ficha
  // IA) — POST /api/ai/reply-from-hint. Mesmo shape de leadInfo/messages/
  // agentKnowledgeBase já usado em handleAnalyzeConversation, pra manter a
  // resposta gerada consistente com o que o Gemini já sabe sobre este lead.
  const handleGenerateReplyFromHint = async (hint: string): Promise<HintReplyResult> => {
    if (!selectedLead) return { reply: '', error: 'Nenhum lead selecionado.' };
    try {
      // TASK-0385 (achado real, pedido direto): "Sugerir mensagem de
      // retomada" é uma mensagem de reengajamento genérica ("oi, ainda
      // está aí"), sempre revisada manualmente antes de enviar — não
      // precisa da Base de Conhecimento inteira (catálogo/preços/FAQ) nem
      // de muitas mensagens de histórico pra ser gerada bem, diferente das
      // outras sugestões (preço, agendamento etc.) que realmente dependem
      // disso. `lightweight` avisa o servidor pra usar um caminho bem mais
      // barato em tokens só pra este hint específico (ver server/routes/ai.ts).
      const isReengagementHint = hint === REENGAGEMENT_HINT;
      const response = await apiFetch('/api/ai/reply-from-hint', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadInfo: {
            name: selectedLead.name,
            phone: selectedLead.phone,
            sampleType: (selectedLead as any).sampleType,
          },
          messages: selectedLead.messages || [],
          agentKnowledgeBase: knowledgeBase,
          hint,
          lightweight: isReengagementHint,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        return { reply: '', error: data?.error || 'Erro ao gerar resposta.' };
      }
      return { reply: data.reply || '', translation: data.translation || undefined, detectedLanguage: data.detectedLanguage || undefined, error: data.error };
    } catch (err: any) {
      return { reply: '', error: err.message || 'Falha ao gerar resposta.' };
    }
  };

  // Perguntar à IA (pedido real, 15/08/2026, Ficha IA) — POST /api/ai/ask.
  const handleAskAi = async (question: string): Promise<AskAiResult> => {
    if (!selectedLead) return { answer: '', error: 'Nenhum lead selecionado.' };
    try {
      const response = await apiFetch('/api/ai/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          leadInfo: { name: selectedLead.name, phone: selectedLead.phone },
          messages: selectedLead.messages || [],
          question,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        return { answer: '', error: data?.error || 'Erro ao consultar a IA.' };
      }
      return { answer: data.answer || '', error: data.error };
    } catch (err: any) {
      return { answer: '', error: err.message || 'Falha ao consultar a IA.' };
    }
  };

  // Uma linha da lista de conversas — usada tanto na lista principal quanto
  // na seção "Arquivadas" colapsável, pra não duplicar o JSX.
  const renderLeadRow = (lead: PanelLead) => {
    const isMenuOpen = openMenuForLeadId === lead.id;
    return (
      <LeadListRow
        key={lead.id}
        lead={lead}
        isSelected={lead.id === activeLeadId}
        isFlashing={flashLeadIds.has(lead.id)}
        unreadCount={getUnreadCount(lead)}
        isMenuOpen={isMenuOpen}
        onSelect={() => handleSelectLead(lead)}
        onToggleMenu={() => setOpenMenuForLeadId(isMenuOpen ? null : lead.id)}
        onCloseMenu={() => setOpenMenuForLeadId(null)}
        onRename={() => handleRenameLead(lead.id, lead.name)}
        onToggleAiBlocked={() => handleUpdateConversationState(lead.id, { aiBlocked: !lead.aiBlockedAt })}
        onTogglePinned={() => handleUpdateConversationState(lead.id, { pinned: !lead.pinnedAt })}
        onToggleManuallyUnread={() => handleUpdateConversationState(lead.id, { unread: !lead.manuallyUnread })}
        onToggleMuted={() => handleUpdateConversationState(lead.id, { muted: !lead.muted })}
        onToggleArchived={() => handleUpdateConversationState(lead.id, { archived: !lead.archivedAt })}
        onDelete={() => handleDeleteConversation(lead.id, lead.name)}
      />
    );
  };

  // Lista de elementos já renderizados — memoizada separadamente da função
  // `renderLeadRow` acima (mesmo motivo do useMemo em archivedLeads/
  // filteredLeads): sem isso, `filteredLeads.map(renderLeadRow)` reconstruía
  // as até ~560 linhas do zero a cada renderização, mesmo quando nenhuma
  // delas mudou de verdade (ex: digitar no campo de resposta). Memoizado
  // pelas únicas coisas que `renderLeadRow` realmente lê fora do próprio
  // `lead`: quem está selecionado/piscando/com o menu ⋮ aberto.
  const archivedLeadRows = useMemo(
    () => archivedLeads.map((lead) => renderLeadRow(lead)),
    [archivedLeads, activeLeadId, flashLeadIds, openMenuForLeadId]
  );
  const visibleFilteredLeads = filteredLeads;
  const filteredLeadRows = useMemo(
    () => visibleFilteredLeads.map((lead) => renderLeadRow(lead)),
    [visibleFilteredLeads, activeLeadId, flashLeadIds, openMenuForLeadId]
  );

  // Achado real, 29/08/2026 (pedido do dono do produto): no mobile, abrir
  // "Ferramentas" (aba inferior) empurrava a lista de conversas inteira pra
  // baixo — o painel entrava no fluxo normal do documento, dentro do
  // Controls Bar. Conteúdo extraído numa variável pra ser reaproveitado sem
  // duplicar JSX à mão. Desktop não usa mais este conteúdo (a barra de
  // ferramentas exclusiva de desktop foi removida na TASK-0225) — só a
  // gaveta mobile (ver `isToolbarSettingsOpen`, mais abaixo) renderiza
  // `toolbarSettingsBody` hoje.
  //
  // Redesenho (pedido direto, 04/09/2026, com prints comparando com o
  // menu de anexos real do WhatsApp): a gaveta ganhou o Status do agente
  // (Ativo/Restrito/Pausado), que antes vivia numa faixa fixa sempre visível
  // no topo da lista de conversas — no desktop essa faixa continua (não tem
  // gaveta lá), mas no mobile ela ocupava espaço permanente pra uma ação
  // que o operador só usa de vez em quando. As ações restantes (Somente
  // anúncios, Gatilhos, Notificações) viraram uma grade de ícones em
  // círculo + rótulo embaixo, no mesmo estilo do menu de anexos do
  // WhatsApp real, em vez da fileira de botões retangulares de texto.
  //
  // TASK-0340 (pedido direto, print anotado): os círculos de 56px (h-14
  // w-14) com ícone de 20px deixavam a gaveta grande demais no mobile —
  // muito espaço vazio entre botões e a gaveta ocupando altura maior do
  // que o necessário. Reduzido pra 48px (h-12 w-12) com ícone de 16px,
  // gap menor entre ícone/rótulo e entre colunas, e menos respiro vertical
  // entre as seções (Status/Idioma/Tema/Anúncios, Módulos, Configurações)
  // — mesma quantidade de opções, ocupando bem menos tela.
  const renderToolTile = (options: {
    key: string;
    icon: React.ReactNode;
    label: string;
    onClick: () => void;
    active?: boolean;
    disabled?: boolean;
    // TASK-0336 (pedido direto, print anotado): status do agente precisa de
    // 3 cores diferentes (verde/âmbar/vermelho), não só o binário
    // ativo/inativo que `active` já cobria — `toneClass` sobrescreve a
    // classe de cor quando informado, sem duplicar o resto do botão.
    toneClass?: string;
  }) => (
    <button
      key={options.key}
      type="button"
      onClick={options.onClick}
      disabled={options.disabled}
      className="relative flex flex-col items-center gap-1 disabled:opacity-50 cursor-pointer"
    >
      <span
        className={`flex h-12 w-12 items-center justify-center rounded-full transition-all ${
          options.toneClass ?? (options.active ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-950/60 text-slate-300')
        }`}
      >
        {options.icon}
      </span>
      <span className="max-w-[4.5rem] text-center text-[10px] font-semibold leading-tight text-slate-300">
        {options.label}
      </span>
    </button>
  );

  const toolbarSettingsBody = (
    <>
      {/* Reconectar WhatsApp mudou de lugar (pedido real, 29/08/2026):
          "pode ficar nas configurações do tenant quando admin" — morava
          aqui, dentro de Ferramentas; agora vive na Base de Conhecimento
          (`AgentKnowledgeBase.tsx`), que já é a tela de configuração
          operacional do tenant vista por admins. Componente extraído pra
          `ReconectarWhatsAppQrCode.tsx` (arquivo próprio) pra ser
          reaproveitado lá sem duplicar a lógica de QR Code/polling. */}

      {/* Desconectar Calendar mudou de lugar DE NOVO (TASK-0263, pedido
          direto): morou aqui dentro de Ferramentas, depois dentro do popup
          "Agenda" (UpcomingEventsPanel) — mas é uma ação rara de
          configuração, não de uso diário, e não fazia sentido inflar o
          cabeçalho desse popup. Mora agora na aba Agenda de verdade (menu
          principal, `AgendaWorkspace.tsx`/`GoogleCalendarConnectionControl.tsx`),
          junto de outras configurações raras. */}

      {/* Auto IA mudou de lugar (pedido real, 29/08/2026): "pode ir para
          ficha de ia" — é uma configuração de análise automática da
          conversa, faz mais sentido perto da Ficha IA (ConversationAnalysisPanel)
          do que dentro de um painel genérico de Ferramentas. Ver o toggle
          dentro do componente, tanto na coluna de desktop quanto na gaveta
          mobile. */}

      {/* TASK-0336 (pedido direto, print anotado à mão comparando com o
          menu de anexos do WhatsApp real) tinha colapsado Status/Idioma/
          Tema num ícone único por ajuste, expandindo as opções só ao
          tocar. TASK-0341 (pedido direto, comparando com a versão ainda
          em produção nesse momento): o dono do produto preferiu a versão
          anterior — pills sempre visíveis, sem precisar de um toque extra
          pra ver/trocar — só pedindo mais compacta do que a original.
          Volta a mostrar Status do agente e Idioma+Tema sempre abertos,
          em pills menores (padding e fonte reduzidos) — sem o estado
          `expandedQuickSetting`/toque-pra-expandir. "Somente anúncios"
          continua como ícone em círculo (mesmo estilo de Módulos), já que
          é só um toggle liga/desliga, não tem opções pra escolher.

          Achado real (bug reportado, 09/09/2026): esta seção (Status do
          agente, dentro da gaveta Ferramentas) renderizava incondicionalmente
          pra QUALQUER role — mesmo gate `canManageAgent` (admin/saas_admin)
          já usado na faixa fixa de desktop e no tile "Agente & catálogo"
          logo abaixo, aplicado aqui também. */}
      {canManageAgent && (
      <>
      <div className="flex flex-col gap-1">
        <p className="pl-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">
          {isSpanish ? 'Estado del agente' : 'Status do agente'}
        </p>
        <div className="flex gap-1">
          {(['active', 'restricted', 'paused'] as const).map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => handleChangeAgentStatus(status)}
              title={
                status === 'active' ? 'Agente responde sempre' :
                status === 'restricted' ? 'Agente só responde fora do horário comercial' :
                'Agente pausado — silêncio total'
              }
              className={`flex-1 rounded-lg px-2 py-1.5 text-[11px] font-semibold transition-all cursor-pointer ${
                agentStatus === status
                  ? status === 'paused' ? 'bg-red-500/20 text-red-300' : status === 'restricted' ? 'bg-amber-500/20 text-amber-300' : 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-slate-950/50 text-slate-400 hover:text-white'
              }`}
            >
              {status === 'active' ? 'Ativo' : status === 'restricted' ? 'Restrito' : 'Pausado'}
            </button>
          ))}
          {/* TASK-0343 (pedido direto): "Somente anúncios" é conceitualmente
              parte do status de atendimento do agente (que tipo de contato
              ele responde agora), então mudou de uma fileira própria de
              ícone em círculo pra virar a 4ª pill desta mesma seção.
              TASK-0348 (pedido direto, print anotado): "Gatilhos" — que
              vivia numa fileira própria só quando "Anúncios" estava ligado —
              virou o badge desta MESMA pill. O corpo da pill continua
              ligando/desligando "somente anúncios" (`handleToggleAdsOnly`);
              o badge é um botão à parte (não aninhado — <button> dentro de
              <button> é HTML inválido) que abre o modal de gatilhos.

              Achado real (bug reportado, 11/09/2026, print anotado): a
              condição era `adTriggerMessages.length > 0`, então o botão só
              existia depois de já haver algum gatilho cadastrado — quem
              ativava "Anúncios" pela primeira vez (nenhum gatilho ainda)
              não tinha NENHUM jeito de cadastrar o primeiro pelo celular. A
              versão desktop desta mesma engrenagem (mais abaixo nesta
              função) sempre usou `adsOnly` como condição, não a contagem —
              alinhado aqui: aparece sempre que "Anúncios" está ligado,
              mostrando a contagem como badge só quando já existe alguma. */}
          <div className={`flex flex-1 items-stretch overflow-hidden rounded-lg transition-colors ${adsOnly ? 'bg-emerald-500/20' : 'bg-slate-950/50'}`}>
            <button
              type="button"
              onClick={handleToggleAdsOnly}
              title={adsOnly ? 'Agente só responde contatos vindos de anúncio — toque pra desligar' : 'Restringir o agente a só responder contatos vindos de anúncio'}
              className={`flex-1 px-2 py-1.5 text-left text-[11px] font-semibold transition-colors cursor-pointer ${
                adsOnly ? 'text-emerald-300' : 'text-slate-400 hover:text-white'
              }`}
            >
              {isSpanish ? 'Anuncios' : 'Anúncios'}
            </button>
            {adsOnly && (
              <button
                type="button"
                onClick={openAdTriggersModal}
                title={
                  adTriggerMessages.length > 0
                    ? (isSpanish ? 'Ver gatillos de anuncio configurados' : 'Ver gatilhos de anúncio configurados')
                    : (isSpanish ? 'Configurar gatillos de anuncio' : 'Configurar gatilhos de anúncio')
                }
                className={`flex shrink-0 items-center justify-center px-1.5 text-[10px] font-bold text-white transition-colors ${
                  adTriggerMessages.length > 0 ? 'bg-red-500 hover:bg-red-400' : 'bg-slate-700 hover:bg-slate-600'
                }`}
              >
                {adTriggerMessages.length > 0 ? adTriggerMessages.length : <Settings2 className="h-3 w-3" />}
              </button>
            )}
          </div>
        </div>
        {/* TASK-0411/TASK-0412 (pedido direto do dono do produto): modo
            "somente leads", em fileira própria abaixo — cramming numa 5ª
            pill na mesma linha das 4 acima (3 status + Anúncios) deixaria
            cada uma estreita demais em telas pequenas. Mesmo estilo visual
            de pill que "Anúncios" (bg emerald quando ativo), mas sem badge
            de configuração — é só um liga/desliga, sem opções extras. */}
        <div className="flex gap-1">
          <button
            type="button"
            onClick={handleToggleLeadsOnly}
            title={
              leadsOnly
                ? t('chatLeadsOnlyActiveTitleMobile')
                : t('chatLeadsOnlyInactiveTitleMobile')
            }
            className={`flex-1 rounded-lg px-2 py-1.5 text-left text-[11px] font-semibold transition-colors cursor-pointer ${
              leadsOnly ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-950/50 text-slate-400 hover:text-white'
            }`}
          >
            {isSpanish ? 'Solo leads' : 'Somente leads'}
          </button>
        </div>
      </div>

      {agentStatusLoadFailed && (
        <button
          type="button"
          onClick={loadAgentStatus}
          title={t('chatAgentStatusRetryTitle')}
          className="inline-flex items-center gap-1 self-center rounded-lg border border-amber-500/30 px-1.5 py-1 text-[10px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/10"
        >
          <AlertCircle className="h-3 w-3" />
          <span>{t('chatAgentStatusUncertainSr')}</span>
        </button>
      )}
      </>
      )}

      {/* TASK-0358 (pedido direto, print anotado): Idioma/Tema saíram
          daqui — voltam pro cabeçalho (Header.tsx), como eram antes da
          TASK-0328. Histórico: TASK-0336 tinha colapsado num ícone único,
          TASK-0341/0343 trouxeram de volta como pills sempre visíveis
          dentro de Ferramentas; agora saem de Ferramentas por completo. */}

      {/* TASK-0301 (pedido direto): CRM e Financeiro saíram do menu superior
          (Header.tsx) — Atendimento virou a tela padrão do sistema, então
          esses módulos precisam de um jeito de acesso daqui de dentro. Cada
          tile só aparece se App.tsx passou a prop correspondente (usuário
          logado tem permissão pro módulo).
          TASK-0331 (pedido direto): "Crescimento" entrou nesta mesma grade
          — saiu do menu ⋮ (Header.tsx, eliminado), ganhou ícone próprio
          aqui igual Vendas/Agenda completa/Financeiro.
          TASK-0348 (pedido direto, print anotado): "Agenda completa" saiu
          desta grade — ficou redundante depois da TASK-0343/0344 (o ícone
          "Agenda" da própria barra inferior já navega direto pra essa
          página). "Crescimento" renomeado pra "Anúncios" (nome mais direto
          do que a tela realmente mostra — desempenho de anúncios). */}
      {(onGoToCrm || onGoToFinancial || (onSelectTab && canSeeGrowth)) && (
        <div className="w-full border-t border-slate-800 pt-2.5">
          <p className="mb-2 pl-0.5 text-[10px] font-bold uppercase tracking-wide text-slate-500">{t('chatModulesLabel')}</p>
          <div className="grid w-full grid-cols-4 gap-2">
            {onGoToCrm && renderToolTile({
              key: 'go-to-crm',
              icon: <Kanban className="h-4 w-4" />,
              // TASK-0343 (pedido direto): "Vendas" renomeado pra "CRM" —
              // nome mais direto do que o módulo realmente é/mostra.
              label: 'CRM',
              onClick: () => { setIsToolbarSettingsOpen(false); onGoToCrm(); },
            })}
            {onGoToFinancial && renderToolTile({
              key: 'go-to-financial',
              icon: <Wallet className="h-4 w-4" />,
              label: 'Financeiro',
              onClick: () => { setIsToolbarSettingsOpen(false); onGoToFinancial(); },
            })}
            {onSelectTab && canSeeGrowth && renderToolTile({
              key: 'go-to-growth',
              icon: <Target className="h-4 w-4" />,
              label: isSpanish ? 'Anuncios' : 'Anúncios',
              onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('attribution'); },
            })}
          </div>
        </div>
      )}

      {/* TASK-0331 (pedido direto, prints anotados): "Configurar" (Base de
          Conhecimento, Catálogo público, Qualidade, Logs do sistema,
          Disparo em Massa) e "Empresas" saíram do menu ⋮ do cabeçalho
          (Header.tsx, eliminado) — viram uma seção expansível aqui, mesmo
          conjunto de itens/gates (`canManageAgent`/`canSeeCatalog`/
          `canSeeQuality`/`canSeeSystemLogs`/`canSeeBroadcast`/
          `canSeeSaasMaster`) que Header.tsx sempre usou pra decidir o que
          aparece.

          TASK-0336 (pedido direto, print anotado): "Configurações" era uma
          fileira de texto com chevron, que abria uma LISTA de linhas de
          texto — trocado por um ícone único (mesmo padrão de Módulos/
          Ferramentas acima), que ao tocar abre uma grade de ícones (não
          mais linhas de texto) com cada opção, igual pedido: "pode virar um
          icon com outros ícones dentro". */}
      {onSelectTab && (canManageAgent || canSeeCatalog || canSeeQuality || canSeeSystemLogs || canSeeBroadcast || canSeeAlerts || canSeeSaasMaster) && (
        <div className="w-full border-t border-slate-800 pt-2.5">
          <div className="grid w-full grid-cols-4 gap-2">
            {renderToolTile({
              key: 'settings-toggle',
              icon: <Settings2 className="h-4 w-4" />,
              label: isSpanish ? 'Configuración' : 'Configurações',
              active: isSettingsMenuOpen,
              onClick: () => setIsSettingsMenuOpen((value) => !value),
            })}
          </div>
          {isSettingsMenuOpen && (
            <div className="mt-2 grid w-full grid-cols-4 gap-2">
              {canManageAgent && renderToolTile({
                key: 'settings-knowledge',
                icon: <Brain className="h-4 w-4" />,
                label: isSpanish ? 'Agente y catálogo' : 'Agente & catálogo',
                onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('knowledge'); },
              })}
              {canSeeCatalog && renderToolTile({
                key: 'settings-catalog',
                icon: <Link2 className="h-4 w-4" />,
                label: 'Catálogo público',
                onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('catalog'); },
              })}
              {canSeeQuality && renderToolTile({
                key: 'settings-quality',
                icon: <ShieldCheck className="h-4 w-4" />,
                label: isSpanish ? 'Calidad del agente' : 'Qualidade do agente',
                onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('quality'); },
              })}
              {canSeeSystemLogs && renderToolTile({
                key: 'settings-logs',
                icon: <ScrollText className="h-4 w-4" />,
                label: isSpanish ? 'Logs del sistema' : 'Logs do sistema',
                onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('system_logs'); },
              })}
              {canSeeBroadcast && renderToolTile({
                key: 'settings-broadcast',
                icon: <Radio className="h-4 w-4" />,
                label: isSpanish ? 'Envío Masivo' : 'Disparo em Massa',
                onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('broadcast'); },
              })}
              {canSeeAlerts && renderToolTile({
                key: 'settings-alerts',
                icon: <BellRing className="h-4 w-4" />,
                label: isSpanish ? 'Notificaciones' : 'Notificações',
                onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('alerts'); },
              })}
              {canSeeSaasMaster && renderToolTile({
                key: 'settings-saas',
                icon: <Layers className="h-4 w-4" />,
                label: 'Empresas',
                onClick: () => { setIsToolbarSettingsOpen(false); onSelectTab('saas'); },
              })}
            </div>
          )}
          {/* TASK-0343 (pedido direto): "Notificações push" mudou de lugar
              DE NOVO — morava na caixa "Empresa ativa"/"Sair" (TASK-0331),
              mas é uma configuração de verdade, não uma ação de conta —
              faz mais sentido dentro de "Configurações". */}
          {isSettingsMenuOpen && (
            <div className="mt-2 flex items-center justify-between gap-2 border-t border-slate-800 pt-2">
              <span className="text-[10px] text-slate-500">{isSpanish ? 'Notificaciones push' : 'Notificações push'}</span>
              <button
                type="button"
                onClick={() => void togglePush()}
                disabled={pushBusy}
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] font-bold transition-colors disabled:opacity-50 ${pushEnabled ? 'text-emerald-300' : 'text-slate-400 hover:text-white'}`}
              >
                {pushEnabled ? <Bell className="h-3.5 w-3.5" /> : <BellOff className="h-3.5 w-3.5" />}
                {pushBusy ? '...' : pushEnabled ? (isSpanish ? 'Activas' : 'Ativas') : (isSpanish ? 'Activar' : 'Ativar')}
              </button>
            </div>
          )}
        </div>
      )}

      {/* TASK-0358 (pedido direto, print anotado): "Empresa ativa"/"Sair"
          saem daqui — o seletor de empresa vira um ícone circular no
          cabeçalho (Header.tsx), mesmo espírito do seletor de conta do
          Claude Code, com "Sair" ao lado como ícone próprio. */}
    </>
  );

  return (
    // flex flex-col min-h-0 — achado real, 29/08/2026: sem isso, este div
    // (pai direto do .atendimento-chat-shell) tinha altura `auto`
    // (conteúdo), então `h-full`/`flex-1` no chat-shell não tinha nada de
    // concreto pra herdar e caía de volta pro `min-h-[560px]` — a causa
    // raiz real por trás de TODAS as tentativas anteriores (TASK-0150/
    // 0153/0155/0157/0158) de acertar a altura no mobile. Com este div
    // sendo flex-col, o chat-shell (último filho, `flex-1 min-h-0`) passa
    // a ocupar de verdade o espaço que sobra depois da barra de controles
    // acima dele.
    //
    // TASK-0225 (achado real, 03/09/2026): este `max-w-7xl mx-auto` era um
    // teto de largura RESQUÍCIO que a TASK-0222 ("Atendimento borda a
    // borda em desktop") não pegou — ela só zerou o padding/max-width do
    // `.app-main` por fora e a borda/cantos do `.atendimento-chat-shell`,
    // mas este wrapper interno continuava capando a área de conversa em
    // 1280px e centralizando com `mx-auto`. Resultado real reportado pelo
    // dono do produto: em monitor mais largo que isso, o FUNDO da página
    // ia até a borda (TASK-0222 funcionando), mas a conversa em si ficava
    // presa numa "janelinha" de 1280px flutuando no meio de um vão vazio
    // — "a caixa está muito estreita ... e a janela muito pequena".
    // Removido — a área de conversa agora estica de verdade até onde o
    // `.app-main` já permite.
    //
    // TASK-0338 (achado real, 08/09/2026, 2 prints do dono do produto):
    // a causa raiz real por trás da "faixa vazia"/nav flutuando no meio da
    // tela ao abrir Agenda/Ferramentas no mobile — que as TASK-0328/0336/
    // 0337 tentaram resolver só ajustando a ALTURA reservada pro nav —
    // nunca foi a altura, e sim `animate-page-enter` (index.css) aplicado
    // NESTE div, que é o ancestral direto da gaveta de Ferramentas e do
    // `UpcomingEventsPanel` (Agenda), ambos `fixed inset-x-0 top-0 bottom-
    // [...]`. `animate-page-enter` usa `animation: ... both`, e o fill-mode
    // `both` mantém pra sempre o `transform: translateY(0)` do frame final
    // — mesmo um transform "idêntico" (0px) faz este div virar o
    // containing block dos seus descendentes `position: fixed` (regra do
    // spec CSS), em vez do viewport real. Por isso os dois overlays nunca
    // se alinhavam de verdade com a tela/nav inferior, e nenhum ajuste de
    // `dvh`/`visualViewport`/altura medida no elemento nav resolvia — o
    // problema nem chegava a olhar pro viewport verdadeiro. Removida a
    // classe (a entrada suave da lista de conversas não valia o bug).
    <div className="atendimento-conversations space-y-4 flex flex-col flex-1 min-h-0">
      {/* TASK-0225 (pedido direto, 03/09/2026): a barra de ferramentas
          exclusiva de desktop (Pendências/Agenda/Ferramentas, `hidden
          lg:block`, histórico completo nas TASK-0212/0213/0221) foi
          removida — o dono do produto apontou que "Ferramentas" só tinha
          UM item de verdade (o toggle de notificação push) e pediu pra
          excluir a barra inteira. As 3 ações migraram:
          - Pendências (escalonamento) → ícone com badge no `Header.tsx`,
            ao lado do seletor de idioma (sempre visível, qualquer aba,
            não depende de conversa aberta).
          - Agenda (atalho rápido pra ver/conectar Google Calendar) → sem
            substituto próprio; "unificar as agendas" — a aba "Agenda"
            completa que já existe no menu superior do Header cobre a
            necessidade.
          - Ferramentas (toggle "Ativar notificações", `handleTogglePush`)
            → item novo dentro do menu ⋮ do cabeçalho da conversa aberta
            (ver `isHeaderMenuOpen` mais abaixo).
          Mobile/tablet não muda em nada — a `.atendimento-bottom-nav`
          mantém seus próprios ícones de Pendências/Agenda/Ferramentas
          (com a gaveta que reaproveita `toolbarSettingsBody`), intocados. */}

      {/* Error Alert */}
      {errorMsg && (
        <div className="p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs flex items-center justify-between gap-3">
          <div className="flex items-start space-x-2">
            <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">{t('chatAiWarningLabel')}</span>
              <span>{errorMsg}</span>
            </div>
          </div>
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              onClick={() => {
                if (errorRetryAction) {
                  errorRetryAction();
                } else if (selectedLead) {
                  handleAnalyzeConversation(selectedLead);
                }
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-bold text-[11px] flex items-center gap-1 transition-all cursor-pointer"
            >
              <RefreshCw className="w-3 h-3" />
              <span>{t('chatRetryButton')}</span>
            </button>
            <button
              onClick={() => { setErrorMsg(null); setErrorRetryAction(undefined); }}
              className="p-1.5 rounded-lg text-amber-400 hover:text-amber-200 hover:bg-amber-500/10 transition-all cursor-pointer"
              title={t('chatDismissWarningTitle')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Geo Restriction Alert (erro 130497 — negócio ainda não verificado pela Meta) */}
      {(selectedLead as any)?.geoRestriction && (
        <div className="p-3.5 rounded-xl bg-red-500/10 border border-red-500/30 text-red-300 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-red-400 flex-shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Bloqueio geográfico da Meta ({(selectedLead as any).geoRestriction.country}): </span>
            <span>
              O envio pra esse número falhou porque o negócio ainda não completou a Verificação de Negócio na Meta.
              Detectado em {new Date((selectedLead as any).geoRestriction.detectedAt).toLocaleString('pt-BR')}.
            </span>
          </div>
        </div>
      )}

      {/* Issue #289 (18/08/2026) — horário reservado pela IA, mas ainda SEM
          evento real na agenda: o evento só é criado quando o comprovante é
          aprovado. Só informativo (nada pra decidir ainda — o card de
          escalonamento só aparece quando um comprovante chega de verdade). */}
      {paymentAppointment?.paymentStatus === 'awaiting_payment' && (
        <div className="p-3.5 rounded-xl bg-sky-500/10 border border-sky-500/30 text-sky-200 text-xs flex items-start gap-2">
          <AlertCircle className="w-4 h-4 text-sky-400 flex-shrink-0 mt-0.5" />
          <span>
            <span className="font-bold">Horário reservado, aguardando comprovante: </span>
            {paymentAppointment.summary} em {new Date(paymentAppointment.startIso).toLocaleString('pt-BR')}.
            {paymentAppointment.heldUntil && ` Reserva expira às ${new Date(paymentAppointment.heldUntil).toLocaleString('pt-BR')} se o comprovante não chegar — o evento real na agenda só é criado depois de aprovado.`}
          </span>
        </div>
      )}

      {/* Confirmação de pagamento (issue #82, item 3) — comprovante chegou,
          precisa de uma pessoa real pra confirmar ou rejeitar antes do
          agente poder informar o turno como fechado pro cliente.
          Ação em si mora só no card de escalonamento (kind: 'payment_proof')
          desde a unificação — aqui é só o aviso, com atalho pra decidir. */}
      {paymentAppointment?.paymentStatus === 'pending_verification' && (
        <div className="atendimento-payment-verification p-3.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-xs flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-start space-x-2">
            <AlertCircle className="w-4 h-4 text-amber-400 flex-shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Comprovante de pagamento aguardando verificação: </span>
              <span>
                {paymentAppointment.summary} em {new Date(paymentAppointment.startIso).toLocaleString('pt-BR')}.
              </span>
              {/* Dica da IA a partir da imagem do comprovante — nunca confirma
                  sozinha, só ajuda a decidir mais rápido (resposta a uma
                  pergunta real do dono do produto: hoje o sistema não olhava
                  o conteúdo da foto, só o contexto). */}
              {paymentAppointment.paymentReceiptHint && (
                <p className="atendimento-payment-verification__hint text-amber-300/80 mt-1 flex items-start gap-1">
                  <Sparkles className="w-3 h-3 mt-0.5 flex-shrink-0" />
                  <span>IA: "{paymentAppointment.paymentReceiptHint}"</span>
                </p>
              )}
            </div>
          </div>
          {onGoToEscalations && (
            <button
              onClick={onGoToEscalations}
              className="atendimento-payment-verification__action px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-bold text-[11px] flex items-center gap-1 transition-all cursor-pointer flex-shrink-0"
            >
              <AlertTriangle className="w-3 h-3" />
              <span>Confirmar/rejeitar em Escalonamentos</span>
            </button>
          )}
        </div>
      )}

      {manualAppointmentSuccess && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          Agendamento cadastrado! Já entra no lembrete automático da véspera.
        </div>
      )}
      {statusSuccess && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 text-xs flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 flex-shrink-0" />
          Status postado!
        </div>
      )}

      {/* Main WhatsApp Web Application Frame — altura fixa em todo breakpoint
          (igual ao WhatsApp Web/Desktop real: a página não cresce, cada
          coluna rola por conta própria). Achado real em produção: a correção
          anterior só trocava qual coluna fica visível no mobile
          (mobileThreadOpen), mas o frame continuava só com min-h — sem altura
          MÁXIMA, a coluna visível cresce livremente com o conteúdo (todos os
          leads ou todas as mensagens) em vez de rolar por dentro, e o campo
          de digitar mensagem (fixo no fim da coluna) acaba empurrado pra
          baixo de tudo, exigindo rolar a página inteira até ele.
          No mobile a altura vem de `flex-1 min-h-0` — este div é o último
          filho do `.atendimento-conversations` pai (agora `flex flex-col`),
          que por sua vez é filho de `.atendimento-workspace__content`
          (`flex:1` dentro de `.atendimento-workspace`, `height:100%` dentro
          do wrapper com altura real calculada em App.tsx). Depois de QUATRO
          rodadas tentando acertar isso com valores fixos de `dvh`/`%`
          chutados (TASK-0150/0153/0157/0158, cada um sobrando ou faltando
          espaço em telas reais diferentes — a raiz real só foi encontrada
          na TASK-0159: o `.atendimento-conversations` pai não tinha altura
          nem era flex, então nenhum valor de altura no chat-shell tinha o
          que herdar, incluindo o `h-full` da TASK-0158), essa cadeia de
          flexbox elimina o chute de vez: o frame sempre ocupa exatamente o
          que sobrar do chrome visível, sem precisar saber de antemão quanto
          esse chrome mede.

          TASK-0212 (pedido direto, 01/09/2026, achado real): o cálculo fixo
          de `lg` (`lg:h-[calc(100dvh-154px)]`) NÃO "já funcionava" como o
          comentário acima dizia — 154px foi chutado uma vez (commit
          `de470b5`, 23/08) e nunca soube que a shell é IRMÃ de outro
          conteúdo (a caixa de ferramentas logo acima, ~60-70px) dentro do
          MESMO fluxo de documento, nem que o `.app-main` tem padding
          próprio (`lg:p-8` = 32px de cada lado) fora do que "154px" cobria.
          Resultado: a soma de tudo (Header + padding + caixa de ferramentas
          + a própria altura fixa da shell) ultrapassava `100dvh`, gerando
          uma barra de rolagem no documento inteiro — pedido direto pra
          eliminar ("otimizar pra ficar em apenas uma página", comparando
          com o WhatsApp Web, que não rola a página, só painéis internos).
          Trocado `lg:flex-none lg:h-[calc(100dvh-154px)]` por `lg:flex-1
          lg:min-h-0` — a shell agora divide o espaço de verdade com a caixa
          de ferramentas via flexbox (mesma técnica já usada no mobile logo
          acima, só que agora também em `lg`), sem depender de nenhuma
          constante chutada. Precisa de `App.tsx` também não escapar mais
          pra `lg:block lg:h-auto` no wrapper do Atendimento — ver lá.

          TASK-0221 (pedido direto, 03/09/2026): a borda/cantos
          arredondados/sombra que só existiam a partir de `lg`
          (`lg:border lg:rounded-2xl lg:shadow-lg`) davam à shell a cara de
          "cartão flutuante" no meio da tela — exatamente o que o dono do
          produto pediu pra tirar, comparando com o WhatsApp Web (edge to
          edge em qualquer largura). Removidas — a shell fica sempre
          `border-0 rounded-none shadow-none`, igual ao mobile, agora
          também em desktop. */}
      <div className={`atendimento-chat-shell relative border-0 rounded-none shadow-none overflow-hidden grid grid-cols-1 lg:grid-cols-12 flex-1 ${modernMobile ? 'min-h-0 bg-[#0b1425]' : 'bg-[#111b21] min-h-[560px] lg:min-h-0'}`}
        data-mobile-pilot={modernMobile ? 'true' : undefined} data-composer-keyboard={modernKeyboardOpen ? 'open' : undefined}>

        {/* ========================================== */}
        {/* COLUMN 1: Fila de conversas — 3/12 quando o painel auxiliar está fechado */}
        {/* ========================================== */}
        <div className={`atendimento-queue border-r border-slate-800/35 ${modernMobile ? 'bg-[#0b1425]' : 'bg-[#111b21]'} ${mobileThreadOpen ? 'hidden' : 'flex'} lg:flex flex-col min-h-0 ${
          showRightPanel ? 'lg:col-span-3' : 'lg:col-span-3'
        }`}>
          
          {/* Achado real testando com o Lucas em produção ("muita redundância
              nesta tela"): esse header decorativo repetia o título
              "Atendimento WhatsApp" que já aparece na barra de controles
              logo acima (ícone+nome+empresa), e o ícone "Nova conversa"
              chamava exatamente o mesmo setShowAddLead(true) do botão
              "Novo Lead" também já presente ali — dois caminhos pro mesmo
              lugar, um deles sem rótulo nenhum. "Status" e "Menu" também
              nunca tiveram onClick (violava a própria regra do checklist
              de nunca deixar um ícone parecer clicável sem função real).
              Removido o bloco inteiro — o contexto já está estabelecido
              pela aba ativa + barra de controles, sem perda de informação. */}

          {/* Status do agente (Ativo/Restrito/Pausado) — visível só no
              desktop (`hidden lg:flex`, pedido direto 04/09/2026, com print
              comparando com a gaveta "Ferramentas" do WhatsApp real): no
              mobile essa faixa fixa ocupava espaço permanente no topo da
              lista de conversas; o mesmo controle mudou pra dentro da
              gaveta de Ferramentas (ver `toolbarSettingsBody`), que só
              aparece quando o operador realmente precisa mexer no status.
              Desktop não tem gaveta de Ferramentas (removida na TASK-0225),
              então mantém a faixa fixa aqui, sem mudança.

              Achado real (bug reportado, 09/09/2026): esta faixa renderizava
              incondicionalmente pra QUALQUER role, mesmo `operator`/`manager`
              — o backend já bloqueia `POST /api/agent-status` com
              `requireRole('admin')` (`server/routes/conversations.ts`), mas o
              frontend fazia uma atualização OTIMISTA (mudava o pill na hora)
              e só revertia depois que o servidor rejeitava — dava a
              impressão enganosa de que um operador conseguiu mudar o status.
              Corrigido gatando a faixa inteira por `canManageAgent` (mesmo
              gate — admin/saas_admin — já usado pro tile "Agente & catálogo"
              logo abaixo), tanto aqui (desktop) quanto na gaveta mobile
              (`toolbarSettingsBody`). */}
          {canManageAgent && (
          <div className="hidden lg:flex items-center justify-between gap-2 p-2 bg-[#111b21] border-b border-slate-800/30">
            <span className="pl-1 text-[10px] font-bold uppercase tracking-wide text-slate-500">{t('chatAgentStatusSectionLabel')}</span>
            <div className="flex items-center gap-1.5 flex-shrink-0">
              {/* Modo "somente anúncios" + Gatilhos — achado real, 29/08/2026
                  (pedido do dono do produto com print): esses dois botões
                  viviam na barra de Ferramentas/Controles, ocupando espaço
                  de sobra numa fileira só de texto. Viraram ícones aqui, na
                  mesma faixa fina de "Status do agente" — mesma família de
                  configuração ("o agente responde a quem?"), sem precisar
                  abrir um painel à parte pra alternar. */}
              <button
                type="button"
                onClick={handleToggleAdsOnly}
                title={
                  adsOnly
                    ? t('chatAdsOnlyActiveTitle')
                    : t('chatAdsOnlyInactiveTitle')
                }
                className={`rounded-lg p-1.5 transition-all cursor-pointer ${
                  adsOnly ? 'bg-[var(--action)] text-[var(--action-contrast)]' : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                <Filter className="h-3.5 w-3.5" />
              </button>
              {adsOnly && (
                <button
                  type="button"
                  onClick={openAdTriggersModal}
                  title={`${t('chatAdTriggersConfigTitle')}${adTriggerMessages.length > 0 ? ` (${adTriggerMessages.length})` : ''}`}
                  className="rounded-lg p-1.5 text-slate-400 transition-all hover:bg-slate-800 hover:text-white cursor-pointer"
                >
                  <Settings className="h-3.5 w-3.5" />
                </button>
              )}
              {/* TASK-0411/TASK-0412 (pedido direto do dono do produto):
                  modo "somente leads", mesma família de ícone da linha
                  acima — ao lado do de "Anúncios", ambos decidindo "o
                  agente responde a quem?". */}
              <button
                type="button"
                onClick={handleToggleLeadsOnly}
                title={
                  leadsOnly
                    ? t('chatLeadsOnlyActiveTitleShort')
                    : t('chatLeadsOnlyInactiveTitleShort')
                }
                className={`rounded-lg p-1.5 transition-all cursor-pointer ${
                  leadsOnly ? 'bg-[var(--action)] text-[var(--action-contrast)]' : 'text-slate-400 hover:text-white hover:bg-slate-800'
                }`}
              >
                <UserCheck className="h-3.5 w-3.5" />
              </button>
              {/* Achado real em produção (15/08/2026): enquanto agentStatus
                  ainda é null (GET inicial não confirmou nada) ou falhou de
                  vez, nenhum pill acende — antes disso "Ativo" ficava
                  destacado por padrão mesmo com o backend em outro estado,
                  passando confiança falsa pro operador de que a IA estava
                  respondendo. */}
              <div className="flex items-center gap-0.5 bg-slate-950/55 p-0.5 rounded-lg flex-shrink-0">
                {(['active', 'restricted', 'paused'] as const).map((status) => (
                  <button
                    key={status}
                    onClick={() => handleChangeAgentStatus(status)}
                    title={
                      agentStatus === null
                        ? t('chatAgentStatusConfirming')
                        : status === 'active' ? t('chatAgentStatusActiveTitle') :
                          status === 'restricted' ? t('chatAgentStatusRestrictedTitle') :
                          t('chatAgentStatusPausedTitle')
                    }
                    className={`px-2 py-1 rounded-lg text-[11px] font-semibold capitalize transition-all cursor-pointer ${
                      agentStatus === status
                        ? status === 'paused' ? 'bg-red-500/20 text-red-300' : status === 'restricted' ? 'bg-amber-500/20 text-amber-300' : 'bg-emerald-500/20 text-emerald-300'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {status === 'active' ? t('active') : status === 'restricted' ? t('restricted') : t('paused')}
                  </button>
                ))}
                {agentStatusLoadFailed && (
                  <button
                    type="button"
                    onClick={loadAgentStatus}
                    title={t('chatAgentStatusRetryTitle')}
                    className="ml-0.5 inline-flex items-center gap-1 rounded-lg border-l border-amber-500/30 px-1.5 py-1 text-[10px] font-semibold text-amber-300 transition-colors hover:bg-amber-500/10"
                  >
                    <AlertCircle className="h-3 w-3" />
                    <span>{t('chatAgentStatusErrorLabel')}</span>
                    <span className="sr-only">{t('chatAgentStatusUncertainSr')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>
          )}

          {/* TASK-0354 (pedido direto, "eu pedi pra recriar a página de
              ferramentas, não mandar ela como janela"): a versão anterior
              (TASK-0349) já tinha altura cheia, mas continuava sendo um
              `<div>` `fixed`/`z-50`/animado por CIMA da fila de conversas —
              ainda uma "janela" flutuante, só que maior, não uma página de
              verdade. Busca/filtros/lista agora ficam num wrapper próprio,
              escondido (`hidden`, sem desmontar — preserva o texto já
              digitado na busca) quando Ferramentas está aberta no mobile;
              o conteúdo de Ferramentas (mais abaixo, antes da barra
              inferior) ocupa o MESMO espaço dentro da MESMA `.atendimento-queue`,
              em vez de um overlay à parte — a barra inferior nunca muda de
              lugar/comportamento, porque nunca deixa de ser a mesma árvore
              de componente. */}
          {modernMobile && <nav aria-label={isSpanish ? 'Vista de atención' : 'Visão do atendimento'} className="grid shrink-0 grid-cols-2 gap-1 border-b border-slate-700/80 bg-[#0b1425] p-1.5">
            {[{ today: false, label: isSpanish ? 'Conversaciones' : 'Conversas' }, { today: true, label: isSpanish ? 'Hoy' : 'Hoje' }].map(view => <button
              key={view.label} type="button" aria-pressed={showingToday === view.today && !isToolbarSettingsOpen}
              onClick={() => { setIsToolbarSettingsOpen(false); setIsUpcomingEventsPanelOpen(false); setAtendimentoTodayOpen(view.today); }}
              className={`min-h-11 rounded-md px-2 text-sm font-semibold ${showingToday === view.today && !isToolbarSettingsOpen ? 'bg-[#16263d] text-emerald-200' : 'text-slate-200'}`}>{view.label}</button>)}
          </nav>}
          {atendimentoTodayEnabled && !showingToday && !modernMobile && (
            <button type="button" onClick={() => {
              setIsToolbarSettingsOpen(false); setIsUpcomingEventsPanelOpen(false);
              setAtendimentoTodayOpen(true);
            }} className="flex items-center gap-2 border-b border-slate-800/60 px-3 py-2 text-left text-xs font-bold text-emerald-300 hover:bg-slate-800/50">
              <Clock className="h-3.5 w-3.5" />
              {isSpanish ? 'Hoy' : 'Hoje'}
            </button>
          )}
          {showingToday && <AtendimentoToday isSpanish={isSpanish} mobileRefresh={modernMobile}
            preserveQueuePosition={preservePreviewQueue} queueVisible={!mobileThreadOpen}
            onToggleMobilePreview={canPreviewOnThisSession && mobileCandidate ? () =>
              setPreviewTenantId(current => current === activeTenant.id ? null : activeTenant.id) : undefined}
            onClose={() => setAtendimentoTodayOpen(false)}
            onOpenConversation={onOpenTodayConversation ? (phone, anchor) => {
              setTodayThreadAnchor(anchor ? { ...anchor, tenantId: activeTenant.id } : null);
              if (!preservePreviewQueue) setAtendimentoTodayOpen(false);
              onOpenTodayConversation(phone);
            } : undefined}
            onGoToAgenda={onGoToAgenda ? () => { setAtendimentoTodayOpen(false); onGoToAgenda(); } : undefined}
            onGoToCrm={onGoToCrm ? () => { setAtendimentoTodayOpen(false); onGoToCrm(); } : undefined}
          />}
          <div className={`flex-1 min-h-0 flex-col ${showingToday ? 'hidden' : isToolbarSettingsOpen ? 'hidden lg:flex' : 'flex'}`}>
          {/* WhatsApp Web Search Bar — escala aumentada (pedido real,
              01/09/2026, print comparando lado a lado com o WhatsApp
              Business real): texto e altura ficavam bem menores que o
              campo de busca do app real, mesma proporção do ajuste já
              feito na caixa de digitação da conversa aberta (TASK-0164). */}
          <div className="atendimento-search p-2 bg-[#111b21] border-b border-slate-800/30">
            <div className="relative flex items-center min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
              <input
                type="text"
                placeholder={t('searchConversation')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="atendimento-search-input w-full pl-9 pr-7 py-2.5 bg-[#202c33] text-sm text-[#e9edef] placeholder-slate-400 rounded-full focus:outline-none"
              />
              {searchQuery && (
                <button
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 text-slate-400 hover:text-white text-xs"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* WhatsApp Web Filter Tabs — "Quentes"/"Internacional" removidos
                (pedido direto, "eu acho que não funciona"): dependiam de
                lead.fullAnalysis, só preenchido depois de rodar a análise IA
                manual naquele lead específico — como a análise automática
                está desligada por padrão (ver isToolbarSettingsOpen), quase
                nenhum lead tem esse campo populado no dia a dia, então os
                dois filtros davam lista vazia quase sempre. "Tudo"/"Não
                lidos" não dependem de análise nenhuma, continuam confiáveis.
                "Esperando você" removido (pedido direto, 28/08/2026: "eu não
                sei qual a finalidade dele"). */}
            <div className="atendimento-filters flex items-center gap-2 mt-2.5 overflow-x-auto pb-1 scrollbar-none text-xs">
              <button
                onClick={() => setActiveTabFilter('all')}
                className={`atendimento-filter px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                  activeTabFilter === 'all'
                    ? 'is-active bg-emerald-500 text-slate-950 font-bold'
                    : 'bg-[#202c33] text-slate-300 hover:bg-slate-700'
                }`}
              >
                {t('all')}{fullActiveListLoaded ? ' (' + listLeads.length + ')' : ''}
              </button>
              {/* TASK-0356 (clone visual do WhatsApp, pedido direto): no
                  mobile este chip some daqui e vira uma opção dentro do
                  ícone de filtro (Filter) logo abaixo, junto com "Dentro/
                  Fora das 24h" — o print de referência só mostra "Todas"
                  como pill fixa na lista, o resto fica atrás de um ícone.
                  Desktop mantém o chip direto, sem mudança. */}
              <button
                onClick={() => setActiveTabFilter('unread')}
                className={`hidden lg:inline-block atendimento-filter px-3 py-1.5 rounded-full text-xs font-semibold transition-all whitespace-nowrap cursor-pointer ${
                  activeTabFilter === 'unread'
                    ? 'is-active bg-emerald-500 text-slate-950 font-bold'
                    : 'bg-[#202c33] text-slate-300 hover:bg-slate-700'
                }`}
              >
                {t('unread')}{unreadLeadsCount !== null ? ' (' + unreadLeadsCount + ')' : ''}
              </button>
              {/* Pedido direto (04/09/2026): filtro de janela de 24h vira
                  ícone + lista de opções (ao lado do ícone de Status), em
                  vez de pill fixa — segue o mesmo rebaixamento visual já
                  decidido na TASK-0279 (não competir com o que precisa de
                  atenção agora), mas junto adiciona "Dentro das 24h", que
                  antes não existia como filtro (só "Fora das 24h"). Mesmo
                  estado activeTabFilter de sempre, mutuamente exclusivo com
                  Tudo/Não lidos; clicar na opção já ativa desliga o filtro. */}
              <div className="relative flex-shrink-0">
                <button
                  ref={windowFilterBtnRef}
                  type="button"
                  onClick={() => {
                    if (!isWindowFilterMenuOpen) {
                      const rect = windowFilterBtnRef.current?.getBoundingClientRect();
                      if (rect) setWindowFilterMenuPos({ top: rect.bottom + 6, left: rect.left });
                    }
                    setIsWindowFilterMenuOpen((v) => !v);
                  }}
                  title={t('chatFilterConversationsTitle')}
                  className={`atendimento-filter atendimento-label-filter-trigger flex-shrink-0 p-1.5 rounded-full transition-all cursor-pointer ${
                    activeTabFilter === 'window_open' || activeTabFilter === 'window_closed' || activeTabFilter === 'unread'
                      ? 'is-active bg-emerald-500 text-slate-950'
                      : 'bg-[#202c33] text-slate-300 hover:bg-slate-700 hover:text-white'
                  }`}
                >
                  <Filter className="w-3.5 h-3.5" />
                </button>
                {isWindowFilterMenuOpen && windowFilterMenuPos && (
                  <>
                    <div className="fixed inset-0 z-40" onClick={() => setIsWindowFilterMenuOpen(false)} />
                    {/* `position: fixed` (não `absolute`) de propósito: esta
                        fileira de pills precisa de `overflow-x-auto` pra
                        rolar horizontalmente, e o CSS de overflow força
                        overflow-y pro mesmo valor sempre que só um eixo é
                        'visible' — um popover `absolute` ancorado aqui dentro
                        ficava cortado verticalmente pelo próprio container
                        (achado real, 05/09/2026: o filtro "abria" no estado
                        mas nada aparecia na tela, "não abre nada"). */}
                    <div
                      style={{ top: windowFilterMenuPos.top, left: windowFilterMenuPos.left }}
                      className="fixed z-50 w-60 bg-[#233138] border border-slate-700 rounded-xl shadow-2xl overflow-hidden text-xs origin-top-left animate-pop-in"
                    >
                      {/* TASK-0356: opção "Não lidas" só precisa existir aqui
                          no mobile (o chip dedicado continua no desktop,
                          `hidden lg:inline-block` acima) — deixada visível
                          nos dois breakpoints porque é um caminho extra, não
                          exclusivo, sem custo de manter em ambos. */}
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTabFilter((prev) => (prev === 'unread' ? 'all' : 'unread'));
                          setIsWindowFilterMenuOpen(false);
                        }}
                        title={t('chatUnreadFilterTitle')}
                        className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 hover:bg-slate-700/60 transition-colors cursor-pointer border-b border-slate-700/60 ${
                          activeTabFilter === 'unread' ? 'text-emerald-400 font-semibold' : 'text-slate-200'
                        }`}
                      >
                        <span>{t('unread')}</span>
                        {unreadLeadsCount !== null && <span>{unreadLeadsCount}</span>}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTabFilter((prev) => (prev === 'window_open' ? 'all' : 'window_open'));
                          setIsWindowFilterMenuOpen(false);
                        }}
                        title={t('chatWindowOpenFilterTitle')}
                        className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 hover:bg-slate-700/60 transition-colors cursor-pointer ${
                          activeTabFilter === 'window_open' ? 'text-emerald-400 font-semibold' : 'text-slate-200'
                        }`}
                      >
                        <span>{t('chatWindowOpenLabel')}</span>
                        {windowOpenLeadsCount !== null && <span>{windowOpenLeadsCount}</span>}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTabFilter((prev) => (prev === 'window_closed' ? 'all' : 'window_closed'));
                          setIsWindowFilterMenuOpen(false);
                        }}
                        title={t('chatWindowClosedFilterTitle')}
                        className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 hover:bg-slate-700/60 transition-colors cursor-pointer ${
                          activeTabFilter === 'window_closed' ? 'text-slate-100 font-semibold' : 'text-slate-400'
                        }`}
                      >
                        <span>{t('chatWindowClosedLabel')}</span>
                        {windowClosedLeadsCount !== null && <span>{windowClosedLeadsCount}</span>}
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Status — só aparece pra números conectados via Evolution API
                  (QR Code); na Meta Cloud API oficial nunca funciona, então
                  nem mostra o ícone desabilitado (pedido direto, 18/08/2026:
                  ícone inútil/confuso pra quem tá na Meta). O botão de "Ver
                  Arquivadas" separado foi removido no mesmo pedido — ficou
                  redundante depois que a seção "Arquivadas" passou a
                  aparecer fixa no topo da própria lista quando há alguma
                  conversa arquivada (ver abaixo). */}
              {statusAvailable && (
                <button
                  type="button"
                  onClick={() => setIsStatusModalOpen(true)}
                  title={t('chatPostStatusTitle')}
                  className="flex-shrink-0 p-1.5 rounded-full bg-[#202c33] text-slate-300 hover:bg-slate-700 hover:text-white transition-all cursor-pointer"
                >
                  <CircleDashed className="w-3.5 h-3.5" />
                </button>
              )}

              {/* Trocado de <select> nativo pra botão + popover com o mesmo
                  tema do resto do painel (pedido direto, 05/09/2026, print
                  mostrando o picker nativo do Android sem nenhum estilo do
                  app): um <select> sempre renderiza como picker do sistema
                  operacional no mobile, impossível de estilizar. Mesmo
                  padrão do filtro de 24h logo acima, inclusive o popover em
                  `position: fixed` (mesmo motivo: evitar o corte vertical
                  pelo `overflow-x-auto` desta fileira). */}
              {tenantLabelSuggestions.length > 0 && (
                <div className="relative flex-shrink-0">
                  <button
                    ref={labelFilterBtnRef}
                    type="button"
                    onClick={() => {
                      if (!isLabelFilterMenuOpen) {
                        const rect = labelFilterBtnRef.current?.getBoundingClientRect();
                        if (rect) setLabelFilterMenuPos({ top: rect.bottom + 6, left: rect.left });
                      }
                      setIsLabelFilterMenuOpen((v) => !v);
                    }}
                    title={t('chatFilterByLabelTitle')}
                    className={`atendimento-filter atendimento-label-filter-trigger px-2 py-1 rounded-full text-[11px] font-medium border cursor-pointer whitespace-nowrap max-w-[9.5rem] truncate ${
                      labelFilter
                        ? 'is-active bg-emerald-500 text-slate-950 border-emerald-500 font-semibold'
                        : 'bg-[#202c33] text-slate-300 border-slate-700'
                    }`}
                  >
                    🏷️ {labelFilter || t('chatAllLabelsOption')}
                  </button>
                  {isLabelFilterMenuOpen && labelFilterMenuPos && (
                    <>
                      <div className="fixed inset-0 z-40" onClick={() => setIsLabelFilterMenuOpen(false)} />
                      <div
                        style={{ top: labelFilterMenuPos.top, left: labelFilterMenuPos.left }}
                        className="no-scrollbar fixed z-50 w-52 max-h-[60vh] overflow-y-auto bg-[#233138] border border-slate-700 rounded-xl shadow-2xl text-xs origin-top-left animate-pop-in"
                      >
                        <button
                          type="button"
                          onClick={() => { setLabelFilter(null); setIsLabelFilterMenuOpen(false); }}
                          className={`w-full flex items-center px-3 py-2 hover:bg-slate-700/60 transition-colors cursor-pointer ${
                            !labelFilter ? 'text-emerald-400 font-semibold' : 'text-slate-200'
                          }`}
                        >
                          🏷️ {t('chatAllLabelsOption')}
                        </button>
                        {tenantLabelSuggestions.map((l) => (
                          <button
                            key={l}
                            type="button"
                            onClick={() => { setLabelFilter(l); setIsLabelFilterMenuOpen(false); }}
                            className={`w-full flex items-center px-3 py-2 hover:bg-slate-700/60 transition-colors cursor-pointer truncate ${
                              labelFilter === l ? 'text-emerald-400 font-semibold' : 'text-slate-200'
                            }`}
                          >
                            {l}
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* WhatsApp Web Chat List */}
          <div
            className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-800/40 scrollbar-thin"
            ref={conversationListRef}
            onScroll={handleConversationListScroll}
          >
            {/* Seção "Arquivadas" — colapsável, fixa no topo da lista, igual ao WhatsApp Web real */}
            {(
              <div className="border-b border-slate-800/40">
                <button
                  onClick={() => setShowArchived((v) => !v)}
                  className="w-full flex items-center justify-between px-3 py-2.5 text-slate-300 hover:bg-[#202c33] transition-colors cursor-pointer"
                >
                  <span className="flex items-center gap-2 text-xs font-medium">
                    <Archive className="w-3.5 h-3.5 text-slate-400" />
                    {isSpanish ? 'Archivadas' : 'Arquivadas'}
                  </span>
                  {showArchived ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                {showArchived && (
                  <div className="divide-y divide-slate-800/40">
                    {archivedLeadRows}
                    {archivedListPage.nextOffset !== null && (
                      <button type="button" disabled={archivedListLoading}
                        onClick={() => void fetchListPageRef.current?.('archived', archivedListPage.nextOffset ?? 0)}
                        className="w-full py-2 text-xs text-emerald-300 disabled:opacity-50">
                        {isSpanish ? 'Ver más archivadas' : 'Ver mais arquivadas'}
                      </button>
                    )}
                    {archivedListPage.loaded && archivedLeadRows.length === 0 && (
                      <p className="p-3 text-center text-xs text-slate-400">{isSpanish ? 'Sin conversaciones archivadas' : 'Sem conversas arquivadas'}</p>
                    )}
                  </div>
                )}
              </div>
            )}

            {filteredLeads.length > 0 ? (
              // Achado real, pedido direto: os 3 grupos de espera (mais de
              // 30min / até 30min / aguardando cliente) escondiam mensagens
              // novas de conversas sem nenhuma pendência de resposta atrás
              // das que estavam "esperando" — uma conversa fixada mas sem
              // ninguém esperando ficava acima de uma não fixada com
              // mensagem muito mais recente. Lista única, na mesma ordem já
              // calculada em filteredLeads (fixadas primeiro, depois por
              // mensagem mais recente) — sem dividir por urgência de resposta.
              filteredLeadRows
            ) : (
              <div className="p-8 text-center text-xs text-slate-500">
                {t('selectConversation')}
              </div>
            )}
            {activeListPage.nextOffset !== null && (
              <button type="button" disabled={listLoading}
                onClick={() => void fetchListPageRef.current?.('active', activeListPage.nextOffset ?? 0)}
                className="w-full py-3 text-xs text-emerald-300 disabled:opacity-50">
                {isSpanish ? 'Ver más conversaciones' : 'Ver mais conversas'}
              </button>
            )}
          </div>
          </div>

          {/* TASK-0354 — conteúdo de Ferramentas no mobile, ocupando o
              mesmo espaço de busca/lista acima (escondida enquanto isto
              está aberto) dentro da MESMA `.atendimento-queue` — não é
              mais um overlay/"janela" à parte (ver TASK-0349, comentário
              acima). Sem X pra fechar: fechar é tocar noutro item da barra
              inferior (Conversas/Pendências/Agenda), que já limpa o estado
              — mesmo padrão da Agenda (`activeTab==='agenda'`), que também
              não tem botão de fechar próprio. */}
          {isToolbarSettingsOpen && (
            <div className="flex flex-1 min-h-0 flex-col lg:hidden">
              <div className="flex-shrink-0 px-3 py-2.5 border-b border-slate-800">
                <h3 className="text-sm font-bold text-white">{t('chatTools')}</h3>
              </div>
              <div className="flex-1 min-h-0 p-3 flex flex-col gap-2.5 overflow-y-auto" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
                {toolbarSettingsBody}
              </div>
            </div>
          )}

          {/* Barra inferior estilo WhatsApp (pedido direto, 28/08/2026, com
              print comparando lado a lado com o app real): Conversas,
              Pendências, Agenda e Ferramentas — substitui os antigos botões
              soltos "Pendências"/"Mais opções" da barra de controles (que
              seguem existindo, mas só no desktop). O slot "Atualizações" do
              WhatsApp real foi propositalmente deixado de fora (pedido
              direto: "não é funcional da forma em que está") — Agenda ocupa
              esse espaço em vez disso. Só no mobile: no desktop as mesmas
              ações já ficam na barra de controles/coluna 3, sem precisar
              duplicar aqui.

              Achado real, 29/08/2026 (pedido do dono do produto com print):
              "Ficha IA não precisa na página de lista de contatos, ela tem
              que ficar dentro da conversa" — removida desta barra (que só
              aparece na lista, nunca com uma conversa já aberta). O acesso
              de verdade continua existindo dentro da conversa, pelo ícone
              (i) no cabeçalho dela (ver mais abaixo, `setMobileAnalysisOpen`),
              que é o lugar que realmente faz sentido — a Ficha IA é sobre UM
              contato específico, não faz sentido abrir sem antes escolher
              qual. */}
          {/* TASK-0213 (achado real, 02/09/2026, print do dono do produto):
              esta barra continuava aparecendo em telas de desktop de verdade
              (≥1024px) junto com a caixa de ferramentas, exatamente a
              duplicação que a TASK-0212 devia ter eliminado. Causa raiz: a
              regra crua `.atendimento-bottom-nav { display: flex }` no
              index.css não está dentro de nenhum `@layer` — no Tailwind v4,
              CSS fora de `@layer` sempre vence sobre utilitários (que vivem
              dentro de `@layer utilities`), não importa a ordem no bundle
              nem a especificidade. `lg:hidden` sozinho nunca teve chance
              contra isso. Mesmo padrão de bug e mesma correção já usada na
              TASK-0159 pro `.atendimento-workspace__header` (`!important`
              via `lg:!hidden`).

              TASK-0216 (pedido direto, 02/09/2026, novo print): ícones
              22px->24px (w-6 h-6), acompanhando o bump de escala do CSS
              (`.atendimento-bottom-nav__item` no index.css) — ainda
              parecia pequena/desproporcional perto do resto da UI. */}
          <nav ref={bottomNavRef} className="atendimento-bottom-nav lg:!hidden" aria-label={t('chatNavAriaLabel')}>
            {/* TASK-0336 (achado real, print anotado): "Conversas" tinha
                "is-active" fixo no className — ficava destacado junto com
                "Ferramentas"/"Agenda" sempre que um desses overlays abria,
                em vez de só quando nenhum dos dois está aberto (mesma regra
                que já vale pros outros 3 itens desta barra). */}
            {!modernMobile && <button
              type="button"
              onClick={() => { setAtendimentoTodayOpen(false); setSearchQuery(''); setActiveTabFilter('all'); setIsToolbarSettingsOpen(false); setIsUpcomingEventsPanelOpen(false); }}
              className={`atendimento-bottom-nav__item${!showingToday && !isToolbarSettingsOpen && !isUpcomingEventsPanelOpen ? ' is-active' : ''}`}
            >
              <MessageCircle className="w-6 h-6" />
              <span>{t('conversations')}</span>
            </button>}
            <button
              type="button"
              onClick={onGoToEscalations}
              disabled={!onGoToEscalations}
              className="atendimento-bottom-nav__item"
            >
              <AlertTriangle className="w-6 h-6" />
              <span>{t('pending')}</span>
              {escalationsPendingCount > 0 && (
                <span className="atendimento-bottom-nav__badge">{escalationsPendingCount}</span>
              )}
            </button>
            {/* TASK-0343: navega direto pra página cheia (AgendaWorkspace,
                activeTab==='agenda'), mesma barra inferior de Pendências.
                TASK-0345 (pedido direto): quem não tem permissão pra aba
                Agenda (`onGoToAgenda` indisponível) não deve ver o ícone
                aqui em lugar nenhum — antes ele continuava aparecendo e
                caía num popup/fluxo de conectar o Google Calendar mesmo
                sem acesso. */}
            {onGoToAgenda && (
              <button
                type="button"
                onClick={onGoToAgenda}
                className="atendimento-bottom-nav__item"
              >
                <CalendarIcon className="w-6 h-6" />
                <span>{t('schedule')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => { setAtendimentoTodayOpen(false); setIsToolbarSettingsOpen((v) => { const next = !v; if (next) setIsUpcomingEventsPanelOpen(false); return next; }); }}
              className={`atendimento-bottom-nav__item${isToolbarSettingsOpen ? ' is-active' : ''}`}
            >
              <Settings className="w-6 h-6" />
              <span>{t('chatTools')}</span>
            </button>
          </nav>
        </div>

        {/* ========================================== */}
        {/* COLUMN 2: Conversa principal com rascunho revisável da IA */}
        {/* ========================================== */}
        <div className={`atendimento-thread ${mobileThreadOpen ? 'flex' : 'hidden'} lg:flex flex-col min-h-0 ${modernMobile ? 'bg-[#08111f]' : 'bg-[#0b141a]'} relative ${
          showRightPanel ? 'lg:col-span-6' : 'lg:col-span-9'
        }`}>
          {selectedLead ? (
            <>
              {/* WhatsApp Web Chat Header */}
              {/* TASK-0184: agora que o padding vertical do .app-main some no
                  mobile (ver index.css), com uma conversa aberta o <Header/>
                  global fica escondido (var(--atendimento-header-h) = 0px) e
                  este cabeçalho de conversa passa a ser o elemento mais alto
                  da tela, colado na borda — mesmo risco real já documentado
                  no Header.tsx (notch/Dynamic Island cobrindo o conteúdo em
                  PWA fullscreen). paddingTop: env(safe-area-inset-top)
                  resolve pra 0 fora desse contexto, sem efeito colateral. */}
              {/* TASK-0185: sem border-b aqui — a fileira de etiquetas logo
                  abaixo virou a mesma cor de fundo (ver comentário lá), então
                  as duas fileiras agora formam um cabeçalho único, sem a
                  emenda visível entre duas cores diferentes que existia
                  antes ("unifica a cor do cabeçalho", pedido direto,
                  01/09/2026). A borda que fechava esse cabeçalho desceu pro
                  final da fileira de etiquetas. */}
              <div className={`shrink-0 px-3 py-2.5 ${modernMobile ? 'bg-[#0f1c30]' : 'bg-[#202c33]'} flex items-center justify-between gap-2 z-10 shadow-none`} style={{ paddingTop: 'calc(0.625rem + env(safe-area-inset-top))' }}>
                {/* min-w-0 é o que deixa esta metade encolher/truncar de
                    verdade — sem isso, um nome de lead comprido (achado ao
                    vivo: nome tipo e-mail sem espaço nenhum pra quebrar,
                    "Sofiamaldonado694966@gmai...") empurrava os botões de
                    ação inteiros pra fora da tela no mobile, igual ao bug de
                    overflow que a linha de botões já teve (agora corrigido
                    do lado deles com flex-shrink-0 abaixo). */}
                <div className="flex items-center space-x-3 min-w-0 flex-1">
                  {/* Botão "voltar pra lista" — só no mobile (lg:hidden), onde
                      lista e conversa nunca ficam visíveis ao mesmo tempo. */}
                  <button
                    onClick={() => { setMobileThreadOpen(false); setMobileAnalysisOpen(false); }}
                    className="lg:hidden flex-shrink-0 p-1.5 -ml-1.5 hover:bg-[#2a3942] rounded-lg text-slate-300 transition-colors cursor-pointer"
                    title={t('chatBackToListTitle')}
                  >
                    {/* TASK-0187: 4->[18px], escala mais perto do WhatsApp
                        real (mesmo tamanho já usado na barra inferior). */}
                    <ArrowLeft className="w-[18px] h-[18px]" />
                  </button>
                  <div
                    className={`w-10 h-10 rounded-full flex items-center justify-center text-white font-bold text-xs ring-1 ring-emerald-500/40 flex-shrink-0 ${avatarColorClasses(selectedLead.name || selectedLead.phone)}`}
                  >
                    {getInitials(selectedLead.name || selectedLead.phone)}
                  </div>
                  {/* Telefone saiu daqui (pedido direto, 29/08/2026: "já
                      temos o Nome") — some do cabeçalho pra dar mais espaço
                      pro nome e pra fileira de etiquetas subir logo abaixo.
                      Continua visível no menu ⋮ (link "Abrir no WhatsApp") e
                      na lista de conversas pra quem precisar do número. */}
                  {/* TASK-0185 (pedido direto, 01/09/2026, comparação lado a
                      lado com o WhatsApp Business real): nome numa linha só
                      igual ao real (antes text-xs comprimido junto com o
                      status "online" na mesma linha) — escala mais perto do
                      app de verdade, hierarquia mais clara. */}
                  <div className="min-w-0">
                    {/* TASK-0259 (pedido direto): selo "ao vivo" removido —
                        indicava sessão de teste em tempo real, mas era mais
                        um badge poluindo o cabeçalho sem ação nenhuma
                        associada, e o usuário confirmou que não precisa. */}
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-[#e9edef] truncate">{selectedLead.name}</h3>
                    </div>
                    <p className="text-[11px] font-normal text-slate-400 flex items-center gap-1.5 min-w-0">
                      {/* TASK-0259 (pedido direto): telefone saiu daqui de
                          vez — fica só dentro da Ficha do Contato (Ficha
                          IA), que já recebe `selectedLead.phone` como prop.
                          Contador de mensagens continua, é útil no
                          cabeçalho e não é dado sensível. */}
                      <span className="truncate min-w-0">{interpolate(t('chatMessagesCount'), { count: selectedLead.messages?.length || 0 })}</span>
                      <AiReadinessBadge
                        readiness={visibleContactContext?.aiReadiness}
                        real={Boolean((selectedLead as any).isReal)}
                        spanish={isSpanish}
                      />
                      {/* TASK-0258 (pedido direto): quando a janela de 24h
                          está aberta e não há nenhuma ação pendente, a faixa
                          de status inteira (linha cheia, sempre visível)
                          virou este badge pequeno. Quando a janela FECHA (aí
                          sim há ação: reengajar/reabrir), o card cheio com
                          botão continua aparecendo igual a antes, na área do
                          composer mais abaixo. */}
                      {(() => {
                        const serviceWindow = visibleContactContext?.serviceWindow;
                        const { isWindowOpen, hoursRemaining } = getLiveServiceWindowStatus(serviceWindow);
                        if (!isWindowOpen) return null;
                        return (
                          <span
                            className="shrink-0 inline-flex items-center gap-1 text-[10px] font-semibold text-emerald-400 bg-emerald-950/60 border border-emerald-700/50 px-1.5 py-0.5 rounded-full"
                            title={isSpanish
                              ? `El agente puede responder normalmente. La ventana cierra ${hoursRemaining}h después de ahora, si el cliente no vuelve a escribir.`
                              : `O agente pode responder normalmente. A janela fecha ${hoursRemaining}h depois de agora, se o cliente não escrever de novo.`}
                          >
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                            {hoursRemaining}h
                          </span>
                        );
                      })()}
                    </p>
                  </div>
                </div>

                <div className="flex items-center space-x-1.5 text-slate-300 flex-shrink-0">
                  {/* Achado ao vivo: "Pesquisar na conversa"/"Chamada de áudio"/
                      "Chamada de vídeo" eram 100% decorativos — sem onClick,
                      sem estado nenhum ligado a eles, cursor-pointer só de
                      mentira. Além de fingir funcionar, essa linha inteira
                      (sem wrap/scroll) estourava a largura no mobile e
                      empurrava os dois botões reais mais importantes
                      (Analisar IA, Ficha IA) pra fora da tela, invisíveis.
                      Removidos os 3 — mesmo padrão já aplicado a outras telas
                      decorativas deste painel (ver PRs #74, #86). */}

                  {/* Botão "Analisar IA" removido daqui — duplicava exatamente
                      a mesma ação do botão "Analisar Conversa Completa" no
                      painel de Análise IA (mesmo handleAnalyzeConversation),
                      só que mais visível/fácil de clicar sem querer. Um
                      único controle de análise sob demanda evita gasto de
                      token duplicado por engano. */}

                  {/* Gerar Contrato (pedido real, 15/08/2026) — modelo fixo
                      da Clic Piscinas, ver CLIC_PISCINAS_TENANT_ID acima. */}
                  {(selectedLead as any)?.isReal && activeTenant?.id === CLIC_PISCINAS_TENANT_ID && (
                    <button
                      onClick={() => setIsContractModalOpen(true)}
                      className="hidden lg:flex p-2 hover:bg-[#2a3942] rounded-lg text-slate-300 transition-colors cursor-pointer"
                      title={t('chatGenerateContractTitle')}
                    >
                      <FileText className="w-5 h-5" />
                    </button>
                  )}

                  {/* Ficha do Cliente — só no mobile, onde a coluna 3 fica
                      hidden (ver PR #70). Único acesso à ficha no mobile
                      desde que a TASK-0167 removeu o item redundante da
                      barra inferior (só fazia sentido dentro de uma conversa
                      já aberta, nunca na lista). Ícone trocado de `Info`
                      genérico pra `IdCard` — mesmo critério da TASK-0164
                      (representa uma ficha de verdade).

                      TASK-0404 (pedido direto, print anotado): antes este
                      botão convivia com DOIS ícones de calendário idênticos
                      fazendo coisas diferentes (cadastrar agendamento manual
                      e abrir a Agenda completa) — removidos daqui (o
                      cadastro manual mudou pra dentro do bloco Agendamentos
                      da própria Ficha do Contato; a Agenda completa já tem
                      acesso próprio na barra inferior). Este vira o ÚNICO
                      botão do cabeçalho, sempre abrindo direto na aba "Ficha
                      do Contato" (nunca mais "Análise IA" por padrão) —
                      quem quiser a Ficha IA troca de aba lá dentro. */}
                  <button
                    onClick={() => { setRightPanelTab(hideContactTab ? 'analysis' : 'profile'); setMobileAnalysisOpen(true); }}
                    className="atendimento-analysis-trigger lg:hidden p-2 hover:bg-[#2a3942] rounded-lg text-slate-300 transition-colors cursor-pointer"
                    title={t(hideContactTab ? 'chatMobileAiSheetTitle' : 'chatClientProfileTitle')}
                  >
                    <IdCard className="w-6 h-6" />
                  </button>

                  {/* Transferir pro WhatsApp pessoal do operador — abre um
                      link wa.me com o telefone deste lead numa aba nova, pro
                      operador continuar a conversa pelo próprio WhatsApp em
                      vez do painel. Só abre o link (client-side); nenhuma
                      mensagem automática é enviada nem nada é gravado no
                      backend. */}
                  <button
                    onClick={() => window.open(`https://wa.me/${selectedLead.phone.replace(/\D/g, '')}`, '_blank', 'noopener,noreferrer')}
                    className="hidden lg:flex p-2 hover:bg-[#2a3942] rounded-lg text-slate-300 transition-colors cursor-pointer"
                    title={t('chatTransferToPersonalWhatsAppTitle')}
                  >
                    <Phone className="w-5 h-5" />
                  </button>

                  {/* TASK-0212 (pedido direto, 01/09/2026, print comparando
                      com o WhatsApp Web): o botão "Abrir ficha" vivia numa
                      barra de ferramentas genérica, sempre visível mesmo sem
                      nenhum lead selecionado. Mudou pra cá, junto dos outros
                      ícones exclusivos da conversa aberta.

                      TASK-0404 (pedido direto): mesma simplificação do botão
                      mobile acima — sempre abre (ou fecha) a coluna direta
                      na aba "Ficha do Contato", nunca mais em "Análise IA"
                      por padrão. Ícone maior (era w-[18px], mesmo pedido de
                      "os ícones estão muito pequenos"). */}
                  <button
                    onClick={() => { if (!showRightPanel) setRightPanelTab(hideContactTab ? 'analysis' : 'profile'); setShowRightPanel(!showRightPanel); }}
                    className={`hidden lg:flex p-2 rounded-lg transition-colors cursor-pointer ${showRightPanel ? 'text-emerald-400 bg-[#2a3942]' : 'text-slate-300 hover:bg-[#2a3942]'}`}
                    title={showRightPanel ? t('chatCloseClientProfileTitle') : t(hideContactTab ? 'chatMobileAiSheetTitle' : 'chatClientProfileTitle')}
                  >
                    {showRightPanel ? <PanelRightClose className="w-5 h-5" /> : <PanelRightOpen className="w-5 h-5" />}
                  </button>

                  {/* TASK-0259 (pedido direto): a barra de etiquetas sempre
                      visível (fileira inteira só pra isso) virou este ícone,
                      ao lado da Ficha IA — "sobe o icon de etiqueta pro lado
                      do icon da ficha de ia... eliminamos mais uma barra".
                      Um botão pra mobile (junto do IdCard) e outro pra
                      desktop (junto do PanelRightOpen acima) — cada um só
                      aparece no seu breakpoint, mas os dois abrem o mesmo
                      popover, com as etiquetas já aplicadas (removíveis),
                      sugestões e criar nova — mesmo conteúdo/lógica de
                      antes, só que sob demanda em vez de sempre visível. Um
                      ponto verde no ícone avisa que já tem etiqueta aplicada
                      mesmo com o popover fechado. */}
                  <div className="relative">
                    {[true, false].map((isMobileVariant) => (
                      <button
                        key={isMobileVariant ? 'mobile' : 'desktop'}
                        onClick={() => { setIsLabelPickerOpen((v) => !v); setNewLabelInput(''); }}
                        className={`${isMobileVariant ? 'lg:hidden' : 'hidden lg:flex'} relative p-2 hover:bg-[#2a3942] rounded-lg text-slate-300 transition-colors cursor-pointer`}
                        title={isSpanish ? 'Etiquetas' : 'Etiquetas'}
                      >
                        <Tag className="w-5 h-5" />
                        {(selectedLead.conversationLabels || []).length > 0 && (
                          <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full bg-emerald-400" />
                        )}
                      </button>
                    ))}
                    {isLabelPickerOpen && (
                      <>
                        <div className="fixed inset-0 z-40" onClick={() => setIsLabelPickerOpen(false)} />
                        <div className="absolute right-0 top-10 z-50 w-72 bg-[#233138] border border-slate-700 rounded-xl shadow-2xl p-3 space-y-2 origin-top-right animate-pop-in">
                          {(selectedLead.conversationLabels || []).length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pb-2 border-b border-slate-700">
                              {(selectedLead.conversationLabels || []).map((label) => (
                                <span
                                  key={label}
                                  className="text-[10px] px-2 py-0.5 rounded-full border border-slate-600 bg-slate-800/70 text-slate-200 flex items-center gap-1"
                                >
                                  {label}
                                  <button
                                    onClick={() => handleRemoveLabel(selectedLead.id, label)}
                                    className="hover:opacity-70 cursor-pointer"
                                    title={isSpanish ? 'Quitar etiqueta' : 'Remover etiqueta'}
                                  >
                                    <X className="w-2.5 h-2.5" />
                                  </button>
                                </span>
                              ))}
                            </div>
                          )}

                          {(() => {
                            const alreadyOn = new Set((selectedLead.conversationLabels || []).map((l) => normalizeLabelText(l)));
                            const suggestions = Array.from(new Set([...tenantLabelSuggestions, ...BEAUTY_STUDIO_LABEL_SUGGESTIONS]))
                              .filter((l) => !alreadyOn.has(normalizeLabelText(l)) && !dismissedDefaultSuggestions.has(normalizeLabelText(l)));
                            if (!suggestions.length) return null;
                            return (
                              <div className="flex flex-wrap gap-1.5 pb-2 border-b border-slate-700">
                                {suggestions.map((l) => (
                                  <span
                                    key={l}
                                    className="text-[10px] px-2 py-0.5 rounded-full border border-dashed border-slate-600 text-slate-400 flex items-center gap-1"
                                  >
                                    <button
                                      onClick={() => { handleAddLabel(selectedLead.id, l); setIsLabelPickerOpen(false); }}
                                      className="hover:text-white cursor-pointer"
                                      title={isSpanish ? 'Agregar etiqueta' : 'Adicionar etiqueta'}
                                    >
                                      + {l}
                                    </button>
                                    <button
                                      onClick={async () => {
                                        if (!window.confirm(isSpanish
                                          ? `¿Eliminar la etiqueta "${l}" del catálogo de la empresa? Afecta a todas las conversaciones.`
                                          : `Excluir a etiqueta "${l}" do catálogo da empresa? Afeta todas as conversas.`)) return;
                                        try {
                                          await handleDeleteLabelCatalog(l);
                                        } catch (err: any) {
                                          setErrorMsg(err?.message || (isSpanish ? 'No fue posible eliminar la etiqueta.' : 'Não foi possível excluir a etiqueta.'));
                                        }
                                      }}
                                      className="hover:text-rose-300 cursor-pointer"
                                      title={isSpanish ? 'Eliminar del catálogo' : 'Excluir do catálogo'}
                                    >
                                      <X className="w-2.5 h-2.5" />
                                    </button>
                                  </span>
                                ))}
                              </div>
                            );
                          })()}

                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (newLabelInput.trim()) {
                                handleAddLabel(selectedLead.id, newLabelInput);
                                setNewLabelInput('');
                                setIsLabelPickerOpen(false);
                              }
                            }}
                            className="flex items-center gap-1.5"
                          >
                            <input
                              type="text"
                              value={newLabelInput}
                              onChange={(e) => setNewLabelInput(e.target.value)}
                              placeholder={isSpanish ? 'Nueva etiqueta...' : 'Nova etiqueta...'}
                              autoFocus
                              className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-emerald-500"
                            />
                            <button
                              type="submit"
                              className="p-1.5 bg-emerald-500 hover:bg-emerald-600 text-slate-950 rounded-lg cursor-pointer flex-shrink-0"
                              title={isSpanish ? 'Agregar' : 'Adicionar'}
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </form>

                          <button
                            type="button"
                            onClick={() => { setIsLabelPickerOpen(false); openLabelManager(); }}
                            className="w-full flex items-center justify-center gap-1.5 text-[10px] text-slate-400 hover:text-white pt-2 mt-1 border-t border-slate-700 cursor-pointer"
                          >
                            <Settings className="w-3 h-3" />
                            {isSpanish ? 'Gestionar etiquetas' : 'Gerenciar etiquetas'}
                          </button>
                        </div>
                      </>
                    )}
                  </div>

                  {/* Achado ao vivo: as ações da conversa (bloquear IA pra
                      esse lead, fixar, marcar não lida, silenciar, arquivar)
                      só existiam no menu ⋮ de cada linha na LISTA — abrindo a
                      conversa não dava pra fazer nada disso sem voltar pra
                      lista e achar a linha de novo. Mesmas ações de
                      handleUpdateConversationState do menu da lista, mas com
                      estado PRÓPRIO (isHeaderMenuOpen) — reusar
                      openMenuForLeadId aqui causava um bug real: quando a
                      conversa aberta também aparece na lista, os dois menus
                      ⋮ (linha e cabeçalho) checavam a mesma condição pro
                      mesmo id, então abrir um entrelaçava os dois "Excluir". */}
                  <div className="relative">
                    <button
                      onClick={() => setIsHeaderMenuOpen((open) => !open)}
                      className="p-2 hover:bg-[#2a3942] rounded-lg text-slate-300 transition-colors cursor-pointer"
                      title={t('moreOptions')}
                    >
                      <MoreVertical className="w-5 h-5" />
                    </button>
                    {isHeaderMenuOpen && (() => {
                      const isAiBlocked = !!(selectedLead as any).aiBlockedAt;
                      const isPinned = !!(selectedLead as any).pinnedAt;
                      const isManuallyUnread = !!(selectedLead as any).manuallyUnread;
                      const isMuted = !!(selectedLead as any).muted;
                      const isArchived = !!(selectedLead as any).archivedAt;
                      const isAdLead = !!(selectedLead as any).adGreetingMatchedAt;
                      return (
                        <>
                          <div className="fixed inset-0 z-40" onClick={() => setIsHeaderMenuOpen(false)} />
                          {/* Achado real (pedido direto, 04/09/2026, com
                              print): este menu já abria ancorado no ícone
                              "⋮" (top-down, `top-10`/`origin-top-right`,
                              exatamente como pedido) — o problema nunca foi
                              a posição, e sim a ALTURA: com até 14 itens
                              (vários condicionais) e nenhum teto, a lista
                              crescia livremente e cobria quase a tela
                              inteira. `max-h-[70vh]` + rolagem própria na
                              lista interna (o `rounded-xl` fica no wrapper
                              externo, que precisa de `overflow-hidden` pra
                              recortar os cantos — por isso a rolagem vive
                              num `<div>` filho, não no mesmo elemento).
                              TASK-0299 (pedido direto, print real): os
                              divisores `border-t border-slate-700` entre
                              grupos de ações (4 no total) saíram — no tema
                              escuro liam como linhas azuladas cortando o
                              menu ("margens azuis"); a separação entre
                              grupos de ações continua clara só pelo
                              espaçamento e pela cor de cada item (âmbar/
                              vermelho pras ações sensíveis). */}
                          <div className="mobile-header-context-menu absolute right-0 top-10 z-50 w-52 bg-[#233138] border border-slate-700 rounded-xl shadow-2xl overflow-hidden text-xs origin-top-right animate-pop-in">
                          <div className="no-scrollbar max-h-[70vh] overflow-y-auto">
                            {threadResolutionAnchor && <div className="px-2 py-1" key={threadResolutionAnchor.anchorMessageId}>
                              <ResolveTodayCase anchor={threadResolutionAnchor} isSpanish={isSpanish} onResolved={() => {
                                setTodayThreadAnchor(null);
                                setIsHeaderMenuOpen(false);
                                onToast?.(isSpanish ? 'Marcado como resuelto.' : 'Marcado como resolvido.');
                              }} />
                            </div>}
                            {modernMobile && onGoToCrm && (selectedLead as any)?.isReal && !modernKeyboardOpen && !!onGoToAgenda && !paymentAppointment && <button
                              type="button" className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60"
                              onClick={() => { setFollowUpContact({ phone: selectedLead.phone, name: selectedLead.name, tenantId: activeTenant.id }); setIsHeaderMenuOpen(false); }}>
                              <Clock className="h-3.5 w-3.5" />{isSpanish ? 'Marcar seguimiento' : 'Marcar retorno'}
                            </button>}
                            {(selectedLead as any)?.isReal && !paymentAppointment && !modernMobile && (
                              <button
                                onClick={() => { setIsHeaderMenuOpen(false); setIsManualAppointmentModalOpen(true); }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                title={t('chatManualAppointmentTitle')}
                              >
                                <CalendarPlus className="w-3.5 h-3.5" />
                                <span>Cadastrar agendamento</span>
                              </button>
                            )}
                            {(selectedLead as any)?.isReal && activeTenant?.id === CLIC_PISCINAS_TENANT_ID && (
                              <button
                                onClick={() => { setIsHeaderMenuOpen(false); setIsContractModalOpen(true); }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                title={t('chatGenerateContractTitle')}
                              >
                                <FileText className="w-3.5 h-3.5" />
                                <span>Gerar contrato</span>
                              </button>
                            )}
                            <button
                              onClick={() => { setIsHeaderMenuOpen(false); window.open(`https://wa.me/${selectedLead.phone.replace(/\D/g, '')}`, '_blank', 'noopener,noreferrer'); }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                              title={t('chatContinuePersonalWhatsAppTitle')}
                            >
                              <Phone className="w-3.5 h-3.5" />
                              <span>Abrir no WhatsApp</span>
                            </button>
                            {/* TASK-0284 (pedido direto, com print do menu ⋮
                                real do WhatsApp, compacto e sem item de
                                configuração de conta): "Ativar notificações"
                                (push do PWA do atendente) saiu daqui — não é
                                uma ação desta conversa, é configuração de
                                conta. Mora agora só no Header global (ver
                                Header.tsx, usePushNotifications), visível em
                                qualquer aba. */}
                            <button
                              onClick={() => { handleUpdateConversationState(selectedLead.id, { aiBlocked: !isAiBlocked }); setIsHeaderMenuOpen(false); }}
                              className={`w-full flex items-center gap-2.5 px-3 py-2 hover:bg-slate-700/60 transition-colors cursor-pointer ${isAiBlocked ? 'text-emerald-300' : 'text-rose-300'}`}
                              title={t('chatBlockAiTitle')}
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>{isAiBlocked ? (isSpanish ? 'Reactivar IA para este lead' : 'Reativar IA para este lead') : (isSpanish ? 'Bloquear IA para este lead' : 'Bloquear IA para este lead')}</span>
                            </button>
                            {!isAiBlocked && (
                              <button
                                onClick={async () => {
                                  setIsHeaderMenuOpen(false);
                                  const released = await handleUpdateConversationState(selectedLead.id, { releaseAiNow: true });
                                  // Pedido direto (09/09/2026): antes disso, "Devolver a IA agora"
                                  // só limpava a pausa e esperava uma mensagem NOVA do lead pra
                                  // responder — se a última mensagem dele já estava parada
                                  // esperando (ex: o gate de pausa "operador ativo" nem era a causa
                                  // real, e a mensagem simplesmente nunca teve resposta), o
                                  // operador ficava sem jeito de fazer a IA responder JÁ. Mesmo
                                  // padrão de "Ativar IA e preparar rascunho" (adLead) abaixo: lê o
                                  // histórico real e leva a sugestão pro compositor, nunca envia
                                  // sozinho — revisão humana continua obrigatória.
                                  if (released) await handleAnalyzeConversation(selectedLead, { draftAfterAnalysis: true });
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                title={t('chatReturnAiNowTitle')}
                              >
                                <RefreshCw className="w-3.5 h-3.5" />
                                <span>{isSpanish ? 'Devolver la IA ahora' : 'Devolver a IA agora'}</span>
                              </button>
                            )}
                            {!isAdLead && (
                              <button
                                onClick={async () => {
                                  setIsHeaderMenuOpen(false);
                                  const activated = await handleUpdateConversationState(selectedLead.id, { adLead: true });
                                  if (activated) await handleAnalyzeConversation(selectedLead, { draftAfterAnalysis: true });
                                }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-amber-300 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                title={t('chatActivateAiDraftTitle')}
                              >
                                <Megaphone className="w-3.5 h-3.5" />
                                <span>{isSpanish ? 'Activar IA y preparar borrador' : 'Ativar IA e preparar rascunho'}</span>
                              </button>
                            )}
                            <button
                              onClick={() => openOperatorFeedback('operator_idea')}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-amber-300 hover:bg-slate-700/60 transition-colors cursor-pointer"
                              title={t('chatSuggestImprovementTitle')}
                            >
                              <Sparkles className="w-3.5 h-3.5" />
                              <span>{isSpanish ? 'Sugerir mejora' : 'Sugerir melhoria'}</span>
                            </button>
                            <button
                              onClick={() => openOperatorFeedback('bug')}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-rose-300 hover:bg-slate-700/60 transition-colors cursor-pointer"
                              title={t('chatReportBugTitle')}
                            >
                              <AlertTriangle className="w-3.5 h-3.5" />
                              <span>{isSpanish ? 'Reportar bug' : 'Reportar bug'}</span>
                            </button>
                            <button
                              onClick={() => { handleUpdateConversationState(selectedLead.id, { pinned: !isPinned }); setIsHeaderMenuOpen(false); }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                            >
                              {isPinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                              <span>{isPinned ? (isSpanish ? 'Desfijar conversación' : 'Desafixar conversa') : (isSpanish ? 'Fijar conversación' : 'Fixar conversa')}</span>
                            </button>
                            <button
                              onClick={() => { handleUpdateConversationState(selectedLead.id, { unread: !isManuallyUnread }); setIsHeaderMenuOpen(false); }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                            >
                              <Mail className="w-3.5 h-3.5" />
                              <span>{isManuallyUnread ? (isSpanish ? 'Marcar como leída' : 'Marcar como lida') : (isSpanish ? 'Marcar como no leída' : 'Marcar como não lida')}</span>
                            </button>
                            {/* TASK-0284 (pedido direto): rótulo trocado de
                                "Ativar/Silenciar notificações" (genérico,
                                colidia em texto com o toggle de push do PWA
                                que morava logo acima antes de sair daqui)
                                pra deixar claro que silencia só ESTA
                                conversa, não notificações do app inteiro. */}
                            <button
                              onClick={() => { handleUpdateConversationState(selectedLead.id, { muted: !isMuted }); setIsHeaderMenuOpen(false); }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                            >
                              {isMuted ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                              <span>{isMuted ? (isSpanish ? 'Reactivar notificaciones de esta conversación' : 'Reativar notificações desta conversa') : (isSpanish ? 'Silenciar esta conversación' : 'Silenciar esta conversa')}</span>
                            </button>
                            <button
                              onClick={() => { handleUpdateConversationState(selectedLead.id, { archived: !isArchived }); setIsHeaderMenuOpen(false); setMobileThreadOpen(false); }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                            >
                              {isArchived ? <ArchiveRestore className="w-3.5 h-3.5" /> : <Archive className="w-3.5 h-3.5" />}
                              <span>{isArchived ? (isSpanish ? 'Desarchivar conversación' : 'Desarquivar conversa') : (isSpanish ? 'Archivar conversación' : 'Arquivar conversa')}</span>
                            </button>
                            <button
                              onClick={() => { handleClearChatMessages(selectedLead.id); setIsHeaderMenuOpen(false); }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                              title={t('chatClearMessagesTitle')}
                            >
                              <RefreshCw className="w-3.5 h-3.5" />
                              <span>{isSpanish ? 'Limpiar historial de mensajes' : 'Limpar histórico de mensagens'}</span>
                            </button>
                            <button
                              onClick={() => { setIsHeaderMenuOpen(false); handleDeleteConversation(selectedLead.id, selectedLead.name); }}
                              className="w-full flex items-center gap-2.5 px-3 py-2 text-rose-300 hover:bg-rose-950/60 transition-colors cursor-pointer"
                              title={t('chatDeleteConversationTitle')}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>{isSpanish ? 'Eliminar conversación permanentemente' : 'Excluir conversa permanentemente'}</span>
                            </button>
                          </div>
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>
              </div>

              {/* TASK-0187 (pedido direto, 01/09/2026): alerta PERSISTENTE de
                  escalonamento aberto dentro da própria conversa — o único
                  sinal que existia (aiReplyStatusByPhone via SSE) some
                  sozinho depois de 9s mesmo sem ninguém ter visto, achado
                  real relatado: "às vezes o revisor trava a conversa ou tem
                  um escalonamento e eu não consigo perceber". Fica visível
                  até o escalonamento ser resolvido de verdade (não some
                  sozinho, não tem botão de fechar — é sinal de segurança,
                  não decoração). blockedDraft (quando existe) é o rascunho
                  real que o revisor pré-envio recusou mandar. TASK-0259
                  (pedido direto): cor volta pra âmbar/laranja (era rose) e
                  fonte/padding menores — mesma prioridade visual de antes,
                  só menos pesado na tela. */}
              {(selectedLead as any)?.isReal && (() => {
                const activeEscalation = activeContactEscalation;
                if (!activeEscalation) return null;
                return (
                  <div className="bg-amber-950/40 border-b border-amber-800/40 px-3 py-1.5 flex items-start gap-2">
                    <AlertCircle className="w-3.5 h-3.5 text-amber-300 flex-shrink-0 mt-0.5" />
                    <div className="min-w-0 flex-1">
                      <p className="text-[10px] font-bold text-amber-200">
                        {activeEscalation.blockedDraft
                          ? (isSpanish ? 'El revisor bloqueó una respuesta automática' : 'O revisor bloqueou uma resposta automática')
                          : (isSpanish ? 'Conversación escalada para un humano' : 'Conversa escalada para humano')}
                      </p>
                      <p className="text-[10px] text-amber-300/90 truncate">{activeEscalation.reason}</p>
                    </div>
                    {onGoToEscalations && (
                      <button
                        type="button"
                        onClick={onGoToEscalations}
                        className="shrink-0 rounded-lg border border-amber-500/30 px-1.5 py-0.5 text-[9px] font-bold text-amber-200 hover:bg-amber-500/10 transition-colors cursor-pointer"
                      >
                        {isSpanish ? 'Ver escalamiento' : 'Ver escalonamento'}
                      </button>
                    )}
                  </div>
                );
              })()}

              {/* Contexto compactado acompanha a conversa real. A ficha completa
                  continua opcional e apenas informa o operador: nunca autoriza
                  confirmação de agenda, pagamento ou qualquer exceção. */}
              {(selectedLead as any)?.isReal && (() => {
                const contextSignature = selectedLead.phone && visibleContactContext
                  ? `${selectedLead.phone}:${visibleContactContext.memory?.updatedAt || ''}:${visibleContactContext.latestDecision?.createdAt || ''}`
                  : null;
                if (contextSignature && contextSignature === dismissedContextSignature) return null;
                return (
                  <ContactContextPanel
                    context={visibleContactContext}
                    isLoading={isContactContextLoading}
                    isSpanish={isSpanish}
                    variant="compact"
                    onRetry={() => void refreshContactContext()}
                    onOpenDetails={() => {
                      if (window.innerWidth >= 1024) setShowRightPanel(true);
                      else setMobileAnalysisOpen(true);
                    }}
                    onDismiss={contextSignature ? () => setDismissedContextSignature(contextSignature) : undefined}
                  />
                );
              })()}

              {/* Real-time Analyzing Banner */}
              {isAnalyzingConversation && (
                <div className="bg-emerald-950/90 border-b border-emerald-500/40 px-3 py-1.5 text-center text-[11px] font-semibold text-emerald-300 flex items-center justify-center space-x-2 animate-pulse z-10">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                  <span>{isSpanish ? 'Gemini está analizando el contexto y el idioma de la conversación en tiempo real...' : 'Gemini analisando contexto da conversa e idioma em tempo real...'}</span>
                </div>
              )}

              {/* WhatsApp Messages Scroll Body */}
              <div className="relative flex-1 min-h-0">
              <div
                ref={messagesContainerRef}
                onScroll={handleMessagesScroll}
                className="h-full min-h-0 p-4 overflow-y-auto space-y-3 bg-[#0b141a] bg-[radial-gradient(#1e293b_1px,transparent_1px)] [background-size:16px_16px] scrollbar-thin"
              >
                {/* TASK-0280 — indicador da busca da página anterior (rolagem
                    pro topo), separado do placeholder de carga inicial: não
                    troca o conteúdo já na tela, só aparece por cima dele. */}
                {(selectedLead as any).loadingOlderMessages && (
                  <div className="flex justify-center py-1.5 text-[10px] text-slate-500">
                    {isSpanish ? 'Cargando mensajes anteriores...' : 'Carregando mensagens anteriores...'}
                  </div>
                )}

                {/* A saudação exibida pelo WhatsApp no clique do anúncio é uma
                    camada nativa do anúncio e não chega como uma mensagem
                    comum em `messages[]`. Mostramos a atribuição aqui sem
                    inventar uma bolha enviada pelo agente. `adHeadline` é
                    referral real; `adGreetingMatchedAt` também pode vir de
                    gatilho textual ou marcação manual do operador. */}
                {/* Achado real, 29/08/2026 (pedido do dono do produto com print):
                    "banner de lead muito grande" — no celular real, esse aviso
                    ocupava boa parte da primeira tela do chat. Compactado
                    (padding/ícone/fonte menores, entrelinha mais justa) sem
                    tirar nenhuma informação. */}
                {(selectedLead.adHeadline || selectedLead.adGreetingMatchedAt) && (
                  <div className="mx-auto w-full max-w-md rounded-lg border border-amber-500/25 bg-amber-950/20 px-2.5 py-2 shadow-sm">
                    <div className="flex items-start gap-2">
                      <div className="mt-0.5 rounded-md bg-amber-400/10 p-1 text-amber-300">
                        <Megaphone className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-[9px] font-bold uppercase tracking-wider text-amber-300">
                          {selectedLead.adHeadline ? 'Anúncio do Facebook' : 'Lead marcado como anúncio'}
                        </p>
                        <p className="mt-0.5 text-[11px] leading-snug text-slate-300">
                          {selectedLead.adHeadline
                            ? <>Esta conversa veio do anúncio <span className="font-semibold text-amber-100">“{selectedLead.adHeadline}”</span>.</>
                            : 'Esta conversa foi identificada como lead de anúncio por um gatilho ou por uma marcação do operador.'}
                        </p>
                        <p className="mt-1 text-[9px] text-slate-500">Origem da conversa · não é uma mensagem enviada pelo agente</p>
                      </div>
                    </div>
                  </div>
                )}

                {/* TASK-0276/TASK-0280 (achado real, "a cada nova mensagem a página
                    inteira pisca") — historyLoading só liga na primeira
                    abertura da conversa (loadRealConversationHistory); uma
                    mensagem nova chegando por SSE anexa em silêncio via
                    loadNewerMessages (TASK-0280), sem religar esse loading
                    nem trocar a lista inteira por este placeholder. */}
                {(selectedLead as any).historyLoading && !(selectedLead as any).historyLoaded ? (
                  <div className="flex min-h-32 items-center justify-center text-xs text-slate-500">
                    {isSpanish ? 'Cargando los mensajes recientes...' : 'Carregando mensagens recentes...'}
                  </div>
                ) : selectedLead.messages && selectedLead.messages.length > 0 ? (
                  selectedLead.messages.map((msg, messageIndex) => {
                    const previousMessage = messageIndex > 0 ? selectedLead.messages?.[messageIndex - 1] : undefined;
                    // TASK-0281 (achado real, "a data tá errada" — confirmado
                    // pelo dono do produto): `msg.timestamp` de mensagem real
                    // já vem formatado só como "HH:MM" pra exibição no balão
                    // — usar ele aqui fazia qualquer mensagem de dias atrás
                    // aparecer como "Hoje" (ver getChatDateParts em
                    // src/lib/chatDate.ts, que trata "HH:MM" como mock de
                    // hoje de propósito). `rawTimestamp` guarda o ISO
                    // completo só pra mensagem real; mock continua sem ele e
                    // cai no mesmo fallback "hoje" de sempre.
                    const currentDateSource = msg.rawTimestamp || msg.timestamp;
                    const previousDateSource = previousMessage?.rawTimestamp || previousMessage?.timestamp;
                    const shouldShowDateSeparator = messageIndex === 0
                      || isNewChatDateGroup(currentDateSource, previousDateSource);
                    const dateLabel = formatChatDateLabel(currentDateSource, isSpanish);
                    const isLead = msg.sender === 'lead';
                    const quotedMessage = msg.replyToMessageId
                      ? selectedLead.messages?.find((m) => m.id === msg.replyToMessageId)
                      : undefined;
                    // Design dos balões alinhado ao WhatsApp real (pedido direto,
                    // print de referência, 15/08/2026): antes disso o horário+check
                    // sempre ocupava uma linha própria com risco divisório em cima
                    // (mesmo numa mensagem de uma palavra só) e a imagem tinha uma
                    // margem visível dentro do balão em vez de tocar as bordas — o
                    // WhatsApp real flutua o horário ao final do último texto e deixa
                    // a foto rente às bordas do balão. hasHeaderContent decide se o
                    // bloco de mídia/texto precisa de um respiro no topo (quando não
                    // tem tag/encaminhada/citação acima) ou se a imagem pode tocar o
                    // canto arredondado do balão direto.
                    // Áudio e vídeo já mostram check de entrega dentro do próprio
                    // player/card — a borda colorida do balão (azul/verde) era
                    // redundante ali (pedido direto, 24/08/2026, print de referência).
                    // Esses dois tipos usam o mesmo cinza neutro do balão recebido, e
                    // o rótulo IA/Operador migra pra dentro do cartão cinza (bem
                    // pequeno) em vez do cabeçalho grande no topo do balão colorido.
                    const isVideoFile = msg.type === 'file' && !!msg.text?.trimStart().startsWith('🎥');
                    const isMediaBubble = !isLead && (msg.type === 'audio' || isVideoFile);
                    const hasSenderLabel = !isLead && !!msg.sentBy && !isMediaBubble;
                    const hasHeaderContent = hasSenderLabel || !!msg.forwardedFromMessageId || !!quotedMessage;
                    const mediaSenderLabel = !isLead && msg.sentBy && (
                      <div className="flex items-center gap-1 text-[8px] font-semibold uppercase tracking-wide text-slate-400 mb-1">
                        {msg.sentBy === 'ai' ? <Bot className="w-2.5 h-2.5" /> : <UserCheck className="w-2.5 h-2.5" />}
                        {msg.sentBy === 'ai' ? 'IA' : 'Operador'}
                      </div>
                    );
                    // Horário + check de entrega — flutua à direita do último texto
                    // do balão (mesmo truque de CSS que o WhatsApp usa: float-right
                    // com margem, o texto quebra em volta dele) em vez de uma linha
                    // inteira só pra isso.
                    const timeFooter = (
                      <span
                        className={`float-right ml-2 mt-0.5 inline-flex items-center gap-1 text-[11px] whitespace-nowrap select-none ${
                          isLead ? 'text-slate-400' : msg.sentBy === 'operator' ? 'text-slate-300' : 'text-emerald-200'
                        }`}
                      >
                        {/* TASK-0370: "ESCRITA POR VOCÊ" aqui era redundante com o
                            cabeçalho da bolha (hasSenderLabel acima, mesmo mensagem
                            derivada de msg.sentBy === 'operator') — removido, o
                            cabeçalho agora já identifica o operador específico. */}
                        {msg.timestamp}
                        {!isLead && (msg.deliveryStatus === 'failed' ? (
                          <AlertCircle className="w-3.5 h-3.5 text-rose-400" aria-label={isSpanish ? 'Fallo en la entrega' : 'Falha na entrega'} />
                        ) : msg.sendFailed ? (
                          <AlertCircle className="w-3.5 h-3.5 text-amber-400" aria-label={isSpanish ? 'Envío sin confirmar' : 'Envio não confirmado'} />
                        ) : msg.deliveryStatus === 'read' ? (
                          <CheckCheck className="w-3.5 h-3.5 text-[#53bdeb]" aria-label={isSpanish ? 'Leído' : 'Lida'} />
                        ) : msg.deliveryStatus === 'delivered' ? (
                          <CheckCheck className="w-3.5 h-3.5 opacity-80" aria-label={isSpanish ? 'Entregado' : 'Entregue'} />
                        ) : msg.deliveryStatus === 'submitted' ? (
                          <Check className="w-3.5 h-3.5 opacity-80" aria-label={isSpanish ? 'Enviado, entrega sin confirmar' : 'Enviada, entrega não confirmada'} />
                        ) : <span className="opacity-70" aria-label={isSpanish ? 'Entrega sin confirmar' : 'Entrega não confirmada'}>·</span>)}
                      </span>
                    );
                    return (
                      <React.Fragment key={msg.id}>
                        {shouldShowDateSeparator && dateLabel && (
                          // Pedido direto (print de referência do WhatsApp nativo):
                          // a data grudada no topo enquanto rola, não só uma marca
                          // que passa e some — `sticky top-0` faz o pill do dia atual
                          // ficar fixo na borda de cima do scroll até o próximo
                          // separador (do dia seguinte) empurrá-lo, mesmo
                          // comportamento nativo do WhatsApp/Telegram. z-10 e fundo
                          // mais opaco (era /90, virou sólido) porque agora ele fica
                          // por cima das bolhas rolando por baixo, não só entre elas.
                          <div className="sticky top-0 z-10 flex justify-center py-1" role="separator" aria-label={dateLabel}>
                            <span className="rounded-full bg-[#233138] px-3 py-1 text-[10px] font-semibold text-slate-300 shadow-md backdrop-blur-sm">
                              {dateLabel}
                            </span>
                          </div>
                        )}
                        <div
                          id={`msg-anchor-${msg.id}`}
                          className={`group relative flex flex-col ${isLead ? 'items-start' : 'items-end'}`}
                        >
                        {/* Menu de ações da mensagem — gatilho único "⋮" que abre um
                            menu discreto (Responder/Copiar/Encaminhar/Reagir/
                            Apagar), igual ao menu nativo do WhatsApp (print de
                            referência) e ao mesmo padrão visual já usado no menu ⋮ do
                            cabeçalho da conversa (isHeaderMenuOpen). Substitui a barra
                            de ícones sempre visível no hover + o botão de apagar solto
                            no rodapé do balão — dois caminhos concorrendo pelo mesmo
                            espaço visual pra ações que cabem num só menu. */}
                        <div className={`absolute -top-6 ${isLead ? 'left-0' : 'right-0'} z-10`}>
                          <button
                            type="button"
                            onClick={() => setOpenMessageMenuFor(openMessageMenuFor === msg.id ? null : msg.id)}
                            className={`p-1 rounded-full bg-[#233138] border border-slate-700 text-slate-300 hover:text-white hover:bg-slate-700 shadow-lg transition-opacity cursor-pointer ${
                              openMessageMenuFor === msg.id ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                            }`}
                            title={t('moreOptions')}
                          >
                            <MoreVertical className="w-3.5 h-3.5" />
                          </button>

                          {openMessageMenuFor === msg.id && (
                            <>
                              <div className="fixed inset-0 z-40" onClick={() => setOpenMessageMenuFor(null)} />
                              <div className={`absolute top-7 ${isLead ? 'left-0' : 'right-0'} z-50 w-44 bg-[#233138] border border-slate-700 rounded-xl shadow-2xl overflow-hidden text-xs origin-top animate-pop-in`}>
                                <button
                                  type="button"
                                  onClick={() => { handleReplyToMessage(msg); setOpenMessageMenuFor(null); }}
                                  className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                >
                                  <Reply className="w-3.5 h-3.5" />
                                  <span>{isSpanish ? 'Responder' : 'Responder'}</span>
                                </button>
                                {msg.text && (
                                  <button
                                    type="button"
                                    onClick={() => { navigator.clipboard?.writeText(msg.text || ''); setOpenMessageMenuFor(null); }}
                                    className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                  >
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>{isSpanish ? 'Copiar' : 'Copiar'}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() => { setForwardingMessage(msg); setOpenMessageMenuFor(null); }}
                                  className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                >
                                  <Forward className="w-3.5 h-3.5" />
                                  <span>{isSpanish ? 'Reenviar' : 'Encaminhar'}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => { setReactionPickerFor(reactionPickerFor === msg.id ? null : msg.id); setOpenMessageMenuFor(null); }}
                                  className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                                >
                                  <Smile className="w-3.5 h-3.5" />
                                  <span>{isSpanish ? 'Reaccionar' : 'Reagir'}</span>
                                </button>
                                {msg.type === 'image' && financialModuleEnabled && (
                                  <button
                                    type="button"
                                    onClick={() => { setOpenMessageMenuFor(null); handleFlagAsPaymentProof(msg); }}
                                    disabled={analyzingPaymentProofFor === msg.id}
                                    className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer disabled:opacity-50"
                                  >
                                    <Receipt className="w-3.5 h-3.5" />
                                    <span>{analyzingPaymentProofFor === msg.id ? (isSpanish ? 'Analizando...' : 'Analisando...') : (isSpanish ? 'Marcar como comprobante' : 'Marcar como comprovante')}</span>
                                  </button>
                                )}
                                <div className="border-t border-slate-700" />
                                <button
                                  type="button"
                                  onClick={() => { setOpenMessageMenuFor(null); handleDeleteSingleMessage(selectedLead.id, msg.id); }}
                                  className="w-full flex items-center gap-2.5 px-3.5 py-2.5 text-rose-300 hover:bg-rose-950/60 transition-colors cursor-pointer"
                                  title={t('chatDeleteMessageTitle')}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  <span>{isSpanish ? 'Eliminar' : 'Apagar'}</span>
                                </button>
                              </div>
                            </>
                          )}
                        </div>

                        {/* Reaction Emoji Picker */}
                        {reactionPickerFor === msg.id && (
                          <div
                            className={`absolute -top-16 ${isLead ? 'left-0' : 'right-0'} flex items-center gap-1 bg-[#233138] border border-slate-700 rounded-full px-2 py-1 shadow-lg z-20`}
                          >
                            {REACTION_EMOJIS.map((emoji) => (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => handleReactToMessage(msg, emoji)}
                                className="text-sm hover:scale-125 transition-transform cursor-pointer"
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        )}

                        {/* TASK-0225: `lg:max-w-2xl` some com o teto real da
                            coluna de conversa (removido acima, era um
                            `max-w-7xl` residual) — sem um teto absoluto, um
                            balão de mensagem curta esticaria até 85% de uma
                            coluna agora bem mais larga em monitores grandes,
                            prejudicando leitura. `max-w-[85%]` continua
                            sendo a regra em qualquer largura menor que isso. */}
                        <div
                          className={`max-w-[85%] lg:max-w-2xl rounded-xl shadow-sm text-sm relative overflow-hidden ${isLead ? 'rounded-tl-none' : 'rounded-tr-none'} ${
                            isLead || isMediaBubble
                              ? 'bg-[#202c33] text-[#e9edef]'
                              : msg.sentBy === 'operator'
                                ? 'bg-[#334155] text-slate-100 border border-slate-400/40 shadow-slate-950/40'
                                : 'bg-[#005c4b] text-white shadow-emerald-950/40'
                          }`}
                        >
                          {msg.reactions && msg.reactions.length > 0 && (
                            <div
                              className={`absolute -bottom-2.5 ${isLead ? 'left-2' : 'right-2'} bg-[#233138] border border-slate-700 rounded-full px-1.5 py-0.5 text-[10px] shadow-md z-10`}
                            >
                              {msg.reactions.map((r) => r.emoji).join(' ')}
                            </div>
                          )}

                          {hasHeaderContent && (
                            <div className="px-2.5 pt-2.5 pb-2 space-y-1">
                              {/* Distingue resposta automática da IA de mensagem digitada manualmente pelo operador — cor de balão sozinha pode não bastar (daltonismo, print em P&B), então reforça com ícone+texto. Ver issue #126. Áudio/vídeo mostram esse rótulo dentro do próprio cartão cinza (ver mediaSenderLabel), não aqui. */}
                              {hasSenderLabel && (
                                <div className="flex items-center gap-1 text-[9px] font-bold uppercase tracking-wide">
                                  {msg.sentBy === 'ai' ? <Bot className="w-2.5 h-2.5 text-emerald-400" /> : <UserCheck className="w-2.5 h-2.5 text-slate-300" />}
                                  <span className={msg.sentBy === 'operator' ? 'text-slate-300' : 'text-emerald-400'}>
                                    {/* TASK-0370 (pedido direto): identifica QUEM especificamente
                                        escreveu, não só "algum operador da equipe" — cai no rótulo
                                        genérico só pra mensagens antigas sem operatorName gravado. */}
                                    {msg.sentBy === 'ai' ? 'Atendente' : msg.operatorName || 'Você (equipe)'}
                                  </span>
                                </div>
                              )}

                              {msg.forwardedFromMessageId && (
                                <div className="flex items-center gap-1 text-[9px] italic opacity-60">
                                  <Forward className="w-2.5 h-2.5" /> {isSpanish ? 'Reenviada' : 'Encaminhada'}
                                </div>
                              )}

                              {quotedMessage && (
                                <button
                                  type="button"
                                  onClick={() => scrollToMessage(quotedMessage.id)}
                                  className={`block w-full text-left rounded-lg px-2 py-1 border-l-4 cursor-pointer ${
                                    isLead ? 'bg-slate-800/60 border-emerald-500' : 'bg-black/20 border-emerald-300'
                                  }`}
                                >
                                  <div className="text-[9px] font-bold text-emerald-400 truncate">
                                    {quotedMessage.sender === 'lead' ? selectedLead.name : (isSpanish ? 'Vos' : 'Você')}
                                  </div>
                                  <div className="text-[10px] opacity-80 truncate">
                                    {quotedMessage.text ||
                                      (quotedMessage.type === 'image' ? '📷 Imagem' : quotedMessage.type === 'audio' ? '🎤 Áudio' : quotedMessage.type === 'file' ? '📎 Arquivo' : '')}
                                  </div>
                                </button>
                              )}
                            </div>
                          )}

                          {/* Audio Message Type — cartão compacto (uma linha só, sem
                              caixa aninhada nem rótulo "Mensagem de voz" redundante),
                              seguindo o tamanho real de uma nota de voz do WhatsApp em
                              vez do card grande/pesado de antes (pedido direto,
                              24/08/2026, print de referência). */}
                          {msg.type === 'audio' && (
                            <div className={`px-2.5 pb-2 min-w-[190px] max-w-[240px] ${hasHeaderContent ? '' : 'pt-2'}`}>
                              {mediaSenderLabel}
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => ((selectedLead as any)?.isReal ? handlePlayRealAudioMessage(msg.id) : handlePlayAudioMessage(msg.id, msg.text || ''))}
                                  className="w-7 h-7 rounded-full bg-emerald-500 hover:bg-emerald-600 text-slate-950 flex items-center justify-center flex-shrink-0 transition-transform cursor-pointer"
                                >
                                  {playingAudioId === msg.id ? (
                                    <Volume2 className="w-3.5 h-3.5 animate-bounce" />
                                  ) : (
                                    <Play className="w-3.5 h-3.5 ml-0.5" />
                                  )}
                                </button>
                                <div className="flex-1 min-w-0 bg-slate-700/60 h-1 rounded-full overflow-hidden">
                                  <div className={`h-full bg-emerald-500 ${playingAudioId === msg.id ? 'animate-pulse w-full' : 'w-1/3'}`} />
                                </div>
                                <span className="text-[9px] text-slate-400 flex-shrink-0">
                                  {(() => {
                                    const known = msg.audioDuration || ((selectedLead as any)?.isReal ? realAudioDurations[msg.id] : undefined);
                                    return known ? `${known}s` : '';
                                  })()}
                                </span>
                              </div>
                              {msg.text && (
                                <p className="text-[10px] opacity-80 mt-1 leading-snug">
                                  {msg.text}
                                  {timeFooter}
                                </p>
                              )}
                              {/* Achado real (03/09/2026, TASK-0245): o botão só aparecia pro
                                  texto de falha explícita ("Não foi possível transcrever"), mas o
                                  bug real (TASK-0244, worker de transcrição sem contexto de tenant)
                                  deixava mensagens travadas pra sempre nos placeholders "Transcrevendo
                                  áudio..."/"Áudio enviado" — nenhum dos dois batia com a condição,
                                  então quem tinha áudio antigo travado não via nenhum jeito de
                                  reprocessar pelo painel. */}
                              {(msg.text?.includes('Não foi possível transcrever') || msg.text === '🎤 Transcrevendo áudio...' || msg.text === '🎤 Áudio enviado') && (selectedLead as any)?.isReal && (
                                <button
                                  type="button"
                                  onClick={() => handleRetryTranscription(msg)}
                                  disabled={retryingTranscriptionId === msg.id}
                                  className="flex items-center gap-1.5 text-[10px] font-semibold text-amber-300 hover:text-amber-200 disabled:opacity-50 cursor-pointer mt-1"
                                >
                                  <RefreshCw className={`w-3 h-3 ${retryingTranscriptionId === msg.id ? 'animate-spin' : ''}`} />
                                  {retryingTranscriptionId === msg.id ? 'Tentando transcrever...' : 'Tentar transcrever de novo'}
                                </button>
                              )}
                            </div>
                          )}

                          {/* Image Message Type — imagem rente às bordas do balão
                              (igual ao WhatsApp real), sem margem interna; a legenda
                              (quando tem) fica numa faixa com padding própria abaixo,
                              com o horário flutuando no final dela. overflow-hidden no
                              balão (acima) já corta os cantos da imagem no formato
                              certo — não precisa de rounded-* na própria img. */}
                          {msg.type === 'image' && (
                            <div className="min-w-[200px]">
                              {msg.mediaUrl && (
                                <div
                                  onClick={() => setViewImageUrl(msg.mediaUrl || null)}
                                  className="relative group cursor-pointer"
                                >
                                  <img
                                    src={msg.mediaUrl}
                                    alt={isSpanish ? 'Imagen del lead' : 'Imagem do lead'}
                                    className="w-full h-44 object-cover group-hover:scale-105 transition-transform duration-300"
                                  />
                                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white text-xs font-semibold">
                                    <ImageIcon className="w-4 h-4 mr-1" /> Ampliar
                                  </div>
                                </div>
                              )}
                              {/* Achado ao vivo: imagens que O PRÓPRIO operador enviava (upload
                                  pelo painel, POST /send-media) nunca apareciam — RealClientImage
                                  só carregava pra mensagens do lead (msg.sender === 'lead'), então
                                  uma imagem nossa sem mediaUrl caía direto no fallback de texto puro
                                  ("📎 nome-do-arquivo.png"), sem preview nenhum. GET /api/media/:messageId
                                  já serve mídia enviada nos dois sentidos (ver /send-media em
                                  conversations.ts, que salva sob o mesmo messageId da mensagem) — só
                                  faltava carregar pro sender 'agent' também. */}
                              {!msg.mediaUrl && (selectedLead as any)?.isReal && (
                                <RealClientImage messageId={msg.id} phone={selectedLead.phone} retryableSource={msg.sender === 'lead'} mediaStatus={msg.mediaStatus} onOpen={setViewImageUrl} />
                              )}
                              <p className="text-xs px-2.5 pt-1.5 pb-2.5">
                                {msg.text}
                                {timeFooter}
                              </p>
                            </div>
                          )}

                          {/* File Document Type — vídeos mandados pelo agente (exemplo de
                              produto, mensagem de primeiro contato) usam type:'file' por
                              não existir um MessageType próprio pra vídeo (ver
                              runMidiaTool/firstContactMessage.ts) — mostrar "Documento PDF"
                              pra um vídeo é enganoso (achado real: gerou dúvida se o vídeo
                              tinha ido mesmo ou virado um arquivo/documento de verdade), daí
                              o isVideo abaixo (detecta pelo prefixo 🎥 do texto). Documento
                              de verdade (PDF/catálogo) continua só com o card estático — sem
                              preview real, igual sempre foi. */}
                          {msg.type === 'file' && (() => {
                            const isVideo = msg.text?.trimStart().startsWith('🎥');
                            // Preview de vídeo de verdade só existe pra lead real (mensagens
                            // do mock não têm messageId de banco pra buscar em /api/media).
                            if (isVideo && (selectedLead as any)?.isReal) {
                              return (
                                <div className="space-y-1.5 min-w-[220px]">
                                  {mediaSenderLabel && <div className="px-2.5 pt-2.5">{mediaSenderLabel}</div>}
                                  <RealClientVideo messageId={msg.id} />
                                  <p className="text-xs">{msg.text}</p>
                                </div>
                              );
                            }
                            return (
                              <div className={`px-2.5 pb-2.5 space-y-1 min-w-[200px] ${hasHeaderContent ? '' : 'pt-2.5'}`}>
                                <div className="flex items-center space-x-2 bg-slate-950/40 p-2.5 rounded-lg border border-white/10">
                                  {isVideo ? (
                                    <Video className="w-5 h-5 text-emerald-400 flex-shrink-0" />
                                  ) : (
                                    <FileText className="w-5 h-5 text-emerald-400 flex-shrink-0" />
                                  )}
                                  <div className="flex-1 min-w-0">
                                    {isVideo && mediaSenderLabel}
                                    <span className="text-[11px] font-bold truncate block">
                                      {isVideo ? 'Vídeo enviado' : msg.fileName || 'documento.pdf'}
                                    </span>
                                    <span className="text-[9px] opacity-75">{isVideo ? 'Vídeo' : 'Documento PDF'}</span>
                                  </div>
                                </div>
                                <p className="text-xs">
                                  {msg.text}
                                  {timeFooter}
                                </p>
                              </div>
                            );
                          })()}

                          {/* Regular Text Message */}
                          {msg.type === 'text' && (
                            <p className={`px-2.5 pb-2.5 leading-relaxed whitespace-pre-wrap ${hasHeaderContent ? '' : 'pt-2.5'}`}>
                              {msg.text}
                              {timeFooter}
                            </p>
                          )}

                          {msg.sendFailed && (
                            <div className="flex items-center gap-1 text-[10px] font-bold text-rose-300 bg-rose-950/60 border border-rose-700/60 rounded-lg px-2 py-1 mx-2.5 mb-2.5">
                              <AlertCircle className="w-3 h-3 flex-shrink-0" />
                              <span>Falha no envio — o cliente NÃO recebeu isto.</span>
                            </div>
                          )}
                        </div>
                        </div>
                      </React.Fragment>
                    );
                  })
                ) : (
                  <div className="text-center py-12 text-slate-500 text-xs">
                    {isSpanish ? 'No hay mensajes registrados en esta conversación.' : 'Nenhuma mensagem registrada nesta conversa.'}
                  </div>
                )}
                <div ref={messagesEndRef} />
                <audio ref={realAudioRef} className="hidden" />
              </div>

              {!isAtLatestMessage && (
                <button
                  type="button"
                  onClick={() => scrollToLatestMessage('smooth')}
                  aria-label={
                    newMessagesWhileAway > 0
                      ? `${newMessagesWhileAway} ${isSpanish ? 'nuevas' : 'novas'} ${isSpanish ? 'mensajes' : 'mensagens'}. ${isSpanish ? 'Ir al último mensaje' : 'Ir para a última mensagem'}`
                      : (isSpanish ? 'Ir al último mensaje' : 'Ir para a última mensagem')
                  }
                  title={isSpanish ? 'Ir al último mensaje' : 'Ir para a última mensagem'}
                  className="absolute bottom-4 right-4 z-20 flex min-h-10 min-w-10 items-center justify-center gap-1 rounded-full border border-slate-600 bg-[#202c33]/95 px-2 text-slate-100 shadow-xl shadow-black/30 backdrop-blur transition-all hover:-translate-y-0.5 hover:border-emerald-400 hover:bg-[#26343c] focus:outline-none focus:ring-2 focus:ring-emerald-400/70"
                >
                  <ArrowDown className="h-4 w-4" />
                  {newMessagesWhileAway > 0 && (
                    <span className="min-w-5 rounded-full bg-emerald-500 px-1.5 py-0.5 text-[9px] font-extrabold leading-none text-slate-950">
                      {newMessagesWhileAway > 99 ? '99+' : newMessagesWhileAway}
                    </span>
                  )}
                </button>
              )}
              </div>

              {/* WhatsApp Web Bottom Simulation Control & Input Bar —
                  rodapé sem caixa escura própria (pedido direto,
                  29/08/2026: "tira o fundo escuro do rodapé, ajusta a
                  posição da caixa de texto está alta"): antes existia uma
                  fileira inteira separada (fundo `#202c33`) só pra
                  respostas rápidas/foto/vídeo/simular, empurrando a caixa
                  de texto pra baixo. Essa fileira só sobrevive pra
                  conversas de teste/demo (troca "enviar como" + simular
                  imagem/PDF); numa conversa real ela some e os ícones que
                  sobram entram direto na linha de composição abaixo. */}
              {/* TASK-0184: mesmo raciocínio do cabeçalho acima — o padding
                  inferior do .app-main que sumiu no mobile também cobria a
                  barra de gestos do iOS/Android por baixo da caixa de
                  texto/mic. paddingBottom: env(safe-area-inset-bottom)
                  resolve pra 0 fora desse contexto. */}
              <div className="shrink-0 p-2 space-y-1.5" style={{ paddingBottom: modernKeyboardOpen ? '0.5rem' : 'calc(0.5rem + env(safe-area-inset-bottom))' }}>
                {modernMobile && !modernKeyboardOpen && (selectedLead as any)?.isReal && ((onGoToAgenda && !paymentAppointment) || onGoToCrm) &&
                  <div className="flex justify-end">
                    {onGoToAgenda && !paymentAppointment
                      ? <button type="button" className="min-h-10 rounded-lg bg-[#172841] px-3 text-xs font-semibold text-emerald-200" onClick={() => setIsManualAppointmentModalOpen(true)}>
                        Agendar</button>
                      : <button type="button" className="min-h-10 rounded-lg bg-[#172841] px-3 text-xs font-semibold text-emerald-200"
                        onClick={() => setFollowUpContact({ phone: selectedLead.phone, name: selectedLead.name, tenantId: activeTenant.id })}>
                        {isSpanish ? 'Marcar seguimiento' : 'Marcar retorno'}</button>}
                  </div>}


                {!(selectedLead as any)?.isReal && (
                  <div className="flex items-center justify-between text-xs px-1">
                    <div className="flex items-center space-x-1 bg-[#111b21]/80 p-1 rounded-lg">
                      <span className="text-[10px] text-slate-400 font-bold px-1">{isSpanish ? 'Enviar como:' : 'Enviar como:'}</span>
                      <button
                        type="button"
                        onClick={() => setSenderRole('lead')}
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                          senderRole === 'lead' ? 'bg-amber-500 text-slate-950' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        <User className="w-3 h-3 inline mr-1" />
                        {isSpanish ? 'Cliente' : 'Cliente'}
                      </button>
                      <button
                        type="button"
                        onClick={() => setSenderRole('agent')}
                        className={`px-2 py-0.5 rounded-lg text-[10px] font-bold transition-all cursor-pointer ${
                          senderRole === 'agent' ? 'bg-emerald-500 text-slate-950' : 'text-slate-400 hover:text-white'
                        }`}
                      >
                        <UserCheck className="w-3 h-3 inline mr-1" />
                        Atendente
                      </button>
                    </div>

                    {/* Botões de SIMULAÇÃO (lead/agente fake) — só existem em
                        conversas de teste/demo; numa conversa real o clipe de
                        anexo da linha de composição já cobre o envio de
                        verdade via Meta Cloud API. */}
                    <div className="flex items-center space-x-0.5">
                      <button
                        type="button"
                        onClick={handleSendSampleImage}
                        className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                        title="Simular Envio de Imagem (conversa de teste)"
                      >
                        <ImageIcon className="w-5 h-5" />
                      </button>

                      <button
                        type="button"
                        onClick={handleSendSampleFile}
                        className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
                        title="Simular Envio de PDF (conversa de teste)"
                      >
                        <Paperclip className="w-5 h-5" />
                      </button>
                    </div>
                  </div>
                )}

                {/* Aviso de resposta automática em andamento (pedido real, 20/08/2026):
                    o "digitando..." do header só aparece pro lead no WhatsApp — aqui é o
                    equivalente pro operador, pra saber que uma resposta está a caminho
                    (ou que falhou e foi escalada) sem precisar adivinhar. Ver
                    aiReplyStatusByPhone acima. */}
                {(selectedLead as any).isReal && aiReplyStatusByPhone[selectedLead.phone] === 'generating' && (
                  <div className="flex items-center gap-2 bg-emerald-950/40 border border-emerald-800/40 rounded-lg px-3 py-1.5 text-[11px] text-emerald-300">
                    <Loader2 className="w-3.5 h-3.5 animate-spin flex-shrink-0" />
                    <span>{interpolate(t('chatAiGeneratingReply'), { name: selectedLead.name })}</span>
                  </div>
                )}
                {(selectedLead as any).isReal && aiReplyStatusByPhone[selectedLead.phone] === 'awaiting_human' && (
                  <div className="flex items-center gap-2 bg-amber-950/40 border border-amber-800/40 rounded-lg px-3 py-1.5 text-[11px] text-amber-200">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{t('chatTransferredToHuman')}</span>
                  </div>
                )}
                {(selectedLead as any).isReal && aiReplyStatusByPhone[selectedLead.phone] === 'delivery_failed' && (
                  <div className="flex items-center gap-2 bg-rose-950/40 border border-rose-800/40 rounded-lg px-3 py-1.5 text-[11px] text-rose-300">
                    <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" />
                    <span>{t('chatDeliveryFailed')}</span>
                  </div>
                )}

                {/* Status da Janela de 24h — a restrição de "só modelo aprovado"
                    é uma regra da API oficial da Meta, não existe no canal
                    Evolution (Baileys/QR code) nem no Instagram DM. Achado
                    real de auditoria: esta faixa tratava qualquer canal como
                    se tivesse a mesma restrição, mostrando "precisa de WABA"
                    até pra conversas Evolution que nunca tiveram (nem
                    precisam de) WABA nenhum. `phoneNumberId` só é preenchido
                    em conversas do canal Meta (ver conversationStore.ts) —
                    é o sinal que já existe pra distinguir os dois casos. */}
                {selectedLead && (() => {
                  const serviceWindow = visibleContactContext?.serviceWindow;
                  const { isWindowOpen } = getLiveServiceWindowStatus(serviceWindow);
                  const isMetaChannel = Boolean((selectedLead as any).phoneNumberId);

                  {/* TASK-0258 (pedido direto): janela aberta e sem ação
                      pendente não precisa de card de linha inteira — esse
                      mesmo sinal (aberta, quantas horas faltam) já aparece
                      como badge pequeno no cabeçalho da conversa, ao lado do
                      telefone. O card cheio com botão continua exatamente
                      como antes pros 3 casos que pedem decisão do operador
                      (janela fechada). */}
                  if (isWindowOpen) return null;
                  if (!isMetaChannel && dismissedReengagementWarningPhones.has(selectedLead.phone)) return null;

                  return (
                    <div className="flex items-center justify-between px-3 py-1.5 bg-[#111b21] rounded-xl border border-slate-800 text-[11px] mb-1">
                      {!isMetaChannel ? (
                        // Achado real (bug reportado, print anotado): o layout
                        // era uma única linha (`flex items-center
                        // justify-between`) sem `flex-wrap`/`min-w-0` — no
                        // mobile, o texto e os botões brigavam pelo mesmo
                        // espaço horizontal e o texto acabava quebrando
                        // palavra por palavra. Agora empilha (texto em cima,
                        // botões embaixo) até `sm`, e só vira uma linha só em
                        // telas largas o bastante pra caber os dois.
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between w-full">
                          <div className="flex items-start gap-1.5 text-amber-400/90 font-semibold min-w-0" title={t('chatInactiveContactWarningTitle')}>
                            <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                            <span className="min-w-0">{interpolate(t('chatInactiveContactWarningText'), { name: selectedLead.name })}</span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0 self-end sm:self-auto">
                            <button
                              type="button"
                              disabled={isGeneratingReengagement}
                              onClick={() => void handleDraftReengagementMessage(selectedLead)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-60 disabled:cursor-wait text-white font-bold rounded-lg text-xs transition-colors flex items-center gap-1 cursor-pointer"
                            >
                              <Sparkles className="w-3 h-3" />
                              {isGeneratingReengagement ? (isSpanish ? 'Generando...' : 'Gerando...') : t('chatSuggestResumeMessage')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setDismissedReengagementWarningPhones((prev) => new Set(prev).add(selectedLead.phone))}
                              title={t('chatCloseWarningTitle')}
                              className="p-1 text-slate-500 hover:text-white rounded-lg cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ) : isReopenBlockedByWaba ? (
                        <div className="flex items-center gap-1.5 text-amber-400 font-semibold" title={t('chatWabaSupportTitle')}>
                          <Lock className="w-3.5 h-3.5 shrink-0" />
                          <span>{t('chatWabaClosedText')}</span>
                        </div>
                      ) : (
                        <div className="flex items-center justify-between w-full">
                          <div className="flex items-center gap-1.5 text-amber-400 font-semibold">
                            <Lock className="w-3.5 h-3.5" />
                            <span>{t('chatWindowClosedText')}</span>
                          </div>
                          <button
                            type="button"
                            onClick={() => setIsReopenModalOpen(true)}
                            className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white font-bold rounded-lg text-xs transition-colors flex items-center gap-1 shrink-0 cursor-pointer"
                          >
                            <Sparkles className="w-3 h-3" />
                            {t('chatReopenConversationButton')}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Reply Preview Bar — mesma ideia do WhatsApp: mostra o que está sendo respondido acima do campo de texto */}
                {replyingTo && (
                  <div className="flex items-center justify-between bg-[#111b21] border-l-4 border-emerald-500 rounded-lg px-3 py-1.5">
                    <div className="min-w-0">
                      <div className="text-[10px] font-bold text-emerald-400 truncate">
                        {`${t('chatReplyingToLabel')} ${replyingTo.sender === 'lead' ? selectedLead.name : t('chatYou')}`}
                      </div>
                      <div className="text-[11px] text-slate-300 truncate">
                        {replyingTo.text || (replyingTo.type === 'image' ? t('chatReplyImageLabel') : replyingTo.type === 'audio' ? t('chatReplyAudioLabel') : replyingTo.type === 'file' ? t('chatReplyFileLabel') : '')}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      className="p-1 text-slate-400 hover:text-white rounded-lg cursor-pointer flex-shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* TASK-0259 (pedido direto): o aviso de assunção de controle
                    deixou de ser um parágrafo fixo permanente (poluía a
                    tela em toda conversa) e virou este banner discreto, que
                    aparece só na primeira vez que o operador toca no campo
                    de digitação (`handleComposerFirstFocus`, flag salva em
                    localStorage — mesmo padrão de "não mostrar de novo" já
                    usado nas sugestões de etiqueta) e some sozinho depois
                    de alguns segundos. */}
                {showComposerHint && (
                  <div className="flex items-center gap-1.5 bg-[#111b21] border border-slate-800 rounded-lg px-3 py-1.5 text-[10px] text-slate-400 animate-pop-in">
                    <span className="w-1.5 h-1.5 rounded-full bg-amber-400/80 shrink-0" />
                    <span className="flex-1">{isSpanish
                      ? 'Al enviar, asumes esta conversación: el agente deja de responder aquí hasta que la devuelvas. Las demás siguen normales.'
                      : 'Ao enviar, você assume esta conversa: o agente para de responder aqui até você devolver. As outras seguem normais.'}</span>
                    <button
                      type="button"
                      onClick={() => setShowComposerHint(false)}
                      className="p-0.5 text-slate-500 hover:text-white rounded cursor-pointer shrink-0"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                )}

                {/* WhatsApp Style Text Input Form */}
                {/* Achado real, 29/08/2026 (pedido do dono do produto,
                    comparação lado a lado com o app real): a caixa de texto
                    e os ícones estavam menores que o WhatsApp de verdade.
                    Ícones 20px -> 24px (w-5 -> w-6), campo de texto
                    text-xs/py-2.5 -> text-sm/py-3 (fonte e altura mais
                    perto do real), botão de enviar/mic 36px -> 44px
                    (w-9 -> w-11, ícone w-4 -> w-5) — mesma proporção do
                    círculo verde do WhatsApp. */}
                {/* space-x-1 (não -2) e min-w-0 na caixa de texto: sem
                    isso o <input> segura sua largura mínima padrão do
                    navegador e empurra tudo que vem depois (respostas
                    rápidas, mic/enviar) pra fora da tela em telas
                    estreitas — bug real reportado pelo dono do produto,
                    29/08/2026, print mostrando os ícones sumidos à
                    direita. Cada ícone fixo leva `flex-shrink-0` pra só o
                    campo de texto encolher. */}
                {pendingAudioPreview ? (
                  // Prévia da gravação (achado real, 29/08/2026): o áudio só
                  // sai pro WhatsApp quando o operador confirma aqui — nada
                  // de envio automático ao parar de gravar.
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleDiscardRecordedAudio}
                      disabled={isSendingRecordedAudio}
                      className="p-2 text-red-400 hover:text-red-300 rounded-full transition-colors cursor-pointer flex-shrink-0 disabled:opacity-50"
                      title={t('chatDiscardRecordingTitle')}
                    >
                      <Trash2 className="w-5 h-5" />
                    </button>
                    <audio controls src={pendingAudioPreview.url} className="flex-1 min-w-0 h-9" />
                    <button
                      type="button"
                      onClick={handleSendRecordedAudio}
                      disabled={isSendingRecordedAudio}
                      className="w-9 h-9 rounded-full bg-emerald-500 hover:bg-emerald-600 text-slate-950 flex items-center justify-center transition-all cursor-pointer flex-shrink-0 disabled:opacity-50"
                      title={interpolate(t('chatSendAudioToTitle'), { name: recordingForLeadName })}
                    >
                      {isSendingRecordedAudio ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4 ml-0.5" />}
                    </button>
                  </div>
                ) : (
                <form onSubmit={handleSendTextMessage} className="flex items-end space-x-1">
                  {/* TASK-0187 (pedido direto, 01/09/2026, comparação lado a
                      lado com o WhatsApp Business real): emoji, texto e
                      anexo agora vivem dentro da MESMA caixa arredondada —
                      igual ao WhatsApp, onde só o microfone/enviar fica de
                      fora. Antes emoji e anexo eram botões soltos ANTES da
                      caixa; o anexo também mudou de lado (esquerda ->
                      direita, mesma posição do clipe no WhatsApp real). */}
                  <div className="flex-1 min-w-0 flex items-end gap-0.5 bg-[#2a3942] rounded-3xl pl-1 pr-1">
                    <div className="relative flex-shrink-0">
                      <button
                        type="button"
                        onClick={() => setShowComposerEmojiPicker((v) => !v)}
                        className="p-2 text-slate-400 hover:text-white rounded-full transition-colors cursor-pointer"
                        title={t('chatEmojiTitle')}
                      >
                        <Smile className="w-5 h-5" />
                      </button>
                      {showComposerEmojiPicker && (
                        <>
                          <div className="fixed inset-0 z-40" onClick={() => setShowComposerEmojiPicker(false)} />
                          <div className="absolute bottom-full left-0 mb-2 z-50 w-64 max-h-56 overflow-y-auto bg-[#233138] border border-slate-700 rounded-xl shadow-2xl p-2 grid grid-cols-8 gap-0.5 origin-bottom-left animate-pop-in">
                            {COMPOSER_EMOJIS.map((emoji, idx) => (
                              <button
                                key={`${emoji}-${idx}`}
                                type="button"
                                onClick={() => setInputMessage((prev) => prev + emoji)}
                                className="text-lg hover:bg-white/10 rounded p-1 cursor-pointer"
                              >
                                {emoji}
                              </button>
                            ))}
                          </div>
                        </>
                      )}
                    </div>

                    {/* <textarea> em vez de <input> — cresce com o texto até
                        um teto de 120px (mesma sensação do WhatsApp real:
                        mais espaço aparente pra digitar, sem rolar por
                        dentro de uma caixa de altura fixa). Enter envia,
                        Shift+Enter quebra linha — mesmo atalho do WhatsApp.
                        `bg-transparent` porque a cor de fundo agora é da
                        caixa inteira (div pai), não mais dela sozinha. */}
                    <textarea
                      ref={composerTextareaRef}
                      rows={1}
                      placeholder={
                        senderRole === 'lead'
                          ? (isSpanish ? `Mensaje de ${selectedLead.name}...` : `Mensagem de ${selectedLead.name}...`)
                          : 'Digitar resposta...'
                      }
                      value={inputMessage}
                      onChange={(e) => setInputMessage(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleSendTextMessage();
                        }
                      }}
                      onFocus={() => { if (modernMobile) setComposerFocused(true); handleComposerFirstFocus(); }}
                      onBlur={() => { if (modernMobile) setComposerFocused(false); }}
                      className="atendimento-composer-textarea flex-1 min-w-0 bg-transparent text-sm text-[#e9edef] placeholder-slate-400 py-2.5 leading-6 resize-none overflow-y-auto focus:outline-none"
                      style={{ maxHeight: '120px' }}
                    />

                    {/* Anexo — pedido direto (TASK-0184/0187, comparação lado
                        a lado com o WhatsApp Business real): o clipe de
                        anexo real e os dois <select> de foto/vídeo de
                        exemplo viviam como 3 ícones soltos disputando espaço
                        na linha de composição. Agora é um único menu, com o
                        clipe como gatilho — igual ao WhatsApp real, que
                        também agrupa Documento/Câmera/Galeria atrás de um
                        clipe só, do lado direito da caixa. Painel do menu
                        (ver mais abaixo, fora do <form>) — pedido direto,
                        04/09/2026, com print do WhatsApp real: o painel
                        aparece ABAIXO da caixa de texto, não acima; por isso
                        virou um painel no fluxo normal do documento (depois
                        do form), não um popup `absolute` ancorado neste
                        botão. */}
                    <button
                      type="button"
                      onClick={() => setShowAttachMenu((v) => !v)}
                      className="p-2 text-slate-400 hover:text-white rounded-full transition-colors cursor-pointer flex-shrink-0"
                      title={isSpanish ? 'Adjuntar' : 'Anexar'}
                    >
                      <Paperclip className="w-5 h-5" />
                    </button>
                  </div>
                  <input type="file" ref={fileInputRef} className="hidden" accept="image/*,application/pdf" onChange={handleRealFileSelect} />

                  {/* Respostas rápidas — recurso próprio do Universo, sem
                      equivalente no WhatsApp real; continua fora da caixa,
                      entre ela e o botão de mic/enviar (pedido direto,
                      29/08/2026: "msg rápida para Caixa de texto lado
                      direito discreto"). */}
                  <div className="flex-shrink-0">
                    <QuickRepliesMenu
                      quickReplies={quickReplies}
                      isSpanish={isSpanish}
                      saving={quickRepliesSaving}
                      onSelect={setInputMessage}
                      onCreate={handleCreateQuickReply}
                      onUpdate={handleUpdateQuickReply}
                      onDelete={handleDeleteQuickReply}
                      compact
                    />
                  </div>

                  {/* Mic/Enviar — mesmo padrão do WhatsApp real: sem texto
                      digitado, o botão do rodapé grava áudio; com texto,
                      vira o botão de enviar (pedido direto, 29/08/2026:
                      "áudio pode virar um ícone discreto igual o do
                      WhatsApp"). */}
                  {inputMessage.trim() ? (
                    <button
                      type="submit"
                      className="w-11 h-11 rounded-full bg-emerald-500 hover:bg-emerald-600 text-slate-950 flex items-center justify-center transition-all cursor-pointer flex-shrink-0"
                    >
                      <Send className="w-5 h-5 ml-0.5" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => (selectedLead as any)?.isReal ? handleToggleRealRecording() : handleSendAudioNote()}
                      className={`w-11 h-11 rounded-full flex items-center justify-center transition-all cursor-pointer flex-shrink-0 ${
                        isRecordingReal ? 'bg-red-500/20 text-red-300 animate-pulse' : 'bg-emerald-500 hover:bg-emerald-600 text-slate-950'
                      }`}
                      title={
                        isRecordingReal
                          ? `Gravando pra ${recordingForLeadName} — clique aqui (em qualquer conversa) pra parar`
                          : (selectedLead as any)?.isReal ? 'Gravar áudio real' : 'Simular Envio de Áudio'
                      }
                    >
                      <Mic className="w-5 h-5" />
                    </button>
                  )}
                </form>
                )}
                {/* Painel de anexos — pedido direto (04/09/2026, com print
                    do menu de anexos real do WhatsApp): fica ABAIXO da
                    caixa de texto, não flutuando por cima dela — por isso
                    vive aqui, como irmão do <form> acima (fluxo normal do
                    documento, empurra a lista de mensagens pra cima, exatamente
                    como o WhatsApp real faz), em vez de um popup `absolute`
                    ancorado no botão do clipe. Reaproveita `renderToolTile`
                    (mesmo helper da gaveta "Ferramentas", TASK-0282).
                    TASK-0299 (pedido direto, print real): o cartão arredondado
                    com borda própria (`rounded-2xl border`) flutuava com
                    margem visível dos dois lados da tela — `-mx-2` cancela
                    exatamente o `p-2` do wrapper pai (mesmo passo de 0.5rem
                    do Tailwind), deixando o painel rente às laterais reais
                    da tela ("borda a borda"), sem borda nem cantos
                    arredondados nas laterais. */}
                {showAttachMenu && (
                  <div className="-mx-2 bg-[#233138] p-3 animate-page-enter">
                    <div className="grid grid-cols-4 gap-3">
                      {renderToolTile({
                        key: 'attach-document',
                        icon: <FileText className="h-5 w-5" />,
                        label: isSpanish ? 'Documento' : 'Documento',
                        onClick: () => {
                          setShowAttachMenu(false);
                          if ((selectedLead as any).isReal && fileInputRef.current) {
                            fileInputRef.current.accept = '.pdf,.doc,.docx,.xls,.xlsx,application/pdf';
                            fileInputRef.current.click();
                          } else {
                            handleSendSampleFile();
                          }
                        },
                      })}
                      {renderToolTile({
                        key: 'attach-photo',
                        icon: <ImageIcon className="h-5 w-5" />,
                        label: isSpanish ? 'Fotos' : 'Fotos',
                        onClick: () => {
                          setShowAttachMenu(false);
                          if ((selectedLead as any).isReal && fileInputRef.current) {
                            fileInputRef.current.accept = 'image/*';
                            fileInputRef.current.click();
                          } else {
                            handleSendSampleFile();
                          }
                        },
                      })}
                      {/* Localização e Dados da conta (pedido direto,
                          04/09/2026): mensagens prontas que o operador manda
                          manualmente quando o cliente pede — mesmo padrão,
                          nunca inventam nada, só aparecem quando o tenant
                          configurou o texto na Base de Conhecimento. */}
                      {knowledgeBase.locationMapsUrl && renderToolTile({
                        key: 'attach-location',
                        icon: <MapPin className="h-5 w-5" />,
                        label: isSpanish ? 'Ubicación' : 'Localização',
                        onClick: () => {
                          setShowAttachMenu(false);
                          void handleSendTextMessage(undefined, knowledgeBase.locationMapsUrl);
                        },
                      })}
                      {knowledgeBase.paymentDetailsText && renderToolTile({
                        key: 'attach-payment-details',
                        icon: <Wallet className="h-5 w-5" />,
                        label: isSpanish ? 'Datos de pago' : 'Dados da conta',
                        onClick: () => {
                          setShowAttachMenu(false);
                          void handleSendTextMessage(undefined, knowledgeBase.paymentDetailsText);
                        },
                      })}
                      {/* TASK-0299 (pedido direto, print real): antes 1 ícone
                          POR PRODUTO com foto de exemplo cadastrada (lista
                          crescia sem teto) — agora 1 ícone só, que expande a
                          lista de produtos logo abaixo da grade (fora dela,
                          não um popover ancorado: um popover de largura fixa
                          poderia estourar a tela já que este ícone pode cair
                          em qualquer coluna da grade, inclusive a última). */}
                      {(selectedLead as any)?.isReal && knowledgeBase.products.some((p) => p.exampleImageId || p.exampleImageBase64) && renderToolTile({
                        key: 'attach-example-photo',
                        icon: <ImageIcon className="h-5 w-5" />,
                        label: isSpanish ? 'Foto de ejemplo' : 'Foto de exemplo',
                        active: expandedExampleMedia === 'photo',
                        onClick: () => setExpandedExampleMedia((v) => (v === 'photo' ? null : 'photo')),
                      })}
                      {(selectedLead as any)?.isReal && knowledgeBase.products.some((p) => p.exampleVideoId) && renderToolTile({
                        key: 'attach-example-video',
                        icon: <Video className="h-5 w-5" />,
                        label: isSpanish ? 'Video de ejemplo' : 'Vídeo de exemplo',
                        active: expandedExampleMedia === 'video',
                        onClick: () => setExpandedExampleMedia((v) => (v === 'video' ? null : 'video')),
                      })}
                    </div>

                    {expandedExampleMedia === 'photo' && (
                      <div className="mt-3 space-y-1">
                        {knowledgeBase.products.filter((p) => p.exampleImageId || p.exampleImageBase64).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => { setExpandedExampleMedia(null); setShowAttachMenu(false); handleSendExamplePhoto(p.name); }}
                            className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                          >
                            <ImageIcon className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">{p.name}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {expandedExampleMedia === 'video' && (
                      <div className="mt-3 space-y-1">
                        {knowledgeBase.products.filter((p) => p.exampleVideoId).map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => { setExpandedExampleMedia(null); setShowAttachMenu(false); handleSendExampleVideo(p.name); }}
                            className="w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-slate-200 hover:bg-slate-700/60 transition-colors cursor-pointer"
                          >
                            <Video className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">{p.name}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="bg-[#0b141a] p-12 text-center text-slate-500 text-xs">
              {t('selectConversation')}
            </div>
          )}
        </div>

        {/* ========================================== */}
        {/* COLUMN 3: Painel contextual do contato e IA (Referência 1) */}
        {/* ========================================== */}
        {showRightPanel && (
          <div className="atendimento-analysis-panel hidden lg:flex lg:col-span-3 border-l border-slate-800/45 bg-[#111b21] flex-col overflow-y-auto scrollbar-thin">
            {/* Seletor de visualização: Ficha do Contato vs Análise IA vs
                Escalonamentos (TASK-0267) */}
            <div className="flex border-b border-slate-800 bg-[#0f171d] px-3 pt-2 gap-2 shrink-0">
              {!hideContactTab && (
                <button
                  type="button"
                  onClick={() => setRightPanelTab('profile')}
                  className={`pb-2 px-2 text-xs font-bold transition-colors border-b-2 cursor-pointer ${
                    rightPanelTab === 'profile'
                      ? 'text-emerald-400 border-emerald-400'
                      : 'text-slate-400 border-transparent hover:text-slate-200'
                  }`}
                >
                  {t('chatTabContactProfile')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setRightPanelTab('analysis')}
                className={`pb-2 px-2 text-xs font-bold transition-colors border-b-2 cursor-pointer ${
                  visibleRightPanelTab === 'analysis'
                    ? 'text-emerald-400 border-emerald-400'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {t(hideContactTab ? 'chatMobileAiSheetTitle' : 'chatTabAiAnalysis')}
              </button>
              <button
                type="button"
                onClick={() => setRightPanelTab('escalations')}
                className={`pb-2 px-2 text-xs font-bold transition-colors border-b-2 cursor-pointer flex items-center gap-1 ${
                  visibleRightPanelTab === 'escalations'
                    ? 'text-emerald-400 border-emerald-400'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {isSpanish ? 'Escalamientos' : 'Escalonamentos'}
                {leadEscalationHistory.length > 0 && (
                  <span className="text-[9px] px-1.5 rounded-full bg-slate-700 text-slate-300">{leadEscalationHistory.length}</span>
                )}
              </button>
            </div>

            {visibleRightPanelTab === 'profile' ? (
              <ConversationContextSidebar
                key={`${activeTenant.id}:${selectedLead?.phone}`}
                crmScopeKey={(selectedLead as any)?.isReal ? activeTenant.id : undefined}
                contact={selectedLead ? {
                  name: selectedLead.name,
                  phone: selectedLead.phone,
                  interest: visibleContactContext?.memory ? visibleContactContext.memory.serviceInterest || undefined : selectedLead.interest || undefined,
                  nextBestAction: visibleContactContext?.memory?.nextBestAction || undefined,
                  hasBooked: Boolean(paymentAppointment) && !contactFunnelInfo.isPendingPaymentProof,
                  firstContactAt: selectedLead.messages?.[0]?.timestamp || selectedLead.timestamp,
                  notes: visibleContactContext?.memory?.conversationSummary || undefined,
                  funnelStage: {
                    name: contactFunnelInfo.funnelStageName,
                    currentStep: paymentAppointment ? (contactFunnelInfo.isPendingPaymentProof ? 4 : 5) : 3,
                    totalSteps: 5,
                  },
                  upcomingAppointments: contactFunnelInfo.upcomingAppointments,
                  payments: contactPayments,
                } : null}
                currency={activeTenant?.currency || 'PYG'}
                agentStatus={selectedLead?.aiBlockedAt ? 'paused' : 'active'}
                onToggleAgentStatus={() => selectedLead && handleUpdateConversationState(selectedLead.id, { aiBlocked: !selectedLead.aiBlockedAt })}
                onClose={() => setShowRightPanel(false)}
                onResyncAppointment={handleResyncAppointment}
                onOpenManualAppointment={(selectedLead as any)?.isReal ? () => setIsManualAppointmentModalOpen(true) : undefined}
                onRescheduleAppointment={handleRescheduleEvent}
                onRegisterPayment={financialModuleEnabled && (selectedLead as any)?.isReal ? handleOpenManualPaymentDialog : undefined}
                financeDataStatus={financeDataStatus}
                onOpenFinance={financialModuleEnabled && onOpenContactFinance && selectedLead?.isReal ? () => onOpenContactFinance(selectedLead) : undefined}
                journeyEvents={visibleContactJourney}
                isJourneyLoading={isContactJourneyLoading}
                onSaveMemory={handleSaveContactMemory}
              />
            ) : visibleRightPanelTab === 'escalations' ? (
              renderEscalationHistoryPanel()
            ) : (
              <div className="p-2.5 space-y-2.5">
                <label
                  className="inline-flex items-center gap-1.5 self-start cursor-pointer text-slate-500 hover:text-slate-400 transition-colors"
                  title={t('chatAutoAnalyzeToggleTitleDesktop')}
                >
                  <input
                    type="checkbox"
                    checked={autoAnalyze}
                    onChange={(e) => setAutoAnalyze(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="relative w-6 h-3.5 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[1px] after:start-[1px] after:bg-slate-400 after:border after:border-slate-500 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:bg-emerald-600/70 peer-checked:after:bg-white" />
                  <span className="text-[10px]">{t('chatAutoAnalyzeLabel')}</span>
                </label>
                <ConversationAnalysisPanel
                  analysis={selectedLead?.fullAnalysis}
                  isLoading={isAnalyzingConversation}
                  onReanalyze={() => selectedLead && handleAnalyzeConversation(selectedLead)}
                  onDraftSuggestedReply={handleDraftSuggestedReply}
                  leadName={selectedLead?.name || 'Lead'}
                  onSendCAPIEvent={handleDirectCAPI}
                  onGenerateReplyFromHint={handleGenerateReplyFromHint}
                  onAskAi={handleAskAi}
                  contactContext={visibleContactContext}
                  isContactContextLoading={isContactContextLoading}
                  onRefreshContactContext={() => void refreshContactContext()}
                  onSaveContactMemory={handleSaveContactMemory}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Ficha IA no mobile — painel deslizante por cima da conversa (a
          coluna 3 fica hidden abaixo do breakpoint lg).

          TASK-0251 (achado real, 03/09/2026, print do celular): o
          comentário antigo aqui dizia "mesmo componente e mesmas props do
          painel de desktop acima, só a apresentação muda" — não era
          verdade. No desktop a coluna 3 tem DUAS abas de verdade
          ("Ficha do Contato" → `ConversationContextSidebar`, perfil/etapa
          do funil/agendamentos; "Análise IA" → `ConversationAnalysisPanel`,
          que embute o "Contexto Supervisionado"/`ContactContextPanel` como
          sub-seção). A gaveta mobile só reproduzia o conteúdo da aba
          "Análise IA" — a aba "Ficha do Contato" (`ConversationContextSidebar`)
          nunca tinha sido incluída aqui, então não tinha como abrir no
          celular de jeito nenhum. Reaproveita a MESMA `rightPanelTab` do
          desktop (estado único, compartilhado) — trocar de aba aqui ou lá
          reflete no mesmo lugar quando a tela cresce. */}
      {mobileAnalysisOpen && mobileThreadOpen && selectedLead && (
        <div
          className="atendimento-analysis-drawer lg:hidden fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-sm flex items-end animate-fade-in"
          onClick={() => setMobileAnalysisOpen(false)}
        >
          <div
            className="bg-[#111b21] w-full max-h-[85vh] rounded-t-2xl border-t border-slate-800 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between p-3 border-b border-slate-800 flex-shrink-0">
              <h3 className="text-sm font-bold text-white">{t('chatMobileAiSheetTitle')}</h3>
              <button
                onClick={() => setMobileAnalysisOpen(false)}
                className="p-1 text-slate-400 hover:text-white rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {/* TASK-0251: mesmo seletor de abas do desktop ("Ficha do
                Contato" / "Análise IA"), reaproveitando `rightPanelTab`.
                TASK-0267: terceira aba "Escalonamentos" adicionada aqui e
                no desktop ao mesmo tempo, mesmo estado compartilhado. */}
            <div className="flex border-b border-slate-800 bg-[#0f171d] px-3 pt-2 gap-2 flex-shrink-0">
              {!hideContactTab && (
                <button
                  type="button"
                  onClick={() => setRightPanelTab('profile')}
                  className={`pb-2 px-2 text-xs font-bold transition-colors border-b-2 cursor-pointer ${
                    rightPanelTab === 'profile'
                      ? 'text-emerald-400 border-emerald-400'
                      : 'text-slate-400 border-transparent hover:text-slate-200'
                  }`}
                >
                  {t('chatTabContactProfile')}
                </button>
              )}
              <button
                type="button"
                onClick={() => setRightPanelTab('analysis')}
                className={`pb-2 px-2 text-xs font-bold transition-colors border-b-2 cursor-pointer ${
                  visibleRightPanelTab === 'analysis'
                    ? 'text-emerald-400 border-emerald-400'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {t(hideContactTab ? 'chatMobileAiSheetTitle' : 'chatTabAiAnalysis')}
              </button>
              <button
                type="button"
                onClick={() => setRightPanelTab('escalations')}
                className={`pb-2 px-2 text-xs font-bold transition-colors border-b-2 cursor-pointer flex items-center gap-1 ${
                  visibleRightPanelTab === 'escalations'
                    ? 'text-emerald-400 border-emerald-400'
                    : 'text-slate-400 border-transparent hover:text-slate-200'
                }`}
              >
                {isSpanish ? 'Escalamientos' : 'Escalonamentos'}
                {leadEscalationHistory.length > 0 && (
                  <span className="text-[9px] px-1.5 rounded-full bg-slate-700 text-slate-300">{leadEscalationHistory.length}</span>
                )}
              </button>
            </div>
            {visibleRightPanelTab === 'profile' ? (
              <ConversationContextSidebar
                key={`${activeTenant.id}:${selectedLead?.phone}`}
                crmScopeKey={(selectedLead as any)?.isReal ? activeTenant.id : undefined}
                contact={{
                  name: selectedLead.name,
                  phone: selectedLead.phone,
                  interest: visibleContactContext?.memory ? visibleContactContext.memory.serviceInterest || undefined : selectedLead.interest || undefined,
                  nextBestAction: visibleContactContext?.memory?.nextBestAction || undefined,
                  hasBooked: Boolean(paymentAppointment) && !contactFunnelInfo.isPendingPaymentProof,
                  firstContactAt: selectedLead.messages?.[0]?.timestamp || selectedLead.timestamp,
                  notes: visibleContactContext?.memory?.conversationSummary || undefined,
                  funnelStage: {
                    name: contactFunnelInfo.funnelStageName,
                    currentStep: paymentAppointment ? (contactFunnelInfo.isPendingPaymentProof ? 4 : 5) : 3,
                    totalSteps: 5,
                  },
                  upcomingAppointments: contactFunnelInfo.upcomingAppointments,
                  payments: contactPayments,
                }}
                currency={activeTenant?.currency || 'PYG'}
                agentStatus={(selectedLead as any)?.aiBlockedAt ? 'paused' : 'active'}
                onToggleAgentStatus={() => handleUpdateConversationState(selectedLead.id, { aiBlocked: !(selectedLead as any).aiBlockedAt })}
                onClose={() => setMobileAnalysisOpen(false)}
                onResyncAppointment={handleResyncAppointment}
                onOpenManualAppointment={(selectedLead as any)?.isReal ? () => { setMobileAnalysisOpen(false); setIsManualAppointmentModalOpen(true); } : undefined}
                onRescheduleAppointment={handleRescheduleEvent}
                onRegisterPayment={financialModuleEnabled && (selectedLead as any)?.isReal ? () => { setMobileAnalysisOpen(false); handleOpenManualPaymentDialog(); } : undefined}
                financeDataStatus={financeDataStatus}
                onOpenFinance={financialModuleEnabled && onOpenContactFinance && selectedLead?.isReal ? () => { setMobileAnalysisOpen(false); onOpenContactFinance(selectedLead); } : undefined}
                journeyEvents={visibleContactJourney}
                isJourneyLoading={isContactJourneyLoading}
                onSaveMemory={handleSaveContactMemory}
                isMobile
              />
            ) : visibleRightPanelTab === 'escalations' ? (
              renderEscalationHistoryPanel()
            ) : (
            <div className="p-3 space-y-3 overflow-y-auto">
              {/* Auto IA — mesmo toggle da coluna de desktop (ver comentário
                  lá acima), reaproveitado aqui na gaveta mobile. */}
              <label
                className="inline-flex items-center gap-1.5 cursor-pointer text-slate-500 hover:text-slate-400 transition-colors"
                title={t('chatAutoAnalyzeToggleTitleMobile')}
              >
                <input
                  type="checkbox"
                  checked={autoAnalyze}
                  onChange={(e) => setAutoAnalyze(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="relative w-6 h-3.5 bg-slate-800 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full rtl:peer-checked:after:-translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[1px] after:start-[1px] after:bg-slate-400 after:border after:border-slate-500 after:rounded-full after:h-2.5 after:w-2.5 after:transition-all peer-checked:bg-emerald-600/70 peer-checked:after:bg-white" />
                <span className="text-[10px]">{t('chatAutoAnalyzeLabel')}</span>
              </label>
              <ConversationAnalysisPanel
                analysis={selectedLead.fullAnalysis}
                isLoading={isAnalyzingConversation}
                onReanalyze={() => handleAnalyzeConversation(selectedLead)}
                onDraftSuggestedReply={handleDraftSuggestedReply}
                leadName={selectedLead.name || 'Lead'}
                onSendCAPIEvent={handleDirectCAPI}
                onGenerateReplyFromHint={handleGenerateReplyFromHint}
                onAskAi={handleAskAi}
                contactContext={visibleContactContext}
                isContactContextLoading={isContactContextLoading}
                onRefreshContactContext={() => void refreshContactContext()}
                onSaveContactMemory={handleSaveContactMemory}
              />
            </div>
            )}
          </div>
        </div>
      )}

      {/* Forward Message Modal — escolher outro lead da lista pra encaminhar */}
      <ForwardMessageModal
        message={forwardingMessage}
        leads={leads}
        excludeLeadId={selectedLead?.id}
        onForward={handleForwardMessage}
        onClose={() => setForwardingMessage(null)}
      />

      <ImageLightboxModal imageUrl={viewImageUrl} onClose={() => setViewImageUrl(null)} />

      {/* TASK-0284: modal de lançamento financeiro a partir de um comprovante
          marcado no chat — mesmo componente do Financeiro, pré-preenchido
          pela IA quando disponível. Cliente travado no contato da conversa
          (sem seletor de CRM).
          TASK-0389 (achado real, "não consigo lincar com um agendamento
          realizado"): antes só oferecia vincular quando havia um
          agendamento ainda aguardando aprovação — agora oferece pra
          QUALQUER agendamento rastreado (paymentAppointment + acesso à
          Agenda), e some enquanto o ManualAppointmentModal (aberto por
          "Registrar agora" abaixo) está no ar, pra não empilhar dois
          modais — reaparece sozinho ao fechar (paymentProofDraft nunca é
          tocado nesse meio-tempo). */}
      {paymentProofDraft && !isManualAppointmentModalOpen && (
        <TransactionDialog
          kind="income"
          leads={[]}
          lockedLead={{ name: paymentProofDraft.leadName, phone: paymentProofDraft.leadPhone }}
          currency={activeTenant?.currency || 'PYG'}
          isSpanish={isSpanish}
          onClose={() => setPaymentProofDraft(null)}
          onSubmit={savePaymentProofTransaction}
          submitting={submittingPaymentProof}
          initialValues={{
            description: paymentProofDraft.extraction?.bankOrApp
              ? `Comprovante recebido — ${paymentProofDraft.extraction.bankOrApp}`
              : paymentProofDraft.messageId
                ? 'Comprovante recebido no WhatsApp'
                : undefined,
            amount: paymentProofDraft.extraction?.amount ?? undefined,
            paymentMethod: paymentProofDraft.extraction?.method ?? undefined,
          }}
          linkableAppointment={
            paymentAppointment && !!onGoToAgenda
              ? { eventId: paymentAppointment.eventId, summary: paymentAppointment.summary, startIso: paymentAppointment.startIso }
              : null
          }
          onRegisterAppointment={!!onGoToAgenda ? () => setIsManualAppointmentModalOpen(true) : undefined}
        />
      )}

      {/* Add New Lead Modal */}
      <AddLeadModal
        isOpen={showAddLead}
        name={newLeadName}
        onNameChange={setNewLeadName}
        phone={newLeadPhone}
        onPhoneChange={setNewLeadPhone}
        text={newLeadText}
        onTextChange={setNewLeadText}
        isGenerating={isGeneratingLead}
        onSubmit={handleAddNewLead}
        onClose={() => setShowAddLead(false)}
      />

      {followUpContact && followUpContact.tenantId === activeTenant.id && modernMobile && onGoToCrm && <dialog
        ref={node => { if (node && !node.open) node.showModal(); }}
        onCancel={() => setFollowUpContact(null)}
        aria-labelledby="chat-manual-follow-up-title"
        className="m-auto max-h-[calc(var(--real-vh,100dvh)-1.5rem)] w-[min(calc(100%-1.5rem),25rem)] overflow-y-auto rounded-xl border border-slate-700 bg-slate-950 p-4 text-slate-100 backdrop:bg-slate-950/70">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h3 id="chat-manual-follow-up-title" className="truncate text-sm font-bold">{isSpanish ? 'Seguimiento' : 'Retorno'} · {followUpContact.name}</h3>
          <button type="button" aria-label={isSpanish ? 'Cerrar' : 'Fechar'} onClick={() => setFollowUpContact(null)} className="grid h-10 w-10 shrink-0 place-items-center rounded-lg hover:bg-slate-800"><X className="h-4 w-4" /></button>
        </div>
        <ManualFollowUp key={followUpContact.tenantId + ':' + followUpContact.phone} phone={followUpContact.phone} isSpanish={isSpanish} />
      </dialog>}

      {/* Cadastro manual de agendamento fechado fora da IA (issue #182) */}
      <ManualAppointmentModal
        isOpen={isManualAppointmentModalOpen}
        leadName={selectedLead?.name}
        leadPhone={selectedLead?.phone}
        products={manualServiceCatalogOptions}
        serviceName={manualServiceName}
        onServiceNameChange={setManualServiceName}
        isCustomService={isManualServiceCustom}
        onIsCustomServiceChange={setIsManualServiceCustom}
        customDurationMinutes={manualCustomDurationMinutes}
        onCustomDurationMinutesChange={setManualCustomDurationMinutes}
        date={manualDate}
        onDateChange={setManualDate}
        time={manualTime}
        onTimeChange={setManualTime}
        freeSlots={manualFreeSlots}
        isLoadingFreeSlots={isLoadingManualFreeSlots}
        freeSlotsError={manualFreeSlotsError}
        notes={manualNotes}
        onNotesChange={setManualNotes}
        paymentReceived={manualPaymentReceived}
        onPaymentReceivedChange={setManualPaymentReceived}
        paymentAmountReceived={manualPaymentAmountReceived}
        onPaymentAmountReceivedChange={setManualPaymentAmountReceived}
        error={manualAppointmentError}
        isCreating={isCreatingManualAppointment}
        onSubmit={handleCreateManualAppointment}
        conflictingEvent={manualConflictingEvent}
        isLinkingConflictingEvent={isLinkingConflictingAppointment}
        onLinkConflictingEvent={handleLinkConflictingAppointment}
        onClose={() => { setIsManualAppointmentModalOpen(false); setManualAppointmentError(null); setManualConflictingEvent(null); setManualNotes(''); setManualPaymentReceived(false); setManualPaymentAmountReceived(''); setIsManualServiceCustom(false); setManualCustomDurationMinutes(''); }}
      />

      <ManageLabelsModal
        isOpen={isLabelManagerOpen}
        labels={labelCatalog}
        isLoading={isLoadingLabelCatalog}
        onRename={handleRenameLabelCatalog}
        onDelete={handleDeleteLabelCatalog}
        onClose={() => setIsLabelManagerOpen(false)}
      />

      <ContractModal
        isOpen={isContractModalOpen}
        onClose={() => setIsContractModalOpen(false)}
        buyerName={selectedLead?.name || ''}
      />

      <StatusModal
        isOpen={isStatusModalOpen}
        error={statusError}
        isPosting={isPostingStatus}
        text={statusText}
        onTextChange={setStatusText}
        backgroundColor={statusBackgroundColor}
        onBackgroundColorChange={setStatusBackgroundColor}
        imageBase64={statusImageBase64}
        imageFileName={statusImageFileName}
        onClearImage={() => { setStatusImageBase64(null); setStatusImageFileName(''); }}
        onImageSelect={handleStatusImageSelect}
        videoBase64={statusVideoBase64}
        videoFileName={statusVideoFileName}
        onClearVideo={() => { setStatusVideoBase64(null); setStatusVideoFileName(''); }}
        onVideoSelect={handleStatusVideoSelect}
        caption={statusCaption}
        onCaptionChange={setStatusCaption}
        onSubmit={handlePostStatus}
        onClose={() => { setIsStatusModalOpen(false); setStatusError(null); setStatusImageBase64(null); setStatusImageFileName(''); setStatusVideoBase64(null); setStatusVideoFileName(''); setStatusText(''); setStatusCaption(''); }}
      />

      {/* Gatilhos de texto do modo "somente anúncios" — um por linha, texto
          exato do "ice breaker" que a Meta oferece no botão do anúncio. */}
      {isAdTriggersModalOpen && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={() => setIsAdTriggersModalOpen(false)}>
          <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-lg font-bold text-white flex items-center gap-2">
              <Filter className="w-5 h-5 text-sky-400" />
              Gatilhos de Anúncio
            </h3>
            <p className="text-xs text-slate-400">
              Um texto por linha — a mensagem-modelo ("ice breaker") que a Meta oferece no botão do anúncio. Quando a primeira mensagem de um lead bate com um desses textos, o agente responde mesmo sem o dado de clique no anúncio (ctwa_clid), que a Meta quase nunca preenche.
            </p>
            <AutoResizeTextarea
              placeholder={'Me gustaría reservar un horario para el combo de cejas y labios 💕\n¡Hola! Vi el anuncio y me gustaría agendar un horario. 😊'}
              value={adTriggersDraft}
              onChange={(e) => setAdTriggersDraft(e.target.value)}
              minRows={4}
              className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded-xl text-xs text-white focus:border-sky-500 focus:outline-none"
            />
            <div className="flex justify-end space-x-2 pt-2">
              <button
                type="button"
                onClick={() => setIsAdTriggersModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-800 text-slate-300 hover:bg-slate-700 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleSaveAdTriggerMessages}
                disabled={isSavingAdTriggers}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-sky-600 hover:bg-sky-500 text-white disabled:opacity-50 shadow-md shadow-sky-950 cursor-pointer"
              >
                {isSavingAdTriggers ? (isSpanish ? 'Guardando...' : 'Salvando...') : (isSpanish ? 'Guardar' : 'Salvar')}
              </button>
            </div>
          </div>
        </div>
      )}

      {operatorFeedbackKind && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={() => setOperatorFeedbackKind(null)}>
          <form onSubmit={submitOperatorFeedback} onClick={(event) => event.stopPropagation()} className="bg-slate-900 border border-slate-700 rounded-2xl p-5 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className={`text-[10px] uppercase tracking-wider font-bold ${operatorFeedbackKind === 'bug' ? 'text-rose-300' : 'text-amber-300'}`}>Feedback supervisionado</p>
                <h3 className="text-lg font-bold text-white mt-1">{operatorFeedbackKind === 'bug' ? 'Reportar bug' : 'Sugerir melhoria'}</h3>
                <p className="text-xs text-slate-500 mt-1">{isSpanish ? 'Conversación:' : 'Conversa:'} {selectedLead?.name || selectedLead?.phone || (isSpanish ? 'no seleccionada' : 'não selecionada')}</p>
              </div>
              <button type="button" onClick={() => setOperatorFeedbackKind(null)} className="p-1.5 text-slate-400 hover:text-white rounded-lg cursor-pointer"><X className="w-4 h-4" /></button>
            </div>
            <label className="block">
              <span className="text-[11px] text-slate-400">Título</span>
              <input required value={operatorFeedbackTitle} onChange={(event) => setOperatorFeedbackTitle(event.target.value)} placeholder={operatorFeedbackKind === 'bug' ? 'Ex.: Comprovante aparece sem vínculo' : 'Ex.: Mostrar cobrança ao lado da conversa'} className="mt-1 w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-slate-200 placeholder-slate-600 focus:outline-none focus:border-emerald-500" />
            </label>
            <label className="block">
              <span className="text-[11px] text-slate-400">O que aconteceu e o que deveria acontecer?</span>
              <textarea required rows={5} value={operatorFeedbackDescription} onChange={(event) => setOperatorFeedbackDescription(event.target.value)} placeholder="Descreva o contexto para que o administrador consiga revisar depois." className="mt-1 w-full px-3 py-2.5 bg-slate-950 border border-slate-700 rounded-lg text-xs text-slate-200 placeholder-slate-600 resize-none focus:outline-none focus:border-emerald-500" />
            </label>
            <div className="flex items-center justify-between gap-3 pt-1">
              <p className="text-[10px] text-slate-500">A decisão de publicar qualquer ajuste continua com o administrador.</p>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button type="button" onClick={() => setOperatorFeedbackKind(null)} className="px-3 py-2 rounded-lg text-xs text-slate-400 hover:text-white cursor-pointer">{isSpanish ? 'Cancelar' : 'Cancelar'}</button>
                <button type="submit" disabled={isSubmittingOperatorFeedback} className={`px-3.5 py-2 rounded-lg text-xs font-bold text-white disabled:opacity-50 cursor-pointer ${operatorFeedbackKind === 'bug' ? 'bg-rose-600 hover:bg-rose-500' : 'bg-amber-600 hover:bg-amber-500'}`}>{isSubmittingOperatorFeedback ? (isSpanish ? 'Enviando...' : 'Enviando...') : (isSpanish ? 'Enviar para revisión' : 'Enviar para revisão')}</button>
              </div>
            </div>
          </form>
        </div>
      )}

      <UpcomingEventsPanel
        isOpen={isUpcomingEventsPanelOpen}
        events={upcomingEvents}
        isLoading={isLoadingUpcomingEvents}
        error={upcomingEventsError}
        onRefresh={() => fetchUpcomingEvents()}
        leads={leads}
        onCreateAdHocContactForAppointment={handleCreateAdHocContactForAppointment}
        onPickLeadForNewAppointment={handlePickLeadForNewAppointment}
        monthLabel={calendarMonthLabel}
        calendarYear={calendarMonth.year}
        calendarMonthNumber={calendarMonth.month}
        onPrevMonth={() => changeCalendarMonth(-1)}
        onNextMonth={() => changeCalendarMonth(1)}
        onToggleCompleted={handleToggleEventCompleted}
        onEditSummary={handleEditEventSummary}
        onReschedule={handleRescheduleEvent}
        onDelete={handleDeleteEvent}
        onRegisterPayment={handleRegisterEventPayment}
        onEditPayment={handleEditEventPayment}
        googleCalendarConnected={googleCalendarConnected}
        backupSheetUrl={backupSheetUrl}
      />

      {selectedLead && (
        <ReopenConversationModal
          isOpen={isReopenModalOpen}
          onClose={() => setIsReopenModalOpen(false)}
          phone={selectedLead.phone}
          contactName={selectedLead.name}
          businessName={activeTenant.name}
          suggestedService={visibleContactContext?.memory?.serviceInterest || undefined}
          onTemplateSent={() => {
            void refreshContactContext();
            if (selectedLead && (selectedLead as any).isReal) {
              void loadRealConversationHistory(selectedLead.phone, selectedLead.id);
            }
          }}
        />
      )}
    </div>
  );
};
