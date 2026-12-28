// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #5974, #5940: a welcome pool stood empty for days and nobody was told. The pools are real folders read by the watcher's own call; the
// journal is a stand-in for journalctl that answers by --since/--until, as the real one does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { config, assess, alertsDue, markAlerted } from '../tools/health-watcher.mjs';
import { faucetsConfig, faucetsDue, readFaucets } from '../tools/health-watcher-faucets.mjs';

const MIN = 60000, T0 = Date.UTC(2026, 11, 28, 10, 0, 0), MSAT = 3000000, FED = 'ab'.repeat(32);
const exec = (cmd, args, o = {}) => new Promise((ok, no) => execFile(cmd, args, { timeout: 20000, ...o }, (e, out) => (e ? no(e) : ok(out))));

function rig(env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'faucets-5974-')), shelf = join(dir, 'shelf');
  mkdirSync(shelf);
  const cfg = config({ HW_STATE: '/nonexistent/hw.json', HW_FAUCETS: `pool 1,${shelf},${MSAT}`, HW_GATEWAY_LOGS: 'gw 1,unit:some-gateway', ...env }, []);
  const w = { now: T0, state: {}, cfg, shelf, journal: [{ ms: T0 - 60 * MIN, line: 'started' }], told: [], gateways: [] };
  const run = async (cmd, args, o) => {
    if (cmd !== 'journalctl') return exec(cmd, args, o);
    const at = (k) => Number((args.find((a) => a.startsWith(`--${k}=@`)) || '').split('@')[1]) * 1000;
    if (args.includes('-n')) return w.journal.slice(-1).map((j) => j.line).join('\n');
    return w.journal.filter((j) => j.ms >= at('since') && j.ms <= at('until')).map((j) => j.line).join('\n');
  };
  w.note = (msat = MSAT, name = '1') => writeFileSync(join(shelf, `${msat}-${name}-abcd.json`), '{"ecash":"SECRETNOTE"}');
  w.noFunds = () => w.journal.push({ ms: w.now + MIN, line: 'WARN fm::gw: Error relaying incoming lightning payment err=Insufficient funds' });
  w.pass = async () => {
    const due = faucetsDue(cfg.faucets, w.state.faucets, w.now);
    const r = assess({ nowMs: w.now, load: [1, 1, 1], seats: [], units: {}, lists: [], games: [], duty: [], pending: [], answering: [], minerc: null,
      gateways: w.gateways, faucets: due ? await readFaucets(run, due, w.state.faucets, w.now) : null }, w.state, cfg);
    w.state = r.state;
    for (const a of alertsDue(r.problems, r.state, cfg, w.now).filter((x) => /^(faucet|gateway-(no-funds|low))/.test(x.key))) { w.told.push(a); markAlerted(w.state, a, r.problems, w.now); }
    return r.problems.filter((p) => /^(faucet|gateway-(no-funds|low))/.test(p.key));
  };
  /** The watcher's passes, one every 3 min, for so long. */
  w.go = async (min) => { let p; for (let i = 0; i < min; i += 3) { w.now += 3 * MIN; p = await w.pass(); } return p; };
  w.kinds = () => w.told.map((a) => `${a.kind} ${a.key}`);
  return w;
}

test('#5974 an empty pool is alerted once, with its card, and ends when one note is ready', async () => {
  const w = rig();
  w.note(1000000); writeFileSync(join(w.shelf, `.${MSAT}-2-abcd.json.tmp`), 'half');   // another amount, and one not finished: neither is ready
  await w.pass();
  assert.deepEqual(w.told, [], 'empty once');
  await w.go(240);
  assert.deepEqual(w.kinds(), ['new faucet-empty:pool 1'], 'once, no hourly reminder');
  assert.match(w.told[0].text, /#5974 .*faucet pool pool 1: no welcome note ready since 10:00 UTC/);
  assert.ok(!w.told[0].text.includes(w.shelf));
  w.note();
  assert.deepEqual(await w.go(15), []);
  assert.deepEqual(w.kinds(), ['new faucet-empty:pool 1', 'resolved faucet-empty:pool 1']);
});

test('#5974 a pool empty at one reading only is no alert', async () => {
  const w = rig();
  w.note();
  await w.pass();
  renameSync(join(w.shelf, `${MSAT}-1-abcd.json`), join(w.shelf, 'taken'));
  await w.go(6);
  w.note(MSAT, '3');
  await w.go(60);
  assert.deepEqual(w.told, []);
});

test('#5974 a folder that cannot be read is alerted after 30 minutes, not as empty', async () => {
  const w = rig();
  renameSync(w.shelf, `${w.shelf}-away`);
  await w.pass();
  await w.go(27);
  assert.deepEqual(w.told, []);
  await w.go(12);
  assert.deepEqual(w.kinds(), ['new faucet-unread:pool 1']);
  assert.ok(!w.told[0].text.includes(w.shelf));
});

test('#5940 "Insufficient funds": one reading is no alert, two are one alert, an hour without ends it', async () => {
  const w = rig();
  w.note();
  await w.pass();
  w.noFunds();
  await w.go(90);
  assert.deepEqual(w.told, [], 'once');
  w.noFunds(); await w.go(12); w.noFunds(); await w.go(12);
  assert.deepEqual(w.kinds(), ['new gateway-no-funds:gw 1']);
  assert.match(w.told[0].text, /#5940/);
  await w.go(42);
  assert.equal(w.told.length, 1, 'less than an hour without one');
  await w.go(30);
  assert.deepEqual(w.kinds(), ['new gateway-no-funds:gw 1', 'resolved gateway-no-funds:gw 1']);
});

test('#5940 a gateway under its limit in a federation is alerted once; an unread gateway changes nothing', async () => {
  const w = rig({ HW_GATEWAY_MIN: `gw-x,${FED.slice(0, 8)},1000` });
  const reading = (msat) => [{ name: 'gw-x', readAtMs: w.now, federations: [{ id: FED, ecashMsat: String(msat) }] }];
  w.note();
  w.gateways = reading(999000);
  await w.pass();
  assert.deepEqual(w.told, []);
  await w.go(6);
  assert.deepEqual(w.kinds(), [`new gateway-low:gw-x:${FED.slice(0, 8)}`]);
  w.gateways = [{ name: 'gw-x', error: 'no answer' }];
  await w.go(120);
  assert.equal(w.told.length, 1);
  w.gateways = reading(1000000);
  await w.go(9);
  assert.equal(w.told[1].kind, 'resolved');
});

test('#5974 off unless configured; a hanging read does not hold the pass', async () => {
  const none = faucetsConfig({});
  assert.deepEqual([none.pools, none.gateways, none.mins, faucetsDue(none, null, T0)], [[], [], [], null]);
  const due = { pools: [{ label: 'p', dir: '/x', msat: '1' }], gateways: [{ label: 'g', unit: 'u' }] };
  const got = await readFaucets(() => new Promise(() => {}), due, null, T0, 50);
  assert.deepEqual([got.pools[0].error, got.gateways[0].error], ['its folder cannot be read', 'its journal cannot be read']);
});
