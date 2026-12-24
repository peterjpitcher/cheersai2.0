# Runbook: Credential Rotation

**Last updated:** 2026-12-24
**Severity:** Medium -- planned maintenance, not emergency (unless credentials leaked)
**Time to resolve:** 15-30 minutes

## Symptoms

Triggered by:
- Scheduled credential rotation (quarterly recommended)
- Suspected credential leak or compromise
- Team member departure with access to secrets
- Vercel/Supabase security advisory

## Credentials Inventory

| Credential | Location | Rotation Method |
|------------|----------|-----------------|
| TOKEN_VAULT_KEY | Vercel env vars and Supabase function secrets | New key version, then re-encrypt every row (below) |
| SUPABASE_SERVICE_ROLE_KEY | Vercel env vars | Regenerate in Supabase dashboard |
| OPENAI_API_KEY | Vercel env vars | Regenerate in OpenAI dashboard |
| RESEND_API_KEY | Vercel env vars | Regenerate in Resend dashboard |
| CRON_SECRET | Vercel env vars | Generate new random string |
| ALERTS_SECRET | Vercel env vars | Generate new random string |
| FACEBOOK_APP_SECRET | Vercel env vars | Regenerate in Meta developer console |
| INSTAGRAM_APP_SECRET | Vercel env vars | Regenerate in Meta developer console |
| GOOGLE_MY_BUSINESS_CLIENT_SECRET | Vercel env vars | Regenerate in Google Cloud console |
| QSTASH_TOKEN | Vercel env vars | Regenerate in Upstash console |

## Rotation Procedures

### TOKEN_VAULT_KEY (encrypts social OAuth tokens)

This is the most sensitive credential. It encrypts `token_vault` (social connections),
`meta_ad_account_tokens` (Meta Ads and Conversions API) and
`management_app_connections.api_key_encrypted`. Never swap the key on its own: every
row would become unreadable.

Each row records its key version. The app reads an old row with `TOKEN_VAULT_KEY_V{N}`
(N is the old version) while that variable is set. The `publish-queue` edge function
holds **one** key only. From step 3 until step 5 it cannot read anything written with the
new key: a reconnection made after step 3, and every row once step 4 runs.

**A post that comes due in that window fails for good, and its connection is marked as
needing reconnection** (the owner is then emailed). So before you start: no post due for
at least an hour, nobody connecting anything, and steps 3 to 5 done back to back. If a
connection is marked anyway, finish the steps, reconnect it and retry the post.

1. Check no post is due: the planner for every brand, for the next hour.
2. Note the current version (`TOKEN_VAULT_KEY_VERSION`, 1 if unset) and generate a new key.
   The new version is the current one plus 1. Keep both keys in the password manager.
   ```bash
   openssl rand -hex 32
   ```
3. In Vercel set `TOKEN_VAULT_KEY_V<old version>` to the old key, `TOKEN_VAULT_KEY` to the
   new key and `TOKEN_VAULT_KEY_VERSION` to the new version, then redeploy. The app now
   reads old rows with the old key and writes with the new one. Posts still go out as long
   as nothing has been reconnected since.
4. With the same three values, plus `NEXT_PUBLIC_SUPABASE_URL` and
   `SUPABASE_SERVICE_ROLE_KEY`, in your local shell, do a dry run and then apply:
   ```bash
   npm run ops:rotate-vault-key
   npm run ops:rotate-vault-key -- --apply
   ```
   Before the dry run, count the rows there are to move, in the SQL editor:
   ```sql
   select (select count(*) from public.token_vault)
        + (select count(*) from public.meta_ad_account_tokens)
        + (select count(*) from public.management_app_connections
           where coalesce(api_key_encrypted, '') <> '') as expected;
   ```
   On both runs `changed` plus `current` must equal that number, and on the first apply
   `changed` must be above 0. If not, stop: you are pointed at the wrong database or the
   wrong version. The script refuses to start unless `TOKEN_VAULT_KEY_VERSION` is set,
   every older version it finds has its `TOKEN_VAULT_KEY_V{N}`, and the keys differ.

   `failed` must be empty. A row listed there could not be read with the key for its
   version, or could not be written: run it again, and if it stays, that connection has
   to be reconnected. `changedMeanwhile` must be empty too: a row listed there was
   replaced while the script ran, so run it again.
5. Immediately set the new key for the edge function. Supabase applies a new secret
   without a redeploy; watch the next post to confirm it.
   ```bash
   supabase secrets set TOKEN_VAULT_KEY=<NEW_KEY> --project-ref <ref>
   ```
6. Test: run the dry run again (`changed` must be 0), check `/connections`, and watch the
   next post go out.
7. After a week without trouble, remove `TOKEN_VAULT_KEY_V<old version>` from Vercel and
   redeploy. Keep the new `TOKEN_VAULT_KEY_VERSION`.

**Going back:** run the same steps with the keys swapped and a new, higher version number.

**Leaked key:** rotating does not cancel the tokens the old key protected. Also disconnect
and reconnect every account, and remove the old key as soon as step 6 passes.

Two other things are derived from this key and change with it, harmlessly:
- the sign-in rate limits (`src/lib/auth/rate-limit.ts`): every counter starts again from
  zero, and old rows are deleted by the data-retention job;
- the link in bio picture addresses (`src/lib/link-in-bio/pictures.ts`): pages make new
  ones the next time they are loaded.

A Facebook Page, board or location choice left half-finished during the change has to be
started again.

### SUPABASE_SERVICE_ROLE_KEY

1. Go to Supabase dashboard > Settings > API
2. Click "Regenerate" on the service role key
3. Copy the new key
4. Update in Vercel: `SUPABASE_SERVICE_ROLE_KEY=<new_key>`
5. Redeploy
6. Test: trigger any cron job (e.g., notify-expiring-connections) and verify it succeeds

### CRON_SECRET / ALERTS_SECRET

1. Generate new secrets:
   ```bash
   openssl rand -hex 32  # for CRON_SECRET
   openssl rand -hex 32  # for ALERTS_SECRET
   ```
2. Update in Vercel env vars
3. Update in Vercel Cron configuration (if cron jobs pass the secret as a header)
4. Update in QStash message headers (if QStash passes CRON_SECRET)
5. Redeploy
6. Test: manually trigger a cron endpoint and verify 200 response

### Third-Party API Keys (OpenAI, Resend, Meta, Google)

1. Go to the provider's dashboard
2. Generate a new API key / secret
3. Update the corresponding env var in Vercel
4. Redeploy
5. Test the specific integration:
   - OpenAI: create a test post and trigger AI generation
   - Resend: trigger a test email (via cron or test endpoint)
   - Meta: verify Facebook/Instagram connection health
   - Google: verify GBP connection health

### QSTASH_TOKEN

1. Log in to Upstash console (https://console.upstash.com)
2. Navigate to QStash > Settings
3. Regenerate the token
4. Update in Vercel: `QSTASH_TOKEN=<new_token>`
5. Redeploy
6. Test: schedule a test publish and verify QStash dispatch succeeds

## Emergency Rotation (Credential Leak)

If credentials are suspected compromised:

1. **Immediately** rotate the compromised credential(s) using steps above
2. **Check audit log** for unauthorized access:
   ```sql
   SELECT * FROM audit_log
   WHERE created_at > '<LEAK_TIMESTAMP>'
   ORDER BY created_at DESC
   LIMIT 100;
   ```
3. **Review Vercel deployment logs** for unauthorized deploys
4. **Revoke old credentials** at the provider (don't just generate new ones -- explicitly revoke)
5. **Notify affected users** if their data may have been accessed
6. **Document the incident** with timeline, impact, and resolution

## Post-Rotation Verification

After rotating any credential:

1. Trigger a full CI build to ensure no build-time env var issues
2. Visit /planner -- verify page loads (tests Supabase connection)
3. Visit /connections -- verify all connections show green (tests token vault)
4. Create a test draft -- verify AI generation works (tests OpenAI)
5. Check Vercel function logs for any new errors
6. Monitor for 1 hour -- ensure cron jobs succeed on next run

## Prevention

- Rotate credentials quarterly
- Never commit credentials to git (env vars only)
- Use separate credentials for staging vs production
- Limit access to Vercel/Supabase/provider dashboards to necessary personnel
- Enable 2FA on all provider accounts
