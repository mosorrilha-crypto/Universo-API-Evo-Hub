import { useEffect, useState } from 'react';
import { PauseCircle, PlayCircle } from 'lucide-react';
import { apiFetch } from '../../lib/apiClient';

type ControlState = 'loading' | 'unavailable' | 'paused' | 'available' | 'unknown';

/** The WhatsApp lead's manual pause, not the tenant-wide agent status. */
export function CrmLeadAiControl({ phone, hasConversation, isSpanish }: {
  phone: string;
  hasConversation: boolean;
  isSpanish: boolean;
}) {
  const [state, setState] = useState<ControlState>('loading');
  const [loadVersion, setLoadVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!hasConversation) return;
    const controller = new AbortController();
    setState('loading');
    setError(null);
    void apiFetch(`/api/crm/leads/${encodeURIComponent(phone)}/ai-pause`, { signal: controller.signal })
      .then(async (response) => {
        if (controller.signal.aborted) return;
        if (response.status === 404) { setState('unavailable'); return; }
        if (!response.ok) throw new Error();
        const { paused } = await response.json();
        if (typeof paused !== 'boolean') throw new Error();
        if (!controller.signal.aborted) setState(paused ? 'paused' : 'available');
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setState('unknown');
        setError(isSpanish ? 'No pude consultar la pausa de IA.' : 'Não foi possível consultar a pausa da IA.');
      });
    return () => controller.abort();
  }, [hasConversation, phone, loadVersion, isSpanish]);

  async function togglePause() {
    if (busy || (state !== 'paused' && state !== 'available')) return;
    setBusy(true);
    setError(null);
    try {
      const response = await apiFetch(`/api/conversations/${encodeURIComponent(phone)}/state`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ aiBlocked: state === 'available' }),
      });
      if (response.status === 404) { setState('unavailable'); return; }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (data.success !== true || data.conversation?.phone !== phone) throw new Error();
      setState(data.conversation.aiBlockedAt ? 'paused' : 'available');
    } catch {
      setState('unknown');
      setError(isSpanish ? 'No pude confirmar el cambio.' : 'Não foi possível confirmar a alteração.');
    } finally {
      setBusy(false);
    }
  }

  if (!hasConversation || state === 'unavailable') return (
    <p className="text-xs text-slate-400">{isSpanish
      ? 'La pausa de IA estará disponible cuando este contacto tenga una conversación en Atención.'
      : 'A pausa da IA fica disponível quando este contato tiver uma conversa no Atendimento.'}</p>
  );
  if (state === 'loading') return <p className="text-xs text-slate-400" role="status">{isSpanish ? 'Consultando la pausa de IA…' : 'Consultando pausa da IA…'}</p>;
  if (state === 'unknown') return <div className="text-xs text-rose-300">
    <p role="status">{error}</p>
    <button type="button" className="mt-1 underline" onClick={() => setLoadVersion(value => value + 1)}>
      {isSpanish ? 'Consultar de nuevo' : 'Consultar de novo'}
    </button>
  </div>;

  const paused = state === 'paused';
  const Icon = paused ? PlayCircle : PauseCircle;
  return <div className="space-y-1">
    <button type="button" disabled={busy} onClick={() => void togglePause()}
      className="flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-bold text-slate-100 hover:bg-slate-800 disabled:opacity-50">
      <Icon className="h-4 w-4" />
      {busy ? (isSpanish ? 'Guardando…' : 'Salvando…') : paused
        ? (isSpanish ? 'Reanudar IA' : 'Retomar IA')
        : (isSpanish ? 'Pausar IA' : 'Pausar IA')}
    </button>
    <p className="text-xs text-slate-400" role="status">{paused
      ? (isSpanish ? 'IA pausada para este contacto.' : 'IA pausada para este contato.')
      : (isSpanish ? 'Sin pausa manual para este contacto.' : 'Sem pausa manual para este contato.')}</p>
  </div>;
}
