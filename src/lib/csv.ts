/**
 * A small RFC 4180 CSV reader (roadmap item 18: CSV and Jira import). PURE: no I/O, no DOM. Runs in the browser on the
 * picked file; the server never parses a file (it re-validates the cards made from it).
 *
 *  - A BOM is dropped; `\r\n`, `\n` and `\r` end a row; a field in double quotes may hold the delimiter, line breaks and
 *    `""` (one quote).
 *  - The delimiter is guessed from the first row (outside quotes): the most frequent of `,` `;` and tab.
 *  - Bounded: at most `maxRows` rows and `maxCols` fields a row are kept; `cutRows` and `cutCols` say how many more there were.
 */

export type CsvResult = {rows: string[][]; delimiter: ',' | ';' | '\t'; cutRows: number; cutCols: number};

const DELIMITERS = [',', ';', '\t'] as const;

/** The most frequent delimiter of the first line, ignoring anything in quotes. A comma when the line has none. */
export function guessDelimiter(text: string): ',' | ';' | '\t' {
  const counts = {',': 0, ';': 0, '\t': 0} as Record<string, number>;
  let quoted = false;
  for (let i = 0; i < text.length && i < 64_000; i++) {
    const ch = text[i]!;
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === '\n' || ch === '\r')) break;
    else if (!quoted && ch in counts) counts[ch]!++;
  }
  let best: ',' | ';' | '\t' = ',';
  for (const d of DELIMITERS) if (counts[d]! > counts[best]!) best = d;
  return best;
}

export function parseCsv(input: string, {maxRows = 10_000, maxCols = 2000}: {maxRows?: number; maxCols?: number} = {}): CsvResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = guessDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let cutRows = 0;
  let cutCols = 0;
  let col = 0;
  let filled = false;
  let i = 0;
  const endField = () => {
    // A row past the limit is read only to be counted: nothing of it is kept.
    if (rows.length < maxRows && row.length < maxCols) row.push(field);
    col++;
    if (field !== '') filled = true;
    field = '';
  };
  const endRow = () => {
    endField();
    // A blank line (one empty field) is not a row.
    if (col > 1 || filled) {
      if (rows.length < maxRows) rows.push(row);
      else cutRows++;
      cutCols = Math.max(cutCols, col - maxCols);
    }
    row = [];
    col = 0;
    filled = false;
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === '') {
      quoted = true;
      i++;
    } else if (ch === delimiter) {
      endField();
      i++;
    } else if (ch === '\r' || ch === '\n') {
      endRow();
      i += ch === '\r' && text[i + 1] === '\n' ? 2 : 1;
    } else {
      field += ch;
      i++;
    }
  }
  if (field !== '' || col > 0) endRow();
  return {rows, delimiter, cutRows, cutCols};
}
