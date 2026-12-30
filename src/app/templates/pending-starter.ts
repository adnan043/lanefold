/**
 * "Use this template" on the public gallery (`/templates/<slug>/`) opens `/app/boards?template=<slug>`. The slug is
 * remembered for this tab (session storage) as soon as the app starts, before the shell may send a brand-new account to
 * onboarding (which then makes that starter its first board) or a member to the Boards screen (which opens the New
 * board dialog for it). Taken once, then forgotten. Only the gallery's own slugs are kept (`GALLERY_SLUGS`, checked
 * against `src/content/templates.ts` by tests/board-template-client.test.ts), so the app's main bundle stays small.
 */

export const GALLERY_SLUGS: Record<string, 'sprint' | 'content' | 'personal'> = {
  'team-sprint': 'sprint',
  'content-calendar': 'content',
  'personal-tasks': 'personal',
};
const KEY = 'lf.pendingStarter';

export function rememberStarterFromUrl(search: string = typeof location === 'undefined' ? '' : location.search): void {
  const slug = new URLSearchParams(search).get('template');
  const id = slug ? GALLERY_SLUGS[slug] : undefined;
  if (!id) return;
  try {
    sessionStorage.setItem(KEY, id);
  } catch {
    // Private mode without storage: the gallery link just opens the boards.
  }
}

/** The remembered starter, if any (still kept). */
export function peekStarter(): 'sprint' | 'content' | 'personal' | null {
  try {
    const id = sessionStorage.getItem(KEY);
    return id && Object.values(GALLERY_SLUGS).includes(id as never) ? (id as 'sprint' | 'content' | 'personal') : null;
  } catch {
    return null;
  }
}

export function forgetStarter(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nothing kept
  }
}
