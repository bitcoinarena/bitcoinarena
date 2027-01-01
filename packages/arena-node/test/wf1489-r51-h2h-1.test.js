// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// wf1489 r51 h2h-1: THE MATCH RECORD OF A PROTOCOL-33 ROUND IS BUILT OVER THE SEAT'S OWN LOCAL SEATS, NOT THE CERTIFIED ONES.
// Role (a), a modified client (or any stranger with a stake). From 33 the seats of a paying head-to-head round are the game's `players` lowest
// entry ids of the CERTIFIED lock set (lock-set.js certifiedSeats, verify.js #headToHeadClose), but match.js matchOf still picks the round's two
// sides with round.js seatedEntriesOf - the lowest ids among the stakes THIS seat saw. A third entry C with a low id whose stake and fee lock
// are handed to 4 of 7 seats a moment before the close is not certified (4 views < 5) and is not played; at those 4 seats it still pushes the
// honest pair's higher entry out of matchOf's two sides. Those seats keep (INSERT OR IGNORE, for good) no match record for the round, or one of
// C against the lower honest entry, while the other 3 sign A against B - the score across rounds (served at /api/round-result) splits, and
// every later round of A and B starts again at 0:0 at those 4 seats.
// Safe behaviour: every seat that decided the round names the same two identities (A's and B's) in its match record.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, wait } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';
import { lockFieldsToJson, refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { DISJOINT_RULES_VERSION } from '../../arena-protocol/src/constants.js';
import { matchProofId } from '../../arena-protocol/src/match.js';
import { encodeLobbyName } from '../../arena-protocol/src/lobby-name.js';
import { roundEndMs } from '../../arena-protocol/src/first-mark.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: DISJOINT_RULES_VERSION };
let k = 0x58;
const player = () => ({ name: `p${k}`, key: b32(k++), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const salt = () => new Uint8Array(randomBytes(32));
const ident = () => { const secret = new Uint8Array(randomBytes(32)); return { secret, key: schnorr.getPublicKey(secret) }; };
const proof = (who, rid, eid) => ({ key: toHex(who.key), sig: toHex(schnorr.sign(matchProofId({ roundId: rid, entryId: eid, identityKey: who.key }), who.secret)) });
const lockSetAt = async (d, w) => (await fetch(`http://127.0.0.1:${d.port}/lock-set?round=${toHex(w.rid)}`)).json();

test('#1489 r51 h2h-1: every seat names the certified pair in a protocol-33 round\'s match record', { timeout: 150000 }, async () => {
  let facts = null;
  for (let attempt = 0; attempt < 4 && !facts; attempt++) {
    const w = await lockRound({ n: 7, serveOpts: { plugins: [NEXTBLOCK, RPS], closeAtEnd: { everyMs: 250 } }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 40000 });
    try {
      skipTo(Number(w.c.committeeTimeMs) + 20);
      const ALICE = ident(), BOB = ident();
      const sa = salt(), sb = salt();
      const a = await lockAndPlay(w, player(), { hidden: { move: 0, salt: sa }, noMarks: true });
      const cw = player();
      const c = await lockAndPlay(w, cw, { hidden: { move: 2, salt: salt() }, noMarks: true, only: [], below: a.eid });   // under A's: drawn by chance alone, one run in 80 had none in four rounds
      const b = await lockAndPlay(w, player(), { hidden: { move: 1, salt: sb }, noMarks: true });
      // A and B name their identities at the join (consented name records), as the page does
      for (const d of w.nodes) for (const [played, who] of [[a, ALICE], [b, BOB]]) {
        const row = d.round.entriesOf(w.rid).find((x) => toHex(x.entryId) === toHex(played.eid));
        if (!row) continue;
        const pk = row.entry.playerPubkey;
        d.round.putLobbyName({ roundId: w.rid, playerPubkey: pk, record: encodeLobbyName({ roundId: w.rid, playerPubkey: pk, identityPubkey: who.key, atMs: 1n }),
          signature: new Uint8Array(64), identitySig: new Uint8Array(64), atMs: 1n });
      }
      const close = Number(w.c.entryCloseMs);
      // 1.5 s before the close C hands its stake and fee lock to seats 0-3 only
      skipTo(close - 1500);
      await w.port.put(c.feeOutpoint, { paymentImage: { kind: 'hash', bytes: sha256(c.entry.feePreimage) }, amountMsat: c.entry.feeMsat, claimPk: w.claimPk,
        refundPk: refundKeyOf(cw.key), expiration: c.fields.expiration });
      for (const d of w.nodes.slice(0, 4)) {
        const base = `http://127.0.0.1:${d.port}`;
        await fetch(`${base}/lock?entry=${toHex(c.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(c.fields)) });
        await fetch(`${base}/fee-lock?entry=${toHex(c.eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson({ paymentImage: { kind: 'hash', bytes: sha256(c.entry.feePreimage) },
          amountMsat: c.entry.feeMsat, claimPk: w.claimPk, refundPk: refundKeyOf(cw.key), expiration: c.fields.expiration })) });
      }
      skipTo(close + 1);
      const hi = toHex(a.eid) > toHex(b.eid) ? toHex(a.eid) : toHex(b.eid);
      if (toHex(c.eid) > hi) { console.log('  (C\'s id above both honest ids - a client grinds it offline; next round)'); continue; }
      // the certificate: {A, B} - C was seen at 4 of 7 seats only
      const until = Date.now() + 12000;
      let sets = [];
      for (;;) { sets = await Promise.all(w.nodes.map((d) => lockSetAt(d, w))); if (sets.every((s) => s.certificate || s.void) || Date.now() > until) break; await wait(100); }
      const certified = sets.map((s) => (s.entries ? s.entries.map((e) => e.slice(0, 8)) : s.void ? 'VOID' : null));
      // A and B reveal at every seat (with their identities), again while a seat says "not certified yet"
      const revealAll = async (played, move, sl, who) => {
        for (const d of w.nodes) {
          for (let i = 0; i < 40; i++) {
            const r = await fetch(`http://127.0.0.1:${d.port}/reveal?entry=${toHex(played.eid)}`, { method: 'POST', body: JSON.stringify({ move, salt: toHex(sl), identity: proof(who, w.rid, played.eid) }) });
            const t = await r.text();
            if (r.status === 200 || r.status === 201) break;
            if (!/not certified yet/.test(t)) break;
            await wait(150);
          }
        }
      };
      await revealAll(a, 0, sa, ALICE);
      await revealAll(b, 1, sb, BOB);
      skipTo(Number(roundEndMs(w.c)) + 10000);
      // every seat decides the round; read each one's match record
      const matchOfSeat = async (d) => {
        for (let i = 0; i < 40; i++) {
          let j = null; try { j = await (await fetch(`http://127.0.0.1:${d.port}/api/round-result?round=${toHex(w.rid)}`)).json(); } catch { j = null; }
          const decided = j && Array.isArray(j.players) && j.players.some((p) => p && p.outcome && p.outcome !== 'VOID');
          if (j && j.match) return j.match;
          if (decided && i > 12) { seen.set(d.port, j.players.map((p) => `${String(p.entry).slice(0, 8)}:${p.outcome}`).join(' ')); return null; }
          await wait(250);
        }
        return null;
      };
      const seen = new Map();
      const matches = await Promise.all(w.nodes.map(matchOfSeat));
      const want = [toHex(ALICE.key), toHex(BOB.key)].sort().join();
      const named = matches.map((m) => (m ? [...m.identities].sort().join() === want ? 'A-B' : `other(${m.identities.map((x) => x.slice(0, 8)).join('-')})` : null));
      facts = { ids: { a: toHex(a.eid).slice(0, 8), b: toHex(b.eid).slice(0, 8), c: toHex(c.eid).slice(0, 8) }, certified, matchAtSeat: named, decidedWithoutMatch: w.nodes.map((d) => seen.get(d.port) || null) };
      console.log('  FACTS r51-h2h-1:', JSON.stringify(facts));
      assert.ok(sets.filter((s) => s.entries && s.entries.includes(toHex(a.eid)) && s.entries.includes(toHex(b.eid)) && !s.entries.includes(toHex(c.eid))).length >= 5,
        `precondition: the certified set is the honest pair only: ${JSON.stringify(facts)}`);
      const decidedSeats = named.filter((x) => x !== null || true);
      assert.ok(named.filter((x) => x === 'A-B').length >= 1, `precondition: some seat keeps the A-B match record: ${JSON.stringify(facts)}`);
      assert.deepEqual(named, decidedSeats.map(() => 'A-B'), `every seat's match record names the certified pair A and B: ${JSON.stringify(facts)}`);
    } finally { await w.close(); }
  }
  assert.ok(facts, 'no attempt gave C an id below an honest one');
});
