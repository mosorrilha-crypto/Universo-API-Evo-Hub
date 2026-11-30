import { describe, expect, it } from 'vitest';
import { runExclusive } from '../perPhoneQueue';

describe('fila por empresa e telefone', () => {
  it('não bloqueia outra empresa que atende o mesmo número', async () => {
    let release!: () => void;
    const first = runExclusive('empresa-a', '123', () => new Promise<void>(resolve => { release = resolve; }));
    await Promise.resolve();
    expect(await runExclusive('empresa-b', '123', async () => 'livre')).toBe('livre');
    release(); await first;
  });
  it('preserva a ordem dentro da mesma empresa inclusive depois de erro', async () => {
    let release!: () => void;
    const order: number[] = [];
    const first = runExclusive('empresa-a', '456', async () => { await new Promise<void>(resolve => { release = resolve; }); order.push(1); throw new Error('falha'); });
    const rejected = expect(first).rejects.toThrow('falha');
    const second = runExclusive('empresa-a', '456', async () => { order.push(2); });
    const third = runExclusive('empresa-a', '456', async () => { order.push(3); });
    await Promise.resolve(); expect(order).toEqual([]);
    release(); await Promise.all([rejected, second, third]);
    expect(order).toEqual([1, 2, 3]);
    expect(await runExclusive('empresa-a', '456', async () => 4)).toBe(4);
  });
});
