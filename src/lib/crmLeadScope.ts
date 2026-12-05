import type { LeadInfo, UserProfile } from '../types';

export function crmLeadScope(user: Pick<UserProfile, 'id' | 'tenantId' | 'role'> | null | undefined, selectedTenant: string) {
  if (!user || (user.role !== 'saas_admin' && user.tenantId !== selectedTenant)) return null;
  return { userId: user.id, tenantId: selectedTenant };
}

/** Old versions could copy a previous tenant's cache into this key. */
export function readScopedCrmCache(storage: Pick<Storage, 'getItem'>, key: string, tenantId: string): LeadInfo[] {
  try {
    const data: unknown = JSON.parse(storage.getItem(key) || '[]');
    return Array.isArray(data) ? data.filter((row): row is LeadInfo =>
      row && row.tenantId === tenantId && typeof row.id === 'string' && typeof row.phone === 'string',
    ) : [];
  } catch {
    return [];
  }
}
