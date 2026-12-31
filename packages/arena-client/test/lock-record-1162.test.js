// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// KANBAN #1162 (the 2026-11-06 state-machine audit): THE STAKE LOCK'S RECORD - submitted -> saved -> committed, with no write-ahead.
//
// The page made the lock first and kept it after, with a raw write; a lock the guardians refused was kept and reused; and the entry
// the lock was named in lived only in memory. Each test below drives the page's own sequence (index.html: lockStake, then - on a
// source without `keep` - saveLock; on a reload savedLock -> keptLockUse, a 'check' read in the federation) and asserts what must
// hold. On the old source each fails: the measure is the FACTS line each prints.
import './held-games-3967.js';   // kanban #3967: the page has read its games (signed manifests, census listing)
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import { stakesOf, stakeWords } from '../src/stakes.js';
import { inTabs, shown } from './page-join-fixture.mjs';
import { stakeFor, playerFor } from '../src/join.js';
import { pageCurve } from '../src/page-curve.js';
import { TRUCK_V3_CONFIG_HASH } from '../../nextblock/plugin/nextblock.js';
import { BLOCK_TICKS } from '../../nextblock/src/rules/gate.js';
import { TEST_FEDERATION_ID } from '../../arena-protocol/src/test-federation.js';
import { NETWORK_ID_REGTEST } from '../../arena-protocol/src/genesis-ids.js';
import { MIN_ENTRY_WINDOW_MS } from '../../arena-protocol/src/constants.js';
import { roundId } from '../../arena-protocol/src/contracts.js';
import { toHex } from '../../arena-protocol/src/hash.js';
import { CORE_HASH } from '../../arena-node/tools/core-hash.mjs';
import { CLAIM } from '../../arena-node/test/lock-fixture.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';
import { TEST_DONATION_SET_REGTEST } from '../../arena-protocol/src/test-donation-sets.js';
import { donationSetId } from '../../arena-protocol/src/donation.js';

const b32 = (n) => new Uint8Array(32).fill(n);
const INVITE = 'fed11qgqpw9thwvaz7te3xgmjuvpwxqhrzw' + 'q'.repeat(20);
const now = BigInt(Date.now());
// no donation chosen: the lock is the stake (and its fee lock) alone
const round = {
  networkId: NETWORK_ID_REGTEST, configHash: TRUCK_V3_CONFIG_HASH, censusConfirmations: 1, gameVerifySlots: 2, settlementSlots: 2,
  gameId: NEXTBLOCK_GAME_ID, simCoreHash: CORE_HASH, startTimeMs: now + MIN_ENTRY_WINDOW_MS, entryCloseMs: now + MIN_ENTRY_WINDOW_MS + 600000n,
  objectionWindowMs: 600000n, custody: 'FEDERATION', slashMinimumServed: 20, slashRemainder: 'SPLIT', federationId: TEST_FEDERATION_ID,
  stakeExpiryBlocks: 144, publicationRelays: ['http://127.0.0.1:9'], donationSetId: donationSetId(TEST_DONATION_SET_REGTEST.recipients), censusHeight: 900000,
  censusRoot: b32(2), committeeTimeMs: now - 1000n, randomnessRule: 'bitcoin-block-hash', stakeMsat: 1000000n,
  bondMinSats: 50000n, blockTicks: BLOCK_TICKS, exposureReference: 1000, corridorHalfWidth: 40, spawnFreeRadius: 20,
  timeFloor: 30, timeCeil: 150, minScore: 1, rankNumerator: 3, rankDenominator: 4, nodes: [b32(0x31), b32(0x32)],
};
const rid = roundId(round);
const seed = b32(0x51);
const claimKey = { ok: true, claimPk: CLAIM, ref: b32(0x9a) };
const player = pageCurve.pointX(b32(0x62));
const who = { roundId: rid, playerPubkey: player };

/** The browser's storage; `room` characters at most, past it a write throws QuotaExceededError as Safari's does. */
function browser(room = Infinity) {
  const m = new Map();
  const used = () => [...m].reduce((n, [k, v]) => n + k.length + v.length, 0);
  let peak = 0;
  return { get peak() { return peak; }, get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => {
      const was = m.has(k) ? k.length + m.get(k).length : 0;
      if (used() - was + k.length + String(v).length > room) { const e = new Error(`Setting the value of '${k}' exceeded the quota.`); e.name = 'QuotaExceededError'; throw e; }
      m.set(k, String(v)); peak = Math.max(peak, used());
    }, removeItem: (k) => { m.delete(k); }, m, set room(r) { room = r; } };
}

/**
 * A lock client and the federation behind it: lockSubmit hands the transaction to `fed` (txid -> 'accepted' | 'refused'), lockAccepted
 * answers as the guardians do, lockStatus reads what they store. `refuse`: the guardians refuse the transaction; `hang`: the tab dies
 * inside lockSubmit, after the transaction went out (the answer never comes).
 */
function lockClient({ refuse = false, hang = false, fed = new Map() } = {}) {
  const log = [];
  let n = 0;
  class Fake {
    static async join() { return new Fake(); }
    static lockAllowanceMsat(msat) { return String(2000n + BigInt(msat) * 3000n / 1000000n); }
    constructor() { this.balance = 10n ** 8n; }
    async feeRule() { return JSON.stringify({ fee_ppm: 0, fee_base_msat: 0 }); }
    async balanceMsat() { return String(this.balance); }
    async lockSubmit(point, stakeMsat, hash, feeMsat, claim, refund, delta) {
      const txid = (++n).toString(16).padStart(2, '0').repeat(32);
      log.push({ lockSubmit: txid });
      this.balance -= BigInt(stakeMsat) + BigInt(hash ? feeMsat : 0);
      fed.set(txid, refuse ? 'refused' : 'accepted');
      if (hang) return new Promise((_, no) => { fed.release = () => no(new Error('the tab is gone')); });   // never answered (released at the test's end)
      const exp = 1000 + delta;
      const outputs = [{ out_idx: 0, role: 'stake', computed_contract_id: 's1', computed_expiration: exp, amount_msat: Number(stakeMsat) }];
      if (hash) outputs.push({ out_idx: 1, role: 'fee', computed_contract_id: 'f1', computed_expiration: exp, amount_msat: Number(feeMsat) });
      return JSON.stringify({ operation: `op${n}`, txid, block_count_at_lock: 1000, expiry_delta: delta, with_fee: !!hash, outputs });
    }
    async lockAccepted(sub) {
      const s = JSON.parse(sub);
      await new Promise((r) => setTimeout(r, 5));
      if (fed.get(s.txid) !== 'accepted') throw new Error('the guardians did not accept the lock transaction: spent inputs');
      const one = (o) => ({ txid: s.txid, out_idx: o.out_idx, computed_contract_id: o.computed_contract_id, stored_contract_id: o.computed_contract_id,
        ids_match: true, computed_expiration: o.computed_expiration, stored_expiration: o.computed_expiration, amount_msat: o.amount_msat });
      return JSON.stringify({ stake: one(s.outputs[0]), fee: s.with_fee ? one(s.outputs[1]) : null, donations: [] });
    }
    async lockStatus(txid) {
      log.push({ lockStatus: txid });
      return JSON.stringify({ block_count: 1001, stored: fed.get(txid) === 'accepted' ? { contract_id: 's1', blocks_left: 143 } : null });
    }
  }
  return { LockClient: Fake, log, fed };
}

const dealt = () => stakeFor({ ...round, id: rid }, { signerNodes: [0x21, 0x22].map((x) => pageCurve.pointX(b32(x))), curve: pageCurve,
  random: (k) => new Uint8Array(k).fill(9), playerPubkey: player, needed: 2 });

/** THE PAGE'S LOCK STEP, as index.html takes it: lockStake with `keep`; a source that does not keep (no `kept` in its answer) saveLock after. */
async function pageLocks(storage, LockClient, stake) {
  const made = await PL.lockStake({ round, roundId: rid, invite: INVITE, seed, stake, claimKey, playerPubkey: player, LockClient, storage,
    keep: true, federationId: round.federationId });
  if (made.kept === undefined) PL.saveLock(storage, { ...who, stake, lock: made, federationId: round.federationId });
  return made;
}
/** THE PAGE'S RELOAD, as index.html takes it: the kept lock, its use, a 'check' read in the federation first. */
async function pageReloads(storage, client, entry = null) {
  let kept = PL.savedLock(storage, who);
  let use = PL.keptLockUse(kept, { entry, beforeStart: true, beforeClose: true });
  if (use.use === 'check') { kept = await PL.reconcileKeptLock(storage, { ...who, client, waitMs: 1 }); use = PL.keptLockUse(kept, { entry, beforeStart: true, beforeClose: true }); }
  return use;
}
/** Every transaction the lock client submitted is named in this browser: the kept record or the intent. */
const named = (storage, log) => log.filter((l) => l.lockSubmit).map((l) => l.lockSubmit)
  .map((txid) => [...storage.m.values()].some((v) => v.includes(txid)));

test('#1162 a browser too full to keep the lock spends nothing: the room is taken before the lock client is asked (old: the lock made, then the write refused, the join refused, kept nowhere)', async () => {
  const stake = await dealt();
  const storage = browser();
  const { LockClient, log } = lockClient();
  // room for the wallet's few keys and nothing as large as a kept lock
  storage.room = 1200;
  let refused = null;
  try { await pageLocks(storage, LockClient, stake); } catch (e) { refused = e; }
  const facts = { submitted: log.filter((l) => l.lockSubmit).length, refusedWith: refused ? refused.name || 'Error' : null, namedInBrowser: named(storage, log) };
  console.log('  FACTS #1162 quota:', JSON.stringify(facts));
  assert.ok(refused, 'a lock the browser could not keep was made silently');
  assert.ok(named(storage, log).every(Boolean), `a transaction the lock client submitted is kept nowhere in this browser: ${JSON.stringify(facts)}`);
  assert.equal(facts.submitted, 0, 'the lock client was asked although the browser had no room for the lock\'s record');
  // AND A BROWSER WITH ROOM FOR EXACTLY WHAT THE LOCK TAKES AT ITS PEAK: the record goes where the intent was, kept
  const wide = browser();
  await pageLocks(wide, lockClient().LockClient, stake);
  const tight = browser(wide.peak);
  const t = lockClient();
  const made = await pageLocks(tight, t.LockClient, stake);
  await made.accepted;
  assert.notEqual(made.kept, false, 'a lock made in a browser that had room for its intent was not kept');
  assert.ok(named(tight, t.log).every(Boolean));
});

test('#1162 a tab closed between the submission and the save leaves the lock kept (old: the lock made, nothing kept, the next PLAY locks the round again)', async () => {
  const stake = await dealt();
  // THE TAB DIES RIGHT AFTER lockStake ANSWERS: nothing of the page's runs after it
  const storage = browser();
  const a = lockClient();
  const made = await PL.lockStake({ round, roundId: rid, invite: INVITE, seed, stake, claimKey, playerPubkey: player, LockClient: a.LockClient, storage,
    keep: true, federationId: round.federationId });
  await made.accepted;
  await new Promise((r) => setTimeout(r, 5));
  // THE RELOAD
  const use = await pageReloads(storage, new a.LockClient());
  // AND THE TAB DIES INSIDE lockSubmit, its transaction gone out: the next PLAY is told, not locked over by a second tab at once
  const s2 = browser();
  const h = lockClient({ hang: true });
  PL.lockStake({ round, roundId: rid, invite: INVITE, seed, stake, claimKey, playerPubkey: player, LockClient: h.LockClient, storage: s2, keep: true }).catch(() => {});
  await new Promise((r) => setTimeout(r, 20));
  const intent = s2.getItem(`arena.lock.intent.${toHex(rid)}.${toHex(player).slice(0, 16)}`);
  const facts = { keptAfterDeath: !!PL.savedLock(storage, who), reloadUse: use.use, intentBeforeSubmit: !!intent };
  console.log('  FACTS #1162 tab death:', JSON.stringify(facts));
  assert.equal(facts.keptAfterDeath, true, 'a lock made is kept nowhere when the tab dies after lockStake answered');
  assert.equal(use.use, 'reuse', 'the reload did not reuse the lock it made and the guardians hold');
  assert.ok(intent, 'nothing in the browser says a lock was being made when the tab died inside the lock client');
  const second = lockClient();
  await assert.rejects(() => pageLocks(s2, second.LockClient, stake), /another tab is locking/);
  assert.equal(second.log.filter((l) => l.lockSubmit).length, 0, 'a second lock was made over one still being made');
  h.fed.release();
  await new Promise((r) => setTimeout(r, 5));
  // AN INTENT A CLOSED TAB LEFT (older than LOCK_INTENT_LIVE_MS, its transaction named): no second stake while its outcome is open (kanban #7782);
  // refused for good by the guardians: kept aside, never written over, and the round is locked anew
  const s3 = browser();
  const iKey = `arena.lock.intent.${toHex(rid)}.${toHex(player).slice(0, 16)}`;
  s3.setItem(iKey, JSON.stringify({ ...JSON.parse(intent), atMs: Date.now() - 300000, txid: '77'.repeat(32) }));
  const c = lockClient();
  await assert.rejects(() => pageLocks(s3, c.LockClient, stake), /still being checked: no second stake/);
  assert.equal(c.log.filter((l) => l.lockSubmit).length, 0);
  assert.equal(JSON.parse(s3.getItem(iKey)).txid, '77'.repeat(32));
  c.fed.set('77'.repeat(32), 'refused');
  s3.setItem(iKey, JSON.stringify({ ...JSON.parse(s3.getItem(iKey)), submitted: { operation: 'op-dead', txid: '77'.repeat(32), with_fee: false,
    outputs: [{ out_idx: 0, role: 'stake', computed_contract_id: 's0', computed_expiration: 1144, amount_msat: 1000000 }] } }));
  const m3 = await pageLocks(s3, c.LockClient, stake);
  await m3.accepted;
  assert.ok([...s3.m].some(([k, v]) => k.startsWith('arena.lock.orphan.') && v.includes('77'.repeat(32))), 'the closed tab\'s submitted transaction was written over');
  assert.equal(s3.getItem(iKey), null);
  assert.equal(toHex(PL.savedLock(s3, who).lock.outpoint.txid), toHex(m3.outpoint.txid));
});

/** The intent of a tab that died after its lock client answered, `agoMs` ago: { iKey, tx, intent, disk(more) a browser with it }. */
async function leftBehind({ agoMs = 660000, ...ask } = {}) {
  const storage = browser(), a = lockClient(), iKey = `arena.lock.intent.${toHex(rid)}.${toHex(player).slice(0, 16)}`, put = storage.setItem; let last = null;
  storage.setItem = (k, v) => { put(k, v); if (k === iKey && JSON.parse(v).txid) last = JSON.parse(v); };
  await (await PL.lockStake({ round, roundId: rid, invite: INVITE, seed, stake: await dealt(), claimKey, playerPubkey: player, LockClient: a.LockClient, storage, keep: true, federationId: round.federationId, ...ask })).accepted;
  const intent = { ...last, atMs: Date.now() - agoMs, pressedMs: Date.now() - agoMs };
  return { iKey, tx: intent.txid, intent, disk: (more = {}) => { const s = browser(); s.setItem(iKey, JSON.stringify({ ...intent, ...more })); return s; } };
}
const takeUp = (s, client) => PL.takeUpStake(s, { round, ...who, seed, client }), NO_WORD = { lockAccepted: async () => { throw new Error('no such operation'); } };
const says = (stored, more = {}) => ({ lockStatus: async () => JSON.stringify({ block_count: 1001, stored: stored ? { contract_id: 's1', blocks_left: 143 } : null }), ...NO_WORD, ...more });

test('#7814 a stake a closed tab left that the federation holds is gone on with: its own press, wallet, order number and times stay with it, and another entry of the round waits for no answer', () => inTabs(async () => {
  const press = { way: 'pick', choice: 'a' }, owner = { wallet: '01'.repeat(8), order: 2, framed: false }, left = await leftBehind({ press, owner, closeMs: 77 }), s = left.disk(); let named = false;
  assert.equal(await takeUp(s, says(true, { lockStatus: async () => { await PL.onLockRecord(who, () => { named = true; }); return JSON.stringify({ stored: {} }); } })), 'held');
  assert.ok(named, 'a step on the round\'s records while the federation is asked');
  const { state, record } = PL.lockRecordOf(s, who); assert.deepEqual([state, record.outpoint.txid, record.press, record.owner, record.pressedMs, record.closeMs], ['accepted', left.tx, press, owner, left.intent.pressedMs, 77]);
  assert.equal(s.getItem(left.iKey), null); assert.equal(await takeUp(s, {}), 'none');
}));

test('#7814 what a closed tab left is never paid a second time with that key, however long ago: only the guardians\' own refusal lets a new lock be made', async () => {
  const stake = await dealt();
  for (const agoMs of [180000, 660000, 86400000]) {
    const left = await leftBehind({ agoMs, press: { way: 'pick', choice: 'a' } }), pays = async (s, answer) => { const c = lockClient(); Object.assign(c.LockClient.prototype, answer); const e = await pageLocks(s, c.LockClient, stake).then((m) => m.accepted).then(() => null, (x) => x.message); return [c.log.filter((l) => l.lockSubmit).length, e]; };
    // held, or no answer: nothing is paid, and the intent still names its transaction
    for (const [answer, why] of [[says(true), /already went out/], [says(false), /still being checked/], [{ lockStatus: async () => { throw new Error('offline'); }, ...NO_WORD }, /still being checked/]]) {
      const s = left.disk(), [n, e] = await pays(s, answer); assert.equal(n, 0); assert.match(e, why); assert.ok([...s.m].some(([, v]) => v.includes(left.tx))); }
    // no transaction known and nobody can say: asked again and again, it is never paid
    const cut = left.disk({ txid: null, submitted: null, outputs: [], operation: '' });
    for (let i = 0; i < 2; i++) { const [n, e] = await pays(cut, says(false)); assert.equal(n, 0); assert.match(e, /cannot tell whether your stake went out/); }
    assert.ok(JSON.parse(cut.getItem(left.iKey)).closed);
    // the guardians refused it for good: it holds nothing, its press is gone, and the next lock is made
    const s = left.disk(), refuses = says(false, { lockAccepted: async () => { throw new Error('the guardians did not accept the lock transaction: spent inputs'); } });
    assert.equal(await takeUp(s, refuses), 'refused'); assert.deepEqual(PL.keptLocks(s, toHex(rid)), []); assert.equal(JSON.parse(s.getItem(left.iKey)).press, undefined);
    assert.deepEqual(await pays(s, {}), [1, null]);
  }
});

test('#7814 an answer on a closed tab\'s stake is never written over what another tab did meanwhile', () => inTabs(async () => {
  const left = await leftBehind();
  const s = left.disk(), newer = JSON.stringify({ ...left.intent, submitTag: 'newer', txid: null });
  await assert.rejects(takeUp(s, says(true, { lockStatus: async () => { s.setItem(left.iKey, newer); return JSON.stringify({ stored: {} }); } })), /still being checked/); assert.equal(s.getItem(left.iKey), newer);
  const two = left.disk(), both = await Promise.all([takeUp(two, says(true)), takeUp(two, says(true))]); assert.ok(both.includes('held') && !both.includes('refused'), String(both)); assert.equal(PL.lockRecordOf(two, who).state, 'accepted');
}));

test('#1162 a lock the guardians refused is not reused on the reload: read in the federation, refused, and the next PLAY locks anew (old: reused on every reload, the round unjoinable)', async () => {
  const stake = await dealt();
  const storage = browser();
  const r = lockClient({ refuse: true });
  const made = await pageLocks(storage, r.LockClient, stake);
  await assert.rejects(() => made.accepted, /did not accept/);
  const use = await pageReloads(storage, new r.LockClient());
  const facts = { reloadUse: use.use, stateKept: (PL.savedLock(storage, who) || {}).state || null };
  console.log('  FACTS #1162 refused:', JSON.stringify(facts));
  assert.notEqual(use.use, 'reuse', 'a lock the guardians refused was reused after the reload');
  assert.equal(use.use, 'new');
  // AND THE NEXT PLAY MAKES ITS LOCK, KEPT OVER THE REFUSED ONE
  const again = lockClient({ fed: r.fed });
  const second = await pageLocks(storage, again.LockClient, stake);
  await second.accepted;
  await new Promise((x) => setTimeout(x, 5));
  assert.equal(toHex(PL.savedLock(storage, who).lock.outpoint.txid), toHex(second.outpoint.txid));
  assert.equal(PL.savedLock(storage, who).state, 'accepted');
  // A RECORD AN OLDER PAGE KEPT (no state) IS READ, NOT LOST: as submitted, and read in the federation before it is reused
  const legacy = browser();
  const old = JSON.parse(storage.getItem(`arena.lock.saved.${toHex(rid)}.${toHex(player).slice(0, 16)}`));
  delete old.state; delete old.v; delete old.stateMs; delete old.entry;
  legacy.setItem(`arena.lock.saved.${toHex(rid)}.${toHex(player).slice(0, 16)}`, JSON.stringify(old));
  assert.equal(PL.savedLock(legacy, who).state, 'submitted');
  assert.equal((await pageReloads(legacy, new again.LockClient())).use, 'reuse', 'an older page\'s record of an accepted lock was not reused');
});

test('#1162 a lock named in an entry is that entry\'s: a reload before the seats committed it does not reuse it under another entry (old: committedTo only in memory, reused)', async () => {
  const stake = await dealt();
  const storage = browser();
  const a = lockClient();
  const made = await pageLocks(storage, a.LockClient, stake);
  await made.accepted;
  const entryA = b32(0xa1), entryB = b32(0xb2);
  // THE ENTRY GOES OUT (client.js join: stakeLock.onNamed before the POST); 1 of the 2 needed seats takes it, then the reload
  if (PL.bindLockEntry) PL.bindLockEntry(storage, { ...who, entryId: entryA });
  const kept = PL.savedLock(storage, who);
  const use = PL.keptLockUse(kept, { entry: null, beforeStart: true, beforeClose: true });
  let other = null;
  try { if (PL.bindLockEntry) PL.bindLockEntry(storage, { ...who, entryId: entryB }); } catch (e) { other = e.message; }
  PL.markLockCommitted(storage, { ...who, entryId: entryB });
  const facts = { reloadUse: use.use, otherEntryRefused: !!other, committedTo: PL.savedLock(storage, who).committedTo };
  console.log('  FACTS #1162 named entry:', JSON.stringify(facts));
  assert.equal(use.use, 'staked', 'the lock named in entry A was reused for a new entry after the reload');
  assert.match(other || '', /one lock is one entry/);
  assert.equal(facts.committedTo, null, 'a commit to another entry was written over the entry the lock is named in');
  // ITS OWN ENTRY: committed, final
  PL.markLockCommitted(storage, { ...who, entryId: entryA });
  PL.markLockCommitted(storage, { ...who, entryId: entryB });
  assert.equal(PL.savedLock(storage, who).committedTo, toHex(entryA));
  assert.equal(PL.savedLock(storage, who).state, 'committed');
});

test('#1162 two PLAYs at once lock the round once (old: two locks, two stakes spent)', async () => {
  const stake = await dealt();
  const storage = browser();
  const a = lockClient();
  const got = await Promise.allSettled([pageLocks(storage, a.LockClient, stake), pageLocks(storage, a.LockClient, stake)]);
  const facts = { submitted: a.log.filter((l) => l.lockSubmit).length, refused: got.filter((g) => g.status === 'rejected').map((g) => g.reason.message.slice(0, 60)) };
  console.log('  FACTS #1162 two PLAYs:', JSON.stringify(facts));
  assert.equal(facts.submitted, 1, 'the same round and player were locked twice');
  for (const g of got) if (g.status === 'fulfilled') await g.value.accepted;
});

test('#1162 the transition function: terminal states never change, a step not in the table throws', () => {
  assert.ok(PL.lockRecordStep, 'no transition function');
  for (const [from, to] of [['none', 'intent'], ['intent', 'submitted'], ['submitted', 'accepted'], ['submitted', 'refused'], ['accepted', 'committed'], ['refused', 'intent']])
    assert.equal(PL.lockRecordStep(from, to), to);
  for (const [from, to] of [['committed', 'accepted'], ['committed', 'intent'], ['refused', 'accepted'], ['accepted', 'refused'], ['none', 'submitted'], ['accepted', 'intent']])
    assert.throws(() => PL.lockRecordStep(from, to), /a stake lock goes/);
});

// KANBAN #1254 (audit 3 #1210 FIXES-13), by the rule of #7814: a stake the page before the swap locked and named in an entry no seat took. It kept no press, so nobody can send that entry again
test('#1254 a lock an older page named in an entry no seat took is not used again in that round: no other entry takes it, no other stake is made beside it, and the player reads that it comes back at its lock\'s end', async () => {
  const storage = browser(), made = await pageLocks(storage, lockClient().LockClient, await dealt()); await made.accepted;
  PL.bindLockEntry(storage, { ...who, entryId: b32(0xa1) });
  assert.equal(PL.keptLockUse(PL.savedLock(storage, who), { entry: null, beforeStart: true, beforeClose: true }).use, 'staked');
  const of = (x) => stakesOf(storage, toHex(rid), { tab16: toHex(seed).slice(0, 16), oneEntry: true, ...x }), [mine, ...more] = of(), { expiration } = mine.record.fields;
  assert.deepEqual([more.length, mine.row, mine.may, mine.blocks, mine.collect], [0, 8, 'wait', true, true]);
  for (const closeMs of [0, Date.now() - 1000]) assert.equal(shown({ ARENA_STAKE_WORDS: (_, words) => words }, stakeWords(of({ closeMs }), 'Nothing was locked.', { height: Number(expiration) - 144 })),
    'Your stake is locked already. No other stake was made now. If the round does not take it, it comes back to your wallet while Arena is open in this browser, at the latest once its lock has expired, in about a day.');
  const next = lockClient(); await assert.rejects(pageLocks(storage, next.LockClient, await dealt())); assert.deepEqual(next.log.filter((l) => l.lockSubmit), [], 'no second lock');
});

test('#7814 the guardians\' answer is written on the lock it was asked for, and never over what another tab noted meanwhile', async () => {
  const id = b32(0x5e), tx = 'ee'.repeat(32), read = (s) => PL.lockRecordOf(s, who);
  const newer = (s) => { const { key, record } = read(s); s.setItem(key, JSON.stringify({ ...record, outpoint: { txid: tx, outIdx: '0' } })); };
  for (const [name, meanwhile, state] of [['a commit', (s) => PL.markLockCommitted(s, { ...who, entryId: id }), 'committed'], ['a newer lock', newer, 'submitted']]) for (const stored of [true, false]) {
    const storage = browser(), { LockClient } = lockClient(), made = await pageLocks(storage, LockClient, await dealt()); await made.accepted; await new Promise((r) => setTimeout(r, 20));
    const { key, record } = read(storage); assert.equal(record.state, 'accepted'); storage.setItem(key, JSON.stringify({ ...record, state: 'submitted' }));
    let first = true; const client = { lockStatus: async () => { if (first) { first = false; meanwhile(storage); } return JSON.stringify({ stored: stored ? {} : null }); } };
    await PL.reconcileKeptLock(storage, { ...who, client, waitMs: 0 }).catch((e) => assert.match(`${stored} ${e.message}`, /^false .*still being checked/)); assert.equal(read(storage).state, state, `${name}, ${stored ? 'stored' : 'not stored'}`);
  }
  // the lock client's own word, that comes after another tab's commit
  const storage = browser(), { LockClient } = lockClient(), made = await pageLocks(storage, LockClient, await dealt()); PL.markLockCommitted(storage, { ...who, entryId: id });
  await made.accepted; await new Promise((r) => setTimeout(r, 20)); assert.equal(read(storage).state, 'committed');
});

test('#7545 a lock kept from an order of 100 sat is not put under an order of 500 sat, and is taken for one of 100', async () => {
  const html = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
  const cut = (a, b) => { const i = html.indexOf(a), j = html.indexOf(b, i); assert.ok(i > 0 && j > i, a); return html.slice(i, j); };
  // the page's own two pieces: what it asks of a kept lock, and what it does before anything is dealt or locked
  const asks = cut('      const keptUseOf = (kept) =>', '      // handout run while the player pays');
  const stops = cut('        const { no } = keptUseOf(keptEarly);', '        if (keptUseOf(keptEarly).use === \'new\') funding');
  const press = (storage, orderMsat) => {
    const window = {}, named = { roundIdHex: toHex(rid), round: { ...round, startTimeMs: BigInt(Date.now() + 60000), ...(orderMsat ? { orderStakeMsat: orderMsat } : {}) } };
    const went = new Function('window', 'ARENACLIENT', 'named', 'keptSentEntry', 'closeMsOf', 'keptEarly', 'refuseKept', 'const back = null, kept0 = null, blocked = () => false;\n' + `${asks}\n${stops}\nreturn keptUseOf(keptEarly).use;`)(
      window, PL, named, () => null, () => Date.now() + 1e6, PL.savedLock(storage, who), () => { window.ARENA_JOIN_REFUSED = 'what is known of the stake'; });
    return { went: went || null, said: window.ARENA_JOIN_REFUSED || null };
  };
  const order = { ...round, orderStakeMsat: 100000n };
  const stake = await stakeFor({ ...order, id: rid }, { signerNodes: [0x21, 0x22].map((x) => pageCurve.pointX(b32(x))), curve: pageCurve, random: (k) => new Uint8Array(k).fill(9), playerPubkey: player, needed: 2 });
  const storage = browser(), { LockClient } = lockClient();
  const made = await PL.lockStake({ round: order, roundId: rid, invite: INVITE, seed, stake, claimKey, playerPubkey: player, LockClient, storage, keep: true, federationId: round.federationId });
  await made.accepted;
  const kept = PL.savedLock(storage, who);
  assert.ok(kept.lock.fields.amountMsat < 100000n, 'the lock holds the stake less its fee: it is not what is compared');
  assert.deepEqual(press(storage, 100000n), { went: 'reuse', said: null }, 'the same order goes on with its lock');
  const no = press(storage, 500000n);
  assert.equal(no.went, null, 'the join went on with a lock of 100 sat under an order of 500');
  assert.equal(no.said, 'what is known of the stake');
  // and tapping again is what helps: both doors of the page count the number up before the join, and the next number is another player key, with no lock kept
  assert.equal(html.split("window.sessionStorage.setItem(k, String(orderIndex + 1));").length - 1, 2);
  const next = playerFor({ ...round, id: rid }, { seed, curve: pageCurve, order: 1 }), first = playerFor({ ...round, id: rid }, { seed, curve: pageCurve, order: 0 });
  assert.notEqual(toHex(next.pubkey), toHex(first.pubkey));
  assert.equal(PL.keptLockUse(PL.savedLock(storage, { roundId: rid, playerPubkey: next.pubkey }), { orderMsat: 500000n }).use, 'new');
  assert.equal(press(storage, null).went, 'reuse', 'a round that is no order has no amount to compare');
  // a lock kept by an older page names no stake: what its outputs add up to says it
  const k = [...storage.m.keys()].find((x) => x.startsWith('arena.lock.saved.')), old = JSON.parse(storage.m.get(k)); delete old.stakeMsat; storage.m.set(k, JSON.stringify(old));
  assert.equal(PL.savedLock(storage, who).stakeMsat, 100000n); assert.deepEqual([press(storage, 100000n).went, press(storage, 500000n).went], ['reuse', null]);
});
