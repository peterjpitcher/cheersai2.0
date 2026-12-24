import { describe, expect, it } from 'vitest';

import { check, namesInSource, selectColumns, tablesFromRows } from '../../../scripts/check-live-columns.mjs';

describe('the production column check', () => {
  it('reads select lists, aliases, embeds and json paths', () => {
    expect(selectColumns('a', 'id, label:name, meta->>x, other(id, deep(flag)), *')).toEqual([
      ['a', 'id'],
      ['a', 'name'],
      ['a', 'meta'],
      ['other', null],
      ['other', 'id'],
      ['deep', null],
      ['deep', 'flag'],
    ]);
  });

  it('reads filters, writes and queries built in a variable', () => {
    const source = `
      const COLUMNS = 'id, title';
      async function f(db) {
        let query = db.from('posts').select(COLUMNS).eq('account_id', 1);
        query = query.order('created_at');
        await db.from('posts').upsert({ title: 'x', ...rest }, { onConflict: 'account_id,slug' });
        await db.storage.from('media').remove(['a']);
      }`;
    const columns = namesInSource(source).filter((name: { column: string | null }) => name.column !== null).map((name: { column: string }) => name.column);
    expect(new Set(columns)).toEqual(new Set(['id', 'title', 'account_id', 'created_at', 'slug']));
  });

  it('refuses to replace the list with nothing', () => {
    expect(() => tablesFromRows([])).toThrow();
  });

  it('finds no column in the code that production does not have', () => {
    expect(check().failures).toEqual([]);
  }, 60_000);
});
