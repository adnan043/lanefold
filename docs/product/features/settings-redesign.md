# Settings redesign (2026-12-28)

Why: the owner found the settings pages under `/app/settings/` old and dated. They chose option A of the prototype
(https://claude.ai/artifact/VhMLZzX9xNFQ7Bo7Bvvryh): the settings menu takes the place of the board list in the
sidebar. They also asked for a nicer Language dropdown and one consistent font size and weight across every page.

No new data, no new route, no server change. Every page reads and saves what it did before.

## The settings menu in the sidebar

- On any `/settings/*` page the sidebar panel is titled "Settings" and shows `SettingsMenu` instead of the board lists.
  It has "Back to boards" at the top, then two groups:
  - **You**: Account, Appearance, Language, Notifications.
  - **Workspace**: the workspace switcher, then General, Billing, Audit log (owners and admins only), Import and export.
- Switching workspace from this menu stays on the settings page (`WorkspaceSwitcher stay`). Elsewhere it still goes to
  the boards.
- The Settings button in the rail and the phone dock is lit on every settings page. Before this change it was lit
  only on Appearance.
- On a phone, or when the sidebar is folded, a scrolling strip of the same sections sits at the top of each page
  (`SettingsNav`, short labels, the current one scrolled into view).

## One type scale

Every settings page uses the same sizes, set once on `.app-page.lf-set` in `settings.css`:

| Variable | Size | Used for |
| --- | --- | --- |
| `--set-title` | 1.375rem | the page title |
| `--set-h` | 1rem | a section heading |
| `--set-row` | 0.875rem | a row's label and body text |
| `--set-small` | 0.8125rem | descriptions, hints |
| `--set-eyebrow` | 0.6875rem | small uppercase labels |

Weights are 400, 500 and 600 only (a test checks it). Pages are 48rem wide; Appearance uses 68rem for its preview.

## Building blocks (`src/app/settings/parts.tsx`)

- `SettingsPage`: the page, its header and the phone strip.
- `SettingsSection`: a heading, an optional description and a card. `tone="danger"` for a danger zone, `plain` for
  no card.
- `SettingsRow`: a label and description on one side and the control on the other. `align="start"` for a tall
  control and `align="stack"` to put the control under the label.

## Each page

- **Account**: a profile card (avatar, name, how many workspaces, a link to the profile in `/dashboard/account`), a
  "Your data" row for the export, and the delete account checks inside a danger zone.
- **Appearance**: theme tiles that draw each theme, the accent swatches, segmented controls for text size, corners,
  density and card labels, the two switches, and a live preview with "Reset to defaults" beside them.
- **Language**: one dropdown. Each language shows its code in a small tile, its own name, and its name in the current
  language with the writing direction ("Arabic · Right to left"). A line under it says dates and numbers follow the
  language.
- **Notifications**: the email choice as three cards (Off, Daily digest, Right away), each with a one-line hint, and
  the digest hour in its own section.
- **General (workspace)**: the name with its initials mark and an inline Save, the facts (address name with a copy
  button, plan, your role, members), a danger zone for transfer and archive, and the archived workspaces.
- **Billing**: the plan card with Change plan, three usage tiles that turn amber at 90% and red at the limit
  (`usageTone` in `billing-query.ts`), what the plan includes, and the subscription row.
- **Audit log**: on a plan without it, a faded sample list under the offer instead of an empty box.
- **Import and export**: the three steps of a Trello import beside a drop zone (drag a file in, or choose one), then
  the existing preview and progress. A new Export section points to the board menus.

## Kit changes

- `Select` (`src/portal/ui/form.tsx`): an option may carry `description`, `lead` (something drawn before the label)
  and `lang`. When any option has one, the trigger and the list show them (`select-rich`). Every other `Select` is
  unchanged.
- `ProgressBar` fills from the right in right-to-left languages (`.progress:dir(rtl)` in `app.css`).

## Wording

Nothing in the app's text mentions chat any more (it was removed). In settings: `audit.description`,
`audit.emptyBody`, `workspaceSettings.archive.dialogBody` and `account.removed.withContent`. Elsewhere:
`onboarding.lead`, `members.leaveBody`, `members.removeBody`, and `shortcuts.armed`, which still offered "c for Chat"
though that shortcut was gone. All in 20 languages. The `audit.action.chat.*` labels stay, so audit entries recorded
before the removal still read correctly.

## Files

- `src/app/settings/nav.tsx`, `parts.tsx`, every page in `src/app/settings/`, `settings.css`.
- `src/app/shell.tsx` (the menu in the panel), `src/app/sidebar.css`, `src/app/routes.tsx` (the Notifications title).
- `src/portal/ui/form.tsx`, `src/styles/app.css`.
- Strings in all 20 catalogs. Tests: `tests/settings-redesign.test.ts`.
