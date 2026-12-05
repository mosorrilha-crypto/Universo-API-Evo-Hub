import { useEffect, useState } from 'react';
import type { EscalationInfo } from '../types';
import { apiFetch } from '../lib/apiClient';
import { startVisiblePolling } from '../lib/visiblePolling';

interface EscalationPage {
  escalations: EscalationInfo[];
  total: number | null;
  overdue: number | null;
  nextOffset: number | null;
}

export function useEscalationPage(tenantId: string, params: string | null, revision = 0, interval = 8000) {
  const key = params === null ? null : JSON.stringify([tenantId, params]);
  const [current, setCurrent] = useState<{ key: string; page?: EscalationPage; failed?: boolean }>();
  useEffect(() => {
    if (params === null || key === null) return;
    let cancelled = false;
    const stop = startVisiblePolling(async () => {
      try {
        const res = await apiFetch('/api/escalations/page?' + params);
        if (!res.ok) throw new Error('Não foi possível carregar escalonamentos.');
        const page: EscalationPage = await res.json();
        if (!cancelled) setCurrent({ key, page });
      } catch {
        if (!cancelled) setCurrent(prev => ({ key, page: prev?.key === key ? prev.page : undefined, failed: true }));
      }
    }, interval);
    return () => { cancelled = true; stop(); };
  }, [interval, key, params, revision]);
  return key !== null && current?.key === key ? current : undefined;
}
