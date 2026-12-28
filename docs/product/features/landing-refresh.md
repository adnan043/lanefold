# Landing and pricing refresh (2026-12-28)

The public website (every page on `src/layouts/Base.astro`: home, pricing, features, blog, sign-in pages) was still
drawn for the old app and used the app's blue. Now:

- **Brand colour = the mark's teal.** `<html data-surface="site">` in Base.astro turns on
  `:root[data-surface='site']` in `src/styles/global.css`: `--accent #097167` (5.9:1 on white, white text on it too),
  `--accent-hover`, `--accent-soft`, `--accent-text`, `--info`, and `--brand-1/2/3` + `--brand-tile` (the three folds
  of `public/logo.svg` and the app icon's tile, decoration only). The app (`App.astro`) keeps its own accent and the
  person's choice in Settings > Appearance. Checked in `tests/contrast.test.ts`.
- **Hero picture = today's app.** `src/components/home/HeroVisual.astro` (words in `HOME.visual`): top bar with the
  mark, search and Create; icon rail; workspace panel; a board on a teal gradient with the see-through header and
  views; Trello-like lists of white cards with label pills, priority, due, checklist, comments and people; the open
  card's panel with comments. Decorative (`aria-hidden`), no outside images, logical properties for RTL.
- **Views section: six views** (Board with swimlanes, Table, Calendar, Timeline, Dashboard, Workload), each with its
  own drawing. **Chips** add Swimlanes, Table view, Timeline and Board activity.
- **Closing CTA panel** is the mark's teal instead of a fixed blue.

Pricing: Pro and Team show no price locally because no prices are configured (`/site-api/billing/public-plans`
answers `price: null`). That is billing setup, not page code.
