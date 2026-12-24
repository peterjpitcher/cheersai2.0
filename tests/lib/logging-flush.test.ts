import { beforeEach, describe, expect, it, vi } from 'vitest';

// A serverless function can be frozen once it has answered, so buffered log
// lines are flushed after the response.

const flush = vi.fn(async () => {});
const tasks: Array<() => Promise<void>> = [];
vi.mock('@axiomhq/js', () => ({
  Axiom: class {
    ingest = vi.fn();
    flush = flush;
  },
}));
vi.mock('next/server', () => ({ after: (task: () => Promise<void>) => tasks.push(task) }));

beforeEach(() => {
  vi.stubEnv('AXIOM_TOKEN', 'test-token');
});

describe('Axiom logging', () => {
  it('flushes after the response', async () => {
    const { sendToAxiom } = await import('@/lib/logging/axiom');
    sendToAxiom('cheersai', [{ message: 'x' }]);
    expect(flush).not.toHaveBeenCalled();
    await Promise.all(tasks.map((task) => task()));
    expect(flush).toHaveBeenCalledTimes(1);
  });
});
