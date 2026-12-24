# Runbook: Token Reconnection

**Last updated:** 2026-05-19
**Severity:** High -- blocks publishing to affected platform
**Time to resolve:** 5-15 minutes

## Symptoms

- Activity feed shows "Connection needs attention" or "Token expired" notification
- Email alert: "[CheersAI] Action required: {Provider} token expired"
- Publish jobs fail with error classification "auth_error"
- Connection health status shows red dot in sidebar

## Diagnosis

1. Check which connection is affected:
   - Navigate to /connections
   - Look for connection cards with red/amber status indicators
   - Note the provider (Facebook, Instagram, or GBP) and display name

2. Verify the failure in database (optional, for engineers):
   ```sql
   SELECT id, provider, status, token_expires_at
   FROM social_connections
   WHERE account_id = '<ACCOUNT_ID>'
   AND (status = 'needs_action' OR token_expires_at < now());
   ```

## Resolution

### For Facebook / Instagram (Long-lived tokens)

1. Navigate to /connections
2. Click "Reconnect" on the card ("Connect" if it was disconnected).
3. Complete the sign-in. One Facebook sign-in also refreshes an Instagram account on the same Page.
4. Leave every permission switched on. A sign-in without the posting permissions is refused. Facebook may have withdrawn the earlier
   permission too, so posting may stop until you reconnect with everything switched on.
5. Check the card says "Connected".
6. Do not click "Change Page" unless the Page is wrong, and do not remove the app in Facebook's settings: that deletes every Meta token, including the paid-ads one.

### For Google Business Profile (1-hour tokens)

GBP tokens auto-refresh via just-in-time refresh before each publish. If refresh fails:

1. Navigate to /connections
2. Click "Reconnect" on the GBP connection
3. Complete the Google OAuth flow
4. Verify the connection card says "Connected"
5. GBP refresh tokens are long-lived but can be revoked if user changes Google password

## Post-Resolution

1. Verify connection health: navigate to /connections, confirm "Connected"
2. Check pending publish jobs: navigate to /planner, look for failed posts
3. Retry any failed publishes: click "Retry" on failed content items
4. Monitor the next scheduled publish to confirm it succeeds

## Prevention

- A daily check raises a notice 7 days before a connection or the Meta Ads sign-in runs out
- One email per brand is sent from 4 days before
- Consider reconnecting proactively when a card says "Reconnect soon"
