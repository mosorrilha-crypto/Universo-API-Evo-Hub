// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startVisiblePolling } from './visiblePolling';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('startVisiblePolling', () => {
  it('pauses in a hidden tab, refreshes on return and removes the listener on stop', async () => {
    vi.useFakeTimers();
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    const refresh = vi.fn(async () => {});
    const change = (state: DocumentVisibilityState) => {
      visibility.mockReturnValue(state);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const stop = startVisiblePolling(refresh, 8_000);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    change('hidden');
    await vi.advanceTimersByTimeAsync(40_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    change('visible');
    expect(refresh).toHaveBeenCalledTimes(3);
    stop();
    change('visible');
    await vi.advanceTimersByTimeAsync(40_000);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('does not overlap concurrent refreshes', async () => {
    vi.useFakeTimers();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    let complete!: () => void;
    const refresh = vi.fn()
      .mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }))
      .mockResolvedValue(undefined);
    const stop = startVisiblePolling(refresh, 8_000);
    await vi.advanceTimersByTimeAsync(16_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    complete();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
  });
});
