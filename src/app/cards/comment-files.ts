/** A file put in a card's comment box: how it sits in the comment's text (comments.tsx). No React, so tests import it. */

/**
 * How a file put in the comment box sits in the comment's text: a picture as `![name](attachment:12)` (shown inside
 * the comment, as Trello does), any other file as a link `[name](attachment:12)`. The name loses the characters that
 * would end the brackets early.
 */
export function attachmentMarkdown(a: {id: number; name: string; isImage: boolean}): string {
  const name = a.name.replace(/[[\]\\\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file';
  return `${a.isImage ? '!' : ''}[${name}](attachment:${a.id})`;
}

/** `insert` on its own line at `at` in `text` (a picture never runs into the words around it). */
export function insertOnOwnLine(text: string, at: number, insert: string): {text: string; caret: number} {
  const pos = Math.max(0, Math.min(at, text.length));
  const before = text.slice(0, pos);
  const after = text.slice(pos);
  const lead = before && !before.endsWith('\n') ? '\n' : '';
  const trail = after.startsWith('\n') ? '' : '\n';
  const next = `${before}${lead}${insert}${trail}${after}`;
  return {text: next, caret: before.length + lead.length + insert.length + trail.length};
}
