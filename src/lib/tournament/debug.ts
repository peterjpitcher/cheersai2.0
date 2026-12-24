import { createLogger } from '@/lib/logging';
import { toLoggableError } from '@/lib/logging/to-error';

const logger = createLogger('tournament');

const DEBUG_MARKER = 'inline-font-2026-05-13';

const DEBUG_ENABLED =
  process.env.NODE_ENV === 'development' || process.env.TOURNAMENT_DEBUG === '1';

type DebugDetails = Record<string, unknown>;

export function redactId(id: string | null | undefined): string | null {
  if (!id) return null;
  if (id.length <= 12) return id;
  return `${id.slice(0, 8)}...${id.slice(-4)}`;
}

export function tournamentDebug(event: string, details?: DebugDetails): void {
  if (!DEBUG_ENABLED) return;
  console.info(`[tournament-debug:${DEBUG_MARKER}] ${event}`, details ?? {});
}

export function tournamentDebugError(
  event: string,
  error: unknown,
  details?: DebugDetails,
): void {
  // Errors are always logged; the switch above only controls the chatty trace.
  logger.error(event, toLoggableError(error), details);
}
