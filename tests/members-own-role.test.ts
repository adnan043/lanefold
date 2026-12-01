import {describe, expect, it} from 'vitest';

import {ownRoleChoices} from '../src/app/members/role-logic';

// REQ-7: a person may lower their own role, never raise it.
describe('own role choices', () => {
  it('offers only lower roles plus the current one', () => {
    expect(ownRoleChoices('owner')).toEqual(['viewer', 'member', 'admin', 'owner']);
    expect(ownRoleChoices('admin')).toEqual(['viewer', 'member', 'admin']);
    expect(ownRoleChoices('member')).toEqual(['viewer', 'member']);
  });
  it('a viewer has nothing lower; an unknown role offers nothing', () => {
    expect(ownRoleChoices('viewer')).toEqual(['viewer']);
    expect(ownRoleChoices('guest')).toEqual([]);
  });
});
