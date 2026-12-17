// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5220, review of 37a130ba9b: A SIGNED DEAL REPLACES A KEPT UNSIGNED ONE OF ITS DEALER (ruling comment 15500) - and the races around it.
//
// 1. take() checked the held row and its guards before it opened the deal (an await) and wrote after it: two signed deals of one dealer
//    taken side by side both replaced the unsigned one, the second overwrote the first's bytes under the first's signature and no pair was
//    kept; a proposal this node signed that names the dealer, written during the open, did not stop the replacement.
// 2. An attempt run took its snapshot of the deals before its peer I/O and kept it after (no relayed dealing, no refresh), and a replacement
//    could land while the run still used it: a proposal named the old deal's id under the new deal's signature, a share was kept on the
//    old deal while the node stored the new one.
// 3. Reviews of 22c2ce1de6 to 98d127b863: a run that held replacements back while it decided lost the signed deal (a one-off bundle has
//    no retry), after a restart and beside a second run of the epoch too. No run holds one back now: a signed deal is taken when it comes
//    in, a later different signed deal of the dealer is the proof, and each run checks the deals it names right before it writes a
//    proposal, a SIGN or a share. The replacement with its signature commits at synchronous = FULL, as the signature's own insert (#4948).
// Every interleaving here is set by an await the test holds (a peer's answer, or the open of a deal), never by time.
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import * as protocolDkg from '../../arena-protocol/src/dkg.js';

// THE OPEN OF A DEAL, HELD AT WILL: armed, the next openMyContribution waits until the test lets it go (the real one runs after)
const openGate = { armed: false, reached: null, release: null };
const armOpen = () => {
  let reached, release;
  openGate.reached = new Promise((r) => { reached = r; });
  openGate.hold = new Promise((r) => { release = r; });
  openGate.signal = reached; openGate.release = release; openGate.armed = true;
};
mock.module('../../arena-protocol/src/dkg.js', { namedExports: { ...protocolDkg,
  openMyContribution: async (...a) => {
    if (openGate.armed) { openGate.armed = false; openGate.signal(); await openGate.hold; }
    return protocolDkg.openMyContribution(...a);
  } } });

const { openStore } = await import('../src/store.js');
const { Round } = await import('../src/round.js');
const { Dkg, dealDigest } = await import('../src/dkg.js');
const A = await import('../src/dkg-attempts.js');
const { feldmanGroup, tweakPoint } = await import('../src/curve.js');
const { fromHex, toHex } = await import('../../arena-protocol/src/hash.js');
const { dealContribution, encodeContribution, decodeContribution, contributionId, groupKeyOf } = protocolDkg;
const { scalarFrom32, scalarTo32, FIELD } = await import('../../arena-protocol/src/shares.js');

const curve = { ...feldmanGroup, tweakPoint };
const rand = (n) => new Uint8Array(randomBytes(n));
const scalar = () => { for (;;) { const s = scalarFrom32(rand(32)); if (s > 0n && s < FIELD) return s; } };
const DEADLINE = 30000, WINDOW = 20000, LATE = 10000;
const K5 = { needed: 5 };

// seven members, t = 5; `dealer` serves its deal unsigned (older code), so every member keeps it unsigned; `hold(from, to, path, method)`
// returning a promise holds that answer until it resolves
function committee() {
  const clock = { now: 1_000_000 };
  const dkgs = [];
  const c = { hold: () => null, dealer: null };
  const fetcherOf = (from) => async (url, o = {}) => {
    const u = new URL(url); const i = Number(u.hostname.slice(1)); const method = o.method || 'GET';
    const held = c.hold(from, i, u.pathname, method);
    if (held && (await held) === 'refuse') return new Response('held back', { status: 409 });
    const d = dkgs[i];
    const epoch = fromHex(u.searchParams.get('epoch'));
    if (u.pathname === '/dkg' && method === 'POST') {
      const r = await d.accept(new Uint8Array(o.body), from === c.dealer ? null : ((o.headers || {})['x-arena-deal-sig'] || null));
      return r.ok ? new Response('ok') : new Response(r.why, { status: r.asksDealer ? 202 : 409 });
    }
    if (u.pathname === '/dkg') {
      const h = d.round.epoch(epoch);
      return h && h.mine ? new Response(h.mine, i === c.dealer ? {} : { headers: { 'x-arena-deal-sig': d.dealSigHex(epoch, toHex(d.round.pubkey)) } }) : new Response('none', { status: 404 });
    }
    if (u.pathname === '/dkg-attempts' && method === 'POST') {
      const a = await d.answerProposal(epoch, String(o.body));
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    if (u.pathname === '/dkg-attempts') {
      const a = d.attemptsBytes(epoch, { abandon: u.searchParams.get('abandon') });
      return a.ok ? new Response(a.text) : new Response(a.why, { status: 409 });
    }
    return new Response('no such door', { status: 404 });
  };
  for (let i = 0; i < 7; i++)
    dkgs.push(new Dkg(new Round(openStore(':memory:')), { curve, random: rand, fetcher: fetcherOf(i), qualified: true,
      deadlineMs: DEADLINE, windowMs: WINDOW, lateMs: LATE, now: () => clock.now }));
  const nodes = dkgs.map((d) => d.round.pubkey);
  const byRank = nodes.map((k, i) => ({ h: toHex(k), i })).sort((a, b) => (a.h < b.h ? -1 : 1)).map((x) => x.i);
  const peersOf = (i) => dkgs.map((_, j) => `http://n${j}`).filter((_, j) => j !== i);
  const SC = clock.now + 60000;
  const optsOf = { ...K5, seatingCloseMs: SC };
  const runAll = async () => { for (let i = 0; i < 7; i++) await dkgs[i].run(nodes, peersOf(i), optsOf); };
  const epoch = () => dkgs[0].epochFor(nodes).epochId;
  return Object.assign(c, { dkgs, nodes, byRank, peersOf, clock, SC, D: SC + DEADLINE, optsOf, runAll, epoch });
}

// the committee dealt and exchanged before D, the dealer's deal unsigned at every member; two more deals of the dealer, each SIGNED by it
async function dealt(dealerRank) {
  const c = committee();
  c.dealer = c.byRank[dealerRank];
  await c.runAll(); await c.runAll();
  const ep = c.epoch();
  const order = [...c.nodes].sort((a, b) => (toHex(a) < toHex(b) ? -1 : 1));
  const forge = async () => {
    const e = rand(32);
    const d = await dealContribution({ secret: scalarTo32(scalar()), signerNodes: order, epochId: ep, from: c.nodes[c.dealer], ephemeralSecret: e,
      ephemeralPubkey: curve.pointX(e), coefficients: Array.from({ length: 4 }, scalar), needed: 5, curve });
    assert.ok(d.ok, d.why);
    const bytes = encodeContribution(d.contribution);
    return { bytes, sig: toHex(schnorr.sign(dealDigest(ep, bytes), c.dkgs[c.dealer].round.identity.secret)), id: toHex(contributionId(d.contribution)) };
  };
  const X = await forge(), Z = await forge();
  const dealerHex = toHex(c.nodes[c.dealer]);
  const rowOf = (i) => c.dkgs[i].round.contributionsOf(ep).find((r) => toHex(r.dealer) === dealerHex);
  const idAt = (i) => toHex(contributionId(decodeContribution(new Uint8Array(rowOf(i).bytes))));
  for (let i = 0; i < 7; i++) if (i !== c.dealer) assert.equal(c.dkgs[i].dealSigHex(ep, dealerHex), null, `member ${i} keeps the dealer's deal unsigned`);
  return { c, ep, X, Z, dealerHex, rowOf, idAt, Y: idAt(c.byRank[dealerRank === 1 ? 2 : 1]) };
}

// every row this member keeps of its own proposals and SIGNed proposals names, for each dealer, the deal it stores of that dealer
const namesWhatItHolds = (c, i, ep) => {
  const ids = new Map(c.dkgs[i].round.contributionsOf(ep).map((r) => [toHex(r.dealer), toHex(contributionId(decodeContribution(new Uint8Array(r.bytes))))]));
  for (const r of c.dkgs[i].round.dkgAttempts(ep).filter((x) => x.kind === 'proposal' || x.kind === 'seen'))
    for (const h of A.decodeAttemptMessage(r.text).q) assert.equal(toHex(h.id), ids.get(toHex(h.dealer)), `${r.kind} ${r.k} names the deal held of ${toHex(h.dealer).slice(0, 8)}`);
};

test('two signed deals of one dealer taken side by side over its kept unsigned deal: the pair is kept as the proof, the deal held is the one its signature signs', async () => {
  const { c, ep, X, Z, dealerHex, rowOf } = await dealt(3);
  const m = c.byRank[1];
  const d = c.dkgs[m];
  // both takes read the held row before either one's open returns (each awaits its open before it writes)
  await Promise.all([d.take(X.bytes, { sig: X.sig }), d.take(Z.bytes, { sig: Z.sig })]);
  const held = new Uint8Array(rowOf(m).bytes);
  const sig = d.dealSigHex(ep, dealerHex);
  assert.ok(sig && schnorr.verify(fromHex(sig), dealDigest(ep, held), c.nodes[c.dealer]), 'the signature kept with the dealer\'s deal signs the deal held');
  assert.ok(d.dealerEquivocated(ep, dealerHex), 'the two signed deals are kept as the pair (ruling #4353 4): the dealer is in no Q');
});

test('a proposal this node signed that names the dealer, kept while a signed deal of the dealer is opened: the unsigned deal stays', async () => {
  const { c, ep, X, dealerHex, idAt } = await dealt(3);
  const m = c.byRank[1];
  const d = c.dkgs[m];
  const before = idAt(m);
  const taking = d.take(X.bytes, { sig: X.sig });           // checked, now opening
  // a proposal naming the dealer with the unsigned deal (kanban #4427: below t signed deals an unsigned one counts), SIGNed here meanwhile
  const proposer = c.byRank[0];
  const named = new Set([proposer, m, c.dealer, c.byRank[4], c.byRank[5]].map((i) => toHex(c.nodes[i])));
  const qc = d.round.contributionsOf(ep).map((r) => decodeContribution(new Uint8Array(r.bytes))).filter((x) => named.has(toHex(x.from)));
  const p = A.makeProposal({ epochId: ep, k: 0, proposer: c.nodes[proposer], q: qc.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: groupKeyOf(qc, curve).groupPublicKey, abandons: [] }, (g) => schnorr.sign(g, c.dkgs[proposer].round.identity.secret));
  d.keepAttempt(ep, 'seen', 0, A.encodeAttemptMessage(p));
  const r = await taking;
  assert.equal(idAt(m), before, `the deal a proposal this node signed names is kept (${r.why || 'replaced'})`);
  assert.equal(d.dealSigHex(ep, dealerHex), null, 'and no signature of another deal is kept with it');
});

test('a signed deal taken while the proposer\'s attempt run waits for a peer: its proposal names the deals it holds', async () => {
  const { c, ep, X, dealerHex } = await dealt(3);
  const m = c.byRank[0];                                     // the proposer of attempt 0
  const peer = c.byRank[5];
  let reached, release;
  const waiting = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  c.hold = (from, to, path, method) => (from === m && to === peer && path === '/dkg-attempts' && method === 'GET' ? (reached(), gate) : null);
  c.clock.now = c.D + 1000;
  const running = c.dkgs[m].run(c.nodes, c.peersOf(m), c.optsOf);
  await waiting;                                             // the run asks its peers for their attempt messages
  const t = await c.dkgs[m].take(X.bytes, { sig: X.sig });
  assert.ok(t.ok, t.why);                                    // no attempt of this node names the dealer yet: the signed deal replaces
  release();
  await running;
  const prop = c.dkgs[m].round.dkgAttempts(ep).find((r) => r.kind === 'proposal' && r.k === 0);
  assert.ok(prop, 'the proposer proposed attempt 0');
  assert.ok(A.decodeAttemptMessage(prop.text).q.some((h) => toHex(h.dealer) === dealerHex), 'its Q names the dealer, signed here now');
  namesWhatItHolds(c, m, ep);
});

test('a signed deal taken while a member opens Q\'s deals for its share of a formed attempt: no share is kept of the deal it replaced', async () => {
  const { c, ep, X, dealerHex, idAt } = await dealt(3);
  const m = c.byRank[1];
  const d = c.dkgs[m];
  // attempt 0 formed without this member's SIGN (kanban #4106): Q of six names the dealer with the deal it served unsigned, five of Q signed
  const proposer = c.byRank[0];
  const qi = [0, 1, 2, 3, 4, 5].map((r) => c.byRank[r]);
  const named = new Set(qi.map((i) => toHex(c.nodes[i])));
  const qc = d.round.contributionsOf(ep).map((r) => decodeContribution(new Uint8Array(r.bytes))).filter((x) => named.has(toHex(x.from)));
  const sk = (i) => c.dkgs[i].round.identity.secret;
  const p = A.makeProposal({ epochId: ep, k: 0, proposer: c.nodes[proposer], q: qc.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: groupKeyOf(qc, curve).groupPublicKey, abandons: [] }, (g) => schnorr.sign(g, sk(proposer)));
  const signs = qi.filter((i) => i !== m).map((i) => A.makeSign({ epochId: ep, k: 0, signer: c.nodes[i], proposal: p.digest }, (g) => schnorr.sign(g, sk(i))));
  c.clock.now = c.D + 1000;
  armOpen();                                                 // the first deal of Q this member opens for its share waits
  const answering = d.answerProposal(ep, A.encodeBundle({ from: c.nodes[proposer], messages: [p, ...signs] }));
  await openGate.reached;
  const t = await d.take(X.bytes, { sig: X.sig });
  assert.ok(t.ok, t.why);                                    // no share yet, and nothing of this node names the dealer: X replaces
  openGate.release();
  await answering;
  assert.ok(!d.round.epoch(ep).share, 'no share is kept of attempt 0, whose Q names the deal replaced');
  assert.equal(idAt(m), X.id, 'the signed deal is held');
  assert.ok(schnorr.verify(fromHex(d.dealSigHex(ep, dealerHex)), dealDigest(ep, new Uint8Array(d.round.contributionsOf(ep)
    .find((r) => toHex(r.dealer) === dealerHex).bytes)), c.nodes[c.dealer]), 'with its signature');
});

// the proposer of attempt 0 runs at D + 1 s: its proposal (Q of the six signed dealers, the dealer left out) is pushed, and every push is
// held until the test lets them go refused - its run waits meanwhile
async function pushingProposer({ withX = true } = {}) {
  const t = await dealt(3);
  const { c, ep, dealerHex } = t;
  const m = c.byRank[0];
  let reached, release;
  const pushing = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  c.hold = (from, to, path, method) => (from === m && path === '/dkg-attempts' && method === 'POST' ? (reached(), gate) : null);
  c.clock.now = c.D + 1000;
  const running = c.dkgs[m].run(c.nodes, c.peersOf(m), c.optsOf);
  await pushing;
  const prop = c.dkgs[m].round.dkgAttempts(ep).find((r) => r.kind === 'proposal' && r.k === 0);
  assert.ok(prop && !A.decodeAttemptMessage(prop.text).q.some((h) => toHex(h.dealer) === dealerHex), 'the proposal pushed leaves the dealer out');
  // the dealer's signed deal X comes in one bundle only (a push of another member through answerProposal), while that run waits
  if (withX) await c.dkgs[m].answerProposal(ep, A.encodeBundle({ from: c.nodes[c.byRank[2]], messages: [], dealings: [t.X.bytes], dealSigs: [t.X.sig] }));
  return { ...t, m, d: c.dkgs[m], done: async () => { release('refuse'); await running; } };
}

test('a signed deal that comes in while an attempt run waits on its pushes is taken at once, and a later different signed deal is the proof', async () => {
  const { c, ep, X, Z, dealerHex, idAt, m, d, done } = await pushingProposer();
  assert.equal(idAt(m), X.id, 'the signed deal replaced the unsigned one while the run waited');
  await done();
  assert.ok(!d.round.epoch(ep).share, 'no share formed (every push was refused)');
  assert.equal(idAt(m), X.id, 'and is held after the run');
  namesWhatItHolds(c, m, ep);
  assert.ok(schnorr.verify(fromHex(d.dealSigHex(ep, dealerHex)), dealDigest(ep, new Uint8Array(c.dkgs[m].round.contributionsOf(ep)
    .find((r) => toHex(r.dealer) === dealerHex).bytes)), c.nodes[c.dealer]), 'with its signature');
  const z = await d.take(Z.bytes, { sig: Z.sig });
  assert.equal(z.ok, false, 'the second signed deal is not taken');
  assert.ok(d.dealerEquivocated(ep, dealerHex), 'the two signed deals are kept as the pair: the dealer is in no Q');
});

test('a second signed deal of the dealer while that run still waits: the pair is the proof at once, and the second is not taken', async () => {
  const { c, ep, X, Z, dealerHex, idAt, m, d, done } = await pushingProposer();
  const z = await d.take(Z.bytes, { sig: Z.sig });
  assert.equal(z.ok, false);
  assert.ok(d.dealerEquivocated(ep, dealerHex), 'the signed deal taken and this one are the pair: the dealer is in no Q');
  await done();
  assert.equal(idAt(m), X.id, 'the second signed deal replaced nothing');
  assert.ok(schnorr.verify(fromHex(d.dealSigHex(ep, dealerHex)), dealDigest(ep, new Uint8Array(d.round.contributionsOf(ep)
    .find((r) => toHex(r.dealer) === dealerHex).bytes)), c.nodes[c.dealer]), 'the signature kept signs the deal held');
  assert.ok(!d.round.epoch(ep).share);
  namesWhatItHolds(c, m, ep);
});

test('a second attempt run, started by a push while the proposer\'s run waits on its pushes, after the signed deal came in: no share is kept of the deal it replaces', async () => {
  const { c, ep, X, dealerHex, idAt, m, d, done } = await pushingProposer();
  // attempt 1 formed without this node's SIGN (kanban #4106): its Q of six names the dealer with its unsigned deal, five of Q signed it
  c.clock.now = c.D + WINDOW + 1000;
  const sk = (i) => c.dkgs[i].round.identity.secret;
  const proposer = c.byRank[1];
  const qi = [0, 1, 2, 3, 4, 5].map((r) => c.byRank[r]);
  const named = new Set(qi.map((i) => toHex(c.nodes[i])));
  const ys = c.dkgs[c.byRank[2]].round.contributionsOf(ep).map((r) => decodeContribution(new Uint8Array(r.bytes))).filter((x) => named.has(toHex(x.from)));
  const abandons = [4, 5, 6].map((r) => A.makeAbandon({ epochId: ep, k: 0, signer: c.nodes[c.byRank[r]] }, (g) => schnorr.sign(g, sk(c.byRank[r]))));
  const p = A.makeProposal({ epochId: ep, k: 1, proposer: c.nodes[proposer], q: ys.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: groupKeyOf(ys, curve).groupPublicKey, abandons: abandons.map((a) => ({ k: 0, signer: a.signer, sig: a.sig })) }, (g) => schnorr.sign(g, sk(proposer)));
  const signs = qi.filter((i) => i !== m).map((i) => A.makeSign({ epochId: ep, k: 1, signer: c.nodes[i], proposal: p.digest }, (g) => schnorr.sign(g, sk(i))));
  await d.answerProposal(ep, A.encodeBundle({ from: c.nodes[proposer], messages: [p, ...signs] }));
  assert.ok(!d.round.epoch(ep).share, 'no share is kept of the deal the signed deal replaces');
  await done();
  assert.equal(idAt(m), X.id, 'the signed deal is held once the first run ended');
  assert.ok(schnorr.verify(fromHex(d.dealSigHex(ep, dealerHex)), dealDigest(ep, new Uint8Array(d.round.contributionsOf(ep)
    .find((r) => toHex(r.dealer) === dealerHex).bytes)), c.nodes[c.dealer]), 'with its signature');
  namesWhatItHolds(c, m, ep);
});

test('a signed deal taken while a member asks its peers for the ABANDONs it needs before it signs: it signs no proposal naming the deal replaced', async () => {
  const { c, ep, X, dealerHex, idAt, m, d, done } = await pushingProposer({ withX: false });
  await done();                                              // m signed its attempt 0 (the dealer left out); no peer saw it
  // attempt 2, its window open: a proposal naming the whole committee, the dealer with its unsigned deal, with its proposer's SIGN
  c.clock.now = c.D + 2 * WINDOW + 1000;
  const sk = (i) => c.dkgs[i].round.identity.secret;
  const proposer = c.byRank[2];
  const ys = c.dkgs[c.byRank[1]].round.contributionsOf(ep).map((r) => decodeContribution(new Uint8Array(r.bytes)));
  const abandons = [4, 5, 6].map((r) => A.makeAbandon({ epochId: ep, k: 1, signer: c.nodes[c.byRank[r]] }, (g) => schnorr.sign(g, sk(c.byRank[r]))));
  const p = A.makeProposal({ epochId: ep, k: 2, proposer: c.nodes[proposer], q: ys.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: groupKeyOf(ys, curve).groupPublicKey, abandons: abandons.map((a) => ({ k: 1, signer: a.signer, sig: a.sig })) }, (g) => schnorr.sign(g, sk(proposer)));
  const ps = A.makeSign({ epochId: ep, k: 2, signer: c.nodes[proposer], proposal: p.digest }, (g) => schnorr.sign(g, sk(proposer)));
  // m lacks the ABANDON(0)s it needs before it signs past its attempt 0: it asks its peers, and the answers are held
  let reached, release;
  const asking = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  c.hold = (from, to, path, method) => (from === m && path === '/dkg-attempts' && method === 'GET' ? (reached(), gate) : null);
  const answering = d.answerProposal(ep, A.encodeBundle({ from: c.nodes[proposer], messages: [p, ps] }));
  await asking;
  const t = await d.take(X.bytes, { sig: X.sig });
  assert.ok(t.ok, t.why);                                    // nothing of this node names the dealer: X replaces
  release();
  await answering;
  assert.equal(idAt(m), X.id, 'the signed deal is held');
  assert.ok(!d.round.hasDkgAttempt(ep, 'sign', 2), 'attempt 2, whose Q names the deal replaced, is not signed');
  namesWhatItHolds(c, m, ep);
});

test('the replacement and its signature commit at synchronous = FULL (a write-ahead record, kanban #4948); the store stays NORMAL', async () => {
  const { c, ep, X, idAt } = await dealt(3);
  const m = c.byRank[1];
  const db = c.dkgs[m].round.db;
  const level = () => Number(Object.values(db.prepare('PRAGMA synchronous').get())[0]);
  const atCommit = [];
  const exec = db.exec.bind(db);
  db.exec = (sql) => { if (/^\s*COMMIT/i.test(sql)) atCommit.push(level()); return exec(sql); };
  const t = await c.dkgs[m].take(X.bytes, { sig: X.sig });
  db.exec = exec;
  assert.ok(t.ok, t.why);
  assert.equal(idAt(m), X.id, 'the signed deal replaced the unsigned one');
  assert.deepEqual(atCommit, [2], 'its one transaction committed at FULL');
  assert.equal(level(), 1, 'and NORMAL again after it');
});

test('a signed deal taken before a restart is held after it: the first attempt run after the restart keeps no share of the deal it replaced', async () => {
  const { c, ep, X, dealerHex, idAt } = await dealt(3);
  const m = c.byRank[1];
  const before = c.dkgs[m];
  const w = await before.take(X.bytes, { sig: X.sig });
  assert.ok(w.ok, w.why);
  // the restart: a fresh Dkg on the same store
  const d = new Dkg(before.round, { curve, random: rand, fetcher: before.fetcher, qualified: true, deadlineMs: DEADLINE, windowMs: WINDOW,
    lateMs: LATE, now: () => c.clock.now });
  c.dkgs[m] = d;
  // its first attempt run: a push of attempt 0, formed without this node's SIGN (kanban #4106), whose Q of six names the dealer with Y
  const proposer = c.byRank[0];
  const qi = [0, 1, 2, 3, 4, 5].map((r) => c.byRank[r]);
  const named = new Set(qi.map((i) => toHex(c.nodes[i])));
  const qc = c.dkgs[c.byRank[2]].round.contributionsOf(ep).map((r) => decodeContribution(new Uint8Array(r.bytes))).filter((x) => named.has(toHex(x.from)));
  const sk = (i) => c.dkgs[i].round.identity.secret;
  const p = A.makeProposal({ epochId: ep, k: 0, proposer: c.nodes[proposer], q: qc.map((x) => ({ dealer: x.from, id: contributionId(x) })),
    claimPk: groupKeyOf(qc, curve).groupPublicKey, abandons: [] }, (g) => schnorr.sign(g, sk(proposer)));
  const signs = qi.filter((i) => i !== m).map((i) => A.makeSign({ epochId: ep, k: 0, signer: c.nodes[i], proposal: p.digest }, (g) => schnorr.sign(g, sk(i))));
  c.clock.now = c.D + 1000;
  await d.answerProposal(ep, A.encodeBundle({ from: c.nodes[proposer], messages: [p, ...signs] }));
  assert.equal(idAt(m), X.id, 'the signed deal is still held after the restart');
  assert.ok(schnorr.verify(fromHex(d.dealSigHex(ep, dealerHex)), dealDigest(ep, new Uint8Array(d.round.contributionsOf(ep)
    .find((r) => toHex(r.dealer) === dealerHex).bytes)), c.nodes[c.dealer]), 'with its signature');
  assert.ok(!d.round.epoch(ep).share, 'no share is kept of the deal it replaced');
});
