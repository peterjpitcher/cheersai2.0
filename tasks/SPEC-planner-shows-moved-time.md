# SPEC: the planner calendar shows a moved post's new time

## Problem

Moving a post saves `content_items.scheduled_for`, which the post's own page and the publisher use. The planner calendar read `scheduled_at`, a bridge column the move does not update, so it kept showing the old time (seen 23 December 2026: five posts moved from 11:00 to 07:00 still showed 11:00). A post moved to another day also stayed on the old day.

## Change

`src/lib/content/queries.ts` reads `scheduled_for` first and falls back to `scheduled_at` only for rows that have no `scheduled_for`. The calendar's date range and order follow the same rule.

This changes reads only. No post, job or send time is written, and there is no migration or backfill, so posts already moved show correctly as soon as this deploys.

## Rollback

Revert the PR. Nothing in the database needs undoing.
