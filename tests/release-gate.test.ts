import {readFileSync} from 'node:fs';

import {describe, expect, it} from 'vitest';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  scripts: Record<string, string>;
  allowScripts: Record<string, boolean>;
};
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8')) as {
  packages: Record<string, {version?: string; hasInstallScript?: boolean; optional?: boolean}>;
};

describe('release gate (OPS-1, CODE-1)', () => {
  it('`npm run check` typechecks, tests and builds', () => {
    const steps = pkg.scripts.check!.split('&&').map(s => s.trim());
    expect(steps).toEqual(['npm run typecheck', 'npm test', 'npm run build']);
    expect(pkg.scripts.typecheck).toContain('tsc --noEmit');
  });

  it('`npm run typecheck` generates what tsc reads first, so a clean clone passes (OPS-1)', () => {
    const steps = pkg.scripts.typecheck!.split('&&').map(s => s.trim());
    expect(steps.slice(0, 2).sort()).toEqual(['astro sync', 'prisma generate']);
    expect(steps.at(-1)).toMatch(/^tsc --noEmit\b/);
  });
});

describe('install scripts (OPS-10)', () => {
  it('approves every lockfile package with an install script at its exact version (or refuses it by name)', () => {
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (!entry.hasInstallScript) continue;
      const name = path.replace(/^.*node_modules\//, '');
      const pinned = `${name}@${entry.version}`;
      const covered = pkg.allowScripts[pinned] === true || pkg.allowScripts[name] === false;
      expect(covered, `${pinned} is not in package.json allowScripts`).toBe(true);
    }
  });

  it('approves no version the lockfile does not have', () => {
    for (const [spec, allowed] of Object.entries(pkg.allowScripts)) {
      if (!allowed) continue;
      const at = spec.lastIndexOf('@');
      const name = spec.slice(0, at);
      expect(lock.packages[`node_modules/${name}`]?.version, spec).toBe(spec.slice(at + 1));
    }
  });
});
