/**
 * Colour covers (docs/product/features/card-covers-aging.md): the fixed set a card's cover can take. The server accepts
 * only these names (`PUT /cards/:id/cover`, the CHECK on `cards.cover_color`); the shades for light and dark mode live
 * in `src/app/boards/covers.css`, picked by `data-cover="<name>"`.
 */
export const COVER_COLORS = ['green', 'yellow', 'orange', 'red', 'purple', 'blue', 'sky', 'lime', 'pink', 'grey'] as const;
export type CoverColor = (typeof COVER_COLORS)[number];

export const isCoverColor = (value: unknown): value is CoverColor => typeof value === 'string' && (COVER_COLORS as readonly string[]).includes(value);
