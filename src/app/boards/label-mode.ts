/**
 * Card labels on the board show as text pills (Trello); a click on any of them shrinks them all to thin colour bars, and
 * another click brings the names back. Remembered in this browser (`lf:labels`), set as `data-labels` on <html> so the
 * CSS (trello.css) switches every card at once with no re-render. The names stay for screen readers either way.
 */
const KEY = 'lf:labels';

export type LabelMode = 'text' | 'bars';

export function storedLabelMode(): LabelMode {
  try {
    return window.localStorage.getItem(KEY) === 'bars' ? 'bars' : 'text';
  } catch {
    return 'text';
  }
}

export function applyLabelMode(mode: LabelMode) {
  const root = document.documentElement;
  if (mode === 'bars') root.dataset.labels = 'bars';
  else delete root.dataset.labels;
  try {
    if (mode === 'bars') window.localStorage.setItem(KEY, 'bars');
    else window.localStorage.removeItem(KEY);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

export function toggleLabelMode() {
  applyLabelMode(document.documentElement.dataset.labels === 'bars' ? 'text' : 'bars');
}
