import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import {describe, expect, it} from 'vitest';

// FE-10: no `style={…}` prop in the app or the kit (AGENTS.md, ui.md): computed values go through element.style in an effect.
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith('.tsx') ? [path] : [];
  });

describe('no style={} props (FE-10)', () => {
  it('src/app and src/portal/ui', () => {
    const offenders = [...walk('src/app'), ...walk('src/portal/ui')].filter(f => /\sstyle=\{/.test(readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*(\/\/|\*).*$/gm, '')));
    expect(offenders).toEqual([]);
  });
});
