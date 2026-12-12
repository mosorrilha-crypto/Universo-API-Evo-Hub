import { afterEach, describe, expect, it, vi } from 'vitest';
import { initDb } from '../db';
import { isFreshEvolutionReplyBatch, isFreshEvolutionTimestamp } from '../evolutionReplyFreshness';
import { createFakeSupabase } from './fakeSupabase';

const T = 'daniel-test';
const now = Date.parse('2026-12-12T00:00:00Z');
const time = (offset: number) => new Date(now + offset).toISOString();
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('freshness of Evolution automation', () => {
  it('requires WhatsApp time, accepts fresh messages and rejects delayed and future events', () => {
    expect(isFreshEvolutionTimestamp(time(-300_000), now)).toBe(true);
    expect(isFreshEvolutionTimestamp(time(-300_001), now)).toBe(false);
    expect(isFreshEvolutionTimestamp(time(60_001), now)).toBe(false);
    expect(isFreshEvolutionTimestamp(undefined, now)).toBe(false);
    expect(isFreshEvolutionTimestamp('invalid', now)).toBe(false);
  });
  it('does not read or gate other tenants', async () => {
    vi.stubEnv('EVOLUTION_FRESH_REPLY_TENANT_ID', T);
    expect(await isFreshEvolutionReplyBatch('monique-test', 2, undefined, undefined)).toBe(true);
  });
  it('suppresses mixed/recovered batches, missing anchors and operator messages', async () => {
    vi.stubEnv('EVOLUTION_FRESH_REPLY_TENANT_ID', T);
    vi.spyOn(Date, 'now').mockReturnValue(now);
    initDb(createFakeSupabase({ messages: [
      { id: 'old', tenant_id: T, sender: 'lead', created_at: time(-30 * 60_000) },
      { id: 'new-a', tenant_id: T, sender: 'lead', created_at: time(-4000) },
      { id: 'new-b', tenant_id: T, sender: 'lead', created_at: time(-2000) },
      { id: 'other', tenant_id: 'monique-test', sender: 'lead', created_at: time(-2000) },
      { id: 'operator', tenant_id: T, sender: 'agent', created_at: time(-2000) },
    ] }));
    expect(await isFreshEvolutionReplyBatch(T, 2, 'new-a', 'new-b')).toBe(true);
    expect(await isFreshEvolutionReplyBatch(T, 1, undefined, 'new-b')).toBe(true);
    expect(await isFreshEvolutionReplyBatch(T, 2, 'old', 'new-b')).toBe(false);
    expect(await isFreshEvolutionReplyBatch(T, 2, undefined, 'new-b')).toBe(false);
    expect(await isFreshEvolutionReplyBatch(T, 2, 'other', 'new-b')).toBe(false);
    expect(await isFreshEvolutionReplyBatch(T, 1, 'operator', 'operator')).toBe(false);
  });
});
