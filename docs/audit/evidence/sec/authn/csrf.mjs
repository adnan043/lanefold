// CSRF: a signed-in write with (a) no token, (b) wrong token, (c) a cross-site Origin, (d) Sec-Fetch-Site: cross-site,
// (e) no Origin + valid token, (f) text/plain body; /checkout (formCsrf) as a cross-site form, a same-origin form without token,
// and a form with no Origin / no fetch metadata (an old browser).
import {Client, BASE_URL} from '/tmp/claude-1000/-home-appifylab-adnan-projects-lanefold/839836db-6aaa-4238-99a3-30cedbfeb286/scratchpad/tools/client.mjs';
const c = await new Client().signIn('sec2-a@audit.example.com');
const tok = c.jar.get('site_csrf');
const send = async (label, headers, body = JSON.stringify({name: 'csrf-probe'}), path = '/site-api/auth/me', method = 'PATCH') => {
  const r = await fetch(BASE_URL + path, {method, headers: {Cookie: c.cookieHeader(), ...headers}, body, redirect: 'manual'});
  console.log(label.padEnd(62), r.status, (await r.text()).slice(0, 90));
};
await send('baseline: Origin same + token + JSON', {Origin: BASE_URL, 'x-csrf-token': tok, 'content-type': 'application/json'});
await send('no token', {Origin: BASE_URL, 'content-type': 'application/json'});
await send('wrong token', {Origin: BASE_URL, 'x-csrf-token': 'x' + tok.slice(1), 'content-type': 'application/json'});
await send('cross-site Origin + token', {Origin: 'https://evil.example', 'x-csrf-token': tok, 'content-type': 'application/json'});
await send('Sec-Fetch-Site: cross-site + token', {'sec-fetch-site': 'cross-site', 'x-csrf-token': tok, 'content-type': 'application/json'});
await send('Sec-Fetch-Site: same-site (sibling subdomain) + token', {'sec-fetch-site': 'same-site', 'x-csrf-token': tok, 'content-type': 'application/json'});
await send('Origin: null + token', {Origin: 'null', 'x-csrf-token': tok, 'content-type': 'application/json'});
await send('no Origin, token', {'x-csrf-token': tok, 'content-type': 'application/json'});
await send('text/plain cross-site form-ish (no token)', {Origin: 'https://evil.example', 'content-type': 'text/plain'});
await send('text/plain, no Origin, no token (old browser form)', {'content-type': 'text/plain'});
await send('logout-all, no token, no Origin', {}, '', '/site-api/auth/logout-all', 'POST');
await send('workspace create, form-urlencoded, no token', {'content-type': 'application/x-www-form-urlencoded'}, 'name=x', '/site-api/workspaces', 'POST');
// checkout (formCsrf)
const form = 'price=sec2_price&quantity=1';
await send('checkout: cross-site form (Origin evil)', {Origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'application/x-www-form-urlencoded'}, form, '/site-api/checkout', 'POST');
await send('checkout: form, no Origin, no fetch metadata, no token', {'content-type': 'application/x-www-form-urlencoded'}, form, '/site-api/checkout', 'POST');
await send('checkout: form, Sec-Fetch-Site same-origin, no token', {Origin: BASE_URL, 'sec-fetch-site': 'same-origin', 'content-type': 'application/x-www-form-urlencoded'}, form, '/site-api/checkout', 'POST');
await send('checkout: JSON, same Origin, no token', {Origin: BASE_URL, 'content-type': 'application/json'}, JSON.stringify({price: 'sec2_price'}), '/site-api/checkout', 'POST');
await send('checkout: cancel, no token', {Origin: BASE_URL, 'content-type': 'application/json'}, '{}', '/site-api/checkout/cs_x/cancel', 'POST');
