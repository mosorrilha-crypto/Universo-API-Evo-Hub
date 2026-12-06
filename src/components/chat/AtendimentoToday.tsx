import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowLeft, CalendarClock, ClipboardList, MessageCircle, RefreshCw, History } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';
import { todayResolutionAnchor, type AtendimentoTodaySnapshot, type TodayCard, type TodayOlderPage, type TodayResolutionAnchor } from '../../lib/atendimentoToday';
import { ResolveTodayCase } from './ResolveTodayCase';

const labels: Record<TodayCard['reason'], [pt: string, es: string]> = {
  price_question: ['Pode ser pergunta de preço', 'Puede ser una consulta de precio'],
  schedule_question: ['Pode ser pedido de horário', 'Puede ser un pedido de turno'],
  customer_question: ['Pergunta na última mensagem', 'Pregunta en el último mensaje'],
  message_review: ['Mensagem para revisar', 'Mensaje para revisar'],
  attachment_review: ['Anexo recente para revisar', 'Adjunto reciente para revisar'],
  overdue: ['Retorno atrasado', 'Seguimiento atrasado'],
  due_today: ['Retorno para hoje', 'Seguimiento para hoy'],
  hold_waiting_deposit: ['Pré-reserva aguardando sinal. Sem evento confirmado na agenda.', 'Pre-reserva pendiente de seña. Sin turno confirmado en la agenda.'],
  proof_review_no_calendar: ['Comprovante para verificar. Sem evento registrado na agenda.', 'Comprobante para verificar. Sin turno registrado en la agenda.'],
  proof_review_with_calendar: ['Comprovante para verificar. Há um evento vinculado na agenda.', 'Comprobante para verificar. Hay un turno vinculado en la agenda.'],
  deposit_verified_no_calendar: ['Pagamento verificado. Falta conferir o horário na agenda.', 'Pago verificado. Falta revisar el horario en la agenda.'],
  deposit_verified_with_calendar: ['Pagamento verificado e evento vinculado. Revise a confirmação com o cliente.', 'Pago verificado y turno vinculado. Revisá la confirmación con el cliente.'],
};

// Short, actionable labels without claiming to know the customer's intent or payment status.
const previewLabels: Partial<typeof labels> = {
  price_question: ['Responder: possível dúvida de preço', 'Responder: posible consulta de precio'],
  schedule_question: ['Responder: possível pedido de horário', 'Responder: posible pedido de turno'],
  customer_question: ['Aguardando sua resposta', 'Espera tu respuesta'],
  message_review: ['Revisar última mensagem', 'Revisar el último mensaje'],
  attachment_review: ['Revisar anexo recebido', 'Revisar el adjunto recibido'],
  hold_waiting_deposit: ['Falta confirmar o sinal. Horário ainda não confirmado.', 'Falta confirmar la seña. Turno aún sin confirmar.'],
};

interface Props {
  isSpanish: boolean;
  onClose: () => void;
  onOpenConversation?: (phone: string, anchor?: TodayResolutionAnchor) => void;
  mobileRefresh?: boolean;
  preserveQueuePosition?: boolean;
  queueVisible?: boolean;
  onToggleMobilePreview?: () => void;
  onGoToAgenda?: () => void;
  onGoToCrm?: () => void;
}

export function AtendimentoToday({ isSpanish, onClose, onOpenConversation, onGoToAgenda, onGoToCrm, mobileRefresh, onToggleMobilePreview, preserveQueuePosition, queueVisible = true }: Props) {
  const queueRef = useRef<HTMLElement>(null);
  const returnPositionRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!preserveQueuePosition) returnPositionRef.current = null;
    if (!queueVisible || returnPositionRef.current === null || !queueRef.current) return;
    queueRef.current.scrollTop = returnPositionRef.current;
    returnPositionRef.current = null;
  }, [preserveQueuePosition, queueVisible]);
  const [revision, setRevision] = useState(0);
  const [older, setOlder] = useState<TodayOlderPage | null>(null);
  const [olderStatus, setOlderStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const olderRequest = useRef<AbortController | null>(null);
  const [resolvedNotice, setResolvedNotice] = useState(false);
  useEffect(() => () => olderRequest.current?.abort(), []);

  async function loadOlder() {
    if (olderRequest.current || (older && !older.nextCursor)) return;
    const controller = new AbortController();
    olderRequest.current = controller;
    setOlderStatus('loading');
    const query = older?.nextCursor ? '?' + new URLSearchParams({ cursor: older.nextCursor }) : '';
    try {
      const response = await apiFetch('/api/atendimento/today/older' + query, { signal: controller.signal });
      if (!response.ok) throw new Error();
      const page = await response.json() as TodayOlderPage;
      if (!page || !Array.isArray(page.items) || (page.nextCursor !== null && typeof page.nextCursor !== 'string')) throw new Error();
      if (!controller.signal.aborted) {
        setOlder(previous => ({
          ...page,
          items: [...new Map([...(previous?.items ?? []), ...page.items].map(row => [row.id, row])).values()],
        }));
        setOlderStatus('idle');
      }
    } catch {
      if (!controller.signal.aborted) setOlderStatus('error');
    } finally {
      if (olderRequest.current === controller) olderRequest.current = null;
    }
  }

  const refresh = () => {
    olderRequest.current?.abort();
    olderRequest.current = null;
    setOlder(null); setOlderStatus('idle'); setResolvedNotice(false);
    setRevision(value => value + 1);
  };
  const [snapshot, setSnapshot] = useState<AtendimentoTodaySnapshot | null>(null);
  const [status, setStatus] = useState<'loading' | 'error' | 'ready'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    setStatus('loading');
    setSnapshot(null);
    // Open on demand and refresh only on a button click. No interval/AI here.
    void apiFetch('/api/atendimento/today', { signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const data = await response.json() as AtendimentoTodaySnapshot;
        if (!data || !Array.isArray(data.reply) || !Array.isArray(data.followUp) || !Array.isArray(data.booking)) throw new Error();
        if (!controller.signal.aborted) { setSnapshot(data); setStatus('ready'); }
      })
      .catch(() => { if (!controller.signal.aborted) setStatus('error'); });
    return () => controller.abort();
  }, [revision]);

  const locale = isSpanish ? 'es-PY' : 'pt-BR';
  const format = (iso: string, dateOnly = false) => {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? '' : new Intl.DateTimeFormat(locale, {
      timeZone: 'America/Asuncion', dateStyle: 'short', ...(dateOnly ? {} : { timeStyle: 'short' }),
    }).format(date);
  };

  const sections = [
    { key: 'reply', label: isSpanish ? 'Responder' : 'Responder', icon: MessageCircle },
    { key: 'followUp', label: isSpanish ? 'Seguimiento acordado' : 'Retorno combinado', icon: ClipboardList },
    { key: 'booking', label: isSpanish ? 'Confirmar horario o seña' : 'Confirmar horário ou sinal', icon: CalendarClock },
  ] as const;
  const labelButton = 'min-h-10 rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-100 hover:bg-slate-800';
  const renderRow = (row: TodayCard, group: 'reply' | 'followUp' | 'booking' | 'older') => {
    const reasonLabel = (preserveQueuePosition ? previewLabels[row.reason] : undefined) ?? labels[row.reason];
    const anchor = group === 'reply' || group === 'older' ? todayResolutionAnchor(row) : undefined;
    return <li key={row.phone + ':' + row.id} className={`rounded-xl border border-slate-800 bg-slate-900/60 p-2.5 ${mobileRefresh ? 'max-lg:bg-[#101d32]' : ''}`}>
      <p className="break-words text-xs font-bold text-slate-100">{row.name}</p>
      <p className="mt-1 text-xs text-slate-200">{reasonLabel?.[isSpanish ? 1 : 0] ?? 'Revisar'}</p>
      {row.title && <p className="mt-1 break-words text-xs text-slate-300">{row.title}</p>}
      <p className="mt-1 text-[11px] text-slate-400">{format(row.at, row.dateOnly)}{row.responsible ? ' · ' + row.responsible : null}</p>
      {row.heldUntil && <p className="mt-1 text-[11px] text-amber-300">{isSpanish ? 'Vence: ' : 'Expira: '}{format(row.heldUntil)}</p>}
      <div className="mt-2 flex flex-wrap items-start gap-1.5">
        {row.hasConversation && onOpenConversation && <button type="button" className={labelButton} onClick={() => {
          if (preserveQueuePosition && queueRef.current) returnPositionRef.current = queueRef.current.scrollTop;
          onOpenConversation(row.phone, anchor);
        }}>
          {isSpanish ? 'Abrir conversación' : 'Abrir conversa'}
        </button>}
        {!row.hasConversation && group === 'followUp' && onGoToCrm && <button type="button" className={labelButton} onClick={onGoToCrm}>Abrir CRM</button>}
        {group === 'booking' && onGoToAgenda && <button type="button" className={labelButton} onClick={onGoToAgenda}>Ver agenda</button>}
        {anchor && <div key={anchor.anchorMessageId}><ResolveTodayCase anchor={anchor} isSpanish={isSpanish} onResolved={() => {
          setSnapshot(previous => previous && ({ ...previous, reply: previous.reply.filter(item => item.id !== row.id) }));
          setOlder(previous => previous && ({ ...previous, items: previous.items.filter(item => item.id !== row.id) }));
          setResolvedNotice(true);
        }} /></div>}
      </div>
    </li>;
  };
  return (
    <section ref={queueRef} aria-label={isSpanish ? 'Hoy en Atención' : 'Hoje no Atendimento'} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <header className={`sticky top-0 z-10 border-b border-slate-800 bg-[#111b21] p-3 ${mobileRefresh ? 'max-lg:bg-[#0b1425]' : ''}`}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!mobileRefresh && <button type="button" onClick={onClose} className="flex items-center gap-1 text-xs font-semibold text-slate-300">
            <ArrowLeft className="h-4 w-4" />{isSpanish ? 'Conversaciones' : 'Conversas'}
          </button>}
          <button type="button" aria-label={isSpanish ? 'Actualizar Hoy' : 'Atualizar Hoje'}
            disabled={status === 'loading'} className={labelButton + ' disabled:opacity-50'} onClick={refresh}>
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
        <h2 className="mt-2 text-base font-bold text-slate-100">{isSpanish ? 'Hoy' : 'Hoje'}</h2>
        <p className="mt-1 text-xs text-slate-400">{isSpanish
          ? 'Revisá antes de actuar. Nada se envía ni se agenda solo.'
          : 'Revise antes de agir. Nada é enviado ou agendado automaticamente.'}</p>
        {onToggleMobilePreview && <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" aria-pressed={Boolean(mobileRefresh)} onClick={onToggleMobilePreview}
            className={labelButton + ' min-h-11'}>
            {mobileRefresh
              ? (isSpanish ? 'Volver al diseño anterior' : 'Voltar ao visual anterior')
              : (isSpanish ? 'Probar el diseño móvil' : 'Testar visual móvel')}
          </button>
          <span className="text-xs text-slate-400">
            {isSpanish ? 'Solo en esta pestaña. Se desactiva al recargar.' : 'Só nesta aba. Desativa ao recarregar.'}
          </span>
        </div>}
        {snapshot && <p className="mt-1 text-[10px] text-slate-400">{isSpanish ? 'Actualizado: ' : 'Atualizado: '}{format(snapshot.generatedAt)}</p>}
      </header>
      {status === 'loading' && <p role="status" className="p-3 text-xs text-slate-300">{isSpanish ? 'Cargando pendientes…' : 'Carregando pendências…'}</p>}
      {status === 'error' && <p role="alert" className="p-3 text-xs text-rose-300">{isSpanish
        ? 'No se pudieron cargar las pendientes. Tocá actualizar para intentar de nuevo.'
        : 'Não foi possível carregar as pendências. Toque em atualizar para tentar de novo.'}</p>}
      {resolvedNotice && <p role="status" className="px-3 pt-2 text-xs text-emerald-200">{isSpanish ? 'Marcado como resuelto.' : 'Marcado como resolvido.'}</p>}
      {snapshot && <div className="space-y-5 p-3">
        {sections.map(({ key, label, icon: Icon }) => {
          if (key === 'booking' && !snapshot.bookingsAvailable) return null;
          const rows: TodayCard[] = snapshot[key];
          return <section key={key} aria-label={label}>
            <h3 className="flex items-center gap-1.5 text-xs font-bold text-slate-100"><Icon className="h-4 w-4 text-emerald-300" />{label}</h3>
            {key === 'reply' && <p className="mt-1 text-[11px] text-slate-400">{isSpanish
              ? 'Sugerencias entre conversaciones recientes de las últimas 24 horas.'
              : 'Sugestões entre conversas recentes das últimas 24 horas.'}</p>}
            {rows.length === 0 && <p className="mt-2 text-xs text-slate-400">{isSpanish ? 'Sin casos en esta revisión.' : 'Nenhum caso nesta revisão.'}</p>}
            <ul className="mt-2 space-y-2">
              {rows.map(row => renderRow(row, key))}
            </ul>
            {snapshot.more?.[key] && <p className="mt-2 text-[11px] text-slate-400">{isSpanish ? 'Mostrando los primeros 12 casos.' : 'Mostrando os primeiros 12 casos.'}</p>}
          </section>;
        })}
        <section aria-label={isSpanish ? 'Pendientes anteriores' : 'Pendências antigas'}>
          <h3 className="flex items-center gap-1.5 text-xs font-bold text-slate-100"><History className="h-4 w-4 text-amber-300" />{isSpanish ? 'Pendientes anteriores' : 'Pendências antigas'}</h3>
          <p className="mt-1 text-[11px] text-slate-400">{isSpanish ? 'Sugerencias de más de 24 h, hasta los últimos 7 días.' : 'Sugestões de mais de 24 h, até os últimos 7 dias.'}</p>
          {older?.items.length === 0 && <p className="mt-2 text-xs text-slate-400">{isSpanish ? 'Sin casos en esta revisión.' : 'Nenhum caso nesta revisão.'}</p>}
          <ul className="mt-2 space-y-2">{older?.items.map(row => renderRow(row, 'older'))}</ul>
          {olderStatus === 'error' && <p role="alert" className="mt-2 text-xs text-rose-300">{isSpanish ? 'No se pudieron cargar. Intentá de nuevo.' : 'Não foi possível carregar. Tente de novo.'}</p>}
          {(!older || older.nextCursor) && <button type="button" className={labelButton + ' mt-2 disabled:opacity-60'} disabled={olderStatus === 'loading'} onClick={loadOlder}>
            {olderStatus === 'loading' ? (isSpanish ? 'Cargando…' : 'Carregando…') : older ? (isSpanish ? 'Ver más pendientes' : 'Ver mais pendências') : (isSpanish ? 'Cargar pendientes anteriores' : 'Carregar pendências antigas')}
          </button>}
        </section>
      </div>}
    </section>
  );
}
