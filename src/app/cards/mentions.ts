/** Pure helpers for @mentions in card comments (unit tested): the server stores the text and the ids. */

/** The `@word` being typed at the caret, or null. The `@` must start the text or follow whitespace. */
export function mentionAt(text: string, caret: number): {start: number; query: string} | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(before[at - 1]!)) return null;
  const query = before.slice(at + 1);
  if (query.length > 30 || /\n/.test(query)) return null;
  return {start: at, query};
}

/** Replaces the `@query` being typed with `@Name ` and returns the new text and caret. */
export function insertMention(text: string, caret: number, start: number, name: string): {text: string; caret: number} {
  const insert = `@${name} `;
  return {text: text.slice(0, start) + insert + text.slice(caret), caret: start + insert.length};
}
