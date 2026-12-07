import React, { useState } from 'react';
import {
  ExternalLink,
  Copy,
  Check,
  Calendar,
  User,
  Clock,
  CheckCircle2,
  Bot,
  AlertCircle,
  X,
  RefreshCw,
  PencilLine,
  Save,
  Loader2,
  Plus,
  Pencil,
} from 'lucide-react';
import { ManualFollowUp } from './ManualFollowUp';
import type { ContactProfileData } from './ownerPanelTypes';
import { ContactJourneyTimeline } from './ContactJourneyTimeline';
import { financeDay, transactionCashDate } from '../../lib/financeDashboard';
import type { FinanceDataStatus } from '../financial/FinanceDashboard';
import type { ContactJourneyEvent } from '../../types';
import { getAgendaEventDuration, makeAgendaWallClockInterval, toAgendaWallClock } from '../../lib/agendaWallClock';

interface ConversationContextSidebarProps {
  contact: ContactProfileData | null;
  crmScopeKey?: string;
  hideContactSummary?: boolean;
  agentStatus: 'active' | 'paused' | 'restricted';
  onToggleAgentStatus?: () => void;
  onClose?: () => void;
  isMobile?: boolean;
  /** TASK-0292 (pedido direto, print: "este campo não está conectado a agenda, e eu não consigo editar pois a cliente remarcou") — o card AGENDAMENTOS é só leitura, sem jeito de corrigir um horário desatualizado quando o reagendamento aconteceu fora dos fluxos que escrevem em `appointments` (ex.: editar o evento direto no Google Calendar). Ressincroniza com o estado atual do mesmo evento (POST /api/conversations/:phone/appointment/resync). */
  onResyncAppointment?: () => Promise<void> | void;
  /** TASK-0404 (pedido direto, print anotado): "unir o ícone de agenda com a função de agenda que já temos dentro da ficha do cliente" — abre o mesmo modal de cadastro manual (agora um painel lateral) já usado no cabeçalho/menu ⋮, sem duplicar formulário. */
  onOpenManualAppointment?: () => void;
  /** TASK-0404 (pedido direto): reaproveita o MESMO endpoint já usado pelo widget de Agenda (PATCH /api/google-calendar/events/:eventId/reschedule — confirma disponibilidade, move o evento real no Google Calendar e atualiza o espelho local) — nunca uma escrita nova. Só aparece por agendamento quando `eventId` está presente (uma pré-reserva sem comprovante aprovado ainda não tem evento real pra remarcar). */
  onRescheduleAppointment?: (eventId: string, newStartIso: string, newEndIso: string) => Promise<void>;
  /** Histórico cronológico do contato (agendamentos + mudanças de estágio do CRM) — GET /api/conversations/:phone/journey, sem backfill. */
  journeyEvents?: ContactJourneyEvent[];
  isJourneyLoading?: boolean;
  /**
   * TASK-0375 (pedido direto): "Observações" aqui é o MESMO
   * `conversation_summary` já editável na Ficha IA (`ContactContextPanel`) —
   * reaproveita o mesmo endpoint (`PATCH /api/conversations/:phone/context/memory`,
   * já chamado por `handleSaveContactMemory` em `WhatsAppLeadsSim.tsx`), só
   * expõe um segundo ponto de edição inline (campo único, não o formulário
   * inteiro) pra quem está nesta aba.
   */
  onSaveMemory?: (patch: { conversationSummary?: string | null; serviceInterest?: string | null; nextBestAction?: string | null }) => Promise<void>;
  /** TASK-0410 (pedido direto: "os pagamentos desta cliente devem ficar registrados na ficha e sincronizados com o financeiro") — formata `contact.payments` (mesma FinancialTransaction real do Financeiro). Ex: "PYG"/"BRL". */
  currency?: string;
  /** Abre o mesmo TransactionDialog do Financeiro (WhatsAppLeadsSim.tsx), pré-preenchido com este contato — indisponível (undefined) quando o módulo Financeiro está desligado pro tenant ou o lead ainda não é real. */
  onRegisterPayment?: () => void;
  onOpenFinance?: () => void;
  financeDataStatus?: FinanceDataStatus;
}

export const ConversationContextSidebar: React.FC<ConversationContextSidebarProps> = ({
  contact,
  crmScopeKey,
  hideContactSummary = false,
  agentStatus,
  onToggleAgentStatus,
  onClose,
  isMobile,
  onResyncAppointment,
  onOpenManualAppointment,
  onRescheduleAppointment,
  journeyEvents,
  isJourneyLoading,
  onSaveMemory,
  currency,
  onRegisterPayment,
  onOpenFinance,
  financeDataStatus,
}) => {
  const [copied, setCopied] = useState(false);
  const [isResyncing, setIsResyncing] = useState(false);
  const [reschedulingApptId, setReschedulingApptId] = useState<string | null>(null);
  const [rescheduleDraft, setRescheduleDraft] = useState('');
  const [isSavingReschedule, setIsSavingReschedule] = useState(false);
  const [rescheduleError, setRescheduleError] = useState<string | null>(null);
  const [isEditingNotes, setIsEditingNotes] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [isSavingNotes, setIsSavingNotes] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);

  const handleResync = async () => {
    if (!onResyncAppointment || isResyncing) return;
    setIsResyncing(true);
    try {
      await onResyncAppointment();
    } finally {
      setIsResyncing(false);
    }
  };

  if (!contact) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-6 text-center text-slate-500 bg-slate-900/70 border-l border-slate-800">
        <User className="w-12 h-12 mb-3 opacity-30" />
        <p className="text-xs">Selecione uma conversa para visualizar o contexto do contato.</p>
      </div>
    );
  }

  // TASK-0375 (pedido direto): antes copiava só o telefone cru; agora monta
  // um bloco de texto pronto pra colar num documento/impressão, com os
  // mesmos campos já mostrados na ficha logo abaixo.
  const handleCopyProfile = () => {
    const lines = [
      `Nome: ${contact.name}`,
      `Telefone: ${contact.phone}`,
      `Interesse: ${contact.interest || 'não informado'}`,
      `Próximo passo: ${contact.nextBestAction || 'não definido'}`,
      `Agendou?: ${contact.hasBooked ? 'sim' : 'não'}`,
      `Primeiro contato: ${contact.firstContactAt || 'recente'}`,
      `Observações: ${contact.notes || 'nenhuma'}`,
    ];
    navigator.clipboard.writeText(lines.join('\n'));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleOpenWhatsApp = () => {
    if (contact.phone) {
      const cleanPhone = contact.phone.replace(/\D/g, '');
      window.open(`https://wa.me/${cleanPhone}`, '_blank');
    }
  };

  // TASK-0404 — "editar horário" reaproveita o MESMO padrão (input
  // datetime-local + duração preservada) já usado no widget de Agenda
  // (UpcomingEventsPanel.tsx, EventRowControls) — nunca uma lógica nova.
  type UpcomingAppointment = NonNullable<ContactProfileData['upcomingAppointments']>[number];
  const startEditingApptTime = (appt: UpcomingAppointment) => {
    setRescheduleError(null);
    setRescheduleDraft(appt.startIso ? toAgendaWallClock(appt.startIso).slice(0, 16) : '');
    setReschedulingApptId(appt.id);
  };
  const cancelEditingApptTime = () => {
    setReschedulingApptId(null);
    setRescheduleError(null);
  };
  const saveApptTime = async (appt: UpcomingAppointment) => {
    if (!onRescheduleAppointment || !appt.eventId || !rescheduleDraft) return;
    setIsSavingReschedule(true);
    setRescheduleError(null);
    try {
      const durationMinutes = appt.startIso ? getAgendaEventDuration(appt.startIso, appt.endIso) : 60;
      const { startIso, endIso } = makeAgendaWallClockInterval(rescheduleDraft.slice(0, 10), rescheduleDraft.slice(11, 16), durationMinutes);
      await onRescheduleAppointment(appt.eventId, startIso, endIso);
      setReschedulingApptId(null);
    } catch (error: any) {
      setRescheduleError(error?.message || 'Não foi possível remarcar agora.');
    } finally {
      setIsSavingReschedule(false);
    }
  };

  const startEditingNotes = () => {
    setNotesDraft(contact.notes || '');
    setNotesError(null);
    setIsEditingNotes(true);
  };
  const cancelEditingNotes = () => {
    setIsEditingNotes(false);
    setNotesError(null);
  };
  const saveNotes = async () => {
    if (!onSaveMemory) return;
    setIsSavingNotes(true);
    setNotesError(null);
    try {
      await onSaveMemory({ conversationSummary: notesDraft.replace(/\s+/g, ' ').trim() || null });
      setIsEditingNotes(false);
    } catch (error: any) {
      setNotesError(error?.message || 'Não foi possível salvar as observações agora.');
    } finally {
      setIsSavingNotes(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-slate-900 border-l border-slate-800 p-5 space-y-6 select-text text-sm">
      {/* Botão Fechar no Mobile */}
      {isMobile && (
        <div className="flex justify-end mb-2">
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white rounded-lg hover:bg-slate-800"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      )}

      {/* Topo: Nome + Telefone — TASK-0375 (pedido direto): o círculo de
          avatar com iniciais foi removido (nunca havia foto real ali; a
          Meta Cloud API não expõe foto de perfil de contato — ver
          leadDisplay.ts), e o nome ganhou mais destaque no lugar. */}
      <div className="flex flex-col items-center text-center">
        <h3 className="font-bold text-xl tracking-tight text-slate-100">{contact.name}</h3>
        <p className="text-xs text-slate-400 mt-0.5">{contact.phone}</p>

        {/* Ações Rápidas */}
        <div className="flex items-center gap-2.5 mt-3.5 w-full">
          <button
            type="button"
            onClick={handleOpenWhatsApp}
            className="flex-1 py-1.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700/60 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5 transition-colors"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Abrir WhatsApp
          </button>
          {!hideContactSummary && (
            <button
              type="button"
              onClick={handleCopyProfile}
              title="Copia nome, telefone, interesse, status e observações em texto formatado, pronto pra colar num documento ou impressão"
              className="flex-1 py-1.5 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700/60 text-xs font-semibold text-slate-200 flex items-center justify-center gap-1.5 transition-colors"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Copiado!
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copiar ficha
                </>
              )}
            </button>
          )}
        </div>
      </div>

      {!hideContactSummary && (<>
        {/* Bloco: FICHA (PLANILHA) */}
        <div className="border-t border-slate-800/80 pt-4">
          <div className="flex items-center justify-between mb-2.5">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
              Ficha do atendimento
            </span>
          </div>

          <div className="space-y-2 text-xs">
            <div className="flex items-center justify-between py-1 border-b border-slate-800/40">
              <span className="text-slate-400">Interesse</span>
              <ManualMemoryField label="Interesse" value={contact.interest} maxLength={160} onSave={onSaveMemory ? (value) => onSaveMemory({ serviceInterest: value }) : undefined} />
            </div>
            <div className="py-1 border-b border-slate-800/40">
              <span className="text-slate-400">Próximo passo</span>
              <ManualMemoryField label="Próximo passo" value={contact.nextBestAction} maxLength={240} onSave={onSaveMemory ? (value) => onSaveMemory({ nextBestAction: value }) : undefined} />
            </div>
            <div className="flex items-center justify-between py-1 border-b border-slate-800/40">
              <span className="text-slate-400">Agendou?</span>
              <span className={`font-semibold ${contact.hasBooked ? 'text-emerald-400' : 'text-slate-400'}`}>
                {contact.hasBooked ? 'sim' : 'não'}
              </span>
            </div>
            <div className="flex items-center justify-between py-1 border-b border-slate-800/40">
              <span className="text-slate-400">Primeiro contato</span>
              <span className="font-mono text-slate-300 text-[11px]">
                {contact.firstContactAt || 'recente'}
              </span>
            </div>
            <div className="py-1">
              <div className="flex items-center justify-between">
                <span className="text-slate-400">Observações</span>
                {onSaveMemory && !isEditingNotes && (
                  <button
                    type="button"
                    onClick={startEditingNotes}
                    className="text-slate-500 hover:text-sky-300 transition-colors cursor-pointer"
                    title="Editar observações"
                  >
                    <PencilLine className="w-3 h-3" />
                  </button>
                )}
              </div>
              {isEditingNotes ? (
                <div className="mt-1.5 space-y-1.5">
                  <textarea
                    value={notesDraft}
                    onChange={(event) => setNotesDraft(event.target.value)}
                    maxLength={900}
                    className="w-full min-h-20 resize-y rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-sky-500 focus:outline-none"
                  />
                  {notesError && <p className="text-[10px] text-rose-300">{notesError}</p>}
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={cancelEditingNotes}
                      disabled={isSavingNotes}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-[10px] font-bold text-slate-300 hover:bg-slate-800 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      <X className="w-3 h-3" /> Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => void saveNotes()}
                      disabled={isSavingNotes}
                      className="inline-flex items-center gap-1 rounded-lg bg-sky-600 px-2.5 py-1.5 text-[10px] font-bold text-white hover:bg-sky-500 disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      {isSavingNotes ? <Loader2 className="w-3 h-3 animate-spin" /> : <Save className="w-3 h-3" />}
                      {isSavingNotes ? 'Salvando...' : 'Salvar'}
                    </button>
                  </div>
                </div>
              ) : (
                <p className="mt-1 font-medium text-slate-300 italic whitespace-normal break-words">
                  {contact.notes || 'nenhuma'}
                </p>
              )}
            </div>
          </div>
        </div>

        {crmScopeKey && <ManualFollowUp key={`${crmScopeKey}:${contact.phone}`} phone={contact.phone} />}

        {/* Bloco: ETAPA DO FUNIL */}
        <div className="border-t border-slate-800/80 pt-4">
          <div className="bg-black/30 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                Etapa do funil
              </span>
              <span className="text-[10px] font-bold text-slate-400">
                {contact.funnelStage ? `${contact.funnelStage.currentStep} de ${contact.funnelStage.totalSteps}` : '5 de 5'}
              </span>
            </div>

            <p className="text-xs font-bold text-white">
              {contact.funnelStage?.name || (contact.hasBooked ? 'Agendamento Confirmado' : 'Em Qualificação')}
            </p>

            {/* Barra de Progresso Segmentada */}
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map((step) => {
                const current = contact.funnelStage?.currentStep || (contact.hasBooked ? 5 : 3);
                const isFilled = step <= current;
                return (
                  <div
                    key={step}
                    className={`h-1.5 flex-1 rounded-full ${
                      isFilled ? 'bg-emerald-500' : 'bg-slate-800'
                    }`}
                  />
                );
              })}
            </div>
          </div>
        </div>
      </>)}

      {/* Bloco: AGENDAMENTOS — TASK-0404 (pedido direto, print anotado):
          "unir o ícone de agenda com a função de agenda que já temos dentro
          da ficha do cliente" — este card agora é o destino único do botão
          de agenda do cabeçalho/menu ⋮, e ganha o cadastro (que antes só
          existia em outro lugar) direto aqui, ao lado de Ressincronizar. */}
      <div className="border-t border-slate-800/80 pt-4">
        <div className="flex items-center justify-between mb-3 gap-2">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
            Agendamentos
          </span>
          <div className="flex items-center gap-3">
            {onOpenManualAppointment && (!contact.upcomingAppointments || contact.upcomingAppointments.length === 0) && (
              <button
                type="button"
                onClick={onOpenManualAppointment}
                title="Cadastrar um agendamento manual (combinado fora do WhatsApp)"
                className="flex items-center gap-1 rounded-lg bg-emerald-500/90 px-2 py-1 text-[10px] font-bold text-slate-950 hover:bg-emerald-400 transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                Cadastrar
              </button>
            )}
            {onResyncAppointment && contact.upcomingAppointments && contact.upcomingAppointments.length > 0 && (
              <button
                type="button"
                onClick={handleResync}
                disabled={isResyncing}
                title="Ressincronizar com o horário atual da agenda — use se a cliente remarcou por fora (ex.: direto no Google Calendar) e este card ficou desatualizado."
                className="flex items-center gap-1 text-[10px] font-semibold text-emerald-400 hover:text-emerald-300 disabled:opacity-50 disabled:cursor-wait"
              >
                <RefreshCw className={`w-3 h-3 ${isResyncing ? 'animate-spin' : ''}`} />
                {isResyncing ? 'Ressincronizando...' : 'Ressincronizar'}
              </button>
            )}
          </div>
        </div>

        {contact.upcomingAppointments && contact.upcomingAppointments.length > 0 ? (
          <div className="space-y-2.5">
            {contact.upcomingAppointments.map((appt) => (
              <div
                key={appt.id}
                className="flex items-start gap-2.5 p-2.5 bg-slate-800/40 rounded-xl border border-slate-800 hover:border-slate-700 transition-colors"
              >
                <div className="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-center shrink-0">
                  <span className="text-[11px] font-bold text-slate-200 block">{appt.date}</span>
                </div>
                <div className="flex-1 min-w-0">
                  {reschedulingApptId === appt.id ? (
                    <form
                      className="flex items-center gap-1.5"
                      onSubmit={(e) => { e.preventDefault(); void saveApptTime(appt); }}
                    >
                      <input
                        autoFocus
                        type="datetime-local"
                        required
                        value={rescheduleDraft}
                        onChange={(e) => setRescheduleDraft(e.target.value)}
                        disabled={isSavingReschedule}
                        className="px-1.5 py-1 bg-slate-950 border border-emerald-600 rounded-lg text-[11px] text-white focus:outline-none disabled:opacity-50"
                      />
                      <button type="submit" disabled={isSavingReschedule} title="Salvar novo horário" className="shrink-0 text-emerald-400 hover:text-emerald-300 disabled:opacity-50 cursor-pointer">
                        {isSavingReschedule ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      </button>
                      <button type="button" disabled={isSavingReschedule} onClick={cancelEditingApptTime} title="Cancelar" className="shrink-0 text-slate-500 hover:text-white disabled:opacity-50 cursor-pointer">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </form>
                  ) : (
                    <div className="flex items-center gap-1.5">
                      <p className="text-xs font-semibold text-slate-200 truncate">{appt.time} - {appt.title}</p>
                      {onRescheduleAppointment && appt.eventId && appt.status !== 'passed' && (
                        <button
                          type="button"
                          onClick={() => startEditingApptTime(appt)}
                          title="Editar horário — atualiza o evento real no Google Calendar"
                          className="shrink-0 text-slate-500 hover:text-emerald-400 transition-colors cursor-pointer"
                        >
                          <Pencil className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                  <span className={`text-[10px] ${appt.status === 'passed' ? 'text-slate-500' : appt.status === 'pending_payment' ? 'text-amber-400 font-medium' : 'text-emerald-400 font-medium'}`}>
                    {appt.status === 'passed' ? 'já passou' : appt.status === 'pending_payment' ? 'pré-reserva — aguardando comprovante' : 'confirmado'}
                  </span>
                  {reschedulingApptId === appt.id && rescheduleError && (
                    <p className="text-[10px] text-rose-300 mt-1">{rescheduleError}</p>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="p-3 bg-slate-800/20 rounded-xl border border-slate-800 text-center">
            <span className="text-xs text-slate-500">Nenhum agendamento ativo</span>
          </div>
        )}
      </div>

      {/* TASK-0410 (pedido direto): "se eu quiser adicionar outro recebimento
          do mesmo cliente... deve ficar registrado na ficha e sincronizado
          com o financeiro" — histórico real (mesma FinancialTransaction do
          Financeiro, filtrada por telefone em WhatsAppLeadsSim.tsx) + atalho
          pra registrar um novo recebimento (ex: seña já paga, resto agora)
          sem sair da Ficha. Só aparece quando o módulo Financeiro está
          disponível pro tenant (onRegisterPayment vem undefined senão). */}
      {onRegisterPayment && (
        <div className="border-t border-slate-800/80 pt-4">
          <div className="flex items-center justify-between mb-3 gap-2">
            <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-400">
              Pagamentos
            </span>
            <div className="flex flex-wrap justify-end gap-1">
              {onOpenFinance && <button type="button" onClick={onOpenFinance} className="rounded-lg border border-slate-700 px-2 py-1 text-[10px] font-semibold text-slate-200 hover:bg-slate-800">
                Ver no financeiro
              </button>}
              <button
                type="button"
                onClick={onRegisterPayment}
              title="Registrar um recebimento deste cliente (ex: seña já paga, resto agora) — vai pro Financeiro"
              className="flex items-center gap-1 rounded-lg bg-emerald-500/90 px-2 py-1 text-[10px] font-bold text-slate-950 hover:bg-emerald-400 transition-colors cursor-pointer"
            >
                <Plus className="w-3 h-3" />
                Registrar
              </button>
            </div>
          </div>

          {financeDataStatus && financeDataStatus !== 'ready' && (
            <p className="mb-2 text-xs text-amber-200" role="status">{financeDataStatus === 'loading' ? 'Carregando pagamentos…' : 'O histórico de pagamentos não está completo. Confira no Financeiro.'}</p>
          )}
          {contact?.payments && contact.payments.length > 0 ? (
            <div className="space-y-2">
              {contact.payments.map((payment) => (
                <div
                  key={payment.id}
                  className="flex items-center justify-between gap-2.5 p-2.5 bg-slate-800/40 rounded-xl border border-slate-800"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-200 truncate">{payment.productName}</p>
                    <p className="text-[10px] text-slate-500">
                      {financeDay(transactionCashDate(payment)).split('-').reverse().join('/') || '—'} · {payment.paymentMethod}
                    </p>
                  </div>
                  <div className="text-right shrink-0">
                    <p className="text-xs font-bold text-slate-100">
                      {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: currency || 'PYG' }).format(payment.amount)}
                    </p>
                    <span className={`text-[10px] font-medium ${
                      payment.status === 'pago' ? 'text-emerald-400'
                        : payment.status === 'pendente' ? 'text-amber-400'
                        : payment.status === 'atrasado' ? 'text-rose-400'
                        : 'text-slate-500'
                    }`}>
                      {payment.status === 'pago' ? 'pago' : payment.status === 'pendente' ? 'pendente' : payment.status === 'atrasado' ? 'atrasado' : 'cancelado'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ) : !financeDataStatus || financeDataStatus === 'ready' ? (
            <div className="p-3 bg-slate-800/20 rounded-xl border border-slate-800 text-center">
              <span className="text-xs text-slate-500">Nenhum pagamento registrado</span>
            </div>
          ) : null}
        </div>
      )}

      <ContactJourneyTimeline events={journeyEvents || []} isLoading={Boolean(isJourneyLoading)} />

      {/* Bloco: STATUS DO AGENTE & INTERVENÇÃO */}
      <div className="border-t border-slate-800/80 pt-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Bot className={`w-4 h-4 ${agentStatus === 'active' ? 'text-emerald-400' : 'text-amber-400'}`} />
            <div>
              <span className="text-xs font-bold text-slate-200 block">
                {agentStatus === 'active' ? 'Agente Ativo' : 'Agente Pausado'}
              </span>
              <span className="text-[10px] text-slate-500">
                {agentStatus === 'active' ? 'Respondendo automaticamente' : 'Controle manual humano'}
              </span>
            </div>
          </div>

          {onToggleAgentStatus && (
            <button
              type="button"
              onClick={onToggleAgentStatus}
              className="text-[11px] font-semibold text-emerald-400 hover:text-emerald-300 underline"
            >
              {agentStatus === 'active' ? 'Pausar IA' : 'Devolver à IA'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

function ManualMemoryField({ label, value, maxLength, onSave }: { label: string; value?: string; maxLength: number; onSave?: (value: string | null) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return editing ? <form className="mt-1 space-y-2" onSubmit={async (event) => {
    event.preventDefault(); if (!onSave || busy) return;
    setBusy(true); setError('');
    try { await onSave(draft.trim() || null); setEditing(false); }
    catch (err: any) { setError(err.message || 'Não foi possível salvar.'); }
    finally { setBusy(false); }
  }}>
    <input aria-label={label} value={draft} maxLength={maxLength} disabled={busy} onChange={(e) => setDraft(e.target.value)} className="w-full rounded-lg border border-slate-700 bg-slate-900 p-2 text-xs text-slate-100" />
    {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
    <button type="submit" disabled={busy} className="mr-2 text-sky-300">{busy ? 'Salvando...' : 'Salvar'}</button>
    <button type="button" disabled={busy} onClick={() => setEditing(false)}>Cancelar</button>
  </form> : <div className="flex items-center justify-end gap-2 min-w-0">
    <span className="font-medium text-slate-200 break-words">{value || 'não informado'}</span>
    {onSave && <button type="button" title={`Editar ${label.toLowerCase()}`} onClick={() => { setDraft(value || ''); setError(''); setEditing(true); }} className="shrink-0 text-slate-500 hover:text-sky-300"><PencilLine className="h-3 w-3" /></button>}
  </div>;
}
