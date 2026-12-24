/**
 * supabase-js reports a failed write in `error` rather than throwing, and an update that
 * matched no row is not an error at all. A write that records what Meta holds must be neither.
 */
export async function mustWrite(
  query: PromiseLike<{ data: unknown; error: { message: string } | null }>,
  what: string,
): Promise<void> {
  const { data, error } = await query;
  if (error) throw new Error(`Could not save ${what}: ${error.message}`);
  if (!Array.isArray(data) || data.length === 0) throw new Error(`Could not save ${what}: nothing was updated.`);
}
