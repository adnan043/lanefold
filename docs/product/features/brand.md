# The Lanefold mark (2026-12-28)

Why: the old mark (a blue rounded square with white bars) looked too much like Trello's. The owner chose option B,
"Accordion lanes", from the prototype (https://claude.ai/artifact/H4AbxC72XSnpZjiLPsro1e), and asked for a bigger,
more stylish name beside it.

## The mark

Three lanes folded like paper: lanes, and a fold. It has no tile around it, so it stands as a shape of its own and stays
clear at 16 px.

| Part | Colour |
| --- | --- |
| Top lane | `#2DD4BF` |
| Middle lane | `#14B8A6` |
| Bottom lane | `#0D9488` |
| App icon tile | `#0C2421` |

These shades read on both the light and the dark theme. The app's own accent (`--accent`, the blue of buttons and
links) is unchanged.

## Files

- `public/logo.svg`: the mark, used in the sidebar, the board page's top bar on small screens and the site header
  (`BrandMark.astro`).
- `public/favicon.svg`: the same mark with slightly wider gaps between the lanes, so they stay apart at 16 px.
- `public/icons/icon.svg`, `icon-192.png`, `icon-512.png`: the mark on a rounded dark tile.
- `public/icons/icon-maskable.svg`, `icon-maskable-512.png`, `apple-touch-icon.png`: full-bleed dark square, with the
  mark inside the safe zone.
- The PNGs were rendered from the SVGs. If you redraw the mark, render them again at the same sizes (a test checks the
  sizes).
- `public/_headers` already keeps these files fresh for a day, so a redraw reaches browsers without a rename.

## The name in the sidebar

"Lanefold" in the sidebar is 1.1875rem (19 px), weight 750, letter-spacing -0.035em, in the app's Inter (was 15 px at
650). The mark grows from 32 to 34 px and sits centred over the icon rail. The mark's box has no shadow and no rounding
any more, because the mark has no tile (`src/app/sidebar.css`, `src/styles/app.css`, `src/styles/global.css`).

A logo the site's admin uploads still replaces the mark everywhere, as before.

## Also

- The install text (`public/manifest.webmanifest`) said "Kanban boards with built-in chat". It now says "Kanban boards
  for your team's work".
- Tests: `tests/brand-mark.test.ts`.
