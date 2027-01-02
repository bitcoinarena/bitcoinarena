// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EACH RUN IS POSTED AS SOON AS IT IS AGREED (kanban #7802): a posting counts only when a seat held it by the round's end + 120 s, so one run that
// takes long to replay, or that cannot be signed yet, holds back no other. Seven real daemons, three players, the real close of one seat.
// The committee and the played run are those of wf1489-n90-crypto-settle-1.test.js, with three players.
import { fromHex } from '../../arena-protocol/src/hash.js';
import { lockPort, lockedEntry, bondedChainSlot, bondedChainFor } from './lock-fixture.js';
import { CLOCK } from './block-clock.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TRUCK_CORE_HASH, TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS as RUN_TICKS } from '../../nextblock/src/rules/gate.js';
import { PLANTED_FIRST_MARK_DEADLINE } from './planted-marks.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId as idOfDonationSet } from '../../arena-protocol/src/donation.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { schnorr } from '@noble/curves/secp256k1.js';
import { ed25519 } from '@noble/curves/ed25519.js';

import { openStore } from '../src/store.js';
import { postAsAgreed } from '../src/post-as-agreed.js';
import { serve } from '../src/server.js';
import { feldmanGroup } from '../src/curve.js';
import { assumeAssigned, assumeStakeSeen } from './assignment.js';
import { dealHandout, encodeHandout } from '../../arena-protocol/src/handout.js';
import {
  encodeRoundContract, roundId, encodeEntryContract, entryId,
} from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, signedBatchOf, batchId } from '../../arena-protocol/src/batch.js';
import {
  encodeCheckpoint, checkpointId, joinSigned, NO_PREVIOUS,
} from '../../arena-protocol/src/checkpoint.js';
import {
  encodeCheckpointReceipt, receiptId, joinSignedReceipt, SIGNED_RECEIPT_BYTES,
} from '../../arena-protocol/src/receipt.js';
import {
  splitSignedResult, decodePlayerResult, encodePlayerResult, joinSignedResult, resultId,
} from '../../arena-protocol/src/result.js';
import { init, step } from '../../nextblock/src/sim.js';
import { hash as stateHash } from '../../nextblock/src/state.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js';
import { windowsOf } from '../../arena-protocol/src/window.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { HOSTED } from './plugins/hosted.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
const b32 = (n) => new Uint8Array(32).fill(n);
const rand = (n) => new Uint8Array(randomBytes(n));

const TICKS = 1000;
const wordsAt = (t) => [45875, ((t * 977) % 30000) - 15000, (t % 700) < 40 ? 65536 : 0, 0, 0];
const coefficients = [1n, 2n, 3n, 4n].map((n) => n * 0x1234567890abcdefn + 7n);

let committeePort = null;
let committeeRelays = [];
let committeeSlot = null;
const contractFor = (nodes) => {
  const c = drafted(nodes);
  return committeeSlot ? { ...c, censusRoot: bondedChainFor(c.nodes, c, committeeSlot,
    { endpoints: committeeRelays.map((u) => u.replace('http://', 'ws://')) }).censusRoot } : c;
};
const drafted = (nodes) => ({
  startDeadlineTicks: PLANTED_FIRST_MARK_DEADLINE, networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1,
  gameVerifySlots: 7, settlementSlots: 7, gameId: NEXTBLOCK_GAME_ID, simCoreHash: TRUCK_CORE_HASH, startTimeMs: 60500n,
  // A WINDOW OF 1ms, NOT 0. This fixture named a zero objection window so finality was instant and the suite
  // did not have to wait; a zero window is now refused, because it erases §13A's replay veto (contracts.js).
  // The spec sets NO FLOOR - "reference: 10 minutes, contract-defined" - so the smallest legal window is 1ms,
  // which has passed by the time these tests ask. Nothing asserted here is about the window's length.
  entryCloseMs: 2000n, objectionWindowMs: 600000n, custody: 'FEDERATION',
  slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: committeeRelays, donationSetId: idOfDonationSet(TEST_DONATION_SET_REGTEST.recipients),
  censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: 500n,
  randomnessRule: 'bitcoin-block-hash', stakeMsat: 100000n, bondMinSats: 50000n,
  blockTicks: RUN_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4,
  nodes,
});


/** Seven daemons, and the round they all hold. */
async function committee(n = 7) {
  const nodes = [];
  // THE COMMITTEE REACHES ONE FEDERATION (RULED 2026-09-25: a paying round opens only on a signer node that reaches one):
  // the lock fixture's port, shared, and an entry's stake and fee are locked in it (playedRound).
  committeeSlot = bondedChainSlot(lockPort());
  committeePort = committeeSlot.port;
  for (let i = 0; i < n; i++)
    nodes.push(await serve(openStore(':memory:'), { plugins: HOSTED, 
      port: 0, funded: () => true, stakeLocks: committeePort, chainFor: committeeSlot.chainFor,
      randomnessFor: committeeSlot.randomnessFor,
    }));
  // THE CHAIN §13A'S WINDOWS ARE READ FROM (RULED 2026-09-24): the block clock every fixture daemon reads.
  for (const d of nodes) d.round.chainView = CLOCK.chainView();
  committeeRelays = nodes.map((d) => `http://127.0.0.1:${d.port}`);
  return nodes;
}

/** One player of the round: its key, its session and its dealt stake, the same on every daemon. */
async function player(nodes, rid, p) {
  const e = rand(32), preimage = rand(32);
  const dealt = await dealHandout({
    preimage, signerNodes: nodes.map((n) => n.round.pubkey), roundId: rid,
    playerPubkey: b32(p), ephemeralSecret: e, ephemeralPubkey: schnorr.getPublicKey(e),
    coefficients, curve: feldmanGroup,
  });
  assert.equal(dealt.ok, true, dealt.why);
  return { p, session: ed25519.utils.randomSecretKey(), stakeCommitment: sha256(preimage), ref: dealt.id,
    stakePoint: dealt.handout.commitments[0], body: encodeHandout(dealt.handout), locked: null };
}

/** One player joins, plays and marks on one daemon; the socket that may say `close`. */
async function playOn(node, c, who, signerNodes, ticks = TICKS) {
  const rid = roundId(c);
  const { session } = who;
  const entry = {
    roundId: rid, playerPubkey: b32(who.p), sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: who.stakeCommitment, stakeMsat: 100000n, feeMsat: entryFeeMsat(100000n),
    donationMsat: 0n, joinTick: 0, worldSecret: b32(0x16), vssSharesRef: who.ref, stakePoint: who.stakePoint, feePreimage: new Uint8Array(32), stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32),
  };
  if (!who.locked) {
    await lockedEntry(committeePort, entry, b32(who.p));
    who.locked = { feePreimage: entry.feePreimage, stakeLockOutpoint: entry.stakeLockOutpoint, feeLockOutpoint: entry.feeLockOutpoint };
  } else Object.assign(entry, who.locked);
  const eid = entryId(entry);
  const joined = await fetch(`http://127.0.0.1:${node.port}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
  assert.equal(joined.status, 201, await joined.text());
  assumeStakeSeen(node.round, entry);

  const { WebSocket } = await import('ws');
  const ws = new WebSocket(`ws://127.0.0.1:${node.port}/play`);
  const said = [];
  ws.on('message', (d, bin) => said.push(bin ? new Uint8Array(d) : d.toString()));
  await new Promise((r) => ws.once('open', r));
  const say = (m) => new Promise((resolve, reject) => {
    const at = said.length; let waited = 0;
    ws.send(m);
    const t = setInterval(() => {
      if (said.length > at) { clearInterval(t); return resolve(said[at]); }
      if ((waited += 2) > 20000) { clearInterval(t); reject(new Error('no answer')); }
    }, 2);
  });

  const rows = [];
  for (let t = 0; t < ticks; t++) rows.push(wordsAt(t));
  const input = { roundId: rid, entryId: eid, previousHash: GENESIS, firstTick: 0, ticks: rows, liquidations: [] };
  assert.equal(await say(signedBatchOf(input, (id) => ed25519.sign(id, session))), String(ticks));
  const st = init(seedWordForEntry(entry, committeeSlot.randomnessFor({ contract: c }).hash));
  for (let t = 0; t < ticks; t++) step(st, ...wordsAt(t));
  const mark = {
    roundId: rid, entryId: eid, tick: ticks,
    stateHash: Uint8Array.from(stateHash(st).match(/../g).map((x) => parseInt(x, 16))),
    inputChainHash: batchId(input), previousHash: NO_PREVIOUS,
    sessionPubkey: ed25519.getPublicKey(session),
  };
  const mid = checkpointId(mark);
  assert.equal((await say(joinSigned(encodeCheckpoint(mark), ed25519.sign(mid, session)))).length, SIGNED_RECEIPT_BYTES);
  for (const signerNode of signerNodes.slice(0, 5)) {
    if (toHex(signerNode.round.pubkey) === toHex(node.round.pubkey)) continue;
    const receipt = { checkpointId: mid, receivedAtMs: 1234n, nodePubkey: signerNode.round.pubkey };
    assert.equal(await say(joinSignedReceipt(encodeCheckpointReceipt(receipt), schnorr.sign(receiptId(receipt), signerNode.round.identity.secret))), 'held');
  }
  return { eid, ws, say };
}

/** Seven daemons that hold one round with three players (`ids`). `join(node)` plays all of them there; `close()` then closes that daemon's round. */
async function table(ids = [5, 6, 7], ticks) {
  const nodes = await committee(7);
  const c = contractFor(nodes.map((n) => n.round.pubkey));
  const rid = roundId(c);
  const players = [];
  for (const p of ids) players.push(await player(nodes, rid, p));
  const join = async (node) => {
    await fetch(`http://127.0.0.1:${node.port}/round`, { method: 'POST', body: encodeRoundContract(c) });
    for (const who of players) {
      const posted = await fetch(`http://127.0.0.1:${node.port}/handout`, { method: 'POST', body: who.body });
      assert.equal(posted.status, 201, await posted.text());
    }
    assumeAssigned(node.round, rid, c.nodes);
    const seats = [];
    for (const who of players) seats.push(await playOn(node, c, who, nodes, ticks));
    return {
      eids: seats.map((s) => s.eid),
      close: async () => {
        assert.equal(await seats[0].say(`close ${toHex(rid)}`), 'closed');
        for (const s of seats) s.ws.close();
      },
    };
  };
  return { nodes, c, rid, join };
}

/** The peers replay all three runs. Their clocks are today's, long past this round's deadline. */
async function peersReplay({ nodes, join }) {
  for (const node of nodes.slice(1)) {
    const at = await join(node);
    await at.close();
    await until(() => !!node.verifier.settling, 'a peer began its close');
    await node.verifier.settling;
    await node.stakes();
  }
}

/**
 * THE SEAT UNDER TEST STANDS INSIDE ITS ROUND'S WINDOW, one second past the end: this round ended in 1970, and past end + 120 s nothing is posted early.
 * Its chain stays the real one, as a live seat's does: the block clock reads the chain as of the round's own clock, which has no block in 1970, and a
 * seat that holds no block signs no posting (verify.js #publish).
 */
const inWindow = (node, c) => { const at = Number(windowsOf(c).openMs) + 1000; node.round.now = () => at; node.round.chainView = () => CLOCK.view(); };

// on a starved runner the replays of a table's seven seats took over two minutes (kanban #3919)
const SLOW = { timeout: 400000 };
async function until(pred, what, ms = 150000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) assert.fail(`not within ${ms / 1000} s: ${what}`);
    await new Promise((go) => setTimeout(go, 50));
  }
}
const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { wait, open }; };
const holds = (node, rid, eid, who = node) => node.round.postings(rid, eid).some((p) => toHex(p.signerNodePubkey) === toHex(who.round.pubkey));

/** The seat's replay of one entry waits on the test. */
function holdReplay(node, eid) {
  const g = gate();
  const held = { open: g.open, ran: false, done: false };
  const submit = node.verifier.pool.submit.bind(node.verifier.pool);
  node.verifier.pool.submit = (job) => (job.key.endsWith(toHex(eid))
    ? (held.ran = true, g.wait.then(() => { held.done = true; return submit(job); }))
    : submit(job));
  return held;
}

const shut = async (nodes) => { for (const n of nodes) await n.close(); };

test('a run is posted while another one still replays', SLOW, async () => {
  const t = await table();
  const { nodes, c, rid } = t;
  let held = null;
  try {
    await peersReplay(t);
    const seat = nodes[0], at = await t.join(seat);
    const [e1, e2, e3] = at.eids;
    held = holdReplay(seat, e3);
    inWindow(seat, c);
    await at.close();
    await until(() => holds(seat, rid, e1) && holds(seat, rid, e2), 'runs 1 and 2 are posted by this seat while run 3 replays');
    // nothing is settled yet: the money follows the whole of settleRound, which still waits for run 3
    let settled = false;
    seat.verifier.settling.then(() => { settled = true; });
    await new Promise((go) => setImmediate(go));
    assert.equal(settled, false);
    assert.equal(held.ran, true, 'the replay of run 3 was held');
    assert.equal(held.done, false);
    assert.equal(holds(seat, rid, e3), false);
    held.open();
    await until(() => holds(seat, rid, e3), 'run 3 is posted once it has replayed');
    const out = await seat.verifier.settling;
    assert.deepEqual(out.gathered.map((g) => toHex(g.entryId)).sort(), [e1, e2, e3].map(toHex).sort());
    assert.ok(out.gathered.every((g) => g.ok && g.final), 'the close still answers every run agreed');
    await seat.stakes();
  } finally { held?.open(); await shut(nodes); }
});

test("peers' postings are taken while another one still replays", SLOW, async () => {
  const t = await table();
  const { nodes, c, rid } = t;
  let held = null;
  try {
    await peersReplay(t);
    const seat = nodes[0], at = await t.join(seat);
    const [e1, e2, e3] = at.eids;
    for (const node of nodes.slice(1)) for (const eid of [e1, e2]) {
      await node.verifier.gather(rid, eid);
      await node.verifier.publish(rid, eid);
      assert.ok(holds(node, rid, eid), 'the peer has posted');
    }
    held = holdReplay(seat, e3);
    inWindow(seat, c);
    await at.close();
    const byPeers = (eid) => nodes.slice(1).filter((n) => holds(seat, rid, eid, n)).length;
    await until(() => byPeers(e1) >= 5 && byPeers(e2) >= 5, "this seat holds a threshold of the peers' postings of runs 1 and 2 while run 3 replays");
    assert.equal(held.ran, true, 'the replay of run 3 was held');
    assert.equal(held.done, false);
    held.open();
    await seat.verifier.settling;
    await seat.stakes();
  } finally { held?.open(); await shut(nodes); }
});

test('an unsigned run in the watch holds no other', SLOW, async () => {
  const t = await table();
  const { nodes, c, rid } = t;
  const g = gate();
  try {
    const seat = nodes[0], at = await t.join(seat);
    const [e1, e2, e3] = at.eids;
    // RUN 3 CANNOT BE SIGNED AT THE CLOSE, and the watch's retry of it takes long
    const onRoundClosed = seat.verifier.onRoundClosed.bind(seat.verifier);
    seat.verifier.onRoundClosed = (r) => {
      return onRoundClosed(r).map((p, i) => (i === 2 ? p.then(() => ({ entryId: e3, stored: false, why: 'a peer is down' })) : p));
    };
    const hasResult = seat.round.hasResult.bind(seat.round);
    seat.round.hasResult = (r, eid, who) => (toHex(eid) === toHex(e3) ? false : hasResult(r, eid, who));
    let retries = 0, asked = 0;
    const gather = seat.verifier.gather.bind(seat.verifier);
    seat.verifier.gather = (r, eid) => { asked++; return gather(r, eid); };
    seat.verifier.retryClose = () => { retries++; return g.wait.then(() => ({ entryId: e3, stored: false, why: 'a peer is down' })); };
    inWindow(seat, c);
    await at.close();
    await until(() => !!seat.verifier.settling, 'the close began');
    await seat.verifier.settling;
    await seat.stakes();
    await until(() => retries === 1, "the watch is in run 3's retry");
    await until(() => asked >= 3, 'agreement was asked for');
    const refused = await seat.verifier.publish(rid, e1);
    assert.equal(refused.ok, false);
    assert.equal(refused.entryId, undefined, 'publish refuses before it does anything: what the loop reads as not agreed yet');
    assert.equal(holds(seat, rid, e1), false, 'no quorum at the close: nothing posted yet');
    await peersReplay(t);
    await until(() => holds(seat, rid, e1) && holds(seat, rid, e2), "runs 1 and 2 are posted while run 3's retry is out");
    assert.equal(retries, 1, 'the watch never got past run 3');
  } finally { g.open(); await shut(nodes); }
});

test('two calls to publish one run at once are one posting: one PUT per relay', SLOW, async () => {
  const t = await table();
  const { nodes, c, rid } = t;
  const real = globalThis.fetch;
  try {
    await peersReplay(t);
    const peer = nodes[1], [first] = peer.round.entriesOf(rid);
    await peer.verifier.gather(rid, first.entryId);
    await peer.verifier.publish(rid, first.entryId);
    peer.round.db.prepare('DELETE FROM postings WHERE round_id = ? AND entry_id = ?').run(rid, first.entryId);
    const puts = [];
    globalThis.fetch = (url, how) => { if (how && how.method === 'PUT') puts.push(String(url)); return real(url, how); };
    const a = peer.verifier.publish(rid, first.entryId), b = peer.verifier.publish(rid, first.entryId);
    assert.equal(a, b, 'the second caller gets the running call');
    await a;
    assert.ok(puts.length > 0, 'the run was put to the relays');
    assert.equal(new Set(puts).size, puts.length, 'no relay was put the same run twice');
    assert.notEqual(peer.verifier.publish(rid, first.entryId), a, 'a later call runs anew');
  } finally { globalThis.fetch = real; await shut(nodes); }
});

/** A peer that takes the connection and says nothing until `target` is set, and then answers what that node answers. */
async function hanging() {
  const peer = { asked: [], target: null };
  const server = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    peer.asked.push(path);
    if (!peer.target) return;
    if (path === peer.cutOnce) { peer.cutOnce = null; req.socket.destroy(); return; }
    const got = await fetch(peer.target + req.url);
    res.writeHead(got.status);
    res.end(Buffer.from(await got.arrayBuffer()));
  });
  await new Promise((go) => server.listen(0, '127.0.0.1', go));
  peer.url = `http://127.0.0.1:${server.address().port}`;
  peer.close = () => { server.closeAllConnections(); server.close(); };
  return peer;
}

test('one silent node costs one pass one wait, not two for every run; it is asked again in the next pass', { timeout: 240_000 }, async () => {   // it counts asks, not time: with twelve runs a slow machine needed over 120 s (kanban #7793)
  // nine short runs, one more than the eight asks allowed below; what is counted here does not depend on their length
  const t = await table([5, 6, 7, 8, 9, 10, 11, 12, 13], 100);
  const { nodes, c, rid } = t;
  const silent = await hanging(), back = await hanging(), cut = await hanging();
  try {
    // five peers replay, agree and post
    await peersReplay({ nodes: nodes.slice(0, 6), join: t.join });
    const seat = nodes[0], at = await t.join(seat);
    for (const node of nodes.slice(1, 6)) for (const eid of at.eids) {
      await node.verifier.gather(rid, eid);
      await node.verifier.publish(rid, eid);
      assert.ok(holds(node, rid, eid), 'the peer has posted');
    }
    // the seat closes inside the window, so no run is VOID; the daemon's own loop ends once it holds every peer's posting
    inWindow(seat, c);
    await at.close();
    await until(() => !!seat.verifier.settling, 'the close began');
    await seat.verifier.settling;
    await seat.stakes();
    await until(() => at.eids.every((eid) => nodes.slice(0, 6).every((n) => holds(seat, rid, eid, n))), "the daemon's own loop is done");
    // THE SEAT HOLDS ITS OWN RESULTS ONLY, as at the close of a live round: each run is asked for, then posted
    const fresh = () => {
      seat.round.db.prepare('DELETE FROM postings WHERE round_id = ?').run(rid);
      seat.round.db.prepare('DELETE FROM results WHERE round_id = ? AND node_pubkey <> ?').run(rid, seat.round.pubkey);
    };
    // the daemon's own loop may have one more pass to go: it would ask for the results that are counted here (kanban #8397). To it, all is posted
    const [publish, gather] = ['publish', 'gather'].map((k) => seat.verifier[k].bind(seat.verifier));
    seat.verifier.publish = async (r, entryId) => ({ ok: true, entryId });
    seat.verifier.gather = async (r, entryId) => ({ ok: false, entryId });
    const onePost = async (peers, onPass = () => {}) => {
      seat.verifier.peers = peers;
      const w = { passes: 0, published: 0, gathered: 0 };
      const round = {
        pubkey: seat.round.pubkey, now: () => seat.round.now(), get: (r) => seat.round.get(r),
        entriesOf: (r) => { onPass(++w.passes); return seat.round.entriesOf(r); },
        hasResult: (...a) => seat.round.hasResult(...a), noQuorum: (e) => seat.round.noQuorum(e), entryVoid: (e) => seat.round.entryVoid(e),
      };
      const verifier = {
        publish: (...a) => { w.published++; return publish(...a); },
        gather: (...a) => { w.gathered++; return gather(...a); },
      };
      await postAsAgreed({ round, verifier, stopped: () => w.passes > 3, everyMs: 50 })(rid);
      return w;
    };
    const url = (n) => `http://127.0.0.1:${n.port}`;

    fresh();
    const first = await onePost([silent.url, ...nodes.slice(1, 5).map(url)]);
    assert.deepEqual([first.passes, first.gathered, first.published], [1, 9, 18], 'every run asked for and posted in the first pass');
    assert.equal(at.eids.filter((eid) => holds(seat, rid, eid)).length, 9);
    const asked = silent.asked.filter((u) => u === '/results' || u === '/postings').length;
    assert.ok(asked >= 1 && asked <= 8, `the silent node was asked ${asked} times in one pass`);

    // IT ANSWERS AGAIN: the only peer here, so nothing is agreed without it (another one would hand over every seat's result)
    fresh();
    let before = 0;
    const next = await onePost([back.url], (pass) => {
      if (pass === 2) { before = back.asked.length; back.target = url(nodes[4]); }
    });
    assert.ok(before >= 1 && before <= 8, `asked ${before} times while it said nothing`);
    assert.equal(next.passes, 2);
    assert.equal(back.asked.slice(before).filter((u) => u === '/postings').length, 9, 'asked again in the next pass, for every run');
    assert.equal(at.eids.filter((eid) => holds(seat, rid, eid, nodes[4])).length, 9, 'its posting of every run is taken');

    // ONE CONNECTION CUT costs no wait and holds back that one run, not every run behind it
    fresh();
    cut.target = url(nodes[4]); cut.cutOnce = '/results';
    let posted = -1;
    const third = await onePost([cut.url], (pass) => { if (pass === 2) posted = at.eids.filter((eid) => holds(seat, rid, eid)).length; });
    assert.equal(cut.cutOnce, null, 'the connection was cut');
    assert.deepEqual([posted, third.passes], [8, 2], 'the other eight are posted in the same pass, the one in the next');
  } finally { silent.close(); back.close(); cut.close(); await shut(nodes); }
});

/** The loop alone, on a round store and a verifier that only record what is asked of them. */
function bare({ entries = 3, atOnce = 4, skip, now } = {}) {
  const c = drafted([1, 2, 3, 4, 5, 6, 7].map((n) => schnorr.getPublicKey(b32(n))));
  const ids = Array.from({ length: entries }, (_, i) => b32(0x40 + i));
  const at = Number(windowsOf(c).openMs) + 1000;
  const w = { ids, reads: 0, published: [], gathered: [], stopped: false, noQuorum: new Set(), void: new Set(), unsigned: new Set(), agreed: new Set(ids.map(toHex)), posts: async () => ({ ok: true }) };
  const read = (x) => { w.reads++; return x; };
  w.round = {
    pubkey: b32(9), now: now ?? (() => at),
    get: () => read({ contract: encodeRoundContract(c) }),
    entriesOf: () => read(ids.map((entryId) => ({ entryId }))),
    hasResult: (r, eid) => read(!w.unsigned.has(toHex(eid))),
    noQuorum: (eid) => read(w.noQuorum.has(toHex(eid)) ? {} : null),
    entryVoid: (eid) => read(w.void.has(toHex(eid)) ? {} : null),
  };
  w.verifier = {
    publish: async (r, eid) => {
      w.published.push(toHex(eid));
      return w.agreed.has(toHex(eid)) ? { entryId: eid, ...(await w.posts(eid)) } : { ok: false, why: 'no run of that entry is agreed yet' };
    },
    gather: async (r, eid) => { w.gathered.push(toHex(eid)); return { entryId: eid, ok: true, final: false }; },
  };
  w.start = postAsAgreed({ round: w.round, verifier: w.verifier, stopped: () => w.stopped, skip, everyMs: 5, atOnce });
  return w;
}
const rid0 = b32(1);

test('the loop: what is decided is never posted, an unagreed run is asked for and posted once agreed, one that fails holds no other', async () => {
  const w = bare({ entries: 6 });
  const [ok, noQuorum, voided, waiting, unsigned, broken] = w.ids.map(toHex);
  w.noQuorum.add(noQuorum); w.void.add(voided); w.unsigned.add(unsigned); w.agreed.delete(waiting);
  let fails = 2;
  w.posts = async (eid) => { if (toHex(eid) === broken && fails-- > 0) throw new Error('planted'); return { ok: true }; };
  const loop = w.start(rid0);
  assert.equal(w.start(rid0), loop, 'a second start is the running loop');
  await until(() => w.gathered.length >= 2 && w.published.includes(ok) && w.published.filter((x) => x === broken).length === 3, 'passes went on');
  assert.equal(w.published.filter((x) => x === ok).length, 1, 'a posted run is left alone');
  assert.ok(![noQuorum, voided, unsigned].some((x) => w.published.includes(x) || w.gathered.includes(x)));
  w.agreed.add(waiting); w.unsigned.delete(unsigned);
  await loop;
  assert.ok(w.published.includes(waiting) && w.published.includes(unsigned));
});

test('the loop: at most four at once, nothing after the deadline, nothing for a round with no runs, no store read after the daemon stopped', async () => {
  const many = bare({ entries: 9 });
  let open = 0, most = 0;
  many.posts = async () => { most = Math.max(most, ++open); await new Promise((go) => setTimeout(go, 20)); open--; return { ok: true }; };
  await many.start(rid0);
  assert.equal(many.published.length, 9);
  assert.equal(most, 4);

  const late = bare({ now: () => Date.now() });
  await late.start(rid0);
  assert.equal(late.published.length, 0);
  assert.equal(late.reads, 1, 'the contract only');

  const none = bare({ skip: () => true });
  await none.start(rid0);
  assert.equal(none.published.length, 0);
  assert.equal(none.reads, 1);

  const gone = bare({ entries: 9 });
  const g = gate();
  gone.posts = () => g.wait.then(() => ({ ok: false }));
  const loop = gone.start(rid0);
  await until(() => gone.published.length === 4, 'four are out');
  gone.stopped = true;
  const reads = gone.reads;
  g.open();
  await loop;
  assert.equal(gone.reads, reads);
  assert.equal(gone.published.length, 4);
});
