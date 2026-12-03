// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FinancialTransaction, LeadInfo } from '../../../types';
import { FinanceDashboard } from '../FinanceDashboard';

afterEach(cleanup);
const tx: FinancialTransaction = {
  id: 'a', leadId: 'customer-a', leadName: 'Cliente A', leadPhone: '+595 (981) 000-010',
  productName: 'Extensão de cílios', amount: 50_000, appointmentTotalAmount: 550_000,
  verifiedPaymentAt: '2026-01-01T15:00:00Z', sourceRef: 'apt:appointment-1',
  paymentMethod: 'PIX', status: 'pago', date: '2026-01-01T15:00:00Z', operatorName: 'Operadora', channel: 'Atendimento',
};

describe('FinanceDashboard', () => {
  it('opens the matching conversation from the receivable and lets the operator review all movements', () => {
    const onOpenConversation = vi.fn();
    const onOpenLedger = vi.fn();
    render(<FinanceDashboard transactions={[tx]} status="ready" currency="PYG" locale="pt-BR" onOpenConversation={onOpenConversation} onOpenLedger={onOpenLedger} />);
    expect(screen.getByText('Extensão de cílios · Parcial')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir atendimento de Cliente A' }));
    expect(onOpenConversation).toHaveBeenCalledWith('595981000010');
    fireEvent.click(screen.getByRole('button', { name: 'Ver lançamentos' }));
    expect(onOpenLedger).toHaveBeenCalledOnce();
  });

  it('limits the contact view to their own income, with Spanish labels on the Paraguayan tenant', () => {
    const onClearContact = vi.fn();
    const other = { ...tx, id: 'b', leadName: 'Cliente B', leadPhone: '595981000011', productName: 'Não mostrar' };
    render(<FinanceDashboard transactions={[tx, other]} contact={{ ...tx, name: 'Cliente A', phone: '595981000010' } as unknown as LeadInfo} status="ready" currency="PYG" locale="es-PY" onOpenLedger={vi.fn()} onClearContact={onClearContact} />);
    expect(screen.getByRole('heading', { name: 'Finanzas' })).toBeTruthy();
    expect(screen.getByText('Extensão de cílios · Parcial')).toBeTruthy();
    expect(screen.queryByText(/Não mostrar/)).toBeNull();
    expect(screen.queryByText('Gastos pagados')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Quitar filtro' }));
    expect(onClearContact).toHaveBeenCalledOnce();
  });

  it.each(['error', 'incomplete'] as const)('does not show apparently valid totals when data is %s', status => {
    render(<FinanceDashboard transactions={[tx]} status={status} currency="PYG" locale="pt-BR" onOpenLedger={vi.fn()} />);
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Indicadores financeiros' })).toBeNull();
  });
});
