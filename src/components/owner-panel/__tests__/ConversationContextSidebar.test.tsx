// @vitest-environment jsdom
/**
 * TASK-0375 (pedido direto): a "Ficha do Contato" vira um mini-prontuário —
 * remove o círculo de avatar (nunca havia foto real ali, a Meta Cloud API
 * não expõe foto de perfil de contato), aumenta o destaque do nome, o botão
 * "Copiar" passa a copiar um bloco de texto formatado (não só o telefone
 * cru), "Observações" para de cortar com reticências, e ganha edição inline
 * (mesmo campo `conversation_summary` já editável na Ficha IA).
 */
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConversationContextSidebar } from '../ConversationContextSidebar';
import type { ContactProfileData } from '../ownerPanelTypes';

afterEach(() => cleanup());

const LONG_NOTE = 'Cliente pediu para remarcar para a tarde, prefere terças ou quintas, já perguntou sobre o preço do combo completo duas vezes nesta semana.';

const baseContact: ContactProfileData = {
  name: 'Gisela Mariel',
  phone: '595992482568',
  interest: 'Combo Micro Cejas + Labios',
  hasBooked: false,
  firstContactAt: '20:53',
  notes: LONG_NOTE,
};

describe('ConversationContextSidebar — prontuário', () => {
  it.each([false, true])('oculta a ficha sem retirar agenda e pagamentos (mobile=%s)', (isMobile) => {
    const onOpenManualAppointment = vi.fn();
    const onRegisterPayment = vi.fn();
    const onSaveMemory = vi.fn(async () => undefined);
    render(<ConversationContextSidebar
      contact={baseContact} agentStatus="active" isMobile={isMobile} hideContactSummary
      crmScopeKey="empresa-teste" onSaveMemory={onSaveMemory}
      onOpenManualAppointment={onOpenManualAppointment} onRegisterPayment={onRegisterPayment}
    />);
    for (const hidden of ['Ficha do atendimento', 'Copiar ficha', 'Etapa do funil', 'Acompanhamento manual', LONG_NOTE]) {
      expect(screen.queryByText(hidden)).toBeNull();
    }
    expect(screen.queryByTitle('Editar observações')).toBeNull();
    expect(screen.getByText('Abrir WhatsApp')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Cadastrar' }));
    fireEvent.click(screen.getByRole('button', { name: 'Registrar' }));
    expect(onOpenManualAppointment).toHaveBeenCalledOnce();
    expect(onRegisterPayment).toHaveBeenCalledOnce();
    expect(onSaveMemory).not.toHaveBeenCalled();
  });

  it('não renderiza mais o círculo de avatar com iniciais', () => {
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" />);
    expect(screen.queryByText('G')).toBeNull();
  });

  it('nome aparece com destaque maior (text-xl)', () => {
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" />);
    const heading = screen.getByText('Gisela Mariel');
    expect(heading.className).toContain('text-xl');
  });

  it('Observações mostra o texto inteiro, sem truncar', () => {
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" />);
    const notes = screen.getByText(LONG_NOTE);
    expect(notes.className).not.toContain('truncate');
  });

  it('botão "Copiar ficha" copia um bloco de texto formatado com os campos da ficha', () => {
    const writeText = vi.fn();
    Object.assign(navigator, { clipboard: { writeText } });

    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" />);
    fireEvent.click(screen.getByText('Copiar ficha'));

    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = writeText.mock.calls[0][0] as string;
    expect(copied).toContain('Nome: Gisela Mariel');
    expect(copied).toContain('Telefone: 595992482568');
    expect(copied).toContain('Interesse: Combo Micro Cejas + Labios');
    expect(copied).toContain('Agendou?: não');
    expect(copied).toContain(`Observações: ${LONG_NOTE}`);
  });

  it('sem onSaveMemory, o lápis de edição de Observações não aparece', () => {
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" />);
    expect(screen.queryByTitle('Editar observações')).toBeNull();
  });

  it('com onSaveMemory, edita Observações inline e salva só o conversationSummary', async () => {
    const onSaveMemory = vi.fn(async () => undefined);
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" onSaveMemory={onSaveMemory} />);

    fireEvent.click(screen.getByTitle('Editar observações'));
    const textarea = screen.getByDisplayValue(LONG_NOTE);
    fireEvent.change(textarea, { target: { value: 'Prefere atendimento às terças à tarde.' } });
    fireEvent.click(screen.getByText('Salvar'));

    expect(onSaveMemory).toHaveBeenCalledWith({ conversationSummary: 'Prefere atendimento às terças à tarde.' });
  });

  it('cancelar a edição não chama onSaveMemory e restaura o texto original', () => {
    const onSaveMemory = vi.fn(async () => undefined);
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" onSaveMemory={onSaveMemory} />);

    fireEvent.click(screen.getByTitle('Editar observações'));
    fireEvent.change(screen.getByDisplayValue(LONG_NOTE), { target: { value: 'rascunho descartado' } });
    fireEvent.click(screen.getByText('Cancelar'));

    expect(onSaveMemory).not.toHaveBeenCalled();
    expect(screen.getByText(LONG_NOTE)).not.toBeNull();
  });
});

// Achado real (print anotado: banner "aguardando comprovante" no topo da
// conversa, mas a Ficha do Contato dizia "Agendou? sim" / "Agendamento
// Confirmado" / "confirmado" na lista de AGENDAMENTOS) — uma pré-reserva
// (payment_status 'awaiting_payment'/'pending_verification', sem evento real
// no Google Calendar ainda) nunca deve renderizar como se já estivesse
// confirmada. `WhatsAppLeadsSim.tsx` agora passa `status: 'pending_payment'`
// pro item de AGENDAMENTOS e um `funnelStage.name` distinto nesse caso — este
// componente só precisa saber tratar esse status sem chamá-lo de "confirmado".
describe('ConversationContextSidebar — pré-reserva não é agendamento confirmado', () => {
  const contactWithPendingReservation: ContactProfileData = {
    ...baseContact,
    hasBooked: false,
    funnelStage: { name: 'Pré-reserva — aguardando comprovante', currentStep: 4, totalSteps: 5 },
    upcomingAppointments: [
      { id: 'payment-appointment', date: '19/09/2026', time: '13:30', title: 'Combo Micro Cejas + Labios', status: 'pending_payment' },
    ],
  };

  it('mostra "pré-reserva — aguardando comprovante", nunca "confirmado", pro item pendente', () => {
    render(<ConversationContextSidebar contact={contactWithPendingReservation} agentStatus="active" />);
    expect(screen.getByText('pré-reserva — aguardando comprovante')).toBeTruthy();
    expect(screen.queryByText('confirmado')).toBeNull();
  });

  it('etapa do funil reflete a pré-reserva, não "Agendamento Confirmado"', () => {
    render(<ConversationContextSidebar contact={contactWithPendingReservation} agentStatus="active" />);
    expect(screen.getByText('Pré-reserva — aguardando comprovante')).toBeTruthy();
    expect(screen.queryByText('Agendamento Confirmado')).toBeNull();
  });
});

// TASK-0404 (pedido direto, print anotado): "unir o ícone de agenda com a
// função de agenda que já temos dentro da ficha do cliente" — o bloco
// Agendamentos ganha um botão de cadastro (só quando o contato ainda não tem
// nenhum agendamento, mesma regra que já valia pro botão que existia no
// cabeçalho) e um "editar horário" por agendamento que reaproveita o MESMO
// endpoint de remarcar já usado no widget de Agenda (nunca uma escrita nova).
describe('ConversationContextSidebar — cadastro e edição de horário (TASK-0404)', () => {
  const contactWithoutAppointment: ContactProfileData = { ...baseContact, upcomingAppointments: [] };
  const contactWithAppointment: ContactProfileData = {
    ...baseContact,
    upcomingAppointments: [
      {
        id: 'evt-1',
        date: '18/09/2026',
        time: '14:00',
        title: 'Combo Micro Cejas + Labios',
        status: 'scheduled',
        eventId: 'evt-1',
        startIso: '2026-09-18T14:00:00',
        endIso: '2026-09-18T15:00:00',
      },
    ],
  };

  it('mostra "Cadastrar" só quando não há agendamento ativo e a prop foi passada', () => {
    const onOpenManualAppointment = vi.fn();
    const { rerender } = render(
      <ConversationContextSidebar contact={contactWithoutAppointment} agentStatus="active" onOpenManualAppointment={onOpenManualAppointment} />
    );
    expect(screen.getByText('Cadastrar')).toBeTruthy();

    rerender(<ConversationContextSidebar contact={contactWithAppointment} agentStatus="active" onOpenManualAppointment={onOpenManualAppointment} />);
    expect(screen.queryByText('Cadastrar')).toBeNull();
  });

  it('clicar em "Cadastrar" chama onOpenManualAppointment', () => {
    const onOpenManualAppointment = vi.fn();
    render(<ConversationContextSidebar contact={contactWithoutAppointment} agentStatus="active" onOpenManualAppointment={onOpenManualAppointment} />);
    fireEvent.click(screen.getByText('Cadastrar'));
    expect(onOpenManualAppointment).toHaveBeenCalledTimes(1);
  });

  it('sem onRescheduleAppointment ou sem eventId, não mostra o lápis de "editar horário"', () => {
    render(<ConversationContextSidebar contact={contactWithAppointment} agentStatus="active" />);
    expect(screen.queryByTitle('Editar horário — atualiza o evento real no Google Calendar')).toBeNull();

    const pendingReservationWithoutEventId: ContactProfileData = {
      ...baseContact,
      upcomingAppointments: [{ id: 'payment-appointment', date: '19/09/2026', time: '13:30', title: 'Combo Micro Cejas + Labios', status: 'pending_payment' }],
    };
    render(<ConversationContextSidebar contact={pendingReservationWithoutEventId} agentStatus="active" onRescheduleAppointment={vi.fn()} />);
    expect(screen.queryByTitle('Editar horário — atualiza o evento real no Google Calendar')).toBeNull();
  });

  it('editar horário chama onRescheduleAppointment com o novo horário, preservando a duração original', async () => {
    const onRescheduleAppointment = vi.fn(async () => undefined);
    render(<ConversationContextSidebar contact={contactWithAppointment} agentStatus="active" onRescheduleAppointment={onRescheduleAppointment} />);

    fireEvent.click(screen.getByTitle('Editar horário — atualiza o evento real no Google Calendar'));
    const input = screen.getByDisplayValue('2026-09-18T14:00') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '2026-09-20T09:00' } });
    fireEvent.click(screen.getByTitle('Salvar novo horário'));

    expect(onRescheduleAppointment).toHaveBeenCalledWith('evt-1', '2026-09-20T09:00:00', '2026-09-20T10:00:00');
  });

  it('cancelar a edição de horário não chama onRescheduleAppointment', () => {
    const onRescheduleAppointment = vi.fn(async () => undefined);
    render(<ConversationContextSidebar contact={contactWithAppointment} agentStatus="active" onRescheduleAppointment={onRescheduleAppointment} />);

    fireEvent.click(screen.getByTitle('Editar horário — atualiza o evento real no Google Calendar'));
    fireEvent.click(screen.getByTitle('Cancelar'));

    expect(onRescheduleAppointment).not.toHaveBeenCalled();
    expect(screen.getByText('14:00 - Combo Micro Cejas + Labios')).toBeTruthy();
  });
});

// TASK-0410 (pedido direto: "se eu quiser adicionar outro recebimento do
// mesmo cliente... deve ficar registrado na ficha e sincronizado com o
// financeiro") — a seção Pagamentos só aparece quando o Financeiro está
// disponível (onRegisterPayment vem undefined senão) e mostra o histórico
// real (mesma FinancialTransaction do Financeiro) desse contato específico.
describe('ConversationContextSidebar — Pagamentos (TASK-0410)', () => {
  it('sem onRegisterPayment (módulo Financeiro desligado), a seção Pagamentos não aparece', () => {
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" />);
    expect(screen.queryByText('Pagamentos')).toBeNull();
  });

  it('com onRegisterPayment mas sem pagamentos, mostra o estado vazio', () => {
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" onRegisterPayment={vi.fn()} />);
    expect(screen.getByText('Pagamentos')).toBeTruthy();
    expect(screen.getByText('Nenhum pagamento registrado')).toBeTruthy();
  });

  it('lista os pagamentos reais do contato, mais recente primeiro (ordem já vem de quem chama)', () => {
    const contactWithPayments: ContactProfileData = {
      ...baseContact,
      payments: [
        { id: 'tx-2', amount: 400000, paymentMethod: 'Transferência Bancária', status: 'pendente', date: '2026-09-12T18:00:00Z', productName: 'Combo Micro Cejas + Labios — resto' },
        { id: 'tx-1', amount: 50000, paymentMethod: 'PIX', status: 'pago', date: '2026-09-11T13:51:00Z', productName: 'Combo Micro Cejas + Labios — seña' },
      ],
    };
    render(<ConversationContextSidebar contact={contactWithPayments} agentStatus="active" currency="PYG" onRegisterPayment={vi.fn()} />);

    expect(screen.getByText('Combo Micro Cejas + Labios — seña')).toBeTruthy();
    expect(screen.getByText('Combo Micro Cejas + Labios — resto')).toBeTruthy();
    expect(screen.getByText('pago')).toBeTruthy();
    expect(screen.getByText('pendente')).toBeTruthy();
  });

  it('clicar em "Registrar" chama onRegisterPayment', () => {
    const onRegisterPayment = vi.fn();
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" onRegisterPayment={onRegisterPayment} />);
    fireEvent.click(screen.getByText('Registrar'));
    expect(onRegisterPayment).toHaveBeenCalledTimes(1);
  });
});

describe('Ficha com campos manuais', () => {
  it('edita interesse diretamente na ficha', () => {
    const save = vi.fn(async () => undefined);
    render(<ConversationContextSidebar contact={baseContact} agentStatus="active" onSaveMemory={save} />);
    fireEvent.click(screen.getByTitle('Editar interesse'));
    fireEvent.change(screen.getByLabelText('Interesse'), { target: { value: 'Massagem' } });
    fireEvent.click(screen.getByText('Salvar'));
    expect(save).toHaveBeenCalledWith({ serviceInterest: 'Massagem' });
  });
  it('permite limpar o próximo passo sem modificar observações', () => {
    const save = vi.fn(async () => undefined);
    render(<ConversationContextSidebar contact={{ ...baseContact, nextBestAction: 'Enviar orçamento' }} agentStatus="active" onSaveMemory={save} />);
    fireEvent.click(screen.getByTitle('Editar próximo passo'));
    fireEvent.change(screen.getByLabelText('Próximo passo'), { target: { value: '' } });
    fireEvent.click(screen.getByText('Salvar'));
    expect(save).toHaveBeenCalledWith({ nextBestAction: null });
  });
});
