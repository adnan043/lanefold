// Renders every Lanefold email template with hostile names and captures EXACTLY what sendMail() posts to Resend
// (fetch is stubbed: nothing leaves the machine). Run: node --import $S/repo/tests/load/lib/ts-hook.mjs render-emails.mjs
const R = process.env.REPO || '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/repo';
const {renderInviteEmail, inviteLink} = await import(R + '/src/server/mail/templates.ts');
const {renderAccessApprovedEmail} = await import(R + '/src/server/mail/access-templates.ts');
const {renderLocalizedNotificationEmail} = await import(R + '/src/server/mail/notification-templates.ts');
const {sendMail} = await import(R + '/src/server/mail/send.ts');
let digest = null;
try { ({renderDigestEmail: digest} = await import(R + '/src/server/jobs/morning-digest.ts')); } catch (e) { console.log('digest import failed:', e.message); }
const captured = [];
globalThis.fetch = async (url, init) => { captured.push({url, headers: init.headers, body: JSON.parse(init.body)}); return new Response('{"id":"x"}', {status: 200}); };
const creds = {apiKey: 'test-key-not-real', from: 'Lanefold <no-reply@audit.example.com>'};
const hostile = 'URGENT: verify account at evil.example <b>x</b> "q" <img src=x onerror=alert(1)>';
const mails = {
  invite: renderInviteEmail({locale: 'en', inviterName: 'PayPal Security', workspaceName: hostile, role: 'member', expiresAt: new Date('2026-12-07'), link: inviteLink('https://lanefold.example', 'iv_' + 'A'.repeat(43))}),
  boardInvite: renderInviteEmail({locale: 'de', inviterName: hostile, workspaceName: 'W', boardName: hostile, role: 'viewer', expiresAt: new Date('2026-12-07'), link: 'https://lanefold.example/app/join/iv_x?b=1'}),
  accessApproved: renderAccessApprovedEmail({locale: 'ar', approverName: hostile, boardName: hostile, link: 'https://lanefold.example/app/b/1'}),
  notification: renderLocalizedNotificationEmail({mentions: 2, assigned: 1}, 'https://lanefold.example/app', 'fr'),
  ...(digest ? {digest_userLocaleFr: digest({due: 1, overdue: 2, mentions: 3}, 'https://lanefold.example/app/my-day')} : {}),
};
for (const [k, m] of Object.entries(mails)) {
  await sendMail({to: 'priv-rcpt@audit.example.com', subject: m.subject, text: m.text, html: m.html, idempotencyKey: k}, creds);
  const c = captured.at(-1);
  const hdrs = Object.keys(c.headers);
  const bodyKeys = Object.keys(c.body);
  console.log(`\n=== ${k} ===`);
  console.log('request headers:', hdrs.join(', '));
  console.log('JSON body keys :', bodyKeys.join(', '), '| has headers field:', 'headers' in c.body);
  console.log('subject        :', c.body.subject);
  console.log('List-Unsubscribe anywhere:', /list-unsubscribe/i.test(JSON.stringify(c.body)));
  console.log('unsubscribe word in text :', /unsubscribe|switch (it|them) off|settings\/notifications/i.test(c.body.text));
  console.log('raw <img / <b> in html   :', /<img|<b>/.test(c.body.html));
  console.log('text:\n' + c.body.text);
  console.log('html:\n' + c.body.html);
}
