// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A CENSUS DEAL WITH A VALUE THAT IS NOT VALID OF ITS KIND IS NO DEAL (kanban #6274, ruling comment 20436 on #7596). Before, a holder whose signed deal had an
// ephemeral key or a later commitment off the curve stopped the key of all the others: every holder kept it, and the check of all deals threw on it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schnorr } from '@noble/curves/secp256k1.js';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { createCensusKeyScan } from '../src/census-key-chain.js';
import { createCensusKeyRun } from '../src/census-key-run.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { CensusDkg } from '../src/dkg.js';
import { censusKeyCarrier, censusKeyAnchorSpend } from '../src/census-key-anchor.js';
import { censusKeyShares, censusHeightOfEpoch } from '../../arena-protocol/src/census-key.js';
import { TAG, VSS_SEALED_BYTES } from '../../arena-protocol/src/constants.js';
import { feldmanGroup } from '../src/curve.js';
import { FIELD, scalarTo32 } from '../../arena-protocol/src/shares.js';
import { CENSUS_KEY_BOND_MIN } from '../../arena-protocol/src/genesis.js';
import { censusComplaintHolds, censusRunId, dealCensusKey, decodeCensusDeal, encodeCensusComplaint, encodeCensusDeal, joinSignedCensusDeal, makeCensusComplaint } from '../../arena-protocol/src/census-dkg.js';
import { BOND_MATURITY_OFFSET } from '../../arena-protocol/src/bond-script.js';
import { clocksFor } from '../../arena-protocol/src/federation-slash.js';
import { parseTransaction } from '../../arena-protocol/src/tx.js';
import { toHex, fromHex, taggedHash } from '../../arena-protocol/src/hash.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');   // the tags its fixtures check are testnet4's: this process names its network (tag-switch.js, kanban #5012)

const NETWORK = 'regtest', E = BOND_MATURITY_OFFSET.regtest, WINDOW = clocksFor(NETWORK).clocks.foundingWindow, CONF = 1;
const NET = new Uint8Array(32).fill(9), EPOCH = 3, START = EPOCH * E, FIRST = START;
const BOND = CENSUS_KEY_BOND_MIN.regtest;
const verify = (s, d, k) => { try { return schnorr.verify(s, d, k); } catch { return false; } };
const hashOf = (h, branch = 'a') => `${branch}${String(h).padStart(63, '0')}`;

/** A block in Bitcoin's bytes: a header of zeros and the transactions. */
function blockOf(txs) {
  const parts = [new Uint8Array(80), Uint8Array.of(txs.length), ...txs];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0; for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}
const COINBASE = fromHex('0200000001' + '00'.repeat(36) + '00ffffffff' + '01' + '0000000000000000' + '00' + '00000000');

function chain(tip = START) {
  const c = { tip, branch: 'a', mined: new Map(), mempool: [] };
  c.hashAt = (h) => (h <= c.tip ? hashOf(h, h >= (c.forkAt ?? Infinity) ? c.branch : 'a') : null);
  c.mine = (n = 1) => { for (let i = 0; i < n; i++) { c.tip += 1; c.mined.set(c.hashAt(c.tip), blockOf([COINBASE, ...c.mempool])); c.mempool = []; } };
  c.blockAt = (hash) => c.mined.get(hash) || blockOf([COINBASE]);
  return c;
}

const person = (i) => { const secret = new Uint8Array(32).fill(i + 1); return { secret, key: schnorr.getPublicKey(secret) }; };
const entriesOf = (nodes) => nodes.map((n, i) => ({ pubkey: n.key, bondSats: n.bond, txid: new Uint8Array(32).fill(i + 1), vout: 0, advert: { endpoint: `ws://n${i}`, ...(n.advert || {}) } }));

/** N nodes on one chain, their doors joined by a fetch in memory. */
function network(bonds, { c = chain(), down = [], canPay = () => true, entries = null, censusAt = null, censusKey0 = null, extraNamed = null } = {}) {
  const nodes = bonds.map((bond, i) => ({ ...person(i), bond, url: `http://n${i}` }));
  const list = entries || entriesOf(nodes);
  const read = (h) => (censusAt ? censusAt(h, list) : list);
  // the census' namedKeys: here every entry, and `extraNamed(h)` what a real one counts beyond its entries, a bond out of the census or a hold output
  const readNamed = (h) => {
    const out = { ...(extraNamed ? extraNamed(h) : {}) };
    for (const e of read(h)) if (e.advert.censusKey) { const k = toHex(e.advert.censusKey); out[k] = (out[k] || 0) + 1; }
    return out;
  };
  const byUrl = new Map();
  const fetchFn = async (url, opts = {}) => {
    const u = new URL(url), n = byUrl.get(`http://${u.host}`);
    if (!n || down.includes(n.index)) throw new Error('down');
    const say = (ok, body) => ({ ok, status: ok ? 200 : 409, json: async () => body, arrayBuffer: async () => body, text: async () => String(body) });
    if (opts.method === 'POST') {
      if (u.pathname === '/census-dkg/deal') { const t = await n.run.takeDeal(new Uint8Array(opts.body)); return say(t.ok, t.why); }
      if (u.pathname === '/census-dkg/complaint') { const t = await n.run.takeComplaint(new Uint8Array(opts.body)); return say(t.ok, t.why); }
      if (u.pathname === '/census-dkg/statement') { const t = n.run.takeStatement(JSON.parse(opts.body)); return say(t.ok, t.why); }
      if (u.pathname === '/census-dkg/ready') { const t = n.run.takeReady(JSON.parse(opts.body)); return say(t.ok, t.why); }
    }
    if (u.pathname === '/census-dkg/ready') { const h = n.run.readyHeld(u.searchParams.get('key'), u.searchParams.get('run')); return say(!!h, h); }
    if (u.pathname === '/census-dkg/deal') { const w = n.run.dealWire(u.searchParams.get('run'), u.searchParams.get('dealer'), u.searchParams.get('twin')); return say(!!w, w && w.buffer.slice(w.byteOffset, w.byteOffset + w.length)); }
    if (u.pathname === '/census-dkg') { const h = n.run.heldOf(u.searchParams.get('run')); return say(!!h, h); }
    throw new Error(`no door ${url}`);
  };
  nodes.forEach((n, i) => {
    n.index = i;
    n.db = openStore(':memory:');
    n.store = new CensusKeyStore(n.db);
    n.posted = [];
    n.tried = [];                                   // every height this node's wallet was asked to post at, paid or not (kanban #1188)
    n.build = (extra = {}) => {
      n.scan = createCensusKeyScan({ store: n.store, network: NETWORK, networkId: NET, firstHeight: FIRST, foundingWindow: WINDOW, censusConfirmations: CONF, censusKey0, tipHeight: () => c.tip, blockHashAt: c.hashAt,
        blockAt: c.blockAt, censusEntriesAt: read, censusNamedAt: readNamed, verify });
      n.run = createCensusKeyRun({ store: n.store, network: NETWORK, networkId: NET, key: n.key, secret: n.secret, firstHeight: FIRST, foundingWindow: WINDOW, censusConfirmations: CONF,
        tipHeight: () => c.tip, blockHashAt: c.hashAt, censusEntriesAt: read, standing: n.scan.standing, scannedTo: n.scan.scannedTo, plan: n.scan.planAt, reshareList: n.scan.reshareList,
        generationOf: n.scan.generationOf, fetchFn, work: censusKeyWork,
        post: async ({ body, output }) => {
          n.tried.push(c.tip);
          if (!canPay(i)) return { ok: false, why: 'this wallet holds no confirmed coins' };
          const secret = new Uint8Array(32).fill(200), carrier = censusKeyCarrier(secret, body);
          const raw = censusKeyAnchorSpend({ carrier, secret, funding: { txid: '11'.repeat(32), vout: 0, value: 10000n }, output });
          n.posted.push(c.tip); c.mempool.push(raw);
          return { ok: true, txid: toHex(parseTransaction(raw).txid), vsize: 0 };
        }, ...extra });
    };
    n.build();
    byUrl.set(n.url, n);
  });
  for (const e of list) e.advert.endpoint = e.advert.endpoint.replace('ws://n', 'http://n');
  const live = () => nodes.filter((n) => !down.includes(n.index));
  const pass = async (rounds = 1) => { for (let i = 0; i < rounds; i++) for (const n of live()) { await n.scan.pass(); await n.run.pass(); } };
  const to = async (height) => { while (c.tip < height) { c.mine(); await pass(2); } };
  return { nodes, c, list, pass, to, live, fetchFn };
}
const midpoint = START + Math.floor(WINDOW / 2);

function runOf(w) {
  const { holders, total, threshold } = censusKeyShares({ entries: w.list, network: NETWORK });
  const censusHeight = censusHeightOfEpoch(EPOCH, NETWORK, CONF);
  return { runId: censusRunId({ networkId: NET, epoch: EPOCH, censusHeight, holders, threshold }), networkId: NET, epoch: EPOCH, censusHeight, holders, total, threshold, needed: threshold };
}

const NODES = 6, FIVE = [0, 1, 2, 3, 4];
const OFF = new Uint8Array(33).fill(0xff).fill(2, 0, 1);
/** Each way a deal is malformed, as the plain bytes of `deal` so changed. */
const MALFORMED = {
  'an ephemeral key that is no curve point': (d) => encodeCensusDeal({ ...d, ephemeralPubkey: new Uint8Array(32).fill(0xff) }),
  'a first commitment that is no curve point': (d) => encodeCensusDeal({ ...d, commitments: [OFF, ...d.commitments.slice(1)] }),
  'a later commitment that is no curve point': (d) => encodeCensusDeal({ ...d, commitments: [d.commitments[0], OFF, ...d.commitments.slice(2)] }),
  'a proof whose scalar is out of range': (d) => encodeCensusDeal({ ...d, proof: new Uint8Array(64).fill(0xff) }),
  'its last field a byte short': (d) => encodeCensusDeal(d).slice(0, -1),
};
const EPHEMERAL = MALFORMED['an ephemeral key that is no curve point'], LATER = MALFORMED['a later commitment that is no curve point'];
/** `bytes` signed as their dealer signs: over the deal's id, the hash of its bytes. */
const signedBy = (who, bytes) => joinSignedCensusDeal(bytes, schnorr.sign(taggedHash(TAG.censusDeal, bytes), who.secret));

/** Six equal holders, five needed. The last one runs nothing: it deals only what a test hands out. */
async function six() {
  const w = network(Array.from({ length: NODES }, () => BOND), { down: [5] });
  const evil = w.nodes[5], honest = FIVE.map((i) => w.nodes[i]);
  await w.pass(2);
  const id = fromHex(honest[0].run.status().run.runId);
  const dealt = await censusKeyWork({ kind: 'deal', key: evil.key, secret: evil.secret, run: { ...runOf(w), runId: id } });
  assert.ok(dealt.ok, dealt.why);
  return { w, evil, honest, id, good: signedBy(evil, dealt.bytes), deal: decodeCensusDeal(dealt.bytes) };
}
/** The five run past the midpoint and hold one key, made of the deals of `dealers`. */
async function oneKey({ w, honest }, dealers) {
  await w.to(midpoint + 1);
  await w.pass(4);
  const states = honest.map((n) => n.run.status().run.state);
  assert.ok(states.every((s) => Number.isInteger(s.complete)), `complete: ${states.map((s) => s.complete ?? s.why ?? null).join(' | ')}`);
  assert.equal(new Set(states.map((s) => s.publicKey)).size, 1);
  for (const n of honest) assert.deepEqual([...n.run.heldOf(n.run.status().run.runId).set].sort(), dealers.map((d) => toHex(d.key)).sort());
}

for (const [what, spoil] of Object.entries(MALFORMED)) {
  test(`a census deal with ${what} is refused by every holder alike, and the five others make the key without its dealer`, async () => {
    const x = await six(), bad = signedBy(x.evil, spoil(x.deal));
    const said = [];
    for (const n of x.honest) said.push(await n.run.takeDeal(bad), await n.run.takeDeal(bad));
    assert.equal(said[0].ok, false);
    for (const s of said) assert.deepEqual(s, said[0]);
    await oneKey(x, x.honest);
    for (const n of x.honest) assert.deepEqual([n.store.dealOf(x.id, x.evil.key), n.store.complaints(x.id), n.store.twinDealers(x.id)], [null, [], []], 'no deal, no complaint, no pair');
  });

  test(`a census deal with ${what} and its dealer's good one, in either order: every holder counts the good one`, async () => {
    const x = await six(), bad = signedBy(x.evil, spoil(x.deal));
    for (const [i, n] of x.honest.entries()) for (const wire of i % 2 ? [bad, x.good] : [x.good, bad]) assert.equal((await n.run.takeDeal(wire)).ok, wire === x.good);
    await oneKey(x, x.w.nodes);
    for (const n of x.honest) assert.deepEqual(n.store.twinDealers(x.id), []);
  });
}

test('a malformed deal is no side of a pair, two good ones are', async () => {
  for (const [name, twin] of [['malformed', EPHEMERAL], ['good', null]]) {
    const x = await six();
    const again = await censusKeyWork({ kind: 'deal', key: x.evil.key, secret: x.evil.secret, run: { ...runOf(x.w), runId: x.id } });
    const other = signedBy(x.evil, twin ? twin(x.deal) : again.bytes), dealer = toHex(x.evil.key);
    let asked = 0;
    // the dealer's own doors: it lists the other deal's tag, and both as a proof
    const fetchFn = async (url, opts = {}) => {
      const u = new URL(url);
      if (u.host !== 'n5') return x.w.fetchFn(url, opts);
      if (opts.method === 'POST') return { ok: true, status: 200, text: async () => '' };
      if (u.pathname === '/census-dkg') return { ok: true, status: 200, json: async () => ({ dealers: [], tags: { [dealer]: toHex(other.slice(-64)) }, twins: [dealer], statements: [], complaints: [] }) };
      asked += 1;
      const wire = u.searchParams.get('twin') === 'a' ? x.good : other;
      return { ok: true, status: 200, arrayBuffer: async () => wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.length) };
    };
    for (const n of x.honest) { n.build({ fetchFn }); await n.scan.pass(); await n.run.pass(); assert.equal((await n.run.takeDeal(x.good)).ok, true); }
    await oneKey(x, twin ? x.w.nodes : x.honest);
    assert.ok(asked > 0, 'the other deal was fetched');
    for (const n of x.honest) assert.deepEqual(n.store.twinDealers(x.id), twin ? [] : [dealer], name);
  }
});

// ruling 21954 on #6273: a check names nobody
test('malformed deals already kept: the check drops them, keeps no complaint, and the five others make the key', async () => {
  for (const spoil of [EPHEMERAL, LATER]) {
    const x = await six(), bad = signedBy(x.evil, spoil(x.deal));
    for (const n of x.honest) n.store.keepDeal(x.id, x.evil.key, bad);
    await oneKey(x, x.honest);
    for (const n of x.honest) assert.deepEqual([n.run.status().run.state.bad, n.store.complaints(x.id)], [[toHex(x.evil.key)], []]);
  }
});

// ruling 21954 on #6273: the crooked deal is dropped as the malformed one is, with no complaint
test('one check with a malformed deal, a crooked one and good ones: each is found and dropped, and neither is complained of', async () => {
  const x = await six(), me = x.honest[0], run = { ...runOf(x.w), runId: x.id };
  const dealBy = async (n) => decodeCensusDeal((await censusKeyWork({ kind: 'deal', key: n.key, secret: n.secret, run })).bytes);
  const crooked = await dealBy(x.honest[1]), other = await dealBy(x.honest[1]);
  const deals = [LATER(x.deal), encodeCensusDeal({ ...crooked, commitments: [crooked.commitments[0], ...other.commitments.slice(1)] }), ...await Promise.all([0, 2, 3, 4].map(async (i) => encodeCensusDeal(await dealBy(x.honest[i]))))];
  const seen = await censusKeyWork({ kind: 'check', key: me.key, secret: me.secret, run, deals });
  assert.equal(seen.ok, true);
  assert.deepEqual([...seen.bad].sort(), [x.evil, x.honest[1]].map((n) => toHex(n.key)).sort());
  assert.equal('complaints' in seen, false);
  const proof = makeCensusComplaint({ deal: decodeCensusDeal(deals[1]), x: run.holders.find((h) => h.key === toHex(me.key)).ids[0], secret: me.secret, nonce: 12345n, curve: feldmanGroup });
  assert.equal((await censusComplaintHolds({ complaint: proof, deal: decodeCensusDeal(deals[1]), holders: run.holders, curve: feldmanGroup })).ok, true);
  assert.equal((await censusComplaintHolds({ complaint: { ...proof }, deal: decodeCensusDeal(LATER(crooked)), holders: run.holders, curve: feldmanGroup })).ok, false, 'a malformed deal proves nothing');
});

// ruling 21954 on #6273: a wrong share drops the deal at the node that reads it, with no complaint
test('a deal whose polynomial is zero at a holder\'s x is a good deal, and a wrong share there drops it, with no complaint', async () => {
  const x = await six(), me = x.honest[0], run = { ...runOf(x.w), runId: x.id }, at = run.holders.find((h) => h.key === toHex(me.key)).ids[0];
  const N = FIELD, coefficients = [5n, 6n, 7n, 8n].slice(0, run.needed - 1);
  const rest = coefficients.reduce((a, c, j) => (a + c * BigInt(at) ** BigInt(j + 1)) % N, 0n);
  const make = async (secret, ephemeral) => (await dealCensusKey({ holders: run.holders, runId: x.id, from: x.evil.key, needed: run.needed, secret: scalarTo32(secret), coefficients,
    ephemeralSecret: scalarTo32(ephemeral), proofNonce: 11n, curve: feldmanGroup })).deal;
  const zero = await make((N - rest) % N, 77n), shifted = await make((N - rest + 1n) % N, 77n);
  const check = (deal) => censusKeyWork({ kind: 'check', key: me.key, secret: me.secret, run, deals: [encodeCensusDeal(deal)] });
  assert.deepEqual((await check(zero)).bad, []);
  const seen = await check({ ...zero, sealed: shifted.sealed });
  assert.deepEqual([seen.ok, seen.bad], [true, [toHex(x.evil.key)]]);
  assert.equal('complaints' in seen, false);
  const dkg = new CensusDkg({ key: me.key, secret: me.secret, run, curve: feldmanGroup, random: (n) => new Uint8Array(randomBytes(n)) });
  await dkg.accept(encodeCensusDeal({ ...zero, sealed: shifted.sealed }));
  assert.deepEqual([dkg.check().crooked, dkg.bad.get(toHex(x.evil.key))], [[toHex(x.evil.key)], `a bad share at x ${at}`]);
  const c = makeCensusComplaint({ deal: { ...zero, sealed: shifted.sealed }, x: at, secret: me.secret, nonce: 12345n, curve: feldmanGroup });
  assert.equal((await censusComplaintHolds({ complaint: c, deal: { ...zero, sealed: shifted.sealed }, holders: run.holders, curve: feldmanGroup })).ok, true);
  assert.equal((await censusComplaintHolds({ complaint: c, deal: zero, holders: run.holders, curve: feldmanGroup })).ok, false);
});

test('a commitment to a coefficient of zero is a valid value', async () => {
  const x = await six(), run = runOf(x.w);
  const made = await dealCensusKey({ holders: run.holders, runId: x.id, from: x.evil.key, needed: run.needed, secret: scalarTo32(9n), coefficients: Array.from({ length: run.needed - 1 }, (_, j) => BigInt(j)),
    ephemeralSecret: scalarTo32(77n), proofNonce: 11n, curve: feldmanGroup });
  assert.ok(made.deal.commitments[1].every((b) => b === 0));
  for (const n of x.honest) assert.equal((await n.run.takeDeal(signedBy(x.evil, encodeCensusDeal(made.deal)))).ok, true);
  await oneKey(x, x.w.nodes);
});

test('a check whose job fails is not taken for done: a pass after its rest runs it again', async () => {
  const x = await six(), n = x.honest[0];
  let checks = 0, at = 0;
  n.build({ clock: () => at, work: async (job) => (job.kind === 'check' && !checks++ ? { ok: false, why: 'the worker stopped' } : censusKeyWork(job)) });
  x.w.c.mine(midpoint - x.w.c.tip);
  await n.scan.pass();
  await n.run.pass();
  assert.equal(checks, 1);
  assert.notEqual(n.run.status().run.state.checked, true);
  at += 20000;   // a failed job rests 20 s (census-key-run.js REST_FIRST_MS)
  await oneKey(x, x.honest);
  assert.equal(checks, 2);
});

test('the deals close while a deal is being checked: it is not kept', async () => {
  const x = await six(), n = x.honest[0];
  let tip = () => x.w.c.tip, asked = 0;
  n.build({ tipHeight: () => tip() });
  await n.scan.pass(); await n.run.pass();
  tip = () => (asked++ ? midpoint : x.w.c.tip);
  const said = await n.run.takeDeal(x.good);
  assert.deepEqual([said.ok, said.status, n.store.dealOf(x.id, x.evil.key)], [false, 409, null]);
  assert.match(said.why, /the deals of this run closed/);
});

// ruling 21954 on #6273: no node reads a complaint; that such a one proves nothing is asked of the protocol's check
test('a complaint about an envelope or a polynomial that a kept deal does not carry proves nothing, and no node takes it', async () => {
  const short = { 'no envelopes': () => ({ sealed: [] }), 'no envelope for the complainer': (d, at) => ({ sealed: d.sealed.filter((s) => s.x !== at) }), 'no commitments': () => ({ commitments: [] }) };
  for (const [what, change] of Object.entries(short)) {
    const x = await six(), node = x.honest[1], at = runOf(x.w).holders.find((h) => h.key === toHex(node.key)).ids[0];
    const deal = { ...x.deal, ...change(x.deal, at) };
    const made = makeCensusComplaint({ deal, x: at, secret: node.secret, nonce: 12345n, curve: feldmanGroup }), complaint = encodeCensusComplaint(made);
    const proven = await censusComplaintHolds({ complaint: made, deal, holders: runOf(x.w).holders, curve: feldmanGroup });
    assert.equal(proven.ok, false, what);
    assert.match(proven.why, /no such envelope/);
    for (const n of x.honest) {
      assert.equal((await n.run.takeDeal(signedBy(x.evil, encodeCensusDeal(deal)))).ok, true, what);
      const said = await n.run.takeComplaint(complaint);
      assert.deepEqual([said.ok, said.status, n.store.complaints(x.id)], [false, 409, []], what);
      assert.match(said.why, /takes no complaints/);
    }
    await oneKey(x, x.honest);
    for (const n of x.honest) assert.deepEqual([n.run.status().run.state.bad, n.store.complaints(x.id)], [[toHex(x.evil.key)], []], what);
  }
});

test('a deal whose envelopes are not in order does not decode: refused by every holder, kept nowhere', async () => {
  const x = await six(), bytes = encodeCensusDeal(x.deal), size = 2 + VSS_SEALED_BYTES, from = bytes.length - x.deal.sealed.length * size;
  const swapped = bytes.slice();
  swapped.set(bytes.subarray(from, from + size), from + size);
  swapped.set(bytes.subarray(from + size, from + 2 * size), from);
  for (const n of x.honest) {
    const said = await n.run.takeDeal(signedBy(x.evil, swapped));
    assert.deepEqual([said.ok, said.status, n.store.dealOf(x.id, x.evil.key)], [false, 409, null]);
  }
  await oneKey(x, x.honest);
});

test('a kept deal with a later commitment off the curve and envelopes that do not open is bad at every holder, without a complaint', async () => {
  const x = await six(), bad = decodeCensusDeal(LATER(x.deal));
  const wire = signedBy(x.evil, encodeCensusDeal({ ...bad, sealed: bad.sealed.map((s) => ({ x: s.x, bytes: new Uint8Array(VSS_SEALED_BYTES).fill(7) })) }));
  for (const n of x.honest) n.store.keepDeal(x.id, x.evil.key, wire);
  await oneKey(x, x.honest);
  for (const n of x.honest) assert.deepEqual([n.run.status().run.state.bad, n.store.complaints(x.id)], [[toHex(x.evil.key)], []]);
});

/** How many curve sums `fn` asks for: what the check of a deal's values costs, a signature's check asks for none. */
async function sumsIn(fn) {
  const real = feldmanGroup.combinePoints;
  let sums = 0;
  feldmanGroup.combinePoints = (terms) => { sums += 1; return real(terms); };
  try { await fn(); } finally { feldmanGroup.combinePoints = real; }
  return sums;
}
/** The dealer's malformed deal number `k`: bad in its last commitment, so all of it is read. */
const variant = (x, k) => signedBy(x.evil, encodeCensusDeal({ ...x.deal, commitments: [...x.deal.commitments.slice(0, -1), OFF],
  sealed: [{ x: 1, bytes: new Uint8Array(VSS_SEALED_BYTES).fill(k) }, ...x.deal.sealed.slice(1)] }));

test('one deal sent many times at once is checked once, and with a deal of the dealer kept no other is checked', async () => {
  const x = await six(), n = x.honest[0];
  const one = await sumsIn(() => n.run.takeDeal(variant(x, 1)));
  assert.ok(one > 0);
  const said = [];
  assert.equal(await sumsIn(async () => said.push(...await Promise.all(Array.from({ length: 10 }, () => n.run.takeDeal(variant(x, 2)))))), one);
  assert.ok(said.every((s) => s.ok === false && s.why === said[0].why));
  assert.equal((await n.run.takeDeal(x.good)).fresh, true);
  assert.equal(await sumsIn(async () => {
    assert.deepEqual(await n.run.takeDeal(x.good), { ok: true, fresh: false });
    assert.equal((await n.run.takeDeal(variant(x, 3))).ok, false);
  }), 0);
});

/** The five take the last holder's doors for `answer(url)`; every other door is as it was. */
const doorsOf = (x, answer) => async (url, opts = {}) => {
  const u = new URL(url);
  if (u.host !== 'n5') return x.w.fetchFn(url, opts);
  return opts.method === 'POST' ? { ok: true, status: 200, text: async () => '' } : answer(u);
};
const lists = (x, tags) => ({ ok: true, status: 200, json: async () => ({ dealers: [], tags, twins: [], statements: [], complaints: [] }) });
const bytesOf = (wire) => ({ ok: true, status: 200, arrayBuffer: async () => wire.slice().buffer });

test('a peer that answers for other dealers with a deal of its own costs no check of its values', async () => {
  const x = await six(), n = x.honest[0], asked = [];
  const tags = Object.fromEntries(x.honest.map((h) => [toHex(h.key), 'ab'.repeat(64)]));
  n.build({ fetchFn: doorsOf(x, (u) => (u.pathname === '/census-dkg' ? lists(x, tags) : (asked.push(u.searchParams.get('dealer')), bytesOf(variant(x, 1))))) });
  await n.scan.pass();
  assert.equal(await sumsIn(() => n.run.pass()), 0);
  assert.deepEqual(asked.sort(), Object.keys(tags).sort());
  assert.deepEqual(n.store.twinDealers(x.id), []);
});

test('comparing with one slow peer stops after three timeouts\' time, and the next pass goes on', async () => {
  const x = await six(), n = x.honest[0], asked = [];
  const tags = Object.fromEntries(x.honest.map((h) => [toHex(h.key), 'ab'.repeat(64)]));
  n.build({ timeoutMs: 20, fetchFn: doorsOf(x, async (u) => {
    if (u.pathname === '/census-dkg') return lists(x, tags);
    asked.push(u.searchParams.get('dealer'));
    await new Promise((done) => setTimeout(done, 40));
    return bytesOf(variant(x, 1));
  }) });
  await n.scan.pass(); await n.run.pass();
  assert.ok(asked.length >= 1 && asked.length <= 2, `${asked.length} asked in one pass`);
  for (let i = 0; i < 6; i++) await n.run.pass();
  assert.deepEqual([...asked].sort(), Object.keys(tags).sort(), 'every one asked for, once');
});

test('a malformed deal that an older version kept gives way to the dealer\'s good one: sent, compared, or fetched after the others made the key', async () => {
  for (const way of ['sent', 'compared', 'fetched']) {
    const x = await six(), [late, ...rest] = x.honest;
    late.store.keepDeal(x.id, x.evil.key, signedBy(x.evil, LATER(x.deal)));
    // 'fetched': its peers list no tags, so only the deals of the record that won are asked for
    if (way === 'fetched') {
      late.build({ fetchFn: async (url, opts) => {
        const said = await x.w.fetchFn(url, opts);
        return new URL(url).pathname === '/census-dkg' ? { ...said, json: async () => ({ ...await said.json(), tags: {} }) } : said;
      } });
      await late.scan.pass();
    }
    for (const n of rest) assert.equal((await n.run.takeDeal(x.good)).ok, true);
    if (way === 'sent') assert.deepEqual(await late.run.takeDeal(x.good), { ok: true, fresh: true });
    if (way === 'compared') { await late.run.pass(); assert.deepEqual(late.store.dealOf(x.id, x.evil.key), x.good); }
    if (way === 'fetched') {
      await x.w.to(midpoint + 1); await x.w.pass(2);
      const { recordId } = rest[0].run.heldOf(toHex(x.id)), node = toHex(x.evil.key);
      assert.notEqual(late.run.heldOf(toHex(x.id)).recordId, recordId, 'the late one signed the record without that dealer');
      // the dealer signs as the four do: five of six, the threshold
      const signature = toHex(schnorr.sign(fromHex(recordId), x.evil.secret));
      for (const n of x.honest) assert.equal(n.run.takeStatement({ run: toHex(x.id), node, recordId, signature }).ok, true);
      await x.w.pass(4);
      assert.equal(new Set(x.honest.map((n) => n.run.status().run.state.publicKey ?? null)).size, 1);
      assert.ok(Number.isInteger(late.run.status().run.state.complete));
      continue;
    }
    await oneKey(x, x.w.nodes);
  }
});

test('a peer that names the other deal\'s tag and never hands it over does not hide a dealer of two deals', async () => {
  const x = await six(), dealer = toHex(x.evil.key);
  const again = await censusKeyWork({ kind: 'deal', key: x.evil.key, secret: x.evil.secret, run: { ...runOf(x.w), runId: x.id } });
  const wires = [x.good, signedBy(x.evil, again.bytes)], tag = (w) => toHex(w.slice(-64));
  for (const [i, n] of x.honest.entries()) {
    assert.equal((await n.run.takeDeal(wires[i % 2])).ok, true);
    // the dealer's doors answer first with the tag this holder lacks, and refuse the deal; the honest ones answer a moment later
    const doors = doorsOf(x, (u) => (u.pathname === '/census-dkg' ? lists(x, { [dealer]: tag(wires[1 - (i % 2)]) }) : { ok: false, status: 404 }));
    n.build({ fetchFn: async (url, opts) => { if (new URL(url).host !== 'n5') await new Promise((done) => setTimeout(done, 5)); return doors(url, opts); } });
    await n.scan.pass();
  }
  await oneKey(x, x.honest);
  for (const n of x.honest) assert.deepEqual(n.store.twinDealers(x.id), [dealer]);
});

test('a peer that lists the others\' statements with wrong signatures does not hide the true ones', async () => {
  const x = await six(), late = x.honest[0], run = toHex(x.id), wrong = '11'.repeat(64);
  // nobody's statement reaches the late one by itself: it reads them from its peers, and the dealer's list answers first
  const cut = async (url, opts = {}) => {
    const u = new URL(url);
    if (opts.method === 'POST' && u.host === 'n0' && u.pathname === '/census-dkg/statement') throw new Error('lost');
    return x.w.fetchFn(url, opts);
  };
  const lies = () => ({ ok: true, status: 200, json: async () => ({ dealers: [], tags: {}, twins: [], complaints: [],
    statements: x.honest.slice(1).flatMap((n) => n.store.statements(x.id)).map((s) => ({ node: toHex(s.node), recordId: toHex(s.recordId), signature: wrong })) }) });
  for (const n of x.honest.slice(1)) n.build({ fetchFn: cut });
  const doors = doorsOf(x, (u) => (u.pathname === '/census-dkg' ? lies() : { ok: false, status: 404 }));
  late.build({ fetchFn: async (url, opts) => { if (new URL(url).host !== 'n5') await new Promise((done) => setTimeout(done, 5)); return doors(url, opts); } });
  for (const n of x.honest) await n.scan.pass();
  await oneKey(x, x.honest);
  assert.equal(late.run.heldOf(run).statements.filter((s) => s.signature === wrong).length, 0);
});

test('a peer that answers with no object, or with lists of anything, stops nobody', async () => {
  const junk = [null, 7, 'x'.repeat(200000), { statements: [null, 7], node: {} }];
  for (const said of [null, 7, 'text', [], { statements: null, complaints: 7, tags: 'x', twins: {}, dealers: {} }, { statements: junk, complaints: junk, tags: null, twins: junk, dealers: junk, signatures: junk }]) {
    const x = await six();
    for (const n of x.honest) { n.build({ fetchFn: doorsOf(x, (u) => (u.pathname === '/census-dkg' ? { ok: true, status: 200, json: async () => said } : { ok: false, status: 404 })) }); await n.scan.pass(); }
    await oneKey(x, x.honest);
  }
});

// ruling 21954 on #6273: a complaint in a peer's list is not read; only the node that cannot read the deal drops it
test('a complaint in a peer\'s list is not read: only the node that cannot read the deal drops it, and four readers of five needed make no key', async () => {
  const x = await six(), at = runOf(x.w).holders.find((h) => h.key === toHex(x.honest[0].key)).ids[0];
  const crooked = signedBy(x.evil, encodeCensusDeal({ ...x.deal, sealed: x.deal.sealed.map((e) => (e.x === at ? { ...e, bytes: new Uint8Array(VSS_SEALED_BYTES).fill(9) } : e)) }));
  const deal = decodeCensusDeal(crooked.slice(0, -64)), made = makeCensusComplaint({ deal, x: at, secret: x.honest[0].secret, nonce: 12345n, curve: feldmanGroup });
  assert.equal((await censusComplaintHolds({ complaint: made, deal, holders: runOf(x.w).holders, curve: feldmanGroup })).ok, true);
  let listed = 0;
  const doors = doorsOf(x, (u) => (u.pathname === '/census-dkg'
    ? { ok: true, status: 200, json: async () => (listed++, { dealers: [], tags: {}, twins: [], statements: [], complaints: [toHex(encodeCensusComplaint(made))] }) } : { ok: false, status: 404 }));
  for (const n of x.honest) { n.build({ fetchFn: doors }); await n.scan.pass(); await n.run.pass(); assert.equal((await n.run.takeDeal(crooked)).ok, true); }
  await x.w.to(midpoint + 1);
  await x.w.pass(4);
  assert.ok(listed > 0, 'the list with the complaint was asked for');
  for (const n of x.honest) assert.deepEqual(n.store.complaints(x.id), []);
  const states = x.honest.map((n) => n.run.status().run.state);
  assert.deepEqual(states.map((s) => s.bad), [[toHex(x.evil.key)], [], [], [], []]);
  assert.equal(new Set(states.slice(1).map((s) => s.recordId)).size, 1, 'the four that read the deal sign one record');
  assert.notEqual(states[0].recordId, states[1].recordId);
  x.w.c.mine(WINDOW);
  await x.w.pass(3);
  for (const n of x.honest) assert.deepEqual([n.run.status().run.state.failed, n.run.status().run.state.complete ?? null], [true, null]);
});

// ruling 21954 on #6273: no complaint is taken or read, so the five that read the deal keep it
test('a complaint is not read, before its deal is here or after it: the five that read the deal make the key with it', async () => {
  // seven holders, five needed: the sixth deals, crooked for the seventh, whose true complaint the five are offered
  const w = network(Array.from({ length: 7 }, () => BOND), { down: [5, 6] }), [dealer, victim] = w.nodes.slice(5), honest = w.nodes.slice(0, 5);
  await w.pass(2);
  const id = fromHex(honest[0].run.status().run.runId), run = { ...runOf(w), runId: id };
  const deal = decodeCensusDeal((await censusKeyWork({ kind: 'deal', key: dealer.key, secret: dealer.secret, run })).bytes);
  const at = run.holders.find((h) => h.key === toHex(victim.key)).ids[0];
  const crooked = { ...deal, sealed: deal.sealed.map((e) => (e.x === at ? { ...e, bytes: new Uint8Array(VSS_SEALED_BYTES).fill(9) } : e)) };
  const made = makeCensusComplaint({ deal: crooked, x: at, secret: victim.secret, nonce: 12345n, curve: feldmanGroup }), complaint = encodeCensusComplaint(made);
  assert.equal((await censusComplaintHolds({ complaint: made, deal: crooked, holders: run.holders, curve: feldmanGroup })).ok, true);
  let listed = 0;
  for (const n of honest.slice(3)) {
    n.build({ fetchFn: async (url, opts = {}) => (new URL(url).host === 'n6' && opts.method !== 'POST'
      ? { ok: true, status: 200, json: async () => (listed++, { dealers: [], tags: {}, twins: [], statements: [], complaints: [toHex(complaint)] }) } : w.fetchFn(url, opts)) });
    await n.scan.pass(); await n.run.pass();
    assert.equal(n.store.complaints(id).length, 0);
  }
  assert.ok(listed > 0, 'the list with the complaint was asked for');
  for (const n of honest.slice(0, 3)) assert.equal((await n.run.takeComplaint(complaint)).status, 409);   // before the deal
  for (const n of honest) assert.equal((await n.run.takeDeal(signedBy(dealer, encodeCensusDeal(crooked)))).ok, true);
  for (const n of honest.slice(0, 3)) assert.equal((await n.run.takeComplaint(complaint)).ok, false);     // and after it
  await oneKey({ w, honest }, [...honest, dealer]);
  for (const n of honest) assert.deepEqual([n.run.status().run.state.bad, n.store.complaints(id)], [[], []]);
});

test('a dealer that one peer lists as proven many times is asked for once in a pass, also when the peer hangs up', async () => {
  const x = await six(), n = x.honest[0], dealer = toHex(x.evil.key);
  let asked = 0;
  n.build({ fetchFn: doorsOf(x, (u) => {
    if (u.pathname === '/census-dkg') return { ok: true, status: 200, json: async () => ({ dealers: [], tags: {}, twins: Array(500).fill(dealer), statements: [], complaints: [] }) };
    asked += 1; throw new Error('reset');
  }) });
  await n.scan.pass(); await n.run.pass();
  assert.equal(asked, 1);
});

// ruling 21954 on #6273: there is nothing to judge, on this pass or a later one
test('a complaint in a peer\'s list is not judged on any pass: nothing is computed and nothing kept', async () => {
  const x = await six(), [late, ...rest] = x.honest, at = runOf(x.w).holders.find((h) => h.key === toHex(rest[0].key)).ids[0];
  const crooked = signedBy(x.evil, encodeCensusDeal({ ...x.deal, sealed: x.deal.sealed.map((e) => (e.x === at ? { ...e, bytes: new Uint8Array(VSS_SEALED_BYTES).fill(9) } : e)) }));
  const deal = decodeCensusDeal(crooked.slice(0, -64)), made = makeCensusComplaint({ deal, x: at, secret: rest[0].secret, nonce: 12345n, curve: feldmanGroup });
  assert.equal((await censusComplaintHolds({ complaint: made, deal, holders: runOf(x.w).holders, curve: feldmanGroup })).ok, true);
  let listed = 0;
  late.build({ fetchFn: doorsOf(x, (u) => (u.pathname === '/census-dkg'
    ? { ok: true, status: 200, json: async () => (listed++, { dealers: [], tags: {}, twins: [], statements: [], complaints: [toHex(encodeCensusComplaint(made))] }) } : { ok: false, status: 404 })) });
  await late.scan.pass();
  late.store.keepDeal(x.id, x.evil.key, crooked);
  assert.equal(await sumsIn(async () => { await late.run.pass(); await late.run.pass(); }), 0);
  assert.ok(listed > 0, 'the list with the complaint was asked for');
  assert.deepEqual([late.store.complaints(x.id), late.store.dealOf(x.id, x.evil.key)], [[], crooked]);
});
