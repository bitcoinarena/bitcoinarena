// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// SIGN-IN SPEED (kanban #4531, the owner 2026-12-13: the "Signing in" card sat 10+ s on "finding the sync servers of this account").
// Measured from the second host on 2026-12-13: seat1 and seat2.testnet.bitcoinarena.io answered nothing within 12 s, the other twelve seats'
// /identity and /sync-servers in 0.07-0.46 s. The page asked the kept seats it had not verified this visit with an 8 s wait, then up to
// five seats' /sync-servers with a 10 s wait each, all awaited: a dead seat among them held the card 8 + 10 s. Now: the seats are asked in
// parallel with a short wait and the list is read as soon as a quorum of seats answered (still never one seat alone, #4861); the probes of
// the sign-in take a short wait too; and the account's own servers (the set its opened wallet names) are kept on this device under a key
// of a device salt and the name, so a repeat sign-in asks no seat at all.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { createSyncService } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';
const SEED = fill(32, 0x3c);
let counter = 7;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

/** `n` sync servers behind one fetch; `seats` hosts answer GET /sync-servers with every row; a host in `hang` never answers (until its
 * request is aborted by its own time limit). */
function network(n, { seats = [] } = {}) {
  const hang = new Set(), calls = [];
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 90 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 150 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => 1_800_000_000_000, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    const host = `s${i}.sync.example.org`;
    nodes.push({ svc, oprf, node, host, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: `op${x.i}`, bondSats: '100000', endpoint: `wss://${x.host}`,
    oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), method = init.method || 'GET';
    calls.push(`${method} ${u.hostname}${u.pathname}`);
    if (hang.has(u.hostname)) {
      return new Promise((_, no) => { if (init.signal) init.signal.addEventListener('abort', () => no(new Error('aborted')), { once: true }); });
    }
    const ok = (status, body) => ({ status, json: async () => body, headers: { get: () => null } });
    if (seats.includes(u.hostname) && u.pathname === '/sync-servers') return ok(200, { servers: rows });
    const x = byHost.get(u.hostname);
    if (!x) throw new Error('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') r = x.svc.put(body, '203.0.113.9');
    else if (method === 'GET' && u.pathname === '/sync/info') r = x.svc.info();
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const servers = rows.map((r) => W.serverOfRow(r));
  return { nodes, rows, servers, fetcher, hang, calls };
}
const memStore = () => { const m = new Map(); return { m, get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, String(v)); return true; }, del: (k) => m.delete(k) }; };

test('#4531 the sync-server list is read as soon as a quorum of seats answered: two dead seats of five do not hold it', async () => {
  const seats = ['a.seat.example.org', 'b.seat.example.org', 'c.seat.example.org', 'd.seat.example.org', 'e.seat.example.org'];
  const net = network(4, { seats });
  net.hang.add('a.seat.example.org'); net.hang.add('b.seat.example.org');
  const roots = seats.map((h) => `https://${h}`);
  let t = Date.now();
  const fast = await W.syncServersFrom({ seats: roots, fetcher: net.fetcher, ms: 5000, quorum: 3 });
  const fastMs = Date.now() - t;
  t = Date.now();
  const slow = await W.syncServersFrom({ seats: roots, fetcher: net.fetcher, ms: 1500 });
  const slowMs = Date.now() - t;
  console.log(`  MEASURED #4531 sync-server list, 2 of 5 seats dead: ${fastMs} ms with a quorum of 3 (wait 5 s), ${slowMs} ms waiting for every seat (wait 1.5 s)`);
  assert.ok(fastMs < 600, `${fastMs} ms`);
  assert.ok(slowMs >= 1400, 'without a quorum every seat is waited for, as before');
  assert.deepEqual(fast.map((s) => s.node), slow.map((s) => s.node));
  assert.equal(fast.length, 4);
});

test('#4531 a quorum never lets one seat decide: a quorum of 1 is read as 2 (#4861), and one answering seat names no server', async () => {
  const seats = ['a.seat.example.org', 'b.seat.example.org', 'c.seat.example.org'];
  const net = network(3, { seats });
  net.hang.add('b.seat.example.org'); net.hang.add('c.seat.example.org');
  const got = await W.syncServersFrom({ seats: seats.map((h) => `https://${h}`), fetcher: net.fetcher, ms: 300, quorum: 1 });
  assert.deepEqual(got, [], 'one seat answered within the wait: no server');
  const net2 = network(3, { seats });
  net2.hang.add('c.seat.example.org');
  const two = await W.syncServersFrom({ seats: seats.map((h) => `https://${h}`), fetcher: net2.fetcher, ms: 5000, quorum: 1 });
  assert.equal(two.length, 3, 'two seats agreeing name the servers');
});

test('#4531 more seats may be asked (up to 16), the default stays five', async () => {
  const seats = Array.from({ length: 20 }, (_, i) => `x${i}.seat.example.org`);
  const net = network(2, { seats });
  await W.syncServersFrom({ seats: seats.map((h) => `https://${h}`), fetcher: net.fetcher, ms: 2000 });
  assert.equal(net.calls.filter((c) => c.endsWith('/sync-servers')).length, 5);
  net.calls.length = 0;
  await W.syncServersFrom({ seats: seats.map((h) => `https://${h}`), fetcher: net.fetcher, ms: 2000, most: 40 });
  assert.equal(net.calls.filter((c) => c.endsWith('/sync-servers')).length, 16);
});

test('#4531 a dead sync server does not hold the sign-in: the probes take the short wait asked for', async () => {
  const net = network(4);
  const c = await W.createPortableWallet({ name: 'quick.one', pin: PIN, seed: SEED, servers: net.servers.slice(0, 3), fetcher: net.fetcher, random: rng });
  assert.equal(c.set.length, 3);
  net.hang.add(net.nodes[3].host);                                         // a server outside the wallet
  net.hang.add(net.nodes.find((x) => toHex(x.node.pubkey) === c.set[2]).host);   // and one of its three
  const t = Date.now();
  const got = await W.signInPortableWallet({ name: 'quick.one', pin: PIN, servers: net.servers, fetcher: net.fetcher, ms: 400 });
  const ms = Date.now() - t;
  console.log(`  MEASURED #4531 sign-in with 2 of 4 servers dead, probe wait 400 ms: ${ms} ms`);
  assert.deepEqual(got.seed, SEED);
  assert.equal(got.needsReshare, true);
  assert.ok(ms < 1500, `${ms} ms`);
});

test('#4531 this account\'s servers are kept on this device: under a device salt (no name in clear), only the opened set, read back checked', async () => {
  const net = network(5);
  const store = memStore();
  const set = [net.servers[0].node, net.servers[2].node, net.servers[4].node];
  assert.equal(W.keptAccountServers({ name: 'Kim.K', store }), null, 'nothing kept yet');
  assert.ok(W.keepAccountServers({ name: 'Kim.K', store, servers: net.servers, set }));
  for (const [k, v] of store.m) { assert.doesNotMatch(k + v, /kim\.k/i, 'the name is never kept in clear'); }
  const back = W.keptAccountServers({ name: 'kim.k', store });
  assert.deepEqual(back.map((s) => s.node).sort(), [...set].sort(), 'only the servers the opened wallet names');
  for (const s of back) {
    const o = net.servers.find((x) => x.node === s.node);
    assert.deepEqual(s.nodeKey, o.nodeKey); assert.deepEqual(s.oprfPub, o.oprfPub);
    assert.equal(s.root, o.root); assert.equal(s.host, o.host); assert.equal(s.bondSats, o.bondSats); assert.equal(s.operatorId, o.operatorId);
  }
  // another device (another salt) finds nothing; another name finds nothing
  const other = memStore();
  for (const [k, v] of store.m) if (k !== W.DEVICE_SALT_KEY) other.set(k, v);
  other.set(W.DEVICE_SALT_KEY, 'ab'.repeat(32));
  assert.equal(W.keptAccountServers({ name: 'kim.k', store: other }), null);
  assert.equal(W.keptAccountServers({ name: 'kim.j', store }), null);
  // a census that no longer names a server drops it; fewer than two left: nothing
  assert.equal(W.keptAccountServers({ name: 'kim.k', store, census: new Set([set[0], set[1]]) }).length, 2);
  assert.equal(W.keptAccountServers({ name: 'kim.k', store, census: [set[0]] }), null);
  // too old: nothing
  assert.equal(W.keptAccountServers({ name: 'kim.k', store, nowMs: () => Date.now() + W.ACCOUNT_SERVERS_KEPT_MS + 1000 }), null);
  // a tampered or broken entry: nothing, never a throw
  const key = [...store.m.keys()].find((k) => k.startsWith(W.ACCOUNT_SERVERS_PREFIX));
  const good = store.m.get(key);
  store.set(key, '{nope'); assert.equal(W.keptAccountServers({ name: 'kim.k', store }), null);
  const bad = JSON.parse(good); bad.servers[0].root = 'https://user:pw@evil.example.org'; bad.servers[1].nodeKey = 'zz';
  store.set(key, JSON.stringify(bad)); assert.equal(W.keptAccountServers({ name: 'kim.k', store }), null, 'two bad rows dropped, one left: nothing');
  store.set(key, good);
  W.forgetAccountServers({ name: 'kim.k', store });
  assert.equal(W.keptAccountServers({ name: 'kim.k', store }), null);
});

test('#4531 a repeat sign-in from the kept servers asks no seat and opens the wallet', async () => {
  const seats = ['a.seat.example.org', 'b.seat.example.org', 'c.seat.example.org'];
  const net = network(5, { seats });
  const store = memStore();
  const c = await W.createPortableWallet({ name: 'repeat', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  W.keepAccountServers({ name: 'repeat', store, servers: net.servers, set: c.set });
  net.calls.length = 0;
  const t = Date.now();
  const kept = W.keptAccountServers({ name: 'repeat', store });
  const got = await W.signInPortableWallet({ name: 'repeat', pin: PIN, servers: kept, fetcher: net.fetcher, ms: 4000 });
  console.log(`  MEASURED #4531 repeat sign-in from the kept servers: ${Date.now() - t} ms, ${net.calls.length} requests, none to a seat`);
  assert.deepEqual(got.seed, SEED);
  assert.equal(got.needsReshare, false);
  assert.equal(net.calls.filter((x) => x.endsWith('/sync-servers')).length, 0);
});

test('#4531 the page: kept servers first, the seats in parallel with a short wait and a quorum, kept again after sign-in and create', () => {
  const VP = readFileSync(new URL('../../arena-client/src/verify-page.js', import.meta.url), 'utf8');
  const sv = VP.slice(VP.indexOf('  const servers = async ('), VP.indexOf('  // ONE THING AT A TIME'));
  assert.match(sv, /W\.syncServersFrom\(\{ seats: others, localOk, census: mayHoldShares\(\), \.\.\.how \}\)/);   // #7431: the first ask and the later ones
  assert.match(sv, /found\(\{ ms: SYNC_FIND_MS, most: SYNC_SEATS_ASKED, quorum: SYNC_SEATS_QUORUM \}\)/);
  assert.doesNotMatch(sv, /ms: 8000/, 'no 8 s wait for a kept seat');
  assert.match(sv, /Promise\.race\(\[pre, /, 'the kept seats not seen this visit are waited for only briefly');
  const si = VP.slice(VP.indexOf("  $('signin').onclick = async () => {"), VP.indexOf("  $('create').onclick = async () => {"));
  assert.match(si, /W\.keptAccountServers\(\{ name, store, census: mayHoldShares\(\), localOk \}\)/);
  assert.ok(si.indexOf('W.keptAccountServers(') < si.indexOf('await servers()'), 'the kept servers are tried before any seat is asked');
  assert.match(si, /W\.signInPortableWallet\(\{ name, pin, servers: set, ms: SIGNIN_PROBE_MS,/);
  assert.match(si, /W\.forgetAccountServers\(\{ name, store \}\)/);
  assert.match(si, /W\.keepAccountServers\(\{ name, store, servers: set, set: /);
  const cr = VP.slice(VP.indexOf("  $('create').onclick = async () => {"), VP.indexOf('  // THE 24 WORDS, SHOWN ONCE'));
  assert.match(cr, /W\.keepAccountServers\(\{ name, store, servers: found, set: made\.set \}\)/);
});

test('a wallet\'s shares go to the checked census\'s nodes', async () => {
  const VP = readFileSync(new URL('../../arena-client/src/verify-page.js', import.meta.url), 'utf8');
  const a = VP.indexOf('  const mayHoldShares = '), code = VP.slice(a, VP.indexOf('  // ONE THING AT A TIME', a));
  const HOME = 'aa'.repeat(32), LINK = 'bb'.repeat(32), CHECKED = 'cc'.repeat(32), at = (k) => `https://${k.slice(0, 2)}.example`;
  const run = async ({ censusKeys = null, localOk = false, picked = LINK }) => {
    let ask = null; const two = [{ host: 'a' }, { host: 'b' }];   // enough at the first ask (#7431)
    const W = { syncServersFrom: async (o) => { ask = o; return two; }, atVerifiedAddress: (l) => l };
    const { may, done } = new Function('W', 'censusKeys', 'localOk', 'knownNodeKeys', 'picked', 'verifiedAt', 'store', 'onTestnet', 'NODES_KEY', 'SYNC_FIND_MS', 'SYNC_SEATS_ASKED', 'SYNC_SEATS_QUORUM', 'SYNC_PRE_MS', 'SYNC_WAIT_MS', 'SYNC_AGAIN_MS', 'testnetPage', 'NO_CENSUS_WORDS', '$', `${code}; return { may: mayHoldShares(), done: servers() };`)(
      W, censusKeys, localOk, () => new Set([HOME]), { node: picked, endpoint: at(picked) }, new Map([LINK, HOME, CHECKED].map((k) => [k, at(k)])), { get: () => null }, () => false, 'k', 1, 8, 3, 1, 30, 10, false, 'no census', () => ({ className: '', classList: { add() {}, remove() {} } }));
    const said = await done.then(() => null, (e) => e.message);
    return { said, may: may && [...may], seats: ask && ask.seats, census: ask && ask.census && [...ask.census] };
  };
  // #7431: without a checked census no list is read and no wallet is made
  for (const picked of [LINK, HOME]) assert.deepEqual(await run({ picked }), { said: 'no census', may: [HOME], seats: null, census: null });
  assert.deepEqual(await run({ censusKeys: new Set([CHECKED, HOME]) }), { said: null, may: [CHECKED, HOME], seats: [at(HOME), at(CHECKED)], census: [CHECKED, HOME] });
  assert.deepEqual(await run({ localOk: true }), { said: 'no census', may: null, seats: null, census: null }, 'a page on this device: no limit on kept servers, as before');
});
