// @vitest-environment jsdom
// Regression: fetching, not just rendering, is paged.
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WhatsAppLeadsSim } from '../WhatsAppLeadsSim';
import { emptyKnowledgeBase } from '../AgentKnowledgeBase';
import { AppPreferencesProvider } from '../../contexts/AppPreferencesContext';
import { INITIAL_TENANTS } from '../../data/mockTenants';
import { apiFetch } from '../../lib/apiClient';

const jsonResponse = (body: unknown, ok = true) => ({
  ok,
  status: ok ? 200 : 500,
  json: async () => body,
} as Response);

const LEAD_COUNT = 150;

let leadListRowRenderedIds: Set<string>;
let todayEnabled = false;
let hideContactSummary = false;
let mobilePreviewAllowed = false;
vi.mock('../chat/LeadListRow', () => ({
  LeadListRow: (props: { lead: { id: string; name: string }; onSelect: () => void }) => {
    leadListRowRenderedIds.add(props.lead.id);
    return React.createElement('button', { 'data-lead-id': props.lead.id, onClick: props.onSelect }, props.lead.name);
  },
}));

vi.mock('../../lib/apiClient', () => ({
  apiFetch: vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === '/api/atendimento/today/older') {
      return jsonResponse({ items: [{ id: 'older', phone: '595984000001', name: 'Contato mais antigo',
        responsible: null, at: '2026-12-02T08:00:00Z', reason: 'customer_question', hasConversation: true }],
        nextCursor: null, lookbackDays: 7 });
    }
    if (url === '/api/atendimento/today') {
      return jsonResponse({ generatedAt: '2026-12-05T10:00:00Z', bookingsAvailable: true,
        reply: [{ id: 'reply', phone: '595984000001', name: 'Contato da fila Hoje', responsible: 'Monique',
          at: '2026-12-05T08:00:00Z', reason: 'price_question', hasConversation: true }],
        followUp: [],
        booking: [{ id: 'book', phone: '59598400123', name: 'Reserva do piloto', responsible: null,
          at: '2026-12-05T08:00:00Z', reason: 'hold_waiting_deposit', hasConversation: false }],
        more: { reply: false, followUp: false, booking: false },
      });
    }
    if (url.startsWith('/api/conversations?archived=true')) {
      const conversations = Array.from({ length: LEAD_COUNT }, (_, i) => ({
        phone: `59598400${String(i).padStart(4, '0')}`,
        name: `Lead ${String(i).padStart(3, '0')}`,
        messages: [{ id: `m${i}`, sender: 'lead', text: 'Oi', timestamp: new Date(Date.now() - i * 1000).toISOString() }],
        lastMessageId: `m${i}`,
        lastMessageSender: 'lead',
        updatedAt: new Date(Date.now() - i * 1000).toISOString(),
        unreadCount: 0,
        lastLeadMessageAt: new Date(Date.now() - i * 1000).toISOString(),
      }));
      const params = new URL(url, 'https://local.test').searchParams;
      const offset = Number(params.get('offset'));
      const limit = Number(params.get('pageSize'));
      const query = params.get('q');
      const matches = query ? conversations.filter((c) => c.name.toLowerCase().includes(query.toLowerCase())) : conversations;
      return jsonResponse({
        conversations: matches.slice(offset, offset + limit),
        nextOffset: offset + limit < matches.length ? offset + limit : null,
        todayEnabled,
        hideContactSummary,
        todayMobilePreviewAllowed: mobilePreviewAllowed,
      });
    }
    return jsonResponse({}, false);
  }),
  getTenantOverride: () => null,
}));

if (!Element.prototype.scrollTo) {
  Element.prototype.scrollTo = vi.fn();
}

class FakeEventSource {
  close() {}
}
vi.stubGlobal('EventSource', FakeEventSource as any);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  todayEnabled = false;
  hideContactSummary = false;
  mobilePreviewAllowed = false;
});

function scrollListToBottom(container: Element) {
  Object.defineProperty(container, 'scrollHeight', { value: 100000, configurable: true });
  Object.defineProperty(container, 'clientHeight', { value: 800, configurable: true });
  Object.defineProperty(container, 'scrollTop', { value: 99500, configurable: true });
  fireEvent.scroll(container);
}

describe('WhatsAppLeadsSim — carregamento progressivo da lista de conversas', () => {
  it('renderiza só o primeiro lote (60) de ~150 conversas, e carrega mais ao rolar até perto do fim', async () => {
    leadListRowRenderedIds = new Set();
    const { container } = render(
      <AppPreferencesProvider>
        <WhatsAppLeadsSim onSaveTranscript={vi.fn()} activeTenant={INITIAL_TENANTS[0]} knowledgeBase={emptyKnowledgeBase} />
      </AppPreferencesProvider>
    );

    await waitFor(() => expect(screen.getAllByText('Lead 000').length).toBeGreaterThan(0));

    // Primeiro lote: só as 60 primeiras conversas (mais recentes primeiro)
    // devem ter sido renderizadas — nenhuma das últimas (ex: "Lead 149").
    expect(leadListRowRenderedIds.size).toBe(60);
    expect(screen.queryByText('Lead 149')).toBeNull();
    expect(screen.queryByRole('button', { name: /^(Hoje|Hoy)$/ })).toBeNull();
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('pageSize=60&offset=0&scope=active'));

    const scrollContainer = container.querySelector('.overflow-y-auto.divide-y') as HTMLElement;
    expect(scrollContainer).not.toBeNull();

    scrollListToBottom(scrollContainer);
    await waitFor(() => expect(leadListRowRenderedIds.size).toBe(120));
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('pageSize=60&offset=60&scope=active'));

    scrollListToBottom(scrollContainer);
    await waitFor(() => expect(leadListRowRenderedIds.size).toBe(150));

    // Rolar de novo no fim não deve tentar passar do total real de conversas.
    scrollListToBottom(scrollContainer);
    expect(leadListRowRenderedIds.size).toBe(150);
  });

  it.each(['lg:flex', 'lg:hidden'])('shows only Ficha IA and Escalonamentos when contact is disabled (%s)', async (layout) => {
    leadListRowRenderedIds = new Set();
    hideContactSummary = true;
    render(<AppPreferencesProvider>
      <WhatsAppLeadsSim onSaveTranscript={vi.fn()} activeTenant={INITIAL_TENANTS[0]} knowledgeBase={emptyKnowledgeBase} />
    </AppPreferencesProvider>);
    fireEvent.click(await screen.findByRole('button', { name: 'Lead 000' }));
    const trigger = screen.getAllByTitle('Ficha IA').find(button => button.classList.contains(layout));
    expect(trigger).toBeDefined();
    fireEvent.click(trigger!);
    const aiTab = await screen.findByText(/^Ficha IA$/, { selector: 'button' });
    expect(aiTab.className).toContain('border-emerald-400');
    expect(screen.queryByRole('button', { name: /^(Contato|Ficha do Contato)$/ })).toBeNull();
    expect(screen.queryByText('Jornada do Contato')).toBeNull();
    expect(vi.mocked(apiFetch).mock.calls.some(([url]) => String(url).endsWith('/journey'))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Escalonamentos' }));
    expect(aiTab.className).not.toContain('border-emerald-400');
    fireEvent.click(aiTab);
    expect(aiTab.className).toContain('border-emerald-400');
  });

  it('searches for a contact beyond the first page on the server', async () => {
    leadListRowRenderedIds = new Set();
    render(
      <AppPreferencesProvider>
        <WhatsAppLeadsSim onSaveTranscript={vi.fn()} activeTenant={INITIAL_TENANTS[0]} knowledgeBase={emptyKnowledgeBase} />
      </AppPreferencesProvider>
    );
    await waitFor(() => expect(screen.getAllByText('Lead 000').length).toBeGreaterThan(0));
    expect(screen.queryByText('Lead 149')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText(/buscar|pesquisar/i), { target: { value: 'Lead 149' } });
    await waitFor(() => expect(screen.getByText('Lead 149')).toBeTruthy());
    expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('q=Lead+149'));
  });

  it('switches the mobile layout only in the current mounted session', async () => {
    leadListRowRenderedIds = new Set();
    todayEnabled = true;
    mobilePreviewAllowed = true;
    const previous = window.matchMedia;
    window.matchMedia = (query: string) => ({
      matches: query.includes('max-width: 1023px'), media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);
    const component = () => <AppPreferencesProvider>
      <WhatsAppLeadsSim onSaveTranscript={vi.fn()} activeTenant={INITIAL_TENANTS[0]} knowledgeBase={emptyKnowledgeBase} />
    </AppPreferencesProvider>;
    const nav = () => screen.queryByRole('navigation', { name: /Visão do atendimento|Vista de atención/ });
    const enable = () => screen.findByRole('button', { name: /Testar visual móvel|Probar el diseño móvil/ });
    try {
      const view = render(component());
      fireEvent.click(await screen.findByRole('button', { name: /^(Hoje|Hoy)$/ }));
      expect(nav()).toBeNull();
      fireEvent.click(await enable());
      await waitFor(() => expect(nav()).toBeTruthy());
      expect(vi.mocked(apiFetch).mock.calls.filter(([url]) => url === '/api/atendimento/today')).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: /Voltar ao visual anterior|Volver al diseño anterior/ }));
      expect(nav()).toBeNull();
      fireEvent.click(await enable());
      await waitFor(() => expect(nav()).toBeTruthy());
      view.unmount();
      render(component());
      fireEvent.click(await screen.findByRole('button', { name: /^(Hoje|Hoy)$/ }));
      await enable();
      expect(nav()).toBeNull();
    } finally {
      window.matchMedia = previous;
    }
  });

  it('preserva a busca, a posição e os cartões carregados ao voltar de uma conversa na prévia móvel', async () => {
    leadListRowRenderedIds = new Set();
    todayEnabled = true;
    mobilePreviewAllowed = true;
    const previous = window.matchMedia;
    window.matchMedia = (query: string) => ({
      matches: query.includes('max-width: 1023px'), media: query,
      addEventListener: vi.fn(), removeEventListener: vi.fn(),
    } as unknown as MediaQueryList);

    function Harness() {
      const [request, setRequest] = React.useState<{ phone: string; id: number }>();
      return <AppPreferencesProvider>
        <WhatsAppLeadsSim onSaveTranscript={vi.fn()} activeTenant={INITIAL_TENANTS[0]} knowledgeBase={emptyKnowledgeBase}
          openLeadPhone={request?.phone} openLeadRequestId={request?.id}
          onOpenTodayConversation={phone => setRequest({ phone, id: 1 })} />
      </AppPreferencesProvider>;
    }

    try {
      const { container } = render(<Harness />);
      fireEvent.click(await screen.findByRole('button', { name: /^(Hoje|Hoy)$/ }));
      fireEvent.click(await screen.findByRole('button', { name: /Testar visual móvel|Probar el diseño móvil/ }));
      const nav = screen.getByRole('navigation', { name: /Visão do atendimento|Vista de atención/ });
      const openConversations = () => fireEvent.click(within(nav).getByRole('button', { name: /^(Conversas|Conversaciones)$/ }));
      const back = () => fireEvent.click(screen.getByTitle(/voltar.*lista|volver.*lista/i));
      openConversations();

      const search = screen.getByPlaceholderText(/buscar|pesquisar/i) as HTMLInputElement;
      fireEvent.change(search, { target: { value: 'Lead 00' } });
      await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('q=Lead+00')));
      const filter = screen.getByTitle(/^(Filtrar conversas|Filtrar conversaciones)$/);
      fireEvent.click(filter);
      fireEvent.click(screen.getByTitle(/^(Contatos com mensagem|Contactos con mensaje).*24h/));
      await waitFor(() => expect(apiFetch).toHaveBeenCalledWith(expect.stringContaining('filter=window_open')));
      const list = container.querySelector('.overflow-y-auto.divide-y') as HTMLElement;
      Object.defineProperty(list, 'scrollHeight', { value: 1000, configurable: true });
      Object.defineProperty(list, 'clientHeight', { value: 500, configurable: true });
      list.scrollTop = 165;
      fireEvent.click(within(list).getByRole('button', { name: 'Lead 001' }));
      list.scrollTop = 0; // Simula o reset de um scroller ocultado pelo navegador.
      back();
      expect(search.value).toBe('Lead 00');
      expect(list.scrollTop).toBe(165);
      expect(filter.classList.contains('is-active')).toBe(true);

      fireEvent.click(within(nav).getByRole('button', { name: /^(Hoje|Hoy)$/ }));
      const today = screen.getByRole('region', { name: /Hoje no Atendimento|Hoy en Atención/ });
      expect(await within(today).findByText(/possível dúvida de preço|posible consulta de precio/)).toBeTruthy();
      expect(within(today).getByText(/falta confirmar o sinal|falta confirmar la seña/i)).toBeTruthy();
      fireEvent.click(within(today).getByRole('button', { name: /Carregar pendências antigas|Cargar pendientes anteriores/ }));
      const older = within(today).getByRole('region', { name: /Pendências antigas|Pendientes anteriores/ });
      expect(await within(older).findByText(/Aguardando sua resposta|Espera tu respuesta/)).toBeTruthy();
      today.scrollTop = 255;
      fireEvent.click(within(older).getByRole('button', { name: /Abrir conversa/ }));
      today.scrollTop = 0;
      back();
      expect(today.scrollTop).toBe(255);
      expect(within(older).getByText('Contato mais antigo')).toBeTruthy();
      expect(vi.mocked(apiFetch).mock.calls.filter(([path]) => path === '/api/atendimento/today')).toHaveLength(2);
      expect(vi.mocked(apiFetch).mock.calls.filter(([path]) => path === '/api/atendimento/today/older')).toHaveLength(1);
      openConversations();
      expect(search.value).toBe('Lead 00');
      expect(filter.classList.contains('is-active')).toBe(true);
    } finally {
      window.matchMedia = previous;
    }
  });

  it('loads Hoje only after its Atendimento button is opened and links the exact contact', async () => {
    leadListRowRenderedIds = new Set();
    todayEnabled = true;
    const onOpenTodayConversation = vi.fn();
    render(<AppPreferencesProvider>
      <WhatsAppLeadsSim onSaveTranscript={vi.fn()} activeTenant={INITIAL_TENANTS[0]} knowledgeBase={emptyKnowledgeBase}
        onOpenTodayConversation={onOpenTodayConversation} onGoToAgenda={vi.fn()} />
    </AppPreferencesProvider>);
    const open = await screen.findByRole('button', { name: /^(Hoje|Hoy)$/ });
    const todayRequests = () => vi.mocked(apiFetch).mock.calls.filter(([path]) => path === '/api/atendimento/today');
    expect(todayRequests()).toHaveLength(0);
    fireEvent.click(open);
    expect(await screen.findByText('Contato da fila Hoje')).toBeTruthy();
    expect(screen.getByText(/pré-reserva|pre-reserva/i)).toBeTruthy();
    expect(todayRequests()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Atualizar Hoje|Actualizar Hoy/ }));
    await waitFor(() => expect(todayRequests()).toHaveLength(2));
    fireEvent.click(await screen.findByRole('button', { name: /Abrir conversa/ }));
    expect(onOpenTodayConversation).toHaveBeenCalledExactlyOnceWith('595984000001');
    expect(screen.queryByText('Contato da fila Hoje')).toBeNull();
    expect(todayRequests().every(([, options]) => !options?.method)).toBe(true);
  });
});
