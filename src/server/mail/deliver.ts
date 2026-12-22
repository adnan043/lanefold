import type {PrismaClient} from '../../generated/prisma/client';
import {config} from '../../platform/config';
import {type EmailProblem, sendEmail} from '../../platform/email';

/**
 * Every email the app sends itself goes through the platform's `sendEmail()` (docs/agent/email.md,
 * docs/product/features/platform-email.md): from the owner's own domain, no key to add, bounces and complaints handled
 * by the platform. This file is the one place our jobs call it from, and the one place a platform answer becomes what
 * a job does next.
 *
 * Never an address in `tags`, `metadata`, a log line or the key: keys are built from our own ids by each job.
 */

/** One email from one of our jobs. Always transactional: every email the app sends is one the person switched on or caused. */
export interface Mail {
  to: string;
  subject: string;
  text: string;
  html: string;
  /** From our own ids (`notif-<user>-<last id>`): a retry builds the same key and sends nothing new. */
  idempotencyKey: string;
  /** One short label, for the owner's Plugins → Email view. */
  tag: string;
}

/**
 * What a job does next:
 *   sent     accepted (or a test answer in the Preview and local development)
 *   retry    busy or not answering: try again later with the SAME key
 *   stop     today's limit, or email cannot go for anyone until the owner acts: send nothing more this run, keep
 *            what is unsent for a later run (no retry storm)
 *   skip     this one person cannot be emailed (a trial recipient): settle it, go on with the others
 *   failed   the email itself was refused (a bug or bad data): settle it, never retry as it is
 */
export type Outcome = 'sent' | 'retry' | 'stop' | 'skip' | 'failed';

/** The problems the owner can fix, shown on the /dashboard overview (`app_settings.email_problem`). */
export const OWNER_PROBLEMS = ['not_set_up', 'no_emails', 'domain_not_verified', 'paused', 'trial_recipient'] as const;
export type OwnerProblem = (typeof OWNER_PROBLEMS)[number];

export interface Delivery {
  outcome: Outcome;
  /** Set when the owner must act; saved for the overview notice. */
  ownerProblem?: OwnerProblem;
  /** The platform's problem, for a log line (never the address). */
  problem?: EmailProblem;
}

/** Pure: what a job does with the platform's answer. */
export function outcomeOf(problem: EmailProblem): Delivery {
  switch (problem) {
    case 'try_later':
      return {outcome: 'retry', problem};
    case 'daily_limit':
      return {outcome: 'stop', problem};
    case 'trial_recipient':
      return {outcome: 'skip', ownerProblem: 'trial_recipient', problem};
    case 'not_set_up':
    case 'no_emails':
    case 'domain_not_verified':
    case 'paused':
      return {outcome: 'stop', ownerProblem: problem, problem};
    // marketing_* cannot happen (every email is transactional); invalid, conflict, not_found: a bug or bad data.
    default:
      return {outcome: 'failed', problem};
  }
}

export type Send = typeof sendEmail;

/** Sends one email. Never throws. `send` is for tests. */
export async function deliver(mail: Mail, send: Send = sendEmail): Promise<Delivery> {
  const origin = config.siteUrl;
  if (!origin) return {outcome: 'stop', ownerProblem: 'not_set_up', problem: 'not_set_up'};
  try {
    const sent = await send(origin, {
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
      stream: 'transactional',
      tags: [mail.tag],
      idempotencyKey: mail.idempotencyKey,
    });
    return sent.ok ? {outcome: 'sent'} : outcomeOf(sent.problem);
  } catch {
    // SiteKeyMissing: a copy with no Site Key outside local development. Nothing will change by retrying.
    return {outcome: 'stop', ownerProblem: 'not_set_up', problem: 'not_set_up'};
  }
}

/**
 * What one job run saw, saved once at its end (`flush`): the owner's notice shows the latest problem the owner can fix,
 * and goes away after a run in which an email went and none hit such a problem. At most ONE statement per run.
 */
export class EmailHealth {
  private problem: OwnerProblem | null = null;
  private sentAny = false;

  see(d: Delivery): void {
    if (d.ownerProblem) this.problem = d.ownerProblem;
    else if (d.outcome === 'sent') this.sentAny = true;
  }

  async flush(db: Pick<PrismaClient, '$executeRaw'>): Promise<void> {
    try {
      if (this.problem) {
        // Only when it changed: the first time it was seen stays the time shown.
        await db.$executeRaw`
          UPDATE app_settings SET email_problem = ${this.problem}, email_problem_at = now(), updated_at = now()
          WHERE id = 1 AND email_problem IS DISTINCT FROM ${this.problem}`;
      } else if (this.sentAny) {
        await db.$executeRaw`
          UPDATE app_settings SET email_problem = NULL, email_problem_at = NULL, updated_at = now()
          WHERE id = 1 AND email_problem IS NOT NULL`;
      }
    } catch (error) {
      // The notice is a convenience: a failed write never fails the job that sent the emails.
      console.warn(`[email] owner notice not saved: ${(error as Error).message}`);
    }
  }
}
