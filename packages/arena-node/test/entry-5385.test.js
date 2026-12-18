// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #5385 (#1489 r40 entry-1: fix does not hold: #4298's seat-wide probe budget starves #2174's honest held-aside entry - #2834's lockout again).
// Past a paid head-to-head round's lockless cap an honest entry whose stake lock is made is held aside (#2174, holdLockless), and it is entered
// only when a hand-over (POST /lock, /fee-lock, /lock-claim) finds its stake lock in the federation (enterPendingLockless -> stakeLockHeldAtEntry).
// #4298 gave that read a SEAT-WIDE budget, LOCKLESS_PROBES_PER_SEC = 16 a second for every held-aside entry of every asker together, first come.
// A stranger with no sats holds aside 40 entries of his own (free handouts, fresh keys, no lock) and loops junk POST /lock over them at each second:
// his first 16 spend the second's budget, and the honest player's POST /lock then finds no entry (404) - every second, until the entry close.
// The honest stake is locked in the federation, the entry is never stored, the paid table never seats it.
// SAFE: an honest player whose stake lock is in the federation gets its held-aside entry entered on its own lock hand-over, whatever a
// stranger's held-aside entries hand over in the same second.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { ed25519 } from '@noble/curves/ed25519.js';
import { lockRound, lockAndPlay } from './lock-round-fixture.js';
import { b32, rand, secretScalar } from './window-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { LOCKLESS_PER_SEAT, LOCKLESS_HOLD_MS } from '../src/round.js';
import { STAKE_LOCK_HEADER } from '../src/server.js';
import { feldmanGroup } from '../src/curve.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
const OPEN_MS = 3n * BigInt(LOCKLESS_HOLD_MS);
// kanban #3919 (ruling #4055): the claim key forms between its DKG deadline (seating close + 30 s = start - 90 s) and 30 s before the entry
// close - with the entries closing 60 s before the start those are one instant and the key never forms. Here the entries close at the start:
// the key forms 90 s before the close, and the stranger's next batch a minute after it still meets an open round
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE,
  committeeTimeMs: 500n, entryCloseMs: 500n + OPEN_MS, startTimeMs: 500n + OPEN_MS };
const mk = (n) => ({ name: `p${n}`, key: b32(n), worldSecret: new Uint8Array(32), ticks: 0, words: () => [0, 0, 0, 0, 0] });
const hid = (i) => ({ hidden: { move: i % 3, salt: new Uint8Array(randomBytes(32)) }, noMarks: true });
const base = (d) => `http://127.0.0.1:${d.port}`;

// an entry into the round, as lockAndPlay builds one, naming `stakePoint` and handout `ref`
function entryOf(w, { playerKey, stakePoint, ref }) {
  const f = pluginForRound(w.c, w.nodes[0].round.plugins);
  const session = ed25519.utils.randomSecretKey();
  const entry = {
    roundId: w.rid, playerPubkey: playerKey, sessionPubkey: ed25519.getPublicKey(session),
    stakeCommitment: sha256(rand(32)), stakeMsat: w.c.stakeMsat, feeMsat: entryFeeMsat(w.c.stakeMsat, f.ok ? entryFeeBpsOf(f.plugin.manifest) : undefined), donationMsat: 0n,
    joinTick: 0, worldSecret: new Uint8Array(32), vssSharesRef: ref, stakePoint,
    feePreimage: rand(32), stakeLockOutpoint: { txid: rand(32), outIdx: 0n }, feeLockOutpoint: { txid: rand(32), outIdx: 1n },
    claimKeyAttestationRef: b32(0x9a),
  };
  entry.commit = headToHeadCommit({ roundId: w.rid, entryKey: entry.sessionPubkey, move: 0, salt: rand(32) });
  return entry;
}
const junkLock = { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: '1', claimPk: '02' + '11'.repeat(32), refundPk: '02' + '22'.repeat(32), expiration: 1 };

// a stranger's entry with a handout of its own (fresh player key, fresh stake point), posted to seat d; no lock is ever made (as q92 outsider-entry-2)
async function strangerHeld(w, d) {
  const key = rand(32), e = rand(32);
  const dealt = await dealHandout({ preimage: secretScalar(), signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed || 2, curve: feldmanGroup });
  const entry = entryOf(w, { playerKey: key, stakePoint: dealt.handout.commitments[0], ref: handoutId(dealt.handout) });
  const h = await fetch(`${base(d)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout) }); await h.text();
  const r = await fetch(`${base(d)}/entry`, { method: 'POST', body: encodeEntryContract(entry) }); await r.arrayBuffer();
  return { id: toHex(entryId(entry)), key, stakePoint: entry.stakePoint, status: `${h.status}/${r.status}:${r.headers.get('x-arena-entry') || ''}` };
}

async function run(wellFormed) {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 5 * LOCKLESS_HOLD_MS });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const cap = LOCKLESS_PER_SEAT * 2;
    for (let i = 0; i < cap; i++) { try { await lockAndPlay(w, mk(0x41 + i), { ...hid(i), only: [] }); } catch { /* refused */ } }
    const d0 = w.nodes[0];

    // THE STRANGER: 40 held-aside entries of his own at seat 0, no lock
    const held = [], forms = {}, statuses = {};
    for (let i = 0; i < 40; i++) { const g = await strangerHeld(w, d0); held.push(g.id); forms[g.id] = wellFormed ? { ...junkLock, paymentImage: { kind: 'point', bytes: toHex(g.stakePoint) }, refundPk: toHex(refundKeyOf(g.key)) } : junkLock; statuses[g.status] = (statuses[g.status] || 0) + 1; }

    // THE HONEST PLAYER: stake and fee lock made in the federation first, handout shown with the lock (kanban #1596), entry posted (held aside)
    const who = mk(0x20);
    const preimage = secretScalar(), e = rand(32);
    const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: who.key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
      coefficients: Array.from({ length: (w.needed || 2) - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed || 2, curve: feldmanGroup });
    assert.equal(dealt.ok, true, dealt.why);
    const ref = handoutId(dealt.handout), stakePoint = dealt.handout.commitments[0];
    const entry = entryOf(w, { playerKey: who.key, stakePoint, ref });
    const eid = entryId(entry);
    const fields = { paymentImage: { kind: 'point', bytes: stakePoint }, amountMsat: netStakeMsat(entry), claimPk: w.claimPk, refundPk: refundKeyOf(who.key), expiration: w.port.height + 200 };
    await w.port.put(entry.stakeLockOutpoint, fields);
    const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(entry.feePreimage) }, amountMsat: entry.feeMsat, claimPk: w.claimPk, refundPk: refundKeyOf(who.key), expiration: w.port.height + 200 };
    await w.port.put(entry.feeLockOutpoint, feeFields);
    const shown = { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(entry.stakeLockOutpoint.txid)}:0`, fields: lockFieldsToJson(fields) }) };
    const h = await fetch(`${base(d0)}/handout`, { method: 'POST', body: encodeHandout(dealt.handout), headers: shown });
    assert.equal(h.status, 201, await h.text());
    const j = await fetch(`${base(d0)}/entry`, { method: 'POST', body: encodeEntryContract(entry) });
    const entryAnswer = `${j.status}:${j.headers.get('x-arena-entry') || ''}`; await j.arrayBuffer();

    // each second (the seat's clock): the stranger's junk hand-overs first, then the honest player's own lock hand-over, as its page retries it
    const tries = [];
    for (let s = 0; s < 4 && !d0.round.entry(eid); s++) {
      skipTo(Math.ceil((testNow() + 1100) / 1000) * 1000 + 5);
      await Promise.all(held.map(async (id) => { const r = await fetch(`${base(d0)}/lock?entry=${id}`, { method: 'POST', body: JSON.stringify(forms[id]) }); await r.text(); }));
      const l = await fetch(`${base(d0)}/lock?entry=${toHex(eid)}`, { method: 'POST', body: JSON.stringify(lockFieldsToJson(fields)) });
      tries.push(`${l.status} ${(await l.text()).slice(0, 80)}`);
    }
    const stored = !!d0.round.entry(eid);
    console.log('  FACTS (#5385):', JSON.stringify({ wellFormed, cap, statuses, entryAnswer, tries, stored, closeInMs: Number(w.c.entryCloseMs) - testNow() }));
    assert.ok(entryAnswer.startsWith('201'), `the honest entry was not taken or held aside: ${entryAnswer}`);
    assert.ok(stored, `the honest entry, its stake lock in the federation, was never entered: its own POST /lock answered ${JSON.stringify(tries)} while a stranger's held-aside entries spent the seat's probe budget first`);
  } finally { await w.close(); }
}

test('#5385: a stranger\'s junk lock hand-overs over his held-aside entries do not spend the probe that enters an honest locked entry', () => run(false));
test('#5385: nor do well-formed hand-overs of his own (his stake point, his refund key) - an entry whose handout its own lock pinned is probed outside the seat-wide budget', () => run(true));
