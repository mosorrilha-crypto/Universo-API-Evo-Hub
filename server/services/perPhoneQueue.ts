/** Serializa somente o atendimento da mesma empresa e telefone. */
const queues = new Map<string, Promise<unknown>>();

export function runExclusive<T>(tenantId: string, phone: string, fn: () => Promise<T>): Promise<T> {
  const key = JSON.stringify([tenantId, phone]);
  const previous = queues.get(key) || Promise.resolve();
  const next = previous.then(fn, fn);
  const tail = next.then(() => {}, () => {});
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}
