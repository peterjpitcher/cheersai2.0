import { readFileSync } from 'node:fs';

import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

import baseline from '../../../eslint-rules/unchecked-reads-baseline.json';

const RULE = 'local/checked-supabase-reads';

/** The project's own config, with the rule switched back on for the files it is frozen off for. */
function linter(): ESLint {
  return new ESLint({ overrideConfig: [{ files: ['src/**/*.{ts,tsx}', 'supabase/functions/**/*.ts'], rules: { [RULE]: 'error' } }] });
}

async function count(code: string): Promise<number> {
  const [result] = await linter().lintText(code, { filePath: 'src/sample.ts' });
  return result.messages.filter((message) => message.ruleId === RULE).length;
}

describe('the checked Supabase reads rule', () => {
  it.each([
    "async function f(db) { const { data } = await db.from('t').select('a'); return data; }",
    "async function f(db) { const { data: rows } = await db.rpc('r'); return rows; }",
    "async function f(db) { const [{ data: a }, b] = await Promise.all([db.from('t').select('a'), db.from('u').select('a')]); return [a, b.data]; }",
    "async function f(db) { const res = await db.from('t').select('a'); return res.data ?? []; }",
    "async function f(db) { let q = db.from('t').select('a'); const { data } = await q.limit(1); return data; }",
  ])('rejects %s', async (code) => {
    expect(await count(code)).toBeGreaterThan(0);
  });

  it.each([
    "async function f(db) { const { data, error } = await db.from('t').select('a'); if (error) throw error; return data; }",
    "async function f(db) { const res = await db.from('t').select('a'); if (res.error) throw res.error; return res.data; }",
    "async function f(mustRead, db) { return mustRead(db.from('t').select('a'), 'x'); }",
    "async function f() { const { data } = await Promise.resolve(Array.from([1])); return data; }",
  ])('allows %s', async (code) => {
    expect(await count(code)).toBe(0);
  });

  // Equal, not "no more than": once a read is converted the number is lowered with
  // it (or the file removed at nought), so it cannot climb back.
  it('matches the frozen count of every file not converted yet', async () => {
    const eslint = linter();
    const found: Record<string, number> = {};
    for (const file of Object.keys(baseline)) {
      const [result] = await eslint.lintText(readFileSync(file, 'utf8'), { filePath: file });
      found[file] = result.messages.filter((message) => message.ruleId === RULE).length;
    }
    expect(found).toEqual(baseline);
  }, 60_000);
});
