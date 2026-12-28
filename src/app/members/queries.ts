import {infiniteQueryOptions} from '@tanstack/react-query';

import {call} from '../api';

/** A workspace member as the members list returns them (the email only to who may see it, else masked). */
export type MemberT = {userId: number; name: string | null; email?: string; maskedEmail?: string; role: string; joinedAt: string; isMe: boolean; canManage: boolean};

export type JoinLinkT = {id: number; role: string; expiresAt: string; maxUses: number; uses: number; revoked: boolean; active: boolean; createdAt: string};
export type InviteT = {id: number; role: string; boundToEmail: boolean; expiresAt: string; used: boolean; active: boolean; createdAt: string};
export type MembersPage = {items: MemberT[]; nextAfter: number | null; me: {role: string}};

export const membersListQuery = (workspaceId: number) =>
  infiniteQueryOptions({
    queryKey: ['members', workspaceId],
    queryFn: ({pageParam}) => call<MembersPage>('GET', `/workspaces/${workspaceId}/members${pageParam ? `?after=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: last => last.nextAfter ?? undefined,
  });

export const joinLinksQuery = (workspaceId: number) =>
  infiniteQueryOptions({
    queryKey: ['join-links', workspaceId],
    queryFn: ({pageParam}) => call<{items: JoinLinkT[]; nextBefore: number | null}>('GET', `/workspaces/${workspaceId}/join-links${pageParam ? `?before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: last => last.nextBefore ?? undefined,
  });

export const invitesQuery = (workspaceId: number) =>
  infiniteQueryOptions({
    queryKey: ['invites', workspaceId],
    queryFn: ({pageParam}) => call<{items: InviteT[]; nextBefore: number | null}>('GET', `/workspaces/${workspaceId}/invites${pageParam ? `?before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: last => last.nextBefore ?? undefined,
  });
