// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FinancialWorkspace } from '../FinancialWorkspace';

vi.mock('../AgendaFinanceiroCenter', () => ({
  AgendaFinanceiroCenter: () => <div>Resumo financeiro visível</div>,
}));

vi.mock('../FinancialOperationsCenter', () => ({
  FinancialOperationsCenter: ({ activeSection, onNavigateToSection }: { activeSection: string; onNavigateToSection?: (section: 'titles' | 'purchases' | 'inventory' | 'structure') => void }) => (
    <div>
      <p>Área operacional: {activeSection}</p>
      <button type="button" onClick={() => onNavigateToSection?.('purchases')}>Ir para compras</button>
    </div>
  ),
}));

const props = {
  transactions: [],
  leads: [],
  currentUser: { id: 'operator-a', tenantId: 'tenant-a', name: 'Operador', email: 'operador@empresa.test', role: 'manager' as const, avatar: '', department: '' },
  currency: 'BRL',
  locale: 'pt-BR',
  onAddTransaction: async () => true,
  onUpdateTransactionStatus: vi.fn(),
  onDeleteTransaction: vi.fn(),
  onToast: vi.fn(),
  recurringExpenses: [],
  onAddRecurringExpense: async () => true,
  onToggleRecurringExpense: vi.fn(),
  onDeleteRecurringExpense: vi.fn(),
};

afterEach(() => {
  cleanup();
});

function mobileNavigation(name: RegExp) {
  return screen.getAllByRole('button', { name }).find((button) => button.className.includes('text-center'));
}

describe('FinancialWorkspace — navegação por contexto', () => {
  it('abre no resumo e troca para títulos sem empilhar os dois painéis', () => {
    render(<FinancialWorkspace {...props} />);

    expect(screen.getByRole('heading', { name: 'Financeiro' })).not.toBeNull();
    expect(screen.queryByText('Área operacional: titles')).toBeNull();

    fireEvent.click(mobileNavigation(/títulos/i)!);

    expect(screen.queryByRole('heading', { name: 'Financeiro' })).toBeNull();
    expect(screen.getByText('Área operacional: titles')).not.toBeNull();
    expect(mobileNavigation(/títulos/i)?.getAttribute('aria-pressed')).toBe('true');
  });

  it('permite que um atalho contextual leve diretamente para compras', () => {
    render(<FinancialWorkspace {...props} />);

    fireEvent.click(mobileNavigation(/títulos/i)!);
    fireEvent.click(screen.getByRole('button', { name: 'Ir para compras' }));

    expect(screen.getByText('Área operacional: purchases')).not.toBeNull();
    const purchasesNavigation = mobileNavigation(/compras/i);
    expect(purchasesNavigation).toBeUndefined();
    expect(screen.getAllByRole('button', { name: /compras/i }).some(button => button.getAttribute('aria-pressed') === 'true')).toBe(true);
  });

  it('mantém estoque e estrutura no menu compacto Mais do celular', () => {
    render(<FinancialWorkspace {...props} />);

    fireEvent.click(mobileNavigation(/^mais$/i)!);

    expect(screen.getByRole('menu')).not.toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: /estoque/i }));

    expect(screen.getByText('Área operacional: inventory')).not.toBeNull();
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
