// Build site/index.html from src/index.html and the data in data/.
import fs from 'node:fs';

const root = new URL('../', import.meta.url).pathname;
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(root + 'data/' + f, 'utf8')); } catch { return d; } };
const collection = read('collection.json', []);
const ov = read('overrides.json', {});
const discogs = read('cache/discogs.json', {});
const masters = read('cache/masters.json', {});
const apple = read('cache/apple.json', {});
const places = read('cache/places.json', {});
const spotify = read('cache/spotify.json', {});
const spAlbums = read('cache/spotify-albums.json', {});

// Discogs genres and styles -> the page's genre groups
function group(b) {
  const g = b?.genres || [], s = (b?.styles || []).join(' ');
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

let missing = 0;
const rows = collection.map(r => {
  const o = ov.releases?.[r.id] || {}, b = discogs[r.id];
  const pressYear = +(String(r.press).match(/^\d{4}/) || [0])[0];
  const year = o.year || masters[b?.master_id] || b?.year || pressYear || 0;
  const img = o.cover || apple[r.id]?.art || r.thumb || b?.images?.[0]?.uri || '';
  if (!img) missing++;
  return [r.id, o.title || r.title, o.artist || r.artist, r.press, r.fmt, o.note ?? r.note, r.label, img, year,
    o.g || group(b), o.style || b?.styles?.[0] || b?.genres?.[0] || '', ov.spotify?.[r.id] || spotify[r.id] || ''];
});
const SHORT = { 'United States': 'USA', 'United Kingdom': 'UK' };
const PLACES = { ...Object.fromEntries(Object.entries(places).filter(([, v]) => v).map(([k, v]) => [k, [v[0], SHORT[v[1]] || v[1], ...v.slice(2)]])), ...ov.artists };

const data = 'const RAW=' + JSON.stringify(rows).replace(/\],\[/g, '],\n[') + ';\nconst PLACES=' + JSON.stringify(PLACES) + ';';
const html = fs.readFileSync(root + 'src/index.html', 'utf8').replace('/*__DATA__*/', () => data).replace('__SPOTIFY_CLIENT_ID__', process.env.SPOTIFY_CLIENT_ID || '__SPOTIFY_CLIENT_ID__');
fs.mkdirSync(root + 'site', { recursive: true });
fs.writeFileSync(root + 'site/index.html', html);
fs.writeFileSync(root + 'site/.nojekyll', '');
fs.copyFileSync(root + 'src/regions.json', root + 'site/regions.json');

// Tracklists and credits, loaded by the page when a record is opened.
const fmtMs = ms => `${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}`;
const roleClean = r => r.replace(/\s*\[[^\]]*\]/g, '').trim();
const details = {};
for (const row of rows) {
  const id = row[0], b = discogs[id], al = spAlbums[row[11]], d = {};
  if (al?.t?.length) { const discs = new Set(al.t.map(t => t[0])).size; d.t = al.t.map(t => [discs > 1 ? `${t[0]}-${t[1]}` : String(t[1]), t[2], fmtMs(t[3]), t[4]]); }
  else if (b?.tracklist?.length) d.t = b.tracklist.map(t => [t.position, t.title, t.duration || '', null]);
  const roles = new Map();
  const add = (role, name, where) => { for (const r of String(role).split(',').map(roleClean).filter(Boolean)) { if (!roles.has(r)) roles.set(r, new Map()); const m = roles.get(r); m.set(name, [...new Set([...(m.get(name) || []), ...(where ? [where] : [])])]); } };
  (b?.extraartists || []).forEach(a => add(a.role, a.name, a.tracks || ''));
  (b?.tracklist || []).forEach(t => (t.extraartists || []).forEach(a => add(a.role, a.name, t.position)));
  if (roles.size) d.c = [...roles].map(([role, m]) => [role, [...m].map(([n, w]) => w.filter(Boolean).length ? `${n} (${w.filter(Boolean).join(', ')})` : n)]);
  if (b?.released) d.r = b.released;
  if (d.t || d.c) details[id] = d;
}
fs.writeFileSync(root + 'site/details.json', JSON.stringify(details));
console.log(`Built site/index.html: ${rows.length} records, ${Object.keys(details).length} with tracklists or credits, ${Object.keys(PLACES).length} placed artists, ${missing} without a cover.`);
