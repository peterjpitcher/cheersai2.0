/**
 * One run of the platform-send cron. Server only.
 *
 * For each brand with LinkedIn or Pinterest switched on (or with unfinished
 * jobs), inside a strict time budget: create jobs for newly scheduled posts,
 * then send the ones that are due. Each brand and step catches its own failure.
 * With no such brand the run reads three small things and calls nothing
 * outside the database.
 */

import { createLogger } from '@/lib/logging';
import { listPlatformSendBrands } from '@/lib/platform-send/brands';
import { createPlatformSendJobs } from '@/lib/platform-send/create';
import type { PlatformSendDeps } from '@/lib/platform-send/deps';
import { emptyPlatformSendSummary, sendDuePlatformJobs, type PlatformSendSummary } from '@/lib/platform-send/send';

const logger = createLogger('platform-send');

/** The route's maximum duration is 60 seconds; nothing new starts after 50. */
export const RUN_BUDGET_MS = 50_000;

export interface PlatformSendRunSummary {
  brands: number;
  created: number;
  send: PlatformSendSummary;
  /** Steps that failed outright, or jobs that could not be stored. */
  stepFailures: number;
  outOfTime: boolean;
  durationMs: number;
}

function stepFailed(step: string, accountId: string, error: unknown): void {
  logger.error(`Platform ${step} step failed for a brand`, new Error(error instanceof Error ? error.message : 'unknown error'), {
    accountId,
    step,
  });
}

export async function runPlatformSendCron(
  deps: PlatformSendDeps,
  { budgetMs = RUN_BUDGET_MS }: { budgetMs?: number } = {},
): Promise<PlatformSendRunSummary> {
  const started = deps.now().getTime();
  const deadline = started + budgetMs;
  const summary: PlatformSendRunSummary = {
    brands: 0,
    created: 0,
    send: emptyPlatformSendSummary(),
    stepFailures: 0,
    outOfTime: false,
    durationMs: 0,
  };

  const brands = await listPlatformSendBrands(deps.db);
  summary.brands = brands.length;

  for (const brand of brands) {
    if (deps.now().getTime() >= deadline) {
      summary.outOfTime = true;
      break;
    }
    try {
      const created = await createPlatformSendJobs(deps, brand);
      summary.created += created.created;
      summary.stepFailures += created.failed;
      if (created.failed) stepFailed('create', brand.accountId, new Error(`${created.failed} job(s) could not be stored`));
    } catch (error) {
      summary.stepFailures += 1;
      stepFailed('create', brand.accountId, error);
    }
    try {
      await sendDuePlatformJobs(deps, brand, { deadline, summary: summary.send });
    } catch (error) {
      summary.stepFailures += 1;
      stepFailed('send', brand.accountId, error);
    }
  }

  summary.durationMs = deps.now().getTime() - started;
  return summary;
}
