import { DateTime } from 'luxon';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A job is sent at its planned time and not before. The fake database applies
 * the `lte` filter the worker asks for, so these tests see what it would pick up.
 */

vi.mock('https://esm.sh/@supabase/supabase-js@2', () => ({ createClient: vi.fn() }));
vi.mock('https://esm.sh/luxon@3.7.2', async () => await import('luxon'));

import { PublishQueueWorker, createDefaultConfig, type PublishJobRow } from '../supabase/functions/publish-queue/worker';

type Row = Record<string, unknown>;

/** `failing` names one operation, or the recovery read of claimed jobs. */
function fakeDatabase(jobs: Row[], failing?: string) {
  const heartbeats: Row[] = [];
  const client = {
    from(table: string) {
      let due = Number.POSITIVE_INFINITY;
      let writing = false;
      let status = '';
      const answer = () => {
        if (failing === 'recovery' && status === 'in_progress') return { data: null, error: { message: 'connection reset' } };
        if (status === 'in_progress') return { data: [], error: null };
        const operation = `${table}.${writing ? 'write' : 'read'}`;
        if (operation === failing) return { data: null, error: { message: 'connection reset' } };
        if (table !== 'publish_jobs' || writing) return { data: [], error: null };
        return { data: jobs.filter((job) => Date.parse(String(job.next_attempt_at)) <= due), error: null };
      };
      const builder: Record<string, unknown> = {
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(answer()).then(resolve),
      };
      builder.eq = (column: string, value: string) => {
        if (column === 'status') status = value;
        return builder;
      };
      for (const method of ['select', 'lt', 'in', 'is', 'or', 'order', 'limit', 'range', 'returns']) {
        builder[method] = () => builder;
      }
      builder.lte = (column: string, value: string) => {
        if (column === 'next_attempt_at') due = Date.parse(value);
        return builder;
      };
      builder.update = () => ((writing = true), builder);
      builder.upsert = (row: Row) => (heartbeats.push(row), (writing = true), builder);
      return builder;
    },
  };
  return { client, heartbeats };
}

const job = (at: string): Row => ({ id: at, content_item_id: 'c', variant_id: 'v', next_attempt_at: at });

async function run(jobs: Row[], failing?: string) {
  const { client, heartbeats } = fakeDatabase(jobs, failing);
  const worker = new PublishQueueWorker(createDefaultConfig(), client as never);
  const sent: string[] = [];
  vi.spyOn(worker, 'handleJob').mockImplementation(async (row: PublishJobRow) => {
    sent.push(row.id);
  });
  const result = await worker.processDueJobs('test');
  return { sent, result, heartbeats };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('publish-queue sends at the planned time', () => {
  it('leaves a job four minutes ahead and sends one due now', async () => {
    vi.setSystemTime(new Date('2026-12-24T18:00:00.000Z'));
    const { sent } = await run([job('2026-12-24T18:04:00.000Z'), job('2026-12-24T18:00:00.000Z')]);

    expect(sent).toEqual(['2026-12-24T18:00:00.000Z']);
  });

  it.each([
    ['the first 01:30 on the night the clocks go back', DateTime.fromISO('2026-10-25T01:30:00+01:00')],
    ['the second 01:30 that night', DateTime.fromISO('2026-10-25T01:30:00+00:00')],
    ['18:00 after the clocks have gone back', DateTime.fromISO('2026-10-25T18:00:00', { zone: 'Europe/London' })],
    ['the first minute after the clocks go forward', DateTime.fromISO('2027-03-28T02:00:00', { zone: 'Europe/London' })],
    ['18:00 after the clocks have gone forward', DateTime.fromISO('2027-03-28T18:00:00', { zone: 'Europe/London' })],
  ])('holds %s until that instant', async (_name, planned) => {
    const at = planned.toUTC().toISO()!;

    vi.setSystemTime(planned.minus({ minutes: 1 }).toJSDate());
    expect((await run([job(at)])).sent).toEqual([]);

    vi.setSystemTime(planned.toJSDate());
    expect((await run([job(at)])).sent).toEqual([at]);
  });
});

describe('publish-queue story window', () => {
  it('allows a story ten minutes from its planned time', () => {
    expect(createDefaultConfig().retries.storyGraceMinutes).toBe(10);
  });
});

describe('publish-queue heartbeat', () => {
  beforeEach(() => {
    vi.setSystemTime(new Date('2026-12-24T18:00:00.000Z'));
  });

  it('is written after a clean run, with or without work to do', async () => {
    for (const jobs of [[], [job('2026-12-24T18:00:00.000Z')]]) {
      const { heartbeats, result } = await run(jobs);
      expect(heartbeats).toEqual([expect.objectContaining({ name: 'publish-queue', last_run_source: 'test' })]);
      expect(result).not.toHaveProperty('warnings');
    }
  });

  it.each([
    ['the due jobs cannot be read', 'publish_jobs.read', 'error'],
    ['stuck jobs cannot be recovered', 'recovery', 'warnings'],
    ['scheduled content cannot be read', 'content_items.read', 'warnings'],
  ])('is not written when %s, and the run says so', async (_name, failing, field) => {
    const { heartbeats, result } = await run([], failing);

    expect(heartbeats).toEqual([]);
    expect(result).toHaveProperty(field);
  });
});
