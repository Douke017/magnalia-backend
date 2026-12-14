import { withProviderDeadline } from './provider-deadline.js';

describe('Provider deadlines', () => {
  it('aborts the upstream call and releases a caller even if the upstream ignores cancellation', async () => {
    vi.useFakeTimers();
    try {
      let provided: AbortSignal | undefined;
      const work = withProviderDeadline(50, (signal) => {
        provided = signal;
        return new Promise<never>(() => {});
      });
      const timeout = expect(work).rejects.toMatchObject({ name: 'TimeoutError' });
      await vi.advanceTimersByTimeAsync(50);
      await timeout;
      expect(provided?.aborted).toBe(true);
      await expect(withProviderDeadline(50, () => Promise.resolve('next job'))).resolves.toBe('next job');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
