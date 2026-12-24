/** Stop a model call when whoever asked for it has gone away. */
export function abortWith(controller: AbortController, signal: AbortSignal | undefined): void {
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', () => controller.abort(), { once: true });
}
