// Deployed by Cloudflare Workers Builds from this folder.
// The Crate's "doorbell": a free Cloudflare Worker that lets people sign up from the site.
// It holds a GitHub key the page can't (anyone could copy it from a page), and does two things:
//   POST /signup {user}  checks the Discogs collection is real and public, then opens a "Crate signup: <name>"
//                        issue on the repo; the site's workflow builds that person's crate from it.
//   GET  /basic?user=    returns a quick version of a collection straight from Discogs, shown while the full one builds.
// Settings (Worker > Settings > Variables and Secrets):
//   GITHUB_TOKEN  secret: fine-grained GitHub key, only The-crate, Issues: Read and write
//   DISCOGS_TOKEN secret, optional: a Discogs personal token (faster, fewer refusals)
//   REPO          mirohanna94/The-crate
//   SITE          https://mirohanna94.github.io/The-crate

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/; // never '.' or '..': names become folder names
const MAX_MEMBERS = 25;

function group(g = [], st = []) {
  const s = st.join(' ');
  if (g.includes('Hip Hop')) return 'hip';
  if (g.includes('Reggae')) return 'reg';
  if (g.includes('Stage & Screen')) return 'ost';
  if (g.includes('Non-Music')) return 'comedy';
  if (g.includes('Jazz') || g.includes('Blues')) return 'jazz';
  if (/Easy Listening|Exotica|Lounge|Mood/.test(s)) return 'lounge';
  if (g.includes('Funk / Soul')) return /Instrumental|Afrobeat|Jazz-Funk/.test(s) ? 'groove' : 'soul';
  if (g.includes('Rock')) return /Indie|Alternative|Dream Pop|Shoegaze|Post-Punk|Lo-Fi|Garage Rock|Psychedelic/.test(s) ? 'indie' : 'rock';
  if (g.includes('Electronic')) return 'elec';
  if (g.includes('Pop')) return 'pop';
  if (g.includes('Latin') || g.includes('Folk, World, & Country')) return 'world';
  if (g.includes('Classical')) return 'lounge';
  return 'indie';
}
const clean = s => String(s || '').replace(/\s\(\d+\)$/, '').replace(/\*$/, '');

export default {
  async fetch(req, env, ctx) {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
    if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
    const url = new URL(req.url);
    const out = (o, status = 200, extra = {}) => new Response(JSON.stringify(o), { status, headers: { ...cors, 'Content-Type': 'application/json', ...extra } });
    const DG = { 'User-Agent': 'TheCrate/1.0 +' + env.SITE, ...(env.DISCOGS_TOKEN ? { Authorization: 'Discogs token=' + env.DISCOGS_TOKEN } : {}) };

    if (url.pathname === '/signup' && req.method === 'POST') {
      const { user } = await req.json().catch(() => ({}));
      if (!NAME.test(user || '')) return out({ error: 'That doesn’t look like a Discogs username.' }, 400);
      const f = await fetch(`https://api.discogs.com/users/${encodeURIComponent(user)}/collection/folders/0`, { headers: DG });
      if (f.status === 404) return out({ error: `There’s no Discogs user called ${user}.` }, 404);
      if (f.status === 401 || f.status === 403) return out({ error: 'That collection is private. Make it public in your Discogs privacy settings, then try again.' }, 403);
      // Discogs sometimes turns away requests from Cloudflare's servers. That's not the person's fault: sign them up anyway;
      // GitHub checks the collection again when it builds the crate.
      let count = null;
      if (f.ok) count = (await f.json()).count || 0;
      else console.log('Discogs answered', f.status, (await f.text()).slice(0, 200));
      if (count === 0) return out({ error: 'That collection is empty.' }, 400);
      if (count > 5000) return out({ error: 'That collection is too big for The Crate for now.' }, 400);
      const name = user.toLowerCase(), title = 'Crate signup: ' + name;
      const GH = { Authorization: 'Bearer ' + env.GITHUB_TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'TheCrate', 'Content-Type': 'application/json' };
      const open = await fetch(`https://api.github.com/repos/${env.REPO}/issues?state=open&per_page=100`, { headers: GH }).then(r => r.json()).catch(() => []);
      const members = await fetch(`${env.SITE}/users.json?v=${Date.now()}`).then(r => r.json()).catch(() => []);
      const known = Array.isArray(members) && members.some(m => m.name === name);
      if (!known && Array.isArray(members) && members.length >= MAX_MEMBERS) return out({ error: 'The Crate is full for now. Ask Yousef to make room.' }, 403);
      if (!(Array.isArray(open) && open.some(i => i.title === title)) && !known) {
        const r = await fetch(`https://api.github.com/repos/${env.REPO}/issues`, { method: 'POST', headers: GH, body: JSON.stringify({ title, body: `Signed up on The Crate${count ? `: ${count} records` : ''}.` }) });
        if (!r.ok) { console.log('GitHub answered', r.status, (await r.text()).slice(0, 200)); return out({ error: `Couldn’t start your crate (GitHub said ${r.status}). Try again later.` }, 502); }
      }
      return out({ ok: true, count });
    }

    if (url.pathname === '/basic') {
      const user = url.searchParams.get('user') || '';
      if (!NAME.test(user)) return out({ error: 'Bad username' }, 400);
      const cache = caches.default, key = new Request(`https://crate-cache/basic/${user.toLowerCase()}`);
      const hit = await cache.match(key); if (hit) return new Response(hit.body, { headers: { ...cors, 'Content-Type': 'application/json' } });
      const rows = [];
      for (let page = 1; page <= 30; page++) {
        const r = await fetch(`https://api.discogs.com/users/${encodeURIComponent(user)}/collection/folders/0/releases?per_page=100&page=${page}&sort=added&sort_order=desc`, { headers: DG });
        if (!r.ok) { if (page === 1) { console.log('Discogs answered', r.status); return out({ error: `Couldn’t read that collection (Discogs said ${r.status}).` }, r.status === 404 ? 404 : 502); } break; }
        const d = await r.json();
        for (const it of d.releases || []) {
          const b = it.basic_information || {}, fm = b.formats || [];
          rows.push([b.id, b.title, (b.artists || []).map(a => clean(a.anv || a.name)).join(' / '), String(b.year || ''),
            fm.map(f => `${+f.qty > 1 ? f.qty + ' x ' : ''}${[f.name, ...(f.descriptions || [])].join(', ')}`).join(' + '),
            fm.map(f => f.text).filter(Boolean).join(', '), clean(b.labels?.[0]?.name), b.cover_image || b.thumb || '', b.year || 0,
            group(b.genres, b.styles), (b.styles || [])[0] || (b.genres || [])[0] || '', '', null]);
        }
        if (page >= (d.pagination?.pages || 1)) break;
      }
      const body = JSON.stringify({ rows });
      ctx.waitUntil(cache.put(key, new Response(body, { headers: { 'Cache-Control': 'max-age=3600' } })));
      return out({ rows });
    }
    return out({ error: 'Not found' }, 404);
  },
};
