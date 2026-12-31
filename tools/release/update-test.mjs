#!/usr/bin/env node
// THE UPDATE FROM THE LAST RELEASE, ON A FRESH MACHINE (kanban #7931, release gate 6), run by .github/workflows/dry-run-update.yml:
//   node tools/release/update-test.mjs --old <dir> --new <dir> --asset linux-x64 --ext tar.gz
// <dir>: one asset of that release and its SHA256SUMS. It makes a node with the old release, updates it with the OLD release's own updater
// and prints one PASS or FAIL line per check. It writes a node into the user's home and installs services, so it runs on a CI runner only.
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statfsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PORT = 8470;
export const WANTED = [['Next Block', /^nextblock$/, 18], ['Rock Paper Scissors', /rockpaperscissors|^rps$/, 21],
  ['Up or Down', /up(or)?down/, 35], ['Orange Pill Run', /orangepillrun/, 4]];
const ROOT_NAME = /^bitcoin-arena-node-.*\.(tar\.gz|zip)$/;

export const sha256File = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
// the one asset of `dir` for this system, its hash as that release's SHA256SUMS names it
export function assetIn(dir, asset, ext) {
  const names = readdirSync(dir).filter((f) => ROOT_NAME.test(f) && f.endsWith(`-${asset}.${ext}`));
  if (names.length !== 1) throw new Error(`${dir}: ${names.length} files for ${asset}.${ext}, expected 1`);
  const file = resolve(dir, names[0]);
  const line = readFileSync(join(dir, 'SHA256SUMS'), 'utf8').split(/\r?\n/).find((l) => l.trim().split(/\s+\*?/)[1] === names[0]);
  if (!line || line.trim().split(/\s+/)[0] !== sha256File(file)) throw new Error(`${names[0]}: not the file SHA256SUMS names`);
  return { file, name: names[0].slice(0, -(ext.length + 1)) };
}

export function confValues(text) {
  const out = {};
  for (const l of String(text).split(/\r?\n/)) { const m = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*?)\s*$/.exec(l); if (m) out[m[1]] = m[2]; }
  return out;
}
// the settings of before that the update did not keep: paths into the old release may move to the new one, apps= may gain versions
export function changedSettings(before, after, oldRel, newRel) {
  const flat = (t) => String(t).replace(/\\/g, '/');
  return Object.keys(before).filter((k) => {
    if (after[k] === undefined) return true;
    const want = flat(before[k]).split(flat(oldRel)).join(flat(newRel)), got = flat(after[k]);
    if (k !== 'apps') return want !== got;
    const have = new Set(got.split(',').map((x) => x.trim()));
    return want.split(',').some((x) => !have.has(x.trim()));
  });
}

// the wanted versions /games does not list
export function missingGames(games) {
  const norm = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return WANTED.filter(([, re, v]) => !(games || []).some((g) => (re.test(norm(g.name)) || re.test(norm(g.title))) && Number(String(g.version).replace(/^v/, '')) === v))
    .map(([title, , v]) => `${title} ${v}`);
}

// THE HOME AS THE OLD INSTALLER LEAVES IT, written by the old release's own modules (`m`): its state, a seed made here (never printed) and
// arena.conf. The wizard's Bitcoin, reach, custody and bond steps need a Bitcoin node or money: left out (no chain in the settings)
export function prepareHome({ m, home, release, platform = process.platform }) {
  const st = m.state.nodeState(home);
  const state = { network: 'testnet4', step: 'service', createdMs: Date.now(), port: PORT, service: { port: PORT }, roles: ['verify', 'settlement'],
    owner: { mode: 'seed' }, release: { path: release, atMs: Date.now() } };
  st.save(state);
  st.writeSecret('seed.hex', Buffer.from(m.seed.newSeed().seed).toString('hex') + '\n');
  st.writeSecret('arena.conf', m.state.seatConf(state, { home, release, platform }));
}

const mb = (n) => `${Math.round(n / 1e6)} MB`;
const freeBytes = (dir) => { const s = statfsSync(dir); return Number(s.bavail) * Number(s.bsize); };
const mask = (t) => String(t).replace(/[0-9a-fA-F]{32,}/g, '<hex>').replace(/\?t=[A-Za-z0-9_-]+/g, '?t=<token>');
const unpack = (file, into) => {
  mkdirSync(into, { recursive: true });
  // on Windows the system's own tar (bsdtar) reads the .zip; a shell's GNU tar does not
  const tar = process.platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  execFileSync(tar, [file.endsWith('.zip') ? '-xf' : '-xzf', file, '-C', into], { stdio: 'inherit' });
};

async function run({ oldAsset, newAsset, home }) {
  const results = [];
  const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); return ok; };
  const releases = join(home, 'releases');
  const oldRel = join(releases, oldAsset.name), newRel = join(releases, newAsset.name);
  const load = (rel, file) => import(pathToFileURL(join(rel, 'packages', file)).href);
  const inst = (file) => load(oldRel, `arena-installer/src/${file}`);
  const m = { state: await inst('state.js'), seed: await inst('seed.js'), service: await inst('service.js'), update: await inst('update.js') };
  const { ensureApps } = await load(oldRel, 'arena-node/src/app-fetch.js');
  const nodeOf = (rel) => join(rel, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  const base = `http://127.0.0.1:${PORT}`;
  const json = async (path) => (await fetch(base + path, { signal: AbortSignal.timeout(30000) })).json();
  const seatLog = () => {
    let text = '';
    if (process.platform === 'linux') text = spawnSync('journalctl', ['--user', '-u', m.service.UNIT, '-n', '200', '--no-pager'], { encoding: 'utf8' }).stdout || '';
    else if (existsSync(join(home, 'node.log'))) text = readFileSync(join(home, 'node.log'), 'utf8');
    console.log('--- the seat log, its last error and game lines ---');
    console.log(mask(text.split(/\r?\n/).filter((l) => /error|refus|fail|\[games\]|listen/i.test(l)).slice(-30).join('\n')));
  };
  try {
    console.log(`old release: ${oldAsset.name}; new package: ${newAsset.name}; system ${process.platform}-${process.arch}`);
    console.log('the old node: state.json, seed.hex and arena.conf written by the old release\'s own modules, not by a clicked wizard; no Bitcoin node, so no chain, bond or advert');
    const got = await ensureApps({ release: oldRel, home, log: () => {} });
    if (!got.ok) throw new Error(`the old release's games: ${got.why}`);
    prepareHome({ m, home, release: oldRel });
    const installed = await m.service.installService({ node: nodeOf(oldRel), release: oldRel, home, port: PORT });
    if (!installed.ok) console.log(`the old installer's service step: ${mask(installed.why)}`);
    const before = await m.service.waitHealthy({ port: PORT, waitMs: 300000, everyMs: 2000 });
    if (!before.ok) throw new Error(`the old node does not answer: ${before.why}`);
    const was = await json('/owner/version').catch(() => ({}));
    console.log(`the old node runs: ${was.version || 'version not said'}`);
    const conf = () => confValues(readFileSync(join(home, 'arena.conf'), 'utf8'));
    const confBefore = conf(), seedBefore = sha256File(join(home, 'seed.hex')), freeBefore = freeBytes(home);

    unpack(newAsset.file, releases);
    console.log('SIGNATURE CHECK SKIPPED: a dry run\'s package has no release signature. The old updater is called without the asset; its signature step is NOT tested.');
    let bytes = 0, ms = null, fetched = null;
    const counted = async (url, o) => { const r = await fetch(url, o); const b = await r.arrayBuffer(); bytes += b.byteLength; return { status: r.status, arrayBuffer: async () => b }; };
    const launchers = await inst('launchers.js'), nodeServices = await inst('node-services.js');
    const installUpdaterFn = async (o) => { const file = nodeServices.serviceFile('updater', { home, platform: process.platform, env: process.env });
      return existsSync(file) && !launchers.updaterLauncherStale(file) ? { ok: true, already: true } : launchers.installUpdater({ ...o, installProgram: m.service.installProgram }); };
    let said = '';
    const t0 = Date.now();
    const r = await m.update.updateNode({ home, newRelease: newRel, port: PORT, node: nodeOf(newRel), installUpdaterFn,
      progress: (p) => { if (p.step && p.step !== said) { said = p.step; console.log(`  updater +${Math.round((Date.now() - t0) / 1000)} s: ${p.step}`); } },
      fetchApps: async (o) => { const t = Date.now(); fetched = await ensureApps({ ...o, fetcher: counted }); ms = Date.now() - t; return fetched; } });
    check('the old updater', r.ok, r.ok ? `updated in ${Math.round((Date.now() - t0) / 1000)} s` : mask(`${r.rolledBack ? 'rolled back: ' : ''}${r.why}`));
    check('games download', !!(fetched && fetched.ok), fetched ? `${mb(bytes)} in ${Math.round(ms / 1000)} s${fetched.ok ? '' : `: ${fetched.why}`}` : 'not reached');
    check('disk', true, `free before ${mb(freeBefore)}, after ${mb(freeBytes(home))}`);

    const after = await m.service.waitHealthy({ port: PORT, waitMs: 120000, everyMs: 2000 });
    check('identity', after.ok && after.identity === before.identity, after.ok ? (after.identity === before.identity ? 'same key as before' : 'ANOTHER key') : after.why);
    const want = m.update.releaseIdOf(newRel);
    const is = await json('/owner/version').catch((e) => ({ error: e.message }));
    check('version', is.version === want.version && is.commit === want.commit, `runs ${is.version || is.error}, the package is ${want.version} (${String(want.commit).slice(0, 12)})`);
    let games = [], missing = WANTED.map(([t, , v]) => `${t} ${v}`);
    for (let i = 0; i < 30 && missing.length; i++) {
      if (i) await new Promise((ok) => setTimeout(ok, 5000));
      games = (await json('/games').catch(() => ({}))).games || [];
      missing = missingGames(games);
    }
    check('games listed', !missing.length, missing.length ? `missing ${missing.join(', ')}; listed: ${games.map((g) => `${g.name} ${g.version}`).join(', ') || 'none'}` : WANTED.map(([t, , v]) => `${t} ${v}`).join(', '));
    const changed = changedSettings(confBefore, conf(), oldRel, newRel);
    check('settings kept', !changed.length, changed.length ? `changed or gone: ${changed.join(', ')}` : `${Object.keys(confBefore).length} keys of arena.conf`);
    check('seed kept', sha256File(join(home, 'seed.hex')) === seedBefore);
    // the page the package brings: the list of its files is served as packed, and its own index.html under /site/
    const got2 = async (path) => fetch(base + path, { signal: AbortSignal.timeout(30000) }).then(async (p) => ({ status: p.status, body: Buffer.from(await p.arrayBuffer()) }), (e) => ({ status: e.message, body: Buffer.alloc(0) }));
    const sum = (b) => createHash('sha256').update(b).digest('hex');
    const list = await got2('/release/page-hashes'), index = await got2('/site/');
    const packed = join(newRel, 'app', 'PAGE-SHA256SUMS');
    check('page list', list.status === 200 && sum(list.body) === sha256File(packed), `answered ${list.status}, ${list.body.length} bytes`);
    check('page at /site/', index.status === 200 && sum(index.body) === sha256File(join(newRel, 'app', 'index.html')), `answered ${index.status}, ${index.body.length} bytes`);
  } catch (e) {
    check('the run', false, mask(e.stack || e.message));
  }
  if (results.includes(false)) seatLog();
  console.log(results.includes(false) ? 'RESULT: FAIL' : 'RESULT: PASS');
  return results.includes(false) ? 1 : 0;
}

async function main(argv) {
  const opt = (name) => { const i = argv.indexOf(name); if (i < 0 || !argv[i + 1]) throw new Error(`${name} is missing`); return argv[i + 1]; };
  if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('this writes a node into the home folder and installs services: on a CI runner only');
  const oldAsset = assetIn(opt('--old'), opt('--asset'), opt('--ext'));
  const newAsset = assetIn(opt('--new'), opt('--asset'), opt('--ext'));
  const home = join(homedir(), '.arena-node');
  if (argv.includes('--inner')) process.exit(await run({ oldAsset, newAsset, home }));
  if (existsSync(home)) throw new Error(`${home} exists already: not a fresh machine`);
  unpack(oldAsset.file, join(home, 'releases'));
  // the rest runs on the OLD release's own runtime, as its installer does
  const node = join(home, 'releases', oldAsset.name, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node');
  process.exit(spawnSync(node, [fileURLToPath(import.meta.url), ...argv, '--inner'], { stdio: 'inherit' }).status ?? 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main(process.argv.slice(2)).catch((e) => { console.log(`FAIL the run: ${e.message}`); process.exit(1); });
}
