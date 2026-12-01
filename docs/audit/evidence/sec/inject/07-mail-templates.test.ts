// SEC (inject slice): every mail template rendered with hostile names (HTML, CRLF header injection, bidi override, javascript: link).
// Run: cp this file to <repo>/tests/ and `npx vitest run tests/07-mail-templates.test.ts` (it imports the app's own modules).
import {expect, test} from 'vitest';
import {renderInviteEmail} from '../src/server/mail/templates';
import {renderAccessApprovedEmail} from '../src/server/mail/access-templates';
import {renderLocalizedNotificationEmail} from '../src/server/mail/notification-templates';
import {sendMail} from '../src/server/mail/send';

const evil = 'Eve"><script>alert(1)</script>\r\nBcc: victim@audit.example.com‮gnp.exe';
const bad = (m: {subject: string; html: string}) => ({
  html: /<script|<x|onerror=/i.test(m.html) || /t"></.test(m.html),
  crlf: /[\r\n]/.test(m.subject),
  bidi: /‮/.test(m.subject + m.html),
});

test('templates escape hostile names and keep subjects to one line', async () => {
  const out: Record<string, unknown> = {};
  for (const locale of ['en', 'ar', 'fa']) {
    out[`invite-ws-${locale}`] = bad(renderInviteEmail({locale, inviterName: evil, workspaceName: evil, role: 'admin', expiresAt: new Date(), link: 'https://x/app/join/t"><x'}));
    out[`invite-board-${locale}`] = bad(renderInviteEmail({locale, inviterName: evil, workspaceName: evil, boardName: evil, role: 'member', expiresAt: new Date(), link: 'https://x/app/join/t'}));
    out[`access-${locale}`] = bad(renderAccessApprovedEmail({locale, approverName: evil, boardName: evil, link: 'https://x/app/b/1'}));
    out[`notification-${locale}`] = bad(renderLocalizedNotificationEmail({mentions: 2, assigned: 1}, 'https://x/app"><script>', locale));
  }
  console.log(JSON.stringify(out, null, 0));
  for (const v of Object.values(out)) expect(v).toEqual({html: false, crlf: false, bidi: false});
  expect(await sendMail({to: 'a@audit.example.com', subject: 'a\r\nBcc: b', text: 'x'}, {apiKey: 'k', from: 'f'})).toEqual({kind: 'failed', status: null});
  expect(await sendMail({to: 'a@audit.example.com,b@audit.example.com', subject: 's', text: 'x'}, {apiKey: 'k', from: 'f'})).toEqual({kind: 'failed', status: null});
});
