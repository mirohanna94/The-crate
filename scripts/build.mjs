// Build one person's crate: site/u/<name>/data.js and details.json, plus the shared page (site/index.html).
// CRATE_USER picks whose crate (default: the owner). scripts/build-all.mjs runs this for everyone.
import fs from 'node:fs';
import { songKey, songTitle, norm } from './genius-key.mjs';

const root = new URL('../', import.meta.url).pathname;
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(root + 'data/' + f, 'utf8')); } catch { return d; } };
const OWNER = 'mirohanna94', USER = (process.env.CRATE_USER || OWNER).toLowerCase();
if (!/^[a-z0-9][a-z0-9._-]{0,39}$/.test(USER)) throw new Error('Not a usable username: ' + USER);
const collection = read(USER === OWNER ? 'collection.json' : `users/${USER}/collection.json`, []);
const OUT = root + `site/u/${USER}/`;
const ov = read('overrides.json', {});
const discogs = read('cache/discogs.json', {});
const masters = read('cache/masters.json', {});
const apple = read('cache/apple.json', {});
const places = read('cache/places.json', {});
const spotify = read('cache/spotify.json', {});
const spAlbums = read('cache/spotify-albums.json', {});
const genius = read('cache/genius.json', {});
const spTracks = read('cache/spotify-tracks.json', {});
const gAlbums = read('cache/genius-albums.json', {});
const wiki = read('cache/wiki.json', {}); // release id -> Wikipedia summary and facts // release id -> songs from a Genius album link pasted as a fix // artist|song -> Spotify track id, for records that use the Discogs tracklist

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
// Records whose own Discogs cover should be kept: duplicates and special editions.
const ckey = r => (r.title.replace(/\s*\(.*?\)\s*/g, '') + '|' + r.artist).toLowerCase();
const copies = {}; collection.forEach(r => { const o = { ...r, ...ov.releases?.[r.id] }; copies[ckey(o)] = (copies[ckey(o)] || 0) + 1; });
const ownCover = r => copies[ckey(r)] > 1 || /alt|alternate|variant|edition|cover|signed|picture|anniversary/i.test((r.note || '') + ' ' + r.title);
// One vinyl description per disc, so double and triple LPs can show each disc's colour.
const COLOURWORD = /red|blue|green|yellow|orange|pink|purple|white|black|clear|gold|silver|grey|gray|brown|galaxy|apricot|magenta|teal|cream|bone|smoke|mint|tan/i;
function discNotes(r, b, note) {
  const vin = (b?.formats || []).filter(f => f.name === 'Vinyl');
  let n = vin.reduce((s, f) => s + (+f.qty || 1), 0);
  if (!n) n = (String(r.fmt).match(/(\d+) x Vinyl/) || [0, 1])[1] * 1 || 1;
  n = Math.min(4, Math.max(1, n));
  if (n === 1) return null;
  if (vin.length > 1) { const out = vin.flatMap(f => Array(Math.min(4, +f.qty || 1)).fill(f.text || '')); return out.some(Boolean) ? out.slice(0, 4) : Array(n).fill(note); }
  const t = (vin[0]?.text || note || '').split(',')[0];
  const parts = t.split(/\s*(?:&|\/|\+)\s*/);
  if (parts.length === n && !/marbl|splatter|swirl|w\/|with/i.test(t) && parts.every(x => COLOURWORD.test(x))) return parts;
  return Array(n).fill(note);
}
const rows = collection.map(r => {
  const o = ov.releases?.[r.id] || {}, b = discogs[r.id];
  const pressYear = +(String(r.press).match(/^\d{4}/) || [0])[0];
  const year = o.year || masters[b?.master_id] || b?.year || pressYear || 0;
  const dt = o.tracks === 'discogs', rr = { ...r, ...o }, sa = dt ? null : spAlbums[ov.spotify?.[r.id] || spotify[r.id]];
  const img = o.cover || (ownCover(rr) ? '' : apple[r.id]?.art || sa?.i) || r.thumb || b?.images?.[0]?.uri || '';
  if (!img) missing++;
  return [r.id, o.title || r.title, o.artist || r.artist, r.press, r.fmt, o.note ?? r.note, r.label, img, year,
    o.g || group(b), o.style || b?.styles?.[0] || b?.genres?.[0] || '', dt ? '' : ov.spotify?.[r.id] || spotify[r.id] || '', (o.discs?.length > 1 ? o.discs : discNotes(r, b, o.note ?? r.note)), o.fileAs || '',
    // When it joined the collection: Discogs' Date Added, and the owner's own date if set (2019, 2019-06 or 2019-06-14).
    r.added || '', USER === OWNER ? o.got || '' : ''];
});
const SHORT = { 'United States': 'USA', 'United Kingdom': 'UK' };
const PLACES = { ...Object.fromEntries(Object.entries(ov.releases || {}).filter(([, o]) => o.place).map(([id, o]) => ['#' + id, o.place])), ...Object.fromEntries(Object.entries(places).filter(([, v]) => v).map(([k, v]) => [k, [v[0], SHORT[v[1]] || v[1], ...v.slice(2)]])), ...ov.artists };

// Recording studios: STUDIOS = studio name -> [city, country, lat, lon]; REC = release id -> studio names.
const studios = { ...read('cache/studios.json', {}), ...ov.studios };
const REC = {}, STUDIOS = {}, HAVE = new Set(collection.map(r => String(r.id)));
for (const [id, b] of Object.entries(discogs)) { const ss = (b?.studios || []).filter(n => studios[n]); if (ss.length && HAVE.has(id)) { REC[id] = ss; ss.forEach(n => STUDIOS[n] = studios[n]); } }
// People: everyone credited on 2+ records in this crate (by Discogs id), plus bands and members who link up.
// PEOPLE = { id: [name, [[record id, "Role, Role"], ...], [band ids they're in], [[member id, name], ...]] }
const dgArtists = read('cache/dg-artists.json', {});
const PEOPLE = {};
{
  const rc = r => String(r).replace(/\s*\[[^\]]*\]/g, '').trim();
  // Songs each person worked on: Discogs gives either a track list on the credit ("A1 to A3, B2") or credits on the track itself.
  // No songs = the whole album. p.r: record -> role -> Set of positions ('*' = whole album).
  const P = new Map(), put = (pid, name, rid, role, pos) => { if (!pid || pid === 194) return; if (!P.has(pid)) P.set(pid, { n: name, r: new Map() }); const p = P.get(pid);
    if (!p.r.has(rid)) p.r.set(rid, new Map()); const m = p.r.get(rid);
    String(role).split(',').map(rc).filter(Boolean).forEach(x => { if (!m.has(x)) m.set(x, new Set()); (pos && pos.length ? pos : ['*']).forEach(q => m.get(x).add(q)); }); };
  const expand = (spec, order) => String(spec || '').split(',').flatMap(part => { const m = part.trim().match(/^(\S+)\s+to\s+(\S+)$/i);
    if (m) { const a = order.indexOf(m[1]), b = order.indexOf(m[2]); return a > -1 && b >= a ? order.slice(a, b + 1) : [m[1], m[2]]; } return part.trim() ? [part.trim()] : []; });
  for (const r of collection) {
    const b = discogs[r.id]; if (!b) continue;
    (b.artistIds || []).forEach((aid, i) => put(aid, dgArtists[aid]?.n || b.artists?.[i]?.name || '', r.id, 'Artist'));
    const order = (b.tracklist || []).map(t => t.position);
    (b.extraartists || []).forEach(a => a.id && put(a.id, a.pn || a.name, r.id, a.role, a.tracks ? expand(a.tracks, order) : null));
    (b.tracklist || []).forEach(t => (t.extraartists || []).forEach(a => a.id && put(a.id, a.pn || a.name, r.id, a.role, [t.position])));
  }
  const keep = new Set([...P].filter(([, p]) => p.r.size >= 2).map(([id]) => id));
  // A band and a member both in the crate link each other, even if each is on only one record.
  for (const [bid, a] of Object.entries(dgArtists)) if (P.has(+bid)) for (const [mid] of a.m || []) if (P.has(mid)) { keep.add(+bid); keep.add(mid); }
  for (const id of keep) { const p = P.get(id), a = dgArtists[id];
    PEOPLE[id] = [p.n, [...p.r].map(([rid, roles]) => { const songs = {}; for (const [role, set] of roles) if (!set.has('*')) songs[role] = [...set].join(' ');
      return Object.keys(songs).length ? [rid, [...roles.keys()].join(', '), songs] : [rid, [...roles.keys()].join(', ')]; }), (a?.g || []).map(([g]) => g).filter(g => keep.has(g)), (a?.m || [])]; }
  for (const [id, a] of Object.entries(dgArtists)) for (const [mid] of a.m || []) if (PEOPLE[mid] && keep.has(+id) && !PEOPLE[mid][2].includes(+id)) PEOPLE[mid][2].push(+id);
}
const data = 'var BUILT=' + JSON.stringify(new Date().toISOString()) + ';\nvar RAW=' + JSON.stringify(rows).replace(/\],\[/g, '],\n[') + ';\nvar PLACES=' + JSON.stringify(PLACES) + ';\nvar STUDIOS=' + JSON.stringify(STUDIOS) + ';\nvar REC=' + JSON.stringify(REC) + ';\nvar PEOPLE=' + JSON.stringify(PEOPLE) + ';\n';
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(OUT + 'data.js', data);
// The page itself is the same for everyone; it loads u/<name>/data.js for whoever is signed in.
const html = fs.readFileSync(root + 'src/index.html', 'utf8').replace('__SPOTIFY_CLIENT_ID__', process.env.SPOTIFY_CLIENT_ID || '__SPOTIFY_CLIENT_ID__').replace('__CRATE_WORKER__', (process.env.CRATE_WORKER || '').trim().replace(/\/+$/, '')).replace('__PAGE_BUILT__', new Date().toISOString());
fs.writeFileSync(root + 'site/index.html', html);
fs.writeFileSync(root + 'site/.nojekyll', '');
fs.copyFileSync(root + 'src/regions.json', root + 'site/regions.json');
for (const f of fs.readdirSync(root + 'src/app')) fs.copyFileSync(root + 'src/app/' + f, root + 'site/' + f);

// Tracklists and credits, loaded by the page when a record is opened.
const fmtMs = ms => `${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}`;
const roleClean = r => r.replace(/\s*\[[^\]]*\]/g, '').trim();
const details = {};
for (const row of rows) {
  const id = row[0], b = discogs[id], al = spAlbums[row[11]], d = {};
  if (al?.t?.length) {
    const discs = new Set(al.t.map(t => t[0])).size;
    d.t = al.t.map(t => [discs > 1 ? `${t[0]}-${t[1]}` : String(t[1]), t[2], fmtMs(t[3]), t[4]]);
    // Use the vinyl's side positions (A1, A2, B1…) from Discogs where the tracklists line up.
    const vt = (b?.tracklist || []).filter(t => /^[A-Z]\d*[a-z]?$/i.test(String(t.position).trim()));
    const nn = x => String(x).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/\(.*?\)|\[.*?\]|- .*$/g, '').replace(/[^\p{L}\p{N}]/gu, '');
    if (vt.length) {
      if (vt.length === d.t.length) d.t.forEach((t, k) => { t[0] = vt[k].position.toUpperCase(); });
      else { const used = new Set(); d.t.forEach(t => { const k = vt.findIndex((v, j) => !used.has(j) && nn(v.title) && nn(v.title) === nn(t[1])); if (k > -1) { used.add(k); t[0] = vt[k].position.toUpperCase(); } }); }
    }
  }
  else if (b?.tracklist?.length) d.t = b.tracklist.map(t => [t.position, t.title, t.duration || '', null]);
  // Genius song id per track (5th field): a number, -1 for an instrumental, absent if not found.
  // On compilations each song keeps its own artist (6th field), used for lyrics and shown in the player.
  const latinName = a => { const m = String(a).match(/\(([^)]+)\)$/); return m && /[^\x00-\x7f]/.test(a) ? m[1] : a; };
  const gArtist = latinName(String(row[2]).split(' / ')[0]), various = gArtist === 'Various';
  const tArtists = al?.t?.length ? al.t.map(t => t[5]?.[0]) : (b?.tracklist || []).map(t => t.artists?.[0]);
  if (d.t) d.t.forEach((t, k) => { const ta = various ? tArtists[k] && latinName(tArtists[k]) : gArtist; if (!ta) return;
    const g = genius[songKey(ta, t[1])]; if (g) t[4] = g; if (various) { t[4] = t[4] || 0; t[5] = ta; }
    if (!t[3] && spTracks[songKey(ta, t[1])]) t[3] = spTracks[songKey(ta, t[1])]; });
  if (wiki[id]?.p) { const { none, v, u, ...w } = wiki[id]; d.w = w; }
  // Single songs pinned by hand (overrides trackIds: { A1: Spotify song id }).
  const pin = ov.releases?.[id]?.trackIds; if (d.t && pin) d.t.forEach(t => { if (pin[t[0]]) t[3] = pin[t[0]]; });
  // Discogs tracklist, but a Spotify album was found too: play its songs where the titles match.
  const dtAl = ov.releases?.[id]?.tracks === 'discogs' && spAlbums[ov.spotify?.[id] || spotify[id]];
  if (d.t && dtAl?.t?.length) { const nt = x => norm(songTitle(String(x).replace(/[[(].*?[\])]/g, ''))).replace(/ /g, ''); const used = new Set();
    d.t.forEach(t => { if (t[3]) return; const a = nt(t[1]);
      const k = dtAl.t.findIndex(s => !used.has(s[4]) && nt(s[2]) === a) > -1 ? dtAl.t.findIndex(s => !used.has(s[4]) && nt(s[2]) === a)
        : dtAl.t.findIndex(s => !used.has(s[4]) && (nt(s[2]).startsWith(a) || a.startsWith(nt(s[2]))) && nt(s[2]).length > 3);
      if (k > -1) { used.add(dtAl.t[k][4]); t[3] = dtAl.t[k][4]; t[2] = t[2] || fmtMs(dtAl.t[k][3]); } });
    // Anything still unmatched takes the album song in the same place, if that one is free (titles that differ, like "Had To Get It").
    d.t.forEach((t, i) => { const s = dtAl.t[i]; if (!t[3] && s && !used.has(s[4])) { used.add(s[4]); t[3] = s[4]; t[2] = t[2] || fmtMs(s[3]); } }); }
  // A Genius album pasted as a fix wins: match its songs to ours by title.
  const ga = ov.genius?.[id] && gAlbums[id]?.url === ov.genius[id] ? gAlbums[id].s : null;
  if (d.t && ga) { const nt = x => norm(songTitle(x)).replace(/ /g, ''); const used = new Set();
    d.t.forEach(t => { const k = ga.findIndex((s, j) => !used.has(j) && nt(s[1]) === nt(t[1])) ?? -1;
      const k2 = k > -1 ? k : ga.findIndex((s, j) => !used.has(j) && (nt(s[1]).startsWith(nt(t[1])) || nt(t[1]).startsWith(nt(s[1]))) && nt(s[1]).length > 2);
      if (k2 > -1) { used.add(k2); t[4] = ga[k2][2] ? -1 : ga[k2][0]; } else t[4] = 0; }); }
  const roles = new Map();
  const add = (role, name, where) => { for (const r of String(role).split(',').map(roleClean).filter(Boolean)) { if (!roles.has(r)) roles.set(r, new Map()); const m = roles.get(r); m.set(name, [...new Set([...(m.get(name) || []), ...(where ? [where] : [])])]); } };
  (b?.extraartists || []).forEach(a => add(a.role, a.name, a.tracks || ''));
  (b?.tracklist || []).forEach(t => (t.extraartists || []).forEach(a => add(a.role, a.name, t.position)));
  const pidOf = {}; [...(b?.extraartists || []), ...(b?.tracklist || []).flatMap(t => t.extraartists || [])].forEach(a => { if (a.id && PEOPLE[a.id]) pidOf[a.name] = a.id; });
  if (Object.keys(pidOf).length) d.p = pidOf;
  if (roles.size) d.c = [...roles].map(([role, m]) => [role, [...m].map(([n, w]) => w.filter(Boolean).length ? `${n} (${w.filter(Boolean).join(', ')})` : n)]);
  if (b?.released) d.r = b.released;
  // Cover options for the picker, and whether the chosen one is a sure match.
  const r0 = collection.find(x => x.id === id), cands = [], seen = new Set();
  const add2 = (src, u) => { if (u && !seen.has(u)) { seen.add(u); cands.push([src, u]); } };
  add2('Apple Music', apple[id]?.art || (apple[id]?.url && apple[id]?.n ? '' : ''));
  add2('Spotify', al?.i); add2('Discogs', r0?.thumb); add2('Discogs', b?.images?.[0]?.uri);
  if (cands.length > 1) d.cv = cands;
  const nt = x => String(x || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^\p{L}\p{N}]/gu, '');
  if (cands.length > 1 && !(apple[id]?.art && row[7] === apple[id].art && nt(apple[id].n) === nt(row[1]))) d.u = 1;
  if (d.t || d.c) details[id] = d;
}
fs.writeFileSync(OUT + 'details.json', JSON.stringify(details));
console.log(`Built ${USER}: ${rows.length} records, ${Object.keys(details).length} with tracklists or credits, ${Object.keys(PLACES).length} placed artists, ${missing} without a cover.`);
