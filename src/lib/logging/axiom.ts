import { Axiom } from '@axiomhq/js';
import { after } from 'next/server';

let axiomInstance: Axiom | null = null;

function getAxiomClient(): Axiom | null {
  if (axiomInstance) return axiomInstance;
  const token = process.env.AXIOM_TOKEN;
  if (!token) return null;
  axiomInstance = new Axiom({ token });
  return axiomInstance;
}

/** Send structured log events to Axiom. No-op if AXIOM_TOKEN is not configured. */
export function sendToAxiom(dataset: string, events: Record<string, unknown>[]): void {
  const client = getAxiomClient();
  if (!client) return;
  client.ingest(dataset, events);
  flushAfterAnswering();
}

/** A server may be frozen once it has answered, so what is waiting goes first. The answer does not wait. */
function flushAfterAnswering(): void {
  try {
    after(flushAxiom);
  } catch {
    // Not inside a request (a script or a test): Axiom sends in its own time.
  }
}

/** Flush pending Axiom events. Safe to call even if Axiom is not configured. */
export async function flushAxiom(): Promise<void> {
  const client = getAxiomClient();
  if (!client) return;
  try {
    await client.flush();
  } catch (error) {
    // The logger cannot log its own failure to Axiom.
    console.warn('[logging] could not send the log lines to Axiom', error);
  }
}
