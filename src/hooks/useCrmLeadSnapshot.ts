import { useEffect, useRef, useState } from 'react';
import type { LeadInfo, UserProfile } from '../types';
import { crmLeadScope, readScopedCrmCache } from '../lib/crmLeadScope';

export const leadsCacheKey = (tenantId: string) => `saas_crm_leads_${tenantId}`;
const EMPTY: LeadInfo[] = [];

export function useCrmLeadSnapshot(user: UserProfile | null, selectedTenant: string) {
  const scope = crmLeadScope(user, selectedTenant);
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const [snapshot, setSnapshot] = useState<{ tenantId: string; userId: string; rows: LeadInfo[] } | null>(null);
  const matched = Boolean(scope && snapshot && snapshot.tenantId === scope.tenantId && snapshot.userId === scope.userId);

  useEffect(() => {
    if (!matched || !snapshot) return;
    try {
      localStorage.setItem(leadsCacheKey(snapshot.tenantId), JSON.stringify(snapshot.rows));
    } catch { /* A full/unavailable browser cache must not block CRM operations. */ }
  }, [matched, snapshot]);

  useEffect(() => {
    if (!scope) { setSnapshot(null); return; }
    const { tenantId, userId } = scope;
    setSnapshot({ tenantId, userId, rows: readScopedCrmCache(localStorage, leadsCacheKey(tenantId), tenantId) });
  }, [scope?.tenantId, scope?.userId]);

  const setLeads = (update: LeadInfo[] | ((previous: LeadInfo[]) => LeadInfo[])) => {
    if (!scope) return;
    const { tenantId, userId } = scope;
    setSnapshot(previous => {
      // Ignore asynchronous completions originating from a previously open tenant.
      if (scopeRef.current?.tenantId !== tenantId || scopeRef.current.userId !== userId) return previous;
      const previousRows = previous?.tenantId === tenantId && previous.userId === userId ? previous.rows : EMPTY;
      const rows = typeof update === 'function' ? update(previousRows) : update;
      return { tenantId, userId, rows: rows.map(row => row.tenantId === tenantId ? row : { ...row, tenantId }) };
    });
  };

  return { leadScope: scope, leads: matched ? snapshot!.rows : EMPTY, setLeads, clearLeads: () => setSnapshot(null) };
}
