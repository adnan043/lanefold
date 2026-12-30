import {generateKeyBetween} from 'fractional-indexing';

/** Positions for `n` new rows at the END of a list whose last key is `last` (null: an empty list). */
export function keysAtEnd(last: string | null, n: number): string[] {
  const keys: string[] = [];
  let prev = last;
  for (let i = 0; i < n; i++) {
    prev = generateKeyBetween(prev, null);
    keys.push(prev);
  }
  return keys;
}
