import {describe, expect, it} from 'vitest';

import {readSuppressionToken, suppressionHash, suppressionToken} from '../src/server/email-suppression';
import {withOptOut} from '../src/server/jobs/invite-email';

const SECRET = 'unit-test-secret-0123456789-abcdefghijklmnop';

describe('PRIV-3 "don\'t email me again" token', () => {
  it('stands for the address hash, any case or spacing; never holds the address', async () => {
    const t = (await suppressionToken('Zed@Example.test ', SECRET))!;
    expect(t).not.toContain('zed');
    expect(await readSuppressionToken(t, SECRET)).toBe(await suppressionHash('zed@example.test', SECRET));
  });

  it('refuses a forged, swapped or foreign-secret token, and works only with a secret', async () => {
    const t = (await suppressionToken('zed@example.test', SECRET))!;
    const other = (await suppressionToken('amy@example.test', SECRET))!;
    expect(await readSuppressionToken(`${t.slice(0, 65)}${other.slice(65)}`, SECRET)).toBeNull();
    expect(await readSuppressionToken(t, 'another-secret-0123456789-abcdefghijklmnop')).toBeNull();
    expect(await readSuppressionToken(`${t}x`, SECRET)).toBeNull();
    expect(await readSuppressionToken(42, SECRET)).toBeNull();
    expect(await suppressionToken('zed@example.test', null)).toBeNull();
  });

  it('adds the link to the invite email footer (text and HTML, escaped)', () => {
    const mail = withOptOut({subject: 's', text: 'Hi', html: '<!doctype html><html><body><p>Hi</p></body></html>'}, 'en', 'https://site/account/unsubscribe/?t=x"a');
    expect(mail.text).toBe('Hi\nUnsubscribe from these emails: https://site/account/unsubscribe/?t=x"a');
    expect(mail.html).toContain('href="https://site/account/unsubscribe/?t=x&quot;a"');
    expect(mail.html.endsWith('</body></html>')).toBe(true);
    expect(withOptOut({subject: 's', text: 't', html: 'h'}, 'en', null)).toEqual({subject: 's', text: 't', html: 'h'});
  });
});
