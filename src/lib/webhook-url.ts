/**
 * Which addresses a webhook may be sent to (roadmap item 12, docs/product/features/webhooks.md "Address rules").
 *
 * Checked when an endpoint is saved AND again right before every delivery (an address saved under older rules, or a
 * row changed by hand, is never sent to). The platform already blocks its own internal network for every outgoing
 * request (`403 Egress blocked`); these rules are defence in depth (SSRF, security.md A01): an admin can only point
 * a webhook at an ordinary public `https:` host name.
 *
 *  - `https:` only, the default port only (no `:8443`), no user name or password in the address;
 *  - a host NAME: never an IP address (v4 in any spelling the URL parser accepts, or v6);
 *  - never `localhost`, a single-label name (`intranet`), or a name under `.localhost`, `.local`, `.internal`,
 *    `.localdomain`, `.home.arpa`, `.lan`, `.home`, `.corp`, `.test`, `.onion`, `.invalid` or `.example`;
 *  - never a name that spells an IPv4 address inside it (wildcard DNS such as nip.io: four number labels, or a
 *    dashed `127-0-0-1` label), nor a name under a known wildcard-DNS domain (`nip.io`, `sslip.io`, `xip.io`,
 *    `localtest.me`, `lvh.me`);
 *  - never this site's own host (a webhook must not call back into the app);
 *  - at most 2048 characters, no spaces or control characters.
 *
 * Pure: no I/O, no DNS (a Worker cannot resolve names itself). Where a name points, DNS rebinding included, is the
 * platform's egress block's job.
 */

export const MAX_WEBHOOK_URL = 2048;

export type UrlRefusal = 'required' | 'too_long' | 'invalid' | 'not_https' | 'port' | 'credentials' | 'ip_address' | 'local_host' | 'own_site';
export type UrlCheck = {ok: true; url: string; host: string} | {ok: false; code: UrlRefusal; message: string};

const MESSAGES: Record<UrlRefusal, string> = {
  required: 'Enter the address to send events to.',
  too_long: `Use an address of at most ${MAX_WEBHOOK_URL} characters.`,
  invalid: 'Enter a full address, like https://example.com/hooks/lanefold.',
  not_https: 'The address must start with https://.',
  port: 'Use the standard https port (no :port in the address).',
  credentials: 'Remove the user name or password from the address.',
  ip_address: 'Use a host name, not an IP address.',
  local_host: 'Use a public host name, not a local or internal one.',
  own_site: 'A webhook cannot send events to this app itself.',
};

const LOCAL_SUFFIXES = [
  '.localhost', '.local', '.internal', '.localdomain', '.home.arpa', '.lan', '.home', '.corp', '.test', '.onion', '.invalid', '.example',
] as const;
/** Wildcard-DNS services that answer any address spelled in the name (`10.0.0.1.nip.io`, `127.0.0.1` for lvh.me). */
const WILDCARD_DNS = ['nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me'] as const;
/** Four number labels in a row anywhere in the name (`10.0.0.1.example.com`). */
const EMBEDDED_IPV4 = /(^|\.)\d{1,3}(\.\d{1,3}){3}(\.|$)/;
/** A dashed address inside a label (`127-0-0-1.sslip.io`, `www-10-0-0-1.example.com`). */
const DASHED_IPV4 = /(^|[^\d])\d{1,3}(-\d{1,3}){3}([^\d]|$)/;
// eslint-disable-next-line no-control-regex
const SPACE_OR_CONTROL = /[\s\u0000-\u001f\u007f]/;
/** What the URL parser leaves of any IPv4 spelling (decimal, hex, short forms are all normalised to this). */
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

const refuse = (code: UrlRefusal): UrlCheck => ({ok: false, code, message: MESSAGES[code]});

/** `ownHost`: this site's host name (from `config.siteUrl`), refused as a target; null when unknown. */
export function checkWebhookUrl(raw: unknown, ownHost: string | null = null): UrlCheck {
  if (typeof raw !== 'string') return refuse('required');
  const text = raw.trim();
  if (!text) return refuse('required');
  if (text.length > MAX_WEBHOOK_URL) return refuse('too_long');
  if (SPACE_OR_CONTROL.test(text)) return refuse('invalid');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return refuse('invalid');
  }
  if (url.protocol !== 'https:') return refuse('not_https');
  if (url.username || url.password) return refuse('credentials');
  // `new URL` drops `:443` itself, so any port left is a non-default one.
  if (url.port !== '') return refuse('port');
  const hostname = url.hostname.toLowerCase();
  if (!hostname) return refuse('invalid');
  if (hostname.startsWith('[') || hostname.includes(':')) return refuse('ip_address');
  // One trailing dot is the same host (`localhost.`): judge the name without it.
  const host = hostname.endsWith('.') ? hostname.slice(0, -1) : hostname;
  if (!host || host.endsWith('.')) return refuse('invalid');
  if (IPV4.test(host)) return refuse('ip_address');
  if (host === 'localhost' || !host.includes('.') || LOCAL_SUFFIXES.some(suffix => host.endsWith(suffix))) return refuse('local_host');
  if (WILDCARD_DNS.some(domain => host === domain || host.endsWith(`.${domain}`))) return refuse('ip_address');
  if (EMBEDDED_IPV4.test(host) || host.split('.').some(label => DASHED_IPV4.test(label))) return refuse('ip_address');
  // A last label of digits only is an address the parser could not read as IPv4 (`1.2.3.999`): never a public name.
  if (/^\d+$/.test(host.slice(host.lastIndexOf('.') + 1))) return refuse('ip_address');
  if (ownHost && host === ownHost.toLowerCase().replace(/\.$/, '')) return refuse('own_site');
  const href = url.href;
  if (href.length > MAX_WEBHOOK_URL) return refuse('too_long');
  return {ok: true, url: href, host};
}

/** This site's host name from its address (`config.siteUrl`), or null. */
export function hostOf(siteUrl: string | null | undefined): string | null {
  if (!siteUrl) return null;
  try {
    return new URL(siteUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}
