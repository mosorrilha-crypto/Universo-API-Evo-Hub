import { useMemo, useState } from 'react';
import { ArrowDownRight, ArrowUpRight, CircleAlert, MessageCircle, RefreshCw, WalletCards, X } from 'lucide-react';
import type { FinancialTransaction, LeadInfo } from '../../types';
import { financeContactKey, financeDay, summarizeFinanceDashboard, transactionCashDate, type DashboardPeriod } from '../../lib/financeDashboard';

export type FinanceDataStatus = 'loading' | 'ready' | 'error' | 'incomplete';

interface FinanceDashboardProps {
  transactions: FinancialTransaction[];
  status: FinanceDataStatus;
  currency: string;
  locale: string;
  contact?: LeadInfo | null;
  onClearContact?: () => void;
  onOpenConversation?: (phone: string) => void;
  onRefresh?: () => void;
  onOpenLedger: () => void;
}

export function FinanceDashboard({ transactions, status, currency, locale, contact, onClearContact, onOpenConversation, onRefresh, onOpenLedger }: FinanceDashboardProps) {
  const [period, setPeriod] = useState<DashboardPeriod>('month');
  const [showAll, setShowAll] = useState(false);
  const es = locale.startsWith('es');
  const l = (pt: string, spanish: string) => es ? spanish : pt;
  const currencyFormatter = useMemo(() => new Intl.NumberFormat(locale, { style: 'currency', currency }), [locale, currency]);
  const money = (amount: number) => currencyFormatter.format(amount);
  const contactKey = financeContactKey(contact?.phone);
  const scoped = useMemo(() => contact
    ? transactions.filter(tx => contactKey && financeContactKey(tx.leadPhone) === contactKey && tx.entryType !== 'expense')
    : transactions, [contact, contactKey, transactions]);
  const { received, paid, net, open, receivables, cash } = summarizeFinanceDashboard(scoped, period);
  const reviewCount = receivables.filter(row => row.state === 'review').length;
  const cards = [
    { label: l('Recebido', 'Cobrado'), value: received, Icon: ArrowUpRight, tone: 'text-emerald-300', note: l('Entradas pagas no período', 'Ingresos cobrados en el período') },
    ...(!contact ? [
      { label: l('Despesas pagas', 'Gastos pagados'), value: paid, Icon: ArrowDownRight, tone: 'text-sky-300', note: l('Saídas pagas no período', 'Salidas pagadas en el período') },
      { label: l('Movimento líquido', 'Movimiento neto'), value: net, Icon: WalletCards, tone: 'text-slate-300', note: l('Entradas menos saídas, sem saldo inicial', 'Ingresos menos salidas, sin saldo inicial') },
    ] : []),
    { label: l('A receber', 'Por cobrar'), value: open, Icon: CircleAlert, tone: 'text-amber-300', note: l('Saldo conhecido, de todas as datas', 'Saldo conocido, de todas las fechas') },
  ];

  return <div className="space-y-5" aria-busy={status === 'loading'}>
    <header className="rounded-2xl border border-slate-800 bg-slate-900/75 p-4 sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">{l('Financeiro', 'Finanzas')}</h1>
          <p className="mt-1 text-sm text-slate-400">{l('Caixa e cobranças do atendimento', 'Caja y cobros de atención')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="finance-dashboard-period" className="sr-only">{l('Período do caixa', 'Período de caja')}</label>
          <select id="finance-dashboard-period" className="min-h-10 rounded-lg border border-slate-700 bg-slate-950 px-3 text-sm text-slate-200" value={period} onChange={e => setPeriod(e.target.value as DashboardPeriod)}>
            <option value="today">{l('Hoje', 'Hoy')}</option>
            <option value="month">{l('Este mês', 'Este mes')}</option>
            <option value="all">{l('Todo o histórico', 'Todo el historial')}</option>
          </select>
          {onRefresh && <button type="button" onClick={onRefresh} className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-slate-700 px-3 text-sm text-slate-200 hover:bg-slate-800"><RefreshCw className="h-4 w-4" aria-hidden />{l('Atualizar', 'Actualizar')}</button>}
        </div>
      </div>
      {contact && <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-100">{l('Cliente', 'Cliente')}: {contact.name}</span>
        {contactKey && onOpenConversation && <button type="button" onClick={() => onOpenConversation(contactKey)} className="min-h-10 rounded-lg px-3 text-sm font-semibold text-emerald-300 hover:bg-slate-800">{l('Voltar à conversa', 'Volver a la conversación')}</button>}
        <button type="button" onClick={onClearContact} className="inline-flex min-h-10 items-center gap-1 rounded-lg px-3 text-sm text-slate-300 hover:bg-slate-800"><X className="h-4 w-4" aria-hidden />{l('Limpar filtro', 'Quitar filtro')}</button>
      </div>}
    </header>

    {status !== 'ready' && <div className="rounded-xl border border-slate-700 bg-slate-900 p-4 text-sm text-slate-200" role={status === 'loading' ? 'status' : 'alert'}>
      {status === 'loading' ? l('Carregando lançamentos do servidor…', 'Cargando movimientos del servidor…')
        : status === 'incomplete' ? l('A consulta trouxe apenas parte do histórico. Os totais foram ocultados para evitar um fechamento incorreto.', 'La consulta devolvió solo parte del historial. Se ocultaron los totales para evitar un cierre incorrecto.')
          : l('Não foi possível atualizar os lançamentos. Tente de novo antes de conferir o caixa.', 'No se pudo actualizar los movimientos. Volvé a intentar antes de revisar la caja.')}
    </div>}

    {status === 'ready' && <>
      <section aria-label={l('Indicadores financeiros', 'Indicadores financieros')} className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {cards.map(({ label, value, Icon, tone, note }) => <article key={label} className="min-w-0 rounded-xl border border-slate-800 bg-slate-900/75 p-3 sm:p-4">
          <h2 className="flex items-center gap-1.5 text-xs font-semibold text-slate-300"><Icon className={`h-4 w-4 shrink-0 ${tone}`} aria-hidden />{label}</h2>
          <p className="mt-2 break-words text-lg font-bold tabular-nums text-white sm:text-2xl">{money(value)}</p>
          <p className="mt-1 text-xs text-slate-400">{note}</p>
        </article>)}
      </section>
      <details className="px-1 text-xs text-slate-400">
        <summary className="w-fit cursor-pointer font-medium text-slate-300">{l('Como os valores são calculados', 'Cómo se calculan los valores')}</summary>
        <p className="mt-2 max-w-3xl">{l('O caixa usa a data de confirmação quando disponível; nos demais lançamentos pagos, usa a data do lançamento. Não é saldo bancário. Valores em aberto são apresentados à parte, inclusive de meses anteriores.', 'La caja usa la fecha de confirmación cuando está disponible. En los demás movimientos pagados usa la fecha del registro. No es saldo bancario. Los importes pendientes se muestran aparte, incluso los de meses anteriores.')}</p>
      </details>

      <div className="grid gap-4 xl:grid-cols-[1.2fr_1fr]">
        <section className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/75 p-4 sm:p-5">
          <h2 className="font-bold text-white">{l('Cobranças para acompanhar', 'Cobros para seguir')}</h2>
          <p className="mt-1 text-xs text-slate-400">{l('Lançamentos do atendimento e avulsos. Outros títulos ficam em Contas.', 'Movimientos de atención y manuales. Otros títulos están en Cuentas.')}</p>
          {reviewCount > 0 && <p className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{reviewCount} {l('lançamento(s) pedem conferência e não entram no saldo a receber.', 'movimiento(s) requieren revisión y no entran en el saldo por cobrar.')}</p>}
          {receivables.length ? <ul className="mt-3 divide-y divide-slate-800">
            {receivables.slice(0, showAll ? undefined : 6).map(row => {
              const tx = row.transaction;
              const phone = financeContactKey(tx.leadPhone);
              const state = { overdue: l('Em atraso', 'Vencido'), review: l('Conferir saldo', 'Revisar saldo'), partial: l('Parcial', 'Parcial'), open: l('Em aberto', 'Pendiente') }[row.state];
              return <li key={tx.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0 flex-1"><p className="break-words text-sm font-semibold text-white">{tx.leadName}</p><p className="break-words text-xs text-slate-400">{tx.productName} · {state}</p></div>
                <span className="text-sm font-semibold tabular-nums text-amber-200">{row.balance === null ? '—' : money(row.balance)}</span>
                {phone && onOpenConversation && <button type="button" aria-label={`${l('Abrir atendimento de', 'Abrir conversación de')} ${tx.leadName}`} onClick={() => onOpenConversation(phone)} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-slate-700 px-2.5 text-xs font-semibold text-emerald-300 hover:bg-slate-800"><MessageCircle className="h-3.5 w-3.5" aria-hidden />{l('Atendimento', 'Atención')}</button>}
              </li>;
            })}
          </ul> : <p className="mt-4 text-sm text-slate-400">{l('Nenhuma cobrança em aberto neste recorte.', 'No hay cobros pendientes en esta vista.')}</p>}
          {receivables.length > 6 && <button type="button" onClick={() => setShowAll(value => !value)} className="mt-2 min-h-10 rounded-lg px-2 text-sm font-semibold text-emerald-300 hover:bg-slate-800">{showAll ? l('Ver menos', 'Ver menos') : l('Ver todas as cobranças', 'Ver todos los cobros')}</button>}
        </section>

        <section className="min-w-0 rounded-2xl border border-slate-800 bg-slate-900/75 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold text-white">{l('Últimos movimentos de caixa', 'Últimos movimientos de caja')}</h2>
            <button type="button" onClick={onOpenLedger} className="min-h-10 rounded-lg px-2 text-xs font-semibold text-emerald-300 hover:bg-slate-800">{l('Ver lançamentos', 'Ver movimientos')}</button>
          </div>
          {cash.length ? <ul className="mt-2 divide-y divide-slate-800">
            {[...cash].sort((a, b) => Date.parse(transactionCashDate(b)) - Date.parse(transactionCashDate(a))).slice(0, 6).map(tx => <li key={tx.id} className="flex items-center justify-between gap-3 py-3">
              <div className="min-w-0"><p className="break-words text-sm font-semibold text-white">{tx.productName}</p><p className="text-xs text-slate-400">{financeDay(transactionCashDate(tx)).split('-').reverse().join('/')} · {tx.paymentMethod}</p></div>
              <span className={`shrink-0 text-sm font-semibold tabular-nums ${tx.entryType === 'expense' ? 'text-slate-200' : 'text-emerald-300'}`}>{tx.entryType === 'expense' ? '−' : '+'}{money(tx.amount)}</span>
            </li>)}
          </ul> : <p className="mt-4 text-sm text-slate-400">{l('Nenhum movimento pago neste período.', 'No hay movimientos pagados en este período.')}</p>}
        </section>
      </div>
    </>}
  </div>;
}
