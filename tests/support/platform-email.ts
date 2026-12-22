import type {EmailMessage, EmailProblem, EmailResult, SendEmailInput} from '../../src/platform/email';
import type {Send} from '../../src/server/mail/deliver';

type Answer = EmailResult<{messages: EmailMessage[]}>;

/** The platform's "accepted" answer (a test one, as in the Preview). */
export const accepted = (): Answer => ({ok: true, test: true, messages: []});

/** A platform refusal with this problem. */
export const refused = (problem: EmailProblem): Answer => ({ok: false, problem, code: `E_TEST_${problem}`, status: 0, message: 'test refusal'});

/** A stand-in for `sendEmail()`: records every call and answers with `answer` (accepted by default). */
export function fakeSend(answer: (input: SendEmailInput, call: number) => Answer = accepted): {send: Send; sent: SendEmailInput[]} {
  const sent: SendEmailInput[] = [];
  const send = (async (_url: string | URL, input: SendEmailInput) => {
    sent.push(input);
    return answer(input, sent.length);
  }) as Send;
  return {send, sent};
}
