// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// NO SATS MOVE FOR AN ENTRY THAT CANNOT BE MADE (kanban #7803): in a round that locks to its seats' own keys there is no claim key, and the page's
// entry, first built after the lock, was refused for want of one - the whole stake locked, no entry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from './entry-before-lock-fixture.mjs';
import { joinPress, entryChoice, buildChosenEntry } from '../src/entry-before-lock.js';
import { entryFor, fillEntry, joinFromQuery, keepRoundContract, playerFor, roundPays, roundLocks, stakeOf } from '../src/join.js';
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

test('#7803 a join holds one choice, the first given: one left over from another press neither goes in nor sets a rule for it', () => {
  const at = { round: '07'.repeat(32) }, asked = { ...at, session: 'a' }, hiding = { ...at, move: 1 }, chosen = { ...at, pick: 1 }, held = (p) => ['asked', 'hiding', 'chosen'].filter((k) => joinPress(p, at.round)[k]);
  assert.deepEqual([held({ asked, hiding, chosen }), held({ hiding, chosen }), held({ asked, chosen }), held({ chosen }), held({})], [['asked'], ['hiding'], ['asked'], ['chosen'], []]);
});

// THE PAGE'S OWN JOIN, from the round it has read to the entry it hands out, over the real rules above; wallet, seats and federation are stubs that count.
const PAGE = process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), TEXT = readFileSync(PAGE, 'utf8');
const slice = (from, to) => { const a = TEXT.indexOf(from), b = TEXT.indexOf(to, a); assert.ok(a > 0 && b > a, from); return TEXT.slice(a, b); };
// the whole join, from the press; it stops where the run's session takes the entry over
const JOIN = slice('    async function joinTheRoundIfOneWasNamed() {', '      window.ARENA_CHAIN = named.chain;');
const EXPIRY_AT = slice('    window.ARENA_ORDER_EXPIRY_AT = ', '\n    };') + '\n    };';
const SOLD = {};   // what the round's game sells (its manifest): the unlocks are looked up in it
const store = (o = {}) => { const m = new Map(Object.entries(o)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
const POSTS = new Map([['https://seat.example', Promise.resolve()]]), RID = '07'.repeat(32), beat = () => new Promise((go) => setImmediate(go));
const pressOf = (c) => ({ asked: c.asked ? { ...c.asked, round: RID } : null, hiding: c.hiding ? { ...c.hiding, round: RID } : null, chosen: c.chosen ? { ...c.chosen, round: RID } : null });

/**
 * One join. `on`: what happens elsewhere in the page while the join waits, by the wait's name (read, core, choice, seats, handout, last, items), called with the window.
 * `read`: the join's own joinFromQuery, else a round of its own. `slow`: ms the wallet's opening and each question to the seats take.
 */
async function join(way, { round = null, claimKey = F.claimKey, kept = null, choice = {}, pocket = false, on = {}, read = null, session = {}, build = buildChosenEntry, pocketKept = async () => null, slow = null } = {}) {
  const w = F.WAYS[way], moved = [], sent = [], handed = [], collects = [], logs = [], locked = [], steps = [], c = { ...w.choice, ...choice }, press = pressOf(c), t0 = performance.now();
  const named = { round: { ...(round || F.roundOf(w.game, { ...w.more, named: true })), entryCloseMs: BigInt(Date.now() + 600000) }, roundIdHex: RID, nodes: ['https://seat.example'], federation: 'fed1', chain: {} };
  const during = async (step) => { steps.push(step); if (on[step]) { const f = on[step]; delete on[step]; return f(window); } }, seats = (ms = slow && slow.seats) => (ms ? new Promise((go) => setTimeout(go, ms)) : beat());
  let open = null;
  const wallet = { balanceMsat: async () => 0n, receiveEcash: async () => '{}' }, say = (...a) => { logs.push(a.join(' ')); };
  const window = {
    ARENA_JOIN: { round: RID, state: 'joining' }, ARENA_CURVE: F.curve, sessionStorage: store(session), ArenaText: { say() {} }, ARENA_PLACED_IDS: new Set(), ARENA_LINK_LOADS_FIRST: async () => false,
    ARENA_STAKE_ASKED: press.asked, ARENA_HIDDEN_CHOSEN: press.hiding, ARENA_PICK_CHOSEN: press.chosen, ARENA_ORDER_SESSION_KEY: F.keys.orderKey, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }),
    ARENA_WALLET_BALANCE: { parts: [], merging: 5 }, ARENA_MERGE_NOW: async () => { moved.push('merge'); }, ARENA_EXCHANGE_INTO: async () => { moved.push('exchange'); return { ok: false, why: 'none' }; },
    ARENA_FED_KEYS_OF: () => null, ARENA_LOBBY_ROWS: [], ARENA_ASKED_STAKE_PROOF: async () => null, ARENA_H2H_LEAD_MS: () => 0,
    ...(pocket ? { ARENA_POCKET: { framedKeys: async () => false, fund: async () => { moved.push('pocket'); return { ok: true, amountMsat: 1n }; }, spent: async () => ({}) } } : {}),
  };
  if (on.core) Object.assign(window, { ARENA_LOAD_CORE: async (hash) => { await during('core'); await beat(); steps.push('loaded ' + hash); }, ARENA_USE_CORE: (hash) => { steps.push('taken ' + hash); return { ok: true }; } });
  if (on.items) Object.assign(window, { ARENA_ITEMS_MANIFEST_OF: () => SOLD, ARENA_ITEMS_FOR_ENTRY: async () => (await during('items')) || [] });
  new Function('window', EXPIRY_AT)(window);
  const C = {
    toHex, fromHex, roundCoreHex: () => 'core', roundPays, roundLocks, namedClaims, joinPress, entryChoice, buildChosenEntry: build, fillEntry, entryFor, hiddenMove: H.hiddenMove, moveCommitment: H.moveCommitment,
    joinFromQuery: async (q) => { const n = read ? await read(q) : named; n.nodes = named.nodes; n.federation = 'fed1'; await during('read'); return n; }, inviteNamesFederation: () => true, tabSeed: () => F.seed, seedOrigin: () => 'minted', playerFor, donationNotedState: () => null,
    holdJoin: () => {}, joinOver: () => () => true, savedLock: () => kept, keptLockUse: (k) => (k ? { use: 'reuse', kept: k, ...k.as } : { use: 'new' }), joinFundingPlan: () => ({ coveredBy: 'merge', mergeFirst: ['ab'], askEarly: false }),
    checkedCensusFor: () => [], ledgerFederations: () => ['cd'.repeat(32)], federationStatus: async ({ federationIdHex: f }) => (f.startsWith('cd') ? { status: 'DRAINING', successorId: toHex(F.roundOf(w.game).federationId), invite: 'x' } : { status: 'ok' }),
    migratePlayerWallet: async () => { moved.push('succession'); return { moved: 0n, state: 'moved' }; }, locksForRound: async () => ({}), oneRoundNeedMsat: () => 1n, encodeRoundContract: () => new Uint8Array(1),
    playerWallet: () => open || (steps.push('open'), open = (slow ? seats(slow.open) : beat()).then(() => wallet)),   // one client per wallet, as page-lock.js keeps it
    fundPlayerWallet: async () => { await C.playerWallet(); moved.push('deposit'); }, notSpendableYet: () => false, takeSeatedList: async () => {}, roundEndMs: () => Date.now() + 60000,
    awaitAttestedClaimKey: async () => { await seats(); return claimKey; }, stakeFor: async () => F.stake, sharesNeededFor: () => 1, postHandout: async (s, n, { out }) => { out.posted = POSTS; await during('handout'); await seats(); return { ok: true, accepted: 7, refused: [] }; }, bindsIdentity: () => true,
    marketForRound: () => null, chooseDonation: () => ({ bps: 0, donationMsat: 0n }), isLateJoinRound: () => false, lockLine: () => '', saveCollect: (s, x) => { collects.push(x); return true; }, askedEntryVerdict: () => ({ ok: true, held: 1, needed: 1 }),
    lockStake: async (x) => { moved.push('LOCK'); locked.push(x.round); steps.push(`lock after ${Math.round(performance.now() - t0)} ms`); return { ...F.lockOf(x.round), feeGate: {} }; }, lateJoinTick: () => ({ joinTick: 40, atMs: null }), entryUnlocks: (e, sold) => (sold === SOLD ? (e.items || []).map((x) => x.itemId) : []), pickRecord: () => ({}), orderPlacedSeats: () => 1,
    entryId: () => F.fill(9), submitPick: async (x) => { sent.push(x.entry); handed.push(x.handedOut); if (x.stakeLock.onHeld) { x.stakeLock.onHeld(1); x.stakeLock.onCommitted('09'.repeat(32)); } return { ok: true, entries: [{ status: 201 }], entryId: '09'.repeat(32) }; }, markLockCommitted: () => {}, seatClockAheadMs: () => 0, h2hLockRecheck: async () => null, fetchDonationSet: async () => { await during('seats'); return { ok: false, why: 'none' }; },
  };
  const nothing = () => null, params = {
    window, ARENACLIENT: C, console: { log: say, warn: say, error: say }, vault: store, askClock: (n) => { n.clockAsked = true; }, clockWord: () => during('last'), warmTheSession: nothing,
    donationBps: () => 200, pageFrontendPk: () => F.frontendPk, clockWrong: nothing, noHomeFor: nothing, hosterWord: async () => {}, askHosters: nothing, moreSeatsBeforeStake: async () => false,
    prepRound: () => ({ signer: seats().then(() => ({ signerNodes: [F.fill(1)], agreed: 1 })) }), ROUND_PREP: new Map(), takeStake: async () => null, prepStake: nothing, pocketKept, pocketProof: async (a, b, e, p) => p,
    readPicks: () => [], rememberPick: nothing, rememberHidden: nothing, forgetHidden: nothing, document: { getElementById: nothing, createElement: () => ({ style: {}, setAttribute() {} }), body: { appendChild() {} } },
    location: { search: '?round=' + RID, hostname: 'localhost', pathname: '/' }, history: { replaceState: () => steps.push('address') }, marketNotOpen: nothing, marketClosing: nothing, clockSaid: nothing, seatsAheadMs: async () => 7000, orderAheadMs: async () => 7000,   // #7538: the seats' signed time an order with an end asks for before its lock
    pageEd25519Verify: nothing, showDepositOffer: nothing, lockBeforeEntry: async () => ({ ok: true }),
    // the browser's: the first bytes a join draws are drawn as its choice is settled
    crypto: { subtle: crypto.subtle, getRandomValues: (a) => { if (on.choice) { const f = on.choice; delete on.choice; f(window); } return crypto.getRandomValues(a); } },
    pickFor: (id) => { const x = window.ARENA_PICK_CHOSEN; return x && x.round === id ? x : null; }, hiddenFor: (id) => { const x = window.ARENA_HIDDEN_CHOSEN; return x && x.round === id ? x : null; }, confirmedMarkets: nothing,   // read by the page before kanban #7803
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (ms > 1000) t.unref(); return t; },
  };
  const run = pageFunction(PAGE, Object.keys(params), [JOIN], '\n    }\n    return joinTheRoundIfOneWasNamed();');
  let threw = null, done; try { done = await run(...Object.values(params)); } catch (e) { threw = e; }
  await beat();
  return { moved, handed, collects, threw, done, logs, locked, steps, press, sent: window.ARENA_ENTRY || sent[0] || null, refused: window.ARENA_JOIN_REFUSED || null, window };
}

/** The lobby's end of that join: its own lines, from the join's answer to the state its tile shows. */
const END = slice('          joinTheRoundIfOneWasNamed()\n            .then(', "          return answer(true, 'started');");
async function endOf({ window, done, threw }, join = window.ARENA_JOIN) {
  const nothing = () => {}, params = { window, join, id: RID, back: '', next: false, link: false, holdUntilMs: 0, ARENACLIENT: {}, console: { log() {}, error() {} }, location: { pathname: '/' }, history: { replaceState: nothing },
    joinTheRoundIfOneWasNamed: async () => { if (threw) throw threw; return done; }, balanceAfterStake: nothing, readMarketOutcomes: async () => {}, moveOnIfMissed: nothing, refuse: (why) => Object.assign(join, { state: 'refused', why }) };
  pageFunction(PAGE, Object.keys(params), [END], '')(...Object.values(params)); await beat(); await beat();
  return { state: join.state, stage: join.stage, why: join.why };
}
const badBuild = () => ({ ...F.claimKey, ref: F.fill(0) });   // a claim key with no attestation, which only the build looks at here
for (const way of Object.keys(F.WAYS)) {
  test(`#7803 the page, ${way}: an entry that can be made moves the sats, locks once and goes out with the lock filled in`, async () => {
    const got = await join(way);
    assert.equal(got.threw, null); assert.equal(got.refused, null, got.refused);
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

// WHAT ANOTHER PRESS DOES TO A JOIN THAT WAITS: nothing. It goes in as it was pressed.
const ORDER = { pick: 1, limitPrice: 60000, orderIndex: 3, stakeMsat: '200000' }, OTHER = { round: RID, pick: 0, limitPrice: 40000, orderIndex: 4, stakeMsat: '700000' };
const asPressed = (got) => { assert.equal(got.threw, null); assert.equal(got.refused, null, got.refused); assert.deepEqual([got.sent.pick, got.sent.limitPrice, got.sent.stakeMsat, stakeOf(got.locked[0])], [1, 60000, 200000n, 200000n]);
  assert.equal(toHex(got.sent.playerPubkey), toHex(playerFor(F.roundOf('updown'), { seed: F.seed, curve: F.curve, order: 3 }).pubkey)); };
for (const wait of ['read', 'choice', 'seats', 'handout', 'last']) {
  test(`#7803 the page, wait "${wait}": a second order of the round leaves the first one's pick, price, amount and number as they were`, async () => {
    asPressed(await join('pick', { choice: { chosen: ORDER }, on: { [wait]: (window) => { window.ARENA_PICK_CHOSEN = OTHER; } } }));
  });
  test(`#7803 the page, wait "${wait}": an order whose choice is cleared stakes its own amount, not the round's`, async () => {
    asPressed(await join('pick', { choice: { chosen: ORDER }, on: { [wait]: (window) => { window.ARENA_PICK_CHOSEN = null; } } }));
  });
}
test('#7803 the page: two joins of one round with their own amounts lock and enter each its own', async () => {
  const kept = { ...F.roundOf('updown', { named: true }), entryCloseMs: BigInt(Date.now() + 600000), nodes: [] }; keepRoundContract(RID, kept);
  const read = () => joinFromQuery(`?round=${RID}&node=https://seat.example,https://seat2.example&bond=https://seat.example/bond`, { fetcher: async () => { throw new Error('no net'); }, kept: true });
  let second = null;
  const first = await join('pick', { read, choice: { chosen: ORDER }, on: { handout: async () => { second = await join('pick', { read, choice: { chosen: OTHER } }); } } });
  asPressed(first);
  assert.deepEqual([second.refused, second.sent.stakeMsat, stakeOf(second.locked[0])], [null, 700000n, 700000n]);
});
test('#7803 the page: a join given up during its last wait before the lock locks nothing and enters nothing', async () => {
  for (const way of Object.keys(F.WAYS)) { const got = await join(way, { on: { last: (window) => { window.ARENA_JOIN.cancelled = true; } } }); assert.deepEqual(got.moved, ['succession', 'merge', 'exchange', 'deposit']); assert.deepEqual([got.sent, got.refused], [null, null]); }
});

// A RELOAD ONTO A LOCK MADE BEFORE: the entry made before goes out again, whatever a new one would say
const noManifest = () => { throw new Error('the game of this round is not known yet'); }, keptLock = () => ({ stake: F.stake, lock: F.lockOf(F.roundOf('tally')) });
const asKept = (e) => JSON.stringify(e, (k, v) => (v instanceof Uint8Array ? { u8: toHex(v) } : typeof v === 'bigint' ? { big: String(v) } : v));
test('#7803 the page: a kept run entry goes out as it was while no new one can be built', async () => {
  const { round, built: b } = await built('run'), was = fillEntry(b, { stakeLock: F.lockOf(round), joinTick: 11 });
  const got = await join('run', { kept: keptLock(), build: noManifest, session: { ['arena.entry.' + RID]: asKept(was) } });
  assert.deepEqual([got.refused, got.moved], [null, []]); assert.deepEqual(got.sent, was);
});
test('#7803 the page: an entry the wallet frame kept goes out as it was while no new one can be built', async () => {
  for (const [way, keep] of [['asked', {}], ['move', { salt: '55'.repeat(32), key: '53' }], ['pick', { key: '54' }]]) {
    const { round, built: b } = await built(way), was = fillEntry(b, { stakeLock: F.lockOf(round), ...F.WAYS[way].late });
    const got = await join(way, { kept: keptLock(), build: noManifest, pocketKept: async () => ({ entry: was, keep }) });
    assert.deepEqual([got.threw, got.refused, got.moved], [null, null, []]); assert.equal(got.sent, was);
  }
});
test('#7803 the page: with a kept lock and no entry kept, one that cannot be built is refused by its reason', async () => {
  for (const way of Object.keys(F.WAYS)) {
    const got = await join(way, { kept: keptLock(), build: noManifest, on: { seats: (window) => { window.ARENA_ORDER_BUSY_UNTIL = 5; } } });
    assert.deepEqual([got.threw, got.sent, got.window.ARENA_ORDER_BUSY_UNTIL], [null, null, 0], way); assert.equal(got.refused, 'the game of this round is not known yet');
  }
});

// THE HOSTED REQUEST: a join answers and clears its own, never a newer one
const NEWER = { ...F.WAYS.asked.choice.asked, commit: '99'.repeat(32), round: RID };
test('#7803 the page: a refused hosted entry is refused by its reason, and a newer request stands', async () => {
  for (const wait of ['read', 'seats']) {
    const got = await join('asked', { round: F.roundOf('rps'), claimKey: badBuild(), on: { [wait]: (window) => { window.ARENA_STAKE_ASKED = NEWER; } } });
    assert.equal(got.window.ARENA_STAKE_ASKED, NEWER, wait); assert.match(got.refused, /no claim key has its seats' attestation/); assert.equal(got.window.ARENA_STAKE_DONE.asked, got.press.asked); assert.deepEqual(got.moved, []);
  }
});
test('#7803 the page: a hosted entry goes in with its own commitment, and a newer request stands', async () => {
  const got = await join('asked', { on: { handout: (window) => { window.ARENA_STAKE_ASKED = NEWER; } } });
  assert.equal(toHex(got.sent.commit), F.WAYS.asked.choice.asked.commit); assert.equal(got.window.ARENA_STAKE_ASKED, NEWER); assert.deepEqual([got.window.ARENA_STAKE_DONE.why, got.window.ARENA_STAKE_DONE.ok, got.window.ARENA_STAKE_DONE.asked], [undefined, true, got.press.asked]);
});
// `ARENA_JOIN` at the seats' wait: another round's join, which gives this one up, or only a refusal of a second press, beside which this join goes on
test('#7803 the page: a join says its refusal while it goes on, also when a second press was refused meanwhile', async () => {
  const got = await join('pick', { round: F.roundOf('updown'), claimKey: badBuild(), on: { seats: (window) => { window.ARENA_JOIN = { round: RID, state: 'refused' }; window.ARENA_ORDER_BUSY_UNTIL = 5; } } });
  assert.match(got.refused, /attestation/); assert.equal(got.window.ARENA_ORDER_BUSY_UNTIL, 0);
});
test('#7803 the page: a join that is no longer the page\'s own says its refusal to nobody else', async () => {
  const other = { round: 'aa'.repeat(32), state: 'joining' }, got = await join('pick', { round: F.roundOf('updown'), claimKey: badBuild(), on: { handout: null, seats: (window) => { window.ARENA_JOIN.cancelled = true; window.ARENA_JOIN = other; window.ARENA_ORDER_BUSY_UNTIL = 5; } } });
  assert.deepEqual([got.refused, got.window.ARENA_ORDER_BUSY_UNTIL, other.state], [null, 5, 'joining']);
});

test('#7803 the page: the order goes out with its end on the seats\' clock, a life counted from when its entry is made', async () => {
  const at = Date.now() + 90000, got = await join('pick', { choice: { chosen: { ...ORDER, orderExpiryMs: at } } });
  assert.equal(got.sent.orderExpiryMs, BigInt(at + 7000));
  const lives = await join('pick', { choice: { chosen: { ...ORDER, orderExpiryMs: 5, orderLifeMs: 60000 } } }), left = Number(lives.sent.orderExpiryMs) - 7000 - Date.now();
  assert.ok(left > 55000 && left <= 60000, `${left} ms`);
  assert.equal((await join('pick', { choice: { chosen: ORDER } })).sent.orderExpiryMs, 0n);
});

test('#7803 the page: the wallet opens beside the questions to the seats, and a join refused before its entry ends its funding by name, said only in the console', async () => {
  const good = await join('run'); assert.ok(good.steps.indexOf('open') < good.steps.indexOf('handout'), good.steps.join());
  const strays = [], stray = (e) => strays.push(e); process.on('unhandledRejection', stray);
  const got = await join('run', { round: F.roundOf('tally'), claimKey: badBuild() }); await beat(); await beat(); process.off('unhandledRejection', stray);
  assert.match(got.logs.join('\n'), /the join ended before its entry was made/); assert.match(got.refused, /attestation/); assert.deepEqual([strays, got.moved], [[], []]);
});

// THE END OF A JOIN IS SAID FROM ITS OWN RESULT: another press, or an earlier order of the round, has its own choice and result in the page's globals
test('#7803 the lobby: a placed order is shown by its own label, and a choice made while it went in stands', async () => {
  for (const [way, at, stage] of [['pick', 'ARENA_PICK_CHOSEN', "picked 'Yes'"], ['move', 'ARENA_HIDDEN_CHOSEN', 'move hidden']]) {
    const newer = { round: RID, pick: 0, label: 'No', move: 2 }, choice = way === 'pick' ? { chosen: { ...F.WAYS.pick.choice.chosen, label: 'Yes' } } : {};
    const got = await join(way, { choice, on: { handout: (window) => { window[at] = newer; } } });
    assert.deepEqual(await endOf(got), { state: 'picked', stage, why: undefined }); assert.equal(got.window[at], newer);
    const alone = await join(way, { choice }); assert.equal((await endOf(alone)).stage, stage); assert.equal(alone.window[at], null);
  }
});
test('#7803 the lobby: a refused second order or move is said as refused, although an earlier one of the round went in', async () => {
  for (const way of ['pick', 'move']) {
    const got = await join(way, { round: F.roundOf(F.WAYS[way].game), claimKey: badBuild(), on: { read: (window) => { window.ARENA_PICKED = { round: RID, pick: 1, state: 'placed' }; window.ARENA_HIDDEN = { round: RID, move: 1 }; } } });
    const end = await endOf(got); assert.equal(end.state, 'refused', way); assert.match(end.why, /attestation/);
  }
});

// A JOIN GIVEN UP FOR ANOTHER ROUND'S runs on to its next look: what the page holds is the new join's by then
const NEXT = Object.fromEntries(['ROUND', 'PAGE_CORE_ROUND', 'GIVEN_ROUND', 'NODES', 'ENTRY', 'ENTRY_ROUND', 'ITEM_UNLOCKS', 'LATE_AT_MS'].map((k) => ['ARENA_' + k, 'next ' + k]));
const giveUp = (window) => { window.ARENA_JOIN.cancelled = true; Object.assign(window, NEXT); };
const nextOnes = (window) => Object.fromEntries(Object.keys(NEXT).map((k) => [k, window[k]]));
test('#7803 the page: a join given up while its round or its core was read leaves the next join\'s round alone', async () => {
  for (const way of Object.keys(F.WAYS)) assert.deepEqual(nextOnes((await join(way, { on: { read: giveUp } })).window), NEXT, way);
  const old = () => ({ ...F.roundOf('tally'), protocolVersion: 39 }), again = { core: () => { again.core = giveUp; } };   // an in-page run waits for its core twice
  for (const on of [{ core: giveUp }, again]) { const got = await join('run', { round: old(), on }); assert.equal(on.core, undefined); assert.deepEqual(nextOnes(got.window), NEXT); }
});
test('#7803 the page: a join of a round already staked, given up meanwhile, leaves the next join\'s round and address alone', async () => {
  const kept = { ...keptLock(), as: { use: 'staked', why: 'its stake is in' } };
  const got = await join('run', { kept, on: { seats: giveUp } }); assert.deepEqual([nextOnes(got.window), got.refused, got.steps.includes('address')], [NEXT, null, false]);
  const stays = await join('run', { kept }); assert.deepEqual([stays.window.ARENA_ROUND, stays.steps.includes('address')], [undefined, true]);
});
test('#7803 the page: a free join given up while it waited for its items leaves the next join\'s entry alone; one that holds a lock goes on', async () => {
  const free = await join('run', { round: F.roundOf('tally', { stakeMsat: 0n }), on: { items: giveUp } }); assert.deepEqual([free.threw, free.moved], [null, []]); assert.deepEqual(nextOnes(free.window), NEXT);
  const paid = await join('run', { on: { items: (window) => { window.ARENA_JOIN.cancelled = true; } } }); assert.equal(toHex(paid.sent.stakeLockOutpoint.txid), 'd8'.repeat(32));
});

// WHAT A RUN TAKES FROM THE PAGE: its items and the website's key go into the entry, and its core is there before it is taken
test('the page: a run\'s entry carries the player\'s items and the website\'s key, and the run starts with those items\' unlocks', async () => {
  const items = [{ itemId: 'ab'.repeat(32) }], got = await join('run', { on: { items: () => items } });
  assert.deepEqual([got.threw, got.refused, got.sent.items, toHex(got.sent.frontendPk)], [null, null, items, toHex(F.frontendPk)]);
  assert.deepEqual(got.window.ARENA_ITEM_UNLOCKS, [items[0].itemId]);
  // after a reload no item is asked for: the entry kept from before names them
  const { round, built: b } = await built('run'), was = fillEntry(b, { stakeLock: F.lockOf(round), joinTick: 11, items });
  const again = await join('run', { kept: keptLock(), session: { ['arena.entry.' + RID]: asKept(was) }, on: { items: () => [] } });
  assert.deepEqual([again.refused, again.sent.items, again.window.ARENA_ITEM_UNLOCKS], [null, items, [items[0].itemId]]);
});
test('the page: an in-page run\'s core is loaded by the round\'s hash before it is taken, also for a run kept over a reload (kanban #5990)', async () => {
  const running = { ...keptLock(), committedTo: '09'.repeat(32), as: { use: 'reuse', resumed: 'running' } };
  for (const kept of [null, running]) {
    const got = await join('run', { round: { ...F.roundOf('tally'), protocolVersion: 39 }, kept, on: { core: () => {} } }), taken = got.steps.indexOf('taken core');
    assert.ok(taken > 0 && got.steps.slice(0, taken).includes('loaded core'), got.steps.join(', '));
    assert.equal(!!got.window.ARENA_RESUME, !!kept);
  }
});

// WHAT ONE STEP OF A JOIN LEAVES FOR A LATER ONE is that join's own: another round's join runs the same steps beside it
test('#7803 the page: an order goes out by its own handout, whatever became of another round\'s', async () => {
  const got = await join('pick', { on: { last: (window) => { window.ARENA_HANDED_OUT = new Map(); window.ARENA_HANDOUT_DONE = Promise.resolve({ ok: false, why: 'too few seats of the other round' }); } } });
  assert.deepEqual([got.refused, got.done.way], [null, 'pick']); assert.equal(got.handed[0], POSTS);
});
test('#7803 the page: the collect record names the round, the seats and the order number of the join that locked', async () => {
  const other = { invite: 'fed2', roundIdHex: 'aa'.repeat(32), seed: F.fill(6), nodes: ['https://other.example'], order: 9, framed: true };
  const { collects: [record, ...more], locked } = await join('pick', { on: { last: (window) => { window.ARENA_LOCK_JOIN = other; } } });
  assert.deepEqual(more, []); assert.equal(record.round, locked[0]); assert.equal(toHex(record.stakeLock.outpoint.txid), 'd8'.repeat(32));
  assert.deepEqual([record.invite, record.roundIdHex, record.seed, record.nodes, record.order, record.framed], ['fed1', RID, F.seed, ['https://seat.example'], F.WAYS.pick.playerOrder, false]);
});
