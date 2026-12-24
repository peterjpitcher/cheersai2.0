import { describe, expect, it, vi } from 'vitest';

vi.mock('@/app/actions/tournament', () => ({ importFixtures: vi.fn() }));

import { parseCSV } from '@/features/tournament/components/ImportFixturesModal';
import { readCsv } from './csv';

const HEADER = 'match_number,round,team_a,team_b,kick_off_at,venue_city';

describe('reading a fixtures file', () => {
  it('keeps quoted commas, quotes and line breaks in one value', () => {
    const { records } = readCsv('a,b\r\n"Bosnia, and ""Herz""","two\nlines"\r\n');

    expect(records.map((record) => record.cells)).toEqual([['a', 'b'], ['Bosnia, and "Herz"', 'two\nlines']]);
  });

  it('ignores the byte order mark a spreadsheet adds', () => {
    const { rows, headerError } = parseCSV(`\uFEFF${HEADER}\n1,group_stage,England,Croatia,2027-06-17T19:00:00Z,"Boston, MA"\n`);

    expect(headerError).toBeUndefined();
    expect(rows).toEqual([expect.objectContaining({ rowNumber: 2, venueCity: 'Boston, MA' })]);
    expect(rows[0]).not.toHaveProperty('showing');
    expect(rows[0]!.error).toBeUndefined();
  });

  it('names the file row of each bad line, counting multi-line values', () => {
    const { rows } = parseCSV(`${HEADER}\n1,group_stage,"Eng\nland",Croatia,2027-06-17T19:00:00Z,x\n\nno,group_stage,A,B,2027-06-17T19:00:00Z,x\n3,group_stage,A`);

    expect(rows.filter((row) => row.error).map((row) => [row.rowNumber, row.error])).toEqual([
      [5, 'Invalid match number'],
      [6, 'Expected 6 columns, found 3'],
    ]);
  });

  it('refuses a file with a quote left open', () => {
    expect(parseCSV(`${HEADER}\n1,group_stage,"England`).headerError).toBe('Row 2: a quote is opened and never closed.');
  });
});

describe('yes, no and blank cells', () => {
  const header = 'match_number,round,team_a,team_b,kick_off_at,showing,teams_confirmed,venue_city,planned_end_at';
  const line = (showing: string, confirmed = '', city = '') => `1,group_stage,England,Croatia,2027-06-17T19:00:00Z,${showing},${confirmed},${city},`;

  it.each([['yes', true], ['Y', true], ['1', true], ['TRUE', true], ['no', false], ['n', false], ['0', false], ['False', false]])('reads %s', (text, value) => {
    const [row] = parseCSV(`${header}\n${line(text)}`).rows;

    expect(row!.showing).toBe(value);
    expect(row!.error).toBeUndefined();
  });

  it('leaves out a blank cell, so the saved value is kept', () => {
    const [row] = parseCSV(`${header}\n${line('')}`).rows;

    for (const key of ['showing', 'teamsConfirmed', 'venueCity', 'plannedEndAt']) expect(row).not.toHaveProperty(key);
  });

  it.each([['showing', line('maybe')], ['teams_confirmed', line('yes', 'x')]])('refuses a %s that is neither', (column, text) => {
    const [row] = parseCSV(`${header}\n${text}`).rows;

    expect(row!.error).toContain(`${column} must be yes or no`);
  });
});
