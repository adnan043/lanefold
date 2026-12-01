/**
 * The stylesheets of LAZY screens and widgets (PERF-1). A plain `import './x.css'` anywhere under the `/app` island is
 * hoisted by the build into the host page as a render-blocking <link> (Astro walks dynamic imports too), so every
 * `/app` load paid for the board, card panel, chat and settings CSS. A lazy module instead imports its CSS as a URL
 * (`import href from './x.css?url'`) and calls `loadStyles(href)` at module level: the <link> is added when its chunk
 * runs, once per file, in import order (dependencies first, as Vite orders CSS). Route and widget loaders wait for
 * `stylesReady()` so a screen never paints unstyled. Same-origin <link>s: allowed by the CSP (as i18n-cjk.css).
 * The shell's own CSS (static graph from AppRoot) stays a plain import.
 */
const sheets = new Map<string, Promise<void>>();
/** A stylesheet that never answers must not hold a screen back for good. */
const MAX_WAIT_MS = 8000;

export function loadStyles(...hrefs: string[]): Promise<void> {
  if (typeof document === 'undefined') return Promise.resolve();
  return Promise.all(
    hrefs.map(href => {
      let ready = sheets.get(href);
      if (!ready) {
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = href;
        ready = new Promise<void>(resolve => {
          const timer = window.setTimeout(resolve, MAX_WAIT_MS);
          const done = () => {
            window.clearTimeout(timer);
            resolve();
          };
          link.addEventListener('load', done, {once: true});
          link.addEventListener('error', done, {once: true});
        });
        sheets.set(href, ready);
        document.head.append(link);
      }
      return ready;
    })
  ).then(() => undefined);
}

/** Resolves once every stylesheet asked for so far has loaded (or failed, or timed out). */
export function stylesReady(): Promise<void> {
  return Promise.all(sheets.values()).then(() => undefined);
}

/** Wraps a lazy import so it resolves only once the CSS its modules asked for is in. */
export function withStyles<T>(importer: () => Promise<T>): () => Promise<T> {
  return () => importer().then(module => stylesReady().then(() => module));
}
