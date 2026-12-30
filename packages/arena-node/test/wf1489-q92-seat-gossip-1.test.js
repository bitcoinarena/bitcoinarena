// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// #1489 q92-seat-gossip-1: ONE SEATED MEMBER THAT TAKES PART IN THE CLAIM-KEY ATTEMPTS AND SERVES TWO VALID DEALINGS OF ITS OWN
// (one to half the honest members, another to the rest, off its own GET /dkg) - the numbered attempts (#4056) leave it in Q, so no
// attempt ever gathers t = 5 signatures and the committee's key never forms.
//
// The whole-committee agreement (dkg-equivocation.test.js, first test) caught this split; under numbered attempts the existing test
// (second test) only shows the case where the equivocating dealer does NOT answer GET /dkg-attempts (then `answered` leaves it out).
// A dealer that answers (it runs the attempt code, signs its ABANDONs and SIGNs) is put in every proposer's Q with whichever of its two
// dealings that proposer holds - and the members holding the other one can never sign (idOf(dealer) !== the id the proposal names;
// the relayed dealing is skipped because they already hold one of that dealer). With a 3/3 split at most 3 honest + the dealer sign.
//
// Not #4088 (a member forges dealings in OTHER members' names; fix: bind c.from to the serving peer) - here the dealer serves its own
// name's dealings. Not #4131 (unsigned bundle `from`) - here the dealer answers with its own correctly signed messages.
// Safe behaviour: the six honest members form one key (the dealer left out), as they do when the equivocating dealer is silent.
//
// kanban #7583: from version 40 a dealer's signed deal takes the place of its unsigned one (model spec/tla/claim-key-deals). The doors below pass the
// deal's signature header on as server.js does, and since #6273 (ruling 22072) its dealer's proof and a refusal's evidence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { schnorr } from '../src/schnorr.js';
import { Dkg, DEAL_SIG_HEADER, DEAL_PROOF_HEADER, dealDigest } from '../src/dkg.js';
import { decodeAttemptMessage, decodeBundle, encodeAttemptMessage, encodeBundle, makeAbandon, makeProposal, makeSign } from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { LockSettlement, encodeCommitments, decodeCommitments, encodeShare } from '../src/settlement.js';
import { moneyWriters } from './money-store-stub.js';
import { keyEpochSlotStart } from '../src/key-epochs.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { dealContribution, encodeContribution, decodeContribution, contributionId, groupKeyOf, openMyContribution } from '../../arena-protocol/src/dkg.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };
const V40 = { signedDealsOnly: true };   // attemptTimingOf: what a round of version 40 or later runs with

const sortKeys = (ks) => [...ks].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));

function committee({ size = 7 } = {}) {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  // `serves(from)`: what the dealer hands member `from` instead of its own signed deal, { bytes, sig } (sig null: unsigned), or null
  const c = { attacker: null, serves: () => null, onAsk: null };
  const deal = (r, sig, proof = null) => new Response(r, { headers: { ...(sig ? { [DEAL_SIG_HEADER]: sig } : {}), ...(proof ? { [DEAL_PROOF_HEADER]: proof } : {}) } });
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (c.onAsk) await c.onAsk(from, i, u, method);
    if (u.pathname === '/dkg' && method === 'POST') {
      // the dealer tells a member it hands another deal nothing of its own one
      if (from === c.attacker && c.serves(i) && toHex(decodeContribution(new Uint8Array(o.body)).from) === toHex(dkgs[from].round.pubkey)) return new Response('not sent', { status: 500 });
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})[DEAL_SIG_HEADER] || null, (o.headers || {})[DEAL_PROOF_HEADER] || null);
      return r.ok ? new Response('ok') : new Response(r.evidence && !r.asksDealer ? `${r.why}\n${r.evidence}` : r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const other = i === c.attacker ? c.serves(from) : null;
      if (other) return deal(other.bytes, other.sig);
      const held = d.round.epoch(epoch);
      return held && held.mine ? deal(held.mine, d.dealSigHex(epoch, toHex(d.round.pubkey)), d.dealProofHex(decodeContribution(new Uint8Array(held.mine)))) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') {
      const a = await d.answerProposal(epoch, String(o.body));
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-attempts') {
      const j = u.searchParams.get('abandon');
      const a = d.attemptsBytes(epoch, j === null ? {} : { abandon: j });
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  const make = (round, i) => new Dkg(round, { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
    deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now });
  for (let i = 0; i < size; i++) dkgs.push(make(new Round(openStore(':memory:'), () => clock.now), i));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const byRank = sortKeys(nodes).map((k) => nodes.indexOf(k));
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const said = [];
  const runOne = async (i, opts) => { said[i] = await dkgs[i].run(nodes, peersOf(i), { ...K5, ...opts }); return said[i]; };
  const runAll = async (opts) => { for (let i = 0; i < size; i++) await runOne(i, opts); };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  /** Another valid deal of member `i` for this committee, at the threshold `needed`; `crookedFor` gets a share that does not open. */
  const another = async (i, { crookedFor = null, needed = 5 } = {}) => {
    const e = rand(32);
    const dealt = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: sortKeys(nodes), epochId: epoch(), from: nodes[i],
      ephemeralSecret: e, ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: needed - 1 }, scalar), needed, curve });
    assert.equal(dealt.ok, true, dealt.why);
    if (crookedFor !== null) dealt.contribution.shares.find((s) => toHex(s.signerNodePubkey) === toHex(nodes[crookedFor])).sealed[40] ^= 1;
    const bytes = encodeContribution(dealt.contribution);
    return { bytes, sig: toHex(schnorr.sign(dealDigest(epoch(), bytes), dkgs[i].round.identity.secret)) };
  };
  /** What member `i` keeps of member `dealer`: the deal's bytes and its signature, or null (unsigned). */
  const keeps = (i, dealer) => {
    const row = dkgs[i].round.contributionsOf(epoch()).find((r) => toHex(r.dealer) === toHex(nodes[dealer]));
    return { bytes: row ? toHex(row.bytes) : null, sig: dkgs[i].dealSigHex(epoch(), toHex(nodes[dealer])) };
  };
  return Object.assign(c, { dkgs, nodes, byRank, clock, make, runOne, runAll, said, epoch, another, keeps, size });
}

const kept = (d) => ({ bytes: toHex(d.bytes), sig: d.sig });
const unsigned = (d) => ({ bytes: d.bytes, sig: null });

const FAR = schnorr.getPublicKey(rand(32));
/** The ways a deal misses its committee of seven (kanban #7596), each a change of its shares. */
const NOT_WHOLE = {
  'no share for the first two': (x) => x.slice(2),
  'no share for the last two': (x) => x.slice(0, 5),
  'a share for a stranger as well': (x) => [...x, { ...x[0], signerNode: 8, signerNodePubkey: FAR }],
  'a stranger at a member\'s place': (x) => x.map((s, i) => (i === 3 ? { ...s, signerNodePubkey: FAR } : s)),
  'one member twice, at another\'s place too': (x) => x.map((s, i) => (i === 3 ? { ...s, signerNodePubkey: x[2].signerNodePubkey } : s)),
  'two members at each other\'s place': (x) => x.map((s, i) => (i === 2 || i === 3 ? { ...s, signerNodePubkey: x[5 - i].signerNodePubkey } : s)),
  'a place left out': (x) => x.map((s, i) => (i === 6 ? { ...s, signerNode: 8 } : s)),
};
/** The ways a deal misses the threshold of a committee of 5 of 7. */
const NOT_AT_THRESHOLD = {
  'a threshold of 4': (x) => ({ needed: 4, commitments: x.commitments.slice(0, 4) }),
  'a threshold of 6': (x) => ({ needed: 6, commitments: [...x.commitments, x.commitments[1]] }),
  'a threshold that is not its number of commitments': () => ({ needed: 4 }),
  'a commitment more than its threshold': (x) => ({ commitments: [...x.commitments, x.commitments[1]] }),
};
/** `deal` of member `i` with its shares changed, signed by that member. */
const reshaped = (c, i, deal, change) => altered(c, i, deal, (x) => ({ shares: change(x.shares) }));
/** `deal` of member `i` with the fields `change` answers, signed by that member. */
function altered(c, i, deal, change) {
  const x = decodeContribution(deal.bytes);
  const bytes = encodeContribution({ ...x, ...change(x) });
  return { bytes, sig: toHex(schnorr.sign(dealDigest(c.epoch(), bytes), c.dkgs[i].round.identity.secret)) };
}

const holdersOf = (c, honest) => honest.filter((i) => c.dkgs[i].signerNodeFor(c.nodes).ok);
/** The members `runs` run twice every 5 s until every one of `honest` holds its share, `steps` times at most. */
async function goOn(c, honest, { opts = V40, steps = 60, runs = honest } = {}) {
  for (let s = 0; s < steps && holdersOf(c, honest).length < honest.length; s++) {
    for (let twice = 0; twice < 2; twice++) for (const i of runs) await c.runOne(i, opts);
    c.clock.now += 5000;
  }
}

/** The committee run past its deadline until every honest member holds its share, `steps` x 5 s at most. */
async function run({ attack, rank = 0, opts = V40, steps = 60 }) {
  const c = committee();
  c.attacker = c.byRank[rank];
  const honest = c.byRank.filter((i) => i !== c.attacker);
  if (attack) {
    const second = unsigned(await c.another(c.attacker));
    c.serves = (i) => (honest.indexOf(i) >= 3 ? second : null);
  }
  const holds = () => holdersOf(c, honest);
  await goOn(c, honest, { opts, steps, runs: c.byRank.slice().sort((a, b) => a - b) });
  const keys = new Set(holds().map((i) => toHex(c.dkgs[i].signerNodeFor(c.nodes).pool.groupPublicKey)));
  return { held: holds().length, keys: keys.size, why: honest.map((i) => `${i}: ${c.said[i] && c.said[i].why}`).join(' | ') };
}

test('control: no equivocation, the key forms among the honest members', async () => {
  const r = await run({ attack: false });
  assert.ok(r.held >= 5, `only ${r.held} honest members hold a share (${r.why})`);
  assert.equal(r.keys, 1);
});

for (let rank = 0; rank < 7; rank++)
  test(`the member of rank ${rank} deals one deal signed to three members and another one unsigned to three: the six form one key`, async () => {
    const r = await run({ attack: true, rank });
    assert.equal(r.held, 6, `${r.held} of 6 honest members hold a share (${r.why.slice(0, 600)})`);
    assert.equal(r.keys, 1, 'one key');
  });

/**
 * Seven members that dealt, before the deadline; member 1 keeps `copy`, an unsigned deal of member 0. `without`: it keeps no deal of member 0
 * yet. `keyEpoch`: in that key epoch of the committee, opened a second into its slot (kanban #6202, ruling 22024: number and start are the slot's).
 */
async function withCopy(opts = V40, { without = false, keyEpoch = 0 } = {}) {
  const c = committee();
  c.attacker = 0;
  let copy = null;
  c.serves = (i) => (i === 1 ? copy : null);
  if (keyEpoch) { c.clock.now = keyEpochSlotStart(keyEpoch) + 1000; for (const x of c.dkgs) assert.equal(x.openKeyEpoch(c.nodes, keyEpoch, keyEpochSlotStart(keyEpoch)).ok, true); }
  await c.dkgs[0].deal(c.nodes, K5);
  copy = unsigned(await c.another(0));
  c.onAsk = (from, to, u, method) => {
    if (to === 1 && u.pathname === '/dkg' && method === 'POST') throw new Error('lost');
    if (without && from === 1 && to === 0 && u.pathname === '/dkg') throw new Error('lost');
  };
  await c.runAll(opts); await c.runAll(opts);
  c.onAsk = null;
  assert.deepEqual(c.keeps(1, 0), without ? { bytes: null, sig: null } : kept(copy), 'what member 1 keeps of member 0');
  const own = { bytes: new Uint8Array(c.dkgs[0].round.epoch(c.epoch()).mine), sig: c.dkgs[0].dealSigHex(c.epoch(), toHex(c.nodes[0])) };
  return { c, d: c.dkgs[1], copy, own };
}

/** `d` takes the signed deal `x`; `act` happens once, after take() read what is kept and before it writes. */
async function acceptWhile(d, x, act) {
  let landed = 0;
  d.curve = new Proxy(curve, { get: (t, k) => { if (!landed++) act(); return t[k]; } });
  try { return await d.accept(x.bytes, x.sig); }
  finally { d.curve = curve; assert.ok(landed > 0, 'it happened during the take'); }
}

/** Member `d` keeps a set of attempt 0, as its own proposal or as one it signed, that names `deal` of member 0. */
function nameInASet(c, d, kind, deal) {
  const others = d.round.contributionsOf(c.epoch()).map((r) => r.bytes).filter((b) => toHex(decodeContribution(b).from) !== toHex(c.nodes[0]));
  const q = [deal.bytes, ...others].map((b) => decodeContribution(b)).map((x) => ({ dealer: x.from, id: contributionId(x) }));
  const p = makeProposal({ epochId: c.epoch(), k: 0, proposer: d.round.pubkey, q, claimPk: new Uint8Array(33), abandons: [] }, (m) => schnorr.sign(m, d.round.identity.secret));
  d.keepAttempt(c.epoch(), kind, 0, encodeAttemptMessage(p));
}

/**
 * The bundle of attempt `k`: its proposer's proposal, naming all seven with `deal` as its dealer's, and the SIGNs of `signers`. An attempt after
 * the first one carries three ABANDONs of the one before.
 */
function attemptWith(c, k, deal, signers) {
  const by = (i) => (m) => schnorr.sign(m, c.dkgs[i].round.identity.secret);
  const proposer = c.byRank[k], dealer = toHex(decodeContribution(deal.bytes).from), epochId = c.epoch();
  const q = c.dkgs[proposer].round.contributionsOf(epochId).map((r) => decodeContribution(toHex(r.dealer) === dealer ? deal.bytes : new Uint8Array(r.bytes)));
  const abandons = k === 0 ? [] : c.byRank.slice(4).map((i) => makeAbandon({ epochId, k: k - 1, signer: c.nodes[i] }, by(i)));
  const p = makeProposal({ epochId, k, proposer: c.nodes[proposer], q: q.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: groupKeyOf(q, curve).groupPublicKey, abandons: abandons.map((a) => ({ k: a.k, signer: a.signer, sig: a.sig })) }, by(proposer));
  return encodeBundle({ from: c.nodes[proposer], messages: [p, ...signers.map((i) => makeSign({ epochId, k, signer: c.nodes[i], proposal: p.digest }, by(i)))] });
}

/** Seven members that dealt, before the deadline; the one of `rank`, T, keeps an unsigned deal of the last one. `lost` drops what others post to T. */
async function rankWithCopy(rank) {
  const c = committee();
  c.attacker = c.byRank[6];
  const T = c.byRank[rank], d = c.dkgs[T];
  await c.dkgs[c.attacker].deal(c.nodes, K5);
  const copy = unsigned(await c.another(c.attacker));
  c.serves = (i) => (i === T ? copy : null);
  const lost = (from, to, u, method) => { if (to === T && u.pathname === '/dkg' && method === 'POST') throw new Error('lost'); };
  c.onAsk = lost;
  await c.runAll(V40); await c.runAll(V40);
  assert.deepEqual(c.keeps(T, c.attacker), kept(copy));
  const own = { bytes: new Uint8Array(c.dkgs[c.attacker].round.epoch(c.epoch()).mine), sig: c.dkgs[c.attacker].dealSigHex(c.epoch(), toHex(c.nodes[c.attacker])) };
  return { c, T, d, copy, own, lost };
}

test('from version 40 the signed deal takes the place of the unsigned one, and a second signed one is the dealer\'s two-deals proof', async () => {
  const { c, d, own } = await withCopy();
  const prepare = d.round.db.prepare; const levels = [];
  d.round.db.prepare = (sql) => {
    if (/^UPDATE dkg_contributions/.test(sql)) levels.push(Number(Object.values(prepare.call(d.round.db, 'PRAGMA synchronous').get())[0]));
    return prepare.call(d.round.db, sql);
  };
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true);
  d.round.db.prepare = prepare;
  assert.deepEqual(levels, [2], 'one write, on the disk before the answer (synchronous = FULL)');
  assert.deepEqual(c.keeps(1, 0), kept(own));
  c.dkgs[1] = c.make(d.round, 1);
  assert.deepEqual(c.keeps(1, 0), kept(own), 'after a restart too');
  const third = await c.another(0);
  assert.equal((await c.dkgs[1].accept(third.bytes, third.sig)).ok, false);
  assert.equal(c.dkgs[1].dealerEquivocated(c.epoch(), toHex(c.nodes[0])), true);
  assert.deepEqual(c.keeps(1, 0), kept(own));
});

test('below version 40 the unsigned deal stays as it was kept', async () => {
  const { c, d, copy, own } = await withCopy({});
  assert.match((await d.accept(own.bytes, own.sig)).why, /keeps another deal of that dealer, unsigned/);
  assert.deepEqual(c.keeps(1, 0), kept(copy));
  await d.run(c.nodes, [], { ...K5, ...V40 });
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true, 'a round of version 40 runs the committee: replaced');
  assert.deepEqual(c.keeps(1, 0), kept(own));
});

for (const kind of ['proposal', 'seen'])
  test(`an unsigned deal named in a set this member ${kind === 'seen' ? 'signed' : 'proposed'} stays`, async () => {
    const { c, d, copy, own } = await withCopy();
    nameInASet(c, d, kind, copy);
    assert.match((await d.accept(own.bytes, own.sig)).why, /keeps another deal of that dealer, unsigned/);
    assert.deepEqual(c.keeps(1, 0), kept(copy));
  });

test('an unsigned deal stays once this member holds its share of the key', async () => {
  const { c, d, copy, own } = await withCopy();
  const held = d.round.epoch(c.epoch());
  d.round.putEpoch({ epochId: c.epoch(), signerNodes: held.signerNodes, share: rand(32), signerNodeNo: 1, groupPubkey: new Uint8Array(33), negated: false });
  assert.match((await d.accept(own.bytes, own.sig)).why, /keeps another deal of that dealer, unsigned/);
  assert.deepEqual(c.keeps(1, 0), kept(copy));
});

test('an unsigned deal stays where the key takes the whole committee\'s deals', async () => {
  const { c, d, copy, own } = await withCopy();
  d.qualified = false;
  assert.match((await d.accept(own.bytes, own.sig)).why, /keeps another deal of that dealer, unsigned/);
  assert.deepEqual(c.keeps(1, 0), kept(copy));
  d.qualified = true;
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true, 'by attempts: replaced');
});

test('a set signed while the signed deal is opened: the unsigned deal it names stays', async () => {
  const { c, d, copy, own } = await withCopy();
  assert.match((await acceptWhile(d, own, () => nameInASet(c, d, 'seen', copy))).why, /keeps another deal of that dealer, unsigned/);
  assert.deepEqual(c.keeps(1, 0), kept(copy));
});

// ruling 21954 on #6273: a `dealbad-` row is read by nothing
test('a `dealbad-` row written while the signed deal is opened counts nowhere: the signed deal takes the place of the one kept', async () => {
  const { c, d, copy, own } = await withCopy();
  const said = await acceptWhile(d, own, () => d.keepAttempt(c.epoch(), `dealbad-${toHex(c.nodes[0])}`, 0, '{}'));
  assert.equal(said.ok, true, said.why);
  assert.deepEqual(c.keeps(1, 0), kept(own));
});

test('another start of the key epoch forgets the round\'s version while the signed deal is opened: no signature lands beside the unsigned deal', async () => {
  const { c, d, copy, own } = await withCopy(V40, { keyEpoch: 100 }), start = keyEpochSlotStart(100);
  assert.equal(d.signedDealsOnly(c.epoch()), true);
  const said = await acceptWhile(d, own, () => { d.openKeyEpoch(c.nodes, 100, start - 1000); d.openKeyEpoch(c.nodes, 100, start); });   // the row is read with the slot's start only
  assert.equal(d.signedDealsOnly(c.epoch()), false, 'the version was forgotten');
  assert.match(said.why, /keeps another deal of that dealer, unsigned/);
  assert.deepEqual(c.keeps(1, 0), kept(copy));
  await d.run(c.nodes, [], { ...K5, ...V40 });
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true, 'the next run names the version again: replaced');
  assert.deepEqual(c.keeps(1, 0), kept(own));
});

for (const [name, opts] of [['below version 40 the first one stays, without the other\'s signature', {}], ['from version 40 the signed one takes its place', V40]])
  test(`an unsigned deal lands while a signed one of the same dealer is opened: ${name}`, async () => {
    const { c, d, copy, own } = await withCopy(opts, { without: true });
    const said = await acceptWhile(d, own, () => d.round.rememberContribution({ epochId: c.epoch(), dealer: c.nodes[0], bytes: copy.bytes }));
    assert.equal(said.ok, opts === V40, said.why);
    assert.deepEqual(c.keeps(1, 0), kept(opts === V40 ? own : copy));
  });

test('the bundle a member serves carries the signed deal once it replaced the unsigned one', async () => {
  const { c, d, copy, own } = await withCopy();
  nameInASet(c, d, 'proposal', own);
  const served = () => {
    const b = decodeBundle(d.attemptsBytes(c.epoch()).text);
    const i = b.dealings.findIndex((x) => toHex(decodeContribution(x).from) === toHex(c.nodes[0]));
    return { bytes: toHex(b.dealings[i]), sig: b.dealSigs[i] || null };
  };
  assert.deepEqual(served(), kept(copy));
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true);
  assert.deepEqual(served(), kept(own));
});

test('a signed deal whose proofs do not hold is checked once, and refused by its bytes after that', async () => {
  const { c, d, copy, own } = await withCopy();
  const x = decodeContribution(own.bytes), y = decodeContribution((await c.another(0)).bytes);
  x.commitments[0] = y.commitments[0];
  const bytes = encodeContribution(x), bad = { bytes, sig: toHex(schnorr.sign(dealDigest(c.epoch(), bytes), c.dkgs[0].round.identity.secret)) };
  const uses = [];
  for (let i = 0; i < 2; i++) {
    let n = 0;
    d.curve = new Proxy(curve, { get: (t, k) => { n++; return t[k]; } });
    const said = await d.accept(bad.bytes, bad.sig);
    d.curve = curve;
    assert.equal(said.ok, false);
    uses.push({ n, why: said.why });
  }
  assert.ok(uses[0].n > 0, 'the first one is checked');
  assert.deepEqual(uses[1], { n: 0, why: uses[0].why });
  assert.deepEqual(c.keeps(1, 0), kept(copy));
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true, 'the dealer\'s good one is taken');
});

test('a replace that fails half way keeps the unsigned deal without a signature, and the next one replaces it', async () => {
  const { c, d, copy, own } = await withCopy();
  const keep = d.round.keepDkgAttempt;
  let failed = 0;
  d.round.keepDkgAttempt = () => { failed++; throw new Error('disk I/O error'); };
  await assert.rejects(d.accept(own.bytes, own.sig), /disk I\/O error/);
  d.round.keepDkgAttempt = keep;
  assert.equal(failed, 1, 'the deal was written and its signature was not');
  assert.deepEqual(c.keeps(1, 0), kept(copy));
  assert.equal(d.round.replaceContribution({ epochId: c.epoch(), dealer: c.nodes[0], was: own.bytes, bytes: own.bytes, sigText: JSON.stringify({ sig: own.sig }) }), false);
  assert.deepEqual(c.keeps(1, 0), kept(copy), 'over another deal than the one read: nothing is written');
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true);
  assert.deepEqual(c.keeps(1, 0), kept(own));
});

// ruling 21954 on #6273: the member refuses it and writes nothing about its dealer
test('a signed deal whose share does not open replaces nothing: the member refuses it, names nobody and keeps what it had', async () => {
  const { c, d, copy } = await withCopy();
  const crooked = await c.another(0, { crookedFor: 1 });
  assert.equal((await d.accept(crooked.bytes, crooked.sig)).ok, false);
  assert.deepEqual(d.round.dkgAttemptsOfKind(c.epoch(), 'dealbad-'), []);
  assert.deepEqual(c.keeps(1, 0), kept(copy));
});

for (const [name, opts, how] of [['from version 40, over an unsigned one', V40, {}], ['below version 40, where none was kept', {}, { without: true }]])
  test(`two signed deals that arrive together (${name}): one is kept with its own signature, and both are the proof`, async () => {
    const { c, d, own } = await withCopy(opts, how);
    const third = await c.another(0);
    await Promise.all([d.accept(own.bytes, own.sig), d.accept(third.bytes, third.sig)]);
    assert.equal(d.dealerEquivocated(c.epoch(), toHex(c.nodes[0])), true);
    const now = c.keeps(1, 0);
    assert.deepEqual(now, now.sig === own.sig ? kept(own) : kept(third));
  });

// a run reads the deals, waits for its peers and proposes: the signed deal lands in one of its waits
for (const wait of ['its peers\' bundles', 'its own ABANDON'])
  test(`a deal replaced while a proposer waits for ${wait}: it names no deal it read with the signature of another`, async () => {
    const { c, T, d, copy, own, lost } = await rankWithCopy(1);
    c.clock.now += DEADLINE + WINDOW;                              // attempt 1: rank 1 proposes, with three ABANDON(0)
    for (const i of c.byRank.slice(2)) await c.runOne(i, V40);
    assert.deepEqual(c.keeps(T, c.attacker), kept(copy));
    let landed = 0;
    if (wait === 'its own ABANDON') {
      const keep = d.keepAttempt.bind(d);
      d.keepAttempt = (e, kind, k, text) => {
        const r = keep(e, kind, k, text);
        if (kind === 'abandon' && !landed++) d.round.replaceContribution({ epochId: c.epoch(), dealer: c.nodes[c.attacker], was: copy.bytes, bytes: own.bytes, sigText: JSON.stringify({ sig: own.sig, at: c.clock.now }) });
        return r;
      };
    } else c.onAsk = async (from, to, u, method) => {
      lost(from, to, u, method);
      if (from === T && u.pathname === '/dkg-attempts' && method === 'GET' && !landed++) await d.accept(own.bytes, own.sig);
    };
    await c.runOne(T, V40);
    assert.equal(landed > 0, true);
    assert.deepEqual(c.keeps(T, c.attacker), kept(own), 'the signed deal landed in the run');
    const p = d.round.dkgAttemptsOfKind(c.epoch(), 'proposal').map((r) => decodeAttemptMessage(r.text));
    assert.equal(p.length, 1, 'rank 1 proposed attempt 1 in that run');
    const names = p[0].q.map((h) => toHex(h.id)), idOf = (x) => toHex(contributionId(decodeContribution(x.bytes)));
    assert.ok(!names.includes(idOf(copy)), 'its set names the deal it replaced');
    // replaced before the run counted its deals, the signed one is in the set; after that the dealer is left out of this attempt
    assert.equal(names.includes(idOf(own)), wait !== 'its own ABANDON');
  });

test('a deal replaced while a member opens its share of a formed key: it keeps no share beside a deal that did not make it', async () => {
  const c = committee();
  c.attacker = c.byRank[6];
  const H = c.byRank[3], d = c.dkgs[H];
  await c.dkgs[c.attacker].deal(c.nodes, K5);
  const same = { bytes: new Uint8Array(c.dkgs[c.attacker].round.epoch(c.epoch()).mine), sig: null };
  c.serves = (i) => (i === H ? same : null);                       // H holds the deal of the key, without its signature
  c.onAsk = (from, to, u, method) => { if (to === H && method === 'POST' || from === H && to === c.byRank[0] && u.pathname === '/dkg-attempts') throw new Error('lost'); };
  await c.runAll(V40); await c.runAll(V40);
  c.clock.now += DEADLINE;
  for (const i of c.byRank) if (i !== H) await c.runOne(i, V40);
  assert.equal(c.dkgs[c.byRank[0]].signerNodeFor(c.nodes).ok, true, 'the key formed without H');
  const own = { bytes: same.bytes, sig: c.dkgs[c.attacker].dealSigHex(c.epoch(), toHex(c.nodes[c.attacker])) };
  const third = await c.another(c.attacker);
  let landed = 0;
  // the first share this run opens: the proofs beside the key's deals are checked with the same curve before that (#6273)
  d.curve = new Proxy(curve, { get: (t, k) => {
    if (k === 'ecdhShared' && !landed++) d.round.replaceContribution({ epochId: c.epoch(), dealer: c.nodes[c.attacker], was: same.bytes, bytes: third.bytes, sigText: JSON.stringify({ sig: third.sig, at: c.clock.now }) });
    return t[k];
  } });
  assert.match((await c.runOne(H, V40)).why, /replaced while its share was opened/);
  assert.ok(landed > 0);
  assert.equal(d.signerNodeFor(c.nodes).ok, false);
  // #7305: its next run takes the deal the key names back, beside its share of that key
  await c.runOne(H, V40);
  assert.equal(toHex(d.signerNodeFor(c.nodes).pool.groupPublicKey), toHex(c.dkgs[c.byRank[0]].signerNodeFor(c.nodes).pool.groupPublicKey));
  assert.deepEqual(c.keeps(H, c.attacker), kept(own));
});

// The proof of a formed key names the deals it is made of (#7305): one replaced before this member read what it holds comes back with that proof
test('a deal replaced while a member hears the proof of a formed key: it keeps its share beside the deal that made it', async () => {
  const c = committee();
  c.attacker = c.byRank[6];
  const H = c.byRank[3], d = c.dkgs[H];
  await c.dkgs[c.attacker].deal(c.nodes, K5);
  const same = { bytes: new Uint8Array(c.dkgs[c.attacker].round.epoch(c.epoch()).mine), sig: null };
  c.serves = (i) => (i === H ? same : null);                       // H holds the deal of the key, without its signature
  c.onAsk = (from, to, u, method) => { if (to === H && method === 'POST' || from === H && to === c.byRank[0] && u.pathname === '/dkg-attempts') throw new Error('lost'); };
  await c.runAll(V40); await c.runAll(V40);
  c.clock.now += DEADLINE;
  for (const i of c.byRank) if (i !== H) await c.runOne(i, V40);
  assert.equal(c.dkgs[c.byRank[0]].signerNodeFor(c.nodes).ok, true, 'the key formed without H');
  const own = { bytes: same.bytes, sig: c.dkgs[c.attacker].dealSigHex(c.epoch(), toHex(c.nodes[c.attacker])) };
  const third = await c.another(c.attacker);
  let landed = 0;
  d.curve = new Proxy(curve, { get: (t, k) => {
    if (typeof t[k] === 'function' && !landed++) d.round.replaceContribution({ epochId: c.epoch(), dealer: c.nodes[c.attacker], was: same.bytes, bytes: third.bytes, sigText: JSON.stringify({ sig: third.sig, at: c.clock.now }) });
    return t[k];
  } });
  assert.equal((await c.runOne(H, V40)).ok, true);
  assert.ok(landed > 0);
  assert.equal(toHex(d.signerNodeFor(c.nodes).pool.groupPublicKey), toHex(c.dkgs[c.byRank[0]].signerNodeFor(c.nodes).pool.groupPublicKey));
  assert.deepEqual(c.keeps(H, c.attacker), kept(own));
});

for (const replaced of [true, false])
  test(`the first run after a restart, a key formed on the unsigned deal: ${replaced ? 'no share beside the signed deal that replaced it' : 'its share, where it still keeps that deal'}`, async () => {
    const { c, d, copy, own } = await withCopy();
    if (replaced) assert.equal((await d.accept(own.bytes, own.sig)).ok, true);
    const again = c.dkgs[1] = c.make(d.round, 1);
    const k = c.byRank[0] === 1 ? 1 : 0;                             // an attempt another member proposes
    c.clock.now += DEADLINE + k * WINDOW + 1000;
    assert.equal((await again.answerProposal(c.epoch(), attemptWith(c, k, copy, c.byRank.filter((i) => i !== 1)))).ok, true);
    assert.equal(!!again.round.epoch(c.epoch()).share, !replaced);
    assert.deepEqual(c.keeps(1, 0), kept(replaced ? own : copy));
  });

test('a second run, started by a push while the proposer waits on its own pushes: no share of the deal replaced between the two', async () => {
  const { c, T, d, copy, own, lost } = await rankWithCopy(0);
  let reached, release;
  const pushing = new Promise((r) => { reached = r; }), gate = new Promise((r) => { release = r; });
  c.onAsk = async (from, to, u, method) => {
    lost(from, to, u, method);
    if (from === T && u.pathname === '/dkg-attempts' && method === 'POST') { reached(); await gate; throw new Error('lost'); }
  };
  c.clock.now += DEADLINE + 1000;
  const first = c.runOne(T, V40);
  await pushing;
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true, 'its proposal leaves the dealer out: replaced');
  c.clock.now += WINDOW;
  assert.equal((await d.answerProposal(c.epoch(), attemptWith(c, 1, copy, c.byRank.slice(1)))).ok, true);
  release();
  await first;
  assert.ok(!d.round.epoch(c.epoch()).share);
  assert.deepEqual(c.keeps(T, c.attacker), kept(own));
});

test('a deal replaced while a member asks for the ABANDONs it needs before it signs again: it signs no set that names it', async () => {
  const { c, T, d, copy, own, lost } = await rankWithCopy(0);
  c.onAsk = (from, to, u, method) => { lost(from, to, u, method); if (from === T && u.pathname === '/dkg-attempts' && method === 'POST') throw new Error('lost'); };
  c.clock.now += DEADLINE + 1000;
  await c.runOne(T, V40);
  assert.equal(d.round.hasDkgAttempt(c.epoch(), 'sign', 0), true, 'it signed its own attempt 0, which no peer saw');
  let landing = null;                                              // no peer's answer comes before the deal is replaced: with enough of them the asks end (#7820)
  c.onAsk = async (from, to, u, method) => {
    lost(from, to, u, method);
    if (from === T && u.searchParams.get('abandon') === '0') await (landing = landing || d.accept(own.bytes, own.sig));
  };
  c.clock.now += 2 * WINDOW;
  assert.equal((await d.answerProposal(c.epoch(), attemptWith(c, 2, copy, [c.byRank[2]]))).ok, true);
  assert.ok(landing, 'it asked for ABANDON(0)');
  assert.equal((await landing).ok, true);
  assert.deepEqual(c.keeps(T, c.attacker), kept(own));
  assert.equal(d.round.hasDkgAttempt(c.epoch(), 'sign', 2), false);
});

// kanban #7596: a deal that is not dealt to exactly the committee is no deal. Before, the members with a share of it named its dealer in every set,
// the two without one could sign none of those, and neither side was five
for (const rank of [0, 3, 6])
  test(`the member of rank ${rank} signs one deal without a share for two members and says no more: the six form one key without it`, async () => {
    const c = committee();
    c.attacker = c.byRank[rank];
    const honest = c.byRank.filter((i) => i !== c.attacker);
    const out = honest.slice(0, 2).map((i) => toHex(c.nodes[i]));
    const short = reshaped(c, c.attacker, await c.another(c.attacker), (x) => x.filter((s) => !out.includes(toHex(s.signerNodePubkey))));
    c.serves = () => short;
    let told = 0, late = 0;                                        // posts of a deal between the six, and those of them after the deadline
    c.onAsk = (from, to, u, method) => { if (u.pathname === '/dkg' && method === 'POST' && to !== c.attacker) { told++; if (c.clock.now >= 1_000_000 + DEADLINE) late++; } };
    await goOn(c, honest);
    assert.equal(holdersOf(c, honest).length, 6, honest.map((i) => c.said[i].why).join(' | '));
    assert.equal(new Set(honest.map((i) => toHex(c.dkgs[i].signerNodeFor(c.nodes).pool.groupPublicKey))).size, 1);
    for (const i of honest) {
      assert.deepEqual(c.keeps(i, c.attacker), kept(short), 'kept as the evidence');
      assert.ok(!c.dkgs[i].holdersOf(c.nodes).holders.includes(toHex(c.nodes[c.attacker])));
    }
    assert.ok(told > 0);
    assert.equal(late, 0, 'a member that refused the short deal is not told of it again on every run');
  });

for (const [field, ways] of [['recipients and places', Object.entries(NOT_WHOLE).map(([what, change]) => [what, (x) => ({ shares: change(x.shares) })])], ['threshold', Object.entries(NOT_AT_THRESHOLD)]])
  test(`every deal that misses its committee (${field}) is refused alike by every member, and a signed one is kept with its signature`, async () => {
    const c = committee();
    for (const d of c.dkgs) await d.deal(c.nodes, K5);
    for (const [dealer, [what, change]] of ways.entries()) {
      const deal = altered(c, dealer, await c.another(dealer), change);
      for (let i = 0; i < 7; i++) if (i !== dealer) {
        const d = c.dkgs[i];
        const naked = await d.take(deal.bytes);
        assert.match(naked.why, /not dealt to exactly this committee/, `${what}, unsigned`);
        assert.deepEqual(c.keeps(i, dealer), { bytes: null, sig: null }, `${what}, unsigned: nothing is kept`);
        for (let twice = 0; twice < 2; twice++) assert.deepEqual(await d.accept(deal.bytes, deal.sig), naked, what);
        assert.deepEqual(c.keeps(i, dealer), kept(deal), what);
        assert.equal(d.dealsOf(c.epoch()).length, 1, `${what}: only its own deal counts`);
        assert.deepEqual(d.round.dkgAttemptsOfKind(c.epoch(), 'dealbad-'), []);   // ruling 21954 on #6273: no member writes such a row
      }
    }
  });

test('a signed deal that is no deal is kept up to a size, and one past it proves nothing', async () => {
  const { c, d } = await withCopy(V40, { without: true });
  const whole = await c.another(0);
  const big = reshaped(c, 0, whole, (x) => [...x, ...Array.from({ length: 300 }, (_, i) => ({ ...x[0], signerNode: 8 + i }))]);
  assert.match((await d.accept(big.bytes, big.sig)).why, /not dealt to exactly this committee/);
  assert.deepEqual(c.keeps(1, 0), { bytes: null, sig: null });
  assert.equal((await d.accept(whole.bytes, whole.sig)).ok, true);
  await d.accept(big.bytes, big.sig);
  assert.equal(d.dealerEquivocated(c.epoch(), toHex(c.nodes[0])), false);
});

for (const opts of [{}, V40]) for (const order of ['the short one first', 'the whole one first', 'the short one while the whole one is opened'])
  test(`a short signed deal and a whole one of the same dealer are its two-deals proof (${opts === V40 ? 'from' : 'below'} version 40): ${order}`, async () => {
    const { c, d, own } = await withCopy(opts, { without: true });
    const short = reshaped(c, 0, own, NOT_WHOLE['no share for the last two']);
    const dealer = toHex(c.nodes[0]);
    if (order === 'the whole one first') { await d.accept(own.bytes, own.sig); await d.accept(short.bytes, short.sig); }
    else if (order === 'the short one first') { await d.accept(short.bytes, short.sig); assert.equal(d.dealerEquivocated(c.epoch(), dealer), false); await d.accept(own.bytes, own.sig); }
    else await acceptWhile(d, own, () => d.accept(short.bytes, short.sig));
    assert.equal(d.dealerEquivocated(c.epoch(), dealer), true);
    const { bytes, sig } = c.keeps(1, 0);
    assert.deepEqual({ bytes, sig }, order === 'the whole one first' ? kept(own) : kept(short), 'the first one stays, with its signature');
  });

test('a short deal kept by older code counts as none after a restart: the six form one key without its dealer', async () => {
  const c = committee();
  c.attacker = c.byRank[3];
  const honest = c.byRank.filter((i) => i !== c.attacker);
  const out = honest.slice(0, 2);
  const short = reshaped(c, c.attacker, await c.another(c.attacker), (x) => x.filter((s) => !out.some((i) => toHex(c.nodes[i]) === toHex(s.signerNodePubkey))));
  c.serves = () => unsigned(short);                                  // it serves nothing that is kept
  for (const i of honest) await c.runOne(i, V40);
  for (const i of honest) if (!out.includes(i)) {
    const { round } = c.dkgs[i];
    round.rememberContribution({ epochId: c.epoch(), dealer: c.nodes[c.attacker], bytes: short.bytes });
    round.keepDkgAttempt(c.epoch(), `dealsig-${toHex(c.nodes[c.attacker])}`, 0, JSON.stringify({ sig: short.sig, at: c.clock.now }));
    c.dkgs[i] = c.make(round, i);
  }
  await goOn(c, honest);
  assert.equal(holdersOf(c, honest).length, 6, honest.map((i) => c.said[i].why).join(' | '));
});

test('an unsigned short deal kept by older code gives way to the dealer\'s whole signed one, below version 40 too', async () => {
  const { c, d, own } = await withCopy({}, { without: true });
  const short = reshaped(c, 0, own, NOT_WHOLE['no share for the last two']);
  d.round.rememberContribution({ epochId: c.epoch(), dealer: c.nodes[0], bytes: short.bytes });
  assert.equal((await d.accept(own.bytes, own.sig)).ok, true);
  assert.deepEqual(c.keeps(1, 0), kept(own));
});

test('a key older code made with a short deal keeps its public shares', async () => {
  const c = committee();
  await goOn(c, c.byRank);
  const d = c.dkgs[0], dealer = c.nodes[c.byRank[3]];
  const points = () => [...d.publicSharesFor(c.nodes).shares].map(([j, P]) => [j, toHex(P)]);
  const before = points();
  const x = decodeContribution(d.round.contributionsOf(c.epoch()).find((r) => toHex(r.dealer) === toHex(dealer)).bytes);
  d.round.db.prepare('UPDATE dkg_contributions SET bytes = ? WHERE dealer = ?').run(Buffer.from(encodeContribution({ ...x, shares: x.shares.slice(0, 6) })), Buffer.from(dealer));
  assert.equal(d.dealsOf(c.epoch()).length, 6, 'the deal kept is short now');
  assert.deepEqual(points(), before);
});

const NO_POINT = new Uint8Array(33).fill(0xff).fill(2, 0, 1);
/** `deal` of member `i` in the bytes `change` answers, signed as they are. */
function rewritten(c, i, deal, change) {
  const bytes = change(deal.bytes);
  return { bytes, sig: toHex(schnorr.sign(dealDigest(c.epoch(), bytes), c.dkgs[i].round.identity.secret)) };
}
/** Signed deals with a value that is not valid of its kind: each is no deal at any member. */
const MALFORMED = {
  'a first commitment that is no curve point': (c, i, deal) => altered(c, i, deal, (x) => ({ commitments: [NO_POINT, ...x.commitments.slice(1)] })),
  'a later commitment that is no curve point': (c, i, deal) => altered(c, i, deal, (x) => ({ commitments: [...x.commitments.slice(0, 4), NO_POINT] })),
  'a proof whose scalar is out of range': (c, i, deal) => altered(c, i, deal, (x) => ({ proof: new Uint8Array(64).fill(0xff).fill(1, 0, 32) })),
  'an ephemeral key that is no curve point': (c, i, deal) => altered(c, i, deal, () => ({ ephemeralPubkey: new Uint8Array(32).fill(0xff) })),
  'its last field a byte short': (c, i, deal) => rewritten(c, i, deal, (b) => b.slice(0, -1)),
};
for (const [what, spoil] of Object.entries(MALFORMED)) {
  test(`a signed deal with ${what}, in its dealer's bundle: no run ends, and the six form one key without it`, async () => {
    const c = committee();
    c.attacker = c.byRank[3];
    const honest = c.byRank.filter((i) => i !== c.attacker);
    const bad = spoil(c, c.attacker, await c.another(c.attacker));
    c.serves = () => bad;
    c.dkgs[c.attacker].attemptsBytes = () => ({ ok: true, text: encodeBundle({ from: c.nodes[c.attacker], messages: [], dealings: [bad.bytes], dealSigs: [bad.sig] }) });
    await goOn(c, honest);
    assert.equal(holdersOf(c, honest).length, 6, honest.map((i) => c.said[i].why).join(' | '));
    assert.equal(new Set(honest.map((i) => toHex(c.dkgs[i].signerNodeFor(c.nodes).pool.groupPublicKey))).size, 1);
    for (const i of honest) {
      assert.equal((await c.dkgs[i].take(bad.bytes, { sig: bad.sig })).ok, false);
      assert.deepEqual(c.keeps(i, c.attacker), { bytes: null, sig: null });
      assert.ok(!c.dkgs[i].holdersOf(c.nodes).holders.includes(toHex(c.nodes[c.attacker])));
    }
  });

  test(`a signed deal with ${what} and the dealer's good one, in either order: every member counts the good one`, async () => {
    const c = committee(), dealer = c.byRank[3], hex = toHex(c.nodes[dealer]);
    for (const d of c.dkgs) await d.deal(c.nodes, K5);
    const good = { bytes: new Uint8Array(c.dkgs[dealer].round.epoch(c.epoch()).mine), sig: c.dkgs[dealer].dealSigHex(c.epoch(), hex) };
    const bad = spoil(c, dealer, good);
    for (const i of c.byRank) if (i !== dealer) {
      for (const x of i % 2 ? [bad, good, bad] : [good, bad]) assert.equal((await c.dkgs[i].accept(x.bytes, x.sig)).ok, x === good);
      assert.deepEqual(c.keeps(i, dealer), kept(good));
      assert.equal(c.dkgs[i].dealerEquivocated(c.epoch(), hex), false);
      assert.deepEqual(c.dkgs[i].round.dkgAttemptsOfKind(c.epoch(), 'dealbad-'), []);   // ruling 21954 on #6273: no member writes such a row
    }
    await goOn(c, c.byRank);
    for (const d of c.dkgs) assert.equal(d.holdersOf(c.nodes).holders.length, 7, 'its dealer is in the key');
  });
}

// The threshold is the second thing the committee fixes: every member opens its share of such a deal, and none could propose or sign a set with it
for (const needed of [4, 6])
  test(`a member signs one deal at the threshold ${needed} to a committee of 5 of 7 and says no more: the six form one key without it`, async () => {
    const c = committee();
    c.attacker = c.byRank[3];
    const honest = c.byRank.filter((i) => i !== c.attacker);
    const off = await c.another(c.attacker, { needed });
    c.serves = () => off;
    await goOn(c, honest);
    assert.equal(holdersOf(c, honest).length, 6, honest.map((i) => c.said[i].why).join(' | '));
    assert.equal(new Set(honest.map((i) => toHex(c.dkgs[i].signerNodeFor(c.nodes).pool.groupPublicKey))).size, 1);
    for (const i of honest) {
      assert.deepEqual(c.keeps(i, c.attacker), kept(off), 'kept as the evidence');
      assert.ok(!c.dkgs[i].holdersOf(c.nodes).holders.includes(toHex(c.nodes[c.attacker])), 'its dealer is in no key');
    }
    const whole = await c.another(c.attacker), d = c.dkgs[honest[0]];
    await d.accept(whole.bytes, whole.sig);
    assert.equal(d.dealerEquivocated(c.epoch(), toHex(c.nodes[c.attacker])), true, 'with a whole one beside it: the two-deals proof');
  });

// ruling 21954 on #6273: only the member that cannot read the deal drops it, and it tells nobody
test('a deal whose only fault is an encrypted share is a deal: the others keep it, and only the member it is crooked for drops it', async () => {
  const c = committee();
  for (const d of c.dkgs) await d.deal(c.nodes, K5);
  const bad = await c.another(0, { crookedFor: 1 });
  for (let i = 2; i < 7; i++) {
    assert.equal((await c.dkgs[i].take(bad.bytes, { sig: bad.sig })).ok, true);
    assert.equal(c.dkgs[i].dealsOf(c.epoch()).length, 2, 'it counts');
  }
  const said = await c.dkgs[1].take(bad.bytes, { sig: bad.sig });
  assert.equal(said.ok, false);
  assert.doesNotMatch(said.why, /not dealt to exactly this committee/);
  assert.deepEqual(c.keeps(1, 0), { bytes: null, sig: null });
  assert.equal(c.dkgs[1].dealsOf(c.epoch()).length, 1, 'only its own deal counts');
  for (const d of c.dkgs) assert.deepEqual(d.round.dkgAttemptsOfKind(c.epoch(), 'dealbad-'), []);
});

test('a deal that names another epoch or a dealer outside the committee is refused alike, and nothing is kept', async () => {
  const c = committee();
  for (const d of c.dkgs) await d.deal(c.nodes, K5);
  const own = await c.another(0);
  for (const change of [() => ({ epochId: rand(32) }), () => ({ from: FAR })]) {
    const off = altered(c, 0, own, change), said = [];
    for (const d of c.dkgs.slice(1)) {
      said.push(await d.take(off.bytes, { sig: off.sig }));
      assert.equal(d.round.contributionsOf(c.epoch()).length, 1);
    }
    for (const x of said) { assert.equal(x.ok, false); assert.deepEqual(x, said[0]); }
  }
});

test('a flood of one malformed signed deal beside the good one kept: its values are checked once, then it is refused by its bytes', async () => {
  const c = committee(), dealer = c.byRank[3];
  for (const d of c.dkgs) await d.deal(c.nodes, K5);
  const good = await c.another(dealer), d = c.dkgs[c.byRank[0]];
  assert.equal((await d.accept(good.bytes, good.sig)).ok, true);
  for (const spoil of Object.values(MALFORMED).slice(0, 4)) {
    const bad = spoil(c, dealer, good);
    let sums = 0;
    d.curve = { ...curve, combinePoints: (terms) => { sums++; return curve.combinePoints(terms); } };
    const first = await d.accept(bad.bytes, bad.sig), once = sums;
    assert.ok(once > 0);
    for (let n = 0; n < 20; n++) assert.deepEqual(await d.accept(bad.bytes, bad.sig), first);
    d.curve = curve;
    assert.equal(sums, once);
  }
  assert.deepEqual(c.keeps(c.byRank[0], dealer), kept(good));
});

// kanban #7596: correct deals whose sums meet the identity. Every member counts them alike
const evaluate = (poly, x) => poly.reduceRight((v, a) => (v * BigInt(x) + a) % FIELD, 0n);
/** Coefficients, the constant one first, of a random polynomial of degree 4 that is `value` at each place of `at` (at most 4). */
function polynomial(at, value = 0n) {
  let poly = [scalar()];
  for (let k = 0; k < 4; k++) {
    const root = k < at.length ? FIELD - BigInt(at[k]) : scalar();
    poly = [...poly, 0n].map((a, i) => (a * root + (i ? poly[i - 1] : 0n)) % FIELD);
  }
  poly[0] = (poly[0] + value) % FIELD;
  return poly;
}
/** The signed deal of member `i` whose polynomial is `poly`. */
async function dealOf(c, i, poly) {
  const e = rand(32);
  const dealt = await dealContribution({ secret: scalarTo32(poly[0]), signerNodes: sortKeys(c.nodes), epochId: c.epoch(), from: c.nodes[i],
    ephemeralSecret: e, ephemeralPubkey: curve.pointX(e), coefficients: poly.slice(1), needed: 5, curve });
  assert.equal(dealt.ok, true, dealt.why);
  const bytes = encodeContribution(dealt.contribution);
  return { bytes, sig: toHex(schnorr.sign(dealDigest(c.epoch(), bytes), c.dkgs[i].round.identity.secret)) };
}
/** Members `honest` run to one key that counts all seven deals, and each one's share is the one its public share names at every member. */
async function formsOneKeyOfAll(c, honest) {
  await goOn(c, honest);
  assert.equal(holdersOf(c, honest).length, honest.length, honest.map((i) => c.said[i].why).join(' | '));
  const held = honest.map((i) => c.dkgs[i].signerNodeFor(c.nodes));
  assert.equal(new Set(held.map((h) => toHex(h.pool.groupPublicKey))).size, 1);
  for (const i of honest) {
    assert.equal(c.dkgs[i].holdersOf(c.nodes).holders.length, 7, 'every dealer is in the key');
    const { shares } = c.dkgs[i].publicSharesFor(c.nodes);
    for (const h of held) assert.equal(toHex(shares.get(String(h.signerNode.id))), toHex(curve.pointFromScalar(h.signerNode.share)));
  }
}
/** The members at `places` hand every other one the deals `make` answers and say no more. */
async function withDeals(places, make) {
  const c = committee(), silent = places.map((place) => c.byRank[place - 1]);
  const honest = c.byRank.filter((i) => !silent.includes(i));
  for (const i of honest) await c.dkgs[i].deal(c.nodes, K5);
  for (const [n, x] of (await make(c, silent, honest)).entries())
    for (const i of honest) assert.equal((await c.dkgs[i].take(x.bytes, { sig: x.sig })).ok, true, `deal ${n + 1} at member ${i}`);
  c.onAsk = (from, to) => { if (silent.includes(to)) throw new Error('silent'); };
  return { c, honest };
}

for (const places of [[1], [1, 2], [1, 2, 3, 5]])
  test(`a deal whose polynomial is zero at the places of ${places.length} members is a good deal: the six form one key with it`, async () => {
    const { c, honest } = await withDeals([4], async (c, [i]) => [await dealOf(c, i, polynomial(places))]);
    await formsOneKeyOfAll(c, honest);
  });

// a commitment of 33 zero bytes is the identity, the coefficient 0, wherever it stands
for (const [what, zero] of [['the first', [0]], ['every later', [1, 2, 3, 4]], ['every', [0, 1, 2, 3, 4]]])
  test(`a deal with zero for ${what} coefficient is a good deal: the six form one key with it`, async () => {
    const poly = polynomial([]).map((a, j) => (zero.includes(j) ? 0n : a));
    const { c, honest } = await withDeals([4], async (c, [i]) => [await dealOf(c, i, poly)]);
    await formsOneKeyOfAll(c, honest);
  });

test('the deals of two members that cancel in every commitment and at every place: the five form one key with both', async () => {
  const { c, honest } = await withDeals([1, 2], async (c, [i, j]) => { const poly = polynomial([]); return [await dealOf(c, i, poly), await dealOf(c, j, poly.map((a) => (FIELD - a) % FIELD))]; });
  await formsOneKeyOfAll(c, honest);
});

/** Six members with a key of all seven deals; the seventh, at place 4, dealt last and made the sum at its own place zero: its share is 0. */
async function withZeroSum() {
  const w = await withDeals([4], async (c, [i], others) => {
    let sum = 0n;
    for (const k of others) {
      const mine = await openMyContribution(decodeContribution(c.dkgs[k].round.epoch(c.epoch()).mine), { pubkey: c.nodes[i], secret: c.dkgs[i].round.identity.secret, curve });
      sum = (sum + mine.share.value) % FIELD;
    }
    const poly = polynomial([4], (FIELD - sum) % FIELD);
    assert.equal((evaluate(poly, 4) + sum) % FIELD, 0n);
    return [await dealOf(c, i, poly)];
  });
  await formsOneKeyOfAll(w.c, w.honest);
  return w;
}

test('a dealer that makes the sum at its own place zero: the six have their public shares, and its number has none', async () => {
  const { c, honest } = await withZeroSum();
  for (const i of honest) assert.deepEqual([...c.dkgs[i].publicSharesFor(c.nodes).shares.keys()], ['1', '2', '3', '5', '6', '7']);
});

for (const [who, up, answer] of [['five others, its dealer away', [1, 2, 3, 5, 6], () => { throw new Error('away'); }], ['four others and its dealer', [1, 2, 3, 4, 5]],
  ['six others, its dealer giving a wrong share', [1, 2, 3, 4, 5, 6, 7], (path) => (path === '/settle-share' ? new Response(encodeShare(1234567n)) : undefined)]])
  test(`a settlement under the key with a share of 0, signed by ${who}`, async () => {
    const { c, honest } = await withZeroSum();
    const keys = new Map(honest.map((i) => c.dkgs[i].signerNodeFor(c.nodes)).map((h) => [Number(h.signerNode.id), h]));
    const claimPk = keys.get(1).pool.groupPublicKey, message = rand(32), rid = rand(32), settled = [];
    const seats = new Map(), url = (id) => `http://seat${id}`;
    const door = async (id, u, body) => {
      const at = u.pathname, own = !up.includes(id) || (id === 4 && answer) ? (id === 4 && answer ? answer(at) : new Response('down', { status: 503 })) : undefined;
      if (own) return own;
      const seat = seats.get(id), scope = { entry: null, federation: null };
      const got = at === '/settle-commit' ? await seat.commit(rid, { txid: u.searchParams.get('txid'), ...scope })
        : at === '/settle-share' ? await seat.share(rid, decodeCommitments(body), scope) : await seat.take(rid, body, scope);
      if (!got.ok) return new Response(got.why, { status: got.status || 409 });
      return new Response(at === '/settle-commit' ? encodeCommitments([got.commitment]) : at === '/settle-share' ? encodeShare(got.share) : 'kept');
    };
    for (let id = 1; id <= 7; id++) {
      let row = null;
      const round = { ...moneyWriters(), get: () => null, lockSettlement: () => row, putLockSettlement: (r) => { row = r; } };
      const s = new LockSettlement(round, { curve, random: rand, peersFor: () => [1, 2, 3, 4, 5, 6, 7].filter((j) => j !== id).map(url), dkg: c.dkgs[honest[0]],
        port: { settle: async (x) => { settled.push(x.signature); return { accepted: true, payoutsStored: [{ id: 'payout-0' }], locksAfter: [null] }; } },
        fetcher: (u, o) => door(Number(new URL(u).hostname.slice(4)), new URL(u), o && o.body ? new Uint8Array(o.body) : new Uint8Array()) });
      const signerNode = { id, share: id === 4 ? 0n : keys.get(id).signerNode.share };
      s.message = async () => ({ ok: true, txid: toHex(message), message, claimPk, needed: 5, claims: [], contract: { nodes: c.nodes }, nodes: c.nodes,
        plan: { payouts: [], claims: [], nonce: rand(32), stakeShares: [] }, signerNode });
      s.turn = async () => ({ mine: true, place: id - 1 });
      seats.set(id, s);
    }
    const got = await seats.get(1).settle(rid);
    assert.equal(got.state, 'ACCEPTED', got.why);
    assert.deepEqual(settled.map((sig) => schnorr.verify(sig, message, claimPk.subarray(1))), [true]);
  });
