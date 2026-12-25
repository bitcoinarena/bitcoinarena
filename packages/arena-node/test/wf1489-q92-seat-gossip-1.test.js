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
// deal's signature header on as server.js does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { schnorr } from '../src/schnorr.js';
import { Dkg, DEAL_SIG_HEADER, dealDigest } from '../src/dkg.js';
import { decodeAttemptMessage, decodeBundle, encodeAttemptMessage, encodeBundle, makeAbandon, makeProposal, makeSign } from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { dealContribution, encodeContribution, decodeContribution, contributionId, groupKeyOf } from '../../arena-protocol/src/dkg.js';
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
  const deal = (r, sig) => new Response(r, sig ? { headers: { [DEAL_SIG_HEADER]: sig } } : {});
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (c.onAsk) await c.onAsk(from, i, u, method);
    if (u.pathname === '/dkg' && method === 'POST') {
      // the dealer tells a member it hands another deal nothing of its own one
      if (from === c.attacker && c.serves(i) && toHex(decodeContribution(new Uint8Array(o.body)).from) === toHex(dkgs[from].round.pubkey)) return new Response('not sent', { status: 500 });
      const r = await d.accept(new Uint8Array(o.body), (o.headers || {})[DEAL_SIG_HEADER] || null);
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const other = i === c.attacker ? c.serves(from) : null;
      if (other) return deal(other.bytes, other.sig);
      const held = d.round.epoch(epoch);
      return held && held.mine ? deal(held.mine, d.dealSigHex(epoch, toHex(d.round.pubkey))) : new Response('none', { status: 404 });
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
  /** Another valid deal of member `i` for this committee; `crookedFor` gets a share that does not open. */
  const another = async (i, { crookedFor = null } = {}) => {
    const e = rand(32);
    const dealt = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: sortKeys(nodes), epochId: epoch(), from: nodes[i],
      ephemeralSecret: e, ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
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

/** The committee run past its deadline until every honest member holds its share, `steps` x 5 s at most. */
async function run({ attack, rank = 0, opts = V40, steps = 60 }) {
  const c = committee();
  c.attacker = c.byRank[rank];
  const honest = c.byRank.filter((i) => i !== c.attacker);
  if (attack) {
    const second = unsigned(await c.another(c.attacker));
    c.serves = (i) => (honest.indexOf(i) >= 3 ? second : null);
  }
  const holds = () => honest.filter((i) => c.dkgs[i].signerNodeFor(c.nodes).ok);
  for (let s = 0; s < steps && holds().length < honest.length; s++) { await c.runAll(opts); await c.runAll(opts); c.clock.now += 5000; }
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
 * yet. `keyEpoch`: in that key epoch of the committee, opened now.
 */
async function withCopy(opts = V40, { without = false, keyEpoch = 0 } = {}) {
  const c = committee();
  c.attacker = 0;
  let copy = null;
  c.serves = (i) => (i === 1 ? copy : null);
  if (keyEpoch) for (const x of c.dkgs) assert.equal(x.openKeyEpoch(c.nodes, keyEpoch, c.clock.now).ok, true);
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

test('a complaint proven while the signed deal is opened: none of the dealer\'s deals takes the place of the one kept', async () => {
  const { c, d, copy, own } = await withCopy();
  const said = await acceptWhile(d, own, () => d.keepAttempt(c.epoch(), `dealbad-${toHex(c.nodes[0])}`, 0, '{}'));
  assert.match(said.why, /a proven complaint shows/);
  assert.deepEqual(c.keeps(1, 0), kept(copy));
});

test('an earlier clock of the key epoch forgets the round\'s version while the signed deal is opened: no signature lands beside the unsigned deal', async () => {
  const { c, d, copy, own } = await withCopy(V40, { keyEpoch: 1 });
  assert.equal(d.signedDealsOnly(c.epoch()), true);
  const said = await acceptWhile(d, own, () => d.openKeyEpoch(c.nodes, 1, c.clock.now - 1000));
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

test('a signed deal whose share does not open replaces nothing: the member complains and the dealer is left out', async () => {
  const { c, d, copy } = await withCopy();
  const crooked = await c.another(0, { crookedFor: 1 });
  assert.equal((await d.accept(crooked.bytes, crooked.sig)).ok, false);
  assert.equal(d.dealerComplained(c.epoch(), toHex(c.nodes[0])), true);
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
  const third = await c.another(c.attacker);
  let landed = 0;
  d.curve = new Proxy(curve, { get: (t, k) => {
    if (typeof t[k] === 'function' && !landed++) d.round.replaceContribution({ epochId: c.epoch(), dealer: c.nodes[c.attacker], was: same.bytes, bytes: third.bytes, sigText: JSON.stringify({ sig: third.sig, at: c.clock.now }) });
    return t[k];
  } });
  assert.match((await c.runOne(H, V40)).why, /replaced while its share was opened/);
  assert.ok(landed > 0);
  assert.equal(d.signerNodeFor(c.nodes).ok, false);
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
  let landed = 0;
  c.onAsk = async (from, to, u, method) => {
    lost(from, to, u, method);
    if (from === T && u.searchParams.get('abandon') === '0' && !landed++) assert.equal((await d.accept(own.bytes, own.sig)).ok, true);
  };
  c.clock.now += 2 * WINDOW;
  assert.equal((await d.answerProposal(c.epoch(), attemptWith(c, 2, copy, [c.byRank[2]]))).ok, true);
  assert.ok(landed > 0, 'it asked for ABANDON(0)');
  assert.deepEqual(c.keeps(T, c.attacker), kept(own));
  assert.equal(d.round.hasDkgAttempt(c.epoch(), 'sign', 2), false);
});
