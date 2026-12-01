/** Workspace roles the members screen offers (never `owner`: that is the owner-only transfer). */
export const ROLES = ['viewer', 'member', 'admin'] as const;
const RANK: Record<string, number> = {viewer: 0, member: 1, admin: 2, owner: 3};

/**
 * REQ-7: your own role can only go DOWN: every lower grantable role, then your current one. The server refuses a raise
 * (403) and the last owner stepping down (409 `last_owner`). An unknown role offers nothing.
 */
export const ownRoleChoices = (current: string): string[] =>
  current in RANK ? [...ROLES.filter(r => RANK[r]! < RANK[current]!), current] : [];
