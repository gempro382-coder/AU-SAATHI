import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRobots, robotsFor } from '../src/crawl/robots.js';
import { parseSitemap } from '../src/crawl/sitemap.js';
import { simhash, parseSim, hamming } from '../src/crawl/simhash.js';
import { extractPage } from '../src/crawl/extract.js';
import { chunkPage } from '../src/crawl/chunk.js';
import { detectLanguage, decompose } from '../src/nlu/understand.js';

test('robots.txt: the most specific group applies', () => {
  const robots = parseRobots('User-agent: *\nDisallow: /private/\nAllow: /private/open\n\nUser-agent: BadBot\nDisallow: /\nSitemap: https://x.test/sitemap.xml');
  const r = robotsFor(robots, 'AUSaathiBot');
  assert.equal(r.allowed('/private/a'), false); assert.equal(r.allowed('/private/open/x'), true); assert.equal(r.allowed('/public'), true);
  assert.equal(robotsFor(robots, 'BadBot').allowed('/public'), false);
});
test('sitemap: urlset and sitemap index are both parsed', () => {
  const a = parseSitemap('<urlset><url><loc>https://x.test/a</loc><lastmod>2026-01-02</lastmod></url><url><loc>https://x.test/b</loc></url></urlset>');
  assert.equal(a.isIndex, false); assert.equal(a.entries.length, 2); assert.equal(a.entries[0].loc, 'https://x.test/a'); assert.equal(a.entries[0].lastmod, '2026-01-02');
  const b = parseSitemap('<sitemapindex><sitemap><loc>https://x.test/s1.xml</loc></sitemap></sitemapindex>');
  assert.equal(b.isIndex, true); assert.deepEqual(b.entries.map((e) => e.loc), ['https://x.test/s1.xml']);
});
test('simhash: near-identical text is close, different text is far', () => {
  const base = 'AU savings account offers monthly interest payout and a debit card with lounge access for customers across India with video banking support';
  const d = (x, y) => hamming(parseSim(simhash(x)), parseSim(simhash(y)));
  assert.ok(d(base, base + ' today') <= 6);
  assert.ok(d(base, 'Home loan eligibility depends on income, age, credit score, property value and the tenure chosen by the applicant at the time of sanction') > 12);
});
test('extraction keeps FAQs and tables, drops navigation and scripts', () => {
  const page = extractPage(`<html><head><title>Fees</title><link rel="canonical" href="https://x.test/fees"></head><body><nav class="header-nav">Login Menu</nav>
    <main><h1>Fees and charges</h1><table><tr><th>Service</th><th>Charge</th></tr><tr><td>Cheque book</td><td>₹100</td></tr></table>
    <div class="faq-item"><h3>Is there an annual fee?</h3><div><p>No, there is no annual fee.</p></div></div><script>track()</script></main><footer class="footer">Copyright</footer></body></html>`, 'https://x.test/fees');
  assert.equal(page.canonical, 'https://x.test/fees');
  assert.ok(/Cheque book/.test(page.text) && /₹100/.test(page.text));
  assert.ok(!/track\(\)|Copyright|Login Menu/.test(page.text));
  const chunks = chunkPage(page.blocks);
  assert.ok(chunks.some((c) => c.kind === 'table' && /Charge: ₹100/.test(c.text)), 'table row keeps its column header');
});
test('language detection', () => {
  assert.equal(detectLanguage('What is the interest rate on fixed deposits?'), 'en');
  assert.equal(detectLanguage('एफडी पर ब्याज दर क्या है?'), 'hi');
  assert.equal(detectLanguage('FD pe interest rate kya hai?'), 'hinglish');
  assert.equal(detectLanguage('mujhe savings account kholna hai'), 'hinglish');
});
test('comparison and two-part questions are split', () => {
  assert.deepEqual(decompose('Compare AU Platinum Savings Account and AU Royale Savings Account').parts, ['AU Platinum Savings Account', 'AU Royale Savings Account']);
  assert.equal(decompose('What are the fees and charges?'), null);
  assert.equal(decompose('What is the savings account interest rate and what is the customer care email?').comparison, false);
});
