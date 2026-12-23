// Applies a fix sent from the site's Edit panel. The site opens a GitHub issue titled "Crate fix: …"
// with a JSON block; this script checks it and writes it into data/overrides.json.
// Only issues opened by the repo owner are used (the workflow checks that too).
import fs from 'node:fs';

// Several fixes sent close together can share one run (GitHub drops queued runs), so every run
// applies all open fix issues, not only the one that started it.
const repo = process.env.GITHUB_REPOSITORY, tok = process.env.GH_TOKEN;
const api = (path, opt = {}) => fetch('https://api.github.com/repos/' + repo + path, { ...opt, headers: { Authorization: 'Bearer ' + tok, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' } });
const owner = repo.split('/')[0];
const issues = (await (await api('/issues?state=open&per_page=50')).json()).filter(x => !x.pull_request && x.user?.login === owner && /^Crate (fix|signup):/.test(x.title)).reverse();
// Sign-ups come from the site's doorbell service (a Cloudflare Worker using the owner's key); the members list is data/users.json.
const UF = new URL('../data/users.json', import.meta.url).pathname;
const users = (() => { try { return JSON.parse(fs.readFileSync(UF, 'utf8')); } catch { return []; } })();
let usersChanged = false;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/; // never '.' or '..': names become folder names
const MAX_MEMBERS = 25;
const out = m => { fs.appendFileSync(process.env.GITHUB_OUTPUT || '/dev/null', m + '\n'); };
const reply = (n, text, ok) => api(`/issues/${n}/comments`, { method: 'POST', body: JSON.stringify({ body: text }) })
  .then(() => api(`/issues/${n}`, { method: 'PATCH', body: JSON.stringify({ state: 'closed', state_reason: ok ? 'completed' : 'not_planned' }) }));
const D = new URL('../data/', import.meta.url).pathname;
const ov = JSON.parse(fs.readFileSync(D + 'overrides.json', 'utf8'));
const ids = new Set(JSON.parse(fs.readFileSync(D + 'collection.json', 'utf8')).map(r => String(r.id)));

function applyOne(fix) {
const id = String(fix.id || '');
if (!ids.has(id)) return [];
const done = [];
const rel = () => (ov.releases ||= {}, ov.releases[id] ||= {});
const short = s => typeof s === 'string' && s.length <= 80 && !/[<>{}]/.test(s);
if ('cover' in fix) { if (fix.cover === null) { delete rel().cover; done.push('cover reset'); } else if (/^https:\/\/[^\s"']+$/.test(fix.cover)) { rel().cover = fix.cover; done.push('cover'); } }
if ('discs' in fix) {
  if (fix.discs === null) { delete rel().discs; delete rel().note; done.push('vinyl colour reset'); }
  else if (Array.isArray(fix.discs) && fix.discs.length && fix.discs.length <= 8 && fix.discs.every(s => s === '' || short(s))) {
    if (fix.discs.length > 1) { rel().discs = fix.discs; } else { rel().note = fix.discs[0]; delete rel().discs; }
    done.push('vinyl colour');
  }
}
if ('spotify' in fix) { if (fix.spotify === null) { if (ov.spotify) delete ov.spotify[id]; done.push('Spotify reset'); } else if (/^[A-Za-z0-9]{22}$/.test(fix.spotify)) { (ov.spotify ||= {})[id] = fix.spotify; done.push('Spotify album'); } }
if ('genius' in fix) { if (fix.genius === null) { if (ov.genius) delete ov.genius[id]; done.push('lyrics link reset'); } else if (/^https:\/\/genius\.com\/[A-Za-z0-9\-_/%.]+$/.test(fix.genius)) { (ov.genius ||= {})[id] = fix.genius; done.push('Genius link'); } }
if ('tracks' in fix) { if (fix.tracks === 'discogs') { rel().tracks = 'discogs'; done.push('Discogs tracklist'); } else if (fix.tracks === null) { delete rel().tracks; done.push('tracklist reset'); } }
if (fix.place && fix.place.release && short(fix.place.city) && short(fix.place.country) && isFinite(fix.place.lat) && isFinite(fix.place.lon) && Math.abs(fix.place.lat) <= 90 && Math.abs(fix.place.lon) <= 180) {
  rel().place = [fix.place.city, fix.place.country, +fix.place.lat, +fix.place.lon, 1]; done.push(`from ${fix.place.city}`);
} else if (fix.place && short(fix.place.artist) && short(fix.place.city) && short(fix.place.country) && isFinite(fix.place.lat) && isFinite(fix.place.lon) && Math.abs(fix.place.lat) <= 90 && Math.abs(fix.place.lon) <= 180) {
  (ov.artists ||= {})[fix.place.artist] = [fix.place.city, fix.place.country, +fix.place.lat, +fix.place.lon, 1]; done.push(`${fix.place.artist} from ${fix.place.city}`);
}
if ('wiki' in fix) { if (fix.wiki === null) { if (ov.wiki) delete ov.wiki[id]; done.push('Wikipedia link reset'); } else if (/^https:\/\/(en\.)?(m\.)?wikipedia\.org\/wiki\/[^\s"'<>]+$/.test(fix.wiki)) { (ov.wiki ||= {})[id] = fix.wiki.replace('//en.m.', '//en.'); done.push('Wikipedia link'); } }
if ('fileAs' in fix) { if (fix.fileAs === null || fix.fileAs === '') { delete rel().fileAs; done.push('filing reset'); } else if (short(fix.fileAs)) { rel().fileAs = fix.fileAs; done.push('filed under ' + fix.fileAs); } }
if ('got' in fix) { if (fix.got === null || fix.got === '') { delete rel().got; done.push('date reset to Discogs'); } else if (/^(19[5-9]\d|20\d\d)(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/.test(fix.got)) { rel().got = fix.got; done.push('got it ' + fix.got); } }
if (ov.releases?.[id] && !Object.keys(ov.releases[id]).length) delete ov.releases[id];

return done;
}

let any = false;
for (const is of issues) {
  if (/^Crate signup:/.test(is.title)) {
    const name = is.title.replace(/^Crate signup:\s*/, '').trim().toLowerCase();
    if (!NAME.test(name) || name === owner.toLowerCase()) { await reply(is.number, 'Not a usable Discogs username.', false); continue; }
    if (!users.some(u => u.name === name) && users.length >= MAX_MEMBERS) { await reply(is.number, `The Crate is full (${MAX_MEMBERS} members).`, false); continue; }
    if (!users.some(u => u.name === name)) { users.push({ name, added: new Date().toISOString().slice(0, 10) }); usersChanged = true; }
    console.log(`#${is.number}: sign-up ${name}`); await reply(is.number, `Added ${name}. Their crate builds in this run.`, true); continue;
  }
  const m = (is.body || '').match(/```json\s*([\s\S]*?)```/);
  let done = []; try { const fx = JSON.parse(m[1]);
    if (fx.removeUser) { const k = users.findIndex(u => u.name === String(fx.removeUser).toLowerCase()); if (k > -1 && NAME.test(users[k].name)) { users.splice(k, 1); usersChanged = true; fs.rmSync(new URL(`../data/users/${users[k].name}`, import.meta.url).pathname, { recursive: true, force: true }); done = ['removed ' + fx.removeUser]; } }
    else done = applyOne(fx); } catch {}
  if (done.length) { any = true; console.log(`#${is.number}: ${done.join(', ')}`); await reply(is.number, `Done: ${done.join(', ')}. The site updates in a minute or two.`, true); }
  else { console.log(`#${is.number}: nothing usable`); await reply(is.number, "I couldn't read a fix in this issue, so nothing changed.", false); }
}
if (usersChanged) { fs.writeFileSync(UF, JSON.stringify(users, null, 1) + '\n'); any = true; }
if (any) fs.writeFileSync(D + 'overrides.json', JSON.stringify(ov, null, 1) + '\n');
out('ok=' + any);
