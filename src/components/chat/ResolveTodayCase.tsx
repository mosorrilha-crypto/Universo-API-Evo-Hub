import { useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../lib/apiClient';
import type { TodayResolutionAnchor } from '../../lib/atendimentoToday';

interface Props {
  anchor: TodayResolutionAnchor;
  isSpanish: boolean;
  onResolved: () => void;
  onCancel?: () => void;
}

export function ResolveTodayCase({ anchor, isSpanish, onResolved, onCancel }: Props) {
  const [confirming, setConfirming] = useState(false);
  const [status, setStatus] = useState<'idle' | 'saving' | 'stale' | 'error'>('idle');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const resolve = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setStatus('saving');
    try {
      const { conversationId, anchorMessageId } = anchor;
      const response = await apiFetch('/api/atendimento/today/resolve', {
        method: 'POST', signal: controller.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId, anchorMessageId }),
      });
      if (controller.signal.aborted) return;
      if (response.status === 409) { setStatus('stale'); return; }
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (controller.signal.aborted) return;
      if (data.resolved !== true) throw new Error();
      onResolved();
    } catch {
      if (!controller.signal.aborted) setStatus('error');
    } finally {
      request.current = null;
    }
  };

  const control = 'min-h-10 rounded-lg px-2.5 py-1.5 text-xs font-semibold disabled:opacity-60';
  if (!confirming) return <button type="button" className={control + ' text-emerald-300 hover:bg-emerald-900/40'}
    onClick={() => setConfirming(true)}>
    {isSpanish ? 'Marcar como resuelto' : 'Marcar como resolvido'}
  </button>;

  return <div className="space-y-1">
    <p className="text-xs text-slate-200">{isSpanish ? 'Sale de esta lista, pero la conversación queda guardada.' : 'Sai da fila, mas a conversa fica salva.'}</p>
    {status === 'stale' && <p role="alert" className="text-xs text-amber-200">{isSpanish ? 'La conversación cambió. Volvé a Hoy y actualizá la lista.' : 'A conversa mudou. Volte para Hoje e atualize a lista.'}</p>}
    {status === 'error' && <p role="alert" className="text-xs text-rose-200">{isSpanish ? 'No se pudo guardar. Intentá de nuevo.' : 'Não foi possível salvar. Tente de novo.'}</p>}
    <div className="flex flex-wrap gap-1">
      {status !== 'stale' && <button type="button" className={control + ' bg-emerald-900/60 text-emerald-100 hover:bg-emerald-800/70'} disabled={status === 'saving'} onClick={resolve}>
        {status === 'saving' ? (isSpanish ? 'Guardando…' : 'Salvando…') : (isSpanish ? 'Confirmar resolución' : 'Confirmar resolução')}
      </button>}
      <button type="button" className={control + ' text-slate-200 hover:bg-slate-800'} disabled={status === 'saving'} onClick={() => { setConfirming(false); setStatus('idle'); onCancel?.(); }}>
        {isSpanish ? 'Volver' : 'Voltar'}
      </button>
    </div>
  </div>;
}
