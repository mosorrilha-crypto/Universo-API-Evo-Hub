// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AtendimentoToday } from './AtendimentoToday';
import { apiFetch } from '../../lib/apiClient';

vi.mock('../../lib/apiClient', () => ({ apiFetch: vi.fn() }));

const mockFetch = vi.mocked(apiFetch);
const recent = { id: 'conversation-recent', phone: '59500001', name: 'Contato recente', responsible: null, at: '2026-12-05T14:00Z',
  reason: 'schedule_question', hasConversation: true, anchorMessageId: 'message-recent' };
const older = { ...recent, id: 'conversation-older', phone: '59500002', name: 'Contato antigo', anchorMessageId: 'message-older' };
const second = { ...older, id: 'conversation-page-two', name: 'Contato da segunda página', anchorMessageId: 'message-page-two' };
const initial = { generatedAt: '2026-12-05T15:00Z', bookingsAvailable: false, reply: [recent], followUp: [], booking: [],
  more: { reply: false, followUp: false, booking: false } };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const mount = (onOpenConversation = vi.fn()) => render(<AtendimentoToday isSpanish={false} onClose={vi.fn()} onOpenConversation={onOpenConversation} />);
const olderPath = '/api/atendimento/today/older';
const resolvePath = '/api/atendimento/today/resolve';

afterEach(() => { cleanup(); vi.resetAllMocks(); });

describe('Hoje no Atendimento: pendências antigas e resolução', () => {
  it('does not fetch old cases in the background; paginates only on request and sends the exact thread anchor', async () => {
    mockFetch.mockImplementation(async input => {
      if (input === olderPath) return json({ items: [older], nextCursor: 'a?b%', lookbackDays: 7 });
      if (input === olderPath + '?cursor=a%3Fb%25') return json({ items: [older, second], nextCursor: null, lookbackDays: 7 });
      return json(initial);
    });
    const open = vi.fn();
    mount(open);
    const olderButton = await screen.findByRole('button', { name: 'Carregar pendências antigas' });
    expect(mockFetch.mock.calls.map(([url]) => url)).toEqual(['/api/atendimento/today']);
    fireEvent.click(olderButton);
    expect(await screen.findByText('Contato antigo')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ver mais pendências' }));
    const thread = await screen.findByText('Contato da segunda página');
    const button = thread.closest('li')?.querySelector('button');
    expect(button).toBeTruthy();
    fireEvent.click(button!);
    expect(open).toHaveBeenCalledExactlyOnceWith(second.phone, { phone: second.phone, conversationId: second.id, anchorMessageId: second.anchorMessageId });
    expect(screen.getAllByText('Contato antigo')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Ver mais pendências' })).toBeNull();
  });

  it('removes only the resolved case after explicit confirmation', async () => {
    mockFetch.mockImplementation(async input => input === resolvePath ? json({ resolved: true }) : json(initial));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar como resolvido' }));
    expect(mockFetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolução' }));
    await waitFor(() => expect(screen.queryByText(recent.name)).toBeNull());
    expect(mockFetch).toHaveBeenCalledWith(resolvePath, expect.objectContaining({ method: 'POST',
      body: JSON.stringify({ conversationId: recent.id, anchorMessageId: recent.anchorMessageId }) }));
    expect(screen.getByRole('status').textContent).toContain('Marcado como resolvido');
  });

  it('keeps a stale case, says it changed, and refreshes on request only', async () => {
    mockFetch.mockImplementation(async input => input === resolvePath ? json({}, 409) : json(initial));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Marcar como resolvido' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar resolução' }));
    expect((await screen.findByRole('alert')).textContent).toContain('A conversa mudou');
    expect(screen.getByText(recent.name)).toBeTruthy();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole('button', { name: 'Atualizar Hoje' }));
    await waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(3));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
