// robots.txt parser: user-agent groups, Allow / Disallow with * and $,
// longest-match precedence, Crawl-delay and Sitemap discovery.
export function parseRobots(text) {
  const groups = []; const sitemaps = [];
  let cur = null; let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase(); const val = m[2].trim();
    if (key === 'sitemap') { sitemaps.push(val); continue; }
    if (key === 'user-agent') {
      if (!lastWasAgent) { cur = { agents: [], rules: [], delay: null }; groups.push(cur); }
      cur.agents.push(val.toLowerCase()); lastWasAgent = true; continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === 'allow' || key === 'disallow') { if (val || key === 'allow') cur.rules.push({ allow: key === 'allow', path: val }); }
    else if (key === 'crawl-delay' && Number.isFinite(Number(val))) cur.delay = Number(val);
  }
  return { groups, sitemaps };
}

function toRegex(path) {
  const esc = path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + (esc.endsWith('\\$') ? esc.slice(0, -2) + '$' : esc));
}

export function robotsFor(robots, agent) {
  const a = agent.toLowerCase();
  const group = robots.groups.find((g) => g.agents.some((x) => x !== '*' && a.includes(x)))
    || robots.groups.find((g) => g.agents.includes('*')) || { rules: [], delay: null };
  const rules = group.rules.map((r) => ({ ...r, re: toRegex(r.path), len: r.path.length }));
  return {
    delay: group.delay,
    allowed(pathAndQuery) {
      let best = null;
      for (const r of rules) if (r.re.test(pathAndQuery) && (!best || r.len > best.len || (r.len === best.len && r.allow))) best = r;
      return best ? best.allow : true;
    },
  };
}
