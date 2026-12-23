// Refresh other people's crates (everyone in data/users.json except the owner).
// New sign-ups go first; everyone else about once a day. Lookups shared with other crates
// (covers, Spotify, lyrics, hometowns, Wikipedia) are cached by record, so a record two people own is only looked up once.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const root = new URL('../', import.meta.url).pathname, F = root + 'data/users.json';
const users = (() => { try { return JSON.parse(fs.readFileSync(F, 'utf8')); } catch { return []; } })();
const until = Date.now() + (+process.env.OTHERS_MINUTES || 25) * 60000, DAY = 20 * 3600e3;
// Someone whose crate failed 3 times in a row (private, deleted or empty collection) is skipped from then on; remove them or clear 'failed' to retry.
const NAME = /^[a-z0-9][a-z0-9._-]{0,39}$/;
for (const u of users) if ((u.failed || 0) >= 3) console.log(`Skipping ${u.name}: failed ${u.failed} times in a row`);
const due = users.filter(u => NAME.test(u.name) && (u.failed || 0) < 3 && (!u.refreshed || Date.now() - Date.parse(u.refreshed) > DAY)).sort((a, b) => (a.refreshed ? 1 : 0) - (b.refreshed ? 1 : 0));
for (const u of due) {
  if (Date.now() > until) { console.log('Out of time; the rest next run.'); break; }
  const fresh = !u.refreshed;
  console.log(`\n=== ${u.name}${fresh ? ' (new)' : ''} ===`);
  try {
    execFileSync('node', [root + 'scripts/refresh.mjs'], { stdio: 'inherit', timeout: Math.max(5 * 60000, Math.min(40 * 60000, until - Date.now())), killSignal: 'SIGTERM',
      env: { ...process.env, DISCOGS_USER: u.name, GENIUS_MINUTES: fresh ? '10' : '5', WIKI_MINUTES: fresh ? '6' : '3', STUDIOS: '' } });
    const list = JSON.parse(fs.readFileSync(root + `data/users/${u.name}/collection.json`, 'utf8'));
    Object.assign(u, { refreshed: new Date().toISOString(), count: list.length });
    delete u.partial; delete u.failed;
  } catch (e) {
    // Stopped for time: what it found is saved; the crate gets published now and finished next run.
    const f = root + `data/users/${u.name}/collection.json`;
    if (e.code === 'ETIMEDOUT' && fs.existsSync(f)) { u.count = JSON.parse(fs.readFileSync(f, 'utf8')).length; u.partial = true; console.log(`  ${u.name}: saved partway; continues next run`); }
    else { console.log(`  ${u.name}: refresh failed (${e.message.split('\n')[0]})`); u.failed = (u.failed || 0) + 1; }
  }
  fs.writeFileSync(F, JSON.stringify(users, null, 1) + '\n');
}
