// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from './entry-before-lock-fixture.mjs';
import { joinPress, entryChoice, buildChosenEntry } from '../src/entry-before-lock.js';
import * as K from '../src/kept-press.js';
import { releaseUntakenEntry, saveLock, lockRecordOf, savedLock, keptLockUse, markLockCommitted, seatCommittedLock, bindLockEntry, changeKeptPress, keptLocks } from '../src/page-lock.js';
import { marketForRound } from '../src/market.js';
import { handoffEntersInGame, handoffHostedRound } from '../src/handoff.js';
import { entryFor, fillEntry, playerFor, roundPays, roundLocks } from '../src/join.js';
import { RESULT_TYPE } from '../../arena-protocol/src/manifest.js';
import { entryId, decodeEntryContract } from '../../arena-protocol/src/contracts.js';
import { namedClaims } from '../../arena-protocol/src/arena-lock.js';
import * as H from '../src/head-to-head.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { pageFunction } from './page-script.js';

// THE PAGE'S OWN JOIN, from the round it has read to the entry it hands out, over the real rules above; wallet, seats and federation are stubs that count.
export const PAGE = process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), TEXT = readFileSync(PAGE, 'utf8');
export const slice = (from, to) => { const a = TEXT.indexOf(from), b = TEXT.indexOf(to, a); assert.ok(a > 0 && b > a, from); return TEXT.slice(a, b); };
// the whole join, from the press; it stops where the run's session takes the entry over
const JOIN = slice('    async function joinTheRoundIfOneWasNamed(', '      window.ARENA_CHAIN = named.chain;');
// the page's one way to say what became of a round's stake (kanban #7814)
const STAKE_WORDS = TEXT.includes('window.ARENA_STAKE_WORDS = ') ? slice('    window.ARENA_STAKE_WORDS = ', '\n    };') + '\n    };' : '';
const EXPIRY_AT = slice('    window.ARENA_ORDER_EXPIRY_AT = ', '\n    };') + '\n    };';
const SOLD = {};   // what the round's game sells (its manifest): the unlocks are looked up in it
export const store = (o = {}) => { const m = new Map(Object.entries(o)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
export const POSTS = new Map([['https://seat.example', Promise.resolve()]]), RID = '07'.repeat(32), beat = () => new Promise((go) => setImmediate(go));
const pressOf = (c) => ({ asked: c.asked ? { ...c.asked, round: RID } : null, hiding: c.hiding ? { ...c.hiding, round: RID } : null, chosen: c.chosen ? { ...c.chosen, round: RID } : null });

/**
 * One join. `on`: what happens elsewhere in the page while the join waits, by the wait's name (read, core, choice, seats, handout, last, items), called with the window.
 * `read`: the join's own joinFromQuery, else a round of its own. `slow`: ms the wallet's opening and each question to the seats take.
 * `disk`: the browser's storage, which outlives a page (kanban #7814): the lock's real record is kept in it. `address`: the page is opened again by the round's own address, with no press.
 * `link`: by a round link the player confirmed. `short`: the wallets hold less than the stake, so a deposit is asked for as the join starts.
 * `closed`: the page is gone after its lock ('lock'), before its entry is made for a lock kept from before ('press') or while its entry is posted ('post'). `manifest` false: the round's seats and its game cannot be read. `answers`: what the seats say to the entry.
 */
export async function join(way, { round = null, claimKey = F.claimKey, kept = null, choice = {}, pocket = false, on = {}, read = null, session = {}, build = buildChosenEntry, pocketKept = async () => null, slow = null,
  disk = null, address = false, closed = null, link = false, short = false, manifest = true, answers = null, closeMs = Date.now() + 600000 } = {}) {
  const w = F.WAYS[way], moved = [], sent = [], handed = [], collects = [], logs = [], locked = [], steps = [], c = { ...w.choice, ...choice }, press = address || link ? pressOf({}) : pressOf(c), t0 = performance.now();
  const named = { round: { ...(round || F.roundOf(w.game, { ...w.more, named: true })), entryCloseMs: BigInt(closeMs) }, roundIdHex: RID, nodes: ['https://seat.example'], federation: 'fed1', chain: {} };
  const during = async (step) => { steps.push(step); if (on[step]) { const f = on[step]; delete on[step]; return f(window); } }, seats = (ms = slow && slow.seats) => (ms ? new Promise((go) => setTimeout(go, ms)) : beat());
  let open = null, leave = null; const gone = new Promise((go) => { leave = go; }), pageGone = () => { leave(); return new Promise(() => {}); };
  const wallet = { balanceMsat: async () => 0n, receiveEcash: async () => '{}' }, say = (...a) => { logs.push(a.join(' ')); };
  const window = {
    ARENA_JOIN: link ? { round: RID, state: 'joining', link: true } : address ? null : { round: RID, state: 'joining' }, ARENA_ROUND_BEGUN: () => true, ARENA_CURVE: F.curve, sessionStorage: disk || store(session), ArenaText: { say() {} }, ARENA_PLACED_IDS: new Set(), ARENA_LINK_LOADS_FIRST: async () => { if (!manifest) await new Promise((go) => setTimeout(go, 50)); return manifest ? false : null; },
    ARENA_STAKE_ASKED: press.asked, ARENA_HIDDEN_CHOSEN: press.hiding, ARENA_PICK_CHOSEN: press.chosen, ARENA_ORDER_SESSION_KEY: F.keys.orderKey, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }),
    ARENA_WALLET_BALANCE: { parts: [], merging: 5 }, ARENA_MERGE_NOW: async () => { moved.push('merge'); }, ARENA_EXCHANGE_INTO: async () => { moved.push('exchange'); return { ok: false, why: 'none' }; },
    ARENA_FED_KEYS_OF: () => null, ARENA_LOBBY_ROWS: [], ARENA_GAMES_FULL: manifest ? [{ id: toHex(named.round.gameId), manifest: { gameName: w.game, version: 1, resultType: way === 'run' ? RESULT_TYPE.REPLAY : RESULT_TYPE.HEAD_TO_HEAD } }] : [], ARENA_ASKED_STAKE_PROOF: async () => null, ARENA_H2H_LEAD_MS: () => 0,
    ...(pocket ? { ARENA_POCKET: { framedKeys: async () => false, fund: async () => { moved.push('pocket'); return { ok: true, amountMsat: 1n }; }, spent: async () => ({}) } } : {}),
  };
  if (on.core) Object.assign(window, { ARENA_LOAD_CORE: async (hash) => { await during('core'); await beat(); steps.push('loaded ' + hash); }, ARENA_USE_CORE: (hash) => { steps.push('taken ' + hash); return { ok: true }; } });
  if (on.items) Object.assign(window, { ARENA_ITEMS_MANIFEST_OF: () => SOLD, ARENA_ITEMS_FOR_ENTRY: async () => (await during('items')) || [] });
  new Function('window', EXPIRY_AT)(window);
  const C = {
    toHex, fromHex, roundCoreHex: () => 'core', roundPays, roundLocks, namedClaims, joinPress, entryChoice, buildChosenEntry: build, fillEntry, entryFor, hiddenMove: H.hiddenMove, moveCommitment: H.moveCommitment,
    joinFromQuery: async (q) => { const n = read ? await read(q) : named; n.nodes = named.nodes; n.federation = 'fed1'; await during('read'); return n; }, inviteNamesFederation: () => true, tabSeed: () => F.seed, seedOrigin: () => 'minted', playerFor, donationNotedState: () => null,
    ...K, changeKeptPress, keptLocks, bindLockEntry, decodeEntryContract, handoffEntersInGame, ...(disk ? { releaseUntakenEntry, findLock: async () => Object.assign([], { asked: 1, answered: 1 }), entryHeldAt: async (x) => ({ entryId: x.entryId, asked: 1, answered: 1, heldBy: [] }), handoffHostedRound, roundPaysReserves: () => !manifest } : {}),   // a new stake in such a round waits for its donation set, which needs the manifest
    savedLock: (_, who) => { if (!disk) return kept; const { state, record } = lockRecordOf(disk, who); return record && state !== 'intent' ? { stake: F.stake, lock: F.lockOf(named.round), committedTo: record.committedTo, entry: record.entry, state } : null; },
    keptLockUse: disk ? keptLockUse : (k) => (k ? { use: 'reuse', kept: k, ...k.as } : { use: 'new' }), joinFundingPlan: () => ({ coveredBy: 'merge', mergeFirst: ['ab'], askEarly: short }), earlyDepositOffer: async () => { moved.push('early deposit'); return null; },
    checkedCensusFor: () => [], ledgerFederations: () => ['cd'.repeat(32)], federationStatus: async ({ federationIdHex: f }) => (f.startsWith('cd') ? { status: 'DRAINING', successorId: toHex(F.roundOf(w.game).federationId), invite: 'x' } : { status: 'ok' }),
    migratePlayerWallet: async () => { moved.push('succession'); return { moved: 0n, state: 'moved' }; }, locksForRound: async () => ({}), oneRoundNeedMsat: () => 1n, encodeRoundContract: () => new Uint8Array(1),
    playerWallet: () => open || (steps.push('open'), open = (slow ? seats(slow.open) : beat()).then(() => wallet)),   // one client per wallet, as page-lock.js keeps it
    fundPlayerWallet: async () => { await C.playerWallet(); moved.push('deposit'); }, notSpendableYet: () => false, takeSeatedList: async () => {}, roundEndMs: () => Date.now() + 60000,
    awaitAttestedClaimKey: async () => { await seats(); return claimKey; }, stakeFor: async () => F.stake, sharesNeededFor: () => 1, postHandout: async (s, n, { out }) => { out.posted = POSTS; await during('handout'); await seats(); return { ok: true, accepted: 7, refused: [] }; }, bindsIdentity: () => true,
    marketForRound: disk ? marketForRound : () => null, chooseDonation: () => ({ bps: 0, donationMsat: 0n }), isLateJoinRound: () => false, lockLine: () => '', saveCollect: (s, x) => { collects.push(x); return true; }, askedEntryVerdict: () => (answers ? { ok: false, why: answers[0].why } : { ok: true, held: 1, needed: 1 }),
    lockStake: async (x) => { moved.push('LOCK');
      if (disk) { const l = F.lockOf(x.round), more = { claimPk: F.fill(1), refundPk: F.fill(2), expiration: 900144 };
        saveLock(disk, { roundId: x.roundId, playerPubkey: x.playerPubkey, stake: { preimage: F.fill(3), body: F.fill(4) }, press: x.press, lock: { ...l, fields: { amountMsat: 1n, ...l.fields, ...more }, feeLock: { ...l.feeLock, fields: { ...l.feeLock.fields, ...more } }, donations: [] } }); }
      if (closed === 'lock') return pageGone(); locked.push(x.round); steps.push(`lock after ${Math.round(performance.now() - t0)} ms`); return { ...F.lockOf(x.round), feeGate: {} }; }, lateJoinTick: () => ({ joinTick: 40, atMs: null }), entryUnlocks: (e, sold) => (sold === SOLD ? (e.items || []).map((x) => x.itemId) : []), pickRecord: () => ({}), orderPlacedSeats: () => 1,
    entryId: disk ? entryId : () => F.fill(9), submitPick: async (x) => { sent.push(x.entry); handed.push(x.handedOut);
      if (closed === 'post') return pageGone();
      if (answers) { if (x.onEntries) x.onEntries({ entryId: '09'.repeat(32), entries: answers }); return { ok: false, why: answers[0].why, entries: answers, entryId: '09'.repeat(32) }; }
      if (disk) markLockCommitted(disk, { roundId: named.round.id, playerPubkey: x.entry.playerPubkey, entryId: entryId(x.entry) }); if (x.stakeLock.onHeld) { x.stakeLock.onHeld(1); x.stakeLock.onCommitted('09'.repeat(32)); } return { ok: true, entries: [{ status: 201 }], entryId: '09'.repeat(32) }; }, seatCommittedLock: disk ? seatCommittedLock : () => {}, seatClockAheadMs: () => 0, h2hLockRecheck: async () => null, fetchDonationSet: async () => { await during('seats'); return { ok: false, why: 'none' }; },
  };
  const vault = () => disk || none, none = store(); new Function('window', 'ARENACLIENT', 'vault', STAKE_WORDS)(window, C, vault);
  const nothing = () => null, params = {
    window, ARENACLIENT: C, console: { log: say, warn: say, error: say }, vault, HIDDEN_KEEP_MS: 3600000, askClock: (n) => { n.clockAsked = true; }, clockWord: () => during('last'), warmTheSession: nothing,
    donationBps: () => 200, pageFrontendPk: () => F.frontendPk, clockWrong: nothing, noHomeFor: nothing, hosterWord: async () => {}, askHosters: nothing, moreSeatsBeforeStake: async () => false,
    prepRound: () => ({ signer: seats().then(() => ({ signerNodes: [F.fill(1)], agreed: 1 })) }), ROUND_PREP: new Map(), takeStake: async () => null, prepStake: nothing, pocketKept: closed === 'press' ? pageGone : pocketKept, pocketProof: async (a, b, e, p) => p,
    readPicks: () => [], rememberPick: nothing, rememberHidden: nothing, forgetHidden: nothing, document: { getElementById: nothing, createElement: () => ({ style: {}, setAttribute() {} }), body: { appendChild() {} } },
    location: { search: '?round=' + RID, hostname: 'localhost', pathname: '/' }, history: { replaceState: () => steps.push('address') }, marketNotOpen: nothing, marketClosing: nothing, clockSaid: nothing, seatsAheadMs: async () => 7000, pageEd25519Verify: nothing, showDepositOffer: nothing, lockBeforeEntry: async () => ({ ok: true }),
    // the browser's: the first bytes a join draws are drawn as its choice is settled
    crypto: { subtle: crypto.subtle, getRandomValues: (a) => { if (on.choice) { const f = on.choice; delete on.choice; f(window); } return crypto.getRandomValues(a); } },
    pickFor: (id) => { const x = window.ARENA_PICK_CHOSEN; return x && x.round === id ? x : null; }, hiddenFor: (id) => { const x = window.ARENA_HIDDEN_CHOSEN; return x && x.round === id ? x : null; }, confirmedMarkets: nothing,   // read by the page before kanban #7803
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (ms > 1000) t.unref(); return t; },
  };
  const run = pageFunction(PAGE, Object.keys(params), [JOIN], '\n    }\n    return joinTheRoundIfOneWasNamed();');
  let threw = null, done; try { done = await (Promise.race([gone, run(...Object.values(params))])); } catch (e) { threw = e; }
  await (disk ? new Promise((go) => setTimeout(go, 60)) : beat());   // a kept lock beside this one is gone on with after the join
  return { moved, handed, collects, threw, done, logs, locked, steps, press, sent: window.ARENA_ENTRY || sent[0] || null, all: sent, refused: window.ARENA_JOIN_REFUSED || null, window };
}
