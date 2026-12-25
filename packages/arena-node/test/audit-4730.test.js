// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// wf20 c0-outsider-play #4 (gap in #2796, whose fix caps the watchers PER ENTRY - 4 owner + 2 stranger sockets - and shares one picture set
// per viewer entry, but left out the per-round cap its own fix idea named): a stranger opens one /play socket per entry of a round and sends
// `watch <round> <entry>` on each - every entry id is public. Every batch any player of the round then lands runs showRound, which builds
// ghosts.setFor once per DISTINCT viewer entry, and each setFor walks ghosts.latest over EVERY entry of the round: entries x entries per push,
// on the thread that stores batches and marks, several times a second per driving player. Free entries (stake 0) are the attacker's own
// if the round has too few.
// Safe: one landed batch of a round watched by a stranger as every one of its entries makes each entry's picture once (counted, not timed: kanban #7568).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { WebSocket } from 'ws';
import { openStore } from '../src/store.js';
import { serve } from '../src/server.js';
import { Ghosts } from '../src/ghosts.js';
import { assumeAssigned } from './assignment.js';
import { testNow } from './test-clock.js';
import { CLOCK } from './block-clock.js';
import { COUNTER, COUNTER_HASH, COUNTER_GAME } from './cores/counter.js';
import { CONFIGS } from './cores/counter.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';
import { entryId } from '../../arena-protocol/src/contracts.js';
import { encodeInputBatch, batchId, signedBatchOf } from '../../arena-protocol/src/batch.js';
import { GENESIS } from '../../arena-protocol/src/transcript.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { toHex } from '../../arena-protocol/src/hash.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const BEACON = { hash: b32(0x9b), height: 900001, timeMs: 900n };
const beaconFor = (q) => ({ ...BEACON, timeMs: q && q.contract && typeof q.contract.committeeTimeMs === 'bigint' ? q.contract.committeeTimeMs + 400n : BEACON.timeMs });
const opts = { funded: () => true, randomnessFor: beaconFor, windowChain: CLOCK.chainView(), roundClock: testNow };
const N = Number(process.env.C0_ENTRIES || 200);
const [LOW] = CONFIGS;
void COUNTER; void COUNTER_HASH;

test('kanban #4730 (gap in #2796): a stranger watching every entry of a round makes each landed batch cost entries x entries on the seat\'s thread', { timeout: 280000 }, async (t) => {
  const a = await serve(openStore(':memory:'), { plugins: [COUNTER_GAME], port: 0, ...opts });
  const socks = [];
  try {
    const START = BigInt(Math.ceil(testNow() / 1000) * 1000 - 1000);
    const c = { networkId: b32(0x4e), configHash: LOW.hash, censusConfirmations: 6, gameVerifySlots: 1, settlementSlots: 1, gameId: COUNTER_GAME.gameId, simCoreHash: Buffer.from(COUNTER_HASH, 'hex'),
      startTimeMs: START, entryCloseMs: START + 45000n, objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT',
      federationId: TEST_FEDERATION_ID, stakeExpiryBlocks: 144, publicationRelays: ['wss://r.example'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients),
      censusHeight: 900000, censusRoot: b32(2), committeeTimeMs: START - 60000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 0n, bondMinSats: 50000n,
      blockTicks: LOW.config.ticks, startDeadlineTicks: 90, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20, timeFloor: 30, timeCeil: 150, minScore: 1,
      rankNumerator: 3, rankDenominator: 4, nodes: [a.round.pubkey] };
    const r = a.round;
    const rid = r.open(c);
    assumeAssigned(r, rid, c.nodes);
    const players = [];
    for (let n = 0; n < N; n++) {
      const key = ed25519.utils.randomSecretKey();
      const pk = new Uint8Array(32); new DataView(pk.buffer).setUint32(0, n + 1); pk[31] = 0x44;
      const e = { roundId: rid, playerPubkey: pk, sessionPubkey: ed25519.getPublicKey(key), stakeCommitment: b32(0x60), stakeMsat: 0n, feeMsat: entryFeeMsat(0n, 1000), donationMsat: 0n,
        joinTick: 0, worldSecret: new Uint8Array(32), vssSharesRef: new Uint8Array(32), stakePoint: new Uint8Array(33), feePreimage: new Uint8Array(32),
        stakeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, feeLockOutpoint: { txid: new Uint8Array(32), outIdx: 0n }, claimKeyAttestationRef: new Uint8Array(32) };
      r.enter(e);
      const p = { key, eid: entryId(e), prev: GENESIS, next: 0 };
      p.batch = (k) => { const b = { roundId: rid, entryId: p.eid, previousHash: p.prev, firstTick: p.next, ticks: Array.from({ length: k }, () => [65536, 0, 0, 0, 0]), liquidations: [], loads: [] };
        p.prev = batchId(b); p.next += k; return b; };
      const b = p.batch(10);
      r.batch(encodeInputBatch(b), ed25519.sign(batchId(b), key));
      players.push(p);
    }
    // the stranger: one socket per entry, each watching that entry (a stranger's slot: 1 of the 2 #2796 leaves per entry)
    const open = (eid) => new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${a.port}/play`);
      ws.on('open', () => ws.send(`watch ${toHex(rid)} ${toHex(eid)}`));
      ws.once('message', (d) => resolve({ ws, said: d.toString().slice(0, 60) }));
      ws.on('error', reject);
    });
    const said = [];
    for (const p of players) { const s = await open(p.eid); socks.push(s.ws); said.push(s.said); }
    const watchingN = said.filter((x) => x.startsWith('watching')).length;
    // one honest batch lands: count the pictures the push after it asks for (the coalesced picture push, one piece of work on the seat's thread)
    const latest = Ghosts.prototype.latest;
    let asked = 0;
    Ghosts.prototype.latest = function (...a) { asked++; return latest.apply(this, a); };
    t.after(() => { Ghosts.prototype.latest = latest; });
    const player = players[0];
    const own = new WebSocket(`ws://127.0.0.1:${a.port}/play`);
    await new Promise((ok, no) => { own.on('open', ok); own.on('error', no); });
    socks.push(own);
    const pushes = [];
    for (let i = 0; i < 3; i++) {
      const b = player.batch(1);
      const frame = await signedBatchOf(b, (id) => ed25519.sign(id, player.key));
      asked = 0;
      const answer = await new Promise((ok) => { own.once('message', (d) => ok(d.toString())); own.send(frame); });
      while (asked === 0) await new Promise((ok) => setTimeout(ok, 5));   // the push is one turn of the loop: begun is done (the test's own limit ends this)
      pushes.push({ answer, asked });
    }
    console.log('  FACTS c0-4:', JSON.stringify({ entries: N, strangerSockets: N, watching: watchingN, firstSaid: said[0], pushes }));
    assert.equal(watchingN, N, `setup: every stranger socket is taken as a watcher (${said.find((x) => !x.startsWith('watching'))})`);
    for (const x of pushes) {
      assert.ok(x.asked >= N, `the push asked for every entry's picture, and they are counted (${x.asked})`);
      assert.ok(x.asked <= 2 * N, `one landed batch in a round of ${N} entries, each watched by a stranger socket, asked for ${x.asked} pictures`);
    }
  } finally { for (const s of socks) { try { s.terminate(); } catch { /* gone */ } } await a.close(); }
});
