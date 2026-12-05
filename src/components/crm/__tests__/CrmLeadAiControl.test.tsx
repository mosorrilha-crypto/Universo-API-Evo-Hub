// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CrmLeadAiControl } from '../CrmLeadAiControl';
import { apiFetch } from '../../../lib/apiClient';

vi.mock('../../../lib/apiClient', () => ({ apiFetch: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

const phone = '595981111111';
const response = (value: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => value }) as Response;

describe('Pausa de IA por contato no CRM', () => {
  it('lê o estado pontual e só alterna a pausa desta conversa mediante confirmação', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(response({ paused: false }))
      .mockResolvedValueOnce(response({ success: true, conversation: { phone, aiBlockedAt: '2026-12-05T17:00:00Z' } }))
      .mockResolvedValueOnce(response({ success: true, conversation: { phone } }));
    render(<CrmLeadAiControl phone={phone} hasConversation isSpanish={false} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pausar IA' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retomar IA' }));
    await screen.findByRole('button', { name: 'Pausar IA' });
    const calls = vi.mocked(apiFetch).mock.calls;
    expect(calls.map(([path]) => path)).toEqual([
      `/api/crm/leads/${phone}/ai-pause`, `/api/conversations/${phone}/state`, `/api/conversations/${phone}/state`,
    ]);
    expect(calls.slice(1).map(([, opts]) => [opts?.method, JSON.parse(String(opts?.body))])).toEqual([
      ['PATCH', { aiBlocked: true }], ['PATCH', { aiBlocked: false }],
    ]);
  });

  it('orienta o lead sem conversa sem fazer chamadas', () => {
    render(<CrmLeadAiControl phone={phone} hasConversation={false} isSpanish={false} />);
    expect(screen.getByText(/quando este contato tiver uma conversa/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('não presume alteração após falha e relê o estado sem repetir PATCH', async () => {
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(response({ paused: true }))
      .mockResolvedValueOnce(response({}, 503))
      .mockResolvedValueOnce(response({ paused: true }));
    render(<CrmLeadAiControl phone={phone} hasConversation isSpanish />);
    fireEvent.click(await screen.findByRole('button', { name: 'Reanudar IA' }));
    expect(await screen.findByText('No pude confirmar el cambio.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Consultar de nuevo' }));
    await screen.findByRole('button', { name: 'Reanudar IA' });
    expect(vi.mocked(apiFetch).mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
  });
});
