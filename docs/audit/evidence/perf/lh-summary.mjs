// Summarises the Lighthouse JSON reports in ./lighthouse into a table (stdout) and lighthouse-summary.json.
import {readdirSync, readFileSync, writeFileSync} from 'node:fs';
const dir = new URL('./lighthouse/', import.meta.url);
const rows = [];
for (const f of readdirSync(dir).filter(f => f.endsWith('.json')).sort()) {
  const r = JSON.parse(readFileSync(new URL(f, dir)));
  const a = r.audits, c = r.categories;
  const s = k => (c[k] ? Math.round(c[k].score * 100) : null);
  const bytes = a['total-byte-weight']?.numericValue;
  const items = a['network-requests']?.details?.items ?? [];
  const byType = {};
  for (const i of items) byType[i.resourceType] = (byType[i.resourceType] || 0) + (i.transferSize || 0);
  rows.push({
    page: f.replace('.json', ''), finalUrl: r.finalDisplayedUrl?.replace(/\/b\/[^/]+\//, '/b/<token>/'),
    perf: s('performance'), a11y: s('accessibility'), bp: s('best-practices'), seo: s('seo'),
    FCP: Math.round(a['first-contentful-paint'].numericValue), LCP: Math.round(a['largest-contentful-paint'].numericValue),
    TBT: Math.round(a['total-blocking-time'].numericValue), CLS: +a['cumulative-layout-shift'].numericValue.toFixed(3),
    SI: Math.round(a['speed-index'].numericValue), TTFB: Math.round(a['server-response-time']?.numericValue ?? 0),
    requests: items.length, transferKB: Math.round((bytes || 0) / 1024), jsKB: Math.round((byType.Script || 0) / 1024), cssKB: Math.round((byType.Stylesheet || 0) / 1024), fontKB: Math.round((byType.Font || 0) / 1024),
    renderBlocking: (a['render-blocking-resources']?.details?.items ?? []).map(i => i.url.replace(/^https?:\/\/[^/]+/, '')),
    failing: Object.values(a).filter(x => x.score !== null && x.score < 0.9 && x.scoreDisplayMode !== 'informative' && x.scoreDisplayMode !== 'notApplicable' && x.scoreDisplayMode !== 'manual').map(x => x.id),
    console: (a['errors-in-console']?.details?.items ?? []).map(i => (i.description || '').slice(0, 140)),
  });
}
writeFileSync(new URL('./lighthouse-summary.json', import.meta.url), JSON.stringify(rows, null, 1));
for (const r of rows) console.log([r.page, r.perf, r.a11y, r.bp, r.seo, 'FCP', r.FCP, 'LCP', r.LCP, 'TBT', r.TBT, 'CLS', r.CLS, 'TTFB', r.TTFB, 'req', r.requests, 'KB', r.transferKB, 'js', r.jsKB, 'css', r.cssKB, 'font', r.fontKB].join(' '), '\n   fail:', r.failing.join(','), '\n   rb:', r.renderBlocking.join(' '), r.console.length ? '\n   console: ' + r.console.join(' | ') : '');
