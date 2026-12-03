import type { FinancialTransaction } from '../types';
import { toAgendaWallClock } from './agendaWallClock';

export type DashboardPeriod = 'today' | 'month' | 'all';
export type Receivable = { transaction: FinancialTransaction; balance: number | null; state: 'open' | 'overdue' | 'partial' | 'review' };

export function financeContactKey(phone: string | undefined): string | undefined {
  if (!phone || !/^\+?[\d\s().-]+$/.test(phone)) return undefined;
  const digits = phone.replace(/\D/g, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : undefined;
}

export function financeDay(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  if (!Number.isFinite(new Date(value).getTime())) return '';
  return toAgendaWallClock(value).slice(0, 10);
}

export const transactionCashDate = (tx: Pick<FinancialTransaction, 'status' | 'date' | 'verifiedPaymentAt'>) => tx.status === 'pago' && tx.verifiedPaymentAt ? tx.verifiedPaymentAt : tx.date;
const isIncome = (tx: FinancialTransaction) => tx.entryType !== 'expense';
const cents = (value: number) => Math.round(value * 100);

function appointmentKey(tx: FinancialTransaction) {
  const phone = financeContactKey(tx.leadPhone);
  const event = tx.sourceRef?.startsWith('apt:') ? tx.sourceRef.slice(4) : tx.linkedAppointmentEventId;
  return phone && event ? JSON.stringify([phone, event]) : undefined;
}

/** Cash is period-based; the collection queue is the current outstanding balance across all dates. */
export function summarizeFinanceDashboard(input: FinancialTransaction[], period: DashboardPeriod, referenceDate = new Date()) {
  const transactions = [...new Map(input.map(tx => [tx.id, tx])).values()];
  const today = financeDay(referenceDate);
  const cash = transactions.filter(tx => tx.status === 'pago').filter(tx => {
    const day = financeDay(transactionCashDate(tx));
    return !!day && day <= today && (period === 'all' || (period === 'today' ? day === today : day.slice(0, 7) === today.slice(0, 7)));
  });
  const income = transactions.filter(isIncome).filter(tx => tx.status !== 'cancelado');
  const receivedByAppointment = new Map<string, number>();
  for (const tx of income) {
    const key = appointmentKey(tx);
    const day = financeDay(transactionCashDate(tx));
    if (key && tx.status === 'pago' && day && day <= today) {
      receivedByAppointment.set(key, (receivedByAppointment.get(key) || 0) + cents(tx.amount));
    }
  }

  const receivables: Receivable[] = [];
  for (const tx of income) {
    if (tx.status === 'pendente' || tx.status === 'atrasado') {
      // A manually linked pending payment may be another entry for an existing
      // appointment. Don't infer a duplicate debit or a confirmed payment.
      const uncertain = Boolean(tx.linkedAppointmentEventId) || tx.amount <= 0;
      receivables.push({ transaction: tx, balance: uncertain ? null : tx.amount, state: uncertain ? 'review' : tx.status === 'atrasado' ? 'overdue' : 'open' });
    } else if (tx.status === 'pago' && tx.verifiedPaymentAt) {
      if (tx.appointmentTotalAmount == null || !Number.isFinite(tx.appointmentTotalAmount) || tx.appointmentTotalAmount < tx.amount) {
        receivables.push({ transaction: tx, balance: null, state: 'review' });
      } else {
        const key = appointmentKey(tx);
        const paid = key ? receivedByAppointment.get(key) ?? 0 : cents(tx.amount);
        const outstanding = Math.max(0, cents(tx.appointmentTotalAmount) - paid);
        if (paid > cents(tx.appointmentTotalAmount)) receivables.push({ transaction: tx, balance: null, state: 'review' });
        else if (outstanding > 0) receivables.push({ transaction: tx, balance: outstanding / 100, state: 'partial' });
      }
    }
  }
  const priority = { overdue: 0, review: 1, partial: 2, open: 3 };
  receivables.sort((a, b) => priority[a.state] - priority[b.state] || a.transaction.date.localeCompare(b.transaction.date));
  const received = cash.filter(isIncome).reduce((sum, tx) => sum + cents(tx.amount), 0);
  const paid = cash.filter(tx => !isIncome(tx)).reduce((sum, tx) => sum + cents(tx.amount), 0);
  return {
    received: received / 100,
    paid: paid / 100,
    net: (received - paid) / 100,
    open: receivables.reduce((sum, row) => sum + cents(row.balance ?? 0), 0) / 100,
    receivables,
    cash,
  };
}
