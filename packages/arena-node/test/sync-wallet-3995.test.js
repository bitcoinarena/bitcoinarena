// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PORTABLE WALLET, CLIENT SIDE (kanban #3995, #3930 step 3, spec §24C.1) against real sync services (sync-service.js, step 2) behind a
// fetch: the draw by bond over different operators and hosts; create with name + PIN (2 of 3); sign in; a wrong PIN costs at most three tries (threshold + 1, kanban #4588);
// a name taken; a stranger's record under the name elsewhere; sign-in with one server down, then the re-share to a full set; a new PIN;
// a re-share cut off half way still opens; a locked record opened by the owner key; a server evaluating under another key than it announced.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as S from '../../arena-client/src/sync-crypto.js';
import * as W from '../../arena-client/src/sync-wallet.js';
import { shortWalletOf, wordsFor } from '../../arena-client/src/bip39.js';
import { createSyncService, SYNC_TRY_SPACING_MS } from '../src/sync-service.js';
import { openStore } from '../src/store.js';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';
const SEED = fill(32, 0x5a);
let counter = 1;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

/** `n` sync servers, each its own operator and host (or as given), behind one fetch; `down` names hosts that do not answer. */
function network(n, { operators = null, bonds = null, hosts = null, clock = null } = {}) {
  const now = clock || { t: 1_800_000_000_000 };
  const down = new Set(), failPut = new Set(), calls = [];
  const nodes = [];
  for (let i = 0; i < n; i++) {
    const secret = fill(32, 60 + i);
    const node = { pubkey: schnorr.getPublicKey(secret), secret };
    const oprf = S.oprfKeyPair({ seed: fill(32, 120 + i) });
    const svc = createSyncService({ db: openStore(':memory:'), oprf, node, nowMs: () => now.t, evalsPerAddressHour: 10000, createsPerAddressDay: 10000 });
    const host = hosts ? hosts[i] : `s${i}.sync.example.org`;
    nodes.push({ svc, oprf, node, host, root: `https://${host}`, i });
  }
  const byHost = new Map(nodes.map((x) => [x.host, x]));
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), x = byHost.get(u.hostname), method = init.method || 'GET';
    calls.push(`${method} ${u.hostname}${u.pathname}`);
    if (!x || down.has(u.hostname)) throw new Error('fetch failed');
    if (method === 'PUT' && failPut.has(u.hostname)) throw new Error('fetch failed');
    const body = init.body ? JSON.parse(init.body) : null;
    let r;
    if (method === 'GET' && u.pathname === '/sync/record') r = x.svc.record(u.searchParams.get('id'));
    else if (method === 'POST' && u.pathname === '/sync/eval') r = x.svc.evaluate(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/open') r = x.svc.open(body);
    else if (method === 'PUT' && u.pathname === '/sync/record') r = x.svc.put(body, '203.0.113.9');
    else if (method === 'POST' && u.pathname === '/sync/unlock') r = x.svc.unlock(body);
    else if (method === 'GET' && u.pathname === '/sync/info') r = x.svc.info();
    else r = { status: 404, body: { why: 'no door' } };
    const h = new Map(Object.entries(r.headers || {}));
    return { status: r.status, json: async () => r.body, headers: { get: (k) => h.get(k) ?? null } };
  };
  const rows = nodes.map((x) => ({ node: toHex(x.node.pubkey), operatorId: operators ? operators[x.i] : `op${x.i}`, bondSats: String(bonds ? bonds[x.i] : 100000),
    endpoint: `wss://${x.host}`, oprfPub: toHex(x.oprf.publicKey), announce: x.svc.info().body.announce }));
  const servers = rows.map((r) => W.serverOfRow(r));
  return { nodes, servers, fetcher, down, failPut, calls, now, rows, evals: () => calls.filter((c) => c.endsWith('/sync/eval')).length };
}

test('#3995 the draw: weighted by bond, never two of one operator or one host; too few operators refused by name', () => {
  const net = network(6, { operators: ['a', 'a', 'b', 'c', 'd', 'e'], hosts: ['h0.x.org', 'h1.x.org', 'h2.x.org', 'h2.x.org', 'h4.x.org', 'h5.x.org'], bonds: [100, 100, 100, 100, 100, 100] });
  for (let k = 0; k < 200; k++) {
    const d = W.drawSyncServers(net.servers, { count: 3, random: rng });
    assert.equal(new Set(d.map((s) => s.operatorId)).size, 3);
    assert.equal(new Set(d.map((s) => s.host)).size, 3);
  }
  assert.throws(() => W.drawSyncServers(net.servers, { count: 5, random: rng }), /4 sync servers of different operators and hosts .* 5 are needed/);
  // by bond: 1 : 3 -> about 25 % : 75 %
  const two = network(2, { bonds: [100000, 300000] });
  let heavy = 0; const N = 4000;
  for (let k = 0; k < N; k++) if (W.drawSyncServers(two.servers, { count: 1 })[0].node === two.servers[1].node) heavy++;
  console.log(`  MEASURED #3995 draw: bond 3x drawn ${(100 * heavy / N).toFixed(1)} % of ${N} (expected 75 %)`);
  assert.ok(heavy / N > 0.71 && heavy / N < 0.79);
});

test('#3995 an announcement is checked by the page: a bad signature, another oprf key or a refused endpoint drops the row', () => {
  const net = network(1);
  const r = net.rows[0];
  assert.ok(W.serverOfRow(r));
  assert.equal(W.serverOfRow({ ...r, oprfPub: toHex(fill(32, 1)) }), null);
  assert.equal(W.serverOfRow({ ...r, node: toHex(fill(32, 2)) }), null);
  assert.equal(W.serverOfRow({ ...r, announce: r.announce.slice(0, -2) + (r.announce.endsWith('00') ? '01' : '00') }), null);
  assert.equal(W.serverOfRow({ ...r, endpoint: 'http://127.0.0.1:9000' }), null);
  assert.ok(W.serverOfRow({ ...r, endpoint: 'http://127.0.0.1:9000' }, { localOk: true }), 'a devnet page takes local endpoints');
});

test('#3995 create with name + PIN (2 of 3 over different operators), sign in anywhere: the seed back, the tries forgiven, nothing to re-share', async () => {
  const net = network(5);
  const steps = [];
  const c = await W.createPortableWallet({ name: 'Alice.W', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng, onStep: (s) => steps.push(s) });
  assert.equal(c.set.length, 3); assert.equal(c.rev, 2n);
  const held = net.servers.filter((s) => c.set.includes(s.node));
  for (const s of held) {
    const st = net.nodes.find((x) => toHex(x.node.pubkey) === s.node).svc.record(toHex(S.lookupId(s.nodeKey, 'alice.w')));
    assert.deepEqual(st.body, { exists: true, rev: '2', threshold: 2, count: 3, locked: false });
  }
  const before = net.evals();
  const got = await W.signInPortableWallet({ name: 'alice.w', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  console.log(`  MEASURED #3995 sign-in: ${net.evals() - before} evaluations for 2 of 3; set ${got.set.map((n) => n.slice(0, 8)).join(',')}`);
  assert.deepEqual(got.seed, SEED);
  assert.deepEqual(got.set, c.set);
  assert.equal(got.needsReshare, false);
  // kanban #6131: every holder of the name is asked, the wallet's own set included - its maker chose that set, so it excuses nobody
  assert.equal(net.evals() - before, 3, 'every holder asked, once');
  // the tries were forgiven by the opens: a manual evaluation now is try 1
  const x = net.nodes.find((n) => toHex(n.node.pubkey) === c.set[0]);
  const id = S.lookupId(x.node.pubkey, 'alice.w');
  assert.equal(x.svc.evaluate({ id: toHex(id), blinded: toHex(S.blindPin(PIN, id, x.oprf.publicKey).blinded) }, '1.1.1.1').body.tries_left, 9);
});

test('#3995 a wrong PIN costs at most three tries in all (threshold + 1, kanban #4588); a name somebody holds cannot be created again; bad inputs refused by name', async () => {
  const net = network(4);
  await W.createPortableWallet({ name: 'bob', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const before = net.evals();
  await assert.rejects(W.signInPortableWallet({ name: 'bob', pin: '000000', servers: net.servers, fetcher: net.fetcher }), (e) => e.message === 'Wrong username or password.' && e.code === W.SIGNIN_CODE.WRONG);
  // kanban #4588: no server refuses a wrong PIN (none can test one alone); the page asks threshold + 1 holders before it says so
  assert.equal(net.evals() - before, 3);
  await assert.rejects(W.signInPortableWallet({ name: 'nobody', pin: PIN, servers: net.servers, fetcher: net.fetcher }), (e) => /no wallet with this username/.test(e.message) && e.code === W.SIGNIN_CODE.NO_WALLET);
  await assert.rejects(W.createPortableWallet({ name: 'bob', pin: '999999', seed: fill(32, 1), servers: net.servers, fetcher: net.fetcher, random: rng }), /taken/);
  await assert.rejects(W.createPortableWallet({ name: 'bo', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher }), /3 to 32/);
  await assert.rejects(W.createPortableWallet({ name: 'carol', pin: '12345', seed: SEED, servers: net.servers, fetcher: net.fetcher }), /at least 6/);
  await assert.rejects(W.createPortableWallet({ name: 'carol', pin: PIN, seed: SEED, threshold: 3, count: 3, servers: net.servers, fetcher: net.fetcher }), /re-shared safely/);
});

test('#3995 a stranger\'s record under the same name at another server (a higher rev) does not stop the sign-in', async () => {
  const net = network(5);
  const c = await W.createPortableWallet({ name: 'dave', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const other = net.nodes.find((x) => !c.set.includes(toHex(x.node.pubkey)));
  const id = S.lookupId(other.node.pubkey, 'dave');
  const sk = fill(32, 3), owner = S.ownerKeyOf(fill(32, 4));
  const rec = { id, rev: 9, threshold: 2, count: 3, index: 1, authPub: S.authKeyOf(fill(64, 5), id).pub, ownerPub: owner.pub, encShare: fill(60, 6), blob: fill(40, 7) };
  void sk;
  assert.equal(other.svc.put({ record: toHex(S.encodeSyncRecord(rec, { signer: S.SIGNER_OWNER, secret: owner.secret })) }, '9.9.9.9').status, 201);
  const got = await W.signInPortableWallet({ name: 'dave', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED);
  assert.equal(got.rev, 2n);
});

test('#3995 one server down: sign-in from the other two, then the re-share to a full set with a new K; a later sign-in needs nothing more', async () => {
  const net = network(5);
  const c = await W.createPortableWallet({ name: 'erin', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const gone = net.servers.find((s) => s.node === c.set[0]);
  net.down.add(gone.host);
  const a = await W.signInPortableWallet({ name: 'erin', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(a.seed, SEED);
  assert.equal(a.needsReshare, true);
  assert.deepEqual(a.missing, [gone.node]);
  const r = await W.resharePortableWallet({ name: 'erin', pin: PIN, signedIn: a, servers: net.servers, fetcher: net.fetcher, random: rng });
  assert.equal(r.failed, null);
  assert.equal(r.rev, 3n);
  assert.equal(r.set.length, 3);
  assert.ok(!r.set.includes(gone.node), 'the server gone is not in the new set');
  assert.equal(r.set.filter((n) => c.set.includes(n)).length, 2, 'the two that answered are kept');
  const b = await W.signInPortableWallet({ name: 'erin', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  console.log(`  MEASURED #3995 re-share: rev ${a.rev} -> ${b.rev}, set ${c.set.map((n) => n.slice(0, 6))} -> ${b.set.map((n) => n.slice(0, 6))}, needsReshare ${b.needsReshare}`);
  assert.equal(b.rev, 3n); assert.equal(b.needsReshare, false); assert.deepEqual(b.seed, SEED);
  // the server comes back with its old rev 2 share: the newest rev still wins
  net.down.delete(gone.host);
  const c2 = await W.signInPortableWallet({ name: 'erin', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.equal(c2.rev, 3n);
});

test('#3995 a new PIN by re-share: the old PIN opens nothing, the new one opens the wallet', async () => {
  const net = network(4);
  await W.createPortableWallet({ name: 'frank', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const a = await W.signInPortableWallet({ name: 'frank', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  const r = await W.resharePortableWallet({ name: 'frank', pin: PIN, newPin: 'correct horse battery', signedIn: a, servers: net.servers, fetcher: net.fetcher, random: rng });
  assert.equal(r.failed, null);
  await assert.rejects(W.signInPortableWallet({ name: 'frank', pin: PIN, servers: net.servers, fetcher: net.fetcher }), (e) => e.code === W.SIGNIN_CODE.WRONG);
  const b = await W.signInPortableWallet({ name: 'frank', pin: 'correct horse battery', servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(b.seed, SEED);
});

test('#3995 a re-share cut off after its first write still opens (the new or the old rev holds a threshold at every step)', async () => {
  for (let cut = 0; cut < 3; cut++) {
    const net = network(5);
    const c = await W.createPortableWallet({ name: 'gina', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
    const a = await W.signInPortableWallet({ name: 'gina', pin: PIN, servers: net.servers, fetcher: net.fetcher });
    // a new PIN rewrites all three; the write number `cut` + 1 fails (its host refuses every PUT)
    let puts = 0;
    const f = async (url, init = {}) => {
      if ((init.method || 'GET') === 'PUT' && JSON.parse(init.body).record.length > 800 && ++puts === cut + 1) throw new Error('fetch failed');
      return net.fetcher(url, init);
    };
    const r = await W.resharePortableWallet({ name: 'gina', pin: PIN, newPin: '7654321', signedIn: a, servers: net.servers, fetcher: f, random: rng });
    assert.ok(r.failed, 'the cut write is reported');
    let ok = null;
    for (const pin of [PIN, '7654321']) { try { ok = await W.signInPortableWallet({ name: 'gina', pin, servers: net.servers, fetcher: net.fetcher }); break; } catch { /* the other PIN */ } }
    assert.ok(ok, `cut at write ${cut + 1}: still opens`);
    assert.deepEqual(ok.seed, SEED);
    void c;
  }
});

test('#3995 a record locked by ten wrong tries is opened by the owner key (the seed), then the PIN signs in', async () => {
  const net = network(3);
  const c = await W.createPortableWallet({ name: 'hank', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const x = net.nodes.find((n) => toHex(n.node.pubkey) === c.set[0]);
  const id = S.lookupId(x.node.pubkey, 'hank');
  for (let i = 0; i < 10; i++) {
    if (i >= 5) net.now.t += SYNC_TRY_SPACING_MS[i - 5];
    assert.equal(x.svc.evaluate({ id: toHex(id), blinded: toHex(S.blindPin('000000', id, x.oprf.publicKey).blinded) }, '8.8.8.8').status, 200);
  }
  net.now.t += 61_000;
  assert.equal(x.svc.record(toHex(id)).body.locked, true);
  const u = await W.unlockPortableWallet({ name: 'hank', seed: SEED, servers: net.servers, fetcher: net.fetcher, nowMs: () => net.now.t });
  assert.deepEqual(u.map((r) => r.ok), [true]);
  assert.equal(x.svc.record(toHex(id)).body.locked, false);
  const got = await W.signInPortableWallet({ name: 'hank', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED);
});

test('#3995 a server that evaluates under another key than it announced is skipped (its proof fails), the others open', async () => {
  const net = network(4);
  const c = await W.createPortableWallet({ name: 'ivy', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  // the page's list names another oprf key for one holder than the key it evaluates with
  const liar = c.set[0];
  const servers = net.servers.map((s) => (s.node === liar ? { ...s, oprfPub: S.oprfKeyPair({ seed: fill(32, 250) }).publicKey } : s));
  const got = await W.signInPortableWallet({ name: 'ivy', pin: PIN, servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED);
  assert.ok(!got.opened.has(liar));
});

test('#4532 testnet: a census of 2 operators creates 2 of 2 only when the page asks for it (fewOk); signs in; the default is refused as before', async () => {
  const net = network(4, { operators: ['ours', 'ours', 'ours', 'other'] });
  await assert.rejects(W.createPortableWallet({ name: 'tina', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng }),
    (e) => e.code === W.SAVE_CODE.FEW_SERVERS && /^Not enough backup nodes are online/.test(e.message) && /2 sync servers of different operators and hosts .* 3 are needed/.test(e.detail));
  const c = await W.createPortableWallet({ name: 'tina', pin: 'abcdef', seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng, fewOk: true });
  // (#4531: 2 of 3 over three hosts now comes first, one operator allowed on testnet)
  assert.equal(c.threshold, 2); assert.equal(c.count, 3); assert.equal(c.set.length, 3);
  const got = await W.signInPortableWallet({ name: 'tina', pin: 'abcdef', servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED); assert.equal(got.needsReshare, false);
  // a census with enough operators still gets the default, fewOk or not
  const big = network(5);
  const d = await W.createPortableWallet({ name: 'tom', pin: PIN, seed: SEED, servers: big.servers, fetcher: big.fetcher, random: rng, fewOk: true });
  assert.equal(d.count, 3);
});

test('#4532 a sync server is asked at the https address its key was verified at, and counts on that host', () => {
  const net = network(2, { hosts: ['seat-host.tail1.ts.net', 'seat-host.tail1.ts.net'] });
  const verified = new Map([[net.servers[0].node, 'https://seat1.testnet.example.org'], [net.servers[1].node, 'wss://seat2.testnet.example.org']]);
  const at = W.atVerifiedAddress(net.servers, verified);
  assert.equal(at[0].root, 'https://seat1.testnet.example.org'); assert.equal(at[0].host, 'seat1.testnet.example.org');
  assert.equal(at[1].host, 'seat2.testnet.example.org');
  assert.equal(W.atVerifiedAddress(net.servers, new Map())[0].host, 'seat-host.tail1.ts.net');
  assert.equal(W.atVerifiedAddress(net.servers, new Map([[net.servers[0].node, 'http://evil.example.org']]))[0].host, 'seat-host.tail1.ts.net');
});

test('#4532 testnet: one operator on many hosts still makes 2 of 2 on two hosts (fewOk), marked as one operator; never without fewOk', async () => {
  const net = network(3, { operators: ['ours', 'ours', 'ours'] });
  await assert.rejects(W.createPortableWallet({ name: 'uma', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng }), (e) => /3 are needed/.test(e.detail));
  const c = await W.createPortableWallet({ name: 'uma', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng, fewOk: true });
  assert.equal(c.count, 3); assert.equal(c.sameOperator, true);   // #4531: 2 of 3 when three hosts are there
  assert.equal(new Set(net.servers.filter((s) => c.set.includes(s.node)).map((s) => s.host)).size, 3, 'three hosts');
  const got = await W.signInPortableWallet({ name: 'uma', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED);
});

test('#4531 testnet: one operator on three hosts makes 2 of 3 (one seat may be down), and the wallet opens with one of the three down', async () => {
  const net = network(3, { operators: ['ours', 'ours', 'ours'] });
  const c = await W.createPortableWallet({ name: 'vera', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng, fewOk: true });
  assert.equal(c.count, 3); assert.equal(c.threshold, 2); assert.equal(c.sameOperator, true);
  net.down.add(net.nodes[0].host);
  const got = await W.signInPortableWallet({ name: 'vera', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual(got.seed, SEED);
});

// kanban #5186 (owner playtest 2026-12-16: the login page showed "opening the share at <a node's host>" - "versteht keiner"): every step and
// every error a player reads is plain words - no shares, sync servers, revs, thresholds, censuses, node ids or host names; the technical
// detail goes with it (onStep's second argument, an error's .detail) for the console only
const JARGON_5186 = /\bshares?\b|sync server|\brev\b|threshold|census|placeholder|evaluat|SYNC_|\.example\.org|[0-9a-f]{16}/i;
test('#5186 create, sign in, a wrong password, a name not there: every text a player reads is plain words; the hosts only in the detail', async () => {
  const net = network(5);
  const steps = [], details = [];
  const onStep = (t, d) => { steps.push(t); if (d) details.push(d); };
  await W.createPortableWallet({ name: 'plain.words', pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng, onStep });
  await W.signInPortableWallet({ name: 'plain.words', pin: PIN, servers: net.servers, fetcher: net.fetcher, onStep });
  const errors = [];
  for (const run of [() => W.signInPortableWallet({ name: 'plain.words', pin: '000000', servers: net.servers, fetcher: net.fetcher }),
    () => W.signInPortableWallet({ name: 'nobody.here', pin: PIN, servers: net.servers, fetcher: net.fetcher }),
    () => W.createPortableWallet({ name: 'plain.words', pin: PIN, seed: fill(32, 1), servers: net.servers, fetcher: net.fetcher, random: rng }),
    () => W.createPortableWallet({ name: 'too.few', pin: PIN, seed: SEED, servers: net.servers.slice(0, 2), fetcher: net.fetcher, random: rng })]) {
    try { await run(); errors.push('(no error)'); } catch (e) { errors.push(e.message); }
  }
  console.log(`  MEASURED #5186 steps: ${JSON.stringify(steps)}\n  errors: ${JSON.stringify(errors)}\n  console details: ${details.length}`);
  assert.deepEqual(steps.slice(0, 2), ['Checking that your username is free…', 'Preparing your encrypted backup (1 of 3)…']);
  assert.ok(steps.includes('Saving your encrypted backup (3 of 3)…'));
  assert.ok(steps.includes('Looking for your wallet…') && steps.some((t) => /^Loading your wallet \(backup 1 of \d\)…$/.test(t)));
  for (const t of [...steps, ...errors]) assert.ok(!JARGON_5186.test(t), `plain words: "${t}"`);
  // the words of the form: "Username", "Password" (kanban #4531)
  assert.deepEqual(errors.slice(0, 3), ['Wrong username or password.', 'There is no wallet with this username. Check the username, or create a new wallet.',
    'This username is already taken. Please choose another one.']);
  assert.match(errors[3], /^Not enough backup nodes are online right now/);
  assert.ok(details.some((d) => /opening the share at s\d\.sync\.example\.org/.test(d)) && details.some((d) => /writing share 1 of 3 to s\d\.sync\.example\.org/.test(d)), 'the hosts in the detail');
});

test('#5186 every seat at its limit of new records for this address (429): the player is told that, not "a backup node did not answer"', async () => {
  const net = network(5);
  const limited = async (url, init = {}) => {
    if ((init.method || 'GET') === 'PUT' && new URL(url).pathname === '/sync/record') {
      const h = new Map([['retry-after', '3600']]);
      return { status: 429, json: async () => ({ why: 'too many new records from this address' }), headers: { get: (k) => h.get(k) ?? null } };
    }
    return net.fetcher(url, init);
  };
  const details = [];
  let err = null;
  try { await W.createPortableWallet({ name: 'limited.here', pin: PIN, seed: SEED, servers: net.servers, fetcher: limited, random: rng, onStep: (t, d) => { if (d) details.push(d); } }); } catch (e) { err = e; }
  console.log(`  MEASURED #5186 limited: "${err && err.message}" (${err && err.code}); detail: ${err && err.detail}`);
  assert.equal(err && err.code, W.SAVE_CODE.LIMITED);
  assert.equal(err.message, 'Too many new wallets were created from your internet connection recently. Please try again in about 60 minutes.');   // kanban #5193: retry-after 3600
  assert.match(err.detail, /too many new records from this address/);
  // one seat at its limit, the others take it: the wallet is made (a replacement drawn)
  let first = true;
  const oneLimited = async (url, init = {}) => {
    if (first && (init.method || 'GET') === 'PUT' && new URL(url).pathname === '/sync/record') { first = false; return { status: 429, json: async () => ({ why: 'too many new records from this address' }), headers: { get: () => null } }; }
    return net.fetcher(url, init);
  };
  const c = await W.createPortableWallet({ name: 'limited.once', pin: PIN, seed: SEED, servers: net.servers, fetcher: oneLimited, random: rng });
  assert.equal(c.set.length, 3);
});

// kanban #5193 (measured on the live login page 2026-12-16 17:42Z: 7 of 9 seats answered 429 "too many new records from this address"): the
// player is told the limit and the seats' soonest wait, also when some seats were silent besides; a wait unknown says "later"
test('#5193 the limit of new records per address: said with the soonest wait, and when most refusals were it among silent seats', async () => {
  const net = network(7, { operators: Array(7).fill('op') });
  const hosts = net.nodes.map((x) => x.host);
  const withLimits = ({ limited, silent = new Set(), wait = (h) => '3600' }) => async (url, init = {}) => {
    const u = new URL(url), h = u.hostname, method = init.method || 'GET';
    if (silent.has(h) && method === 'PUT') throw new Error('fetch failed');
    if (limited.has(h) && method === 'PUT' && u.pathname === '/sync/record') {
      const hd = new Map(wait(h) === null ? [] : [['retry-after', wait(h)]]);
      return { status: 429, json: async () => ({ why: 'too many new records from this address' }), headers: { get: (k) => hd.get(k) ?? null } };
    }
    return net.fetcher(url, init);
  };
  const create = async (fetcher, name) => { try { await W.createPortableWallet({ name, pin: PIN, seed: SEED, servers: net.servers, fetcher, random: rng, fewOk: true }); return null; } catch (e) { return e; } };
  // every seat at its limit, different waits: the soonest one is named
  const waits = new Map(hosts.map((h, i) => [h, String(600 + 300 * i)]));
  let e = await create(withLimits({ limited: new Set(hosts), wait: (h) => waits.get(h) }), 'limit.waits');
  assert.equal(e && e.code, W.SAVE_CODE.LIMITED);
  const named = Number(/in about (\d+) minutes/.exec(e.message)[1]);
  assert.ok(named >= 10 && named <= 10 + 5 * 7, `a wait in minutes from the seats' answers: ${e.message}`);
  assert.match(e.detail, /\d+ of \d+ refusals were the limit of new records per address/);
  // five at the limit, two silent: the limit is still what the player reads (before: "A backup node did not answer")
  e = await create(withLimits({ limited: new Set(hosts.slice(0, 5)), silent: new Set(hosts.slice(5)) }), 'limit.mixed');
  assert.equal(e && e.code, W.SAVE_CODE.LIMITED, `mixed: ${e && e.message}`);
  assert.match(e.message, /Too many new wallets .* Please try again in about 60 minutes\./);
  // no retry-after: "later"
  e = await create(withLimits({ limited: new Set(hosts), wait: () => null }), 'limit.nowait');
  assert.equal(e.message, 'Too many new wallets were created from your internet connection recently. Please try again later.');
  // most seats silent, one at the limit: that is not the reason the player is given
  e = await create(withLimits({ limited: new Set(hosts.slice(0, 1)), silent: new Set(hosts.slice(1)) }), 'limit.silent');
  assert.notEqual(e && e.code, W.SAVE_CODE.LIMITED, `mostly silent: ${e && e.message}`);
  // the words for the waits
  assert.equal(W.limitedSay(30), 'Too many new wallets were created from your internet connection recently. Please try again in about a minute.');
  assert.match(W.limitedSay(2400), /in about 40 minutes\.$/);
  assert.match(W.limitedSay(86400), /in about 24 hours\.$/);
  assert.match(W.limitedSay(null), /again later\.$/);
});

// kanban #6131, #6132: records other people put under the same name - strangers, or a second player creating at the same moment
const rnd = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));
function sharedNames(n) {
  const sv = Array.from({ length: n }, () => {
    const secret = rnd(32), pubkey = schnorr.getPublicKey(secret), oprf = S.oprfKeyPair();
    return { svc: createSyncService({ db: new DatabaseSync(':memory:'), oprf, node: { pubkey, secret } }),
      row: { node: toHex(pubkey), nodeKey: pubkey, operatorId: 'one', bondSats: 635000n, oprfPub: oprf.publicKey, atMs: 1 } };
  });
  sv.sort((a, b) => (a.row.node < b.row.node ? -1 : 1));   // as syncServersFrom answers
  sv.forEach((s, i) => { s.row.root = `https://s${i}.example`; s.row.host = `s${i}.example`; });
  const evals = [];   // the server of every evaluation
  const fetcher = async (url, init = {}) => {
    const u = new URL(url), i = Number(u.hostname.slice(1, u.hostname.indexOf('.'))), { svc } = sv[i], body = init.body ? JSON.parse(init.body) : null;
    await new Promise((r) => setTimeout(r, Math.random() * 3));   // so that two creations really run into each other
    if (u.pathname === '/sync/eval') evals.push(i);
    const r = u.pathname === '/sync/record' ? (body ? svc.put(body, 'p') : svc.record(u.searchParams.get('id')))
      : u.pathname === '/sync/eval' ? svc.evaluate(body, 'p') : u.pathname === '/sync/open' ? svc.open(body) : svc.forget(body, 'p');
    return { status: r.status, headers: new Headers(r.headers || {}), json: async () => r.body };
  };
  const servers = sv.map((s) => s.row);
  const create = async (pin) => {
    const seed = rnd(32);
    try { return { seed: toHex(seed), made: await W.createPortableWallet({ name: 'alice', pin, seed, servers, fewOk: true, fetcher }) }; }
    catch (e) { return { seed: toHex(seed), code: e.code }; }
  };
  const signIn = async (pin) => {
    const from = evals.length;
    let r;
    try { r = { seed: toHex((await W.signInPortableWallet({ name: 'alice', pin, servers, fetcher })).seed) }; } catch (e) { r = { code: e.code }; }
    const asked = evals.slice(from);
    assert.equal(new Set(asked).size, asked.length, 'no server is asked twice in one sign-in');
    return { ...r, evals: asked.length };
  };
  // a stranger's records (own owner keys, random shares) at up to `most` servers outside `set`
  const squat = (set, { rev = 1000, most = 3, owners = 1, threshold = 2, count = 3 } = {}) => {
    const keys = Array.from({ length: owners }, () => S.ownerKeyOf(rnd(32)));
    let k = 0;
    for (const s of sv) {
      if (k === most || set.includes(s.row.node)) continue;
      const o = keys[k % owners]; k++;
      const id = S.lookupId(s.row.nodeKey, 'alice'), noise = () => rnd(32);
      const record = S.encodeSyncRecord({ version: S.SYNC_RECORD_VERSION, id, rev, threshold, count, index: ((k - 1) % count) + 1,
        authPub: S.recordAuthKeyOf(noise(), id).pub, ownerPub: o.pub, encShare: S.maskShare(rnd(64), id, noise()), blob: fill(300, 7) }, { signer: S.SIGNER_OWNER, secret: o.secret });
      assert.equal(s.svc.put({ record: toHex(record) }, 'stranger').status, 201);
    }
    assert.equal(k, most);
  };
  return { create, signIn, squat, fetcher, servers };
}

for (const [what, shape] of [
  ['three records at a higher rev', {}],
  ['eleven records of one key at a higher rev', { most: 11 }],
  ['eleven records of eleven keys at a higher rev', { most: 11, owners: 11 }],
  ['eleven records at the same rev', { most: 11, rev: 2 }],
  ['eleven records of a 5 of 5 shape', { most: 11, threshold: 5, count: 5 }],
]) {
  test(`#6131 strangers put ${what} under the name: the right password opens the wallet, a wrong one is refused`, async (t) => {
    const N = sharedNames(14), a = await N.create(PIN);
    N.squat(a.made.set, shape);
    const right = await N.signIn(PIN), wrong = await N.signIn('wrong-pass');
    t.diagnostic(`right: ${right.seed ? 'opens' : right.code}, ${right.evals} evaluations; wrong: ${wrong.code}, ${wrong.evals} evaluations`);
    assert.equal(right.seed, a.seed);
    assert.equal(wrong.code, 'wrong-name-or-pin');
  });
}

test('#6131 a wallet alone under its name: a wrong password still costs three tries', async () => {
  const N = sharedNames(14);
  await N.create(PIN);
  const wrong = await N.signIn('wrong-pass');
  assert.deepEqual([wrong.code, wrong.evals], ['wrong-name-or-pin', 3]);
});

test('#6132 two people create one name at the same moment with their own passwords: both wallets open (20 rounds)', async (t) => {
  let both = 0;
  for (let k = 0; k < 20; k++) {
    const N = sharedNames(14);
    const [a, b] = await Promise.all([N.create(PIN), N.create('other-password')]);
    if (!(a.made && b.made)) continue;
    both++;
    assert.equal((await N.signIn(PIN)).seed, a.seed, `round ${k}: the first`);
    assert.equal((await N.signIn('other-password')).seed, b.seed, `round ${k}: the second`);
  }
  t.diagnostic(`both told created in ${both} of 20 rounds`);
  assert.ok(both > 0, 'no round had two creations');
});

test('#6131 same name AND same password by two people, with and without strangers\' records: stopped, neither wallet opens (#4748)', async (t) => {
  let both = 0;
  for (let k = 0; k < 20; k++) {
    const N = sharedNames(14);
    const [a, b] = await Promise.all([N.create(PIN), N.create(PIN)]);
    if (!(a.made && b.made)) continue;
    both++;
    if (k % 2) N.squat([...a.made.set, ...b.made.set], { most: 4, rev: k % 4 === 1 ? 2 : 1000 });
    assert.equal((await N.signIn(PIN)).code, 'two-wallets', `round ${k}`);
  }
  t.diagnostic(`both told created in ${both} of 20 rounds`);
  assert.ok(both > 0, 'no round had two creations');
});

// wallets that really open under a password, each made on servers of its own (`at`: indexes) - as somebody who guessed a password makes them;
// signIn says where /sync/open was called and with which time limit every evaluation was asked
function planted(t) {
  const N = sharedNames(14);
  t.mock.method(AbortSignal, 'timeout', (ms) => { const signal = new AbortController().signal; signal.ms = ms; return signal; });
  const createOn = async (pin, at) => {
    const seed = rnd(32);
    const made = await W.createPortableWallet({ name: 'alice', pin, seed, servers: at.map((i) => N.servers[i]), fewOk: true, fetcher: N.fetcher });
    return { seed: toHex(seed), nodes: made.set };
  };
  const nodeAt = (i) => N.servers[i].node;
  const signIn = async (pin, { locked = [], silent = [] } = {}) => {
    const opened = [], evals = [];
    const fetcher = async (url, init = {}) => {
      const u = new URL(url), i = Number(u.hostname.slice(1, u.hostname.indexOf('.')));
      if (u.pathname === '/sync/open') opened.push(nodeAt(i));
      if (u.pathname === '/sync/eval') {
        evals.push({ node: nodeAt(i), ms: init.signal.ms });
        if (silent.includes(i)) throw new Error('timed out');
      }
      const r = await N.fetcher(url, init);
      if (u.pathname !== '/sync/record' || !locked.includes(i)) return r;
      const b = await r.json();
      return { ...r, json: async () => ({ ...b, locked: true }) };
    };
    let out;
    try { out = { seed: toHex((await W.signInPortableWallet({ name: 'alice', pin, servers: N.servers, fetcher })).seed) }; } catch (e) { out = { code: e.code }; }
    assert.equal(new Set(evals.map((e) => e.node)).size, evals.length, 'no server is asked twice in one sign-in');
    return { ...out, opened, evals };
  };
  return { createOn, signIn, nodeAt };
}

test('#6131 five wallets planted under guessed passwords: /sync/open only at the servers of the wallet returned, and at every wallet that opened when it ends in two-wallets', async (t) => {
  const N = planted(t);
  const first = await N.createOn(PIN, [0, 1, 2]);
  const guesses = ['guess-one', 'guess-two', PIN, 'guess-four', 'guess-five'];
  const made = [];
  for (const [k, guess] of guesses.entries()) made.push(await N.createOn(guess, [3 + 2 * k, 4 + 2 * k]));
  const both = await N.signIn(PIN);
  assert.equal(both.code, 'two-wallets');
  assert.deepEqual([...both.opened].sort(), [...first.nodes, ...made[2].nodes].sort(), 'both wallets that opened have their tries back, nobody else');
  // a password that opens none of them but the owner's own
  const M = planted(t);
  const own = await M.createOn(PIN, [0, 1, 2]);
  for (const [k, guess] of ['guess-one', 'guess-two', 'guess-three', 'guess-four', 'guess-five'].entries()) await M.createOn(guess, [3 + 2 * k, 4 + 2 * k]);
  const right = await M.signIn(PIN);
  assert.equal(right.seed, own.seed);
  assert.ok(right.opened.length >= 2, 'the tries are forgiven at the own servers');
  assert.equal(new Set(right.opened).size, right.opened.length, 'each server is opened once');
  assert.deepEqual(right.opened.filter((n) => !own.nodes.includes(n)), []);
});

for (const [what, mineAt, locked] of [
  ['one own server is locked', [0, 3, 4], [4]],
  ['the own wallet is 2 of 2', [0, 3], []],
]) {
  test(`#6131 a second wallet under the same password while ${what}: two-wallets, never the stranger's seed`, async (t) => {
    const N = planted(t);
    const one = await N.createOn(PIN, [1, 2]);
    const two = await N.createOn(PIN, mineAt);
    const r = await N.signIn(PIN, { locked });
    assert.deepEqual([r.code, r.seed], ['two-wallets', undefined]);
    assert.deepEqual([...r.opened].sort(), [...one.nodes, ...two.nodes].filter((n) => !locked.map(N.nodeAt).includes(n)).sort());
  });
}

test('#6131 every evaluation of a sign-in is waited for 4 s: a silent server costs that and no more', async (t) => {
  const N = planted(t);
  const mine = await N.createOn(PIN, [1, 2, 3]);
  await N.createOn('guess-one', [4, 5]);
  const r = await N.signIn(PIN, { silent: [1] });
  assert.equal(r.seed, mine.seed);
  assert.ok(r.evals.some((e) => e.node === N.nodeAt(1)) && r.evals.length >= 5, 'the silent one and the holders outside the wallet were asked');
  assert.deepEqual([...new Set(r.evals.map((e) => e.ms))], [4000]);
});

// kanban #6131, third step. `lockAt`: ten wrong tries at one server, as anybody who knows the name can make them
function lockAt(net, i, name) {
  const x = net.nodes[i], id = S.lookupId(x.node.pubkey, name);
  for (let k = 0; k < 10; k++) {
    if (k >= 5) net.now.t += SYNC_TRY_SPACING_MS[k - 5];
    assert.equal(x.svc.evaluate({ id: toHex(id), blinded: toHex(S.blindPin('000000', id, x.oprf.publicKey).blinded) }, '8.8.8.8').status, 200);
  }
  net.now.t += 61_000;
  assert.equal(x.svc.record(toHex(id)).body.locked, true);
}
const memStore = () => { const m = new Map(); return { m, get: (k) => m.get(k) ?? null, set: (k, v) => { m.set(k, v); return true; }, del: (k) => { m.delete(k); } }; };
const UNREAD_SAY = "This name's records could not be read. Please sign in with your 12 or 24 words.";
/** The owner's 3 of 5 on the servers 0..4 and a stranger's 2 of 3 under the same name and password on 5, 6 and 7. */
async function ownAndPlanted(name) {
  const net = network(8);
  const make = (seed, at, threshold) => W.createPortableWallet({ name, pin: PIN, seed, servers: at.map((i) => net.servers[i]), threshold, count: at.length, fetcher: net.fetcher, random: rng });
  await make(SEED, [0, 1, 2, 3, 4], 3);
  await make(fill(32, 0x33), [5, 6, 7], 2);
  net.calls.length = 0;
  const signIn = async (mark = null) => {
    try { return { seed: toHex((await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher, mark })).seed) }; }
    catch (e) { return { code: e.code, say: e.message, detail: e.detail }; }
  };
  const byWords = () => W.unlockPortableWallet({ name, seed: SEED, servers: net.servers, fetcher: net.fetcher, nowMs: () => net.now.t });
  const opens = () => net.calls.filter((c) => c.endsWith('/sync/open')).length;
  return { net, signIn, byWords, opens };
}

test('#6131 a wallet of a stranger that names the owner\'s servers in its own set: they are asked all the same, two-wallets', async () => {
  const net = network(5), other = network(5);
  await W.createPortableWallet({ name: 'ivy', pin: PIN, seed: SEED, servers: net.servers.slice(2), fetcher: net.fetcher, random: rng });
  // the stranger's blob names all five; only his shares at 0 and 1 stand under the name
  await W.createPortableWallet({ name: 'ivy', pin: PIN, seed: fill(32, 0x33), servers: other.servers, threshold: 2, count: 5, fetcher: other.fetcher, random: rng });
  for (const i of [0, 1]) net.nodes[i].svc = other.nodes[i].svc;
  net.calls.length = 0;
  await assert.rejects(W.signInPortableWallet({ name: 'ivy', pin: PIN, servers: net.servers, fetcher: net.fetcher }), (e) => e.code === W.SIGNIN_CODE.TWO_WALLETS);
  assert.deepEqual(asksOf(net, '/sync/open').sort(), [0, 1, 2, 3, 4], 'both wallets opened: each has its tries back');
  assert.equal(net.evals(), 5, 'every holder once');
});

test('#6131 every own server locked and a planted wallet under the right password: it opens and says unread; after the words the mark opens the own one', async () => {
  const N = await ownAndPlanted('jan');
  for (const i of [0, 1, 2, 3, 4]) lockAt(N.net, i, 'jan');
  const got = await W.signInPortableWallet({ name: 'jan', pin: PIN, servers: N.net.servers, fetcher: N.net.fetcher });
  assert.deepEqual([toHex(got.seed), got.unread], [toHex(fill(32, 0x33)), true]);
  // the owner's words open the own records again, never the stranger's; his wallet still answers to the password: the mark the words leave
  // says which of the two is the owner's (ruled: after the words the next password sign-in works)
  const u = await N.byWords();
  assert.deepEqual([u.length, u.filter((r) => r.ok).length], [5, 5]);
  const after = await N.signIn(W.walletMarkOf(SEED));
  assert.deepEqual([after.code, after.seed], [undefined, toHex(SEED)]);
});

/** A stranger's records under `name` at the servers `at` (his own owner keys, random shares). */
function junk(net, at, name, { rev = 1000, threshold = 2, count = 3, index = (k) => (k % count) + 1 } = {}) {
  const owner = S.ownerKeyOf(rnd(32));
  for (const [k, i] of at.entries()) {
    const x = net.nodes[i], id = S.lookupId(x.node.pubkey, name);
    const record = S.encodeSyncRecord({ version: S.SYNC_RECORD_VERSION, id, rev, threshold, count, index: index(k),
      authPub: S.recordAuthKeyOf(rnd(32), id).pub, ownerPub: owner.pub, encShare: S.maskShare(rnd(64), id, rnd(32)), blob: fill(300, 7) }, { signer: S.SIGNER_OWNER, secret: owner.secret });
    assert.equal(x.svc.put({ record: toHex(record) }, 'stranger').status, 201);
  }
}
/** `times` sign-ins of the right password on new devices (all servers, no mark), a day apart: what each answered. */
async function newDevices(net, name, times) {
  const out = [];
  for (let k = 0; k < times; k++) {
    net.now.t += 86_400_000;
    try { const r = await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher }); out.push({ seed: toHex(r.seed), unread: r.unread }); }
    catch (e) { out.push({ code: e.code }); }
  }
  return out;
}
const recordAt = (net, i, name) => net.nodes[i].svc.record(toHex(S.lookupId(net.nodes[i].node.pubkey, name))).body;
const range = (from, to) => Array.from({ length: to - from }, (_, k) => from + k);

test('#6131 a stranger without the password puts 20 junk records under the name and locks them all: the owner\'s password opens his wallet', async () => {
  const net = network(23);
  await W.createPortableWallet({ name: 'tess', pin: PIN, seed: SEED, servers: net.servers.slice(0, 3), fetcher: net.fetcher, random: rng });
  const shapes = [{ rev: 2 }, { rev: 1000 }, { threshold: 3, count: 5 }, { threshold: 5, count: 5 }, { rev: 2, threshold: 2, count: 2 }];
  for (const [k, shape] of shapes.entries()) junk(net, range(3 + 4 * k, 7 + 4 * k), 'tess', shape);
  for (const i of range(3, 23)) lockAt(net, i, 'tess');
  const [got] = await newDevices(net, 'tess', 1);
  assert.deepEqual([got.code, got.seed], [undefined, toHex(SEED)]);
});

test('#6131 two locked junk records under the name: ten sign-ins on new devices open, no own server gets locked', async () => {
  const net = network(5);
  await W.createPortableWallet({ name: 'uma', pin: PIN, seed: SEED, servers: net.servers.slice(0, 3), fetcher: net.fetcher, random: rng });
  junk(net, [3, 4], 'uma');
  for (const i of [3, 4]) lockAt(net, i, 'uma');
  const got = await newDevices(net, 'uma', 12);
  assert.deepEqual(got, got.map(() => ({ seed: toHex(SEED), unread: true })));
  assert.deepEqual([0, 1, 2].map((i) => recordAt(net, i, 'uma').locked), [false, false, false]);
});

test('#6131 the stranger\'s records stay locked after the owner\'s words: the password opens by this browser\'s mark, a fresh browser opens too and says unread', async () => {
  const N = await ownAndPlanted('kai');
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7]) lockAt(N.net, i, 'kai');
  assert.equal((await N.signIn()).code, 'locked', 'all locked and nothing opens: as before');
  assert.equal((await N.byWords()).filter((r) => r.ok).length, 5);
  const store = memStore();
  assert.equal(W.keepWalletMark({ name: 'Kai', store, seed: SEED, random: rng }), true);
  const mark = W.keptWalletMark({ name: 'kai', store });
  assert.equal(mark, W.walletMarkOf(SEED));
  const text = JSON.stringify([...store.m]);
  for (const secret of [toHex(SEED), toHex(S.ownerKeyOf(SEED).pub), PIN, 'kai']) assert.ok(!text.includes(secret), 'the mark is one-way and names nobody');
  assert.equal((await N.signIn(mark)).seed, toHex(SEED));
  assert.ok(N.opens() >= 3, 'the tries are forgiven again');
  const fresh = await W.signInPortableWallet({ name: 'kai', pin: PIN, servers: N.net.servers, fetcher: N.net.fetcher });
  assert.deepEqual([toHex(fresh.seed), fresh.unread], [toHex(SEED), true]);
  W.forgetWalletMark({ name: 'kai', store });
  assert.equal(W.keptWalletMark({ name: 'kai', store }), null);
});

test('#6131 a browser that keeps the mark of one wallet takes no other under this name', async () => {
  const net = network(3);
  await W.createPortableWallet({ name: 'lea', pin: PIN, seed: fill(32, 0x33), servers: net.servers, fetcher: net.fetcher, random: rng });
  net.calls.length = 0;
  await assert.rejects(W.signInPortableWallet({ name: 'lea', pin: PIN, servers: net.servers, fetcher: net.fetcher, mark: W.walletMarkOf(SEED) }), (e) => e.code === W.SIGNIN_CODE.UNREAD && e.message === UNREAD_SAY);
  assert.deepEqual(asksOf(net, '/sync/open').sort(), [0, 1, 2], 'the password was right for the wallet that opened: its tries are back');
});

test('#6131 the own wallet with two of five locked opens as before', async () => {
  const net = network(5);
  await W.createPortableWallet({ name: 'mia', pin: PIN, seed: SEED, servers: net.servers, threshold: 3, count: 5, fetcher: net.fetcher, random: rng });
  for (const i of [1, 3]) lockAt(net, i, 'mia');
  assert.deepEqual((await W.signInPortableWallet({ name: 'mia', pin: PIN, servers: net.servers, fetcher: net.fetcher })).seed, SEED);
});

// kanban #6131, fourth step: a planted wallet that stays unlocked under the same password. The mark says which wallet is the owner's
const hostOf = (call) => Number(/ s(\d+)\./.exec(call)[1]);
const asksOf = (net, path) => net.calls.filter((c) => c.endsWith(path)).map(hostOf);
/** Re-share the wallet held on the servers `at` among them alone: its rev goes from 2 to 3. */
async function bumpRev(net, name, at) {
  const servers = at.map((i) => net.servers[i]);
  const signedIn = await W.signInPortableWallet({ name, pin: PIN, servers, fetcher: net.fetcher });
  const r = await W.resharePortableWallet({ name, pin: PIN, signedIn, servers, fetcher: net.fetcher, random: rng, nowMs: () => net.now.t });
  assert.deepEqual([r.rev, r.failed], [3n, null]);
}

for (const [what, name, bumped] of [['an equal', 'ned', null], ['a higher', 'ole', [5, 6, 7]], ['a lower', 'pia', [0, 1, 2, 3, 4]]]) {
  test(`#6131 a planted wallet at ${what} rev under the same password: the mark opens the owner's wallet, without it two-wallets`, async () => {
    const N = await ownAndPlanted(name);
    if (bumped) await bumpRev(N.net, name, bumped);
    N.net.calls.length = 0;
    const bare = await N.signIn();
    assert.deepEqual([bare.code, bare.seed], ['two-wallets', undefined]);
    assert.deepEqual(asksOf(N.net, '/sync/open').sort(), [0, 1, 2, 3, 4, 5, 6, 7]);
    // the planted wallet's servers first in the list as well: at an equal rev it is then the one that opens first
    for (const order of [[0, 1, 2, 3, 4, 5, 6, 7], [5, 6, 7, 0, 1, 2, 3, 4]]) {
      N.net.calls.length = 0;
      const got = await W.signInPortableWallet({ name, pin: PIN, servers: order.map((i) => N.net.servers[i]), fetcher: N.net.fetcher, mark: W.walletMarkOf(SEED) });
      assert.deepEqual(got.seed, SEED);
      const asked = asksOf(N.net, '/sync/eval');
      assert.deepEqual([asked.length, new Set(asked).size], [8, 8], 'every holder once');
      const opened = asksOf(N.net, '/sync/open');
      assert.ok(opened.length >= 3, 'the tries are forgiven at the own servers');
      assert.deepEqual(opened.filter((i) => i > 4), [], 'the planted wallet is forgiven nothing');
    }
  });
}

test('#6131 the mark is kept and only the planted wallet answers, or the own one is locked: records-unread, the opened one forgiven', async () => {
  const silent = await ownAndPlanted('quin');
  for (const i of [0, 1, 2, 3, 4]) silent.net.down.add(`s${i}.sync.example.org`);
  const a = await silent.signIn(W.walletMarkOf(SEED));
  assert.deepEqual([a.code, a.seed, a.say], ['records-unread', undefined, UNREAD_SAY]);
  assert.deepEqual([asksOf(silent.net, '/sync/eval'), asksOf(silent.net, '/sync/open')], [[5, 6, 7], [5, 6, 7]]);

  const locked = await ownAndPlanted('rosa');
  for (const i of [0, 1, 2, 3, 4]) lockAt(locked.net, i, 'rosa');
  locked.net.calls.length = 0;
  const b = await locked.signIn(W.walletMarkOf(SEED));
  assert.deepEqual([b.code, b.seed, b.say], ['records-unread', undefined, UNREAD_SAY]);
  assert.match(b.detail, /5 locked.*3 of 5/);
  assert.deepEqual([asksOf(locked.net, '/sync/eval'), asksOf(locked.net, '/sync/open')], [[5, 6, 7], [5, 6, 7]]);
});

test('#6131 the re-share after a sign-in beside a planted wallet writes the owner\'s records over his own servers only', async () => {
  const N = await ownAndPlanted('sven');
  await bumpRev(N.net, 'sven', [5, 6, 7]);
  const theirs = () => [5, 6, 7].map((i) => N.net.nodes[i].svc.record(toHex(S.lookupId(N.net.nodes[i].node.pubkey, 'sven'))).body);
  const before = theirs();
  const mark = W.walletMarkOf(SEED);
  const signedIn = await W.signInPortableWallet({ name: 'sven', pin: PIN, servers: N.net.servers, fetcher: N.net.fetcher, mark });
  N.net.calls.length = 0;
  const r = await W.resharePortableWallet({ name: 'sven', pin: PIN, signedIn, servers: N.net.servers, fetcher: N.net.fetcher, random: rng, nowMs: () => N.net.now.t });
  assert.deepEqual([r.rev, r.failed], [3n, null]);
  const written = N.net.calls.filter((c) => c.startsWith('PUT ')).map(hostOf);
  assert.deepEqual([...new Set(written)].sort(), [0, 1, 2, 3, 4]);
  assert.deepEqual(theirs(), before);
  assert.equal((await N.signIn(mark)).seed, toHex(SEED));
});

test('#6131 two re-shares with one seat down each, then 25 sign-ins on new devices: all open, the old records are never asked', async () => {
  const net = network(8), name = 'vera';
  await W.createPortableWallet({ name, pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const stale = [];
  for (let k = 0; k < 2; k++) {
    const signedIn = await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher });
    const gone = net.servers.findIndex((s) => signedIn.set.includes(s.node));
    net.down.add(net.nodes[gone].host); stale.push(gone);
    const again = await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher });
    const r = await W.resharePortableWallet({ name, pin: PIN, signedIn: again, servers: net.servers, fetcher: net.fetcher, random: rng, nowMs: () => net.now.t });
    assert.deepEqual([r.rev, r.failed], [BigInt(3 + k), null]);
    net.down.delete(net.nodes[gone].host);
  }
  assert.deepEqual(stale.map((i) => recordAt(net, i, name).rev), ['2', '3'], 'two old records, each alone at its rev');
  net.calls.length = 0;
  const got = await newDevices(net, name, 25);
  assert.deepEqual(got, got.map(() => ({ seed: toHex(SEED), unread: undefined })));
  assert.deepEqual(asksOf(net, '/sync/eval').filter((i) => stale.includes(i)), [], 'no try at a record that cannot make a wallet');
});

test('#6131 a re-share cut off after its first write, three servers in all: the next sign-in re-shares over the lone newer record too', async () => {
  const net = network(3), name = 'wim';
  await W.createPortableWallet({ name, pin: PIN, seed: SEED, servers: net.servers, fetcher: net.fetcher, random: rng });
  const a = await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher });
  let puts = 0;
  const cut = async (url, init = {}) => {
    if (init.method === 'PUT' && ++puts > 1) throw new Error('fetch failed');
    return net.fetcher(url, init);
  };
  const half = await W.resharePortableWallet({ name, pin: PIN, signedIn: a, servers: net.servers, fetcher: cut, random: rng, nowMs: () => net.now.t });
  assert.ok(half.failed);
  const b = await W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher });
  assert.deepEqual([b.seed, b.rev, b.needsReshare], [SEED, 2n, true]);
  const r = await W.resharePortableWallet({ name, pin: PIN, signedIn: b, servers: net.servers, fetcher: net.fetcher, random: rng, nowMs: () => net.now.t });
  assert.deepEqual([r.rev, r.failed, r.set.length], [4n, null, 3]);
  assert.deepEqual([0, 1, 2].map((i) => recordAt(net, i, name).rev), ['4', '4', '4']);
});

test('#6131 two different wallets open: every sign-in stops, and the owner\'s servers keep their tries', async () => {
  const N = await ownAndPlanted('xaver');
  const got = await newDevices(N.net, 'xaver', 12);
  assert.deepEqual(got, got.map(() => ({ code: 'two-wallets' })));
  // ten tries in all at a server: without the tries given back they would be locked here
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => recordAt(N.net, i, 'xaver').locked), [false, false, false, false, false]);
});

test('#6131 a stop with a mark gives the tries back to the wallet that opened', async () => {
  const net = network(3), name = 'yara';
  await W.createPortableWallet({ name, pin: PIN, seed: fill(32, 0x33), servers: net.servers, fetcher: net.fetcher, random: rng });
  for (let k = 0; k < 12; k++) {
    net.now.t += 86_400_000;
    await assert.rejects(W.signInPortableWallet({ name, pin: PIN, servers: net.servers, fetcher: net.fetcher, mark: W.walletMarkOf(SEED) }), (e) => e.code === W.SIGNIN_CODE.UNREAD);
  }
  assert.deepEqual([0, 1, 2].map((i) => recordAt(net, i, name).locked), [false, false, false]);
});

// kanban #6131: A RE-SHARE THAT BREAKS OFF NEVER COSTS THE OWNER HIS WALLET - the order of the writes and what a refusing member does
const revsOf = (net, name) => net.servers.map((_, i) => { const r = recordAt(net, i, name); return r.exists ? r.rev + (r.locked ? 'L' : '') : '-'; }).join(' ');
const indexOfNode = (net, node) => net.servers.findIndex((s) => s.node === node);
const later = async (net, name, pin = PIN) => { net.now.t += 86400000; try { return await W.signInPortableWallet({ name, pin, servers: net.servers, fetcher: net.fetcher }); } catch (e) { return { code: e.code }; } };
const again = (net, name, r, more = {}) => W.resharePortableWallet({ name, pin: PIN, signedIn: r, servers: net.servers, fetcher: net.fetcher, random: rng, nowMs: () => net.now.t, ...more });
const makeOn = (net, name, count = 3, threshold = 2) => W.createPortableWallet({ name, pin: PIN, seed: SEED, servers: net.servers.slice(0, count), count, threshold, fetcher: net.fetcher, random: rng });
/** The write of a real record (rev >= 2; placeholders are not counted) `hit` says so about fails: 'silent', 'refused' or 'lost' (it arrives, its answer does not). */
function failingWrites(real, hit, mode = 'silent') {
  let n = 0;
  return async (url, init = {}) => {
    if (init.method !== 'PUT' || S.decodeSyncRecord(Buffer.from(JSON.parse(init.body).record, 'hex')).rev < 2n || !hit(++n, new URL(url).hostname)) return real(url, init);
    if (mode === 'refused') return { status: 403, json: async () => ({ why: 'no' }), headers: { get: () => null } };
    if (mode === 'lost') await real(url, init);
    throw new Error('fetch failed');
  };
}
async function cutReshare(net, name, r, hit, mode, more) {
  const real = net.fetcher;
  net.fetcher = failingWrites(real, hit, mode);
  try { return await again(net, name, r, more); } catch (e) { return { threw: e.code }; } finally { net.fetcher = real; }
}
/** A stranger's record under the name at server `i`, which lost what it held. */
function strangerAt(net, i, name, rev = 1000, threshold = 2, count = 3, blank = network(i + 1, { clock: net.now })) {
  net.nodes[i].svc = blank.nodes[i].svc;
  junk(net, [i], name, { rev, threshold, count });
}

test('#6131 a server of the set gone for good, one write fails in each of two re-shares: the password still opens', async () => {
  const net = network(6), name = 'anna';
  const m = await makeOn(net, name);
  net.down.add(net.nodes[indexOfNode(net, m.set[0])].host);
  const s1 = await later(net, name); assert.deepEqual(s1.seed, SEED);
  const last = net.nodes[indexOfNode(net, m.set[2])].host;
  await cutReshare(net, name, s1, (n, host) => host === last);
  const s2 = await later(net, name); assert.deepEqual(s2.seed, SEED, revsOf(net, name));
  await cutReshare(net, name, s2, (n) => n >= 2);
  const s3 = await later(net, name); assert.deepEqual(s3.seed, SEED, revsOf(net, name));
});

test('#6131 the middle server of the set lost its data and a stranger wrote there: the re-share replaces it, the set is full again', async () => {
  const net = network(6), name = 'bert';
  const m = await makeOn(net, name);
  const c = indexOfNode(net, m.set[1]);
  strangerAt(net, c, name);
  const s1 = await later(net, name); assert.deepEqual(s1.seed, SEED);
  const r1 = await again(net, name, s1);
  assert.equal(r1.failed, null, revsOf(net, name));
  assert.equal(r1.written.length, 3);
  assert.ok(!r1.set.includes(m.set[1]), 'another server in its place');
  const s2 = await later(net, name); assert.deepEqual(s2.seed, SEED, revsOf(net, name));
  assert.equal(s2.needsReshare, false);
});

test('#6131 a stranger locked the middle record, the write to its replacement fails: the password still opens', async () => {
  const net = network(4), name = 'cleo';
  const m = await makeOn(net, name);
  lockAt(net, indexOfNode(net, m.set[1]), name);
  const s1 = await later(net, name); assert.deepEqual(s1.seed, SEED);
  await cutReshare(net, name, s1, (n, host) => host === net.nodes[3].host);
  const s2 = await later(net, name); assert.deepEqual(s2.seed, SEED, revsOf(net, name));
});

// kanban #6131: records somebody planted under the name, all with one blob. A wallet writes at most `count` records with one blob, so no
// more are joined, whatever share numbers they claim - the joins are counted, not the time
for (const [what, index] of [['in turn', undefined], ['mostly the same ones', (k) => (k === 36 ? 5 : (k % 4) + 1)]]) {
  test(`37 planted records of one owner, share numbers ${what}: a few joins, and the wallet opens`, async () => {
    const net = network(40); await makeOn(net, 'alice');
    junk(net, range(3, 40), 'alice', { rev: 1000, threshold: 5, count: 5, ...(index ? { index } : {}) });
    const real = globalThis.crypto.subtle.decrypt; let opens = 0;
    globalThis.crypto.subtle.decrypt = function (...a) { if (++opens > 200) throw new Error('too many joins'); return real.apply(this, a); };
    let got; try { got = await W.signInPortableWallet({ name: 'alice', pin: PIN, servers: net.servers, fetcher: net.fetcher }); }
    finally { globalThis.crypto.subtle.decrypt = real; }
    assert.deepEqual(got.seed, SEED);
    assert.ok(opens <= 40, `${opens} decrypts`);
  });
}

// kanban #6131: records that were not judged (locked, or waiting) and could be the player's own wallet decide before a stranger's records
const tryAt = (net, i, name, k) => { const x = net.nodes[i], id = S.lookupId(x.node.pubkey, name); for (let j = 0; j < k; j++) assert.equal(x.svc.evaluate({ id: toHex(id), blinded: toHex(S.blindPin('000000', id, x.oprf.publicKey).blinded) }, '8.8.8.8').status, 200); };
for (const [what, states, code] of [['locked', ['lock', 'lock', 'lock'], 'LOCKED'], ['waiting', ['wait', 'wait', 'wait'], 'WAIT'], ['one locked, two waiting', ['lock', 'wait', 'wait'], 'WAIT']]) {
  test(`right password, own records ${what}, three planted records: not "wrong"`, async () => {
    const net = network(6); await makeOn(net, 'alice'); junk(net, [3, 4, 5], 'alice');
    states.forEach((st, i) => (st === 'lock' ? lockAt(net, i, 'alice') : tryAt(net, i, 'alice', 5)));
    await assert.rejects(W.signInPortableWallet({ name: 'alice', pin: PIN, servers: net.servers, fetcher: net.fetcher }), (e) => e.code === W.SIGNIN_CODE[code]);
  });
}

test('a wrong password with one own record locked, fewer than the threshold: "wrong"', async () => {
  const net = network(3); await makeOn(net, 'alice'); lockAt(net, 0, 'alice');
  await assert.rejects(W.signInPortableWallet({ name: 'alice', pin: '000000', servers: net.servers, fetcher: net.fetcher }), (e) => e.code === W.SIGNIN_CODE.WRONG);
});

// kanban #6131: the words ask every record there is, so one answer proves that this wallet has a record under the name
test('unlock with every record asked: the owner is taken, another wallet\'s words are refused', async () => {
  const net = network(3); await makeOn(net, 'alice');
  const own = await W.unlockPortableWallet({ name: 'alice', seed: SEED, servers: net.servers, fetcher: net.fetcher, every: true, nowMs: () => net.now.t });
  assert.deepEqual(own.map((u) => u.ok), [true, true, true]);
  net.now.t += 1000;
  const other = await W.unlockPortableWallet({ name: 'alice', seed: fill(32, 0x77), servers: net.servers, fetcher: net.fetcher, every: true, nowMs: () => net.now.t });
  assert.deepEqual(other.map((u) => u.ok), [false, false, false]);
});

// kanban #6131: the login page's "words" button, its own handler run with stubs. The words of another wallet typed while the name field still
// holds this name (the browser fills it in) change no mark: the mark is kept only once a server took this wallet's unlock under the name
async function wordsGo(net, store, { name, seed }) {
  const VP = readFileSync(new URL('../../arena-client/src/verify-page.js', import.meta.url), 'utf8');
  const from = VP.indexOf("  $('words-go').onclick"), to = VP.indexOf('  // LOGIN WITH NOSTR');
  assert.ok(from > 0 && to > from, 'the handler found');
  const els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, { value: id === 'name' ? name : '' }); return els.get(id); };
  let unlocking; const forgot = [];
  const env = { $, refusal: null, seedFromPhrase: () => ({ ok: true, seed }), say: () => {}, typedNwc: () => ({ uri: null }), nwc: null, stateBad: () => {}, store,
    W: { ...W, forgetAccountServers: (o) => { forgot.push(o.name); return W.forgetAccountServers(o); }, unlockPortableWallet: (o) => W.unlockPortableWallet({ ...o, fetcher: net.fetcher, nowMs: () => net.now.t }) },
    signed: (s, how, u) => { unlocking = u; }, servers: async () => net.servers };
  new Function(...Object.keys(env), VP.slice(from, to))(...Object.values(env));
  net.now.t += 1000; $('words-go').onclick(); await unlocking;
  return { forgot, mark: W.keptWalletMark({ name, store }) };
}
for (const [what, words, down, kept] of [['of another wallet', fill(32, 0x77), false, false], ['of this wallet', SEED, false, true], ['of this wallet, no server answering', SEED, true, false]]) {
  test(`words ${what} typed with this name: the mark ${kept ? 'is kept' : 'stays as it was'}, the right password signs in`, async () => {
    const net = network(3); await makeOn(net, 'alice'); const store = memStore();
    if (words === SEED) W.keepWalletMark({ name: 'alice', store, seed: fill(32, 0x33) });   // an older mark, to see the change
    else W.keepWalletMark({ name: 'alice', store, seed: SEED });
    const before = W.keptWalletMark({ name: 'alice', store });
    if (down) for (const x of net.nodes) net.down.add(x.host);
    const r = await wordsGo(net, store, { name: 'alice', seed: words });
    assert.equal(r.mark, kept ? W.walletMarkOf(SEED) : before);
    assert.deepEqual(r.forgot, kept ? ['alice'] : []);
    net.down.clear();
    if (words === SEED && !kept) return;
    const got = await W.signInPortableWallet({ name: 'alice', pin: PIN, servers: net.servers, fetcher: net.fetcher, mark: r.mark });
    assert.deepEqual(got.seed, SEED);
  });
}

test('unlock with every record asked: the owner is said at the first ok, not after a server that hangs', async () => {
  const net = network(3); await makeOn(net, 'alice');
  let release; const gate = new Promise((x) => { release = x; });
  let told; const first = new Promise((x) => { told = x; });
  const fetcher = async (url, init) => { if (new URL(url).hostname === net.nodes[0].host) await gate; return net.fetcher(url, init); };
  let done = false;
  const all = W.unlockPortableWallet({ name: 'alice', seed: SEED, servers: net.servers, fetcher, every: true, nowMs: () => net.now.t, onOwner: () => told() }).then((u) => { done = true; return u; });
  await first;
  assert.equal(done, false);
  release();
  assert.deepEqual((await all).map((u) => u.ok), [true, true, true]);
});

/** kanban #6131: what a sign-in says - the wallet it opened, or the code and words of its error. */
const saidBy = async (net, name, pin = PIN) => {
  try { const r = await W.signInPortableWallet({ name, pin, servers: net.servers, fetcher: net.fetcher }); return `OPENED ${toHex(r.seed)}`; } catch (e) { return `${e.code}: ${e.message}`; }
};
const ownAt = (net, at, name, o = {}) => W.createPortableWallet({ name, pin: PIN, seed: SEED, servers: at.map((i) => net.servers[i]), fetcher: net.fetcher, random: rng, ...o });
/** A stranger who knows only the name reads a public record and writes copies naming its owner key and blob, signed by auth keys of his own. */
function authCopies(net, from, at, name) {
  const v = net.nodes[from], vid = S.lookupId(v.node.pubkey, name);
  const ev = v.svc.evaluate({ id: toHex(vid), blinded: toHex(S.blindPin('zzzzzz', vid, v.oprf.publicKey).blinded) }, '8.8.8.8');
  const r = S.decodeSyncRecord(new Uint8Array(Buffer.from(ev.body.record, 'hex')));
  for (const [k, i] of at.entries()) {
    const x = net.nodes[i], id = S.lookupId(x.node.pubkey, name), auth = S.recordAuthKeyOf(rnd(32), id);
    const rec = S.encodeSyncRecord({ version: S.SYNC_RECORD_VERSION, id, rev: r.rev, threshold: r.threshold, count: r.count, index: (k % r.count) + 1,
      authPub: auth.pub, ownerPub: r.ownerPub, encShare: S.maskShare(rnd(64), id, rnd(32)), blob: r.blob }, { signer: S.SIGNER_AUTH, secret: auth.secret });
    assert.equal(x.svc.put({ record: toHex(rec) }, 'stranger').status, 201, 'the server takes it for a free id');
  }
}

test('kanban #6131: three auth-signed copies asked before my own records: my password opens my wallet', async () => {
  const net = network(6); await ownAt(net, [3, 4, 5], 'alice'); authCopies(net, 3, [0, 1, 2], 'alice');
  assert.equal(await saidBy(net, 'alice'), `OPENED ${toHex(SEED)}`);
});

test('kanban #6131: one auth-signed copy asked before my own records, two after the first of mine: my password opens my wallet', async () => {
  const net = network(6); await ownAt(net, [2, 4, 5], 'alice'); authCopies(net, 2, [0, 1, 3], 'alice');
  assert.equal(await saidBy(net, 'alice'), `OPENED ${toHex(SEED)}`);
});

test('kanban #6131: 2 of 2, one own record locked, three planted: the right password is not told wrong', async () => {
  const net = network(20); const c = await ownAt(net, [0], 'alice', { servers: net.servers.slice(0, 2), fewOk: true }); assert.equal(c.count, 2);
  lockAt(net, 0, 'alice'); junk(net, [3, 4, 5], 'alice');
  assert.match(await saidBy(net, 'alice'), /^locked: /);
});

test('kanban #6131: two of my three servers silent, three planted: the right password is not told wrong; all answering, a wrong one is', async () => {
  const net = network(6); await ownAt(net, [0, 1, 2], 'alice'); junk(net, [3, 4, 5], 'alice');
  assert.equal(await saidBy(net, 'alice', '000000'), 'wrong-name-or-pin: Wrong username or password.');
  net.down.add(net.nodes[0].host); net.down.add(net.nodes[1].host);
  assert.equal(await saidBy(net, 'alice'), `records-unread: ${SILENT_SAY}`);
});

// kanban #6131: the login page's own "words" handler and its own signed(), on a clock the test moves (the page's timers and the door waits)
const SILENT_SAY = "Either the password is wrong, or nodes with this name's records do not answer. Try again in a minute, or sign in with your 12 or 24 words.";
const pageCut = (VP, from, to) => { const a = VP.indexOf(from), b = VP.indexOf(to); assert.ok(a > 0 && b > a, `found ${from}`); return VP.slice(a, b); };
const pageSrc = () => readFileSync(new URL('../../arena-client/src/verify-page.js', import.meta.url), 'utf8');
function fakeClock(t) {
  let now = 0; const due = [];
  const set = (fn, ms) => { due.push({ at: now + ms, fn }); };
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };
  const to = async (at) => {
    for (;;) { await settle(); due.sort((a, b) => a.at - b.at); if (!due.length || due[0].at > at) break; const d = due.shift(); now = d.at; d.fn(); }
    now = at; await settle();
  };
  t.mock.method(AbortSignal, 'timeout', (ms) => { const c = new AbortController(); set(() => c.abort(), ms); return c.signal; });
  return { set, to };
}
async function wordsSignIn(t, net, { dead = [], listAt = 0 } = {}) {
  const VP = pageSrc(), clock = fakeClock(t), store = memStore(), sent = []; let moved = false;
  const src = pageCut(VP, '  const signed = async', '  // EVERY STEP OF A SIGN-IN') + pageCut(VP, "  $('words-go').onclick", '  // LOGIN WITH NOSTR');
  const els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, { value: id === 'name' ? 'alice' : '' }); return els.get(id); };
  const fetcher = (url, init = {}) => {
    const u = new URL(url);
    if (dead.some((i) => net.nodes[i].host === u.hostname)) return new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('timed out'))));
    if (u.pathname === '/sync/unlock') sent.push(u.hostname);
    return net.fetcher(url, init);
  };
  const env = { $, refusal: null, seedFromPhrase: () => ({ ok: true, seed: SEED }), say: () => {}, typedNwc: () => ({ uri: null }), nwc: null, stateBad: () => {}, store,
    W: { ...W, unlockPortableWallet: (o) => W.unlockPortableWallet({ ...o, fetcher, nowMs: () => net.now.t }) },
    servers: () => new Promise((res) => clock.set(() => res(net.servers), listAt)), setTimeout: clock.set,
    nostrIn: null, seedMade: null, hex: toHex, newWalletMs: 0, seed: null, rememberKv: null, pocket: null, redirectMode: false, checked: null,
    goNodeSite: () => { moved = true; }, runApp: () => { moved = true; } };
  new Function(...Object.keys(env), src)(...Object.values(env));
  net.now.t += 1000; $('words-go').onclick();
  return { to: clock.to, sent, moved: () => moved, mark: () => W.keptWalletMark({ name: 'alice', store }) };
}

test('kanban #6131: words with one dead server: the probe gives up after 3 s and the page moves on', async (t) => {
  const net = network(3); await makeOn(net, 'alice');
  const r = await wordsSignIn(t, net, { dead: [0] });
  await r.to(2999);
  assert.deepEqual([r.sent.length, r.moved()], [2, false]);
  await r.to(3000);
  assert.equal(r.moved(), true);
});

test('kanban #6131: words with a slow server list: the unlock is still sent before the page moves on', async (t) => {
  const net = network(3); await makeOn(net, 'alice');
  const r = await wordsSignIn(t, net, { listAt: 6000 });
  await r.to(5999);
  assert.deepEqual([r.sent.length, r.moved()], [0, false]);
  await r.to(6000);
  assert.deepEqual([r.sent.length, r.moved(), r.mark()], [3, true, W.walletMarkOf(SEED)]);
});

test('kanban #6131: words with no server list: the page moves on after 8 s', async (t) => {
  const net = network(3); await makeOn(net, 'alice');
  const r = await wordsSignIn(t, net, { listAt: 60000 });
  await r.to(7999);
  assert.equal(r.moved(), false);
  await r.to(8000);
  assert.equal(r.moved(), true);
});

test('kanban #6131: words with a list at once and servers that hang after their probe: the page moves on 4 s after the list', async (t) => {
  const net = network(3); await makeOn(net, 'alice');
  const real = net.fetcher; net.fetcher = (url, init) => (new URL(url).pathname === '/sync/unlock' ? new Promise(() => {}) : real(url, init));
  const r = await wordsSignIn(t, net, { listAt: 1000 });
  await r.to(4999);
  assert.equal(r.moved(), false);
  await r.to(5000);
  assert.equal(r.moved(), true);
});

// kanban #6131: the page's own sign-in handler with servers kept on this device - the silent case is said once, no second round of tries
test('kanban #6131: silent nodes with kept servers: the true words are shown, no try spent again, the next try asks all servers', async () => {
  const net = network(6); await ownAt(net, [0, 1, 2], 'alice'); junk(net, [3, 4, 5], 'alice');
  net.down.add(net.nodes[0].host); net.down.add(net.nodes[1].host);
  const els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, { value: { name: 'alice', pin: PIN }[id] || '' }); return els.get(id); };
  let asked = 0, forgot = 0, shown = null;
  const step = () => {};
  const env = { $, refusal: null, typedNwc: () => ({ uri: null }), nwc: null, stateOk: () => {}, stateBad: (x) => { shown = x; }, store: memStore(),
    stepsList: () => ({ step, fail: step, done: step }), mayHoldShares: () => null, localOk: false, servers: async () => net.servers,
    W: { ...W, keptAccountServers: () => net.servers, forgetAccountServers: () => { forgot++; },
      signInPortableWallet: (o) => { asked++; return W.signInPortableWallet({ ...o, fetcher: net.fetcher }); } },
    SIGNIN_PROBE_MS: 4000, SIGNIN_LIMIT_MS: 90000, signed: () => { shown = 'OPENED'; } };
  new Function(...Object.keys(env), pageCut(pageSrc(), "  $('signin').onclick", '  // ONE CREATION AT A TIME'))(...Object.values(env));
  await $('signin').onclick();
  assert.deepEqual([shown, asked, forgot], [SILENT_SAY, 1, 1]);
});

test('kanban #6131: two planted locked records: a wrong password is told both, that it may be wrong or the wallet locked', async () => {
  const net = network(5); await ownAt(net, [0, 1, 2], 'alice'); junk(net, [3, 4], 'alice'); lockAt(net, 3, 'alice'); lockAt(net, 4, 'alice');
  net.now.t += 30 * 86400e3;
  assert.equal(await saidBy(net, 'alice', '000000'), 'locked: Either the password is wrong, or this wallet is locked after too many tries. Check the password, or open the wallet with your 12 or 24 words.');
});

test('kanban #6131: right password, my three records locked, one planted record waits: the lock or the words are named', async () => {
  const net = network(6); await ownAt(net, [0, 1, 2], 'alice'); junk(net, [3, 4, 5], 'alice');
  for (const i of [0, 1, 2]) lockAt(net, i, 'alice');
  tryAt(net, 5, 'alice', 5); for (const s of [0, 1, 2, 3]) { net.now.t += SYNC_TRY_SPACING_MS[s]; tryAt(net, 5, 'alice', 1); }
  const said = await saidBy(net, 'alice');
  assert.match(said, /others have locked this wallet\. Try again .*, or open it with your 12 or 24 words/);
});
test('kanban #6131: my wallet moved, the servers this device keeps are locked: the second press asks the new servers', async () => {
  const net = network(6); await ownAt(net, [0, 1, 2], 'alice');
  net.down.add(net.nodes[0].host); net.down.add(net.nodes[1].host);
  // the third server alone cannot open: move with one server down, twice
  net.down.delete(net.nodes[1].host);
  const all = () => W.signInPortableWallet({ name: 'alice', pin: PIN, servers: net.servers, fetcher: net.fetcher });
  let r = await again(net, 'alice', await all());
  net.down.delete(net.nodes[0].host); net.down.add(net.nodes[1].host);
  r = await again(net, 'alice', await all()); net.down.clear();
  for (const i of [0, 1, 2]) lockAt(net, i, 'alice');
  const els = new Map(), $ = (id) => { if (!els.has(id)) els.set(id, { value: { name: 'alice', pin: PIN }[id] || '' }); return els.get(id); };
  let kept = net.servers.slice(0, 3), shown = null; const step = () => {};
  const env = { $, refusal: null, typedNwc: () => ({ uri: null }), nwc: null, stateOk: () => {}, stateBad: (x) => { shown = x; }, store: memStore(),
    stepsList: () => ({ step, fail: step, done: step }), mayHoldShares: () => null, localOk: false, servers: async () => net.servers,
    W: { ...W, keptAccountServers: () => kept, forgetAccountServers: () => { kept = null; }, keepAccountServers: () => {}, signInPortableWallet: (o) => W.signInPortableWallet({ ...o, fetcher: net.fetcher }),
      resharePortableWallet: async () => ({}) },
    SIGNIN_PROBE_MS: 4000, SIGNIN_LIMIT_MS: 90000, signed: () => { shown = 'OPENED'; } };
  new Function(...Object.keys(env), pageCut(pageSrc(), "  $('signin').onclick", '  // ONE CREATION AT A TIME'))(...Object.values(env));
  for (let k = 0; k < 2; k++) await $('signin').onclick();
  assert.equal(shown, 'OPENED');
});

// #8435: the 12 words' 16 bytes travel sealed in the backup, so another device shows the same 12 words
const ENT = '11'.repeat(16), SHORT = shortWalletOf(fill(16, 0x11));
const signIn = (net, name, pin = PIN) => W.signInPortableWallet({ name, pin, servers: net.servers, fetcher: net.fetcher });
const make = (net, name, more) => W.createPortableWallet({ name, pin: PIN, seed: SHORT.seed, servers: net.servers, fetcher: net.fetcher, random: rng, ...more });
const sameWords = (got, why) => { assert.deepEqual(got.seed, SHORT.seed, why); assert.equal(got.entropy, ENT, why); assert.deepEqual(wordsFor(got.seed, got.entropy), SHORT.words, why); };

test('#8435: name and password made here, signed in elsewhere: the same 12 words; a re-share and a changed password keep them', async () => {
  const net = network(5);
  const c = await make(net, 'gina', { entropy: ENT });
  const a = await signIn(net, 'gina');
  sameWords(a, 'another device');
  net.down.add(net.nodes.find((x) => toHex(x.node.pubkey) === c.set[0]).host);
  const b = await signIn(net, 'gina');
  assert.equal(b.needsReshare, true);
  assert.equal((await W.resharePortableWallet({ name: 'gina', pin: PIN, signedIn: b, servers: net.servers, fetcher: net.fetcher, random: rng })).failed, null);
  const d = await signIn(net, 'gina');
  sameWords(d, 'after the re-share');
  assert.equal((await W.resharePortableWallet({ name: 'gina', pin: PIN, newPin: 'correct horse battery', signedIn: d, servers: net.servers, fetcher: net.fetcher, random: rng })).failed, null);
  sameWords(await signIn(net, 'gina', 'correct horse battery'), 'under the new password');
});

test('#8435: a backup without the words\' bytes opens; a long wallet connection leaves them out and the wallet still opens', async () => {
  const net = network(3);
  await make(net, 'hugo', {});
  const old = await signIn(net, 'hugo');
  assert.deepEqual(old.seed, SHORT.seed); assert.equal(old.entropy, null);
  // a connection that fills the sealed backup up to 1000 of its 1024 bytes
  const bare = JSON.stringify({ v: 1, seed: '0'.repeat(64), set: Array(3).fill('0'.repeat(64)), created: Date.now(), nwc: '' });
  const nwc = 'n'.repeat(1000 - bare.length);
  await make(net, 'ines', { entropy: ENT, nwc });
  const got = await signIn(net, 'ines');
  assert.deepEqual(got.seed, SHORT.seed); assert.equal(got.nwc, nwc); assert.equal(got.entropy, null);
});

test('#8435: bytes that do not give the wallet are never written, and ignored where a backup holds them', async (t) => {
  const net = network(3), wrong = '22'.repeat(16), sealed = [];
  const subtle = globalThis.crypto.subtle, encrypt = subtle.encrypt.bind(subtle);
  let plant = false;
  t.mock.method(subtle, 'encrypt', (alg, key, data) => {
    let j = null; try { j = JSON.parse(new TextDecoder().decode(data)); } catch { /* a share */ }
    if (!j || j.v !== 1) return encrypt(alg, key, data);
    sealed.push(j.entropy ?? null);
    return encrypt(alg, key, plant ? new TextEncoder().encode(JSON.stringify({ ...j, entropy: wrong })) : data);
  });
  await make(net, 'jana', { entropy: wrong });
  assert.deepEqual(sealed, [null], 'not written');
  plant = true;
  await make(net, 'kurt', { entropy: ENT });
  const got = await signIn(net, 'kurt');
  assert.deepEqual(got.seed, SHORT.seed); assert.equal(got.entropy, null, 'not taken from the backup');
});
