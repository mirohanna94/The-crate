// Applies a fix sent from the site's Edit panel. The site opens a GitHub issue titled "Crate fix: …"
// with a JSON block; this script checks it and writes it into data/overrides.json.
// Only issues opened by the repo owner are used (the workflow checks that too).
import fs from 'node:fs';

const ev = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
const issue = ev.issue, owner = ev.repository?.owner?.login;
const out = m => { fs.appendFileSync(process.env.GITHUB_OUTPUT || '/dev/null', m + '\n'); };
if (!issue || issue.user?.login !== owner || !/^Crate fix:/.test(issue.title)) { console.log('Not a fix from the owner, skipping.'); out('ok=false'); process.exit(0); }

const m = (issue.body || '').match(/```json\s*([\s\S]*?)```/);
let fix; try { fix = JSON.parse(m[1]); } catch { console.log('No readable fix in the issue.'); out('ok=false'); process.exit(0); }

const D = new URL('../data/', import.meta.url).pathname;
const ov = JSON.parse(fs.readFileSync(D + 'overrides.json', 'utf8'));
const ids = new Set(JSON.parse(fs.readFileSync(D + 'collection.json', 'utf8')).map(r => String(r.id)));
const id = String(fix.id || '');
if (!ids.has(id)) { console.log('Unknown record', id); out('ok=false'); process.exit(0); }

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
if ('fileAs' in fix) { if (fix.fileAs === null || fix.fileAs === '') { delete rel().fileAs; done.push('filing reset'); } else if (short(fix.fileAs)) { rel().fileAs = fix.fileAs; done.push('filed under ' + fix.fileAs); } }
if (ov.releases?.[id] && !Object.keys(ov.releases[id]).length) delete ov.releases[id];

if (!done.length) { console.log('Nothing usable in the fix.'); out('ok=false'); process.exit(0); }
fs.writeFileSync(D + 'overrides.json', JSON.stringify(ov, null, 1) + '\n');
console.log('Applied: ' + done.join(', '));
out('ok=true'); out('done=' + done.join(', '));
