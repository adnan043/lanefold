import {describe, expect, it} from 'vitest';

import {shownEmail} from '../src/server/routes/user-search';

const row = (id: number, email: string, platformOwnerId: string | null = null) => ({id, email, platformOwnerId});

describe('user-search email masking (CODE-6)', () => {
  it('never shows the domain to an admin who is not the owner', () => {
    const shown = shownEmail(row(2, 'maria@acme-corp.com'), {owner: false, me: 1});
    expect(shown).not.toContain('acme-corp');
    expect(shown).not.toContain('maria');
    expect(shown).toBe('m•••@•••.com');
  });

  it('shows the whole address to the owner and to the user themselves', () => {
    expect(shownEmail(row(2, 'maria@acme-corp.com'), {owner: true, me: 1})).toBe('maria@acme-corp.com');
    expect(shownEmail(row(2, 'maria@acme-corp.com'), {owner: false, me: 2})).toBe('maria@acme-corp.com');
  });

  it("shows nothing for the owner's placeholder account", () => {
    expect(shownEmail(row(1, 'owner@placeholder.invalid', 'plat_1'), {owner: true, me: 1})).toBe('');
  });
});
