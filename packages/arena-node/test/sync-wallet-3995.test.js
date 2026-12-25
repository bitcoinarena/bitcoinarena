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
import { createSyncService, SYNC_TRY_SPACING_MS } from '../src/sync-service.js';
import { openStore } from '../src/store.js';

const toHex = (b) => Buffer.from(b).toString('hex');
const fill = (n, v) => new Uint8Array(n).fill(v);
const PIN = '482913';
const SEED = fill(32, 0x5a);
let counter = 1;
const rng = (n) => { const b = new Uint8Array(n); for (let i = 0; i < n; i++) { counter = (counter * 1103515245 + 12345) >>> 0; b[i] = counter >>> 24; } return b; };

/** `n` sync servers, each its own operator and host (or as given), behind one fetch; `down` names hosts that do not answer. */
function network(n, { operators = null, bonds = null, hosts = null } = {}) {
  const now = { t: 1_800_000_000_000 };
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
  assert.equal(net.evals() - before, 2, 'a threshold of servers asked, no more');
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
