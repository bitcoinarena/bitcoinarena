// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #1489 r70-find-entry 1: A BYPASS OF #4079 - A STRANGER'S COPY OF THE ENTRY, TAKEN FIRST, STEERS THE PEER ASK TO THE WRONG ENTRY.
// #4079 has POST /refused-lock ask the round's peers (takeEntryParts) before keeping a head-to-head lock that an entry held here names.
// It picks that entry with round.firstEntryNamingLock(rid, kind, outpoint): the FIRST entry this seat took that names the outpoint, with
// no lock claim (#1897) and no check that it is the player's. An entry carries no signature, so a stranger who read B's entry at seat 0
// (GET /entry, public) posts a copy under a fresh session key to seat 1 before B's own entry reaches it (the relay's 0.7-1.2 s, or B's page
// not reaching seat 1 for a moment). The copy is first: its refund key (B's player key) and stake point (B's A0) fit the lock, the peers
// are asked for the COPY's parts (seat 0 holds none), nothing is pulled, and B's lock - verified at seat 0 before the close - is kept as
// refused at seat 1 after the grace. returnedHere (#1639) then refuses it at seat 1's close repair, and the 2-of-2 round never settles:
// exactly the #4079 split, back with one free lockless entry.
// Safe: the honest B's lock is never kept as refused at seat 1 and the round settles (ACCEPTED).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay, closeRound, untilSettled } from './lock-round-fixture.js';
import { b32 } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { lockFieldsToJson } from '../src/stake-lock-signer-node.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const KEY_LEAD_MS = 35000;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE };
const SLACK_MS = 25000;
const ROCK = 0, PAPER = 1;
const mk = (n) => ({ name: `p${n}`, key: b32(0x70 + n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));
const reveal = async (w, played, move, s, seats = w.nodes) => Promise.all(seats.map(async (d) => {
  const r = await fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(played.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(s) }) });
  return r.status;
}));
const signedBy = (w, d, eid) => d.round.results(w.rid, eid).filter((r) => toHex(r.nodePubkey) === toHex(d.round.pubkey))
  .map((r) => { const p = decodePlayerResult(splitSignedResult(r.bytes).body); return `${p.outcome} ${p.score}`; });

async function run(withCopy) {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + SLACK_MS + KEY_LEAD_MS });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const sa = salt(), sb = salt();
    const a = await lockAndPlay(w, mk(1), { hidden: { move: ROCK, salt: sa }, noMarks: true });
    // B reaches seat 0 only for now (handout, entry, claim, locks)
    const b = await lockAndPlay(w, mk(2), { hidden: { move: PAPER, salt: sb }, noMarks: true, unreached: [1] });
    assert.ok(w.nodes[0].round.stakeSeen(b.eid), 'precondition: seat 0 counted B\'s stake before the close');
    const s1 = `http://127.0.0.1:${w.nodes[1].port}`;
    // THE STRANGER: B's handout and entry are public at seat 0; it hands the handout on and a copy of the entry under its own session key
    const hb = await fetch(`http://127.0.0.1:${w.nodes[0].port}/handout?id=${toHex(b.entry.vssSharesRef)}`);
    const handoutBytes = new Uint8Array(await hb.arrayBuffer());
    const h1 = await fetch(`${s1}/handout`, { method: 'POST', body: handoutBytes });
    const copy = { ...b.entry, sessionPubkey: ed25519.getPublicKey(ed25519.utils.randomSecretKey()) };
    let copyAnswer = null;
    if (withCopy) { const cp = await fetch(`${s1}/entry`, { method: 'POST', body: encodeEntryContract(copy) }); copyAnswer = [cp.status]; }
    // B's own entry reaches seat 1 a moment later (the relay, or the page's re-post), with its claim - its locks do not (seat 0 holds them)
    const own = await fetch(`${s1}/entry`, { method: 'POST', body: encodeEntryContract(b.entry) });
    const ownAnswer = [own.status];
    skipTo(Number(w.c.entryCloseMs) + 500);
    await reveal(w, a, ROCK, sa);
    await reveal(w, b, PAPER, sb);
    skipTo(Number(w.c.entryCloseMs) + 120000 + 500);
    const ret = await fetch(`${s1}/refused-lock?round=${toHex(w.rid)}`,
      { method: 'POST', body: JSON.stringify({ outpoint: `${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`, fields: lockFieldsToJson(b.fields) }) });
    const retText = (await ret.text()).slice(0, 200);
    await closeRound(w);
    const settled = await untilSettled(w, 20000);
    const got = w.nodes.map((d) => ({ a: signedBy(w, d, a.eid), b: signedBy(w, d, b.eid), bStaked: !!d.round.stakeLock(b.eid),
      bKeptAsRefused: !!(d.round.refusedLockAt && d.round.refusedLockAt(`${toHex(b.outpoint.txid)}:${b.outpoint.outIdx}`)) }));
    console.log('  FACTS (r70-entry-1):', JSON.stringify({ handout: h1.status, copy: copyAnswer, copyId: toHex(entryId(copy)).slice(0, 16), own: ownAnswer,
      refusedLock: [ret.status, retText], got, state: settled && settled.state }));
    assert.notEqual(ret.status, 201, `seat 1 kept B's lock - verified at seat 0 before the close - for its return: ${ret.status} ${retText}`);
    assert.equal(settled && settled.state, 'ACCEPTED', `the round never settled - the honest winner B is not paid: ${JSON.stringify({ got, settled })}`);
  } finally { await w.close(); }
}

test('#1489 r70-entry-1 control: B\'s entry reaching seat 1 late, no copy - the #4079 guard pulls the lock', { timeout: 110000 }, () => run(false));
test('#1489 r70-entry-1: a stranger\'s copy of B\'s entry, taken first at seat 1, has /refused-lock keep B\'s lock as refused (bypass of #4079)', { timeout: 110000 }, () => run(true));
