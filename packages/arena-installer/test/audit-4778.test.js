// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #4778 (wf20 d2-longrun-installer 1): every update (kept, or rolled back and retried once a day per #1369) copies node.db (about 1 GB on a seat)
// and seed.hex into <home>/backups/<stamp>/ and nothing ever removes one. #576 prunes old releases and #1444 old downloads, but the backups
// grow without bound: weeks of auto updates fill the disk; roomForUpdate then refuses every update and the seat's own database writes fail.
// SAFE: the number of kept backups stays bounded (here: at most 3) however many updates a node takes over its life.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, appendFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateNode, releaseOfUnit, pruneBackups, journalFile } from '../src/update.js';
import { seatUnit, UNIT } from '../src/service.js';

const KEY = Buffer.alloc(32, 7);
const fast = (ms) => new Promise((ok) => setTimeout(ok, Math.min(ms, 20)));

/** A Linux node in a temp home, its units in a temp systemd folder; `sh` plays systemctl, `fetcher` plays the seat that runs. */
function linuxNode() {
  const root = mkdtempSync(join(tmpdir(), 'wf20-longrun-1-'));
  const home = join(root, 'home'), cfg = join(root, 'cfg');
  mkdirSync(home, { recursive: true });
  const env = { HOME: root, XDG_CONFIG_HOME: cfg, PATH: process.env.PATH };
  const units = join(cfg, 'systemd', 'user'); mkdirSync(units, { recursive: true });
  const port = 18000 + Math.floor(Math.random() * 1000);
  const release = (v, behaves = {}) => {
    const dir = join(root, 'releases', `bitcoin-arena-node-${v}-linux-x64`);
    mkdirSync(join(dir, 'packages', 'arena-node'), { recursive: true });
    writeFileSync(join(dir, 'VERSION'), `${v}\n`); writeFileSync(join(dir, 'COMMIT'), `${createHash('sha256').update(v).digest('hex')}\n`);
    rels.set(dir, behaves);
    return dir;
  };
  const rels = new Map();
  const node = { root, home, env, port, units, release, running: null, hangStartOf: null };
  node.calls = [];
  node.sh = async (cmd, args) => {
    if (cmd !== 'systemctl') return { ok: true, out: '', err: '' };
    const [, verb, ...names] = args;
    node.calls.push(`${verb} ${names.join(' ')}`);
    if (verb === 'stop' && names.includes(UNIT)) node.running = null;
    if (verb === 'start' && names.includes(UNIT)) {
      const rel = releaseOfUnit(readFileSync(join(units, UNIT), 'utf8'));
      if (node.hangStartOf === rel) return new Promise(() => {});   // the updater dies here: its call never comes back
      node.running = rel;
      const b = rels.get(rel) || {};
      // it runs a while: signs (its database writes what it used), and keeps a WAL beside the database
      if (b.signs) appendFileSync(join(home, 'node.db'), `nonce 7 used by ${b.signs}\n`);
      if (b.wal) writeFileSync(join(home, 'node.db-wal'), `wal of ${rel}\n`);
    }
    return { ok: true, out: '', err: '' };
  };
  node.fetcher = async (url) => {
    const b = node.running && rels.get(node.running);
    if (!node.running || b.broken) throw Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
    const path = new URL(url).pathname;
    if (path === '/identity') return new Response(KEY, { status: 200 });
    if (path === '/owner/version') {
      const v = b.answersAs || node.running;
      return new Response(JSON.stringify({ version: readFileSync(join(v, 'VERSION'), 'utf8').trim(), commit: readFileSync(join(v, 'COMMIT'), 'utf8').trim() }), { status: 200 });
    }
    return new Response('', { status: 404 });
  };
  node.install = (v1) => {
    writeFileSync(join(home, 'state.json'), JSON.stringify({ network: 'testnet4', roles: ['verify'], done: { service: 1 }, release: { path: v1 } }));
    writeFileSync(join(home, 'arena.conf'), `network=testnet4\nport=${port}\n`);
    writeFileSync(join(home, 'node.db'), 'the database of the node\n');
    writeFileSync(join(units, UNIT), seatUnit({ node: process.execPath, release: v1, home, port }));
    node.running = v1;
  };
  node.update = (to, o = {}) => updateNode({ home, newRelease: to, port, env, sh: node.sh, fetcher: node.fetcher, platform: 'linux', nowMs: () => 0, sleep: fast,
    waitMs: 1500, fetchApps: async () => ({ ok: true }), refreshGames: null, ...o });
  node.unitRelease = () => releaseOfUnit(readFileSync(join(units, UNIT), 'utf8'));
  return node;
}

const backupsOf = (n) => { try { return readdirSync(join(n.home, 'backups')); } catch { return []; } };

test('wf20-1 the update backups stay bounded over many kept updates', async () => {
  const n = linuxNode();
  const vs = ['2026.2.0.1', '2026.2.0.2', '2026.2.0.3', '2026.2.0.4', '2026.2.0.5', '2026.2.0.6', '2026.2.0.7'].map((v) => n.release(v));
  n.install(vs[0]);
  writeFileSync(join(n.home, 'node.db'), Buffer.alloc(1 << 20, 1));   // a seat's database (1 MiB here, about 1 GB live)
  for (let i = 1; i < vs.length; i++) {
    const r = await n.update(vs[i]);
    assert.equal(r.ok, true, r.why);
    await new Promise((ok) => setTimeout(ok, 5));
  }
  const b = backupsOf(n);
  console.log(`backups after ${vs.length - 1} kept updates: ${b.length} (each a full copy of node.db and seed.hex)`);
  assert.ok(b.length <= 3, `backups grow without bound: ${b.length} full node.db copies kept after ${vs.length - 1} updates`);
});

test('wf20-1 the update backups stay bounded over daily rolled-back retries (#1369)', async () => {
  const n = linuxNode();
  const v1 = n.release('2026.2.0.1'), v2 = n.release('2026.2.0.2', { broken: true });
  n.install(v1);
  for (let day = 0; day < 6; day++) {
    const r = await n.update(v2, { retryRolledBack: true });
    assert.equal(r.ok, false);
    await new Promise((ok) => setTimeout(ok, 5));
  }
  const b = backupsOf(n);
  console.log(`backups after 6 daily rolled-back retries: ${b.length}`);
  assert.ok(b.length <= 3, `backups grow without bound: ${b.length} after 6 rolled-back tries`);
});

test('kanban #4778 pruneBackups keeps the newest, the open journal\'s backup and folders that are no backup stamp', () => {
  const home = mkdtempSync(join(tmpdir(), 'audit-4778-'));
  const stamps = ['2026-01-01T00-00-00-000Z', '2026-02-01T00-00-00-000Z', '2026-03-01T00-00-00-000Z', '2026-04-01T00-00-00-000Z', '2026-05-01T00-00-00-000Z', '2026-06-01T00-00-00-000Z'];
  for (const s of stamps) { mkdirSync(join(home, 'backups', s), { recursive: true }); writeFileSync(join(home, 'backups', s, 'node.db'), s); }
  mkdirSync(join(home, 'backups', 'owner-kept'), { recursive: true });
  // an update that did not finish names the oldest backup: it is what its resume puts back
  writeFileSync(journalFile(home), JSON.stringify({ id: 'x', phase: 'started', backup: { dir: join(home, 'backups', stamps[0]), files: ['node.db'] } }));
  const removed = pruneBackups(home);
  const left = readdirSync(join(home, 'backups')).sort();
  assert.deepEqual(left, ['2026-01-01T00-00-00-000Z', '2026-04-01T00-00-00-000Z', '2026-05-01T00-00-00-000Z', '2026-06-01T00-00-00-000Z', 'owner-kept']);
  assert.deepEqual(removed.sort(), ['2026-02-01T00-00-00-000Z', '2026-03-01T00-00-00-000Z']);
  // the journal ended: the old backup it named goes too
  writeFileSync(journalFile(home), JSON.stringify({ id: 'x', phase: 'kept', backup: { dir: join(home, 'backups', stamps[0]), files: ['node.db'] } }));
  pruneBackups(home);
  assert.equal(existsSync(join(home, 'backups', stamps[0])), false);
  assert.equal(existsSync(join(home, 'backups', 'owner-kept')), true);
});
