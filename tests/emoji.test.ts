import {describe, expect, it} from 'vitest';

import {isEmoji} from '../src/server/emoji';

/** Security review 4: a comment reaction must be a visible emoji, not only invisible joiners or modifiers. */
describe('emoji validation (comment reactions)', () => {
  it('rejects strings with no visible pictograph', () => {
    for (const s of ['‍', '️', '\u{1F3FB}', '‍️', '']) expect(isEmoji(s)).toBe(false);
  });
  it('still accepts real emoji, skin tones and ZWJ sequences', () => {
    for (const s of ['👍', '👍🏽', '👨‍👩‍👧', '❤️']) expect(isEmoji(s)).toBe(true);
  });
});
