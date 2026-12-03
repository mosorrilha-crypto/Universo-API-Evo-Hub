/** Keep foreground data fresh without downloading the same lists in hidden tabs. */
export function startVisiblePolling(
  refresh: () => Promise<unknown>,
  intervalMs: number,
  visibility: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document,
): () => void {
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight = false;
  let stopped = false;

  async function tick() {
    if (stopped || visibility.visibilityState === 'hidden' || inFlight) return;
    inFlight = true;
    try {
      await refresh();
    } catch {
      // A subsequent refresh can recover a transient network failure.
    } finally {
      inFlight = false;
    }
  }

  function sync() {
    if (timer !== undefined) clearInterval(timer);
    timer = undefined;
    if (stopped || visibility.visibilityState === 'hidden') return;
    void tick();
    timer = setInterval(() => void tick(), intervalMs);
  }

  visibility.addEventListener('visibilitychange', sync);
  sync();
  return () => {
    stopped = true;
    if (timer !== undefined) clearInterval(timer);
    visibility.removeEventListener('visibilitychange', sync);
  };
}
