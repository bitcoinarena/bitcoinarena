// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// kanban #7502 (way around #2174 / #2438 / #2834): past the lockless cap an honest entry is entered once the federation holds its
// stake lock (server.js stakeLockHeldAtEntry). That function gives up when round.firstEntryNamingLock names another entry - of ANY player key, and
// whatever lock claim (#1897) the player hands. The lock doors count only entries of the lock's own player key and stake point. The outpoint is
// public in the federation before the entry is posted, so one of the stranger's six free cap-filling entries, under his own key, just names it.
// SAFE: an entry of another player key, which this lock can never stake, does not keep the lock's own player out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound } from './lock-round-fixture.js';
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
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat, entryFeeBpsOf } from '../../arena-protocol/src/fee.js';
import { pluginForRound } from '../src/plugins.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms), OPEN_MS = 3n * BigInt(LOCKLESS_HOLD_MS);
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE,
  committeeTimeMs: 500n, entryCloseMs: 500n + OPEN_MS, startTimeMs: 500n + OPEN_MS };
const post = async (d, path, body, headers = {}) => { const r = await fetch(`http://127.0.0.1:${d.port}${path}`, { method: 'POST', body, headers });
  const t = await r.text(); return { status: r.status, held: r.headers.get('x-arena-entry') || '', said: r.status === 201 ? '' : t.slice(0, 160) }; };

function entryOf(w, { playerKey, stakePoint, ref, stakeLockOutpoint }) {
  const f = pluginForRound(w.c, w.nodes[0].round.plugins), session = ed25519.utils.randomSecretKey();
  const entry = { roundId: w.rid, playerPubkey: playerKey, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(rand(32)), stakeMsat: w.c.stakeMsat,
    feeMsat: entryFeeMsat(w.c.stakeMsat, f.ok ? entryFeeBpsOf(f.plugin.manifest) : undefined), donationMsat: 0n, joinTick: 0, worldSecret: new Uint8Array(32),
    vssSharesRef: ref, stakePoint, feePreimage: rand(32), stakeLockOutpoint, feeLockOutpoint: { txid: rand(32), outIdx: 1n }, claimKeyAttestationRef: b32(0x9a) };
  entry.commit = headToHeadCommit({ roundId: w.rid, entryKey: entry.sessionPubkey, move: 0, salt: rand(32) });
  return entry;
}

// an honest player: both locks in the federation first
async function locked(w, key) {
  const e = rand(32), preimage = secretScalar();
  const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
  assert.equal(dealt.ok, true, dealt.why);
  const entry = entryOf(w, { playerKey: key, stakePoint: dealt.handout.commitments[0], ref: handoutId(dealt.handout), stakeLockOutpoint: { txid: rand(32), outIdx: 0n } });
  const lock = (paymentImage, amountMsat) => ({ paymentImage, amountMsat, claimPk: w.claimPk, refundPk: refundKeyOf(key), expiration: w.port.height + 200 });
  const fields = lock({ kind: 'point', bytes: entry.stakePoint }, netStakeMsat(entry)), feeFields = lock({ kind: 'hash', bytes: sha256(entry.feePreimage) }, entry.feeMsat);
  await w.port.put(entry.stakeLockOutpoint, fields); await w.port.put(entry.feeLockOutpoint, feeFields);
  return { entry, eid: entryId(entry), fields, feeFields, preimage, handout: dealt.handout };
}
// and its page's posts: handout with the lock shown, entry, the player's claim, stake lock, fee lock
async function join(w, p) {
  const out = [], q = `?entry=${toHex(p.eid)}`;
  for (const d of w.nodes) {
    const shown = { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(p.entry.stakeLockOutpoint.txid)}:0`, fields: lockFieldsToJson(p.fields) }) };
    const handout = await post(d, '/handout', encodeHandout(p.handout), shown), entry = await post(d, '/entry', encodeEntryContract(p.entry));
    const claim = await post(d, `/lock-claim${q}`, schnorr.sign(lockClaimDigest(p.eid), p.preimage));
    skipTo(testNow() + 1100);   // past the once-a-second probe of a held-aside entry
    const lock = await post(d, `/lock${q}`, JSON.stringify(lockFieldsToJson(p.fields))), fee = await post(d, `/fee-lock${q}`, JSON.stringify(lockFieldsToJson(p.feeFields)));
    out.push({ handout: handout.status, entry: `${entry.status} ${entry.held}`, claim: claim.status, lock: [lock.status, lock.said], fee: fee.status, staked: !!d.round.stakeLock(p.eid) });
  }
  return out;
}

for (const copy of [false, true]) test(`a stranger\'s free entry under ${copy ? 'the player\'s key and stake point' : 'his own key'}, naming a player\'s stake outpoint, does not keep the claimed and locked player out past the lockless cap`, { timeout: 170000 }, async () => {
  const w = await lockRound({ serveOpts: { plugins: [NEXTBLOCK, RPS] }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 5 * LOCKLESS_HOLD_MS });
  try {
    skipTo(Number(w.c.committeeTimeMs) + 20);
    const cap = LOCKLESS_PER_SEAT * 2, control = await locked(w, b32(0x20)), victim = await locked(w, b32(0x21)), flood = [];
    for (let i = 0; i < cap; i++) {   // the stranger: no handout, no lock, no sats
      const names = i === cap - 1, copied = names && copy;
      const en = entryOf(w, copied ? { playerKey: victim.entry.playerPubkey, ref: new Uint8Array(32), stakePoint: victim.entry.stakePoint, stakeLockOutpoint: victim.entry.stakeLockOutpoint } : { playerKey: b32(0x41 + i), ref: new Uint8Array(32), stakePoint: feldmanGroup.pointFromScalar(scalarFrom32(rand(32)) % FIELD),
        stakeLockOutpoint: i === cap - 1 ? victim.entry.stakeLockOutpoint : { txid: rand(32), outIdx: 0n } });
      for (const d of w.nodes) flood.push((await post(d, '/entry', encodeEntryContract(en))).status);
    }
    assert.ok(flood.every((s) => s === 201), `test setup: the cap is filled: ${JSON.stringify(flood)}`);
    const controlSaid = await join(w, control), victimSaid = await join(w, victim);
    console.log('  FACTS g5s2x0-outsider-entry-2:', JSON.stringify({ cap, controlSaid, victimSaid }));
    assert.ok(controlSaid.every((s) => s.staked), 'control: a locked player nobody named is entered and staked past the cap');
    assert.deepEqual(victimSaid.map((s) => s.staked), [true, true], `the claimed player, his stake held by the federation, is staked nowhere: ${JSON.stringify(victimSaid)}`);
  } finally { await w.close(); }
});
