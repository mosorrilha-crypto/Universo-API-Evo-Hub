// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { crmLeadScope, readScopedCrmCache } from '../crmLeadScope';
import { leadsCacheKey, useCrmLeadSnapshot } from '../../hooks/useCrmLeadSnapshot';
import type { LeadInfo, UserProfile } from '../../types';

const operator = { id: 'op', role: 'saas_admin', tenantId: 'tenant-a' } as UserProfile;
const lead = (tenantId: string, id: string): LeadInfo => ({ tenantId, id, name: id, phone: id, timestamp: '', status: 'pending' });

afterEach(() => localStorage.clear());

describe('CRM tenant-scoped snapshots', () => {
  it('only lets SaaS admins read a scope different from their login tenant', () => {
    expect(crmLeadScope({ id: 'operator', role: 'operator', tenantId: 'home' }, 'other')).toBeNull();
    expect(crmLeadScope({ id: 'admin', role: 'saas_admin', tenantId: 'home' }, 'other')).toEqual({ userId: 'admin', tenantId: 'other' });
  });

  it('does not list another tenant or unverifiable old cached records', () => {
    const rows = [lead('tenant-a', 'real-1'), lead('tenant-b', 'real-2'), { id: 'untagged', phone: '3' }];
    expect(readScopedCrmCache({ getItem: () => JSON.stringify(rows) }, 'any', 'tenant-a')).toEqual([rows[0]]);
    expect(readScopedCrmCache({ getItem: () => 'not JSON' }, 'any', 'tenant-a')).toEqual([]);
  });

  it('keeps the tenant B cache and rejects a delayed tenant A update after switching', () => {
    const a = lead('tenant-a', 'a'), b = lead('tenant-b', 'b');
    localStorage.setItem(leadsCacheKey('tenant-a'), JSON.stringify([a]));
    localStorage.setItem(leadsCacheKey('tenant-b'), JSON.stringify([b, a])); // old polluted cache
    const renderRows: Array<{ tenant: string; ids: string[] }> = [];
    const { result, rerender } = renderHook(({ tenant }) => {
      const out = useCrmLeadSnapshot(operator, tenant);
      renderRows.push({ tenant, ids: out.leads.map(row => row.id) });
      return out;
    }, { initialProps: { tenant: 'tenant-a' } });
    const delayedTenantASetter = result.current.setLeads;
    expect(result.current.leads).toEqual([a]);
    rerender({ tenant: 'tenant-b' });
    expect(result.current.leads).toEqual([b]);
    expect(renderRows.filter(row => row.tenant === 'tenant-b').every(row => !row.ids.includes('a'))).toBe(true);
    act(() => delayedTenantASetter([lead('tenant-a', 'late-response')]));
    expect(result.current.leads).toEqual([b]);
    expect(JSON.parse(localStorage.getItem(leadsCacheKey('tenant-b'))!)).toEqual([b]);
    rerender({ tenant: 'tenant-a' });
    expect(result.current.leads).toEqual([a]);
  });
});
