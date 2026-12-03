import type { FinancialTransaction } from '../types';
import { financeDay, summarizeFinanceDashboard, transactionCashDate } from './financeDashboard';

export type FinancialPeriod = 'month' | 'all';

/** Consolida somente lançamentos reais já recebidos pela central, sem estimar ROI ou atribuição inexistente. */
export function summarizeFinancialTransactions(
  transactions: FinancialTransaction[],
  period: FinancialPeriod,
  referenceDate = new Date(),
) {
  const month = financeDay(referenceDate).slice(0, 7);
  const inPeriod = (date: string) => period === 'all' || financeDay(date).slice(0, 7) === month;
  const scoped = transactions.filter(tx => inPeriod(transactionCashDate(tx)));
  const income = scoped.filter(tx => tx.entryType !== 'expense');
  const expenses = scoped.filter(tx => tx.entryType === 'expense');
  const dashboard = summarizeFinanceDashboard(transactions, period, referenceDate);
  const rows = dashboard.receivables.filter(row => inPeriod(row.transaction.date));
  const received = dashboard.received;
  const spent = dashboard.paid;
  const open = rows.reduce((sum, row) => sum + (row.balance ?? 0), 0);
  const overdue = rows.filter(row => row.state === 'overdue').reduce((sum, row) => sum + (row.balance ?? 0), 0);
  const projectedIncome = received + open;
  const pendingCount = rows.length;
  const incomeCount = income.filter(transaction => transaction.status !== 'cancelado').length;
  const expenseCount = expenses.filter(transaction => transaction.status !== 'cancelado').length;
  const collectionRate = projectedIncome > 0 ? received / projectedIncome : null;
  return { scoped, income, received, open, overdue, spent, net: received - spent, projectedIncome, pendingCount, incomeCount, expenseCount, collectionRate };
}
