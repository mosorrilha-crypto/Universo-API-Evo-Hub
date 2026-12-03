import { describe, expect, it } from 'vitest';
import type { FinancialTransaction } from '../types';
import { financeContactKey, summarizeFinanceDashboard } from './financeDashboard';

const now = new Date('2026-12-03T12:00:00Z');
const tx = (id: string, patch: Partial<FinancialTransaction> = {}): FinancialTransaction => ({
  id, leadId: 'test', leadName: 'Cliente', leadPhone: '+595 (981) 000-010', productName: 'Serviço',
  paymentMethod: 'Transferência Bancária', status: 'pago', date: '2026-12-03T11:00:00Z',
  amount: 50_000, operatorName: 'Teste', channel: 'Teste', ...patch,
});
const deposit = tx('deposit', { sourceRef: 'apt:1', verifiedPaymentAt: '2026-12-03T11:00:00Z', appointmentTotalAmount: 550_000 });

describe('finance dashboard', () => {
  it('separates paid cash from balances and expenses scheduled but not paid', () => {
    const result = summarizeFinanceDashboard([deposit,
      tx('due', { status: 'pendente', amount: 20_000, date: '2026-11-29T11:00:00Z' }),
      tx('expense', { entryType: 'expense', amount: 15_000 }),
      tx('expense-due', { entryType: 'expense', status: 'pendente', amount: 40_000 }),
      tx('cancel', { status: 'cancelado', amount: 75_000 }),
    ], 'today', now);
    expect(result).toMatchObject({ received: 50_000, open: 520_000, paid: 15_000, net: 35_000 });
  });

  it('allocates the balance only when a paid entry has the same appointment and full phone', () => {
    const balance = tx('balance', { linkedAppointmentEventId: '1', amount: 500_000, leadPhone: '595981000010' });
    expect(summarizeFinanceDashboard([deposit, balance], 'month', now)).toMatchObject({ received: 550_000, open: 0, receivables: [] });
    const wrongContact = { ...balance, leadPhone: '595982000010' };
    const wrongEvent = { ...balance, linkedAppointmentEventId: '2' };
    const futurePayment = { ...balance, date: '2027-01-01T11:00:00Z' };
    expect(summarizeFinanceDashboard([deposit, wrongContact], 'month', now).open).toBe(500_000);
    expect(summarizeFinanceDashboard([deposit, wrongEvent], 'month', now).open).toBe(500_000);
    expect(summarizeFinanceDashboard([deposit, futurePayment], 'month', now)).toMatchObject({ received: 50_000, open: 500_000 });
  });

  it('uses Asunción day boundaries and actual verification date rather than the date of the appointment', () => {
    const beforeMidnightPY = tx('nov', { date: '2026-12-01T02:59:59Z' });
    const afterMidnightPY = tx('dec', { date: '2026-11-20T12:00:00Z', verifiedPaymentAt: '2026-12-01T03:00:00Z', appointmentTotalAmount: 50_000 });
    const nextMonth = tx('next', { date: '2027-01-01T12:00:00Z' });
    expect(summarizeFinanceDashboard([beforeMidnightPY, afterMidnightPY, nextMonth], 'month', now).cash.map(tx => tx.id)).toEqual(['dec']);
  });

  it('does not guess an unknown balance or double count a linked pending receipt', () => {
    const unknown = tx('unknown', { verifiedPaymentAt: '2026-12-03T11:00:00Z', sourceRef: 'apt:unknown' });
    const duplicatePending = tx('pending', { status: 'pendente', linkedAppointmentEventId: '1', amount: 500_000 });
    const result = summarizeFinanceDashboard([deposit, deposit, unknown, duplicatePending], 'month', now);
    expect(result).toMatchObject({ open: 500_000, received: 100_000 });
    expect(result.receivables.filter(row => row.state === 'review').map(row => row.transaction.id)).toEqual(['unknown', 'pending']);
  });

  it('normalizes punctuation but does not guess country codes or synthetic ids', () => {
    expect(financeContactKey('+595 (981) 000-010')).toBe('595981000010');
    expect(financeContactKey('0981000010')).not.toBe(financeContactKey('+595981000010'));
    expect(financeContactKey('manual-595981000010')).toBeUndefined();
    expect(financeContactKey('receita avulsa')).toBeUndefined();
  });
});
