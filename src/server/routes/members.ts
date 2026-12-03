import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { validator } from "hono/validator";

import { Prisma, type PrismaClient } from "../../generated/prisma/client";
import { audit, normalizeEmail } from "../../platform/auth";
import {
  randomBytes,
  sha256Hex,
  toBase64Url,
} from "../../platform/auth/encoding";
import {
  permissionScope,
  problem,
  requireAuth,
  withDb,
  withViewer,
} from "../../platform/guards";
import { config } from "../../platform/config";
import { PERMISSIONS } from "../permissions";
import { forgetEntitlements, getEntitlements } from "../entitlements";
import {
  enqueueInviteEmails,
  sealInviteItem,
} from "../jobs/invite-email";
import { mailConfigured } from "../mail/send";
import { acceptSeat, boardForLink, inviterMayInviteToBoard, type SeatResult } from "../board-seats";
import { inviteLink, renderInviteEmail } from "../mail/templates";
import { idOf, intField, invalid, objectOf } from "../validation";
import {
  isWorkspaceRole,
  membership,
  notFound,
  requireWorkspaceRole,
  ROLE_RANK,
  type WorkspaceRole,
} from "../workspaces";
import { linkOrigin } from "../site-origin";
import { INVITE_CAP_MESSAGE, inviteEmailCapped, type InviteCap } from "../invite-caps";
import { lockNamed } from "../soft-limit";

/**
 * Phase 4: members, join links, invites, roles (docs/product/SPEC.md §7, HANDOFF.md §4: links only, no emails).
 *
 * Workspace members (any other visitor gets 404, exactly like a missing workspace):
 *   GET    /workspaces/:id/members?after=             directory, keyset on user id (50 a page); names only
 *                                                     (a MASKED email, m•••@domain, only for admins and owners)
 *   PATCH  /workspaces/:id/members/:userId            {role} change a role (admin+; see canManageMember), or LOWER
 *                                                     your own (any member; the last owner cannot: canLowerOwnRole)
 *   DELETE /workspaces/:id/members/:userId            remove a member (admin+; see canManageMember)
 *   POST   /workspaces/:id/leave                      leave (the last owner cannot)
 * Admins and owners:
 *   GET    /workspaces/:id/join-links?before=         links (never the token: only its hash is stored)
 *   POST   /workspaces/:id/join-links                 {role, expiresInDays, maxUses}  -> {token} shown ONCE
 *   DELETE /workspaces/:id/join-links/:linkId         revoke
 *   GET    /workspaces/:id/invites?before=            single-use invites
 *   POST   /workspaces/:id/invites                    {role, expiresInDays, email?, sendEmail?}   -> {token} shown ONCE (+ emailStatus, emailPreview in test mode)
 *   DELETE /workspaces/:id/invites/:inviteId          revoke
 *   POST   /workspaces/:id/invites/:inviteId/email    {email} send the invite email again (Phase 11; rotates the token)
 * Anyone signed in:
 *   POST   /invites/accept                            {token} join with a link or an invite (a link is NOT a sign-in)
 *
 * Tokens: 32 random bytes, `lj_` (join link) or `iv_` (invite) + base64url; stored as SHA-256 only. An invite may be
 * bound to an email (stored only as a SHA-256 of the lower-cased address); it then works for that account only.
 * Every "not valid" case (unknown, expired, used up, revoked, bound to another email) answers the same 404.
 * The seat is taken with ONE conditional update (`member_count < limit`) inside the same transaction that
 * consumes the link and adds the member, so a full workspace never ends with a consumed link.
 */

const PAGE = 50;
const LIST_PAGE = 30;
/** Links and invites one workspace may create per hour (bounded count on our own table, security.md A06). */
const CREATE_PER_HOUR = 30;
const GRANTABLE = ["viewer", "member", "admin"] as const;
const TOKEN_RE = /^(lj|iv|bl)_[A-Za-z0-9_-]{43}$/;
export const INVALID_INVITE = "This invite link is not valid any more.";

/* ------------------------------------------------------------------ pure rules (unit tested) */

/**
 * THE OWNER IS KING (owner decision). Admins may grant admin (canGrant allows it: links, invites, role changes), but:
 *  - the owner can demote or remove ANY admin and revoke EVERY invite and join link, whoever made it;
 *  - an admin can never touch the owner (role, removal, the owner's links and invites), never make anyone an owner
 *    (`owner` is not grantable; ownership only moves through POST /workspaces/:id/transfer, owner only), and never
 *    demote or remove another admin: only the owner may.
 * An owner is never changed or removed by anyone else; admins manage members and viewers; owners manage admins too.
 */
export function canManageMember(
  actor: WorkspaceRole,
  target: WorkspaceRole,
): boolean {
  if (target === "owner") return false;
  if (actor === "owner") return true;
  return actor === "admin" && ROLE_RANK[target] < ROLE_RANK.admin;
}

/**
 * SPEC §7 "nobody changes their own role except to lower it": a step down to a grantable role (viewer, member, admin),
 * never a raise and never `owner`. Whether an owner may step down (another owner must remain) is decided under the lock.
 */
export function canLowerOwnRole(current: WorkspaceRole, role: WorkspaceRole): boolean {
  return role !== "owner" && ROLE_RANK[role] < ROLE_RANK[current];
}

/** Nobody grants `owner` (use the owner-only transfer), nor more than they hold; an admin may grant admin. See canManageMember. */
export function canGrant(actor: WorkspaceRole, role: WorkspaceRole): boolean {
  return role !== "owner" && ROLE_RANK[role] <= ROLE_RANK[actor];
}

/** `m•••@•••.com`: the domain is masked too (first letter + full domain would nearly identify a person). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "•••";
  const dot = email.lastIndexOf(".");
  const tld = dot > at + 1 && dot < email.length - 1 ? email.slice(dot) : "";
  const domain = `•••${tld}`;
  // A short local part would leak the whole address with its first letter: show none of it.
  if (at <= 3) return `•••@${domain}`;
  return `${email[0]}•••@${domain}`;
}

/** The kind of a token, from its shape alone. */
export function tokenKind(token: string): "join" | "invite" | "board" | null {
  if (!TOKEN_RE.test(token)) return null;
  return token.startsWith("lj_") ? "join" : token.startsWith("bl_") ? "board" : "invite";
}

/* ------------------------------------------------------------------ helpers */

const noStore = createMiddleware(async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/**
 * The hash an email-bound invite stores: HMAC-SHA256 keyed by the site secret, so a leaked table cannot be
 * brute-forced against guessed addresses. Without a secret it falls back to the plain SHA-256.
 */
export async function inviteEmailHash(email: string): Promise<string> {
  const secret = config.jwtSecret;
  if (!secret) return sha256Hex(email);
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return hex(
    await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode(`invite-email:${email}`),
    ),
  );
}

export const newToken = (prefix: "lj" | "iv" | "bl") =>
  `${prefix}_${toBase64Url(randomBytes(32))}`;

/** Thrown inside a transaction to roll it back with an answer. */
class Refuse extends Error {
  constructor(
    readonly status: 404 | 409,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const refusal = (
  c: { json: (body: unknown, status: 404 | 409) => Response },
  err: unknown,
) => {
  if (err instanceof Refuse)
    return c.json(problem(err.code, err.message), err.status);
  throw err;
};

const FORBIDDEN_BODY = problem("forbidden", "You do not have access to this.");
const UNVERIFIED_BODY = problem(
  "email_unverified",
  "Confirm your email address before sending invite emails. You can still share the invite link yourself.",
);

/** Workspace row locked for the rest of the transaction: serializes joins, leaves and removals. */
const lockWorkspace = (tx: Prisma.TransactionClient, workspaceId: number) =>
  tx.$queryRaw`SELECT id FROM workspaces WHERE id = ${workspaceId} FOR UPDATE`;

/** Frees the seat, records the removal (leaving counts too) and drops the person's per-workspace links (boards, cards, chats). */
async function removeFromWorkspace(
  tx: Prisma.TransactionClient,
  workspaceId: number,
  userId: number,
  role: string,
): Promise<boolean> {
  await lockWorkspace(tx, workspaceId);
  const gone = await tx.workspaceMember.deleteMany({
    where: { workspaceId, userId, role },
  });
  if (gone.count === 0) return false;
  await tx.workspace.updateMany({
    where: { id: workspaceId, memberCount: { gt: 0 } },
    data: { memberCount: { decrement: 1 } },
  });
  // Remember when they left: an older join link or invite cannot bring them back (see POST /invites/accept).
  // clock_timestamp(): the moment of the removal, after the workspace lock was won.
  await tx.$executeRaw`INSERT INTO workspace_removals (workspace_id, user_id, removed_at) VALUES (${workspaceId}, ${userId}, clock_timestamp()) ON CONFLICT (workspace_id, user_id) DO UPDATE SET removed_at = EXCLUDED.removed_at`;
  await Promise.all([
    tx.boardMember.deleteMany({ where: { workspaceId, userId } }),
    tx.cardMember.deleteMany({ where: { workspaceId, userId } }),
    tx.conversationMember.deleteMany({ where: { workspaceId, userId } }),
    // Their notifications here can never be shown again: drop them so list and badge never scan dead rows.
    tx.notification.deleteMany({ where: { userId, workspaceId } }),
  ]);
  return true;
}

/**
 * Owner is king: an admin cannot revoke what an owner made. Returns the extra `where` for a revoke by this actor:
 * nothing for an owner, "not created by a current owner" for an admin (bounded: a workspace has a handful of owners).
 */
async function notOwnerMade(
  db: PrismaClient,
  workspaceId: number,
  actor: WorkspaceRole,
) {
  if (actor === "owner") return {};
  const owners = await db.workspaceMember.findMany({
    where: { workspaceId, role: "owner" },
    select: { userId: true },
    take: 50,
  });
  if (owners.length === 0) return {};
  return {
    OR: [
      { createdBy: null },
      { createdBy: { notIn: owners.map((o) => o.userId) } },
    ],
  };
}

/** First key of the per-workspace advisory lock that serializes invite/link creation and invite emails (second: the workspace). */
const INVITE_CAP_LOCK = 7201;
/** First key of the per-user advisory lock around invite-token attempts (second: the user). */
const TOKEN_TRY_LOCK = 7202;

/**
 * Takes the workspace's invite lock for the rest of the transaction. createdRecently / emailLimited are then decided
 * under it, in the SAME transaction as the insert or update they guard: a parallel burst queues here and each request
 * sees the rows the earlier ones wrote, so a cap holds exactly (MAP-12 / API-3), counted on our own tables.
 */
export const lockInviteCap = (tx: Prisma.TransactionClient, workspaceId: number) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(${INVITE_CAP_LOCK}::int, ${workspaceId}::int)`;

/**
 * DATA-4: the locks for the caps that reach BEYOND one workspace, taken right after lockInviteCap in the same transaction:
 * the target address (its keyed hash: the per-recipient cap, counted across every workspace and board) and the inviter
 * (emailLimited's per-inviter hour and inviteCapFor's per-inviter day, across all their workspaces). Without them a burst
 * spread over several workspaces or boards passed every count at once. Order: workspace, address, inviter (soft-limit.ts).
 */
export const lockInviteEmail = (tx: Prisma.TransactionClient, emailHash: string | null, inviterId: number) =>
  lockNamed(tx, [...(emailHash ? [`invite-addr|${emailHash}`] : []), `invite-by|${inviterId}`]);

/** True when the workspace already made CREATE_PER_HOUR links + invites in the last hour (call under lockInviteCap). */
export async function createdRecently(
  db: Pick<PrismaClient, "workspaceJoinLink" | "workspaceInvite">,
  workspaceId: number,
): Promise<boolean> {
  const since = new Date(Date.now() - 3600_000);
  const [links, invites] = await Promise.all([
    db.workspaceJoinLink.findMany({
      where: { workspaceId, createdAt: { gt: since } },
      select: { id: true },
      take: CREATE_PER_HOUR + 1,
    }),
    db.workspaceInvite.findMany({
      where: { workspaceId, createdAt: { gt: since } },
      select: { id: true },
      take: CREATE_PER_HOUR + 1,
    }),
  ]);
  // `>=`: the 30th is the last one allowed in the hour (API-8).
  return links.length + invites.length >= CREATE_PER_HOUR;
}

/** Bad invite tokens one person may send in TOKEN_TRY_WINDOW_MS before 429 (SPEC §7: on our own tables). */
export const TOKEN_TRY_MAX = 10;
const TOKEN_TRY_WINDOW_MS = 600_000;
const TOKEN_TRY_ACTION = "workspace.invite.miss";

/**
 * Reserves one invite-token attempt for this person, or answers null when TOKEN_TRY_MAX misses already happened in the
 * window. Counted in `audit_events` (their own rows: actor + action, index (actor_user_id, action, id DESC), reading at
 * most TOKEN_TRY_MAX rows) under a per-user advisory lock, and the attempt's row is written BEFORE the token is checked
 * (insert-then-count, like the platform's limiter): a parallel burst of bad tokens queues on the lock and at most
 * TOKEN_TRY_MAX get through. A token that turns out good gives its row back (`releaseTokenTry`); a miss keeps it.
 */
export async function reserveTokenTry(
  db: PrismaClient,
  userId: number,
): Promise<bigint | null> {
  // Two statements in one transaction: the lock first, then the conditional insert, whose own snapshot (taken after
  // the lock was won) sees every attempt committed before it.
  const windowSec = TOKEN_TRY_WINDOW_MS / 1000;
  const [, rows] = await db.$transaction([
    db.$executeRaw`SELECT pg_advisory_xact_lock(${TOKEN_TRY_LOCK}::int, ${userId}::int)`,
    db.$queryRaw<{ id: bigint }[]>`
      INSERT INTO audit_events (actor_user_id, action, target_type, created_at)
      SELECT ${userId}::int, ${TOKEN_TRY_ACTION}, 'invite_token', now()
      WHERE (
        SELECT count(*) FROM (
          SELECT created_at FROM audit_events
          WHERE actor_user_id = ${userId}::int AND action = ${TOKEN_TRY_ACTION}
          ORDER BY id DESC LIMIT ${TOKEN_TRY_MAX}::int
        ) recent
        WHERE recent.created_at > now() - make_interval(secs => ${windowSec}::int)
      ) < ${TOKEN_TRY_MAX}::int
      RETURNING id`,
  ]);
  return rows[0]?.id ?? null;
}

/** The attempt was not a miss (a good token, a full workspace, already a member): it does not count. */
export async function releaseTokenTry(db: PrismaClient, userId: number, id: bigint): Promise<void> {
  await db.auditEvent.deleteMany({ where: { id, actorUserId: userId, action: TOKEN_TRY_ACTION } });
}

/* ------------------------------------------------------------------ validators */

const roleOf = (value: unknown, fallback?: WorkspaceRole) => {
  const role = value === undefined && fallback ? fallback : value;
  return isWorkspaceRole(role) &&
    (GRANTABLE as readonly string[]).includes(role)
    ? role
    : null;
};

const afterQuery = validator("query", (value) => ({
  after: idOf(typeof value.after === "string" ? value.after : ""),
}));
const beforeQuery = validator("query", (value) => ({
  before: idOf(typeof value.before === "string" ? value.before : ""),
}));

const roleBody = validator("json", (value, c) => {
  const role = roleOf(objectOf(value)?.role);
  if (!role)
    return invalid(c, {
      role: { code: "invalid", message: "Choose viewer, member or admin." },
    });
  return { role };
});

const linkBody = validator("json", (value, c) => {
  const body = objectOf(value);
  if (!body) return invalid(c, {});
  const errors: Record<string, { code: string; message: string }> = {};
  const role = roleOf(body.role, "member");
  if (!role)
    errors.role = {
      code: "invalid",
      message: "Choose viewer, member or admin.",
    };
  const days = intField(body.expiresInDays ?? 7, 1, 30);
  if (!days.ok) errors.expiresInDays = days.error;
  const maxUses = intField(body.maxUses ?? 10, 1, 100);
  if (!maxUses.ok) errors.maxUses = maxUses.error;
  if (Object.keys(errors).length) return invalid(c, errors);
  return {
    role: role!,
    expiresInDays: (days as { value: number }).value,
    maxUses: (maxUses as { value: number }).value,
  };
});

const inviteBody = validator("json", (value, c) => {
  const body = objectOf(value);
  if (!body) return invalid(c, {});
  const errors: Record<string, { code: string; message: string }> = {};
  const role = roleOf(body.role, "member");
  if (!role)
    errors.role = {
      code: "invalid",
      message: "Choose viewer, member or admin.",
    };
  const days = intField(body.expiresInDays ?? 7, 1, 30);
  if (!days.ok) errors.expiresInDays = days.error;
  let email: string | null = null;
  if (body.email !== undefined && body.email !== null && body.email !== "") {
    email = normalizeEmail(body.email);
    if (!email)
      errors.email = {
        code: "invalid",
        message: "Enter a valid email address, or leave it empty.",
      };
  }
  // Phase 11: `sendEmail` only makes sense with an address.
  let sendEmail = false;
  if (body.sendEmail !== undefined && body.sendEmail !== null) {
    if (typeof body.sendEmail !== "boolean")
      errors.sendEmail = { code: "invalid", message: "Send email must be true or false." };
    else if (body.sendEmail && !email && !errors.email)
      errors.sendEmail = {
        code: "email_required",
        message: "Enter an email address to send the invite by email.",
      };
    else sendEmail = body.sendEmail;
  }
  if (Object.keys(errors).length) return invalid(c, errors);
  return {
    role: role!,
    expiresInDays: (days as { value: number }).value,
    email,
    sendEmail,
  };
});

const resendBody = validator("json", (value, c) => {
  const email = normalizeEmail(objectOf(value)?.email);
  if (!email)
    return invalid(c, {
      email: { code: "invalid", message: "Enter the invited email address." },
    });
  return { email };
});

/**
 * Invite emails one workspace / one inviter may queue per hour (counted on the invite rows; no address is stored).
 * The inviter's count spans EVERY workspace: otherwise one account with many workspaces multiplies it.
 */
const EMAIL_PER_HOUR_WORKSPACE = 30;
const EMAIL_PER_HOUR_INVITER = 10;
/** Sends per invite (the first one and every Resend), so one row cannot be used to flood an address. */
const EMAIL_ATTEMPTS_MAX = 5;
/**
 * An email still 'queued' this long after it was queued is taken as lost (its job was dropped or gave up without
 * settling the row) and may be sent again. Safe even if a slow job does run later: a resend rotates the token, and
 * the job skips a row whose token it does not carry.
 */
const QUEUED_STALE_MS = 30 * 60_000;
type EmailState = { emailStatus: string | null; emailQueuedAt: Date | null };
/** Whether an invite email may be sent again: it failed, mail was not set up, or it has been queued too long. */
const emailResendable = (r: EmailState, now = Date.now()) =>
  r.emailStatus === "failed" ||
  r.emailStatus === "not_configured" ||
  (r.emailStatus === "queued" && r.emailQueuedAt !== null && now - r.emailQueuedAt.getTime() > QUEUED_STALE_MS);
/** The same rule, as a `where` (the conditional update that claims the resend). */
const resendableWhere = (now = Date.now()): Prisma.WorkspaceInviteWhereInput => ({
  OR: [
    { emailStatus: { in: ["failed", "not_configured"] } },
    { emailStatus: "queued", emailQueuedAt: { lt: new Date(now - QUEUED_STALE_MS) } },
  ],
});

/**
 * PRIV-3: the per-recipient (3 in 7 days, every workspace and board) and per-inviter daily caps on invite EMAILS,
 * after `emailLimited`. Matches both the keyed hash and the legacy plain one. Never says whether the address has an account.
 */
export async function inviteCapFor(
  db: Pick<PrismaClient, "workspaceInvite" | "user">,
  email: string,
  inviterId: number,
): Promise<InviteCap | null> {
  const [keyed, legacy, inviter] = await Promise.all([
    inviteEmailHash(email),
    sha256Hex(email),
    db.user.findUnique({ where: { id: inviterId }, select: { createdAt: true } }),
  ]);
  return inviteEmailCapped(db, {
    emailHashes: [keyed, legacy],
    inviterId,
    inviterCreatedAt: inviter?.createdAt ?? null,
  });
}

/** The 429 body for a reached invite-email cap. */
export const inviteCapProblem = (cap: InviteCap) => problem("rate_limited", INVITE_CAP_MESSAGE[cap]);

export async function emailLimited(
  db: Pick<PrismaClient, "workspaceInvite">,
  workspaceId: number,
  userId: number,
): Promise<boolean> {
  const since = new Date(Date.now() - 3600_000);
  const [ws, mine] = await Promise.all([
    db.workspaceInvite.findMany({
      where: { workspaceId, emailQueuedAt: { gt: since } },
      select: { id: true },
      take: EMAIL_PER_HOUR_WORKSPACE,
    }),
    db.workspaceInvite.findMany({
      where: { createdBy: userId, emailQueuedAt: { gt: since } }, // @@index([createdBy, emailQueuedAt])
      select: { id: true },
      take: EMAIL_PER_HOUR_INVITER,
    }),
  ]);
  return (
    ws.length >= EMAIL_PER_HOUR_WORKSPACE || mine.length >= EMAIL_PER_HOUR_INVITER
  );
}

/**
 * The email as it would be sent, shown ONLY to the inviter who just made the invite and only when email is not set up
 * (or in the Preview): never stored, never logged. The link is built from the request's own origin when the site address
 * is unknown.
 */
async function previewFor(
  c: { req: { url: string } },
  db: PrismaClient,
  workspaceId: number,
  inviterName: string | null,
  role: string,
  expiresAt: Date,
  token: string,
) {
  const ws = await db.workspace.findUnique({
    where: { id: workspaceId },
    select: { name: true, defaultLocale: true },
  });
  if (!ws) return null;
  const mail = renderInviteEmail({
    locale: ws.defaultLocale,
    inviterName: inviterName ?? "",
    workspaceName: ws.name,
    role,
    expiresAt,
    link: inviteLink(linkOrigin(c.req.url), token),
  });
  return { subject: mail.subject, text: mail.text };
}

const acceptBody = validator("json", (value, c) => {
  const token = objectOf(value)?.token;
  if (typeof token !== "string" || !tokenKind(token.trim()))
    return invalid(c, {
      token: { code: "invalid", message: "This invite link is not valid." },
    });
  return { token: token.trim() };
});

const expiry = (days: number) => new Date(Date.now() + days * 86_400_000);

/* ------------------------------------------------------------------ routes */

export const memberRoutes = new Hono()
  .use("/workspaces/*", noStore)
  .use("/invites/*", noStore)

  // ---- the directory ---------------------------------------------------------------------------
  .get(
    "/workspaces/:id/members",
    afterQuery,
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("viewer"),
    async (c) => {
      const { db, workspaceId, member, viewer } = c.var;
      const { after } = c.req.valid("query");
      // ONE read for the page and the people in it (workspace_members has no Prisma relation to users), side by side
      // with the visitor's site-wide permission (which decides whether full addresses are shown).
      const [rows, scope] = await Promise.all([
        db.$queryRaw<
          {
            user_id: number;
            role: string;
            created_at: Date;
            name: string | null;
            email: string | null;
          }[]
        >`
          SELECT m.user_id, m.role, m.created_at, u.name, u.email
          FROM workspace_members m LEFT JOIN users u ON u.id = m.user_id
          WHERE m.workspace_id = ${workspaceId}
            ${after ? Prisma.sql`AND m.user_id > ${after}` : Prisma.empty}
          ORDER BY m.user_id ASC
          LIMIT ${PAGE + 1}`,
        permissionScope(c, PERMISSIONS.USER_READ),
      ]);
      const page = rows.slice(0, PAGE).map((r) => ({
        userId: r.user_id,
        role: r.role,
        createdAt: r.created_at,
        user:
          r.email === null
            ? undefined
            : { id: r.user_id, name: r.name ?? "", email: r.email },
      }));
      const seesMasked = member.rank >= ROLE_RANK.admin;
      // A full address leaves the server only to its owner or a site admin the server checked (AGENTS.md › Never).
      const seesFull = scope === "all";
      return c.json({
        items: page.map((r) => {
          const user = r.user;
          const role = isWorkspaceRole(r.role) ? r.role : "viewer";
          return {
            userId: r.userId,
            name: user?.name ?? null,
            // Full: your own, or for a site admin (site:user:read). Masked: workspace admins. Else none.
            ...(user && (r.userId === viewer.id || seesFull)
              ? { email: user.email }
              : seesMasked && user
                ? { maskedEmail: maskEmail(user.email) }
                : {}),
            role,
            joinedAt: r.createdAt,
            isMe: r.userId === viewer.id,
            canManage:
              seesMasked &&
              r.userId !== viewer.id &&
              canManageMember(member.role, role),
          };
        }),
        nextAfter: rows.length > PAGE ? page[page.length - 1]!.userId : null,
        me: { role: member.role },
      });
    },
  )

  // ---- change a role -------------------------------------------------------------------------
  .patch(
    "/workspaces/:id/members/:userId",
    roleBody,
    withViewer,
    requireAuth,
    withDb,
    // Members reach it only to LOWER their own role (to viewer); changing anyone else's still needs an admin (canManageMember).
    requireWorkspaceRole("member"),
    async (c) => {
      const { db, workspaceId, member, viewer } = c.var;
      const targetId = idOf(c.req.param("userId"));
      if (!targetId) return notFound(c, "member");
      const { role } = c.req.valid("json");
      const self = targetId === viewer.id;
      const target = self ? member : await membership(db, workspaceId, targetId);
      if (!target) return notFound(c, "member");
      // SPEC §7: nobody changes their own role except to lower it (REQ-7); the last owner cannot (checked under the lock).
      if (self ? !canLowerOwnRole(member.role, role) : !canManageMember(member.role, target.role) || !canGrant(member.role, role))
        return c.json(FORBIDDEN_BODY, 403);
      if (target.role !== role) {
        // Conditional on the role we read: a concurrent change makes this a 409, never a silent overwrite.
        let changed: boolean;
        try {
          changed = await db.$transaction(async (tx) => {
            if (self && target.role === "owner") {
              // Stepping down as owner: only while another owner stays (the workspace lock serializes leaves and transfers).
              await lockWorkspace(tx, workspaceId);
              const others = await tx.workspaceMember.count({
                where: { workspaceId, role: "owner", userId: { not: targetId } },
              });
              if (others === 0)
                throw new Refuse(
                  409,
                  "last_owner",
                  "You are the only owner. Make someone else an owner first.",
                );
            }
            const done = await tx.workspaceMember.updateMany({
              where: { workspaceId, userId: targetId, role: target.role },
              data: { role },
            });
            if (done.count === 0) return false;
            // A viewer never keeps a write seat on a board (resolveBoardRole clamps too; this keeps the rows honest).
            if (role === "viewer")
              await tx.boardMember.updateMany({
                where: { workspaceId, userId: targetId, role: { not: "viewer" } },
                data: { role: "viewer" },
              });
            return true;
          });
        } catch (err) {
          return refusal(c, err);
        }
        if (!changed)
          return c.json(
            problem(
              "conflict",
              "This member was changed by someone else. Reload and try again.",
            ),
            409,
          );
        await audit(db, {
          actorUserId: viewer.id,
          action: "workspace.member.role_changed",
          target: ["workspace", workspaceId],
          meta: { userId: targetId, from: target.role, to: role },
        });
      }
      return c.json({ userId: targetId, role });
    },
  )

  // ---- remove a member -----------------------------------------------------------------------
  .delete(
    "/workspaces/:id/members/:userId",
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId, member, viewer } = c.var;
      const targetId = idOf(c.req.param("userId"));
      if (!targetId) return notFound(c, "member");
      const target = await membership(db, workspaceId, targetId);
      if (!target) return notFound(c, "member");
      if (targetId === viewer.id)
        return c.json(
          problem("use_leave", 'Use "Leave workspace" to remove yourself.'),
          409,
        );
      if (!canManageMember(member.role, target.role))
        return c.json(FORBIDDEN_BODY, 403);
      const removed = await db.$transaction((tx) =>
        removeFromWorkspace(tx, workspaceId, targetId, target.role),
      );
      forgetEntitlements(db, workspaceId);
      if (!removed) return notFound(c, "member");
      await audit(db, {
        actorUserId: viewer.id,
        action: "workspace.member.removed",
        target: ["workspace", workspaceId],
        meta: { userId: targetId },
      });
      return c.json({ removed: true });
    },
  )

  // ---- leave ---------------------------------------------------------------------------------
  .post(
    "/workspaces/:id/leave",
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("viewer"),
    async (c) => {
      const { db, workspaceId, member, viewer } = c.var;
      try {
        await db.$transaction(async (tx) => {
          const left = await removeFromWorkspace(
            tx,
            workspaceId,
            viewer.id!,
            member.role,
          );
          if (!left) throw new Refuse(404, "not_found", "No such workspace.");
          if (member.role === "owner") {
            const owners = await tx.workspaceMember.count({
              where: { workspaceId, role: "owner" },
            });
            if (owners === 0)
              throw new Refuse(
                409,
                "last_owner",
                "You are the only owner. Make someone else an owner or delete the workspace first.",
              );
          }
        });
      } catch (err) {
        forgetEntitlements(db, workspaceId);
        return refusal(c, err);
      }
      forgetEntitlements(db, workspaceId);
      await audit(db, {
        actorUserId: viewer.id,
        action: "workspace.member.left",
        target: ["workspace", workspaceId],
      });
      return c.json({ left: true });
    },
  )

  // ---- join links ----------------------------------------------------------------------------
  .get(
    "/workspaces/:id/join-links",
    beforeQuery,
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId } = c.var;
      const { before } = c.req.valid("query");
      const rows = await db.workspaceJoinLink.findMany({
        where: { workspaceId, ...(before ? { id: { lt: before } } : {}) },
        orderBy: { id: "desc" },
        take: LIST_PAGE + 1,
        select: {
          id: true,
          role: true,
          expiresAt: true,
          maxUses: true,
          uses: true,
          revokedAt: true,
          createdBy: true,
          createdAt: true,
        },
      });
      const now = Date.now();
      const page = rows.slice(0, LIST_PAGE);
      return c.json({
        items: page.map((r) => ({
          id: r.id,
          role: r.role,
          expiresAt: r.expiresAt,
          maxUses: r.maxUses,
          uses: r.uses,
          revoked: r.revokedAt !== null,
          active:
            r.revokedAt === null &&
            r.expiresAt.getTime() > now &&
            r.uses < r.maxUses,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
        })),
        nextBefore: rows.length > LIST_PAGE ? page[page.length - 1]!.id : null,
      });
    },
  )

  .post(
    "/workspaces/:id/join-links",
    linkBody,
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId, member, viewer } = c.var;
      const { role, expiresInDays, maxUses } = c.req.valid("json");
      if (!canGrant(member.role, role)) return c.json(FORBIDDEN_BODY, 403);
      const ent = await getEntitlements(db, workspaceId);
      if (!ent) return notFound(c);
      if (ent.readOnly)
        return c.json(
          problem(
            "workspace_read_only",
            "This workspace is read-only until its plan limits are fixed.",
          ),
          409,
        );
      if (ent.usage.members >= ent.limits.maxMembers)
        return c.json(
          problem(
            "member_limit_reached",
            "This workspace has reached its member limit.",
          ),
          409,
        );
      const token = newToken("lj");
      const tokenHash = await sha256Hex(token);
      // Count and insert under the workspace's invite lock, in one transaction: a burst cannot pass the cap.
      const row = await db.$transaction(async (tx) => {
        await lockInviteCap(tx, workspaceId);
        if (await createdRecently(tx, workspaceId)) return null;
        return tx.workspaceJoinLink.create({
          data: {
            workspaceId,
            tokenHash,
            role,
            expiresAt: expiry(expiresInDays),
            maxUses,
            createdBy: viewer.id!,
          },
          select: { id: true, role: true, expiresAt: true, maxUses: true },
        });
      });
      if (!row)
        return c.json(
          problem("rate_limited", "Too many invites. Try again in an hour."),
          429,
        );
      await audit(db, {
        actorUserId: viewer.id,
        action: "workspace.joinlink.created",
        target: ["workspace", workspaceId],
        meta: { linkId: row.id, role },
      });
      return c.json({ ...row, token }, 201);
    },
  )

  .delete(
    "/workspaces/:id/join-links/:linkId",
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId, viewer, member } = c.var;
      const linkId = idOf(c.req.param("linkId"));
      if (!linkId) return notFound(c, "link");
      const done = await db.workspaceJoinLink.updateMany({
        where: {
          id: linkId,
          workspaceId,
          revokedAt: null,
          ...(await notOwnerMade(db, workspaceId, member.role)),
        },
        data: { revokedAt: new Date() },
      });
      if (done.count === 0) return notFound(c, "link");
      await audit(db, {
        actorUserId: viewer.id,
        action: "workspace.joinlink.revoked",
        target: ["workspace", workspaceId],
        meta: { linkId },
      });
      return c.json({ revoked: true });
    },
  )

  // ---- single-use invites --------------------------------------------------------------------
  .get(
    "/workspaces/:id/invites",
    beforeQuery,
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId } = c.var;
      const { before } = c.req.valid("query");
      const rows = await db.workspaceInvite.findMany({
        // Board invites (guests) belong to their board's Share panel, not to the workspace's invite list.
        where: { workspaceId, boardId: null, ...(before ? { id: { lt: before } } : {}) },
        orderBy: { id: "desc" },
        take: LIST_PAGE + 1,
        select: {
          id: true,
          role: true,
          emailHash: true,
          expiresAt: true,
          usedAt: true,
          createdBy: true,
          createdAt: true,
          emailStatus: true,
          emailSentAt: true,
          emailQueuedAt: true,
        },
      });
      const now = Date.now();
      const page = rows.slice(0, LIST_PAGE);
      return c.json({
        items: page.map((r) => ({
          id: r.id,
          role: r.role,
          // Whether it is tied to an address; the address itself is never stored or shown.
          boundToEmail: r.emailHash !== null,
          // Phase 11: queued | sent | failed | not_configured, or null when no email was requested.
          emailStatus: r.emailStatus,
          emailSentAt: r.emailSentAt,
          // Whether "Resend" applies (failed, mail not set up, or stuck queued): the screen shows the button on it.
          emailResendable: r.emailHash !== null && emailResendable(r, now),
          expiresAt: r.expiresAt,
          used: r.usedAt !== null,
          active: r.usedAt === null && r.expiresAt.getTime() > now,
          createdBy: r.createdBy,
          createdAt: r.createdAt,
        })),
        nextBefore: rows.length > LIST_PAGE ? page[page.length - 1]!.id : null,
      });
    },
  )

  .post(
    "/workspaces/:id/invites",
    inviteBody,
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId, member, viewer } = c.var;
      const { role, expiresInDays, email, sendEmail } = c.req.valid("json");
      if (!canGrant(member.role, role)) return c.json(FORBIDDEN_BODY, 403);
      // The site's own sender must not carry text from an account nobody has proven they own (phishing, spam).
      if (sendEmail && !viewer.emailVerified) return c.json(UNVERIFIED_BODY, 403);
      const ent = await getEntitlements(db, workspaceId);
      if (!ent) return notFound(c);
      if (ent.readOnly)
        return c.json(
          problem(
            "workspace_read_only",
            "This workspace is read-only until its plan limits are fixed.",
          ),
          409,
        );
      if (ent.usage.members >= ent.limits.maxMembers)
        return c.json(
          problem(
            "member_limit_reached",
            "This workspace has reached its member limit.",
          ),
          409,
        );
      const token = newToken("iv");
      const configured = mailConfigured();
      const [tokenHash, emailHash] = await Promise.all([
        sha256Hex(token),
        email ? inviteEmailHash(email) : Promise.resolve(null),
      ]);
      // Every cap is decided under the workspace's invite lock (and, for an email, the address's and the inviter's:
      // DATA-4), in the same transaction as the insert.
      const made = await db.$transaction(async (tx) => {
        await lockInviteCap(tx, workspaceId);
        if (sendEmail) await lockInviteEmail(tx, emailHash, viewer.id!);
        if (await createdRecently(tx, workspaceId)) return "invites" as const;
        if (sendEmail && (await emailLimited(tx, workspaceId, viewer.id!))) return "emails" as const;
        if (sendEmail && email) {
          const cap = await inviteCapFor(tx, email, viewer.id!);
          if (cap) return { cap };
        }
        return tx.workspaceInvite.create({
          data: {
            workspaceId,
            tokenHash,
            emailHash,
            role,
            expiresAt: expiry(expiresInDays),
            createdBy: viewer.id!,
            ...(sendEmail
              ? { emailStatus: "queued", emailQueuedAt: new Date() }
              : {}),
          },
          select: { id: true, role: true, expiresAt: true },
        });
      });
      if (made === "invites")
        return c.json(
          problem("rate_limited", "Too many invites. Try again in an hour."),
          429,
        );
      if (made === "emails")
        return c.json(
          problem(
            "rate_limited",
            "Too many invite emails. Try again in an hour, or share the link yourself.",
          ),
          429,
        );
      if ("cap" in made) return c.json(inviteCapProblem(made.cap), 429);
      const row = made;
      await audit(db, {
        actorUserId: viewer.id,
        action: "workspace.invite.created",
        target: ["workspace", workspaceId],
        meta: { inviteId: row.id, role, bound: email !== null, emailed: sendEmail },
      });
      let emailStatus: string | null = null;
      if (sendEmail && email) {
        emailStatus = configured ? "queued" : "not_configured";
        const item = await sealInviteItem(viewer.id!, row.id, email, token);
        const queued =
          item !== null &&
          (await enqueueInviteEmails(
            c.req.url,
            workspaceId,
            viewer.id!,
            [item],
            `invite-email-${row.id}-0`,
          ));
        if (!queued) {
          emailStatus = "failed";
          await db.workspaceInvite.updateMany({
            where: { id: row.id, workspaceId },
            data: { emailStatus: "failed" },
          });
        }
      }
      // Local test mode: email is not set up, or this is the editor Preview. The inviter sees what would be sent.
      const emailPreview =
        sendEmail && (!configured || config.preview)
          ? await previewFor(c, db, workspaceId, viewer.name, role, row.expiresAt, token)
          : null;
      return c.json(
        {
          ...row,
          boundToEmail: email !== null,
          token,
          emailStatus,
          ...(emailPreview ? { emailPreview: { ...emailPreview, configured } } : {}),
        },
        201,
      );
    },
  )

  .delete(
    "/workspaces/:id/invites/:inviteId",
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId, viewer, member } = c.var;
      const inviteId = idOf(c.req.param("inviteId"));
      if (!inviteId) return notFound(c, "invite");
      const done = await db.workspaceInvite.deleteMany({
        where: {
          id: inviteId,
          workspaceId,
          // A board's invite belongs to its board's Share panel: never reachable here (MAP-6).
          boardId: null,
          usedAt: null,
          ...(await notOwnerMade(db, workspaceId, member.role)),
        },
      });
      if (done.count === 0) return notFound(c, "invite");
      await audit(db, {
        actorUserId: viewer.id,
        action: "workspace.invite.revoked",
        target: ["workspace", workspaceId],
        meta: { inviteId },
      });
      return c.json({ revoked: true });
    },
  )

  // Phase 11: send the invite email again (a failed or not-configured one). The token is stored only as a hash, so
  // a resend ROTATES it (the old link stops working) and the admin types the address again; it is checked against the
  // invite's keyed hash and travels only in the sealed job payload.
  .post(
    "/workspaces/:id/invites/:inviteId/email",
    resendBody,
    withViewer,
    requireAuth,
    withDb,
    requireWorkspaceRole("admin"),
    async (c) => {
      const { db, workspaceId, viewer, member } = c.var;
      const { email } = c.req.valid("json");
      const inviteId = idOf(c.req.param("inviteId"));
      if (!inviteId) return notFound(c, "invite");
      const invite = await db.workspaceInvite.findFirst({
        where: {
          id: inviteId,
          workspaceId,
          boardId: null, // MAP-6: board invites are never resent from the workspace's list
          usedAt: null,
          expiresAt: { gt: new Date() },
          ...(await notOwnerMade(db, workspaceId, member.role)),
        },
        select: { id: true, role: true, emailHash: true, emailStatus: true, emailQueuedAt: true, emailAttempts: true, expiresAt: true, createdBy: true },
      });
      if (!invite) return notFound(c, "invite");
      if (!viewer.emailVerified) return c.json(UNVERIFIED_BODY, 403);
      const matches =
        invite.emailHash !== null &&
        (invite.emailHash === (await inviteEmailHash(email)) ||
          invite.emailHash === (await sha256Hex(email)));
      const resendable = emailResendable(invite);
      // Only the inviter (who knows the address) hears about a mismatch or a not-resendable invite; anyone else
      // gets the same 404 as an unknown invite unless the address matches AND it can be resent, so a guessed
      // address cannot be tested against it (a 409 would otherwise confirm the guess).
      if (invite.createdBy !== viewer.id && (!matches || !resendable)) return notFound(c, "invite");
      if (!matches)
        return invalid(c, {
          email: {
            code: "mismatch",
            message: "That is not the address this invite was made for.",
          },
        });
      if (!resendable)
        return c.json(
          problem("not_resendable", "Only a failed invite email can be sent again."),
          409,
        );
      if (invite.emailAttempts >= EMAIL_ATTEMPTS_MAX)
        return c.json(
          problem("rate_limited", "This invite was already emailed several times. Share its link yourself."),
          429,
        );
      const ent = await getEntitlements(db, workspaceId);
      if (!ent) return notFound(c);
      if (ent.readOnly)
        return c.json(
          problem(
            "workspace_read_only",
            "This workspace is read-only until its plan limits are fixed.",
          ),
          409,
        );
      const token = newToken("iv");
      const tokenHash = await sha256Hex(token);
      const configured = mailConfigured();
      const addrHash = await inviteEmailHash(email);
      // The email caps and the claim of the resend in one transaction, under the workspace's, the address's and the
      // inviter's locks (DATA-4).
      const rotated = await db.$transaction(async (tx) => {
        await lockInviteCap(tx, workspaceId);
        await lockInviteEmail(tx, addrHash, viewer.id!);
        if (await emailLimited(tx, workspaceId, viewer.id!)) return null;
        const cap = await inviteCapFor(tx, email, viewer.id!);
        if (cap) return { cap };
        return tx.workspaceInvite.updateMany({
          where: {
            id: invite.id,
            workspaceId,
            boardId: null,
            usedAt: null,
            ...resendableWhere(),
          },
          data: {
            tokenHash,
            emailStatus: "queued",
            emailQueuedAt: new Date(),
          },
        });
      });
      if (!rotated)
        return c.json(
          problem(
            "rate_limited",
            "Too many invite emails. Try again in an hour, or share the link yourself.",
          ),
          429,
        );
      if ("cap" in rotated) return c.json(inviteCapProblem(rotated.cap), 429);
      if (rotated.count === 0)
        return c.json(
          problem("not_resendable", "Only a failed invite email can be sent again."),
          409,
        );
      await audit(db, {
        actorUserId: viewer.id,
        action: "workspace.invite.email_resent",
        target: ["workspace", workspaceId],
        meta: { inviteId: invite.id },
      });
      let emailStatus = configured ? "queued" : "not_configured";
      const item = await sealInviteItem(viewer.id!, invite.id, email, token);
      const queued =
        item !== null &&
        (await enqueueInviteEmails(
          c.req.url,
          workspaceId,
          viewer.id!,
          [item],
          // Unique per resend: every resend rotates the token. A counter is not (the job does not count a run that
          // found mail not configured or the inviter's role gone), and the platform drops a key it saw in 24 h,
          // which left the invite 'queued' for good.
          `invite-email-${invite.id}-${tokenHash.slice(0, 16)}`,
        ));
      if (!queued) {
        emailStatus = "failed";
        await db.workspaceInvite.updateMany({
          where: { id: invite.id, workspaceId },
          data: { emailStatus: "failed" },
        });
      }
      const emailPreview =
        !configured || config.preview
          ? await previewFor(c, db, workspaceId, viewer.name, invite.role, invite.expiresAt, token)
          : null;
      return c.json({
        id: invite.id,
        emailStatus,
        // The old link no longer works: the new one is shown to the admin who asked.
        token,
        ...(emailPreview ? { emailPreview: { ...emailPreview, configured } } : {}),
      });
    },
  )

  // ---- accept --------------------------------------------------------------------------------
  .post(
    "/invites/accept",
    acceptBody,
    withViewer,
    requireAuth,
    withDb,
    async (c) => {
      const { db, viewer } = c.var;
      const { token } = c.req.valid("json");
      const kind = tokenKind(token)!;
      const tokenHash = await sha256Hex(token);
      // Guessing tokens (SPEC §7): at most TOKEN_TRY_MAX misses per person in 10 minutes, counted on our own rows under a
      // lock, the attempt reserved BEFORE the token is checked, so a parallel burst cannot pass it (MAP-12 / API-3).
      const reserved = await reserveTokenTry(db, viewer.id!);
      if (reserved === null) {
        c.header("Retry-After", "60");
        return c.json(
          problem(
            "rate_limited",
            "Too many invalid invite links. Wait a few minutes and try again.",
          ),
          429,
        );
      }
      let missed = false;
      const invalidInvite = () => {
        missed = true;
        return c.json(problem("invalid_invite", INVALID_INVITE), 404);
      };
      const run = async () => {
        const seated = (res: SeatResult) =>
          res.ok
            ? c.json(
                { workspaceId: res.workspaceId, boardId: res.boardId, role: res.role, guest: res.guest, alreadyMember: res.alreadyMember },
                res.alreadyMember ? 200 : 201,
              )
            : res.status === 404
              ? invalidInvite()
              : c.json(problem(res.code, res.message), res.status);

        // A board's invite link (`bl_`): a seat on that board only (a guest when not a workspace member).
        if (kind === "board") {
          const link = await boardForLink(db, tokenHash);
          if (!link) return invalidInvite();
          return seated(await acceptSeat(db, { ...link, userId: viewer.id!, via: "link", madeAt: null }, async () => true));
        }

        // 1. The link or invite, only if usable right now. One generic answer for every reason it is not.
        const now = new Date();
        let workspaceId: number;
        let role: WorkspaceRole;
        let rowId: number;
        let maxUses = 0;
        let createdAt: Date;
        let createdBy: number | null = null;
        if (kind === "join") {
          const link = await db.workspaceJoinLink.findUnique({
            where: { tokenHash },
            select: {
              id: true,
              workspaceId: true,
              role: true,
              expiresAt: true,
              maxUses: true,
              uses: true,
              revokedAt: true,
              createdAt: true,
              createdBy: true,
            },
          });
          if (
            !link ||
            link.revokedAt ||
            link.expiresAt <= now ||
            link.uses >= link.maxUses ||
            !isWorkspaceRole(link.role) ||
            link.role === "owner"
          )
            return invalidInvite();
          createdBy = link.createdBy;
          ({
            workspaceId,
            role,
            id: rowId,
            maxUses,
            createdAt,
          } = {
            workspaceId: link.workspaceId,
            role: link.role,
            id: link.id,
            maxUses: link.maxUses,
            createdAt: link.createdAt,
          });
        } else {
          const invite = await db.workspaceInvite.findUnique({
            where: { tokenHash },
            select: {
              id: true,
              workspaceId: true,
              role: true,
              emailHash: true,
              expiresAt: true,
              usedAt: true,
              createdAt: true,
              createdBy: true,
              boardId: true,
              boardRole: true,
            },
          });
          const boardInvite = invite?.boardId != null;
          if (
            !invite ||
            invite.usedAt ||
            invite.expiresAt <= now ||
            !(boardInvite ? invite.role === "guest" : isWorkspaceRole(invite.role)) ||
            invite.role === "owner"
          )
            return invalidInvite();
          if (invite.emailHash) {
            const address =
              viewer.email && viewer.emailVerified
                ? normalizeEmail(viewer.email)
                : null;
            // New invites carry the keyed hash; invites made before it (they expire within 30 days) the plain SHA-256.
            const ok =
              address !== null &&
              ((await inviteEmailHash(address)) === invite.emailHash ||
                (await sha256Hex(address)) === invite.emailHash);
            if (!ok) return invalidInvite();
          }
          // A board invite (Share by email): a seat on that board, a guest when not a workspace member. It works only
          // while its inviter may still add people to that board, and is used once.
          if (invite.boardId !== null) {
            const boardRole = invite.boardRole === "admin" || invite.boardRole === "viewer" ? invite.boardRole : "member";
            if (!invite.createdBy || !(await inviterMayInviteToBoard(db, invite.boardId, invite.createdBy))) return invalidInvite();
            const inviteId = invite.id;
            const inviteWs = invite.workspaceId;
            return seated(
              await acceptSeat(
                db,
                { boardId: invite.boardId, workspaceId: inviteWs, userId: viewer.id!, role: boardRole, via: "invite", madeAt: invite.createdAt },
                async (tx) =>
                  (await tx.workspaceInvite.updateMany({
                    where: { id: inviteId, workspaceId: inviteWs, usedAt: null, expiresAt: { gt: now } },
                    data: { usedAt: now },
                  })).count > 0,
              ),
            );
          }
          createdBy = invite.createdBy;
          ({
            workspaceId,
            role,
            id: rowId,
            createdAt,
          } = {
            workspaceId: invite.workspaceId,
            role: invite.role as WorkspaceRole,
            id: invite.id,
            createdAt: invite.createdAt,
          });
        }

        // The reads below don't depend on each other: one round trip, then the checks in the same order as before.
        const [live, maker, existing, removal, ent] = await Promise.all([
          db.workspace.findFirst({
            where: { id: workspaceId, archivedAt: null },
            select: { id: true },
          }),
          createdBy ? membership(db, workspaceId, createdBy) : Promise.resolve(null),
          membership(db, workspaceId, viewer.id!),
          db.workspaceRemoval.findUnique({
            where: { workspaceId_userId: { workspaceId, userId: viewer.id! } },
            select: { removedAt: true },
          }),
          getEntitlements(db, workspaceId),
        ]);

        // An archived workspace is closed to everyone: the same generic answer as any other dead link.
        if (!live) return invalidInvite();

        // 1b. A link or invite works only while its maker may still invite people here (an admin or the owner) NOW,
        // whatever role it grants: one made by someone since demoted or removed is dead. Otherwise a removed admin
        // could keep letting people in (themselves too, under a second address) with a link they kept.
        if (!maker || maker.rank < ROLE_RANK.admin) return invalidInvite();

        // 2. Already in: nothing is consumed, nobody is demoted or promoted by a link.
        if (existing)
          return c.json({
            workspaceId,
            role: existing.role,
            alreadyMember: true,
          });

        // 2b. Removed (or left) after this link or invite was made: it cannot bring them back. The same generic answer;
        // a link made after the removal (a deliberate re-invite) works.
        if (removal && removal.removedAt > createdAt) return invalidInvite();

        // 3. Plan rules.
        if (!ent) return invalidInvite();
        if (ent.readOnly)
          return c.json(
            problem(
              "workspace_read_only",
              "This workspace is read-only until its plan limits are fixed.",
            ),
            409,
          );
        const maxMembers = ent.limits.maxMembers;

        // 4. One transaction: consume the link, take a seat (conditional), add the member.
        try {
          await db.$transaction(async (tx) => {
            const used =
              kind === "join"
                ? await tx.workspaceJoinLink.updateMany({
                    where: {
                      id: rowId,
                      workspaceId,
                      revokedAt: null,
                      expiresAt: { gt: now },
                      uses: { lt: maxUses },
                    },
                    data: { uses: { increment: 1 } },
                  })
                : await tx.workspaceInvite.updateMany({
                    where: {
                      id: rowId,
                      workspaceId,
                      usedAt: null,
                      expiresAt: { gt: now },
                    },
                    data: { usedAt: now },
                  });
            if (used.count === 0)
              throw new Refuse(404, "invalid_invite", INVALID_INVITE);
            const seat = await tx.workspace.updateMany({
              where: {
                id: workspaceId,
                archivedAt: null,
                memberCount: { lt: maxMembers },
              },
              data: { memberCount: { increment: 1 } },
            });
            if (seat.count === 0) {
              // Archived between the check and here, or full: re-read to tell which.
              const gone = await tx.workspace.findFirst({
                where: { id: workspaceId, archivedAt: null },
                select: { id: true },
              });
              if (!gone) throw new Refuse(404, "invalid_invite", INVALID_INVITE);
            }
            if (seat.count === 0)
              throw new Refuse(
                409,
                "member_limit_reached",
                "This workspace has reached its member limit. Ask an admin to upgrade the plan.",
              );
            await tx.workspaceMember.create({
              data: { workspaceId, userId: viewer.id!, role },
              select: { userId: true },
            });
            // Back in: the marker has done its job.
            await tx.workspaceRemoval.deleteMany({
              where: { workspaceId, userId: viewer.id! },
            });
          });
        } catch (err) {
          forgetEntitlements(db, workspaceId);
          // Two clicks at once: the second finds the first's membership.
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === "P2002"
          ) {
            return c.json({ workspaceId, role, alreadyMember: true });
          }
          return refusal(c, err);
        }
        forgetEntitlements(db, workspaceId);
        await audit(db, {
          actorUserId: viewer.id,
          action: "workspace.member.joined",
          target: ["workspace", workspaceId],
          meta: { via: kind, role },
        });
        return c.json({ workspaceId, role, alreadyMember: false }, 201);
      };
      try {
        return await run();
      } finally {
        // Not a miss (joined, already a member, a full or read-only workspace, an error): the attempt does not count.
        if (!missed) await releaseTokenTry(db, viewer.id!, reserved).catch(() => undefined);
      }
    },
  );
