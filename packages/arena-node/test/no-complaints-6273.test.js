// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// WHAT A SEAT DOES NOT PUBLISH (ruling 21954 on kanban #6273). A seat that cannot use a deal of a key making drops it and tells nobody: no answer
// and no post of a seat holds the point the seat shares with a deal's ephemeral key, for the claim key and for the census key, also when a row
// of older code is still in its store. A deal that is bad for one member costs the others nothing.
// Real Dkg, real stores, the functions behind the doors; only the clock, the chain and the wire are in memory.
// The mixed committee reads the source before the ruling from ARENA_OLD_TREE (a folder that holds packages/). ARENA_OLD_TREE_NEEDED=1 makes
// a missing one a failure; without both the case is skipped by name, as in a checkout that has no older source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, CensusDkg, dealDigest } from '../src/dkg.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { CensusKeyStore } from '../src/census-key-store.js';
import { createCensusKeyScan } from '../src/census-key-chain.js';
import { createCensusKeyRun } from '../src/census-key-run.js';
import { censusKeyWork } from '../src/census-key-work.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { dealContribution, decodeContribution, encodeContribution } from '../../arena-protocol/src/dkg.js';
import { sealShare } from '../../arena-protocol/src/seal.js';
import { claimKeyAttestationId, claimKeyIsAttested } from '../../arena-protocol/src/claim-key.js';
import { censusDealId, censusRunId, dealCensusKey, decodeCensusDeal, encodeCensusComplaint, encodeCensusDeal, joinSignedCensusDeal, makeCensusComplaint,
  splitSignedCensusDeal } from '../../arena-protocol/src/census-dkg.js';
import { censusKeyShares } from '../../arena-protocol/src/census-key.js';
import { CENSUS_KEY_BOND_MIN } from '../../arena-protocol/src/genesis.js';
import { BOND_MATURITY_OFFSET } from '../../arena-protocol/src/bond-script.js';
import { clocksFor } from '../../arena-protocol/src/federation-slash.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';
import { setTagNetwork } from '../../arena-protocol/src/tag-switch.js';
setTagNetwork('testnet4');

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };

/** Whether `said` (bytes or text) holds `point`: raw, in hex, or in base64 of either. */
function holdsPoint(said, point) {
  const hex = toHex(point), at = (b) => b.includes(Buffer.from(point)) || b.toString('latin1').toLowerCase().includes(hex);
  const b = Buffer.from(said);
  return at(b) || (b.toString('latin1').match(/[A-Za-z0-9+/_-]{43,}={0,2}/g) || []).some((m) => at(Buffer.from(m, 'base64')));
}

test('control: the search finds a point raw, in hex and in base64, alone and inside a longer record', () => {
  const p = rand(32), rec = Buffer.concat([rand(7), p, rand(9)]);
  for (const said of [p, rec, toHex(p).toUpperCase(), rec.toString('hex'), JSON.stringify({ a: rec.toString('base64') }), JSON.stringify({ a: Buffer.from(rec.toString('hex')).toString('base64') })])
    assert.equal(holdsPoint(said, p), true);
  assert.equal(holdsPoint(JSON.stringify({ a: rec.toString('base64') }), rand(32)), false);
});

// ---- the claim key -------------------------------------------------------------------------------------------------------------------------
const T0 = 1_000_000, NEEDED = 5;
const CURRENT = { openStore, Round, Dkg };

/** Seven members; `silent` (or -1) serves only the one signed deal it was given. `old` are the members on the source before the ruling. */
function committee({ silent = 0, old = [], before = null, voidAfterMs = 100_000 } = {}) {
  const clock = { now: T0 }, dkgs = [], said = [], c = { deal: null, dealSig: null, published: Array.from({ length: 7 }, () => []) };
  const doors = async (i, u, method, body, header) => {
    const d = dkgs[i], epoch = fromHex(u.searchParams.get('epoch'));
    const say = (b, status = 200, headers = {}) => { c.published[i].push(Buffer.from(b)); return new Response(b, { status, headers }); };
    if (i === silent) return u.pathname === '/dkg' && method === 'GET' && c.deal ? new Response(c.deal, { headers: { 'x-arena-deal-sig': c.dealSig } }) : new Response('no', { status: 409 });
    if (u.pathname === '/dkg' && method === 'POST') { const r = await d.accept(new Uint8Array(body), header); return r.ok ? say('ok') : say(r.why, r.asksDealer ? 202 : 409); }
    if (u.pathname === '/dkg') { const h = d.round.epoch(epoch); return h && h.mine ? say(h.mine, 200, { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) }) : say('none', 404); }
    if (u.pathname === '/dkg-agreement') { const a = u.searchParams.get('kind') === 'confirm' ? d.confirmationBytes(epoch) : d.agreementBytes(epoch); return a.ok ? say(a.bytes) : say(a.why, 409); }
    if (u.pathname === '/dkg-attempts') { const a = method === 'POST' ? await d.answerProposal(epoch, String(body)) : d.attemptsBytes(epoch); return a.ok ? say(a.text) : say(a.why, 409); }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < 7; i++) {
    const S = old.includes(i) ? before : CURRENT;
    const fetcher = async (url, o = {}) => {
      if (o.body) c.published[i].push(Buffer.from(o.body));
      const u = new URL(url);
      return doors(Number(u.hostname.slice(1)), u, o.method || 'GET', o.body, (o.headers || {})['x-arena-deal-sig'] || null);
    };
    dkgs.push(new S.Dkg(new S.Round(S.openStore(':memory:')), { curve, random: rand, fetcher, qualified: true, deadlineMs: 30000, windowMs: 20000, lateMs: 10000, now: () => clock.now }));
  }
  const nodes = dkgs.map((d) => d.round.pubkey), present = [0, 1, 2, 3, 4, 5, 6].filter((i) => i !== silent);
  const opts = { needed: NEEDED, seatingCloseMs: T0, voidAtMs: T0 + voidAfterMs };
  const steps = async (n) => {
    for (let s = 0; s < n; s++) {
      for (let twice = 0; twice < 2; twice++) for (const i of present) said[i] = await dkgs[i].run(nodes, dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i), { ...opts });
      clock.now += 5000;
    }
  };
  const epoch = () => dkgs[present[0]].epochFor(nodes).epochId;
  /** Every door asked once more of every present member, by a stranger. */
  const askAll = async () => {
    const e = toHex(epoch());
    for (const i of present) {
      for (const path of ['/dkg?', '/dkg-attempts?', '/dkg-agreement?', '/dkg-agreement?kind=confirm&']) await doors(i, new URL(`http://n${i}${path}epoch=${e}`), 'GET');
      await doors(i, new URL(`http://n${i}/dkg-attempts?epoch=${e}`), 'POST', JSON.stringify({ from: null, messages: [], dealings: [] }));
      if (c.deal) await doors(i, new URL(`http://n${i}/dkg?epoch=${e}`), 'POST', c.deal, c.dealSig);
    }
  };
  const holders = () => present.map((i) => ({ i, h: dkgs[i].signerNodeFor(nodes) })).filter((x) => x.h.ok);
  const keys = () => new Set(holders().map((x) => toHex(x.h.pool.groupPublicKey)));
  return Object.assign(c, { dkgs, nodes, clock, steps, epoch, askAll, holders, keys, present, said });
}

/** The silent member's one signed deal: crooked for `victims`; `foreign` (an ephemeral key nobody here holds) makes it open for no member. */
async function giveDeal(c, { victims = [], foreign = null } = {}) {
  const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)), e = rand(32);
  const dealt = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: c.epoch(), from: c.nodes[0], ephemeralSecret: e, ephemeralPubkey: curve.pointX(e),
    coefficients: Array.from({ length: NEEDED - 1 }, scalar), needed: NEEDED, curve });
  assert.equal(dealt.ok, true, dealt.why);
  const deal = dealt.contribution;
  for (const v of victims) {
    const s = deal.shares.find((x) => toHex(x.signerNodePubkey) === toHex(c.nodes[v]));
    s.sealed = await sealShare({ value: scalar(), signerNode: s.signerNode, signerNodePubkey: s.signerNodePubkey, ephemeralSecret: e, curve });
  }
  if (foreign) { deal.ephemeralPubkey = foreign; for (const s of deal.shares) s.sealed = rand(s.sealed.length); }
  c.deal = encodeContribution(deal);
  c.dealSig = toHex(schnorr.sign(dealDigest(c.epoch(), c.deal), c.dkgs[0].round.identity.secret));
  return deal;
}
const pointOf = (c, i, ephemeral) => curve.ecdhShared(c.dkgs[i].round.identity.secret, ephemeral);
const noPoints = (c, ephemeral, who = c.present) => {
  for (const i of who) {
    assert.ok(c.published[i].length > 10, `member ${i} was asked and answered`);
    for (const j of c.present) assert.equal(c.published[i].some((said) => holdsPoint(said, pointOf(c, j, ephemeral))), false, `member ${i} published the point member ${j} shares with that key`);
  }
};
const namesNobody = (c, who = c.present) => { for (const i of who) for (const kind of ['dealbad-', 'dealeq-']) assert.equal(c.dkgs[i].round.dkgAttemptsOfKind(c.epoch(), kind).length, 0, `member ${i} keeps no ${kind} row`); };

test('#6273 (a) claim key: a deal that names an ephemeral key of somebody else: no answer of any member holds a point shared with it', async () => {
  const c = committee(), foreign = curve.pointX(rand(32));
  await giveDeal(c, { foreign });
  const why = await c.dkgs[1].run(c.nodes, [], { needed: NEEDED, seatingCloseMs: T0 }).then(() => c.dkgs[1].take(c.deal, { sig: c.dealSig }));
  assert.match(why.why, /does not open/, 'the deal is refused at its share, not at its shape');
  await c.steps(16);
  await c.askAll();
  noPoints(c, foreign);
  namesNobody(c);
  assert.deepEqual([c.holders().length, c.keys().size], [6, 1], 'every member dropped it by itself, and the six others make the key');
});

test('#6273 (b) claim key: a row that older code stored is not served and counts nowhere', async () => {
  const c = committee({ silent: -1 });
  await c.steps(2);                                   // all have dealt; nothing is signed before D
  const deal = decodeContribution(c.dkgs[3].round.epoch(c.epoch()).mine), dealer = toHex(c.nodes[3]);
  const share = deal.shares.find((s) => toHex(s.signerNodePubkey) === toHex(c.nodes[2]));
  const complaint = makeCensusComplaint({ deal: { runId: deal.epochId, from: deal.from, ephemeralPubkey: deal.ephemeralPubkey }, x: share.signerNode, secret: c.dkgs[2].round.identity.secret, nonce: scalar(), curve });
  const row = JSON.stringify({ deal: Buffer.from(encodeContribution(deal)).toString('base64'), sig: c.dkgs[3].dealSigHex(c.epoch(), dealer), complaint: toHex(encodeCensusComplaint(complaint)) });
  assert.equal(holdsPoint(row, pointOf(c, 2, deal.ephemeralPubkey)), true, 'the row holds the point');
  for (const d of c.dkgs) assert.ok(d.keepAttempt(c.epoch(), `dealbad-${dealer}`, 0, row));
  await c.steps(14);
  await c.askAll();
  noPoints(c, deal.ephemeralPubkey);
  assert.deepEqual([c.holders().length, c.keys().size], [7, 1]);
  for (const d of c.dkgs) {
    const [formed] = d.round.dkgAttemptsOfKind(c.epoch(), 'formed');
    assert.ok(JSON.parse(formed.text).q.includes(dealer), 'the dealer the row names is in the set of the key');
    assert.equal(d.round.dkgAttemptsOfKind(c.epoch(), 'dealbad-').length, 1, 'the row stays in the store');
  }
});

test('#6273 (c) claim key: a deal bad for one member: the five others make the key, that member keeps no share and says nothing', async () => {
  const c = committee();
  const deal = await giveDeal(c, { victims: [1] });
  await c.steps(24);
  await c.askAll();
  assert.deepEqual([c.holders().map((x) => x.i), c.keys().size], [[2, 3, 4, 5, 6], 1]);
  noPoints(c, deal.ephemeralPubkey);
  namesNobody(c);
});

test('#6273 (c) claim key: fewer than five readers: no key, the round is VOID past the cut-off, nobody is named', async () => {
  const c = committee();
  const deal = await giveDeal(c, { victims: [1, 2, 3] });
  await c.steps(24);
  await c.askAll();
  assert.equal(c.holders().length, 0, 'no member holds a share, so none can attest a key and no stake is taken');
  for (const i of c.present) assert.deepEqual([c.said[i].ok, c.said[i].void], [false, true], c.said[i].why);
  noPoints(c, deal.ephemeralPubkey);
  namesNobody(c);
});

test('control (d) claim key: seven honest members make one key as before', async () => {
  const c = committee({ silent: -1 });
  await c.steps(16);
  assert.deepEqual([c.holders().length, c.keys().size], [7, 1]);
  namesNobody(c);
});

const OLD = process.env.ARENA_OLD_TREE || '', oldSrc = (f) => join(OLD, 'packages/arena-node/src', f), haveOld = !!OLD && existsSync(oldSrc('dkg.js'));
test('#6273 (e) claim key: members on the source before the ruling beside new ones: one key or VOID, and a key counts only with five holders',
  { skip: !haveOld && process.env.ARENA_OLD_TREE_NEEDED !== '1' ? 'ARENA_OLD_TREE names no source from before ruling 21954' : false }, async () => {
    assert.ok(haveOld, 'this run needs ARENA_OLD_TREE: a folder with packages/arena-node/src from before ruling 21954');
    const load = (f) => import(pathToFileURL(oldSrc(f)).href);
    const before = { openStore: (await load('store.js')).openStore, Round: (await load('round.js')).Round, Dkg: (await load('dkg.js')).Dkg };
    assert.equal(typeof before.Dkg.prototype.hearComplaint, 'function', 'that tree is from before the ruling');
    for (const { old, victims } of [{ old: [1, 2, 3], victims: null }, { old: [1, 2, 3], victims: [1] }, { old: [1, 2, 3], victims: [4] }, { old: [1, 2], victims: [1, 4] }, { old: [1, 2, 3, 4], victims: [1, 5] }, { old: [1, 2, 3, 4, 5], victims: [1] }]) {
      const c = committee({ silent: victims ? 0 : -1, old, before }), what = `old ${old} bad for ${victims}`;
      const deal = victims ? await giveDeal(c, { victims }) : null;
      await c.steps(24);
      await c.askAll();
      const held = c.holders(), roundId = rand(32);
      console.log(`  FACTS: ${what}: ${held.length} holders, ${c.keys().size} key(s)`);
      assert.ok(c.keys().size <= 1, `${what}: never two keys`);
      if (!victims) assert.equal(held.length, 7, 'honest members of both sources make one key');
      if (held.length) {
        const claimPk = held[0].h.pool.groupPublicKey;
        const signatures = held.map(({ i }) => ({ signerNodePubkey: c.nodes[i], signature: schnorr.sign(claimKeyAttestationId({ roundId, claimPk, signerNodePubkey: c.nodes[i] }), c.dkgs[i].round.identity.secret) }));
        const stands = claimKeyIsAttested({ roundId, claimPk, signatures, signerNodes: c.nodes, settlementSlots: 7, verify: (s, d, k) => schnorr.verify(s, d, k) });
        assert.equal(stands.ok, held.length >= NEEDED, `${what}: a stake is taken only where five hold a share`);
      }
      for (const i of c.present) if (!held.some((x) => x.i === i)) assert.equal(c.said[i].ok, false, `${what}: member ${i}`);
      if (victims) noPoints(c, deal.ephemeralPubkey, c.present.filter((i) => !old.includes(i)));   // a new member hands on nothing an older one sent it
    }
  });

// ---- the census key ------------------------------------------------------------------------------------------------------------------------
const NETWORK = 'regtest', E = BOND_MATURITY_OFFSET.regtest, WINDOW = clocksFor(NETWORK).clocks.foundingWindow, NET = new Uint8Array(32).fill(9);
const START = 3 * E, MID = START + Math.floor(WINDOW / 2), BOND = CENSUS_KEY_BOND_MIN.regtest;
const verify = (s, d, k) => { try { return schnorr.verify(s, d, k); } catch { return false; } };

/** Six holders of one share each on one chain (five make a key), their doors joined in memory. */
function census() {
  const w = { tip: START, nodes: Array.from({ length: 6 }, (_, i) => { const secret = new Uint8Array(32).fill(i + 1); return { index: i, secret, key: schnorr.getPublicKey(secret), published: [] }; }) };
  const entries = w.nodes.map((n, i) => ({ pubkey: n.key, bondSats: BOND, txid: new Uint8Array(32).fill(i + 1), vout: 0, advert: { endpoint: `http://n${i}` } }));
  const hashAt = (h) => (h <= w.tip ? `a${String(h).padStart(63, '0')}` : null);
  const coinbase = fromHex('0200000001' + '00'.repeat(36) + '00ffffffff' + '01' + '0000000000000000' + '00' + '00000000');
  const block = new Uint8Array([...new Uint8Array(80), 1, ...coinbase]);
  w.door = async (n, u, method, body) => {
    const say = (ok, b) => { n.published.push(Buffer.from(b instanceof Uint8Array ? b : typeof b === 'string' ? b : JSON.stringify(b ?? null)));
      return { ok, status: ok ? 200 : 409, json: async () => b, arrayBuffer: async () => new Uint8Array(b).buffer, text: async () => String(b) }; };
    if (method === 'POST') {
      const take = { '/census-dkg/deal': () => n.run.takeDeal(new Uint8Array(body)), '/census-dkg/complaint': () => n.run.takeComplaint(new Uint8Array(body)), '/census-dkg/statement': () => n.run.takeStatement(JSON.parse(body)),
        '/census-dkg/ready': () => n.run.takeReady(JSON.parse(body)) }[u.pathname];
      const t = await take(); return say(t.ok, t.why || 'taken');
    }
    if (u.pathname === '/census-dkg') { const h = n.run.heldOf(u.searchParams.get('run')); return say(!!h, h); }
    if (u.pathname === '/census-dkg/deal') { const b = n.run.dealWire(u.searchParams.get('run'), u.searchParams.get('dealer'), u.searchParams.get('twin')); return say(!!b, b); }
    if (u.pathname === '/census-dkg/ready') { const h = n.run.readyHeld(u.searchParams.get('key'), u.searchParams.get('run')); return say(!!h, h); }
    throw new Error(`no door ${u.pathname}`);
  };
  for (const n of w.nodes) {
    n.db = openStore(':memory:'); n.store = new CensusKeyStore(n.db);
    const shared = { store: n.store, network: NETWORK, networkId: NET, firstHeight: START, foundingWindow: WINDOW, censusConfirmations: 1, tipHeight: () => w.tip, blockHashAt: hashAt, censusEntriesAt: () => entries };
    n.scan = createCensusKeyScan({ ...shared, censusKey0: null, blockAt: () => block, censusNamedAt: () => ({}), verify });
    n.run = createCensusKeyRun({ ...shared, key: n.key, secret: n.secret, standing: n.scan.standing, scannedTo: n.scan.scannedTo, plan: n.scan.planAt, reshareList: n.scan.reshareList, generationOf: n.scan.generationOf, work: censusKeyWork,
      post: async () => ({ ok: false, why: 'no wallet here' }),
      fetchFn: async (url, o = {}) => { if (o.body) n.published.push(Buffer.from(o.body)); const u = new URL(url); return w.door(w.nodes[Number(u.hostname.slice(1))], u, o.method || 'GET', o.body); } });
  }
  w.pass = async (rounds) => { for (let i = 0; i < rounds; i++) for (const n of w.nodes) { await n.scan.pass(); await n.run.pass(); } };
  w.to = async (h) => { while (w.tip < h) { w.tip += 1; await w.pass(2); } };
  w.askAll = async (id) => { for (const n of w.nodes) for (const path of [`/census-dkg?run=${id}`, ...w.nodes.map((d) => `/census-dkg/deal?run=${id}&dealer=${toHex(d.key)}`)]) await w.door(n, new URL(`http://n${n.index}${path}`), 'GET'); };
  w.noPoints = (ephemeral) => { for (const n of w.nodes) { assert.ok(n.published.length > 10); for (const m of w.nodes) assert.equal(n.published.some((said) => holdsPoint(said, curve.ecdhShared(m.secret, ephemeral))), false, `node ${n.index} published the point node ${m.index} shares with that key`); } };
  // the signed set is read by heldOf: the status leaves it out
  w.states = () => w.nodes.map((n) => { const { run } = n.run.status(); return { ...run.state, set: n.run.heldOf(run.runId).set }; });
  return w;
}
const storedDeal = (n, id, dealer) => decodeCensusDeal(splitSignedCensusDeal(n.store.dealOf(id, dealer)).bytes);

test('#6273 (f) census key: a deal that names an ephemeral key of somebody else: no answer and no post of any node holds a point shared with it', async () => {
  const w = census(), foreign = curve.pointX(rand(32)), evil = w.nodes[5];
  await w.pass(2);
  const hex = w.nodes[0].run.status().run.runId, id = fromHex(hex);
  const deal = storedDeal(evil, id, evil.key);
  deal.ephemeralPubkey = foreign; deal.sealed = deal.sealed.map((s) => ({ x: s.x, bytes: rand(s.bytes.length) }));
  const bytes = encodeCensusDeal(deal), wire = joinSignedCensusDeal(bytes, schnorr.sign(censusDealId(decodeCensusDeal(bytes)), evil.secret));
  for (const n of w.nodes) assert.equal(n.db.prepare('UPDATE census_key_deals SET wire = ? WHERE dealer = ?').run(Buffer.from(wire), Buffer.from(evil.key)).changes, 1);
  await w.to(MID + 2);
  await w.pass(2);
  await w.askAll(hex);
  w.noPoints(foreign);
  const s = w.states();
  assert.equal(new Set(s.map((x) => x.recordId)).size, 1);
  for (const x of s) { assert.deepEqual(x.bad, [toHex(evil.key)]); assert.ok(Number.isInteger(x.complete), 'the key is made without that deal'); assert.equal(x.set.length, 5); }
});

test('#6273 (f) census key: a stored complaint of older code is not served and drops no dealer, and none is taken', async () => {
  const w = census(), dealer = w.nodes[3], from = w.nodes[2];
  await w.pass(2);
  const hex = w.nodes[0].run.status().run.runId, id = fromHex(hex), deal = storedDeal(from, id, dealer.key);
  const { holders } = censusKeyShares({ entries: w.nodes.map((n, i) => ({ pubkey: n.key, bondSats: BOND, txid: new Uint8Array(32).fill(i + 1), vout: 0 })), network: NETWORK });
  const bytes = encodeCensusComplaint(makeCensusComplaint({ deal, x: holders.find((h) => h.key === toHex(from.key)).ids[0], secret: from.secret, nonce: scalar(), curve }));
  assert.equal(holdsPoint(bytes, curve.ecdhShared(from.secret, deal.ephemeralPubkey)), true, 'the row holds the point');
  for (const n of w.nodes) n.store.keepComplaint(id, dealer.key, from.key, bytes);
  await w.to(MID + 2);
  await w.pass(2);
  await w.askAll(hex);
  for (const n of w.nodes) { const t = await n.run.takeComplaint(bytes); assert.deepEqual([t.ok, t.status], [false, 409]); }
  w.noPoints(deal.ephemeralPubkey);
  for (const x of w.states()) { assert.equal(x.set.length, 6, 'every deal is in the set'); assert.ok(Number.isInteger(x.complete)); }
  for (const n of w.nodes) assert.equal(n.store.complaints(id).length, 1, 'the row stays in the store');
});

for (const kind of ['that does not open', 'that is off its polynomial'])
  test(`#6273 (g) census key: the agreed set holds a deal ${kind} for this node: it keeps no share of that key`, async () => {
    const nodes = Array.from({ length: 4 }, () => { const secret = scalarTo32(scalar()); return { secret, key: schnorr.getPublicKey(secret) }; });
    const { holders, total, threshold } = censusKeyShares({ entries: nodes.map((n, i) => ({ pubkey: n.key, bondSats: BOND, txid: new Uint8Array(32).fill(i + 1), vout: 0 })), network: NETWORK });
    const run = { runId: censusRunId({ networkId: NET, epoch: 1, censusHeight: 4320, holders, threshold }), networkId: NET, epoch: 1, censusHeight: 4320, holders, threshold, needed: threshold, total };
    const live = nodes.map((n) => new CensusDkg({ key: n.key, secret: n.secret, run, curve: feldmanGroup, random: rand }));
    const e = scalarTo32(scalar()), made = await dealCensusKey({ holders, runId: run.runId, from: nodes[3].key, needed: threshold, secret: scalarTo32(scalar()), coefficients: Array.from({ length: threshold - 1 }, scalar), ephemeralSecret: e, proofNonce: scalar(), curve: feldmanGroup });
    const x = live[0].me.ids[0], at = made.deal.sealed[x - 1];
    at.bytes = kind === 'that does not open' ? rand(at.bytes.length) : await sealShare({ value: scalar(), signerNode: x, signerNodePubkey: nodes[0].key, ephemeralSecret: e, curve: feldmanGroup });
    const deals = [encodeCensusDeal(made.deal)];
    for (const d of live.slice(0, 3)) deals.push((await d.deal()).bytes);
    for (const d of live) for (const b of deals) await d.accept(b);
    for (const d of live.slice(1)) assert.equal(d.check().ok, true, 'the deal is good for the others');
    const statements = live.slice(1).map((d) => d.statement());
    for (const d of live.slice(1)) { const f = d.finish(statements); assert.equal(f.ok, true, f.why); assert.equal(f.shares.size, 1); }
    const mine = live[0].finish(statements);
    assert.equal(mine.ok, false);
    assert.equal(mine.shares, undefined, 'no share, and no wrong one');
  });
