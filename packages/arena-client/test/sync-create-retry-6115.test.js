// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6115 (2026-12-22, a browser test): one sync server did not take its share at the write and the whole creation of the wallet failed.
// A write without an answer is now asked once more, then the wallet is made again without that server, at most three times in all; what a
// failed try left at the servers is dropped, so the player's own name does not read as taken. Against real sync services behind a fetch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../src/sync-crypto.js';
import * as W from '../src/sync-wallet.js';
import { createSyncService } from '../../arena-node/src/sync-service.js';
import { openStore } from '../../arena-node/src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fromHex = (h) => new Uint8Array(Buffer.from(h, 'hex'));
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = 'open sesame 482913';
const NAME = 'player.one';
const SEED = fill(32, 0x5a);
const OTHER_SEED = fill(32, 0x21);
const TODAY = 'Your wallet could not be saved on enough nodes. Please try again.';
let counter = 1;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

/**
 * `n` sync servers behind one fetch. `net.fault({ host, door, commit })` may answer 'cut' (the request never arrives), 'lost' (it arrives,
 * its answer does not), { status, why } (the server answers that, nothing is done) or nothing (the server answers).
 */
function network(n) {
  const now = { t: Date.now() };
  const calls = [], nodes = [];
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    const host = `s${i}.sync.example.org`;
    nodes.push({ svc, oprf, node, host });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const net = { nodes, calls, fault: null };
  net.fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    const body = init.body ? JSON.parse(init.body) : null;
    const door = `${method} ${u.pathname}`;
    const commit = door === 'PUT /sync/record' && S.decodeSyncRecord(fromHex(body.record)).rev >= 2n;
    calls.push({ host: u.hostname, door, commit });
    const f = net.fault && await net.fault({ host: u.hostname, door, commit });
    if (f === 'cut') throw new Error('fetch failed');
    let r;
    if (f && f !== 'lost') r = { status: f.status, body: { ok: false, why: f.why || 'no' } };
    else if (door === 'GET /sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (door === 'POST /sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (door === 'POST /sync/open') r = x.svc.open(body);
    else if (door === 'PUT /sync/record') r = x.svc.put(body, '203.0.113.9');
    else if (door === 'POST /sync/forget') r = x.svc.forget(body, '203.0.113.9');
    else r = { status: 404, body: { why: 'no door' } };
    if (f === 'lost') throw new Error('fetch failed');
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  net.servers = nodes.map((x) => W.serverOfRow({ node: toHex(x.node.pubkey), operatorId: `op-${x.host}`, bondSats: '100000', endpoint: `wss://${x.host}`,
    oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  net.hostOf = (nodeHex) => net.servers.find((s) => s.node === nodeHex).host;
  net.commits = () => calls.filter((c) => c.commit);
  /** What each server holds under `name`: [{ host, rev }] (a placeholder is rev 1). */
  net.held = (name) => nodes.flatMap((x) => {
    const r = x.svc.record(toHex(S.lookupId(x.node.pubkey, name)));
    return r.status === 200 ? [{ host: x.host, rev: Number(r.body.rev) }] : [];
  });
  return net;
}

/** The hosts in the order they first got a write of a real record. */
function byWriteOrder() {
  const order = [];
  return (host) => { if (!order.includes(host)) order.push(host); return order.indexOf(host); };
}

const create = (net, o = {}) => W.createPortableWallet({ name: NAME, pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng, ...o });
const signIn = (net) => { net.fault = null; return W.signInPortableWallet({ name: NAME, pin: PIN, servers: net.servers, fetcher: net.fetcher }); };

async function warnings(fn) {
  const lines = [], was = console.warn;
  console.warn = (...a) => lines.push(a.join(' '));
  try { await fn(); } finally { console.warn = was; }
  return lines;
}

for (const [how, what] of [['cut', 'the write never arrives'], ['lost', 'the write arrives and its answer is lost']]) {
  test(`#6115 (a) one server cuts the connection once at the write (${what}): the wallet is made, one retry`, async () => {
    const net = network(7);
    let cuts = 0, c, words = [];
    net.fault = ({ commit }) => (commit && cuts++ === 0 ? how : null);
    const lines = await warnings(async () => { c = await create(net, { onStep: (t) => words.push(t) }); });
    console.log(`  MEASURED #6115 (a ${how}): ${net.calls.length} requests, ${net.commits().length} writes`);
    assert.equal(net.commits().length, 4, 'three shares and one repeated write');
    assert.equal(net.commits()[0].host, net.commits()[1].host, 'repeated at the same server');
    assert.equal(net.calls.length, 20);
    assert.equal(c.rev, 2n);
    assert.ok(words.every((t) => /^(Checking|Preparing|Saving)/.test(t)), words.join(' | '));
    assert.equal(lines.length, 1);
    const got = await signIn(net);
    assert.deepEqual(got.seed, SEED);
    assert.deepEqual(got.set, c.set);
    assert.equal(got.needsReshare, false);
  });
}

test('#6115 (a) a 5xx at the write is asked once more; a clear refusal (4xx) and a full server (507) are not', async () => {
  for (const [status, writesThere] of [[503, 2], [400, 1], [429, 1], [507, 1]]) {
    const net = network(7);
    let bad = null, c;
    net.fault = ({ host, commit }) => { if (commit && !bad) { bad = host; return { status, why: 'not now' }; } return null; };
    await warnings(async () => { c = await create(net); });
    const there = net.commits().filter((x) => x.host === bad).length;
    console.log(`  MEASURED #6115 (a) ${status}: ${there} writes at that server, rev ${c.rev}`);
    assert.equal(there, writesThere, `status ${status}`);
    assert.deepEqual((await signIn(net)).seed, SEED);
  }
});

test('#6115 (b) one server fails every write: the wallet is made without it and opens with name and password', async () => {
  const net = network(7);
  let bad = null, c;
  net.fault = ({ host, commit }) => { if (commit) { bad ||= host; if (host === bad) return 'cut'; } return null; };
  await warnings(async () => { c = await create(net); });
  assert.ok(!c.set.map(net.hostOf).includes(bad), 'the failing server is not in the set');
  assert.equal(net.commits().filter((x) => x.host === bad).length, 2, 'asked twice, then left out');
  assert.equal(c.threshold, 2); assert.equal(c.count, 3);
  assert.deepEqual(net.held(NAME).map((h) => h.host).sort(), c.set.map(net.hostOf).sort(), 'nothing of the failed try is left');
  const got = await signIn(net);
  assert.deepEqual(got.seed, SEED);
  assert.deepEqual(got.set, c.set);
});

for (const [nth, name] of [[1, 'second'], [2, 'third']]) {
  test(`#6115 (c) the ${name} of three writes fails for good: made, opens again, the own name is not taken`, async () => {
    const net = network(7);
    const nthOf = byWriteOrder();
    let bad = null, c;
    net.fault = ({ host, commit }) => { if (commit && nthOf(host) === nth) bad ||= host; return commit && host === bad ? 'cut' : null; };
    const lines = await warnings(async () => { c = await create(net); });
    assert.equal(c.rev, 3n, 'made again, above what the first try wrote');
    assert.ok(!c.set.map(net.hostOf).includes(bad));
    assert.equal(net.held(NAME).length, 3, `held: ${JSON.stringify(net.held(NAME))}`);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /was not written \(fetch failed\)/);
    const got = await signIn(net);
    assert.deepEqual(got.seed, SEED);
    assert.deepEqual(got.set, c.set);
    await assert.rejects(create(net, { seed: OTHER_SEED }), (e) => e.code === W.SAVE_CODE.TAKEN, 'the made wallet holds its name');
  });
}

test('#6115 (c) the drop of the failed try does not arrive: no further try, no more left than that try; the next press goes on with it', async () => {
  const net = network(7), name = 'player.two';   // its own name: the page keeps what this creation left
  const nthOf = byWriteOrder();
  let bad = null, err;
  const deaf = new Set();
  net.fault = ({ host, door, commit }) => {
    if (commit) { const k = nthOf(host); if (k < 2) deaf.add(host); if (k === 2) bad ||= host; }
    if (door === 'POST /sync/forget' && deaf.has(host)) return 'cut';
    return commit && host === bad ? 'cut' : null;
  };
  await warnings(async () => { await create(net, { name }).catch((e) => { err = e; }); });
  assert.equal(err && err.message, TODAY);
  assert.match(err.detail, /try 1: the drop was not confirmed by .* no further try/);
  assert.equal(net.commits().length, 4, 'one try only');
  assert.deepEqual(net.held(name).map((h) => h.rev), [2, 2], 'the two shares of that try, no more');
  net.fault = null;
  const c = await create(net, { name, seed: OTHER_SEED });
  assert.deepEqual(c.seed, SEED, 'the wallet of the first press');
  const got = await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED);
  assert.equal(got.needsReshare, false, 'made whole again: three operators to draw from');
  assert.deepEqual(got.set, c.set);
});

test('#6115 (d) a name somebody else holds is still refused as taken, before anything is written', async () => {
  const net = network(7);
  await create(net, { seed: OTHER_SEED });
  net.calls.length = 0;
  await assert.rejects(create(net), (e) => e.code === W.SAVE_CODE.TAKEN);
  assert.deepEqual(net.calls.map((c) => c.door), Array(7).fill('GET /sync/record'));
  assert.deepEqual((await signIn(net)).seed, OTHER_SEED);
});

test('#6115 (d) somebody else takes the name between two tries: refused as taken, their wallet untouched', async () => {
  const net = network(7);
  let bad = null, theirs = null;
  net.fault = async ({ host, commit }) => {
    if (!commit) return null;
    if (!bad) {
      bad = host;
      const mine = net.fault;
      net.fault = null;
      theirs = await create(net, { seed: OTHER_SEED });
      net.fault = mine;
    }
    return host === bad ? 'cut' : null;
  };
  await warnings(() => assert.rejects(create(net), (e) => e.code === W.SAVE_CODE.TAKEN));
  assert.deepEqual(net.held(NAME).map((h) => h.host).sort(), theirs.set.map(net.hostOf).sort());
  assert.deepEqual((await signIn(net)).seed, OTHER_SEED);
});

test('#6115 (e) every server fails the write: today\'s message after three tries, the reason in one console line', async () => {
  const net = network(7);
  net.fault = ({ commit }) => (commit ? 'cut' : null);
  let err;
  const lines = await warnings(async () => { await create(net).catch((e) => { err = e; }); });
  assert.ok(err);
  assert.equal(err.message, TODAY);
  assert.equal(err.code, W.SAVE_CODE.NOT_WRITTEN);
  assert.equal(net.commits().length, 6, 'three tries, each write asked twice');
  assert.equal(new Set(net.commits().map((c) => c.host)).size, 3, 'a failing server is not tried again');
  assert.match(err.detail, /try 1: .*try 2: .*try 3: /);
  assert.equal(lines.length, 1);
  for (const secret of [NAME, PIN, toHex(SEED)]) assert.ok(!lines[0].includes(secret) && !err.detail.includes(secret));
  assert.doesNotMatch(lines[0], /[0-9a-f]{32}/i);
  assert.deepEqual(net.held(NAME), [], 'nothing is left under the name');
});

test('#6115 (e) the third write fails in every try: today\'s message, and the next press of create (a new seed) finds the name free', async () => {
  const net = network(12);
  let n = 0;
  const broken = new Set();
  // the third server each try writes to fails, so two shares are written every time
  net.fault = ({ host, commit }) => { if (commit && !broken.has(host) && ++n % 3 === 0) broken.add(host); return commit && broken.has(host) ? 'cut' : null; };
  await warnings(() => assert.rejects(create(net), (e) => e.message === TODAY));
  assert.equal(broken.size, 3);
  assert.deepEqual(net.held(NAME), []);
  net.fault = null;
  const c = await create(net, { seed: OTHER_SEED });
  assert.equal(c.rev, 2n);
  assert.deepEqual((await signIn(net)).seed, OTHER_SEED);
});

test('#6115 (e) no other server to make it with: today\'s message', async () => {
  const net = network(3);
  net.fault = ({ host, commit }) => (commit && host === net.commits()[0].host ? 'cut' : null);
  let err;
  await warnings(async () => { await create(net).catch((e) => { err = e; }); });
  assert.equal(err && err.message, TODAY);
  assert.match(err.detail, /try 2: /);
  assert.deepEqual(net.held(NAME).filter((h) => h.rev >= 2), []);
});

test('#6115 (f) nothing fails: 19 requests with seven servers, as before, and no console line', async () => {
  const net = network(7);
  let c;
  const lines = await warnings(async () => { c = await create(net); });
  const doors = {};
  for (const x of net.calls) doors[x.door] = (doors[x.door] || 0) + 1;
  console.log(`  MEASURED #6115 (f): ${net.calls.length} requests ${JSON.stringify(doors)}`);
  assert.deepEqual(doors, { 'GET /sync/record': 7, 'PUT /sync/record': 6, 'POST /sync/eval': 3, 'POST /sync/open': 3 });
  assert.equal(c.rev, 2n);
  assert.deepEqual(lines, []);
});
