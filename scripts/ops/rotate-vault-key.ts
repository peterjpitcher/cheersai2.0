#!/usr/bin/env tsx
/**
 * Moves every stored secret to the current vault key. A dry run unless --apply.
 * Follow docs/runbooks/credential-rotation.md, which sets the variables first.
 */
import { createClient } from '@supabase/supabase-js';

import { reencryptAll } from '../../src/lib/token-vault/reencrypt';
import { announceDatabase, readOpsArgs } from './cli';

async function main(): Promise<void> {
  const { apply } = readOpsArgs({ usage: 'Usage: npm run ops:rotate-vault-key [-- --apply]' });
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) {
    console.error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    process.exit(2);
  }
  announceDatabase(apply, url);
  const db = createClient(url, serviceRoleKey, { auth: { persistSession: false } });
  const result = await reencryptAll(db, { apply });
  console.log(JSON.stringify({ apply, ...result }));
  process.exit(result.failed.length || result.changedMeanwhile.length ? 1 : 0);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(2);
});
