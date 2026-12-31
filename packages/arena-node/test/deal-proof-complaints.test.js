// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// A member that cannot read its share of a deal proves it to all, and only for a deal whose dealer proved that it knows the deal's ephemeral
// secret (#6273, ruling 22072). Real Dkg objects and stores; the clock and the wire are the test's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { schnorr } from '@noble/curves/secp256k1.js';
import { openStore } from '../src/store.js';
import { Round } from '../src/round.js';
import { Dkg, dealDigest, runAgainIn } from '../src/dkg.js';
import { decodeAttemptMessage, decodeBundle, encodeBundle, makeProposal, makeSign } from '../src/dkg-attempts.js';
import { feldmanGroup, tweakPoint } from '../src/curve.js';
import { keyEpochSlotAt, keyEpochSlotStart } from '../src/key-epochs.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';
import { contributionId, dealContribution, decodeContribution, encodeContribution, groupKeyOf, proveDealer } from '../../arena-protocol/src/dkg.js';
import { sealShare } from '../../arena-protocol/src/seal.js';
import { scalarFrom32, scalarTo32, FIELD } from '../../arena-protocol/src/shares.js';

const curve = { ...feldmanGroup, tweakPoint }, rand = (n) => new Uint8Array(randomBytes(n)), T0 = 1_000_000, N = 7, HONEST = [1, 2, 3, 4, 5, 6];
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const SIG = 'x-arena-deal-sig', PROOF = 'x-arena-deal-proof';

/** Seven members; member 0 serves on GET /dkg the deal it was given and nothing else. `order`: the members in the order of their keys, which is that of the attempts. */
function committee({ order = null, ...more } = {}) {
  const clock = { now: T0 }, dkgs = [], c = { deal: null, asked: 0, posts: 0, lie: -1, honest: false, wire: null };
  const door = async (i, u, o) => {
    const d = dkgs[i], epoch = fromHex(u.searchParams.get('epoch')), post = o.method === 'POST', H = o.headers || {};
    if (post && u.pathname === '/dkg') c.posts++;
    if (i === c.lie && post && u.pathname === '/dkg') return new Response('ok');
    if (i === 0 && !c.honest) return u.pathname === '/dkg' && !post && c.deal ? new Response(c.deal.bytes, { headers: { [SIG]: c.deal.sig, ...(c.deal.proof ? { [PROOF]: c.deal.proof } : {}) } }) : new Response('no', { status: 409 });
    if (u.pathname === '/dkg' && post) { const r = await d.accept(new Uint8Array(o.body), H[SIG] || null, H[PROOF] || null); return r.ok ? new Response('ok') : new Response(r.evidence ? `${r.why}\n${r.evidence}` : r.why, { status: r.asksDealer ? 202 : 409 }); }
    if (u.pathname === '/dkg') { const h = d.round.epoch(epoch); return h && h.mine ? new Response(h.mine, { headers: { [SIG]: d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 }); }
    const a = post ? await d.answerProposal(epoch, String(o.body)) : d.attemptsBytes(epoch);
    return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
  };
  const make = (i, round, opts) => new Dkg(round, { curve, random: rand, qualified: true, deadlineMs: 30000, windowMs: 20000, lateMs: 10000, now: () => clock.now,
    fetcher: async (url, o = {}) => { c.asked++; const u = new URL(url); if (c.wire) await c.wire(i, Number(u.hostname.slice(1)), o); return door(Number(u.hostname.slice(1)), u, o); }, ...opts });
  const rounds = Array.from({ length: N }, () => new Round(openStore(':memory:'))), hex = (x) => toHex(x.pubkey);
  if (order) rounds.sort((a, b) => (hex(a) < hex(b) ? -1 : 1));
  for (let i = 0; i < N; i++) dkgs.push(make(i, rounds[order ? order.indexOf(i) : i], more));
  const nodes = dkgs.map((d) => d.round.pubkey), urls = (i) => nodes.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const named = (d) => { d.namePeers(nodes.map((key, j) => ({ url: `http://n${j}`, key }))); return d; };
  dkgs.forEach(named);
  const restart = (i, opts) => { dkgs[i] = named(make(i, dkgs[i].round, opts)); };
  const run = (i) => dkgs[i].run(nodes, urls(i), { needed: 5, seatingCloseMs: T0, voidAtMs: T0 + 400_000, signedDealsOnly: true });
  const steps = async (n) => { for (let s = 0; s < n; s++) { for (const i of c.honest ? dkgs.keys() : [...HONEST, ...HONEST]) await run(i); clock.now += 5000; } };
  return Object.assign(c, { dkgs, nodes, clock, run, restart, steps, epoch: () => dkgs[1].epochFor(nodes).epochId, holders: () => HONEST.filter((i) => dkgs[i].signerNodeFor(nodes).ok),
    rows: (kind) => HONEST.map((i) => dkgs[i].round.dkgAttemptsOfKind(c.epoch(), kind).length) });
}

/** A signed deal of member `by` (0), bad for `victims`. `copied`: its ephemeral key is another's, and the proof beside it is made with a secret of its own. */
async function dealOf(c, { victims = [], copied = null, proven = true, by = 0 } = {}) {
  const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)), e = rand(32);
  const { contribution: d } = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: c.epoch(), from: c.nodes[by], ephemeralSecret: e, ephemeralPubkey: curve.pointX(e),
    coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
  for (const v of victims) { const s = d.shares.find((x) => toHex(x.signerNodePubkey) === toHex(c.nodes[v])); s.sealed = await sealShare({ value: scalar(), signerNode: s.signerNode, signerNodePubkey: s.signerNodePubkey, ephemeralSecret: e, curve }); }
  if (copied) d.ephemeralPubkey = copied;
  const bytes = encodeContribution(d), proof = proven ? toHex(proveDealer({ scopeId: d.epochId, from: d.from, ephemeralPubkey: curve.pointX(e), ephemeralSecret: e, dealId: contributionId(d), curve })) : null;
  return { bytes, proof, sig: toHex(schnorr.sign(dealDigest(c.epoch(), bytes), c.dkgs[by].round.identity.secret)) };
}

test('a proven deal that two members cannot read is complained of, its dealer is in no Q, and the six others make the key', async () => {
  const c = committee(); c.deal = await dealOf(c, { victims: [1, 2] });
  await c.steps(12);
  assert.deepEqual(c.rows('dealcrook-'), [1, 1, 1, 1, 1, 1]);
  assert.deepEqual(c.holders(), HONEST);
});

test('a deal whose ephemeral key is another\'s gets no complaint from anyone, nor does one with no proof', async () => {
  for (const how of ['copied', 'unproven']) {
    const c = committee(); c.deal = await dealOf(c, how === 'copied' ? { victims: [1, 2], copied: curve.pointX(rand(32)) } : { victims: [1, 2], proven: false });
    await c.steps(9);
    assert.deepEqual(c.rows('dealcrook-'), [0, 0, 0, 0, 0, 0], how);
    for (const i of HONEST) assert.equal(decodeBundle(c.dkgs[i].attemptsBytes(c.epoch()).text).complaints.length, 0);
  }
});

test('a complaint row of older code, which holds no proof, is not served and drops no dealer', async () => {
  const c = committee(); c.deal = await dealOf(c);
  await c.steps(1);
  c.dkgs[1].keepAttempt(c.epoch(), `dealbad-${toHex(c.nodes[0])}`, 0, JSON.stringify({ deal: 'x', sig: 'x', complaint: 'x' }));
  await c.steps(11);   // up to attempt 1: member 0 may be attempt 0's proposer, and it proposes nothing
  assert.deepEqual(c.holders(), HONEST);
  assert.equal(decodeBundle(c.dkgs[1].attemptsBytes(c.epoch()).text).complaints.length, 0);
  assert.equal(c.dkgs[1].knownBad(c.epoch()).size, 0);
});

// ---- a deal shown for the first time by a proposal ------------------------------------------------------------------------------------------
/** The members' runs up to D, then member 0 (attempt 0's proposer) shows `dealt` only inside its proposal to `to`, and hands their SIGNs round; `before` happens when those are made and not yet told. */
async function shownInProposal({ victims, lie = -1, absent = -1, before = async () => {} }) {
  const c = committee({ order: [0, 1, 2, 3, 4, 5, 6] });
  if (absent >= 0) c.wire = async (from, to) => { if (to === absent) throw new Error('refused'); };
  const live = HONEST.filter((i) => i !== absent), to = live.filter((i) => !victims.includes(i) && i !== lie);
  for (let k = 0; k < 2; k++) for (const i of live) await c.run(i);
  c.clock.now = T0 + 30100; c.lie = lie; c.posts = 0;
  const d = await dealOf(c, { victims }), key = (i) => c.dkgs[i].round.identity.secret, epochId = c.epoch(), as = (i) => (digest) => schnorr.sign(digest, key(i));
  const rows = live.map((i) => ({ bytes: new Uint8Array(c.dkgs[i].round.epoch(epochId).mine), sig: c.dkgs[i].dealSigHex(epochId, toHex(c.nodes[i])), proof: null })).concat([d]);
  const deals = rows.map((r) => decodeContribution(r.bytes));
  const p = makeProposal({ epochId, k: 0, proposer: c.nodes[0], q: deals.map((x) => ({ dealer: x.from, id: contributionId(x) })), claimPk: groupKeyOf(deals, curve).groupPublicKey, abandons: [] }, as(0));
  const signs = [0, ...(lie >= 0 ? [lie] : [])].map((i) => makeSign({ epochId, k: 0, signer: c.nodes[i], proposal: p.digest }, as(i)));
  const push = (i, messages, more = {}) => c.dkgs[i].answerProposal(epochId, encodeBundle({ from: null, messages, ...more }));
  const said = await Promise.all(to.map((i) => push(i, [p, ...signs], { dealings: rows.map((r) => r.bytes), dealSigs: rows.map((r) => r.sig), dealProofs: rows.map((r) => r.proof) })));
  for (const [n, a] of said.entries()) if (a.ok) signs.push(...decodeBundle(a.text).messages.filter((m) => m.kind === 'sign' && toHex(m.signer) === toHex(c.nodes[to[n]])));
  await before({ c, d, p, signs, to });
  await Promise.all(to.map((i) => push(i, [p, ...signs])));
  return { c, holders: to.filter((i) => c.dkgs[i].round.epoch(epochId).share) };
}

test('a deal first shown by a proposal is seen by every member before a SIGN: two cannot read it, no key', async () => {
  assert.deepEqual((await shownInProposal({ victims: [1, 2] })).holders, []);
});
test('the same with one that cannot read it and a member that says at once it opened it: no key', async () => {
  assert.deepEqual((await shownInProposal({ victims: [1], lie: 6 })).holders, []);
});
test('the same with one that cannot read it: no key, or one that five honest members hold', async () => {
  const { holders } = await shownInProposal({ victims: [1] }); assert.ok(holders.length === 0 || holders.length >= 5, String(holders));
});
// Two dishonest members, the dealer and the one it dealt a bad share: that one says it opened the deal and complains once five have signed.
for (const restarted of [false, true])
  test(`a complaint heard after five SIGNs and before them takes no share of the key they made${restarted ? ', nor does a restart in between' : ''}`, async () => {
    const heard = [1, 2];
    const { c, holders } = await shownInProposal({ victims: [6], lie: 6, before: async ({ c, d, signs, to }) => {
      assert.equal(signs.length, 7, 'the five honest members and the two others signed'); assert.deepEqual(to, [1, 2, 3, 4, 5]);
      assert.equal((await c.dkgs[6].take(d.bytes, { sig: d.sig, proof: d.proof })).ok, false);
      const [{ rec }] = c.dkgs[6].complaintsOf(c.epoch());
      for (const i of heard) { assert.equal(await c.dkgs[i].hearComplaint(c.epoch(), rec), toHex(c.nodes[0])); assert.equal(c.dkgs[i].round.epoch(c.epoch()).share ?? null, null); if (restarted) c.restart(i); }
    } });
    assert.deepEqual(holders, [1, 2, 3, 4, 5], 'every honest member that signed holds its share');
    for (const i of heard) assert.ok(c.dkgs[i].knownBad(c.epoch()).has(toHex(c.nodes[0])), 'the dealer stays known as bad');
  });
test('the same complaint heard before the SIGNs: its dealer is in no Q and nobody signs', async () => {
  const c = committee(); c.deal = await dealOf(c, { victims: [6] }); await c.steps(12);
  assert.deepEqual(c.holders(), HONEST); for (const i of HONEST) assert.deepEqual(signedQ(c, i), HONEST);
});
test('a deal every live member can read, beside one member that refuses connections: the key forms', async () => {
  assert.deepEqual((await shownInProposal({ victims: [], absent: 1 })).holders, [2, 3, 4, 5, 6]);
});
test('an honest committee asks nothing more once D is reached', async () => {
  const c = committee(); c.honest = true; await c.steps(5); c.posts = 0; await c.steps(4);
  assert.deepEqual(c.holders(), HONEST); assert.equal(c.posts, 0);
});

// ---- the start setting: no deal without its dealer's proof ------------------------------------------------------------------------------------
const ON = { requireDealProof: true };
/** The dealers (member numbers) of the newest proposal member `i` signed. */
const signedQ = (c, i) => { const p = decodeAttemptMessage(c.dkgs[i].round.newestDkgAttemptRow(c.epoch(), 'seen').text); return p.q.map((h) => c.nodes.findIndex((k) => toHex(k) === toHex(h.dealer))).sort(); };
/** Runs until one member has signed an attempt and holds no share, the SIGNs of t members being told to nobody yet. Answers its number. */
async function signedWithoutShare(c) {
  c.wire = async (from, to, o) => { if (typeof o.body === 'string' && decodeBundle(o.body).messages.filter((m) => m.kind === 'sign').length >= 5) throw new Error('refused'); };
  for (let s = 0; s < 40; s++) { for (const i of HONEST) { await c.run(i);
    const at = HONEST.find((j) => c.dkgs[j].round.newestDkgAttempt(c.epoch(), 'sign') >= 0 && !c.dkgs[j].round.epoch(c.epoch()).share); if (at) { c.wire = null; return at; } } c.clock.now += 5000; }
  throw new Error('nobody signed');
}

test('(7) setting on: a deal without its proof is refused by all alike and the six others make the key', async () => {
  const c = committee(ON); c.deal = await dealOf(c, { proven: false });
  await c.steps(1);
  const said = await c.dkgs[1].take(c.deal.bytes, { sig: c.deal.sig });
  assert.equal(said.ok, false); assert.match(said.why, /without its dealer's proof/);
  await c.steps(11);
  assert.deepEqual(c.holders(), HONEST);
  for (const i of HONEST) assert.deepEqual(signedQ(c, i), HONEST);
});

test('(7) setting on: the proof that comes later beside the same deal makes it good at once', async () => {
  const c = committee(ON), whole = await dealOf(c); c.deal = { ...whole, proof: null };
  await c.steps(2);
  assert.equal((await c.dkgs[1].take(whole.bytes, { sig: whole.sig })).ok, false);
  c.deal = whole; await c.steps(10);
  assert.deepEqual(c.holders(), HONEST);
  for (const i of HONEST) assert.deepEqual(signedQ(c, i), [0, ...HONEST]);
});

test('(7b) a member that signed with the setting off and starts again with it on still gets its share, and keeps using it', async () => {
  const c = committee(); c.deal = await dealOf(c, { proven: false });
  const i = await signedWithoutShare(c);
  assert.ok(signedQ(c, i).includes(0));
  c.restart(i, ON); await c.run(i);
  assert.ok(c.dkgs[i].round.epoch(c.epoch()).share, 'its share is kept');
  await c.steps(2); assert.deepEqual(c.holders(), HONEST);
  const was = HONEST.map((j) => c.dkgs[j].publicSharesFor(c.nodes));
  for (const j of HONEST) c.restart(j, ON);
  await c.steps(1);
  assert.deepEqual(c.holders(), HONEST);
  assert.ok(was[0].ok); assert.deepEqual(HONEST.map((j) => c.dkgs[j].publicSharesFor(c.nodes)), was);
});

test('(7b) a SIGN of proven deals alone opens the epoch to no deal without a proof', async () => {
  const c = committee(ON), i = await signedWithoutShare(c), d = await dealOf(c, { proven: false });
  assert.equal((await c.dkgs[i].take(d.bytes, { sig: d.sig })).ok, false);
});

/** What dealOnce of older code left behind at member `i`: its own deal stored and taken, no proof beside it, its ephemeral secret gone. */
async function keptByOlderCode(c, i) {
  const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1)), e = rand(32);
  const { contribution } = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: c.epoch(), from: c.nodes[i], ephemeralSecret: e, ephemeralPubkey: curve.pointX(e),
    coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
  const bytes = encodeContribution(contribution);
  c.dkgs[i].round.putEpoch({ epochId: c.epoch(), signerNodes: order, mine: bytes });
  assert.equal((await c.dkgs[i].take(bytes)).ok, true);
  return bytes;
}

test('(7c) setting on: an own deal of older code with no proof is not dealt anew and is in no Q, and the six others make the key', async () => {
  const c = committee(); c.honest = true;
  const old = 2, others = [0, 1, 3, 4, 5, 6], mine = () => toHex(new Uint8Array(c.dkgs[old].round.epoch(c.epoch()).mine));
  const was = toHex(await keptByOlderCode(c, old));
  for (const i of c.dkgs.keys()) c.restart(i, ON);
  await c.steps(12);
  assert.equal(mine(), was, 'it is not dealt anew');
  for (const i of others) {
    assert.ok(c.dkgs[i].signerNodeFor(c.nodes).ok, `member ${i} holds its share`);
    assert.deepEqual(signedQ(c, i), others, `member ${i}`);
  }
  assert.ok(c.dkgs[old].round.newestDkgAttempt(c.epoch(), 'sign') < 0 && !c.dkgs[old].round.epoch(c.epoch()).share, 'it ends as it was: its deal, no SIGN, no share');
});

test('(7d) setting on: a member that never signed gets its share of a key that t others signed, one of its deals without a proof', async () => {
  const c = committee(), late = 6, live = HONEST.filter((j) => j !== late); c.deal = await dealOf(c, { proven: false });
  c.restart(late, ON);
  for (let k = 0; k < 2; k++) for (const i of HONEST) await c.run(i);   // every member deals; then `late` is away while the others sign
  assert.equal((await c.dkgs[late].take(c.deal.bytes, { sig: c.deal.sig })).ok, false, 'it refuses that deal while no key stands');
  c.wire = async (from, to) => { if (to === late) throw new Error('refused'); };
  for (let s = 0; s < 20; s++) { for (const i of live) await c.run(i); c.clock.now += 5000; }
  for (const i of live) assert.ok(c.dkgs[i].round.epoch(c.epoch()).share && signedQ(c, i).includes(0) && signedQ(c, i).includes(late), `member ${i} signed a Q with that deal and with ${late}`);
  assert.ok(c.dkgs[late].round.newestDkgAttempt(c.epoch(), 'sign') < 0, 'it never signed');
  assert.ok(!c.dkgs[late].round.epoch(c.epoch()).share);
  c.wire = null;
  for (let s = 0; s < 3; s++) { await c.run(late); c.clock.now += 5000; }
  assert.deepEqual(c.holders(), HONEST);
});

// ---- a key t members signed is every named member's, whatever a dishonest proposer or dealer showed it first (#7305) ------------------------
/** Member 0 is attempt 0's proposer, member 6 is with it and shows its deal only after D. p1 names all seven, p2 leaves member 6 out.
 *  `order` as in committee(). */
async function twoFaced({ victims = [], order = [0, 1, 2, 3, 4, 5, 6] } = {}) {
  const c = committee({ order });
  const five = [1, 2, 3, 4, 5];
  await c.dkgs[6].deal(c.nodes, { needed: 5 }); c.wire = async (a, b) => { if (a === 6 || b === 6) throw new Error('refused'); };
  for (let k = 0; k < 2; k++) for (const i of five) await c.run(i);
  c.clock.now = T0 + 30100; c.lie = 6;
  const epochId = c.epoch(), d = await dealOf(c, { victims }), as = (i) => (g) => schnorr.sign(g, c.dkgs[i].round.identity.secret);
  const rowOf = (i) => ({ bytes: new Uint8Array(c.dkgs[i].round.epoch(epochId).mine), sig: c.dkgs[i].dealSigHex(epochId, toHex(c.nodes[i])), proof: null });
  const propose = (who, epoch = epochId) => { const rows = [...who.map(rowOf), d], deals = rows.map((r) => decodeContribution(r.bytes));
    return { p: makeProposal({ epochId: epoch, k: 0, proposer: c.nodes[0], q: deals.map((x) => ({ dealer: x.from, id: contributionId(x) })), claimPk: groupKeyOf(deals, curve).groupPublicKey, abandons: [] }, as(0)),
      more: { dealings: rows.map((r) => r.bytes), dealSigs: rows.map((r) => r.sig), dealProofs: rows.map((r) => r.proof) } }; };
  const sign = (i, p, sig = as(i)) => makeSign({ epochId: p.epochId, k: 0, signer: c.nodes[i], proposal: p.digest }, sig);
  const push = (i, messages, more = {}) => c.dkgs[i].answerProposal(epochId, encodeBundle({ from: null, messages, ...more }));
  /** x shown to `to` with the SIGNs of `by`: every SIGN of x there is then. */
  const show = async (x, to, by) => { const signs = by.map((i) => sign(i, x.p));
    for (const i of to) { const a = await push(i, [x.p, ...by.map((j) => sign(j, x.p))], x.more); assert.ok(a.ok, a.why);
      signs.push(...decodeBundle(a.text).messages.filter((m) => m.kind === 'sign' && same(m.signer, c.nodes[i]) && same(m.proposal, x.p.digest))); }
    return signs; };
  return { c, d, epochId, five, propose, sign, push, show, as, share: (i) => c.dkgs[i].round.epoch(epochId).share, holds: () => five.filter((i) => c.dkgs[i].round.epoch(epochId).share) };
}
const same = (a, b) => toHex(a) === toHex(b);
/** The members hold one key, and each reads the same public shares from the deals it keeps: what a payout is checked with. */
const oneKey = (c, who) => {
  assert.equal(new Set(who.map((i) => toHex(c.dkgs[i].round.epoch(c.epoch()).groupPubkey))).size, 1);
  assert.equal(new Set(who.map((i) => JSON.stringify([...c.dkgs[i].publicSharesFor(c.nodes).shares].map(([j, P]) => [j, toHex(P)])))).size, 1, 'the same public shares');
  for (const i of who) { const s = c.dkgs[i].signerNodeFor(c.nodes).signerNode, P = c.dkgs[i].publicSharesFor(c.nodes).shares.get(String(s.id));
    assert.equal(toHex(curve.pointX(scalarTo32(s.share))), toHex(P).slice(2), `member ${i}'s share is on it`); }
};
for (const restarted of [false, true])
  test(`(A${restarted ? '/B' : ''}) two proposals of one attempt: every honest member holds the key five signed${restarted ? ', also two that missed its proof and start again' : ''}`, async () => {
    const { c, five, propose, push, show, holds } = await twoFaced(), x1 = propose(HONEST), x2 = propose(five);
    assert.equal((await show(x2, [4, 5], [0])).length, 3, 'the two signed the second proposal');
    const signs = await show(x1, [1, 2, 3], [0, 6]); assert.equal(signs.length, 5);
    for (const i of restarted ? [1, 2, 3] : five) await push(i, [x1.p, ...signs], restarted ? {} : x1.more);
    if (restarted) { assert.deepEqual(holds(), [1, 2, 3]); for (const i of [4, 5]) c.restart(i); }
    c.clock.now += 5000; for (const i of [4, 5]) await c.run(i);
    assert.deepEqual(holds(), five); oneKey(c, five);
  });
test('(C) a member that heard the complaint before it held the deal gets its share of the key made with it, and the dealer stays bad', async () => {
  let rec;
  const { c } = await shownInProposal({ victims: [6], lie: 6, absent: -1, before: async ({ c, d }) => { await c.dkgs[6].take(d.bytes, { sig: d.sig, proof: d.proof }); [{ rec }] = c.dkgs[6].complaintsOf(c.epoch()); } });
  // member 5 again, on an empty store with the same identity and its own deal: it hears the complaint first
  const old = c.dkgs[5].round, id = c.epoch(), db = old.db;
  db.prepare('DELETE FROM dkg_attempts WHERE epoch_id = ? AND kind NOT LIKE ?').run(Buffer.from(id), 'dealproof-%');
  db.prepare('DELETE FROM dkg_contributions WHERE epoch_id = ? AND dealer = ?').run(Buffer.from(id), Buffer.from(c.nodes[0]));
  db.prepare('UPDATE dkg_epochs SET share = NULL, group_pubkey = NULL, signer_node_no = NULL').run();
  c.restart(5); assert.equal(await c.dkgs[5].hearComplaint(id, rec), toHex(c.nodes[0]));
  await c.run(5); c.clock.now += 5000; await c.run(5);
  assert.ok(c.dkgs[5].round.epoch(id).share, 'it holds its share'); oneKey(c, [1, 2, 3, 4, 5]);
  assert.ok(c.dkgs[5].knownBad(id).has(toHex(c.nodes[0])));
});
test('(D, E) four SIGNs, or five of which one does not count, an attempt not allowed, another epoch: no share', async () => {
  const { c, epochId, five, propose, sign, push, show, as, share } = await twoFaced(), x1 = propose(HONEST), x2 = propose(five);
  await show(x2, [5], [0]);
  const four = [0, 1, 2, 3].map((i) => sign(i, x1.p)), stranger = rand(32), fifth = sign(6, x1.p);
  const outside = makeSign({ epochId, k: 0, signer: schnorr.getPublicKey(stranger), proposal: x1.p.digest }, (g) => schnorr.sign(g, stranger));
  for (const [what, more] of Object.entries({ 'four only': [], 'one of no member': [outside], 'one member twice': [sign(3, x1.p)], 'one of the other proposal': [sign(6, x2.p)], 'one whose signature is another\'s': [sign(6, x1.p, as(0))] })) {
    await push(5, [x1.p, ...four, ...more], x1.more); assert.equal(share(5), null, what);
  }
  const other = propose(HONEST, rand(32)), t = c.dkgs[5].timing, id = toHex(epochId), was = t.get(id);
  await push(5, [other.p, ...[0, 1, 2, 3, 6].map((i) => sign(i, other.p))], other.more); assert.equal(share(5), null, 'another epoch');
  t.set(id, { ...was, windowsEndByMs: T0 + 31000 });
  await push(5, [x1.p, ...four, fifth], x1.more); assert.equal(share(5), null, 'an attempt not allowed');
  t.set(id, was);
  await push(5, [x1.p, ...four, fifth], x1.more); assert.ok(share(5), 'the whole set, allowed: the share');
});
test('(F) a proven key with a deal that is bad for this member gives it no share, and it goes on', async () => {
  const { c, propose, sign, push, share } = await twoFaced({ victims: [5] }), x1 = propose(HONEST);
  const a = await push(5, [x1.p, ...[0, 1, 2, 3, 6].map((i) => sign(i, x1.p))], x1.more);
  assert.ok(a.ok); assert.equal(share(5), null);
  const said = await c.run(5); assert.equal(share(5), null); assert.ok(Number.isFinite(said.nextInMs), said.why);
});
/** Attempt 0's key, its five SIGNs shown to nobody yet (`signers` and the two dishonest ones signed it), and attempt 2's, which five hold; member 5 was away.
 *  Members 6 and 2 have attempts 1 and 2. */
async function twoKeys({ signers = [1, 2, 3], order = [0, 6, 2, 1, 3, 4, 5] } = {}) {
  const { c, d, epochId, propose, show, as, share } = await twoFaced({ order }), x1 = propose(HONEST), others = [1, 2, 3, 4, 6];
  const signs = await show(x1, signers, [0]); assert.equal(signs.length, 4, 'four SIGNs of attempt 0 shown');
  const two = await dealOf(c); for (const i of others) for (const x of [d, two]) await c.dkgs[i].take(x.bytes, { sig: x.sig, proof: x.proof });   // its proposer is in no later Q
  c.lie = -1; c.clock.now = T0 + 50500;
  if (!signers.includes(5)) {
    const ab5 = decodeBundle(c.dkgs[5].attemptsBytes(epochId, { abandon: 0 }).text).messages, real6 = c.dkgs[6].attemptsBytes.bind(c.dkgs[6]); assert.equal(ab5.length, 1);
    c.dkgs[6].attemptsBytes = (e, o = {}) => { const a = real6(e, o); if (!a.ok) return a; const b = decodeBundle(a.text); return { ok: true, text: encodeBundle({ ...b, from: c.nodes[6], messages: [...b.messages, ...ab5] }) }; };
  }
  c.wire = async (a, b) => { if (a === 5 || b === 5) throw new Error('refused'); };
  const said = [], signK = (k, proposal) => makeSign({ epochId, k, signer: c.nodes[6], proposal }, as(6)), p2At2 = () => c.dkgs[2].round.dkgAttemptsOfKind(epochId, 'proposal').map((r) => decodeAttemptMessage(r.text)).find((m) => m.k === 2);
  const signed2 = () => [1, 2, 3, 4].every((i) => c.dkgs[i].round.hasDkgAttempt(epochId, 'sign', 2));
  for (let s = 0; s < 12 && !others.every(share) && !(signers.includes(5) && signed2()); s++) { for (const i of others) await c.run(i); c.clock.now += 5000; }
  // the four honest ones that are there signed attempt 2; the fifth SIGN is member 6's, by its own hand
  if (signers.includes(5)) { others.pop(); assert.ok(signed2()); const p2 = p2At2();
    const five = [...others.map((i) => decodeAttemptMessage(c.dkgs[i].round.dkgAttempt(epochId, 'sign', 2))), signK(2, p2.digest)];
    for (const i of others) said.push((await c.dkgs[i].answerProposal(epochId, encodeBundle({ from: null, messages: [p2, ...five] }))).why); }
  assert.ok(others.every(share), `they hold the later key ${said}`); assert.ok(!same(c.dkgs[1].round.epoch(epochId).groupPubkey, x1.p.claimPk));
  const sign6 = (proposal) => signK(0, proposal), later = decodeBundle(c.dkgs[1].attemptsBytes(epochId).text);
  const p2 = later.messages.filter((m) => m.kind === 'proposal').sort((a, b) => b.k - a.k)[0], signs2 = new Map(later.messages.filter((m) => m.kind === 'sign' && same(m.proposal, p2.digest)).map((m) => [toHex(m.signer), m]));
  return { c, epochId, share, sign6, one: { messages: [x1.p, ...signs, sign6(x1.p.digest)], ...x1.more }, two: { ...later, messages: [p2, ...signs2.values()] },
    laterKey: () => assert.equal(toHex(c.dkgs[5].round.epoch(epochId).groupPubkey), toHex(c.dkgs[1].round.epoch(epochId).groupPubkey), 'the key the others hold') };
}
for (const signed of [false, true])
  test(`two attempts made a key: a late member shown the earlier one's five SIGNs first takes the later key, the one the others hold${signed ? ', also when it signed the earlier one' : ''}`, async () => {
    const { c, share, sign6, one, laterKey } = await twoKeys(signed ? { signers: [1, 2, 5], order: [0, 6, 2, 1, 3, 4, 5] } : {});
    const first = encodeBundle({ ...one, from: c.nodes[6], messages: signed ? one.messages : [sign6(rand(32)), ...one.messages] });
    c.dkgs[6].attemptsBytes = () => ({ ok: true, text: first });
    c.clock.now += 40000; c.restart(5); c.wire = async (a, b) => { if (b !== 6) await new Promise((r) => setTimeout(r, 60)); };
    for (let s = 0; s < 3; s++) { await c.run(5); c.clock.now += 5000; }
    assert.ok(share(5)); laterKey(); oneKey(c, [1, 2, 3, 4, 5]);
  });
for (const wait of [0, 1, 3])
  test(`the proofs of two keys pushed at once, ${wait} ms apart: the member keeps one of them whole, its share and the public shares`, async () => {
    const { c, epochId, one, two } = await twoKeys(), push = (b) => c.dkgs[5].answerProposal(epochId, encodeBundle({ ...b, from: null }));
    const a = push(one); await new Promise((r) => setTimeout(r, wait)); await Promise.all([a, push(two)]);
    assert.equal(c.dkgs[5].round.dkgAttemptsOfKind(epochId, 'formed').length, 1); oneKey(c, [5]);
  });
for (const complained of [false, true])
  test(`a dealer with two signed deals${complained ? ', complained of as well' : ''}: the one the proven key names makes the share and is the one kept`, async () => {
    const { c, d, epochId, propose, sign, push, share } = await twoFaced(), x1 = propose(HONEST), other = await dealOf(c), set = [x1.p, ...[0, 1, 2, 3, 6].map((i) => sign(i, x1.p))];
    assert.equal((await c.dkgs[5].take(other.bytes, { sig: other.sig, proof: other.proof })).ok, true);
    if (complained) { const bad = await dealOf(c, { victims: [6] }); await c.dkgs[6].take(bad.bytes, { sig: bad.sig, proof: bad.proof }); await c.dkgs[5].hearComplaint(epochId, c.dkgs[6].complaintsOf(epochId)[0].rec); }
    for (const i of [4, 5]) { await push(i, set, x1.more); assert.ok(share(i), `member ${i}`); }
    oneKey(c, [4, 5]);
    const served = decodeBundle(c.dkgs[5].attemptsBytes(epochId).text), named = served.dealings.findIndex((b, n) => toHex(b) === toHex(d.bytes) && served.dealSigs[n] === d.sig);
    assert.ok(named >= 0, 'it serves the named deal beside its own signature'); assert.equal(c.dkgs[5].dealSigHex(epochId, toHex(c.nodes[0])), d.sig, 'the signature kept beside it is its own'); assert.ok(c.dkgs[5].knownBad(epochId).has(toHex(c.nodes[0])));
    // and a member that starts late gets everything from this one alone
    c.wire = async (a, b) => { if (b !== 5) throw new Error('refused'); }; for (let s = 0; s < 2; s++) { await c.run(3); c.clock.now += 5000; }
    assert.ok(share(3), 'the late member'); oneKey(c, [3, 4, 5]);
  });

// ---- a key whose dealer is proven crooked once it is made: retired, and its dealer in no later one (#6273, rulings 22120 and 22223) -------------
const others = (i) => HONEST.concat(0).filter((j) => j !== i).map((j) => `http://n${j}`), MIN = 60_000;
/** Seven members that keep to the protocol, by the clock of the key epochs; those in `away` reach nobody and nobody reaches them. */
function table() {
  const c = committee({ order: [0, 1, 2, 3, 4, 5, 6] }), at = keyEpochSlotStart(70) + MIN;
  c.honest = true; c.clock.now = at; c.away = new Set(); c.by = Array(N).fill(0);
  c.wire = async (a, b) => { c.by[a]++; if (c.away.has(a) || c.away.has(b)) throw new Error('refused'); };
  c.times = { seatingCloseMs: at, voidAtMs: at + 400_000 };
  c.go = (i) => c.dkgs[i].run(c.nodes, others(i), { needed: 5, signedDealsOnly: true, ...c.times });
  c.has = (i, e) => !!c.dkgs[i].round.epoch(e)?.share;
  c.proofs = (e, who) => who.map((i) => c.dkgs[i].round.dkgAttemptsOfKind(e, 'dealcrook-').length);
  c.formedQ = (i, e) => JSON.parse(c.dkgs[i].round.newestDkgAttemptRow(e, 'formed').text).q.map((h) => c.nodes.findIndex((k) => toHex(k) === h)).sort();
  /** The key of the epoch that is open: `by` deals badly for `victims`, those in `gone` are away once it is made. Answers its epoch id. */
  c.key = async ({ by = null, victims = [], gone = victims, holders, dealt = [] }) => {
    const e = c.epoch(), order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
    if (by !== null) { const d = await dealOf(c, { by, victims }), x = c.dkgs[by];
      x.keepAttempt(e, `dealproof-${toHex(contributionId(decodeContribution(d.bytes)))}`, 0, d.proof); x.round.putEpoch({ epochId: e, signerNodes: order, mine: d.bytes }); }
    for (const i of dealt) await c.go(i);
    c.away = new Set(gone); for (const i of gone) await c.go(i);   // it has dealt, and told nobody
    for (let s = 0; s < 40 && !holders.every((i) => c.has(i, e)); s++) { for (let i = 0; i < N; i++) if (!gone.includes(i)) await c.go(i); c.clock.now += 5000; }
    assert.deepEqual([0, 1, 2, 3, 4, 5, 6].filter((i) => c.has(i, e)), holders, 'who holds the key'); return e;
  };
  /** The next slot's key epoch, opened at `who`. */
  c.next = (who) => { const slot = keyEpochSlotAt(c.clock.now); c.clock.now = keyEpochSlotStart(slot.keyEpoch + 1); const s = keyEpochSlotAt(c.clock.now);
    c.times = {}; for (const i of who) assert.equal(c.dkgs[i].openKeyEpoch(c.nodes, s.keyEpoch, s.clockMs).ok, true); };
  return c;
}
const crooked = async () => { const c = table(); return { c, e: await c.key({ by: 0, victims: [5, 6], holders: [0, 1, 2, 3, 4] }) }; };
const HOLD = [1, 2, 3, 4], told = (c, i, e, complaints) => c.dkgs[i].answerProposal(e, encodeBundle({ from: null, messages: [], complaints }));

for (const [name, back] of [['a minute later', async (c) => { c.clock.now += MIN; }], ['two hours later, started again', async (c) => { c.clock.now += 120 * MIN; c.restart(5); }],
  ['two hours later, its epoch FAILED before', async (c) => { c.clock.now += 40 * MIN; await c.go(5); assert.ok(c.dkgs[5].round.dkgAttempt(c.epoch(), 'failed', 0)); c.clock.now += 80 * MIN; c.restart(5); }]])
  test(`(retired A) a key made while the two its deal is bad for were away; one comes back ${name}: every seat holds its proof and the key is retired`, async () => {
    const { c, e } = await crooked(); await back(c); c.away = new Set([6]);
    await c.go(5);
    assert.deepEqual(c.proofs(e, [0, ...HOLD, 5]), [1, 1, 1, 1, 1, 1]);
    for (const i of HOLD) { assert.equal(c.dkgs[i].retired(e), true); assert.equal(c.dkgs[i].retired(c.nodes), true); }
    assert.equal(c.dkgs[5].retired(e), false, 'it holds no share'); oneKey(c, HOLD);
  });
test('(retired A) a member in the Q of a key it missed, back two hours later: every deal opens and five signed, so it gets its share, and signs nothing', async () => {
  const c = table(), e = await c.key({ gone: [5], dealt: [0, 1, 2, 3, 4, 5, 6], holders: [0, 1, 2, 3, 4, 6] });
  c.clock.now += 40 * MIN; await c.go(5); c.clock.now += 80 * MIN; c.away = new Set(); c.restart(5);
  const signs = () => ['proposal', 'sign', 'abandon'].map((k) => c.dkgs[5].round.dkgAttemptsOfKind(e, k).length), before = signs();
  const said = await c.go(5); assert.equal(said.ok, true, said.why); oneKey(c, [1, 2, 3, 4, 5, 6]); assert.deepEqual(signs(), before);
  assert.equal(c.dkgs[5].epochFailed(e), false); assert.equal((await c.go(5)).ok, true);
});
test('(retired A) an epoch that FAILED with no key anywhere: a member asks its peers once a start, and makes nothing', async () => {
  const c = table(); c.away = new Set([0, 1, 2]); for (let s = 0; s < 3; s++) { for (const i of [3, 4, 5, 6]) await c.go(i); c.clock.now += 15000; }
  c.clock.now += 40 * MIN; c.away = new Set(); const e = c.epoch(); for (let i = 0; i < N; i++) await c.go(i);
  c.by.fill(0); let runs = 0; for (; runs < 20; runs++) { assert.equal((await c.go(5)).failed, true); c.clock.now += 30_000; }
  assert.equal(c.by[5], 0); c.restart(5); await c.go(5); await c.go(5); assert.equal(c.by[5], 6); assert.equal(c.has(5, e), false);
});
test('(retired B) the next key epoch of the same committee forms at the five honest ones without the dealer proven in the one before', async () => {
  const { c, e } = await crooked(); c.away = new Set([6]); await c.go(5); c.next([0, 1, 2, 3, 4, 5]);
  const e2 = await c.key({ gone: [6], holders: [1, 2, 3, 4, 5] }); assert.notEqual(toHex(e2), toHex(e));
  for (const i of [1, 2, 3, 4, 5]) { assert.deepEqual(c.formedQ(i, e2), [1, 2, 3, 4, 5]); assert.equal(c.dkgs[i].retired(c.nodes), false); }
  for (const i of HOLD) assert.equal(c.dkgs[i].retired(e), true, 'the old one stays retired'); oneKey(c, [1, 2, 3, 4, 5]);
});
test('(retired C) a complaint of a good deal, one that proves nothing, one of a stranger: nothing is retired and nothing is passed on', async () => {
  const { c, e } = await crooked(), recOf = async (i, dealer) => { const x = c.dkgs[i], row = c.dkgs[1].round.contributionsOf(e).find((r) => toHex(r.dealer) === toHex(c.nodes[dealer])), d = decodeContribution(row.bytes), was = x.hearComplaint;
    x.hearComplaint = async (_, rec) => rec; try { return await x.complainOf(d, fromHex(c.dkgs[1].dealSigHex(e, toHex(d.from))), c.dkgs[1].dealProofHex(d)); } finally { x.hearComplaint = was; } };
  const true5 = await recOf(5, 0), false4 = await recOf(4, 0), good5 = await recOf(5, 1), key = rand(32), d = decodeContribution(new Uint8Array(Buffer.from(true5.deal, 'base64'))); assert.ok(true5 && false4 && good5);
  const stranger = encodeContribution({ ...d, from: schnorr.getPublicKey(key) }), strange = { ...true5, deal: Buffer.from(stranger).toString('base64'), sig: toHex(schnorr.sign(dealDigest(e, stranger), key)) };
  const turned = true5.complaint.slice(0, -2) + (true5.complaint.endsWith('00') ? '01' : '00');
  c.by.fill(0);
  for (const i of HOLD) {
    for (const rec of [false4, good5, strange, { ...true5, complaint: turned }, { ...true5, sig: good5.sig }]) await told(c, i, e, [rec]);
    assert.equal(c.dkgs[i].retired(e), false); assert.equal(await c.dkgs[i].passOn(c.nodes, others(i)), 0);
  }
  assert.deepEqual(c.proofs(e, HOLD), [0, 0, 0, 0]); assert.equal(c.by.reduce((a, b) => a + b), 0);
  await told(c, 1, e, [true5]); assert.equal(c.dkgs[1].retired(e), true, 'the true one does');
});
test('(retired D) started again after the proof: still retired, and told to one that was away; a seat of older code is asked once a minute', async () => {
  const { c, e } = await crooked(); c.away = new Set([6]); await c.go(5); for (const i of HOLD) c.restart(i);
  for (const i of HOLD) assert.equal(c.dkgs[i].retired(e), true);
  const real = c.dkgs[6].answerProposal; c.dkgs[6].answerProposal = async (x) => c.dkgs[6].attemptsBytes(x);   // answers 200 and reads nothing
  c.away = new Set(); const pass = async (i) => { c.by.fill(0); await c.dkgs[i].passOn(c.nodes, others(i)); return c.by[i]; };
  assert.equal(await pass(1), 6); assert.equal(await pass(1), 0); c.clock.now += 59_000; assert.equal(await pass(1), 0); c.clock.now += 2000; assert.equal(await pass(1), 1);
  assert.deepEqual(c.proofs(e, [6]), [0]); c.dkgs[6].answerProposal = real; c.clock.now += MIN; assert.equal(await pass(1), 1);
  assert.deepEqual(c.proofs(e, [6]), [1]); c.clock.now += MIN; assert.equal(await pass(1), 0);
});
test('(retired E) two dishonest members, each proven once: two retired keys, then one at the five honest', async () => {
  const c = table(), e0 = await c.key({ by: 0, victims: [4, 5], holders: [0, 1, 2, 3, 6] }); c.away = new Set([5]); await c.go(4);
  const all = [0, 1, 2, 3, 4, 5, 6]; c.next(all); const e1 = await c.key({ by: 6, victims: [5], holders: [1, 2, 3, 4, 6] }); c.away = new Set(); await c.go(5);
  for (const i of [1, 2, 3]) assert.deepEqual([e0, e1].map((e) => c.dkgs[i].retired(e)), [true, true]);
  c.next(all); const e2 = await c.key({ gone: [], holders: [1, 2, 3, 4, 5] });
  for (const i of [1, 2, 3, 4, 5]) { assert.deepEqual(c.formedQ(i, e2), [1, 2, 3, 4, 5]); assert.equal(c.dkgs[i].retired(c.nodes), false); } oneKey(c, [1, 2, 3, 4, 5]);
});
test('(retired F) no complaint: the requests of each seat over ten minutes are those of the source before', async () => {
  const c = table(); c.times.voidAtMs = undefined;
  for (let s = 0; s < 120; s++) { for (let i = 0; i < N; i++) { await c.go(i); if (c.dkgs[i].passOn) await c.dkgs[i].passOn(c.nodes, others(i)); } c.clock.now += 5000; }
  console.log(`requests by seat: ${c.by.join(' ')}`);
  assert.deepEqual(c.by, [78, 64, 68, 72, 76, 80, 84], 'counted on the source before the rule');
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].filter((i) => c.has(i, c.epoch())), [0, 1, 2, 3, 4, 5, 6]);
});

// ---- seats of the source that runs today beside new ones, and seats that do not answer -------------------------------------------------------
// The source of the seats that run today is read from ARENA_SEAT_TREE (a folder that holds packages/ and their dependencies). Every seat runs on its
// own, every request takes time, and time is the test's: it moves only when nothing else runs, so a slow machine changes no time.
const SEATS = process.env.ARENA_SEAT_TREE || '', seatSrc = (f) => join(SEATS, 'packages/arena-node/src', f);
const noSeats = !SEATS || !existsSync(seatSrc('dkg.js')) ? 'ARENA_SEAT_TREE names no source of the seats that run today' : false;
const HERE = { openStore, Round, Dkg, curve, runAgainIn };
async function seatSource() {
  const [s, r, d, c] = await Promise.all(['store.js', 'round.js', 'dkg.js', 'curve.js'].map((f) => import(pathToFileURL(seatSrc(f)).href)));
  return { openStore: s.openStore, Round: r.Round, Dkg: d.Dkg, runAgainIn: d.runAgainIn, curve: { ...c.feldmanGroup, tweakPoint: c.tweakPoint } };
}
/** ARENA_DKG_ORDERS=a-b: which orders of start moments and link times are run (default 0-1). */
const ORDERS = (() => { const [a, b = a] = (process.env.ARENA_DKG_ORDERS || '0-1').split('-').map(Number); return Array.from({ length: b - a + 1 }, (_, i) => a + i); })();
const seeded = (seed) => { let s = seed * 7919 + 1; return (below) => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return (((t ^ (t >>> 14)) >>> 0) / 2 ** 32 * below) | 0; }; };

/**
 * Seven seats in the order proposers are taken in (member 0 proposes attempt 0), member i on the source `from[i]`; `dead`: member -> 'refuses' or
 * 'hangs' (takes the connection and never answers). Each live seat runs again when server.js would run it (runAgainIn, 1 s to 30 s). Ends once the live seats hold the key and 60 s
 * from D are over. `keyMs`: from D to that key, null if there was none; `asks`: the requests sent from D on, by kind.
 */
async function seatsRun({ from, dead = new Map(), seed }) {
  const pick = seeded(seed), clock = { now: T0 }, D = T0 + 30000, timers = new Set(), asks = {}, real = [globalThis.setTimeout, globalThis.clearTimeout];
  const ids = from.map(() => { const secret = rand(32); return { secret, pubkey: schnorr.getPublicKey(secret) }; }).sort((a, b) => (toHex(a.pubkey) < toHex(b.pubkey) ? -1 : 1));
  const link = ids.map(() => ids.map(() => 20 + pick(280))), start = ids.map(() => pick(5000));
  const nap = (ms) => new Promise((r) => setTimeout(r, ms));
  const door = async (i, u, o) => {   // as server.js answers, of each source
    const d = dkgs[i], epoch = fromHex(u.searchParams.get('epoch')), post = o.method === 'POST', H = o.headers || {};
    if (u.pathname === '/dkg' && post) {
      const r = await d.accept(new Uint8Array(o.body), H[SIG] || null, H[PROOF] || null);   // older source takes two: it ignores the proof
      if (!r.ok) return new Response(r.evidence ? `${r.why}\n${r.evidence}` : r.why, { status: r.asksDealer ? 202 : 409 });
      return new Response(r.fresh ? 'taken' : 'already', { status: r.fresh ? 201 : 200 });
    }
    if (u.pathname === '/dkg') {
      const h = d.round.epoch(epoch);
      if (!h || !h.mine) return new Response('none', { status: 404 });
      const proof = d.dealProofHex ? d.dealProofHex(decodeContribution(h.mine)) : null;
      return new Response(h.mine, { headers: { [SIG]: d.dealSigHex(epoch, toHex(d.round.pubkey)), ...(proof ? { [PROOF]: proof } : {}) } });
    }
    const a = post ? await d.answerProposal(epoch, String(o.body)) : d.attemptsBytes(epoch, { abandon: u.searchParams.has('abandon') ? u.searchParams.get('abandon') : null });
    return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
  };
  const fetchOf = (i) => async (url, o = {}) => {
    const u = new URL(url), j = Number(u.hostname.slice(1));
    if (clock.now >= D) { const kind = `${o.method || 'GET'} ${u.pathname}`; asks[kind] = (asks[kind] || 0) + 1; }
    if (dead.get(j) === 'hangs') await new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(new Error('aborted'))));
    await nap(link[i][j]);
    if (dead.get(j) === 'refuses') throw new TypeError('fetch failed');
    const r = await door(j, u, o);
    await nap(link[j][i]);
    return r;
  };
  const dkgs = ids.map((id, i) => {
    const s = from[i], db = s.openStore(':memory:');
    db.prepare('INSERT OR REPLACE INTO identity (one, secret, pubkey) VALUES (0, ?, ?)').run(id.secret, id.pubkey);
    return new s.Dkg(new s.Round(db), { curve: s.curve, random: rand, qualified: true, deadlineMs: 30000, windowMs: 20000, lateMs: 10000, now: () => clock.now, fetcher: fetchOf(i) });
  });
  const nodes = dkgs.map((d) => d.round.pubkey), urls = (i) => nodes.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  assert.deepEqual(nodes.map(toHex), ids.map((x) => toHex(x.pubkey)));
  for (const d of dkgs) d.namePeers(nodes.map((key, j) => ({ url: `http://n${j}`, key })));
  const live = [...dkgs.keys()].filter((i) => !dead.has(i)), subtle = globalThis.crypto.subtle, was = {};
  let busy = 0, failed = null, stop = false, keyAt = null;
  for (const k of ['importKey', 'encrypt', 'decrypt']) { was[k] = subtle[k]; subtle[k] = async (...a) => { busy++; try { return await was[k].apply(subtle, a); } finally { busy--; } }; }
  globalThis.setTimeout = (f, ms = 0) => { const t = { at: clock.now + ms, f, unref: () => t, ref: () => t }; timers.add(t); return t; };
  globalThis.clearTimeout = (t) => { timers.delete(t); };
  try {
    for (const i of live) (async () => {
      await nap(start[i]);
      let waitMs = 1000, had = -1;
      while (!stop) { const r = await dkgs[i].run(nodes, urls(i), { needed: 5, seatingCloseMs: T0, voidAtMs: T0 + 400_000, signedDealsOnly: true }); ({ waitMs, had } = from[i].runAgainIn(r, { waitMs, had, everyMs: 1000, maxMs: 30000 })); await nap(waitMs); }
    })().catch((e) => { failed = e; });
    while (clock.now < T0 + 400_000) {
      for (let n = 0; n < 6 || busy; n++) await new Promise((r) => setImmediate(r));
      if (failed) throw failed;
      if (keyAt === null && live.every((i) => dkgs[i].signerNodeFor(nodes).ok)) keyAt = clock.now;
      if (keyAt !== null && clock.now >= D + 60000) break;
      let next = null; for (const t of timers) if (!next || t.at < next.at) next = t;
      assert.ok(next, 'nothing left to wait for');
      timers.delete(next); clock.now = Math.max(clock.now, next.at); next.f();
    }
  } finally { stop = true; [globalThis.setTimeout, globalThis.clearTimeout] = real; Object.assign(subtle, was); }
  const keys = new Set(live.filter((i) => dkgs[i].signerNodeFor(nodes).ok).map((i) => JSON.stringify(dkgs[i].publicSharesFor(nodes))));
  return { keyMs: keyAt === null ? null : keyAt - D, asks, sent: Object.values(asks).reduce((a, b) => a + b, 0), keys: keys.size };
}
const shown = (r) => `${r.keyMs === null ? 'no key' : `${(r.keyMs / 1000).toFixed(2)} s`}, ${r.sent} requests (${Object.entries(r.asks).sort().map(([k, n]) => `${k} ${n}`).join(', ')})`;

for (const older of [4, 3]) {
  test(`${older} seats on the source that runs today beside ${N - older} new ones: the key forms, all seven hold their share, no later than with seven old ones`, { skip: noSeats }, async (t) => {
    const OLD = await seatSource();
    for (const seed of ORDERS) {
      const from = Array.from({ length: N }, (_, i) => ((i - seed + N) % N < older ? OLD : HERE));
      const mixed = await seatsRun({ from, seed }), old = await seatsRun({ from: Array(N).fill(OLD), seed });
      const say = `order ${seed}, old members ${from.map((s, i) => (s === OLD ? i : '')).join('')}: mixed ${shown(mixed)}; seven old ${shown(old)}`;
      t.diagnostic(say);
      assert.ok(mixed.keyMs !== null && old.keyMs !== null, say);
      assert.equal(mixed.keys, 1, say);   // all seven are live: `keyMs` is set only once each holds its share
      assert.ok(mixed.keyMs <= old.keyMs, say);
    }
  });
}

test('two of seven seats accept and never answer, the first proposer among them: the other five hold the key within two windows (#7820)', async (t) => {
  for (const seed of ORDERS) {
    const r = await seatsRun({ from: Array(N).fill(HERE), dead: new Map([[0, 'hangs'], [3, 'hangs']]), seed });
    t.diagnostic(`order ${seed}: ${shown(r)}`);
    assert.ok(r.keyMs !== null && r.keyMs <= 40000, `order ${seed}: ${shown(r)}`);
    assert.equal(r.keys, 1);
  }
});

const AWAY = [
  ['all seven up', () => [], 0],
  ['one seat that refuses connections', (s) => [[s % N, 'refuses']], 2000],
  ['one seat that accepts and never answers', (s) => [[s % N, 'hangs']], 2000],
  ['two seats that accept and never answer', (s) => [[s % N, 'hangs'], [(s + 3) % N, 'hangs']], 2000],
];
for (const [name, away, may] of AWAY) {
  const rule = may ? `seven new seats have it whenever seven on the source that runs today have it, at most ${may / 1000} s later`
    : 'seven new seats have it no later than seven on the source that runs today, with no request more from D on';
  test(`time to the key with ${name}: ${rule}`, { skip: noSeats }, async (t) => {
    const OLD = await seatSource(); let formed = 0;
    for (const seed of ORDERS) {
      const dead = new Map(away(seed)), now = await seatsRun({ from: Array(N).fill(HERE), dead, seed }), old = await seatsRun({ from: Array(N).fill(OLD), dead, seed });
      const say = `order ${seed}, away ${[...dead.keys()].join('') || '-'}: new ${shown(now)}; old ${shown(old)}`;
      t.diagnostic(say);
      // the source that runs today makes none when a seat that hangs is attempt 0's proposer (#7820); this one makes it in every order
      assert.ok(now.keyMs !== null, say);
      assert.equal(now.keys, 1, say);
      if (dead.size) { assert.ok(now.keyMs <= 40000, say); if (old.keyMs === null) continue; }
      assert.ok(old.keyMs !== null, say);
      assert.ok(now.keyMs <= old.keyMs + may, say);
      if (!may) assert.ok(now.sent <= old.sent, say);
      formed++;
    }
    assert.ok(formed > 0, 'no order of this run formed a key: nothing was compared');
  });
}
