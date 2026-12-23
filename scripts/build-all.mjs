// Build every crate: the owner's and everyone listed in data/users.json. Also publishes users.json
// (the members list) so the site can tell which crates exist.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const root = new URL('../', import.meta.url).pathname;
const users = (() => { try { return JSON.parse(fs.readFileSync(root + 'data/users.json', 'utf8')); } catch { return []; } })();
fs.rmSync(root + 'site/u', { recursive: true, force: true });
for (const name of ['mirohanna94', ...users.filter(u => /^[a-z0-9][a-z0-9._-]{0,39}$/.test(u.name) && fs.existsSync(root + `data/users/${u.name}/collection.json`)).map(u => u.name)])
  execFileSync('node', [root + 'scripts/build.mjs'], { stdio: 'inherit', env: { ...process.env, CRATE_USER: name } });
fs.writeFileSync(root + 'site/users.json', JSON.stringify(users.map(({ name, added, count }) => ({ name, added, count, ready: fs.existsSync(root + `site/u/${name}/data.js`) }))));
