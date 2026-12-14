// Sitemap discovery: follows sitemap indexes recursively, handles .gz files,
// and returns every <url> with its lastmod.
import { gunzipSync } from 'node:zlib';

const decode = (s) => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim();

export function parseSitemap(xml) {
  const isIndex = /<sitemapindex[\s>]/i.test(xml);
  const entries = [];
  const re = isIndex ? /<sitemap>([\s\S]*?)<\/sitemap>/gi : /<url>([\s\S]*?)<\/url>/gi;
  let m;
  while ((m = re.exec(xml))) {
    const loc = m[1].match(/<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/i);
    if (!loc) continue;
    const lastmod = m[1].match(/<lastmod>\s*([^<]+?)\s*<\/lastmod>/i);
    entries.push({ loc: decode(loc[1]), lastmod: lastmod ? lastmod[1] : null });
  }
  return { isIndex, entries };
}

export async function discoverSitemaps(startUrls, fetchText, log = () => {}) {
  const seen = new Set(); const urls = new Map(); const queue = [...startUrls]; const files = [];
  while (queue.length && seen.size < 200) {
    const sm = queue.shift();
    if (seen.has(sm)) continue;
    seen.add(sm);
    let xml;
    try {
      let buf = await fetchText(sm, true);
      if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
      xml = Buffer.from(buf).toString('utf8');
    } catch (e) { log('warn', sm, `sitemap fetch failed: ${e.message}`); continue; }
    const { isIndex, entries } = parseSitemap(xml);
    files.push({ url: sm, isIndex, count: entries.length });
    if (isIndex) queue.push(...entries.map((e) => e.loc));
    else for (const e of entries) if (!urls.has(e.loc)) urls.set(e.loc, { url: e.loc, lastmod: e.lastmod, sitemap: sm });
  }
  return { urls: [...urls.values()], files };
}
