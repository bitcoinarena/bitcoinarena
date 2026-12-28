// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO SATS MOVE FOR AN ENTRY THAT CANNOT BE MADE (kanban #7803): in a round that locks to its seats' own keys there is no claim key, and the page's
// entry, first built after the lock, was refused for want of one - the whole stake locked, no entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from './entry-before-lock-fixture.mjs';
import { entryChoice, buildChosenEntry } from '../src/entry-before-lock.js';
import { entryFor, fillEntry, playerFor, roundPays, roundLocks } from '../src/join.js';
import { encodeEntryContract, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { namedClaims } from '../../arena-protocol/src/arena-lock.js';
import * as H from '../src/head-to-head.js';
import { toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { pageFunction } from './page-script.js';

const zeros = '00'.repeat(32);
/** Choice and build of one way, from a counted random source; `how` over what the build is given. */
async function built(way, { round = null, how = {}, choice = {} } = {}) {
  const w = F.WAYS[way], r = round || F.roundOf(w.game, w.more), random = F.counted();
  const joinAs = await entryChoice(r, { ...w.choice, ...F.keys, random, ...choice });
  return { round: r, joinAs, built: buildChosenEntry(joinAs, r, { seed: F.seed, curve: F.curve, random, stake: F.stake, claimKey: F.claimKey, donationMsat: 0n, playerOrder: w.playerOrder || 0, frontendPk: F.frontendPk, ...how }) };
}
// a run's session names itself later (client.js)
const whole = (way, e) => (way === 'run' ? { ...e, roundId: F.fill(7), sessionPubkey: F.fill(0x55) } : e);

// sha256 of the entry's bytes as the page made them at c379a4becd, after the lock, for these inputs
const BEFORE = {
  asked: '69a8cb0f4edafc20b3873036b96a52b3570c91d680c98f88abb4e71e471b55fc',
  move: '516df45efb92d90725efb02960bac9cab4dec2c39d84b18a568be16c35f5fc5f',
  pick: '2471d4b55021c723d4ae3715b0b61b8237d991275f90a1d832cf31ab5ec61ce3',
  run: 'd7039cba66e900ff8a531a67e064059e82dd8703a2be17000f840786d41498a6',
};
for (const way of Object.keys(F.WAYS)) {
  test(`#7803 ${way}: with an attested claim key the entry has the bytes it had`, async () => {
    const { round, built: b } = await built(way);
    const entry = whole(way, fillEntry(b, { stakeLock: F.lockOf(round), ...F.WAYS[way].late }));
    assert.equal(toHex(sha256(encodeEntryContract(entry))), BEFORE[way]);
  });

  test(`#7803 ${way}: a round that locks to its seats' own keys names 32 zero bytes, needs no claim key and takes none`, async () => {
    const { game, more } = F.WAYS[way], round = F.roundOf(game, { ...more, named: true });
    assert.equal(namedClaims(round), true);
    const { built: b } = await built(way, { round, how: { claimKey: null } });
    const bytes = encodeEntryContract(whole(way, fillEntry(b, { stakeLock: F.lockOf(round), ...F.WAYS[way].late })));
    const back = decodeEntryContract(bytes);
    assert.equal(toHex(back.claimKeyAttestationRef), zeros);
    assert.equal(toHex(encodeEntryContract(back)), toHex(bytes));
    await assert.rejects(built(way, { round }), /has no claim key, and one was handed in/);
  });

  test(`#7803 ${way}: without an attested claim key, where one is needed, nothing is built`, () =>
    assert.rejects(built(way, { how: { claimKey: null } }), /no claim key has its seats' attestation/));
}

test('#7803 the lock is still checked when it is filled in, and another lock goes into the same build', async () => {
  const { round, built: b } = await built('run'), lock = F.lockOf(round);
  assert.throws(() => fillEntry(b, {}), /no lock was made/);
  assert.throws(() => fillEntry(b, { stakeLock: { ...lock, outpoint: { txid: F.fill(0), outIdx: 0n } } }), /no lock was made/);
  assert.throws(() => fillEntry(b, { stakeLock: { ...lock, fields: { paymentImage: { bytes: F.fill(2, 33) } } } }), /not to this stake's point/);
  assert.throws(() => fillEntry(b, { stakeLock: { ...lock, feeLock: { ...lock.feeLock, fields: { ...lock.feeLock.fields, amountMsat: 1n } } } }), /fee lock holds 1 msat/);
  const free = buildChosenEntry({ way: 'run' }, F.roundOf('tally', { stakeMsat: 0n }), { seed: F.seed, curve: F.curve, random: F.counted() });
  assert.throws(() => fillEntry(free, { stakeLock: lock }), /no lock for its entry to name/);
  assert.equal(toHex(fillEntry(free).stakeLockOutpoint.txid), zeros);
  const first = fillEntry(b, { stakeLock: lock }), again = fillEntry(b, { stakeLock: { ...lock, outpoint: { txid: F.fill(0xd9), outIdx: 0n } } });
  assert.equal(toHex(again.stakeLockOutpoint.txid), 'd9'.repeat(32));
  assert.deepEqual({ ...again, stakeLockOutpoint: 0 }, { ...first, stakeLockOutpoint: 0 });
  assert.equal(toHex(b.entry.stakeLockOutpoint.txid), zeros, 'the build itself holds no lock');
});

test('#7803 a choice no entry can be made of is refused, and "nothing was locked" is said only when nothing was', async () => {
  const asked = F.WAYS.asked.choice.asked, no = (choice, why) => assert.rejects(entryChoice(F.roundOf('rps'), { ...F.keys, random: F.counted(), ...choice }), why);
  await no({ asked: { ...asked, commit: '52'.repeat(31) } }, /a commit is exactly 32 bytes \(31 asked\)/);
  await no({ asked: { ...asked, pick: 0 } }, /a commit or a pick, not both/);
  await no({ asked: { ...asked, stakeSats: 900 } }, /named a stake of 900 sat; this round stakes 1000 sat - nothing was locked$/);
  await no({ asked: { ...asked, stakeSats: 900 }, lockKept: true }, /this round stakes 1000 sat$/);
  await no({ hiding: { move: 256 } }, /a move is a byte/);
  const without = { newKey: async () => { throw new Error('no Ed25519'); }, orderKey: async () => { throw new Error('no Ed25519'); } };
  await no({ chosen: { pick: 1, limitPrice: 60000 }, ...without }, /cannot make the Ed25519 key an order is cancelled with/);
  // no mark is checked against a pick's or a move's key: those go in without one, as before
  for (const c of [{ chosen: { pick: 1 } }, { hiding: { move: 1 } }]) assert.equal(toHex((await entryChoice(F.roundOf('rps'), { ...c, ...without, random: F.counted() })).sessionPubkey), '01'.repeat(32));
});

// THE PAGE'S OWN JOIN, from the round it has read to the entry it hands out, over the real rules above; wallet, seats and federation are stubs that count.
const PAGE = process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), TEXT = readFileSync(PAGE, 'utf8');
const slice = (from, to) => { const a = TEXT.indexOf(from), b = TEXT.indexOf(to, a); assert.ok(a > 0 && b > a, from); return TEXT.slice(a, b); };
const JOIN = slice('      const pays = ARENACLIENT.roundPays(named.round);\n', '      window.ARENA_CHAIN = named.chain;');
const store = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const RID = '07'.repeat(32), quiet = { log() {}, warn() {}, error() {} };

async function join(way, { round = null, claimKey = F.claimKey, kept = null, choice = {}, pocket = false, sent = [] } = {}) {
  const w = F.WAYS[way], moved = [], c = { ...w.choice, ...choice };
  const named = { round: round || F.roundOf(w.game, { ...w.more, named: true }), roundIdHex: RID, nodes: ['https://seat.example'], federation: 'fed1', chain: {} };
  const player = playerFor(named.round, { seed: F.seed, curve: F.curve, order: w.playerOrder || 0 });
  const thisJoin = { round: RID, state: 'joining' }, lock = F.lockOf(named.round);
  const wallet = { balanceMsat: async () => 0n, receiveEcash: async () => '{}' };
  const window = {
    ARENA_JOIN: thisJoin, ARENA_CURVE: F.curve, sessionStorage: store(), ArenaText: { say() {} }, ARENA_PLACED_IDS: new Set(), ARENA_LINK_LOADS_FIRST: async () => false,
    ARENA_STAKE_ASKED: c.asked ? { ...c.asked, round: RID } : null, ARENA_ORDER_SESSION_KEY: F.keys.orderKey, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }),
    ARENA_WALLET_BALANCE: { parts: [], merging: 5 }, ARENA_MERGE_NOW: async () => { moved.push('merge'); }, ARENA_EXCHANGE_INTO: async () => { moved.push('exchange'); return { ok: false, why: 'none' }; },
    ARENA_FED_KEYS_OF: () => null, ARENA_LOBBY_ROWS: [], ARENA_ASKED_STAKE_PROOF: async () => null, ARENA_H2H_LEAD_MS: () => 0,
    ...(pocket ? { ARENA_POCKET: { fund: async () => { moved.push('pocket'); return { ok: true, amountMsat: 1n }; }, spent: async () => ({}) } } : {}),
  };
  const C = {
    toHex, fromHex, roundPays, roundLocks, namedClaims, entryChoice, buildChosenEntry, fillEntry, entryFor,
    hiddenMove: H.hiddenMove, moveCommitment: H.moveCommitment,
    savedLock: () => kept, keptLockUse: (k) => (k ? { use: 'reuse', kept: k } : { use: 'new' }), joinFundingPlan: () => ({ coveredBy: 'merge', mergeFirst: ['ab'], askEarly: false }),
    checkedCensusFor: () => [], ledgerFederations: () => ['cd'.repeat(32)], federationStatus: async ({ federationIdHex: f }) => (f.startsWith('cd') ? { status: 'DRAINING', successorId: toHex(F.roundOf(w.game).federationId), invite: 'x' } : { status: 'ok' }),
    migratePlayerWallet: async () => { moved.push('succession'); return { moved: 0n, state: 'moved' }; }, playerWallet: async () => wallet, locksForRound: async () => ({}), oneRoundNeedMsat: () => 1n, encodeRoundContract: () => new Uint8Array(1),
    fundPlayerWallet: async () => { moved.push('deposit'); }, notSpendableYet: () => false, takeSeatedList: async () => {}, roundEndMs: () => Date.now() + 60000,
    awaitAttestedClaimKey: async () => claimKey, stakeFor: async () => F.stake, sharesNeededFor: () => 1, postHandout: async () => ({ ok: true, accepted: 7, refused: [] }), bindsIdentity: () => true,
    marketForRound: () => null, chooseDonation: () => ({ bps: 0, donationMsat: 0n }), isLateJoinRound: () => false, lockLine: () => '', saveCollect: () => true, askedEntryVerdict: () => ({ ok: true, held: 1, needed: 1 }),
    lockStake: async () => { moved.push('LOCK'); return { ...lock, feeGate: {} }; }, lateJoinTick: () => ({ joinTick: 40, atMs: null }), entryUnlocks: () => [], pickRecord: () => ({}), orderPlacedSeats: () => 1,
    entryId: () => F.fill(9), submitPick: async (x) => { sent.push(x.entry); return { ok: true, entries: [{ status: 201 }], entryId: '09'.repeat(32) }; }, fetchDonationSet: async () => ({ ok: false, why: 'none' }),
  };
  const nothing = () => null, params = {
    window, ARENACLIENT: C, named, player, seed: F.seed, random: F.counted(), thisJoin, console: quiet, roundWithId: named.round, vault: store, hiddenFor: () => c.hiding || null, pickFor: () => c.chosen || null,
    donationBps: () => 200, confirmedMarkets: nothing, pageFrontendPk: () => F.frontendPk, clockWrong: nothing, noHomeFor: nothing, hosterWord: async () => {}, clockWord: async () => {}, askHosters: nothing, moreSeatsBeforeStake: async () => false,
    prepRound: () => ({ signer: Promise.resolve({ signerNodes: [F.fill(1)], agreed: 1 }) }), ROUND_PREP: new Map(), takeStake: async () => null, prepStake: nothing, pocketKept: nothing, pocketProof: async (a, b, e, p) => p,
    readPicks: () => [], rememberPick: nothing, rememberHidden: nothing, forgetHidden: nothing, document: { getElementById: nothing, createElement: () => ({ style: {}, setAttribute() {} }), body: { appendChild() {} } },
    location: { search: '', hostname: 'localhost' }, marketNotOpen: nothing, marketClosing: nothing, clockSaid: nothing, seatsAheadMs: async () => 0, pageEd25519Verify: nothing, showDepositOffer: nothing, lockBeforeEntry: async () => ({ ok: true }),
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (ms > 1000) t.unref(); return t; },
  };
  named.round.entryCloseMs = BigInt(Date.now() + 600000);
  const run = pageFunction(PAGE, Object.keys(params), [JOIN], '})();', 'return (async () => { ');
  let threw = null; try { await run(...Object.values(params)); } catch (e) { threw = e; }
  await new Promise((go) => setImmediate(go));
  return { moved, threw, sent: window.ARENA_ENTRY || sent[0] || null, refused: window.ARENA_JOIN_REFUSED || (window.ARENA_STAKE_DONE && !window.ARENA_STAKE_DONE.ok && window.ARENA_STAKE_DONE.why) || null, window };
}

const badBuild = () => ({ ...F.claimKey, ref: F.fill(0) });   // a claim key with no attestation, which only the build looks at here
for (const way of Object.keys(F.WAYS)) {
  test(`#7803 the page, ${way}: an entry that can be made moves the sats, locks once and goes out with the lock filled in`, async () => {
    const got = await join(way);
    assert.equal(got.threw, null); assert.equal(got.refused, null);
    assert.deepEqual(got.moved, ['succession', 'merge', 'exchange', 'deposit', 'LOCK']);
    assert.equal(toHex(got.sent.stakeLockOutpoint.txid), 'd8'.repeat(32)); assert.equal(toHex(got.sent.claimKeyAttestationRef), zeros);
  });
  test(`#7803 the page, ${way}: an entry that cannot be made moves nothing and locks nothing`, async () => {
    for (const pocket of [false, true]) {
      const got = await join(way, { round: F.roundOf(F.WAYS[way].game, F.WAYS[way].more), claimKey: badBuild(), pocket });
      assert.deepEqual(got.moved, []); assert.match(got.refused, /no claim key has its seats' attestation/);
      assert.equal(got.sent, null); assert.equal(got.window.ARENA_ORDER_BUSY_UNTIL, 0); assert.equal(got.window.ARENA_STAKE_ASKED, null, 'the next tap does not take the refused stake up again');
    }
  });
}
test('#7803 the page: a choice that cannot go in is refused at the press, before the first question to a seat', async () => {
  const got = await join('asked', { choice: { asked: { ...F.WAYS.asked.choice.asked, stakeSats: 900 } } });
  assert.deepEqual(got.moved, []); assert.match(got.refused, /nothing was locked$/); assert.equal(got.window.ARENA_JOIN_FEES, undefined);
});
test('#7803 the page: a lock kept from before a reload is filled into the entry, and no sats move', async () => {
  const kept = { stake: F.stake, lock: F.lockOf(F.roundOf('tally')) }, got = await join('run', { kept });
  assert.deepEqual(got.moved, []); assert.equal(toHex(got.sent.stakeLockOutpoint.txid), 'd8'.repeat(32));
});
