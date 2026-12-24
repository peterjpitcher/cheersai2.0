/**
 * Reads CSV as spreadsheets write it: quoted values may hold commas, line
 * breaks and doubled quotes, and the file may start with a byte order mark.
 */

export interface CsvRecord {
  /** The line of the file the record starts on, counting from 1. */
  line: number;
  cells: string[];
}

export function readCsv(text: string): { records: CsvRecord[]; error: string | null } {
  const source = text.replace(/^\uFEFF/, '');
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let startLine = 1;

  const endRecord = (): void => {
    cells.push(cell.trim());
    // A blank line is not a row.
    if (cells.some((value) => value !== '')) records.push({ line: startLine, cells });
    cells = [];
    cell = '';
  };

  for (let at = 0; at < source.length; at += 1) {
    const char = source[at]!;
    if (quoted) {
      if (char === '"') {
        if (source[at + 1] === '"') {
          cell += '"';
          at += 1;
        } else quoted = false;
      } else {
        if (char === '\n') line += 1;
        cell += char;
      }
    } else if (char === '"' && cell.trim() === '') {
      quoted = true;
      cell = '';
    } else if (char === ',') {
      cells.push(cell.trim());
      cell = '';
    } else if (char === '\n' || (char === '\r' && source[at + 1] !== '\n')) {
      endRecord();
      line += 1;
      startLine = line;
    } else if (char !== '\r') {
      cell += char;
    }
  }

  if (quoted) return { records, error: `Row ${startLine}: a quote is opened and never closed.` };
  endRecord();
  return { records, error: null };
}
