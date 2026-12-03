import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

/** Static accessibility rules for the app and the kit (browser checks are listed in docs/product/review-a11y-phase10.md). */
const files = (dir: string): string[] =>
  readdirSync(dir, {withFileTypes: true}).flatMap(e => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.tsx') ? [join(dir, e.name)] : []));
const sources = [...files('src/app'), ...files('src/portal')].map(path => ({path, text: readFileSync(path, 'utf8')}));
const line = (text: string, index: number) => text.slice(0, index).split('\n').length;

describe('a11y static guard', () => {
  it('icon-only <button> elements have an accessible name', () => {
    const bad: string[] = [];
    for (const {path, text} of sources) {
      for (const m of text.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/g)) {
        const body = m[2].trim();
        if (/aria-label|aria-labelledby|title=/.test(m[1])) continue;
        if (/^<Icon\b[^>]*\/>$/.test(body) || /^[×✕✖⋯…+−]$/.test(body)) bad.push(`${path}:${line(text, m.index ?? 0)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('target="_blank" links carry rel="noopener noreferrer"', () => {
    const bad: string[] = [];
    for (const {path, text} of sources)
      for (const m of text.matchAll(/<a\b[^>]*target="_blank"[^>]*>/g)) if (!/rel="noopener noreferrer"/.test(m[0])) bad.push(`${path}:${line(text, m.index ?? 0)}`);
    expect(bad).toEqual([]);
  });

  it('images have an alt attribute', () => {
    const bad: string[] = [];
    for (const {path, text} of sources) for (const m of text.matchAll(/<img\b[^>]*>/g)) if (!/\balt=/.test(m[0]) && !/\{\.\.\./.test(m[0])) bad.push(`${path}:${line(text, m.index ?? 0)}`);
    expect(bad).toEqual([]);
  });

  it('no window.alert / confirm / prompt', () => {
    const bad = sources.filter(s => /\bwindow\.(alert|confirm|prompt)\(/.test(s.text)).map(s => s.path);
    expect(bad).toEqual([]);
  });

  it('no positive tabIndex', () => {
    const bad = sources.filter(s => /tabIndex=\{?[1-9]/.test(s.text)).map(s => s.path);
    expect(bad).toEqual([]);
  });

  it('Field wires its control: label id, aria-invalid, aria-describedby, translated "optional"', () => {
    const form = readFileSync('src/portal/ui/form.tsx', 'utf8');
    expect(form).toContain('cloneElement');
    expect(form).toContain("'aria-invalid'");
    expect(form).toContain("'aria-describedby'");
    expect(form).toContain('labels.optional');
    expect(readFileSync('src/app/shell.tsx', 'utf8')).toContain("optional: t('common.optional')");
  });

  // FE-3: `<Field id="f-newEmail">` around `form.field('email')` (id `f-email`) left the label pointing at nothing and
  // the error unannounced. The control's id must be the Field's id: `f-<name>`, or the id passed as field()'s 2nd argument.
  it('every <Field id> labels the control form.field() wires inside it', () => {
    const bad: string[] = [];
    let checked = 0;
    for (const {path, text} of sources) {
      for (const m of text.matchAll(/<Field\b[^>]*?\bid="([^"]+)"[^>]*>([\s\S]*?)<\/Field>/g)) {
        const wired = /\.field\('([^']+)'(?:,\s*'([^']+)')?\)/.exec(m[2]);
        if (!wired) continue;
        checked++;
        const id = wired[2] ?? `f-${wired[1]}`;
        if (id !== m[1]) bad.push(`${path}:${line(text, m.index ?? 0)} Field id "${m[1]}" but control id "${id}"`);
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(bad).toEqual([]);
  });

  // FE-15: the comment box, the chat composer and the users search showed only a placeholder (which disappears on
  // typing); each now has a visible <label> tied to its control.
  it('the comment box, chat composer and users search have a visible label', () => {
    const cases: [string, RegExp, RegExp][] = [
      ['src/app/cards/comments.tsx', /<label className="cd-label-text" htmlFor=\{inputId\}>/, /<textarea[\s\S]{0,200}?id=\{inputId\}/],
      ['src/app/chat/composer.tsx', /<label className="chat-composer-label" htmlFor=\{`\$\{id\}-text`\}>/, /<textarea\s+id=\{`\$\{id\}-text`\}/],
      ['src/portal/screens/users.tsx', /<label className="toolbar-label" htmlFor="users-search-q">/, /<SearchInput\s+id="users-search-q"/],
    ];
    for (const [path, label, control] of cases) {
      const text = readFileSync(path, 'utf8');
      expect(text, path).toMatch(label);
      expect(text, path).toMatch(control);
    }
    expect(readFileSync('src/app/chat/chat.css', 'utf8')).toMatch(/\.chat-composer-label \{/);
  });

  it('toasts: errors are assertive alerts, others polite status', () => {
    const overlay = readFileSync('src/portal/ui/overlay.tsx', 'utf8');
    expect(overlay).toMatch(/role="alert" aria-live="assertive"/);
    expect(overlay).toMatch(/role="status" aria-live="polite"/);
  });

  it('dialogs are native <dialog> opened with showModal (trap, Esc, focus return)', () => {
    const overlay = readFileSync('src/portal/ui/overlay.tsx', 'utf8');
    expect(overlay).toContain('showModal()');
    expect(overlay).not.toMatch(/aria-modal="false"/);
  });
});
