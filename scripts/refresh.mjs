// Refresh data/collection.json from Discogs and fill in details for any new records.
//
// Where the list of records comes from, in order:
//   1. Discogs API, if a DISCOGS_TOKEN secret is set (reliable)
//   2. The public collection web page (no token needed, but Discogs may block automated visits)
//   3. data/collection.csv, a Discogs collection export you add to the repo
//   4. The list from the last successful run, so the site never breaks
//
// Details are cached in data/cache/*.json, so only new records cost API calls.
// Hand edits in data/overrides.json always win at build time.

import fs from 'node:fs';
import { songKey, songTitle, norm as gnorm } from './genius-key.mjs';

const OWNER = 'mirohanna94', USER = process.env.DISCOGS_USER || OWNER;
// A username becomes a folder name below, so only plain ones are allowed (never '.' or '..').
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/.test(USER)) { console.log('Not a usable username: ' + USER); process.exit(1); }
// The owner's list lives in data/collection.json; everyone else's in data/users/<name>/collection.json.
const COLL = USER.toLowerCase() === OWNER ? 'collection.json' : `users/${USER.toLowerCase()}/collection.json`;
const TOKEN = process.env.DISCOGS_TOKEN || '';
const UA = 'TheCrate/1.0 +https://github.com/mirohanna94/The-crate';
const D = new URL('../data/', import.meta.url).pathname;
fs.mkdirSync(D + 'cache', { recursive: true });
fs.mkdirSync(D + 'users', { recursive: true });
// Caches read here are remembered so they can be saved if the run is stopped for time (see the SIGTERM handler below).
// Every web request gives up after 30 seconds: a service that never answers once hung a whole run for 2 hours.
{ const f0 = globalThis.fetch; globalThis.fetch = (u, o = {}) => f0(u, { ...o, signal: o.signal || AbortSignal.timeout(30000) }); }
const OPEN = {};
const read = (f, d) => { let v; try { v = JSON.parse(fs.readFileSync(D + f, 'utf8')); } catch { v = d; } if (f.startsWith('cache/')) OPEN[f] = v; return v; };
const write = (f, v) => fs.writeFileSync(D + f, f.endsWith('collection.json') ? '[\n' + v.map(x => JSON.stringify(x)).join(',\n') + '\n]\n' : JSON.stringify(v, null, 1) + '\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log(...a);

const last = read(COLL, []);
const overrides = read('overrides.json', { releases: {}, artists: {} });
const discogs = read('cache/discogs.json', {});   // release id -> release details
const masters = read('cache/masters.json', {});   // master id -> original year
const apple = read('cache/apple.json', {});       // release id -> { art, url } or {}
const places = read('cache/places.json', {});     // artist -> [city, country, lat, lon, 0] or null
const spotify = read('cache/spotify.json', {});   // release id -> Spotify album id, or '' if no match
const spAlbums = read('cache/spotify-albums.json', {});
const genius = read('cache/genius.json', {});
const spTracks = read('cache/spotify-tracks.json', {}); // artist|song -> Spotify track id, for records set to use the Discogs tracklist     // artist|song -> Genius song id, -1 if instrumental, 0 if not found // Spotify album id -> { d: date, l: label, t: [[disc, no, name, ms, track id]] }

async function get(url, { json = true, headers = {}, tries = 4 } = {}) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': UA, ...headers } }).catch(e => ({ ok: false, status: 0, e }));
    if (r.ok) return json ? r.json() : r.text();
    if (r.status === 404) return null;
    const wait = r.status === 429 ? 60000 : 4000 * (i + 1);
    log(`  ${r.status || 'network error'} on ${url.split('?')[0]}, retrying in ${wait / 1000}s`);
    await sleep(wait);
  }
  throw new Error('Gave up on ' + url);
}
const dget = path => get('https://api.discogs.com' + path, { headers: TOKEN ? { Authorization: 'Discogs token=' + TOKEN } : {} });
const STUDIO_ON = !!process.env.STUDIOS;
const DISCOGS_GAP = TOKEN ? 1100 : 2600; // 60/min with a token, 25/min without

/* ---------- 1. the list of records ---------- */
const cleanName = s => s.replace(/\s\(\d+\)$/, '').replace(/\*$/, '');
const fmtFormats = fs_ => fs_.map(f => `${+f.qty > 1 ? f.qty + ' x ' : ''}${[f.name, ...(f.descriptions || [])].join(', ')}`).join(' + ');
const fmtNote = fs_ => fs_.map(f => f.text).filter(Boolean).join(', ');
function fromRelease(id, b) {
  return {
    id: +id, title: b.title, artist: (b.artists || []).map(a => cleanName(a.anv || a.name)).join(' / '),
    press: [b.year || '', b.country || ''].filter(Boolean).join(' – '), fmt: fmtFormats(b.formats || []),
    note: fmtNote(b.formats || []), label: cleanName((b.labels || [])[0]?.name || ''), thumb: b.cover_image || b.thumb || '',
  };
}

async function viaApi() {
  if (!TOKEN) return null;
  const out = [];
  for (let page = 1; ; page++) {
    const d = await dget(`/users/${USER}/collection/folders/0/releases?per_page=100&page=${page}&sort=added&sort_order=desc`);
    for (const it of d.releases) out.push({ ...fromRelease(it.id, it.basic_information), added: String(it.date_added || '').slice(0, 10) });
    if (page >= d.pagination.pages) break;
    await sleep(DISCOGS_GAP);
  }
  return out;
}

async function viaPublicPage() {
  const ids = []; let total = null;
  for (let page = 1; page <= 40; page++) {
    const html = await get(`https://www.discogs.com/user/${USER}/collection?page=${page}&limit=250`, { json: false, tries: 1, headers: { Accept: 'text/html', 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15' } }).catch(() => null);
    if (!html) return null;
    total ??= +((html.match(/of\s+([\d,]+)/) || [])[1] || '0').replace(/,/g, '') || null;
    const found = [...html.matchAll(/\/release\/(\d+)-/g)].map(m => +m[1]).filter(id => !ids.includes(id));
    if (!found.length) break;
    ids.push(...found);
    if (total && ids.length >= total) break;
    await sleep(3000);
  }
  // Only trust the page if it clearly listed the whole collection.
  if (!total || ids.length !== total) { log(`  public page gave ${ids.length} of ${total ?? '?'} records, not using it`); return null; }
  return ids.map(id => ({ id }));
}

function viaCsv() {
  if (COLL !== 'collection.json' || !fs.existsSync(D + 'collection.csv')) return null;
  const rows = []; let row = [], cell = '', q = false; const t = fs.readFileSync(D + 'collection.csv', 'utf8');
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && t[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift().map(h => h.trim().toLowerCase()), at = k => head.indexOf(k);
  const list = rows.filter(r => r[at('release_id')]).map(r => ({ id: +r[at('release_id')], added: r[at('date added')] || '' }));
  list.sort((a, b) => b.added.localeCompare(a.added));
  return list.map(({ id, added }) => ({ id, added: added.slice(0, 10) }));
}

let list = null, source = '';
for (const [name, fn] of [['Discogs API', viaApi], ['public collection page', viaPublicPage], ['collection.csv', viaCsv]]) {
  try { list = await fn(); } catch (e) { log(`  ${name} failed: ${e.message}`); }
  if (list && list.length) { source = name; break; }
}
if (!list) { list = last.map(r => ({ id: r.id })); source = 'last saved list (nothing new could be read)'; }
log(`Collection: ${list.length} records from ${source}`);
// The date each record went into the Discogs collection ("Date Added"), kept from the last run when this run's source doesn't give it.
const lastAdded = new Map(last.map(r => [r.id, r.added]));
const slim = () => list.map(({ id, title, artist, press, fmt, note, label, thumb, added }) => ({ id, title, artist, press, fmt, note, label, thumb, added: added || lastAdded.get(id) || '' }));
// Stopped for time (a big new collection can take longer than one run), or stopped by an error nobody caught:
// save everything found so far, so the next run carries on instead of starting over.
let saving = false;
function saveProgress(why, code) {
  if (saving) return; saving = true;
  try {
    for (const [f, v] of Object.entries(OPEN)) write(f, v);
    fs.mkdirSync(D + COLL.replace(/[^/]+$/, ''), { recursive: true });
    if (list.every(r => r.title)) write(COLL, slim());
    log(why);
  } catch (e) { log('Could not save progress: ' + e.message); }
  process.exit(code);
}
process.on('SIGTERM', () => saveProgress('Stopped for time; progress saved, the next run continues.', 0));
process.on('uncaughtException', e => saveProgress(`Stopped by an error (${e.message}); progress saved, the next run retries.`, 1));
process.on('unhandledRejection', e => saveProgress(`Stopped by an error (${e?.message || e}); progress saved, the next run retries.`, 1));

/* ---------- 2. details for each record ---------- */
const prev = new Map(last.map(r => [r.id, r]));
const gone = read('cache/gone.json', {}); // release id -> when Discogs last said it no longer exists
let fresh = 0;
for (const item of list) {
  if (item.title) continue;                       // the API already gave full details
  if (prev.has(item.id)) { Object.assign(item, prev.get(item.id)); continue; }
  if (!discogs[item.id]) {
    log(`  new record ${item.id}: fetching from Discogs`);
    try { discogs[item.id] = await dget('/releases/' + item.id); fresh++; } catch (e) { log(`  ${item.id}: Discogs kept refusing, skipped this run`); }
    await sleep(DISCOGS_GAP);
  }
  const b = discogs[item.id];
  if (b) Object.assign(item, fromRelease(item.id, { ...b, cover_image: b.images?.[0]?.uri || '', thumb: b.thumb }));
}
// Full release details (genres, styles, tracklist, credits) for every record, and the original year.
for (const r of list) {
  // A release Discogs has removed (null) is asked about again only once a month.
  const old = discogs[r.id];
  if (old === null ? !(gone[r.id] && Date.now() - gone[r.id] < 30 * 864e5) : (!old || !old.v2 || (r.artist === 'Various' && !old.v3) || (STUDIO_ON && !old.v4) || !old.v5)) {
    try { const b = await dget('/releases/' + r.id); discogs[r.id] = b && { ...b, v2: 1, v3: 1, v4: 1, v5: 1 }; if (b) delete gone[r.id]; else gone[r.id] = Date.now(); fresh++; }
    catch (e) { log(`  ${r.id}: Discogs kept refusing, skipped this run`); }
    await sleep(DISCOGS_GAP); }
  if (overrides.releases?.[r.id]?.year) continue;
  const m = discogs[r.id]?.master_id;
  if (m && masters[m] === undefined) { try { masters[m] = (await dget('/masters/' + m))?.year || null; fresh++; } catch (e) { log(`  master ${m}: skipped this run`); } await sleep(DISCOGS_GAP); }
}
log(`Discogs: ${fresh} new lookups`);


/* ---------- 2b. band line-ups (Discogs artist pages), for linking bands and members on the People page ---------- */
const dgArtists = read('cache/dg-artists.json', {}); // Discogs artist id -> { n: name, m: [[id, name]] members, g: [[id, name]] groups }
{
  const until = Date.now() + (+process.env.BAND_MINUTES || 8) * 60000;
  const ids = [...new Set(list.flatMap(r => discogs[r.id]?.artistIds || (discogs[r.id]?.artists || []).map(a => a.id)).filter(Boolean))];
  let got = 0;
  for (const aid of ids) {
    if (aid in dgArtists || aid === 194) continue; // 194 = "Various"
    if (Date.now() > until) break;
    let a; try { a = await dget('/artists/' + aid); } catch (e) { continue; }
    if (!a) continue;
    await sleep(DISCOGS_GAP);
    dgArtists[aid] = { n: cleanName(a.name), m: (a.members || []).map(x => [x.id, cleanName(x.name)]), g: (a.groups || []).map(x => [x.id, cleanName(x.name)]) };
    got++;
  }
  if (got) log(`Bands and members: ${got} artists looked up`);
  write('cache/dg-artists.json', dgArtists);
}

/* ---------- 3. artist home towns (MusicBrainz + OpenStreetMap) ---------- */
const primary = r => (overrides.releases?.[r.id]?.artist || r.artist || '').split(' / ')[0];
for (const name of new Set(list.map(primary))) {
  if (!name || name === 'Various' || overrides.artists?.[name] || name in places) continue;
  places[name] = null;
  try {
    const mb = await get(`https://musicbrainz.org/ws/2/artist?fmt=json&limit=1&query=${encodeURIComponent('artist:"' + name + '"')}`);
    const a = mb?.artists?.[0]; await sleep(1100);
    const city = a?.['begin-area']?.name || a?.area?.name;
    if (a && a.score >= 90 && city) {
      const country = a.country ? new Intl.DisplayNames(['en'], { type: 'region' }).of(a.country) : '';
      const geo = await get(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent([city, country].filter(Boolean).join(', '))}`);
      await sleep(1100);
      if (geo?.[0]) places[name] = [city, country || geo[0].display_name.split(', ').pop(), +(+geo[0].lat).toFixed(2), +(+geo[0].lon).toFixed(2), 0];
    }
    log(`  ${name}: ${places[name] ? places[name][0] + ', ' + places[name][1] : 'not found (add it to overrides.json)'}`);
  } catch (e) { log(`  ${name}: lookup failed`); delete places[name]; }
}

/* ---------- 3b. studios the records were recorded at (Discogs "Recorded At"), placed through MusicBrainz ---------- */
// Paused for now: set STUDIOS=1 in the workflow to turn the studio lookups back on.
const studios = read('cache/studios.json', {}); // studio name -> [city, country, lat, lon] or null
const recAt = b => b?.studios || (b?.companies || []).filter(c => /^recorded at$/i.test(c.entity_type_name || '')).map(c => cleanName(c.name));
const studioNames = new Set(Object.values(discogs).flatMap(recAt));
let sLooked = 0;
for (const name of STUDIO_ON ? studioNames : []) {
  if (name in studios || overrides.studios?.[name]) continue;
  studios[name] = null;
  try {
    const mb = await get(`https://musicbrainz.org/ws/2/place/?fmt=json&limit=5&query=${encodeURIComponent('place:"' + name + '"')}`);
    await sleep(1100);
    const p = (mb?.places || []).find(p => p.score >= 90 && p.coordinates?.latitude);
    let lat, lon, city;
    if (p) { lat = +p.coordinates.latitude; lon = +p.coordinates.longitude; city = p.area?.name; }
    else {
      // Not in MusicBrainz: try OpenStreetMap, but only when the place found has the studio's own name.
      const geo = await get(`https://nominatim.openstreetmap.org/search?format=json&limit=3&namedetails=1&q=${encodeURIComponent(name)}`);
      await sleep(1100);
      const g = (geo || []).find(g => gnorm(g.namedetails?.name || g.name || '') === gnorm(name));
      if (g) { lat = +g.lat; lon = +g.lon; }
    }
    if (lat != null) {
      const rev = await get(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=10&accept-language=en&lat=${lat}&lon=${lon}`);
      await sleep(1100);
      const a = rev?.address || {};
      studios[name] = [a.city || a.town || a.village || city || a.county || '', a.country || '', +lat.toFixed(3), +lon.toFixed(3)];
    }
    sLooked++;
    log(`  studio ${name}: ${studios[name] ? studios[name].slice(0, 2).join(', ') : 'not found (add it to overrides.json "studios")'}`);
  } catch (e) { delete studios[name]; }
}
write('cache/studios.json', studios);

/* ---------- 4. sharper covers from Apple ---------- */
const norm = s => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/\(.*?\)|\[.*?\]/g, '').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
// Freshly fetched Discogs data has artist objects where the saved copy has names; accept either.
const latin = a => { if (typeof a !== 'string') a = cleanName(a?.anv || a?.name || ''); const m = a.match(/\(([^)]+)\)$/); return m && /[^\x00-\x7f]/.test(a) ? m[1] : a; };
const qTitle = (t, artist) => t.replace(/\s*\((10 Year|10th|Collector|Red|Soundtrack|Version|Kish).*?\)\s*/gi, ' ').replace(/\s+–\s+.*$/, '').replace(/^LateNightTales:.*/, 'LateNightTales ' + artist).trim();
// Versions that aren't the album itself, unless the record's own title says so.
const VARIANT = /instrumental|remix|remixed|live\b|karaoke|a cappella|acapella|acoustic|demo|reprise|8-bit|lullaby|tribute|made famous|piano version|orchestral|chopped|slowed|sped up|re-?recorded|commentary/i;
const variantPenalty = (name, title) => VARIANT.test(name) && !VARIANT.test(title) ? 4 : 0;
const key = r => (r.title.replace(/\s*\(.*?\)\s*/g, '') + '|' + r.artist).toLowerCase();
const copies = {}; list.forEach(r => { const o = { ...r, ...overrides.releases?.[r.id] }; copies[key(o)] = (copies[key(o)] || 0) + 1; });
let looked = 0;
for (const r0 of list) {
  const r = { ...r0, ...overrides.releases?.[r0.id] };
  if ((apple[r.id]?.url && apple[r.id]?.n) || (apple[r.id]?.searched && apple[r.id]?.v2)) continue;
  // Duplicates and special covers keep their own Discogs image; Apple is still used to find the album on Spotify.
  const ownCover = copies[key(r)] > 1 || /alt|alternate|variant|edition|cover|signed|picture|anniversary/i.test((r.note || '') + ' ' + r.title);
  const artist = r.artist.split(' / ').map(latin).join(' '), T = norm(qTitle(r.title, r.artist)), A = norm(latin(r.artist.split(' / ')[0]));
  const term = (artist === 'Various' ? '' : artist + ' ') + qTitle(r.title, r.artist);
  try {
    const d = await get(`https://itunes.apple.com/search?entity=album&limit=10&country=CA&term=${encodeURIComponent(term)}`);
    let best = null, bs = 0;
    for (const x of d?.results || []) {
      const t = norm(x.collectionName || ''), a = norm(x.artistName || '');
      let s = t === T ? 3 : (t.startsWith(T) || T.startsWith(t)) ? 2 : (t.includes(T) || T.includes(t)) ? 1 : 0;
      if (A && (a.includes(A) || A.includes(a))) s += 2;
      s -= variantPenalty(x.collectionName || '', r.title);
      if (s > bs) { bs = s; best = x; }
    }
    apple[r.id] = best && bs >= 4 ? { ...(ownCover ? {} : { art: best.artworkUrl100.replace('100x100bb', '600x600bb') }), url: best.collectionViewUrl, n: best.collectionName } : { searched: true, v2: 1 };
    looked++;
    if (looked % 25 === 0) write('cache/apple.json', apple); // save progress as we go
  } catch { /* try again next run */ }
  await sleep(3200); // Apple allows about 20 searches a minute
}
log(`Apple: ${looked} new cover lookups`);

/* ---------- 5. the matching Spotify album ---------- */
// With SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET set, search Spotify directly (fast, accurate).
// Without them, fall back to song.link from the Apple match (slow, and often blocked on GitHub's servers).
let linked = 0, left = 0;
const SP_ID = process.env.SPOTIFY_CLIENT_ID, SP_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
if (SP_ID && SP_SECRET) {
  const tok = await fetch('https://accounts.spotify.com/api/token', { method: 'POST', headers: { Authorization: 'Basic ' + Buffer.from(SP_ID + ':' + SP_SECRET).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' }).then(r => r.json()).catch(() => ({}));
  if (!tok.access_token) log('  Spotify sign-in failed: check the SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET secrets');
  else {
    // When Spotify says "slow down" for more than a minute (it can ask for hours), skip Spotify for the rest of
    // this run instead of waiting: the next run carries on. A long wait like this once held a run for 2 hours.
    let spBlocked = false;
    const spWait = async res => { const secs = +res.headers.get('retry-after') || 5;
      if (secs > 60) { if (!spBlocked) log(`  Spotify asked to wait ${Math.round(secs / 60)} min; skipping Spotify until the next run`); spBlocked = true; return false; }
      await sleep(secs * 1000 + 500); return true; };
    const sp = async q => {
      if (spBlocked) return [];
      for (let i = 0; i < 4; i++) {
        const res = await fetch('https://api.spotify.com/v1/search?type=album&limit=10&market=CA&q=' + encodeURIComponent(q), { headers: { Authorization: 'Bearer ' + tok.access_token } });
        if (res.status === 429) { if (await spWait(res)) continue; return []; }
        return res.ok ? (await res.json()).albums?.items || [] : [];
      }
      return [];
    };
    // Names Spotify lists differently from Discogs.
    const ALIASES = { 'mos def': ['yasiin bey'], 'black star': ['yasiin bey', 'mos def', 'talib kweli'], 'mf doom': ['mf doom', 'doom'], 'nu guinea': ['nu genea'], 'k os': ['k os', 'kos'], 'the weeknd': ['the weeknd'], 'ziggy marley and the melody makers': ['ziggy marley', 'ziggy marley the melody makers'] };
    const n2 = s => norm(String(s).replace(/(\w)\.(?=\w)/g, '$1').replace(/&/g, ' and ')).replace(/^the /, '');
    const words = s => new Set(n2(s).split(' ').filter(w => w.length > 1));
    const overlap = (a, b) => { const A = words(a), B = words(b); if (!A.size || !B.size) return 0; let k = 0; A.forEach(w => B.has(w) && k++); return k / Math.min(A.size, B.size); };
    for (const r0 of list) {
      if (r0.id in spotify && spotify[r0.id] !== '' || overrides.spotify?.[r0.id]) continue;
      if (overrides.releases?.[r0.id]?.tracks === 'discogs') { spotify[r0.id] = ''; continue; }
      const r = { ...r0, ...overrides.releases?.[r0.id] };
      const parts = r.artist.split(' / '), various = parts[0] === 'Various';
      const names = new Set(parts.flatMap(p => { const raw = p.replace(/\s*\(([^)]+)\)$/, ''), lat = latin(p); return [n2(lat), n2(raw), ...(ALIASES[n2(lat)] || []).map(n2)]; }).filter(Boolean));
      const title = qTitle(r.title, r.artist).replace(/"/g, ''), rawTitle = title.replace(/\s*\(.*?\)\s*/g, ' ').trim(), T = n2(rawTitle);
      const alt = /[^\x00-\x7f]/.test(rawTitle) ? (r.title.match(/\(([^)]+)\)$/) || [])[1] : null, TA = alt ? n2(alt) : null;
      const tight = t => t.replace(/ /g, '');
      const artistOk = x => various || (x.artists || []).some(y => { const a = n2(y.name); return [...names].some(n => a === n || a.includes(n) || n.includes(a) || tight(a) === tight(n)); });
      const score = x => { const t = n2(x.name), tt = tight(t), TT = tight(T); let s = t === T || tt === TT || (TA && t === TA) ? 3 : (t.startsWith(T) || T.startsWith(t) || tt.startsWith(TT) || TT.startsWith(tt)) ? 2.5 : overlap(t, T) >= .8 ? 2 : (t.includes(T) || T.includes(t)) ? 1 : 0;
        if (artistOk(x)) s += 2; s -= variantPenalty(x.name, r.title); return s; };
      const artistQ = various ? '' : latin(parts[0]).replace(/\./g, '');
      const queries = [various ? `album:"${rawTitle}"` : `album:"${rawTitle}" artist:"${artistQ}"`, `${artistQ} ${rawTitle}`.trim(), ...[...names].filter(n => n !== n2(artistQ)).map(n => `${n} ${rawTitle}`), ...(alt ? [`${artistQ} ${alt}`] : []), rawTitle.replace(/^LateNightTales\b/i, 'Late Night Tales'), rawTitle];
      let best = null, bs = 0;
      for (const q of [...new Set(queries)]) {
        for (const x of await sp(q)) { const s2 = score(x); if (s2 > bs) { bs = s2; best = x; } }
        if (bs >= 5) break;
        await sleep(250);
      }
      spotify[r0.id] = best && bs >= 4 ? best.id : '';
      if (spotify[r0.id]) linked++; else log(`  no Spotify match: ${r.artist} – ${r.title}${best ? ` (closest: ${best.artists?.[0]?.name} – ${best.name})` : ''}`);
      await sleep(250);
    }
    // Tracklists for matched albums, 20 per request.
    const need = [...new Set(Object.values(spotify).filter(id => id && (!spAlbums[id] || !spAlbums[id].n || spAlbums[id].i === undefined || !spAlbums[id].a)))];
    let got = 0;
    for (let i = 0; i < need.length; i++) {
      const res = await fetch(`https://api.spotify.com/v1/albums/${need[i]}?market=CA`, { headers: { Authorization: 'Bearer ' + tok.access_token } });
      if (spBlocked) break;
      if (res.status === 429) { if (await spWait(res)) { i--; continue; } break; }
      if (!res.ok) { log(`  Spotify album ${need[i]}: HTTP ${res.status} ${(await res.text()).slice(0, 120)}`); if (res.status === 401 || res.status === 403) break; continue; }
      const a = await res.json();
      spAlbums[a.id] = { a: 1, n: a.name, i: a.images?.[0]?.url || '', d: a.release_date, l: a.label, t: (a.tracks?.items || []).map(t => [t.disc_number, t.track_number, t.name, t.duration_ms, t.id, (t.artists || []).map(x => x.name)]) };
      got++; if (got % 50 === 0) write('cache/spotify-albums.json', spAlbums);
      await sleep(150);
    }
    log(`Spotify: ${got} of ${need.length} tracklists fetched`);

    // Records set to use the Discogs tracklist (overrides "tracks": "discogs"): find each song on Spotify by itself.
    const trackHits = async q => { if (spBlocked) return []; for (let i = 0; i < 4; i++) { const res = await fetch('https://api.spotify.com/v1/search?type=track&limit=10&market=CA&q=' + encodeURIComponent(q), { headers: { Authorization: 'Bearer ' + tok.access_token } });
      if (res.status === 429) { if (await spWait(res)) continue; return []; } return res.ok ? (await res.json()).tracks?.items || [] : []; } return []; };
    let tf = 0;
    for (const r0 of list) {
      const o = overrides.releases?.[r0.id]; if (o?.tracks !== 'discogs') continue;
      const aa = latin(((o.artist || r0.artist) || '').split(' / ')[0]);
      for (const t of discogs[r0.id]?.tracklist || []) {
        const a = aa === 'Various' ? latin(t.artists?.[0] || '') : aa, k = songKey(a, t.title);
        if (k in spTracks) continue;
        // Search without bracketed parts: Spotify writes "High & Holy - Warryn's Groove" where Discogs has "High & Holy [Warryn's Groove]".
        const song = songTitle(t.title).replace(/\s*[[(].*?[\])]/g, '').replace(/"/g, '').trim();
        const ok = x => { const tn = n2(songTitle(x.name)), sn = n2(song); return (tn === sn || tn.startsWith(sn) || sn.startsWith(tn)) && !variantPenalty(x.name, t.title) && (!a || (x.artists || []).some(y => { const p = n2(y.name), q = n2(a); return p === q || p.includes(q) || q.includes(p) || overlap(p, q) >= .6; })); };
        let hit = null;
        // Also try the sort artist and the artist Spotify uses on the album it found (e.g. Killer Mike for MICHAEL & the Mighty Midnight Revival).
        const alts = [a, o.fileAs, spAlbums[spotify[r0.id]]?.t?.[0]?.[5]?.[0]].filter((x, i, all) => x && all.indexOf(x) === i);
        for (const q of [...alts.map(x => `track:"${song}" artist:"${x}"`), a ? '' : `track:"${song}"`, `${song} ${a}`.trim()].filter(Boolean)) {
          hit = (await trackHits(q)).find(x => ok(x) || alts.slice(1).some(al => (x.artists || []).some(y => n2(y.name) === n2(al)) && n2(songTitle(x.name)) === n2(song)));
          if (hit) break; await sleep(200);
        }
        spTracks[k] = hit ? hit.id : ''; if (hit) tf++; else log(`  no Spotify song: ${a} – ${t.title}`);
        await sleep(200);
      }
    }
    log(`Spotify: ${tf} songs matched one by one`);
    // A match that turned out to be an instrumental, live or remix version is redone next run.
    for (const r0 of list) { const a = spAlbums[spotify[r0.id]], t = overrides.releases?.[r0.id]?.title || r0.title; if (a?.n && variantPenalty(a.n, t)) { log(`  dropping variant match for ${t}: ${a.n}`); spotify[r0.id] = ''; } }
  }
} else {
  const until = Date.now() + (+process.env.SPOTIFY_MINUTES || 20) * 60000;
  for (const r of list) {
    const url = apple[r.id]?.url;
    if (!url || r.id in spotify || overrides.spotify?.[r.id]) continue;
    if (Date.now() > until) { left++; continue; }
    const res = await fetch('https://api.song.link/v1-alpha.1/links?userCountry=CA&url=' + encodeURIComponent(url), { headers: { 'User-Agent': UA } }).catch(() => null);
    if (res?.status === 429) { log('  song.link says slow down, waiting a minute'); await sleep(61000); left++; continue; }
    if (res?.ok) { const d = await res.json(); spotify[r.id] = (d?.linksByPlatform?.spotify?.url || '').match(/album\/([A-Za-z0-9]{22})/)?.[1] || ''; linked++; }
    await sleep(7000);
  }
}
log(`Spotify: ${linked} new album matches${left ? `, ${left} still to do (run again to continue)` : ''}`);


/* ---------- 6. Genius song ids, for the Lyrics tab ---------- */
// Only song ids are saved. The lyrics themselves are shown by Genius's own embed on the site.
// About 4,000 songs, so the first fill is spread over a few runs (GENIUS_MINUTES each).
const G_TOKEN = process.env.GENIUS_TOKEN;
if (G_TOKEN) {
  const until = Date.now() + (+process.env.GENIUS_MINUTES || 25) * 60000;
  let found = 0, missed = 0, left = 0, stop = false;
  const gs = async q => {
    for (let i = 0; i < 4; i++) {
      const res = await fetch('https://api.genius.com/search?q=' + encodeURIComponent(q), { headers: { Authorization: 'Bearer ' + G_TOKEN, 'User-Agent': UA } }).catch(() => null);
      if (res?.status === 429) { await sleep(30000); continue; }
      if (res?.status === 401 || res?.status === 403) { log('  Genius sign-in failed: check the GENIUS_TOKEN secret'); stop = true; return []; }
      if (!res?.ok) { await sleep(3000); continue; }
      return ((await res.json()).response?.hits || []).filter(h => h.type === 'song').map(h => h.result);
    }
    return [];
  };
  const wordsOk = (a, b) => { const A = gnorm(a), B = gnorm(b); return !!A && !!B && (A === B || A.includes(B) || B.includes(A)); };
  for (const r0 of list) {
    if (stop) break;
    const r = { ...r0, ...overrides.releases?.[r0.id] };
    const albumArtist = latin(r.artist.split(' / ')[0]), various = albumArtist === 'Various';
    const al = r.tracks === 'discogs' ? null : spAlbums[overrides.spotify?.[r0.id] || spotify[r0.id]];
    // On compilations each song has its own artist, from Spotify or Discogs.
    const rows = al?.t?.length ? al.t.map(t => [t[2], t[5]?.[0]]) : (discogs[r0.id]?.tracklist || []).map(t => [t.title, t.artists?.[0]]);
    for (const [t, ta] of rows) {
      const artist = various ? (ta ? latin(ta) : '') : albumArtist;
      if (!artist) continue;
      const k = songKey(artist, t);
      if (k in genius) continue;
      if (Date.now() > until) { left++; continue; }
      const song = songTitle(t), hits = await gs(`${song} ${artist}`);
      if (stop) break;
      const hit = hits.find(h => wordsOk(h.primary_artist?.name, artist) && wordsOk(songTitle(h.title), song))
        || hits.find(h => wordsOk(h.artist_names, artist) && wordsOk(songTitle(h.title), song));
      genius[k] = hit ? (hit.instrumental ? -1 : hit.id) : 0;
      hit ? found++ : missed++;
      if ((found + missed) % 100 === 0) write('cache/genius.json', genius);
      await sleep(200);
    }
  }

  // Genius album links pasted as fixes (overrides "genius": { release id: link }). Album pages or song pages both work.
  const gAlbums = read('cache/genius-albums.json', {}); // release id -> { url, s: [[song id, title, instrumental]] }
  for (const [rid, url] of Object.entries(overrides.genius || {})) {
    if (stop || gAlbums[rid]?.url === url) continue;
    const html = await fetch(url, { headers: { 'User-Agent': UA } }).then(r => r.ok ? r.text() : '').catch(() => '');
    let albumId = (html.match(/genius:\/\/albums\/(\d+)/) || html.match(/"albumId":(\d+)/) || html.match(/content="\/albums\/(\d+)"/) || [])[1];
    const songId = !albumId && (html.match(/genius:\/\/songs\/(\d+)/) || [])[1];
    if (!albumId && songId) albumId = (await fetch(`https://api.genius.com/songs/${songId}`, { headers: { Authorization: 'Bearer ' + G_TOKEN } }).then(r => r.json()).catch(() => ({}))).response?.song?.album?.id;
    // Genius sometimes refuses page fetches from GitHub's servers: then find the album through the API, from the link's own words.
    const slug = url.match(/genius\.com\/albums\/([^/?#]+)\/([^/?#]+)/);
    if (!albumId && slug) {
      const words = x => decodeURIComponent(x).replace(/-/g, ' ');
      const toks = x => gnorm(x).split(' ').filter(w => w && !['and', 'the', 'a', 'of'].includes(w));
      const want = toks(words(slug[2])), artistW = words(slug[1]);
      const close = name => { const t = toks(name); const hit = want.filter(w => t.includes(w)).length; return hit / Math.max(want.length, t.length) >= .6; };
      // Search by the link's words, then by this record's own song titles.
      const titles = (discogs[rid]?.tracklist || []).slice(0, 4).map(t => `${songTitle(t.title)} ${artistW}`);
      const seen = new Set(), names = [];
      for (const q of [`${artistW} ${words(slug[2])}`, ...titles]) {
        for (const h of (await gs(q)).slice(0, 3)) {
          if (seen.has(h.id)) continue; seen.add(h.id);
          const al = (await fetch(`https://api.genius.com/songs/${h.id}`, { headers: { Authorization: 'Bearer ' + G_TOKEN } }).then(r => r.ok ? r.json() : null).catch(() => null))?.response?.song?.album;
          if (al) names.push(al.name);
          if (al && (String(al.url).toLowerCase() === url.toLowerCase() || close(al.name))) { albumId = al.id; break; }
          await sleep(200);
        }
        if (albumId) break;
      }
      if (!albumId) log(`  Genius: albums seen for ${url}: ${[...new Set(names)].slice(0, 8).join(' | ')}`);
    }
    if (!albumId) { log(`  Genius: couldn't read ${url}`); continue; }
    const songs = [];
    for (let page = 1; page && page < 6;) {
      const j = await fetch(`https://api.genius.com/albums/${albumId}/tracks?per_page=50&page=${page}`, { headers: { Authorization: 'Bearer ' + G_TOKEN } }).then(r => r.ok ? r.json() : null).catch(() => null)
        || await fetch(`https://genius.com/api/albums/${albumId}/tracks?per_page=50&page=${page}`, { headers: { 'User-Agent': UA } }).then(r => r.ok ? r.json() : null).catch(() => null);
      const tr = j?.response?.tracks || [];
      tr.forEach(t => t.song && songs.push([t.song.id, t.song.title, t.song.instrumental ? 1 : 0]));
      page = j?.response?.next_page || 0;
    }
    if (songs.length) { gAlbums[rid] = { url, s: songs }; log(`  Genius album for ${rid}: ${songs.length} songs`); } else log(`  Genius: no songs found for album ${albumId}`);
    await sleep(300);
  }
  write('cache/genius-albums.json', gAlbums);
  log(`Genius: ${found} songs found, ${missed} not found${left ? `, ${left} still to do (next run continues)` : ''}`);
}


/* ---------- 7. album background from Wikipedia (summary + infobox facts), for the About screen ---------- */
// Wikipedia text is CC BY-SA: the site shows it credited, with a link to the article.
const wiki = read('cache/wiki.json', {}); // release id -> { p: page title, x: summary, f: [[label, value]] } or null
{
  const W = 'https://en.wikipedia.org/w/api.php?format=json&formatversion=2&origin=*&';
  const wget = q => fetch(W + q, { headers: { 'User-Agent': UA } }).then(r => r.ok ? r.json() : null).catch(() => null);
  const until = Date.now() + (+process.env.WIKI_MINUTES || 12) * 60000;
  const clean = v => v.replace(/<!--[\s\S]*?-->/g, '').replace(/<ref[^>]*\/>/g, '').replace(/<ref[\s\S]*?<\/ref>/g, '')
    .replace(/\{\{\s*(?:start date|release date|film date)[^}]*?\|\s*(\d{4})\s*\|\s*(\d{1,2})\s*\|\s*(\d{1,2})[^}]*\}\}/gi, (m, y, mo, d) => new Date(Date.UTC(+y, +mo - 1, +d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }))
    .replace(/\{\{\s*(?:duration|length)[^}]*?(?:m=)?(\d+)\|(?:s=)?(\d+)[^}]*\}\}/gi, (m, a, b) => `${a}:${String(b).padStart(2, '0')}`)
    .replace(/\{\{\s*(?:hlist|flatlist|plainlist|ubl|unbulleted list)\s*\|?/gi, '').replace(/\{\{[^{}]*\}\}/g, '').replace(/\}\}/g, '')
    .replace(/\[\[(?:[^|\]]*\|)?([^\]]*)\]\]/g, '$1').replace(/'{2,}/g, '').replace(/<br\s*\/?>/gi, ', ').replace(/<[^>]+>/g, '')
    .split(/\n\s*\*\s*|\s*\|\s*/).map(s => s.trim()).filter(Boolean).join(', ').replace(/\s+/g, ' ').replace(/^,\s*|,\s*$/g, '').trim();

  // What the album is like and how it was made: the article's own sections on that, not its opening
  // (which is mostly charts and sales). The opening paragraph is kept for albums whose article has no such sections.
  const WANT = /background|recording|production|composition|music|lyric|theme|concept|style|writing|development|sound|songs|inspiration|making|artwork/i;
  const SKIP = /musician|performer|staff|release|reception|commercial|track ?listing|personnel|chart|certification|accolade|legacy|promotion|tour|critical|single|sales|reissue|controvers|lawsuit|notes|references|external|see also/i;
  const about = async page => {
    const ex = await wget('action=query&prop=extracts&explaintext=1&exsectionformat=wiki&titles=' + encodeURIComponent(page));
    const all = ex?.query?.pages?.[0]?.extract || '';
    const parts = all.split(/\n(={2,3}) *([^=\n]+?) *\1\n/);
    const lead = (parts[0] || '').split('\n').filter(Boolean)[0] || '';
    const secs = []; let total = 0;
    for (let i = 1; i < parts.length; i += 3) {
      const head = parts[i + 1].trim(), body = (parts[i + 2] || '').split('\n').map(x => x.trim()).filter(x => x.length > 60);
      if (!WANT.test(head) || SKIP.test(head) || !body.length) continue;
      let t = body.slice(0, 2).join('\n\n');
      if (t.length > 900) t = t.slice(0, 900).replace(/\s+\S*$/, '') + '…';
      if (total + t.length > 2000) break;
      secs.push([head, t]); total += t.length;
      if (secs.length >= 3) break;
    }
    return { x: lead.length > 700 ? lead.slice(0, 700).replace(/\s+\S*$/, '') + '…' : lead, s: secs };
  };
  const FIELDS = [['released', 'Released'], ['recorded', 'Recorded'], ['studio', 'Studio'], ['length', 'Length'], ['producer', 'Producer']];
  let got = 0, none = 0;
  const infobox = async page => {
    const w = await wget('action=parse&prop=wikitext&section=0&redirects=1&page=' + encodeURIComponent(page));
    if (!w) return null;
    const txt = w.parse?.wikitext || '', box = txt.match(/\{\{\s*Infobox album[\s\S]*?\n\}\}/i)?.[0] || '';
    const field = k => (box.match(new RegExp('\\n\\s*\\|\\s*' + k + '\\s*=([\\s\\S]*?)(?=\\n\\s*\\|\\s*[a-z_ ]+\\s*=|\\n\\}\\})', 'i')) || [])[1] || '';
    return { title: w.parse?.title || page, box, field };
  };
  // Wikipedia links pasted as fixes (overrides "wiki": { release id: link }) win over the search.
  for (const [rid, url] of Object.entries(overrides.wiki || {})) {
    const page = decodeURIComponent(url.split('/wiki/')[1] || '').replace(/_/g, ' ').split('#')[0];
    if (!page || wiki[rid]?.u === url) continue;
    const ib = await infobox(page); if (!ib) continue;
    wiki[rid] = { p: ib.title, u: url, f: FIELDS.map(([k, l]) => [l, clean(ib.field(k))]).filter(([, v]) => v && v.length < 160), ...(await about(ib.title)), v: 2 };
    log(`  Wikipedia link for ${rid}: ${ib.title}`); got++;
  }
  for (const r0 of list) {
    // "Not found" is only trusted for a month; a failed request is never saved as "not found".
    if (wiki[r0.id] === null || (wiki[r0.id]?.none && Date.now() - wiki[r0.id].none > 30 * 864e5)) delete wiki[r0.id];
    if (wiki[r0.id]?.p && !wiki[r0.id].v) { if (Date.now() > until) break; Object.assign(wiki[r0.id], await about(wiki[r0.id].p), { v: 2 }); got++; await sleep(150); continue; }
    if (r0.id in wiki) continue;
    if (Date.now() > until) break;
    const r = { ...r0, ...overrides.releases?.[r0.id] }, artist = latin(r.artist.split(' / ')[0]), title = r.title.replace(/\s*\(.*?\)\s*$/, '');
    let failed = false;
    const s = await wget('action=query&list=search&srlimit=5&srsearch=' + encodeURIComponent(`"${title}" ${artist === 'Various' ? '' : artist} album`));
    if (!s) failed = true;
    for (const h of s?.query?.search || []) {
      if (!gnorm(h.title).startsWith(gnorm(title).slice(0, 12))) continue;
      const w = await wget('action=parse&prop=wikitext&section=0&page=' + encodeURIComponent(h.title));
      if (!w) { failed = true; continue; }
      const txt = w?.parse?.wikitext || '';
      const box = txt.match(/\{\{\s*Infobox album[\s\S]*?\n\}\}/i)?.[0];
      if (!box) continue;
      const field = k => (box.match(new RegExp('\\n\\s*\\|\\s*' + k + '\\s*=([\\s\\S]*?)(?=\\n\\s*\\|\\s*[a-z_ ]+\\s*=|\\n\\}\\})', 'i')) || [])[1] || '';
      const by = clean(field('artist'));
      if (artist !== 'Various' && !(gnorm(by).includes(gnorm(artist)) || gnorm(artist).includes(gnorm(by)) && by)) continue;
      const f = FIELDS.map(([k, l]) => [l, clean(field(k))]).filter(([, v]) => v && v.length < 160);
      wiki[r0.id] = { p: h.title, f, ...(await about(h.title)), v: 2 };
      got++; break;
    }
    if (!wiki[r0.id] && !failed) { wiki[r0.id] = { none: Date.now() }; none++; }
    await sleep(150);
  }
  log(`Wikipedia: ${got} albums found, ${none} not found${list.some(r => !(r.id in wiki)) ? ' (more next run)' : ''}`);
  write('cache/wiki.json', wiki);
}

/* ---------- save ---------- */
fs.mkdirSync(D + COLL.replace(/[^/]+$/, ''), { recursive: true });
write(COLL, slim());
// Credits keep Discogs' id for each person, so the People page can tell two "RJ"s apart and join one person's spellings.
const crew = xs => (xs || []).map(a => ({ name: cleanName(a.anv || a.name), role: a.role, ...(a.tracks ? { tracks: a.tracks } : {}), ...(a.id ? { id: a.id, pn: cleanName(a.name) } : {}) }));
write('cache/discogs.json', Object.fromEntries(Object.entries(discogs).map(([k, b]) => [k, b && { v2: b.v2, v3: b.v3, v4: b.v4, v5: b.v5, artistIds: b.artistIds || (b.artists || []).map(a => a.id).filter(Boolean), studios: recAt(b), title: b.title, artists: b.artists?.map(a => ({ name: a.name, anv: a.anv })), year: b.year, released: b.released, country: b.country, formats: b.formats, labels: b.labels?.slice(0, 1).map(l => ({ name: l.name })), genres: b.genres, styles: b.styles, master_id: b.master_id, thumb: b.thumb, images: b.images?.slice(0, 1).map(i => ({ uri: i.uri })),
  extraartists: crew(b.extraartists), tracklist: (b.tracklist || []).filter(t => t.type_ !== 'heading').map(t => ({ position: t.position, title: t.title, duration: t.duration, ...(t.artists?.length ? { artists: t.artists.map(a => typeof a === 'string' ? a : cleanName(a.anv || a.name)) } : {}), ...(t.extraartists?.length ? { extraartists: crew(t.extraartists) } : {}) })) }])));
write('cache/spotify-albums.json', spAlbums);
write('cache/masters.json', masters);
write('cache/apple.json', apple);
write('cache/places.json', places);
write('cache/spotify.json', spotify);
write('cache/genius.json', genius);
write('cache/spotify-tracks.json', spTracks);
write('cache/gone.json', gone);
log('Saved.');
