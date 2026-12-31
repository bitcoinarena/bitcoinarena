// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7719, SEVEN SEATS (5 of 7): A STAKE IS NEVER BOTH PLAYED AND SIGNED BACK. A stake held for an entry of a closed round that is not in that round
// falls due back to its player. The player's claimed entry of the next round of the same seats may take the lock over until a return of it is begun - also
// while every seat is waiting for the federation's answer about the return. Then no five seats may give a share of it, and the new entry holds the stake.
//
// ARENA_OLD_TREE: the root of a source tree with the code before the cure; two of the seven seats then run it. Without it that case is skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ed25519 } from '@noble/curves/ed25519.js';
import { schnorr } from '@noble/curves/secp256k1.js';
import { lockRound, openLockRound } from './lock-round-fixture.js';
import { entryFeeBpsForRound } from '../../arena-protocol/src/reserves.js';
import { b32, rand, secretScalar, STAKE } from './window-fixture.js';
import { keyPair, returnSig } from './refused-lock-fixture.js';
import { skipTo, testNow } from './test-clock.js';
import { RPS, RPS_CORE_HASH, RPS_CONFIG_HASH, RPS_GAME_ID } from './plugins/rps/index.js';
import { NEXTBLOCK } from '../../nextblock/plugin/nextblock.js';
import { feldmanGroup } from '../src/curve.js';
import { Forfeit } from '../src/forfeit.js';
import { serve, STAKE_LOCK_HEADER } from '../src/server.js';
import { commitAsk, shareAsk } from './seat-ask.js';
import { decodeCommitments, encodeCommitments } from '../src/pool-wire.js';
import { dealHandout, encodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { FIELD, scalarFrom32 } from '../../arena-protocol/src/shares.js';
import { encodeEntryContract, entryId } from '../../arena-protocol/src/contracts.js';
import { entryProofDigest, ENTRY_PROOF_HEADER } from '../../arena-protocol/src/entry-proof.js';
import { headToHeadCommit } from '../../arena-protocol/src/head-to-head.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { refundKeyOf, lockFieldsToJson } from '../../arena-protocol/src/stake-lock.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { LOCK_SET_VERSION } from '../../arena-protocol/src/constants.js';
import { msForTicks } from '../../arena-protocol/src/tick.js';
import { toHex, sha256 } from '../../arena-protocol/src/hash.js';

const OLD = process.env.ARENA_OLD_TREE || null;
const SEATS = 7, NEEDED = 5, OLD_SEATS = 2;
const START_DEADLINE = 300, BLOCK_TICKS = 600;
const SPAN_MS = Number(msForTicks(2 * START_DEADLINE + BLOCK_TICKS).ms);
// a paying head-to-head round under the certified lock set: a lock outside it goes back at once
const ROUND = { gameId: RPS_GAME_ID, simCoreHash: RPS_CORE_HASH, configHash: RPS_CONFIG_HASH, blockTicks: BLOCK_TICKS, startDeadlineTicks: START_DEADLINE, protocolVersion: LOCK_SET_VERSION };
const PLUGINS = [NEXTBLOCK, RPS];

// which seat is giving its share: only a share's own question to the federation is held
const als = new AsyncLocalStorage(), watched = new Set();
function watchShares(F) {
  if (watched.has(F)) return;
  watched.add(F);
  const share = F.prototype.share;
  F.prototype.share = function (...a) { return als.run({ seat: toHex(this.round.pubkey), held: false }, () => share.apply(this, a)); };
}
watchShares(Forfeit);

/** The serve() of each seat: the last `old` seats run the tree of ARENA_OLD_TREE, with its own store and games. */
async function seatsOf(old) {
  if (!old) return null;
  const of = (p) => import(pathToFileURL(path.resolve(OLD, 'packages', p)).href);
  const [server, store, forfeit, rps, nextblock] = await Promise.all(['arena-node/src/server.js', 'arena-node/src/store.js', 'arena-node/src/forfeit.js',
    'arena-node/test/plugins/rps/index.js', 'nextblock/plugin/nextblock.js'].map(of));
  assert.notEqual(server.serve, serve, 'setup: ARENA_OLD_TREE names this very tree');
  watchShares(forfeit.Forfeit);
  const before = (_store, o) => server.serve(store.openStore(':memory:'), { ...o, plugins: [nextblock.NEXTBLOCK, rps.RPS] });
  return Array.from({ length: SEATS }, (_, i) => (i < SEATS - old ? serve : before));
}

const url = (d, p) => `http://127.0.0.1:${d.port}${p}`;
const post = async (d, p, body, headers) => { const r = await fetch(url(d, p), { method: 'POST', body, ...(headers ? { headers } : {}) }); return { status: r.status, bytes: new Uint8Array(await r.arrayBuffer()) }; };
const said = (r) => `${r.status} ${new TextDecoder().decode(r.bytes).slice(0, 220)}`;
const taken = async (p, what) => { const r = await p; assert.ok(r.status === 200 || r.status === 201, `${what}: ${said(r)}`); return r; };

/** An entry of `w` by player `key` on the stake lock at `outpoint` under `preimage`, its handout, and its fee lock at the federation. */
async function entryOf(w, key, preimage, outpoint) {
  const session = ed25519.utils.randomSecretKey(), feeSecret = rand(32), e = rand(32);
  const dealt = await dealHandout({ preimage, signerNodes: w.c.nodes, roundId: w.rid, playerPubkey: key, ephemeralSecret: e, ephemeralPubkey: feldmanGroup.pointX(e),
    coefficients: Array.from({ length: w.needed - 1 }, () => scalarFrom32(rand(32)) % FIELD), needed: w.needed, curve: feldmanGroup });
  assert.equal(dealt.ok, true, dealt.why);
  const feeOutpoint = { txid: rand(32), outIdx: 1n };
  const entry = { roundId: w.rid, playerPubkey: key, sessionPubkey: ed25519.getPublicKey(session), stakeCommitment: sha256(preimage), stakeMsat: STAKE,
    feeMsat: entryFeeMsat(STAKE, entryFeeBpsForRound(w.c, RPS.manifest)), donationMsat: 0n, joinTick: 0, worldSecret: new Uint8Array(32),
    vssSharesRef: handoutId(dealt.handout), stakePoint: dealt.handout.commitments[0], feePreimage: feeSecret, stakeLockOutpoint: outpoint,
    feeLockOutpoint: feeOutpoint, claimKeyAttestationRef: b32(0x9a) };
  entry.commit = headToHeadCommit({ roundId: w.rid, entryKey: entry.sessionPubkey, move: 0, salt: new Uint8Array(randomBytes(32)) });
  const common = { claimPk: w.claimPk, refundPk: refundKeyOf(key), expiration: w.port.height + 200 };
  const fields = { paymentImage: { kind: 'point', bytes: entry.stakePoint }, amountMsat: netStakeMsat(entry), ...common };
  const feeFields = { paymentImage: { kind: 'hash', bytes: sha256(feeSecret) }, amountMsat: entry.feeMsat, ...common };
  await w.port.put(feeOutpoint, feeFields);
  const eid = entryId(entry), proof = { [ENTRY_PROOF_HEADER]: toHex(ed25519.sign(entryProofDigest(eid), session)) };
  return { eid, entry, fields, feeFields, handout: dealt.handout, proof, claim: schnorr.sign(lockClaimDigest(eid), preimage) };
}

const lockBody = (fields) => JSON.stringify(lockFieldsToJson(fields));

/** Seven seats; a stake held at every seat for an entry of a closed round that is not in it; the same player's claimed entry of the next round, its stake lock not yet shown. */
async function stand(old) {
  const serves = await seatsOf(old);
  const first = await lockRound({ n: SEATS, serves, serveOpts: { plugins: PLUGINS }, round: ROUND, minScore: 2, endMs: testNow() + SPAN_MS + 40000 });
  try {
    assert.equal(first.needed, NEEDED, 'setup: five of seven');
    skipTo(Number(first.c.committeeTimeMs) + 20);
    const { key, secret } = keyPair(), preimage = secretScalar(), outpoint = { txid: rand(32), outIdx: 0n };
    const gone = await entryOf(first, key, preimage, outpoint);
    await first.port.put(outpoint, gone.fields);
    const shown = { [STAKE_LOCK_HEADER]: JSON.stringify({ outpoint: `${toHex(outpoint.txid)}:0`, fields: lockFieldsToJson(gone.fields) }) };
    for (const d of first.nodes) {
      await taken(post(d, '/handout', encodeHandout(gone.handout), shown), 'setup: handout');
      await taken(post(d, '/entry', encodeEntryContract(gone.entry), gone.proof), 'setup: entry');
      await taken(post(d, `/lock?entry=${toHex(gone.eid)}`, lockBody(gone.fields)), 'setup: stake lock');
    }
    skipTo(Number(first.c.entryCloseMs) + 125000);
    const next = await openLockRound(first, { round: ROUND, minScore: 2, endMs: testNow() + 3600000 });
    skipTo(Math.max(testNow(), Number(next.c.committeeTimeMs) + 20));
    assert.equal(toHex(next.claimPk), toHex(first.claimPk), 'setup: one committee, one claim key');
    const mine = await entryOf(next, key, preimage, outpoint);
    assert.equal(mine.fields.amountMsat, gone.fields.amountMsat, 'setup: the same lock serves both entries');
    for (const d of first.nodes) {
      await taken(post(d, '/handout', encodeHandout(mine.handout)), 'setup: next handout');
      await taken(post(d, '/entry', encodeEntryContract(mine.entry), mine.proof), 'setup: next entry');
      await taken(post(d, `/lock-claim?entry=${toHex(mine.eid)}`, mine.claim), 'setup: claim');
      await taken(post(d, `/fee-lock?entry=${toHex(mine.eid)}`, lockBody(mine.feeFields)), 'setup: fee lock');
      assert.ok(d.round.stakeLock(gone.eid) && !d.round.stakeSeen(gone.eid), 'setup: the old entry still holds the lock, uncounted');
      assert.ok(!d.round.stakeLock(mine.eid), 'setup: the new entry holds no stake yet');
    }
    return { first, gone, mine, outpoint, sig: returnSig(first, gone.eid, { outpoint, fields: gone.fields }, secret) };
  } catch (e) { await first.close(); throw e; }
}

/** Holds the first question each share asks the federation; `all` resolves once every seat waits there. */
function holdShares(port) {
  const plain = port.contractId, waiting = new Map();
  let arrived; const all = new Promise((r) => { arrived = r; });
  port.contractId = async (...a) => {
    const at = als.getStore(), id = await plain.apply(port, a);
    if (at && !at.held) {
      at.held = true;
      await new Promise((release) => { waiting.set(at.seat, release); if (waiting.size === SEATS) arrived('held'); });
    }
    return id;
  };
  return { all, waiting, release: () => { for (const r of waiting.values()) r(); port.contractId = plain; } };
}

/** Every seat is asked for its share of the return over one list of all seven; `inside` runs while all seven wait for the federation. */
async function askEverySeat(first, gone, sig, inside) {
  const q = `round=${toHex(first.rid)}&entry=${toHex(gone.eid)}&sig=${sig}`, list = [];
  for (const d of first.nodes) { const a = commitAsk(first.nodes[0], first.rid, gone.eid); list.push(...decodeCommitments((await taken(post(d, `/forfeit-commit?${q}${a.more}`, undefined, a.headers), 'the lock falls due back: commit')).bytes)); }
  assert.equal(list.length, SEATS, 'setup: seven commitments');
  list.sort((a, b) => Number(a.id) - Number(b.id));
  const body = encodeCommitments(list), hold = holdShares(first.port);
  let asks;
  try {
    asks = first.nodes.map((d) => post(d, `/forfeit-share?${q}`, body, shareAsk(first.nodes[0], first.rid, gone.eid, body)));
    const early = await Promise.race([hold.all, ...asks]);
    assert.equal(early, 'held', `a seat answered before all seven waited for the federation: ${early === 'held' ? '' : said(early)}`);
    await inside();
  } finally { hold.release(); }
  return { q, answers: await Promise.all(asks) };
}

async function run({ old = 0, takeOver }) {
  const { first, gone, mine, outpoint, sig } = await stand(old);
  try {
    const locked = [];
    const { q, answers } = await askEverySeat(first, gone, sig, async () => {
      if (takeOver) for (const d of first.nodes) locked.push(await post(d, `/lock?entry=${toHex(mine.eid)}`, lockBody(mine.fields)));
    });
    const gave = answers.filter((r) => r.status === 200).length;
    const asked = [];
    for (const d of first.nodes) asked.push(await fetch(url(d, `/forfeit?${q}`)).then(async (r) => ({ status: r.status, text: (await r.text()).slice(0, 160) })));
    const counted = first.nodes.filter((d) => d.round.stakeLock(mine.eid) && d.round.feeLock(mine.eid) && d.round.stakeSeen(mine.eid)).length;
    const unspent = !!(await first.port.status(outpoint)).stored;
    console.log('  FACTS 7719', JSON.stringify({ old, takeOver, shares: answers.map((r) => (r.status === 200 ? '200' : said(r))), locks: locked.map((r) => r.status), returns: asked.map((r) => r.status), counted, unspent }));
    if (takeOver) {
      assert.equal(locked.length, SEATS, 'the lock was taken over at every seat while it waited');
      assert.ok(locked.every((r) => r.status === 201), `the new entry's stake lock is taken: ${locked.map(said).join(' | ')}`);
      assert.ok(gave < NEEDED, `${gave} of ${SEATS} seats gave a share of the return of a stake that is played`);
      for (const r of answers.slice(0, SEATS - old)) assert.match(said(r), /holds that lock no longer/, 'a seat of this tree refuses because the lock was taken over');
      assert.ok(asked.every((r) => r.status !== 200), `the return is made: ${JSON.stringify(asked)}`);
      assert.equal(counted, SEATS, 'the new entry is counted at every seat');
      assert.ok(unspent, 'the stake lock is unspent at the federation');
    } else {
      assert.equal(gave, SEATS, `every seat gives its share: ${answers.map(said).join(' | ')}`);
      assert.equal(asked[0].status, 200, `the return is made: ${asked[0].text}`);
      assert.equal(counted, 0, 'and nothing is counted');
    }
  } finally { await first.close(); }
}

test('seven seats: a stake taken over by the next round\'s entry while all seven ask the federation is not returned, and it is counted', { timeout: 170000 }, () => run({ takeOver: true }));

test('seven seats, two of them with the code before the cure: the stake taken over is still not returned', { timeout: 170000, skip: OLD ? false : 'ARENA_OLD_TREE is not set: no tree with the code before the cure' }, () => run({ old: OLD_SEATS, takeOver: true }));

test('seven seats, control: without the taking over the held stake is returned', { timeout: 170000 }, () => run({ takeOver: false }));
