/** A reaction: one emoji (with its joiners, variation selectors and skin tones), at most 16 UTF-16 units. */
const EMOJI_RE = /^(?:\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}‍️])+$/u;
const HAS_PICTOGRAPH = /\p{Extended_Pictographic}/u;
/** At least one visible pictograph: a string of only joiners / variation selectors / skin-tone modifiers is an invisible reaction. */
export const isEmoji = (v: unknown): v is string => typeof v === 'string' && v.length >= 1 && v.length <= 16 && EMOJI_RE.test(v) && HAS_PICTOGRAPH.test(v);
