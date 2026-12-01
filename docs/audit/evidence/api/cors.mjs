// CORS / cross-site checks: preflight from a foreign Origin, cross-site writes with a valid session cookie,
// sameOrigin on GET, the /checkout app mounted before csrf, cookie flags. Output: out/cors.json
import {Client, rawReq, saveJson, loadJson, BASE_URL} from './lib.mjs';

const f = loadJson('fixtures.json');
const A = await new Client('A').signIn('api-a@audit.example.com');
const cookie = A.cookieHeader();
const csrf = A.jar.get('site_csrf');
const EVIL = 'https://evil.example';
const out = {};
const h = r => ({status: r.status, acao: r.headers.get('access-control-allow-origin'), acac: r.headers.get('access-control-allow-credentials'), error: r.json?.error});

out.preflight = h(await rawReq('OPTIONS', `/workspaces/${f.A.ws}`, {headers: {Origin: EVIL, 'Access-Control-Request-Method': 'PATCH', 'Access-Control-Request-Headers': 'content-type,x-csrf-token'}}));
out.getForeignOrigin = h(await rawReq('GET', '/workspaces', {headers: {Origin: EVIL, Cookie: cookie}}));
out.getSecFetchCrossSite = h(await rawReq('GET', '/workspaces', {headers: {'Sec-Fetch-Site': 'cross-site', Cookie: cookie}}));
out.writeForeignOriginWithCsrf = h(await rawReq('PATCH', `/workspaces/${f.A.ws}`, {headers: {Origin: EVIL, Cookie: cookie, 'x-csrf-token': csrf, 'Content-Type': 'application/json'}, body: JSON.stringify({name: 'evil'})}));
out.writeNoOriginNoCsrf = h(await rawReq('PATCH', `/workspaces/${f.A.ws}`, {headers: {Cookie: cookie, 'Content-Type': 'application/json'}, body: JSON.stringify({name: 'evil'})}));
out.writeSameOriginNoCsrf = h(await rawReq('PATCH', `/workspaces/${f.A.ws}`, {headers: {Origin: BASE_URL, Cookie: cookie, 'Content-Type': 'application/json'}, body: JSON.stringify({name: 'evil'})}));
out.writeNullOrigin = h(await rawReq('PATCH', `/workspaces/${f.A.ws}`, {headers: {Origin: 'null', Cookie: cookie, 'x-csrf-token': csrf, 'Content-Type': 'application/json'}, body: JSON.stringify({name: 'evil'})}));
out.textPlainSimpleRequestForeign = h(await rawReq('POST', `/cards/${f.A.card}/comments`, {headers: {Origin: EVIL, Cookie: cookie, 'Content-Type': 'text/plain'}, body: JSON.stringify({body: 'csrf'})}));
// /checkout is mounted BEFORE csrf with its own formCsrf.
out.checkoutFormForeign = h(await rawReq('POST', '/checkout', {headers: {Origin: EVIL, Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded'}, body: 'price=audit-price'}));
out.checkoutFormForeignSecFetch = h(await rawReq('POST', '/checkout', {headers: {'Sec-Fetch-Site': 'cross-site', Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded'}, body: 'price=audit-price'}));
out.checkoutJsonNoCsrfSameOrigin = h(await rawReq('POST', '/checkout', {headers: {Origin: BASE_URL, Cookie: cookie, 'Content-Type': 'application/json'}, body: JSON.stringify({price: 'audit-price'})}));
out.checkoutBody20KB = h(await rawReq('POST', '/checkout', {headers: {Origin: BASE_URL, Cookie: cookie, 'x-csrf-token': csrf, 'Content-Type': 'application/json'}, body: JSON.stringify({price: 'x', pad: 'x'.repeat(20000)})}));
out.checkoutMalformed = h(await rawReq('POST', '/checkout', {headers: {Origin: BASE_URL, Cookie: cookie, 'x-csrf-token': csrf, 'Content-Type': 'application/json'}, body: '{"price":'}));
const csrfRes = await rawReq('GET', '/auth/csrf', {});
out.setCookieFlags = csrfRes.headers.getSetCookie().map(s => s.replace(/=[^;]+/, '=<redacted>'));
const login = await new Client('x').req('POST', '/auth/login', {email: 'api-z@audit.example.com', password: 'Audit-Only-2026!x'});
out.loginCookieFlags = login.headers.getSetCookie().map(s => s.replace(/=[^;]+/, '=<redacted>'));
saveJson('cors.json', out);
console.log(JSON.stringify(out, null, 1));
