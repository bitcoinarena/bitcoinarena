// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #7865: one look for missed entries (missed-entries.js) against peers as stubs; the end-to-end cases are in entry-missed-7865.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttpsServer } from 'node:https';
import { takeMissedEntries, entryIdsDoor, ownDoor, keyByAddress, TAKE_MOST, UNSERVED_MOST, IDS_MOST } from '../src/missed-entries.js';
import { encodeEntryContract, decodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';

const b32n = (n) => new Uint8Array(32).fill(n);
const ROUND = b32n(9), RH = toHex(ROUND);
const HANDOUTS = new Map();   // vssSharesRef hex -> the handout's bytes
function handoutFor() {
  const h = { roundId: ROUND, playerPubkey: randomBytes(32), ephemeralPubkey: b32n(1), needed: 1, commitments: [], shares: [] };
  const ref = handoutId(h);
  HANDOUTS.set(toHex(ref), encodeHandout(h));
  return ref;
}
function entriesFor(n, roundId = ROUND) {
  const all = new Map();
  for (let i = 0; i < n; i++) {
    const c = { roundId, playerPubkey: randomBytes(32), sessionPubkey: b32n(2), stakeCommitment: b32n(3), stakeMsat: 1000000n, feeMsat: 50000n, donationMsat: 0n,
      joinTick: 0, worldSecret: b32n(0), vssSharesRef: handoutFor(), stakePoint: new Uint8Array(33).fill(2), feePreimage: b32n(5),
      stakeLockOutpoint: { txid: b32n(6), outIdx: 0n }, feeLockOutpoint: { txid: b32n(7), outIdx: 1n }, claimKeyAttestationRef: b32n(8) };
    all.set(toHex(entryId(c)), encodeEntryContract(c));
  }
  return all;
}
// peers as stubs: `names[i]` is what peer i names; `old` peers have no /entry-ids; `mute` peers name their ids and then answer nothing; only the ids of
// `real` can be fetched; peers in `lies` say 404 to every entry; `down(i, path)` peers are not reached
function world({ real, names, old = [], mute = [], hangs = () => false, slowMs = 0, clock = { now: 0 }, answer = () => 201, stopped, lies = [], down = () => false }) {
  const held = new Set(), unserved = new Map(), asks = new Map(), posts = [];
  let asked = 0;
  const peers = names.map((_, i) => `http://p${i}`);
  const fetcher = async (url, { signal } = {}) => {
    const u = new URL(url), i = Number(u.hostname.slice(1)), id = u.searchParams.get('id');
    if (down(i, u.pathname)) throw new Error('ECONNREFUSED');
    if (u.pathname === '/entry' ? mute.includes(i) || hangs(++asked) : mute.includes(i) && u.pathname !== '/entry-ids') { asks.set(id, (asks.get(id) || 0) + 1); return new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))); }
    if (slowMs) await new Promise((go) => setTimeout(go, slowMs));
    if (u.pathname === '/entry-ids') return old.includes(i) ? new Response('no such door', { status: 404 }) : new Response(Buffer.concat(names[i].map((x) => Buffer.from(x, 'hex'))));
    if (u.pathname === '/handout') return new Response(HANDOUTS.get(id));
    asks.set(id, (asks.get(id) || 0) + 1);
    return !lies.includes(i) && real.has(id) && names[i].includes(id) ? new Response(real.get(id)) : new Response('no such entry', { status: 404 });
  };
  const door = async (path, body, headers) => {
    posts.push(path);
    assert.equal(headers['x-arena-relayed'], '1');
    const status = answer(path);
    if (path === '/entry' && status === 201) held.add(toHex(entryId(decodeEntryContract(new Uint8Array(body)))));
    return status;
  };
  const look = () => takeMissedEntries({ rid: ROUND, peers, now: () => clock.now, closeMs: 100000n, door, unserved, fetcher, stopped, log: () => {},
    held: (e) => held.has(toHex(e)), voided: () => false, viewOf: async (base) => new Set(names[Number(new URL(base).hostname.slice(1))]) });
  return { held, unserved, asks, posts, look, clock };
}
const falseIds = (n) => Array.from({ length: n }, () => randomBytes(32).toString('hex'));

for (const [label, n, old] of [['by /entry-ids', IDS_MOST, []], ['an older peer, by its view', 5000, [1]]]) {
  test(`#7865 a peer that names ${n} false ids (${label}): bounded, the true one still comes`, async () => {
    const real = entriesFor(1), [id] = real.keys(), w = world({ real, names: [[id], falseIds(n)], old });
    for (let i = 0; i < 12; i++) {
      w.asks.clear();
      await w.look();
      assert.ok(w.asks.size <= TAKE_MOST, `${w.asks.size} asked in one look`);
      if (!i) assert.ok(w.held.has(id), 'the true one comes at the first look');
    }
    assert.deepEqual([...w.unserved.keys()], ['http://p1']);
    assert.equal(w.unserved.get('http://p1').size, UNSERVED_MOST);
    assert.ok([...w.unserved.get('http://p1').values()].every((v) => v <= 2), 'a false id is asked at most twice');
  });
}
test('#7865 a peer without /entry-ids is read by its view, handout posted before the entry', async () => {
  const real = entriesFor(1), [id] = real.keys(), w = world({ real, names: [[id]], old: [0] });
  assert.deepEqual(await w.look(), { asked: 1, answered: 1, lacking: 0 });
  assert.deepEqual(w.posts, ['/handout', '/entry']);
});
test('#7865 an entry the own door refuses is posted in two looks, then no more', async () => {
  const real = entriesFor(1), [id] = real.keys(), w = world({ real, names: [[id]], answer: (path) => (path === '/entry' ? 400 : 201) });
  assert.equal((await w.look()).lacking, 1);
  assert.equal((await w.look()).lacking, 0);
  await w.look();
  assert.equal(w.posts.filter((p) => p === '/entry').length, 2);
  assert.equal(w.asks.get(id), 2);
});
for (const status of [402, 409]) {
  test(`#7865 the own door answers ${status} (just started, the round not seated yet): asked in 32 looks, taken when it is ready, then no more`, async () => {
    let ready = false;
    const real = entriesFor(1), [id] = real.keys(), w = world({ real, names: [[id]], answer: (path) => (path === '/entry' && !ready ? status : 201) });
    for (let i = 0; i < 31; i++) assert.equal((await w.look()).lacking, 1, `look ${i + 1}`);
    ready = true;
    await w.look();
    assert.ok(w.held.has(id));
    const never = world({ real, names: [[id]], answer: (path) => (path === '/entry' ? status : 201) });
    for (let i = 0; i < 40; i++) await never.look();
    assert.equal(never.posts.filter((p) => p === '/entry').length, 32);
  });
}
for (const [label, handout, entry] of [['429', 201, 429], ['503', 201, 503], ['refused after its handout got 429', 429, 409]]) {
  test(`#7865 the own door answers ${label}: the entry comes again at every look and is taken when the door is free`, async () => {
    let free = false;
    const real = entriesFor(1), [id] = real.keys(), w = world({ real, names: [[id]], answer: (path) => (free ? 201 : path === '/entry' ? entry : handout) });
    for (let i = 0; i < 4; i++) assert.equal((await w.look()).lacking, 1);
    free = true;
    assert.equal((await w.look()).lacking, 0);
    assert.ok(w.held.has(id));
  });
}
test('#7865 600 lacking entries: 256 a look, all there after three', async () => {
  const real = entriesFor(600), w = world({ real, names: [[...real.keys()], [...real.keys()]] });
  assert.equal((await w.look()).lacking, 600 - TAKE_MOST);
  await w.look();
  assert.equal((await w.look()).lacking, 0);
  assert.equal(w.held.size, 600);
});
test('#7865 at the entry close and after it nothing is asked or posted', async () => {
  const real = entriesFor(1), [id] = real.keys(), w = world({ real, names: [[id]], clock: { now: 100000 } });
  assert.deepEqual(await w.look(), { asked: 0, answered: 0, lacking: 0 });
  assert.deepEqual(w.posts, []);
});
test('#7865 GET /entry-ids: at most 4,096 ids, kept 2 s, nothing for a round not held', () => {
  let n = IDS_MOST + 10, t = 0;
  const door = entryIdsDoor({ get: (rid) => (rid[0] === 9 ? {} : null), entriesOf: () => Array.from({ length: n }, () => ({ entryId: randomBytes(32) })) }, () => t);
  assert.equal(door(ROUND).length, IDS_MOST * 32);
  n = 1; t = 1999;
  assert.equal(door(ROUND).length, IDS_MOST * 32);
  t = 2000;
  assert.equal(door(ROUND).length, 32);
  assert.equal(door(b32n(1)), null);
  assert.equal(door(Buffer.alloc(0)), null);
});
test('#7865 a seat that serves TLS itself posts to its own door', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'own-door-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=seat.invalid', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
  let got = null;
  const server = createHttpsServer({ key: readFileSync(join(dir, 'k')), cert: readFileSync(join(dir, 'c')) }, (req, res) => {
    const c = []; req.on('data', (d) => c.push(d)).on('end', () => { got = [req.url, Buffer.concat(c).toString(), req.headers['x-arena-relayed']]; res.writeHead(201); res.end(); });
  });
  await new Promise((go) => server.listen(0, '127.0.0.1', go));
  try {
    assert.equal(await ownDoor(server, true)('/entry', Buffer.from('bytes'), { 'x-arena-relayed': '1' }), 201);
    assert.deepEqual(got, ['/entry', 'bytes', '1']);
  } finally { server.close(); }
});

// entry 0 of `real` served by `n` peers; `spoil(i, path)` is what peer i changes, `answer(path, body, headers)` what the own door says
function holdersWorld(n, { spoil = () => null, answer } = {}) {
  const real = entriesFor(1), [[id, bytes]] = real, held = new Set(), unserved = new Map(), posts = [], asked = [];
  const ref = toHex(decodeEntryContract(new Uint8Array(bytes)).vssSharesRef);
  const peers = Array.from({ length: n }, (_, i) => `http://p${i}`);
  const fetcher = async (url) => {
    const u = new URL(url), i = Number(u.hostname.slice(1));
    if (u.pathname === '/entry-ids') return new Response(Buffer.from(id, 'hex'));
    if (u.pathname === '/handout') return new Response(spoil(i, 'handout') ?? HANDOUTS.get(ref));
    asked.push(i);
    return new Response(bytes, { headers: { 'x-arena-entry-proof': spoil(i, 'proof') ?? 'ab'.repeat(64) } });
  };
  const door = async (path, body, headers) => {
    posts.push([path, Buffer.from(body), headers]);
    const status = answer ? answer(path, body, headers) : path === '/entry' && headers['x-arena-entry-proof'].startsWith('00') ? 400 : 201;
    if (path === '/entry' && status === 201) held.add(id);
    return status;
  };
  const look = () => takeMissedEntries({ rid: ROUND, peers, now: () => 0, closeMs: 100000n, door, unserved, fetcher, log: () => {},
    held: (e) => held.has(toHex(e)), voided: () => false, viewOf: async () => new Set() });
  return { id, held, unserved, posts, asked, look };
}
test('#7865 one of four holders serves the true entry with a wrong proof: the entry still comes at the first look', async () => {
  for (let k = 0; k < 60; k++) {
    const w = holdersWorld(4, { spoil: (i, what) => (i === 0 && what === 'proof' ? '00'.repeat(64) : null) });
    assert.equal((await w.look()).lacking, 0);
    assert.ok(w.held.has(w.id), `run ${k}: not taken`);
    assert.ok([...w.unserved.keys()].every((p) => p === 'http://p0'), 'only the holder with the wrong proof is struck');
  }
});
test('#7865 a holder that serves another handout is passed over, nothing of it is posted', async () => {
  const other = HANDOUTS.get(toHex(handoutFor()));
  for (let k = 0; k < 40; k++) {
    const w = holdersWorld(2, { spoil: (i, what) => (i === 0 && what === 'handout' ? other : null) });
    await w.look();
    assert.ok(w.held.has(w.id), `run ${k}: not taken`);
    assert.ok(!w.posts.some(([, b]) => b.equals(Buffer.from(other))));
  }
  const alone = holdersWorld(1, { spoil: (i, what) => (what === 'handout' ? other : null) });
  await alone.look();
  assert.deepEqual(alone.posts, []);
  assert.equal(alone.unserved.get('http://p0').get(alone.id), 1);
});
test('#7865 the door says 400 to one holder\'s copy and 201 to the next: both are asked in one look, counted against the first only', async () => {
  let entries = 0;
  const w = holdersWorld(3, { answer: (path) => (path === '/handout' ? 201 : ++entries === 1 ? 400 : 201) });
  await w.look();
  assert.ok(w.held.has(w.id));
  assert.equal(w.asked.length, 2);
  assert.deepEqual([...w.unserved].map(([p, of]) => [p, of.get(w.id)]), [[`http://p${w.asked[0]}`, 1]]);
});
test('#7865 every holder refused: each is counted for its own copy, 409 the mild way; at most four holders', async () => {
  const w = holdersWorld(7, { answer: (path) => (path === '/entry' ? 400 : 201) });
  await w.look();
  assert.equal(w.asked.length, 4);
  assert.equal(new Set(w.asked).size, 4);
  assert.deepEqual([...w.unserved.values()].map((of) => of.get(w.id)), [1, 1, 1, 1]);
  let entries = 0;
  const m = holdersWorld(3, { answer: (path) => (path === '/handout' ? 201 : ++entries === 2 ? 409 : 400) });
  await m.look();
  assert.equal(m.asked.length, 3);
  assert.deepEqual([...m.unserved.values()].map((of) => of.get(m.id)).sort(), [1 / 16, 1, 1].sort());
});
for (const status of [429, 503]) {
  test(`#7865 a busy door (${status}) ends the id for this look: no second holder, not counted`, async () => {
    const w = holdersWorld(3, { answer: (path) => (path === '/entry' ? status : 201) });
    assert.equal((await w.look()).lacking, 1);
    assert.equal(w.asked.length, 1);
    assert.equal(w.unserved.size, 0);
  });
}

test('#7865 one slow peer with 256 false ids, the close an hour away: the look ends after 20 s', { timeout: 60000 }, async () => {
  const names = falseIds(256), t0 = Date.now(), unserved = new Map();
  let asks = 0, cut = 0, stop = false, done = false;
  const fetcher = (url, { signal } = {}) => {
    if (new URL(url).pathname === '/entry-ids') return Promise.resolve(new Response(Buffer.from(names.join(''), 'hex')));
    asks++;
    // it answers, each time after most of the wait (a silent peer is left out of the look after two requests). A timer may fire 1 ms before the clock
    // says so: what was on its way is cut off then and one more asked, for that 1 ms. Such a request is not counted (kanban #7793)
    const at = Date.now();
    return new Promise((go, no) => { signal.addEventListener('abort', () => { if (Date.now() - at < 100 && cut++ < 4) asks--; no(signal.reason); }); setTimeout(() => go(new Response('no', { status: 404 })), 2700).unref(); });
  };
  const keep = setInterval(() => {}, 1000);
  const p = takeMissedEntries({ rid: ROUND, peers: ['http://p0'], now: () => Date.now() - t0, closeMs: 3600000n, door: async () => 201, unserved, fetcher,
    log: () => {}, held: () => false, voided: () => false, stopped: () => stop, viewOf: async () => new Set() }).then((r) => { done = true; return r; });
  await Promise.race([p, new Promise((go) => setTimeout(go, 24000).unref())]);
  const was = done, took = Date.now() - t0;
  stop = true;
  const r = await p;
  clearInterval(keep);
  assert.ok(was, `the look still ran after ${took} ms`);
  assert.ok(took >= 19000, `${took} ms`);
  assert.ok(asks >= 20 && asks <= 32, `${asks} asked`);
  assert.equal(r.lacking, 256, 'what was not asked, and what the look cut off, stays lacking');
  assert.ok(unserved.get('http://p0').size < asks, 'a request the look cut off is not counted');
});
test('#7865 a peer that did not answer twice in a look is not asked any more in it', async () => {
  const real = entriesFor(40), held = new Set(), asked = [];
  const peers = ['http://p0', 'http://p1'], names = [...real.keys()];
  const fetcher = async (url, { signal } = {}) => {
    const u = new URL(url), i = Number(u.hostname.slice(1)), id = u.searchParams.get('id');
    if (u.pathname === '/entry-ids') return new Response(Buffer.from(names.join(''), 'hex'));
    if (u.pathname === '/handout') return new Response(HANDOUTS.get(id));
    asked.push(i);
    if (i === 0) return new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
    return new Response(real.get(id));
  };
  const door = async (path, body) => { if (path === '/entry') held.add(toHex(entryId(decodeEntryContract(new Uint8Array(body))))); return 201; };
  const keep = setInterval(() => {}, 1000);
  await takeMissedEntries({ rid: ROUND, peers, now: () => 0, closeMs: 100000n, door, unserved: new Map(), fetcher, log: () => {},
    held: (e) => held.has(toHex(e)), voided: () => false, viewOf: async () => new Set() });
  clearInterval(keep);
  assert.equal(held.size, 40);
  const silent = asked.filter((i) => i === 0).length;
  assert.ok(silent >= 2 && silent <= 5, `the silent peer was asked ${silent} times`);   // two, and what was on its way
});

test('#7865 an honest peer that drops four requests of many is still asked for the rest in the same look', { timeout: 60000 }, async () => {
  const real = entriesFor(24), t0 = Date.now(), keep = setInterval(() => {}, 1000);
  const w = world({ real, names: [[...real.keys()]], hangs: (n) => n > 8 && n <= 12, slowMs: 20, clock: { get now() { return Date.now() - t0; } } });
  await w.look();
  clearInterval(keep);
  assert.equal(w.held.size, 20);
  assert.equal(w.unserved.size, 0);
});
test('#7865 4096 false ids of one peer: once no more can be counted, nothing is lacking and the looks end', async () => {
  const w = world({ real: new Map(), names: [falseIds(IDS_MOST)] });
  let r;
  for (let i = 0; i < 12; i++) r = await w.look();
  assert.equal(w.unserved.get('http://p0').size, UNSERVED_MOST);
  assert.equal(r.lacking, 0);
});
test('#7865 an id that can no longer be counted is still asked, behind the ones that can', async () => {
  const real = entriesFor(1), [id] = real.keys(), w = world({ real, names: [[id]] });
  w.unserved.set('http://p0', new Map(falseIds(UNSERVED_MOST).map((x) => [x, 2])));
  assert.equal((await w.look()).lacking, 0);
  assert.ok(w.held.has(id));
});

test('#7865 ids that more peers name are drawn early, in turn with each peer\'s own list; a peer counts once for an id', async () => {
  const real = entriesFor(12), ids = [...real.keys()], three = ids.slice(0, 4), two = ids.slice(4, 8), one = ids.slice(8);
  const names = [[...one, ...one, ...one, ...two, ...three, ...falseIds(600)], [...two, ...three], [...three]];
  for (let k = 0; k < 10; k++) {
    const w = world({ real, names });
    await w.look();
    const asked = [...w.asks.keys()];
    // four rows (what several name, three peers): the row of several brings one of its ids in each turn
    assert.ok(three.every((id) => asked.slice(0, 16).includes(id)), `run ${k}: named by three in the first four turns`);
    assert.ok([...three, ...two].every((id) => asked.slice(0, 32).includes(id)), `run ${k}: then named by two`);
    assert.ok(one.some((id) => !asked.slice(0, 32).includes(id)), `run ${k}: named thrice by one peer is not ahead of the others`);
    assert.ok(asked.length <= TAKE_MOST);
  }
});

// two of six peers name the same 4,096 false ids, two others hold the true entry: as many holders as each false id
const colluded = () => { const real = entriesFor(1), [id] = real.keys(), same = falseIds(IDS_MOST); return { real, id, names: [same, same, [id], [id], [], []] }; };
test('#7865 404, held by 2: two peers naming the same 4,096 false ids do not keep the true entry out of the look', async () => {
  for (let k = 0; k < 5; k++) {
    const { real, id, names } = colluded(), w = world({ real, names });
    await w.look();
    assert.ok(w.held.has(id), `run ${k}: not taken`);
  }
});
test('#7865 hang, held by 2: two peers naming the same 4,096 false ids and answering nothing do not keep the true entry out of the look', { timeout: 60000 }, async () => {
  const { real, id, names } = colluded(), t0 = Date.now(), keep = setInterval(() => {}, 1000);
  let stop = false;
  const w = world({ real, names, mute: [0, 1], clock: { get now() { return Date.now() - t0; } }, stopped: () => stop });
  const p = w.look();
  while (!w.held.has(id) && Date.now() - t0 < 12000) await new Promise((go) => setTimeout(go, 50));
  const got = w.held.has(id);
  stop = true;
  await p;
  clearInterval(keep);
  assert.ok(got, 'not taken');
});

test('#7865 hang: an id whose holders are all silent is not asked again in the look, nor counted', { timeout: 60000 }, async () => {
  const names = falseIds(256), t0 = Date.now(), keep = setInterval(() => {}, 1000);
  let stop = false;
  const w = world({ real: new Map(), names: [names, names], mute: [0, 1], clock: { get now() { return Date.now() - t0; } }, stopped: () => stop });
  const give = setTimeout(() => { stop = true; }, 14000);
  const r = await w.look(), took = Date.now() - t0, asks = [...w.asks.values()].reduce((a, b) => a + b, 0);
  clearTimeout(give); clearInterval(keep);
  assert.ok(took < 12000, `the look ran ${took} ms`);
  assert.ok(asks <= 10, `${asks} requests to two silent peers`);
  assert.equal(r.lacking, 256);
  assert.equal(w.unserved.size, 0, `${w.unserved.size} counted`);
});

test('#7865 silence is not counted: holders that answer nothing, or are not reached, leave the id to the next look', { timeout: 60000 }, async () => {
  const real = entriesFor(1), [id] = real.keys(), t0 = Date.now(), keep = setInterval(() => {}, 1000);
  const w = world({ real, names: [[id]], mute: [0], clock: { get now() { return Date.now() - t0; } } });
  const r = [await w.look(), await w.look()];
  clearInterval(keep);
  assert.equal(w.unserved.size, 0, 'no answer is not a refusal');
  assert.deepEqual(r.map((x) => x.lacking), [1, 1]);
  const down = holdersWorld(2, { spoil: (i, what) => { if (what === 'handout') throw new Error('ECONNREFUSED'); return null; } });
  assert.equal((await down.look()).lacking, 1);
  assert.equal(down.unserved.size, 0, 'a holder that is not reached has not answered');
});

for (const h of [1, 4]) {
  for (const [label, lists] of [['restarting', false], ['their list read, the entries not reached', true]]) {
    test(`#7865 a liar names the true ids and says 404 while ${h} honest holders are away (${label}) for two looks: all 30 still come`, async () => {
      let away = true;
      const real = entriesFor(30), ids = [...real.keys()];
      const w = world({ real, names: Array.from({ length: h + 1 }, () => ids), lies: [0], down: (i, path) => away && i > 0 && !(lists && path === '/entry-ids') });
      await w.look();
      await w.look();
      away = false;
      await w.look();
      assert.equal(w.held.size, 30);
      assert.deepEqual([...w.unserved.keys()], ['http://p0'], 'only the liar is struck');
    });
  }
}
test('#7865 two liars with 4096 false ids each fill their own room only: the true entry stays lacking for 8 looks and comes at any look once its holder is back', async () => {
  let away = true;
  const real = entriesFor(1), [id] = real.keys();
  const w = world({ real, names: [falseIds(IDS_MOST), falseIds(IDS_MOST), [id]], down: (i, path) => away && i === 2 && path !== '/entry-ids' });
  let r;
  for (let i = 0; i < 20; i++) { r = await w.look(); if (i === 6) assert.ok(r.lacking >= 1, 'the holder was asked in seven looks'); }
  assert.equal(r.lacking, 0, 'a node that handed over nothing in 8 looks keeps no look going');
  assert.deepEqual(['http://p0', 'http://p1'].map((p) => w.unserved.get(p)?.size), [UNSERVED_MOST, UNSERVED_MOST]);
  away = false;
  assert.equal((await w.look()).lacking, 0);
  assert.ok(w.held.has(id));
});

// A STRIKE COUNTS AGAINST THE NODE, NOT ITS ADDRESS: `keyOf` names the node at an address, and every address here is node `ab`
const NODE = 'ab'.repeat(32);
// one peer that names what `ids()` answers and is at the address `at()`; `entry(id, k)` is its answer to the k-th /entry of that id: a Response, or null for silence
function mover({ ids, at, entry, keyOf = () => [NODE], answer = () => 201 }) {
  const held = new Set(), unserved = new Map(), asks = new Map(), posts = [];
  const fetcher = async (url, { signal } = {}) => {
    const u = new URL(url), id = u.searchParams.get('id');
    if (u.pathname === '/entry-ids') return new Response(Buffer.concat(ids().map((x) => Buffer.from(x, 'hex'))));
    if (u.pathname === '/handout') return new Response(HANDOUTS.get(id));
    asks.set(id, (asks.get(id) || 0) + 1);
    return entry(id, asks.get(id)) || new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
  };
  const door = async (path, body) => {
    posts.push(path);
    const status = answer(path);
    if (path === '/entry' && status === 201) held.add(toHex(entryId(decodeEntryContract(new Uint8Array(body)))));
    return status;
  };
  const look = () => takeMissedEntries({ rid: ROUND, peers: [at()], keyOf, now: () => 0, closeMs: 100000n, door, unserved, fetcher, log: () => {},
    held: (e) => held.has(toHex(e)), voided: () => false, viewOf: async () => new Set() });
  return { held, unserved, asks, posts, look };
}
const no404 = () => new Response('no such entry', { status: 404 });
const total = (m) => [...m.values()].reduce((a, b) => a + b, 0);

test('#7865 a liar at a new address before each look: its strikes go on, its room is one', async () => {
  let n = 0;
  const lies = falseIds(IDS_MOST), w = mover({ ids: () => lies, at: () => `http://move${n++}`, entry: no404 });
  for (let i = 0; i < 40; i++) await w.look();
  assert.deepEqual([...w.unserved.keys()], [NODE]);
  assert.equal(w.unserved.get(NODE).size, UNSERVED_MOST);
  // two per id that has room, and the others once per look as long as they are drawn
  assert.ok(total(w.asks) <= 2 * UNSERVED_MOST + 40 * TAKE_MOST, `${total(w.asks)} asked`);
});
test('#7865 256 junk entries the own door refuses, of one node at a new address each look: posted in two looks, then no more', async () => {
  let n = 0;
  const junk = entriesFor(256), w = mover({ ids: () => [...junk.keys()], at: () => `http://move${n++}`, entry: (id) => new Response(junk.get(id)), answer: (path) => (path === '/entry' ? 400 : 201) });
  for (let i = 0; i < 40; i++) await w.look();
  assert.ok(w.posts.length <= 1100, `${w.posts.length} posts`);
  assert.equal((await w.look()).lacking, 0);
});
test('#7865 an address whose node is not known: the strikes are kept by the address', async () => {
  const [bad] = falseIds(1), w = mover({ ids: () => [bad], at: () => 'http://p0', entry: no404, keyOf: () => null });
  await w.look();
  assert.deepEqual([...w.unserved.keys()], ['http://p0']);   // no key known: by the address, as before
});
test('#7865 an id that is named and never answered is lacking for 8 looks, then the looks end', async () => {
  const [never] = falseIds(1), w = mover({ ids: () => [never], at: () => 'http://p0', entry: () => null });
  const lacking = [];
  for (let i = 0; i < 9; i++) lacking.push((await w.look()).lacking);
  assert.deepEqual(lacking, [1, 1, 1, 1, 1, 1, 1, 0, 0]);
});
test('#7865 an honest slow holder that answers in the 5th look: taken', async () => {
  const real = entriesFor(1), [id] = real.keys(), w = mover({ ids: () => [id], at: () => 'http://p0', entry: (_, k) => (k < 5 ? null : new Response(real.get(id))) });
  for (let i = 0; i < 4; i++) assert.equal((await w.look()).lacking, 1, `look ${i + 1}`);
  assert.equal((await w.look()).lacking, 0);
  assert.ok(w.held.has(id));
});
test('#7865 a node at a new address that answers honestly is asked again, after a strike and after 8 silent looks', async () => {
  for (const [answers, looks] of [[no404, 1], [() => null, 8]]) {
    let at = 'http://old', honest = false;
    const real = entriesFor(1), [id] = real.keys(), w = mover({ ids: () => [id], at: () => at, entry: () => (honest ? new Response(real.get(id)) : answers()) });
    for (let i = 0; i < looks; i++) await w.look();
    at = 'http://new'; honest = true;
    await w.look();
    assert.ok(w.held.has(id), `after ${looks} looks`);
  }
});
test('#7865 keyByAddress: trailing slashes off, every node at an address once, null for an address nobody announced', () => {
  const keyOf = keyByAddress([{ url: 'http://a/', key: '01' }, { url: 'http://a', key: '02' }, { url: 'http://a', key: '02' }, { url: 'http://b', key: '03' }]);
  assert.deepEqual(['http://a', 'http://b', 'http://c'].map(keyOf), [['01', '02'], ['03'], null]);
});

// nodes with an address of their own: { key, home, at, names, entry(id, k, signal) }. `home` is where it listens, `at` what it announces. Time runs FAST times faster
const FAST = 50, wait = (ms) => new Promise((go) => setTimeout(go, ms / FAST));
const fast = (body) => async () => {
  const real = AbortSignal.timeout, keep = setInterval(() => {}, 1000);
  AbortSignal.timeout = (ms) => real.call(AbortSignal, Math.max(1, Math.round(ms / FAST)));
  try { await body(); } finally { AbortSignal.timeout = real; clearInterval(keep); }
};
const silentTo = (_id, _k, signal) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)));
const node = (key, names, entry) => ({ key, home: `http://${key}`, at: `http://${key}`, names, entry });
function net(nodes, { answer = () => 201 } = {}) {
  const held = new Set(), unserved = new Map(), asks = new Map(), t0 = Date.now(), now = () => (Date.now() - t0) * FAST;
  const fetcher = async (url, { signal } = {}) => {
    const u = new URL(url), n = nodes.find((x) => x.home === u.origin), id = u.searchParams.get('id');
    if (!n) throw new Error('ECONNREFUSED');
    if (u.pathname === '/entry-ids') return new Response(Buffer.concat(n.names.map((x) => Buffer.from(x, 'hex'))));
    if (u.pathname === '/handout') return new Response(HANDOUTS.get(id));
    const k = `${n.key} ${id}`; asks.set(k, (asks.get(k) || 0) + 1);
    return n.entry(id, asks.get(k), signal);
  };
  const door = async (path, body) => {
    const status = answer(path);
    if (path === '/entry' && status === 201) held.add(toHex(entryId(decodeEntryContract(new Uint8Array(body)))));
    return status;
  };
  const look = () => takeMissedEntries({ rid: ROUND, peers: [...new Set(nodes.map((n) => n.at))], keyOf: keyByAddress(nodes.map((n) => ({ url: n.at, key: n.key }))),
    now, closeMs: 1e9, door, unserved, fetcher, log: () => {}, held: (e) => held.has(toHex(e)), voided: () => false, viewOf: async () => new Set() });
  return { held, unserved, asks, look, now };
}
for (const order of ['liar first', 'honest first']) {
  test(`#7865 a liar with two strikes announces the only holder's address (${order}): the holder is still asked, the entry taken`, fast(async () => {
    let up = false;
    const real = entriesFor(1), [id] = real.keys();
    const L = node('liar', [id], no404), H = node('honest', [id], (i, k, signal) => (up ? new Response(real.get(i)) : silentTo(i, k, signal)));
    const w = net(order === 'liar first' ? [L, H] : [H, L]);
    await w.look(); await w.look();
    assert.equal(w.unserved.get('liar').get(id), 2);
    L.at = H.at; up = true;
    await w.look();
    assert.ok(w.held.has(id));
  }));
}
test('#7865 a liar whose room is full announces the address of a holder that is away: what the holder names stays lacking', fast(async () => {
  let up = false;
  const real = entriesFor(1), [id] = real.keys();
  const L = node('liar', falseIds(IDS_MOST), no404), H = node('honest', [id], (i, k, signal) => (up ? new Response(real.get(i)) : silentTo(i, k, signal)));
  const w = net([L, H]);
  for (let i = 0; i < 5; i++) await w.look();
  w.unserved.set('liar', new Map(falseIds(UNSERVED_MOST).map((x) => [x, 2])));
  L.at = H.at;
  assert.equal((await w.look()).lacking, 1);
  up = true;
  await w.look();
  assert.ok(w.held.has(id));
}));
test('#7865 a liar at a new address, or at another node\'s and back, starts no new count', fast(async () => {
  const [bad] = falseIds(1), L = node('liar', [bad], no404), H = node('honest', [], no404), w = net([L, H]);
  for (let i = 0; i < 12; i++) {
    if (i % 2) L.at = H.home; else L.at = L.home = `http://liar${i}`;
    await w.look();
  }
  assert.equal(w.asks.get(`liar ${bad}`), 2);
  assert.equal((await w.look()).lacking, 0);
}));

const cutBody = (bytes) => new Response(new ReadableStream({ pull(c) { if (bytes) { c.enqueue(bytes.subarray(0, 10)); bytes = null; } else c.error(new TypeError('terminated')); } }));
for (const [label, bad] of [['429', () => new Response('busy', { status: 429 })], ['502', () => new Response('busy', { status: 502 })], ['503', () => new Response('busy', { status: 503 })],
  ['a body that breaks off', (bytes) => cutBody(Buffer.from(bytes))]]) {
  test(`#7865 the only holder answers ${label} in two looks, then serves: no strike, the entry taken`, fast(async () => {
    const real = entriesFor(1), [id] = real.keys(), w = net([node('honest', [id], (i, k) => (k <= 2 ? bad(real.get(i)) : new Response(real.get(i))))]);
    assert.equal((await w.look()).lacking, 1);
    assert.equal((await w.look()).lacking, 1);
    assert.equal(w.unserved.size, 0);
    await w.look();
    assert.equal(w.asks.get(`honest ${id}`), 3);
    assert.ok(w.held.has(id));
  }));
}
test('#7865 a body past its cap is an answer: a strike', fast(async () => {
  const [bad] = falseIds(1), w = net([node('liar', [bad], () => new Response(Buffer.alloc(1 << 22)))]);
  await w.look();
  assert.equal(w.unserved.get('liar')?.get(bad), 1);
}));

// the caller's rhythm (server.js, pullLocksOf): looks go on while something is lacking, 12 s apart; answers how many there were
async function looksOf(w, most = 40) {
  let n = 0, longest = 0;
  for (let lacking = 1; lacking && n < most; n++) { const t = w.now(); lacking = (await w.look()).lacking; longest = Math.max(longest, w.now() - t); await wait(1000); }
  return { looks: n, longest: Math.round(longest), asks: total(w.asks) };
}
const dropped = async () => { throw new Error('ECONNRESET'); }, droppedLate = async () => { await wait(2700); throw new Error('ECONNRESET'); };
const busyNow = () => new Response('busy', { status: 503 });
const others = () => [1, 2, 3, 4, 5].map((i) => node(`h${i}`, [], no404));
for (const [label, n, entry, most] of [['silent', 1, silentTo, 8], ['silent', 40, silentTo, 64], ['silent', IDS_MOST, silentTo, 64], ['dropped at once', 1, dropped, 8], ['dropped at once', IDS_MOST, dropped, 64],
  ['dropped after 2.7 s', IDS_MOST, droppedLate, 64], ['503', IDS_MOST, busyNow, 8 * TAKE_MOST]]) {
  test(`#7865 a node names ${n} ids and hands over none (${label}): the looks end after 8`, { timeout: 60000 }, fast(async () => {
    const r = await looksOf(net([node('liar', falseIds(n), entry), ...others()]));
    console.log(`# ${label} ${n}: ${JSON.stringify(r)}`);
    assert.equal(r.looks, 8);
    assert.ok(r.asks <= most, `${r.asks} asked`);
  }));
}
test('#7865 an honest holder away for 12 looks and back before the last minute: its entry is taken at that look', fast(async () => {
  let up = false;
  const real = entriesFor(1), [id] = real.keys(), w = net([node('honest', [id], (i) => (up ? new Response(real.get(i)) : dropped())), ...others()]);
  const lacking = [];
  for (let i = 0; i < 12; i++) lacking.push((await w.look()).lacking);
  assert.deepEqual(lacking, [1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0]);
  assert.equal(w.asks.get(`honest ${id}`), 12, 'asked in every look');
  up = true;
  await w.look();
  assert.ok(w.held.has(id));
}));
test('#7865 an entry taken sets the count of barren looks back to 0', fast(async () => {
  let up = false;
  const real = entriesFor(2), [a, b] = real.keys(), H = node('honest', [a], (i) => (up ? new Response(real.get(i)) : dropped())), w = net([H]);
  for (let i = 0; i < 7; i++) await w.look();
  up = true; await w.look();
  assert.ok(w.held.has(a));
  up = false; H.names = [b];
  for (let i = 0; i < 7; i++) assert.equal((await w.look()).lacking, 1, `look ${i + 1}`);
  assert.equal((await w.look()).lacking, 0);
}));
test('#7865 a node with 8 barren looks announces an honest holder\'s address and goes back: the holder keeps its count, the node gets no new one', fast(async () => {
  let up = false;
  const real = entriesFor(2), [a, b] = real.keys(), [bad] = falseIds(1);
  const L = node('liar', [bad], silentTo), H = node('honest', [], (i) => (up ? new Response(real.get(i)) : dropped())), w = net([L, H]);
  for (let i = 0; i < 8; i++) await w.look();
  L.at = H.at; H.names = [a];
  for (let i = 0; i < 7; i++) assert.equal((await w.look()).lacking, 1, 'the holder is away and still counts');
  up = true; await w.look();
  assert.ok(w.held.has(a));
  up = false; H.names = [b];
  for (let i = 0; i < 7; i++) assert.equal((await w.look()).lacking, 1, 'its count began again');
  H.names = []; L.at = L.home;
  assert.equal((await w.look()).lacking, 0);
}));
for (const [label, entry] of [['none', null], ['silent', silentTo], ['dropped after 2.7 s', droppedLate]]) {
  test(`#7865 300 entries at one honest holder beside a node with 4,096 false ids (${label}): all taken`, { timeout: 60000 }, fast(async () => {
    const real = entriesFor(300), ids = [...real.keys()];
    const w = net([...(entry ? [node('liar', falseIds(IDS_MOST), entry)] : []), node('honest', ids, async (i) => { await wait(100); return new Response(real.get(i)); })]);
    const per = [];
    while (w.held.size < 300 && per.length < 20) { await w.look(); per.push(w.held.size); }
    console.log(`# 300 entries, ${label}: ${per.length} looks, held after each ${per}`);
    assert.equal(w.held.size, 300);
    assert.ok(per.length <= 5, `${per.length} looks`);
  }));
}
for (const status of [409, 503]) {
  test(`#7865 a node hands over entries this seat's own door only puts off (${status}): a quarter of a barren look, so the looks end after 32`, fast(async () => {
    const junk = entriesFor(600), w = net([node('node', [...junk.keys()], (i) => new Response(junk.get(i)))], { answer: (path) => (path === '/entry' ? status : 201) });
    assert.equal((await looksOf(w)).looks, 32);
  }));
}

// THE SEAT'S OWN LOOK (pullOpenLocks), cut out of server.js itself, over stub rounds and peers on a clock the case sets. `rounds`: [{ name, closeMs,
// ids, entry: () => Response }], a peer each. `slow(name)` holds that round's locks' pull until `release(name)`
function seatLook(rounds, { slow = () => false } = {}) {
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const cut = src.slice(src.indexOf('  const locksPulled = new Map();'), src.indexOf('  // each live seat looks at its own moment'));
  assert.ok(cut.includes('const pullOpenLocks') && cut.includes('takeMissedEntries({ rid'), 'the seat\'s look is cut out of server.js');
  rounds.forEach((r, i) => { r.i = i; r.rid ||= randomBytes(32); r.host = `r${i}`; });
  const clock = { now: 0 }, held = new Set(), starts = [], looks = new Map(), gates = new Map();
  const of = (rid) => rounds.find((r) => toHex(r.rid) === toHex(rid)), count = (name) => (looks.get(name) || 0);
  const fetcher = async (url) => {
    const u = new URL(url), r = rounds.find((x) => x.host === u.hostname), id = u.searchParams.get('id');
    if (u.pathname === '/entry-ids') { looks.set(r.name, count(r.name) + 1); return new Response(Buffer.concat((r.ids || []).map((x) => Buffer.from(x, 'hex')))); }
    if (u.pathname === '/handout') return new Response(HANDOUTS.get(id));
    return r.entry(id);
  };
  const door = async (path, body) => { if (path === '/entry') held.add(toHex(entryId(decodeEntryContract(new Uint8Array(body))))); return 201; };
  const env = {
    round: { now: () => clock.now, openRoundIds: () => rounds.filter((r) => r.closeMs > clock.now).map((r) => r.rid), entry: (e) => held.has(toHex(e)), entryVoid: () => null },
    toHex, shuttingDown: false, http: null, tls: null, entryIdsDoor, keyByAddress, ownDoor: () => door, asksPeers: async () => new Set(),
    takeMissedEntries: (a) => takeMissedEntries({ ...a, fetcher, log: () => {} }),
    relayedRound: (rid) => ({ stakeMsat: 1n, entryCloseMs: BigInt(of(rid).closeMs) }), headToHeadRound: () => false,
    verifier: { peersOf: (rid) => [`http://${of(rid).host}`] }, committeePeerKeys: () => [], lockRoundCloseMs: (rid) => of(rid).closeMs,
    pullRoundLocks: async (rid, look) => {
      const { name } = of(rid);
      starts.push(name); look.asked = 1; look.answered = 1;
      if (slow(name)) await new Promise((go) => gates.set(name, go));
    },
  };
  const pull = new Function(...Object.keys(env), `${cut}\nreturn pullOpenLocks;`)(...Object.values(env));
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((go) => setImmediate(go)); };
  const release = async (name) => { const go = gates.get(name); assert.ok(go, `${name} is in flight`); gates.delete(name); go(); await settle(); };
  const drain = async () => { while (gates.size) await release(gates.keys().next().value); };
  return { clock, held, starts, looks, count, gates, pull, settle, release, drain };
}
const oneEntry = () => { const rid = randomBytes(32), real = entriesFor(1, rid), [id] = real.keys(); return { rid, ids: [id], entry: () => new Response(real.get(id)) }; };
const quietRounds = (n, closeMs = 7200000) => Array.from({ length: n }, (_, i) => ({ name: `other${i}`, closeMs }));

test('#7865 40 other open rounds with slow pulls: the round that closes first, last in the list, is looked at first', async () => {
  const soon = { name: 'soon', closeMs: 300000, ...oneEntry() };
  const s = seatLook([...quietRounds(40), soon], { slow: (name) => name !== 'soon' });
  const look = s.pull();
  await s.settle();
  assert.equal([...s.looks.keys()][0], 'soon', 'its peer is asked before any other round\'s');
  assert.ok(s.held.has(soon.ids[0]), 'its entry is taken while the others still hang');
  await s.drain();
  await look;
});

test('#7865 four slots, a fifth only for a round in its last minute; after a wait the round that closes first of those due gets the slot', async () => {
  const rounds = [...quietRounds(4, 3600000), { name: 'e', closeMs: 7200000 }, { name: 'lastA', closeMs: 650000 }, { name: 'lastB', closeMs: 655000 }, { name: 'm', closeMs: 3000000 }];
  const [lastA, lastB, m] = rounds.splice(5);
  const s = seatLook(rounds, { slow: () => true });
  const first = s.pull();
  await s.settle();
  assert.deepEqual(s.starts, ['other0', 'other1', 'other2', 'other3'], 'no fifth for a round that is not in its last minute');
  s.clock.now = 600000;
  for (const r of [lastA, lastB]) { Object.assign(r, { i: rounds.length, rid: randomBytes(32), host: `r${rounds.length}` }); rounds.push(r); }
  const second = s.pull();
  await s.settle();
  assert.deepEqual(s.starts.slice(4), ['lastA'], 'the fifth slot, and only one');
  await s.release('lastA');
  assert.deepEqual(s.starts.slice(5), ['lastB']);
  Object.assign(m, { i: rounds.length, rid: randomBytes(32), host: `r${rounds.length}` }); rounds.push(m);
  const third = s.pull();
  await s.settle();
  await s.release('lastB');
  assert.deepEqual(s.starts.slice(6), [], 'four are in flight: none that is not in its last minute');
  await s.release('other0');
  await s.release('other1');
  assert.deepEqual(s.starts.slice(6), ['m', 'e']);
  await s.drain();
  await Promise.all([first, second, third]);
  assert.equal(new Set(s.starts).size, s.starts.length, 'none twice');
});

test('#7865 40 rounds with honest nodes, two looks at once: each looked at once, none twice', async () => {
  const rounds = Array.from({ length: 40 }, (_, i) => ({ name: `n${i}`, closeMs: 7200000 - i * 1000, ...oneEntry() }));
  const s = seatLook(rounds);
  await Promise.all([s.pull(), s.pull()]);
  s.clock.now = 15000;
  await s.pull();
  assert.deepEqual(rounds.map((r) => [s.count(r.name), s.starts.filter((x) => x === r.name).length]), rounds.map(() => [1, 1]));
  assert.ok(rounds.every((r) => s.held.has(r.ids[0])));
});

test('#7865 a holder that answers 503 until 40 s before the close, after 8 barren looks: the last minute asks every time, the entry is taken', async () => {
  const good = oneEntry(), [id] = good.ids, closeMs = 300000;
  let s = null;
  s = seatLook([{ name: 'r', closeMs, ...good, entry: () => (s.clock.now < closeMs - 40000 ? new Response('busy', { status: 503 }) : good.entry()) }]);
  const at = [];
  for (; s.clock.now < closeMs && !s.held.has(id); s.clock.now += 13000) { const was = s.count('r'); await s.pull(); if (s.count('r') > was) at.push((closeMs - s.clock.now) / 1000); }
  console.log(`# 503 until 40 s before the close: looks with ${at} s left, taken: ${s.held.has(id)}`);
  assert.ok(s.held.has(id));
});

test('#7865 a liar with 4,096 made-up ids in the last minute: at most five looks', async () => {
  const closeMs = 100000, s = seatLook([{ name: 'liar', closeMs, ids: falseIds(IDS_MOST), entry: () => new Response('no', { status: 404 }) }]);
  for (s.clock.now = closeMs - 60000; s.clock.now < closeMs; s.clock.now += 12000) await s.pull();
  assert.equal(s.count('liar'), 5);
});
