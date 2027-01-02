// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from './entry-before-lock-fixture.mjs';
import { joinPress, entryChoice, buildChosenEntry } from '../src/entry-before-lock.js';
import * as K from '../src/kept-press.js';
import * as S from '../src/stakes.js';
import { takeUpStake, firstChoiceSaid, STAKE_CHECKED, STILL_PLACED, saveLock, lockRecordOf, savedLock, keptLockUse, keptStakeMsat, markLockCommitted, seatCommittedLock, nameLockEntry, changeKeptPress, keptLocks } from '../src/page-lock.js';
import { lobbyJoinSearch } from '../src/lobby.js';
import { framedPlayer, framedRoundOf, noteFramedRound, pocketNext, pocketOrder, pocketPaidBefore } from '../src/pocket-lobby.js';
import { marketForRound } from '../src/market.js';
import { CONFIRM_WHY_MAX, choiceWords, confirmAnswer, handoffEntersInGame, handoffHostedRound, notTakenWords, tileWords } from '../src/handoff.js';
import { entryFor, fillEntry, playerFor, roundPays, roundLocks, stakeOf } from '../src/join.js';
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
// the page's own check of the round before a new stake; it stands above the join in the page (kanban #8013)
const KNOWN = slice('    const roundKnown = (roundIdHex, round)', '    function prepRound(');
const JOIN = slice('    async function joinTheRoundIfOneWasNamed(', '      window.ARENA_CHAIN = named.chain;');
// the page's one reader of a round's stakes, and its words for them (kanban #7814)
const STAKES = slice('    const seedTag = ', '    // THE LOCK THIS BROWSER KEEPS FOR A ROUND') + '\nreturn seedTag;';
const EXPIRY_AT = slice('    window.ARENA_ORDER_EXPIRY_AT = ', '\n    };') + '\n    };';
const KEPT_LOCK = slice('    window.ARENA_KEPT_LOCK = ', '\n    };') + '\n    };';
// the last steps of a refusal on its way to the player: the order line, which framed games ask too, and the window that asks for the stake
const LINE = new Function('window', 'ARENACLIENT', 'pendingWhen', 'why', slice('      const NOT_KNOWN = ', '      window.ARENA_ORDER_WORDS = refusedWords;') + '\nreturn refusedWords(why);');
const CARD = new Function('window', 'C', 'rid', 'rec', 'store', 'close', 'location', 'document', 'card', 'why', slice('        const notKnown = (why) =>', "        const idle = () => card('Your round") + '\nnotDone({ ok: false, why });');
// and the window's step before its answer to the game, `f` being what the game asked for
const GAME = new Function('window', 'C', 'rid', 'req', 'rec', 'f', `return (async () => { ${slice('          try { const out = await f(req, rec);', '\n')} })();`);
/** What the tile of the round's game reads for the refusal `why`, as the lobby puts it there. */
export const onTile = (window, why) => window.ARENA_STAKE_WORDS(RID, tileWords({ tapped: RID, join: { round: RID, state: 'refused', why } }).words);
/** What the order line, the window and the game make of the refusal `why`. */
export function places(window, why) {
  let card = null; CARD(window, { ...S, notTakenWords, handoffRecordOf: () => null }, RID, {}, () => null, () => {}, {}, {}, (title, [words]) => { card = words; return { querySelector: () => null }; }, why);
  return { line: LINE(window, S, () => 'soon', why), card };
}
export const toGame = async (window, why) => confirmAnswer({ id: '1', ...(await GAME(window, { ...S, CONFIRM_WHY_MAX }, RID, {}, {}, async () => ({ ok: false, why }))) }).why;
/**
 * WHAT THE PLAYER READS of the refusal `why` a join ended with: the order line's text. What it says of a stake must stand whole in the other three places too: in the window that asked for
 * the stake, in the answer to a game at its own address, which shows it itself, and on the game's tile.
 */
export function shown(window, why) {
  if (!why) return why;
  const { line, card } = places(window, why), said = S.refusalParts(why).stake.replace(/\.$/, '').toLowerCase();
  for (const [where, text] of Object.entries({ line, card, 'the game': confirmAnswer({ id: '1', ok: false, why }).why, tile: onTile(window, why) })) assert.ok(text.toLowerCase().includes(said), `${where} reads "${text}", said was "${why}"`);
  return line;
}
const SOLD = {};   // what the round's game sells (its manifest): the unlocks are looked up in it
export const store = (o = {}) => { const m = new Map(Object.entries(o)); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
export const POSTS = new Map([['https://seat.example', Promise.resolve()]]), RID = '07'.repeat(32), beat = () => new Promise((go) => setImmediate(go));
const pressOf = (c) => ({ round: RID, asked: c.asked ? { ...c.asked, round: RID } : null, hiding: c.hiding ? { ...c.hiding, round: RID } : null, chosen: c.chosen ? { ...c.chosen, round: RID } : null });

/** Browser locks as two tabs see them: one holder a name, the others in line; `ifAvailable` is answered null while somebody holds it. */
export async function inTabs(run) {
  const last = new Map(), locks = { request: (name, o, fn = o) => {
    if (o.ifAvailable && last.has(name)) return Promise.resolve(fn(null));
    const mine = (last.get(name) || Promise.resolve()).then(() => fn({ name })), done = mine.then(() => {}, () => {}).then(() => { if (last.get(name) === done) last.delete(name); });
    last.set(name, done); return mine; } };
  const was = Object.getOwnPropertyDescriptor(globalThis, 'navigator'); Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { locks } });
  try { return await run(); } finally { if (was) Object.defineProperty(globalThis, 'navigator', was); else delete globalThis.navigator; }
}

/**
 * One join. `on`: what happens elsewhere in the page while the join waits, by the wait's name (read, core, choice, seats, handout, last, items), called with the window.
 * `read`: the join's own joinFromQuery, else a round of its own. `slow`: ms the wallet's opening and each question to the seats take.
 * `lockClient`: what the wallet's lock client answers of an earlier stake; without it nobody can say.
 * `disk`: the browser's storage, which outlives a page (kanban #7814): the lock's real record is kept in it. `address`: the page is opened again by the round's own address, with no press.
 * `link`: by a round link, 'pressed' once the player said yes to it. `short`: the wallets hold less than the stake, so a deposit is asked for as the join starts.
 * `lobby`: the page is opened at the lobby after its game ran in a frame, whose round the address does not name; `done` is what the lobby hears. `takeUp`: what becomes of an earlier try, instead of asking the federation.
 * `lobby: 'no game yet'`: the same, at the list of apps, where no game is chosen.
 * `onlyKept`: a reload of a game whose files come first, which may use the stake that is out and pay no other.
 * `own`: the press itself, of the page's own order step; `more`: what else the window has.
 * `page`: the tab this join runs in, with its own window, and wallet and seats that remember (whole-way-7814.test.js): `stubs` and `params` take the place of the ones here.
 * `frameSeed`: the wallet's frame is on, and makes the round keys from this seed.
 * `pocketProof`: what the wallet's frame says to the entry it is asked to sign.
 * `lockFails`: why the wallet's lock cannot be made. `listed`: the lobby lists the round. `gift`: the donation the player has chosen, msat.
 * `closed`: the page is gone after its lock ('lock'), before its entry is made for a lock kept from before ('press') or while its entry is posted ('post'). `manifest` false: the round's seats and its game cannot be read. `answers`: what the seats say to the entry.
 */
export async function join(way, { round = null, claimKey = F.claimKey, kept = null, choice = {}, pocket = false, on = {}, read = null, session = {}, build = buildChosenEntry, pocketKept = async () => null, slow = null,
  disk = null, address = false, closed = null, link = false, short = false, onlyKept = false, manifest = true, answers = null, closeMs = Date.now() + 600000, heldBy = [], silent = 0, lockClient = {}, lobby = false, takeUp = takeUpStake, listed = false, gift = 0n, lockFails = null, frameSeed = null, own = null, more = {}, page = null, pocketProof = async (a, b, e, p) => p } = {}) {
  const w = F.WAYS[way], moved = [], sent = [], forgot = [], handed = [], collects = [], logs = [], locked = [], steps = [], c = { ...w.choice, ...choice }, press = own || (address || link || lobby ? pressOf({}) : pressOf(c)), t0 = performance.now();
  const named = { round: { ...(round || F.roundOf(w.game, { ...w.more, named: true })), entryCloseMs: BigInt(closeMs) }, roundIdHex: RID, nodes: page ? page.nodes : ['https://seat.example'], federation: 'fed1', chain: {} };
  const during = async (step) => { steps.push(step); if (on[step]) { const f = on[step]; delete on[step]; return f(window); } }, seats = (ms = slow && slow.seats) => (ms ? new Promise((go) => setTimeout(go, ms)) : beat());
  let open = null, leave = null; const gone = new Promise((go) => { leave = go; }), pageGone = () => { leave(); return new Promise(() => {}); };
  const wallet = { balanceMsat: async () => 0n, receiveEcash: async () => '{}', ...lockClient }, say = (...a) => { logs.push(a.join(' ')); };
  const window = Object.assign(page ? page.window : {}, {
    ARENA_LINK_PRESSED: link === 'pressed' ? RID : null, ARENA_JOIN: link ? { round: RID, state: 'joining', link: true, press } : address || lobby ? null : { round: RID, state: 'joining', onlyKept, press }, ARENA_ROUND_BEGUN: () => true, ARENA_CURVE: F.curve, sessionStorage: disk || store(session), ArenaText: { say() {} }, ARENA_PLACED_IDS: new Set(), ARENA_LINK_LOADS_FIRST: async () => { if (!manifest) await new Promise((go) => setTimeout(go, 50)); return manifest ? false : null; },
    ARENA_PICK_CHOSEN: press.chosen, ARENA_ORDER_SESSION_KEY: F.keys.orderKey, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }),
    ARENA_WALLET_BALANCE: { parts: [], merging: 5 }, ARENA_MERGE_NOW: async () => { moved.push('merge'); }, ARENA_EXCHANGE_INTO: async () => { moved.push('exchange'); return { ok: false, why: 'none' }; },
    ARENA_FED_KEYS_OF: () => null, ARENA_LOBBY_ROWS: [], ARENA_GAMES_FULL: manifest ? [{ id: toHex(named.round.gameId), manifest: { gameName: w.game, version: 1, resultType: way === 'run' ? RESULT_TYPE.REPLAY : RESULT_TYPE.HEAD_TO_HEAD } }] : [], ARENA_ASKED_STAKE_PROOF: async () => null, ARENA_H2H_LEAD_MS: () => 0,
    ...(pocket || frameSeed ? { ARENA_POCKET: { ready: async () => ({ ok: true }), owns: () => true, framedKeys: async () => !!frameSeed, key: async (_, order) => ({ ok: true, order, player: toHex(playerFor({ ...named.round, id: F.fill(7) }, { seed: frameSeed, curve: F.curve, order }).pubkey) }), fund: async () => { moved.push('pocket'); return { ok: true, amountMsat: 1n }; }, spent: async () => ({}) } } : {}),
  });
  Object.assign(window, more);
  // kanban #8249: the page's own check of whose pocket pays stands above the join; the join here asks the page's, not a stand-in
  if (!window.ARENA_POCKET_MINE) { const mine = TEXT.match(/^( *)window\.ARENA_POCKET_MINE = async[\s\S]*?\n\1\};\n/m); if (mine) new Function('window', 'sessionStorage', 'vault', mine[0])(window, window.sessionStorage, () => disk || window.sessionStorage); }
  if (on.core) Object.assign(window, { ARENA_LOAD_CORE: async (hash) => { await during('core'); await beat(); steps.push('loaded ' + hash); }, ARENA_USE_CORE: (hash) => { steps.push('taken ' + hash); return { ok: true }; } });
  const notices = []; if (listed) window.ARENA_LOBBY_ROWS = [{ id: RID, contract: named.round }]; if (lobby || listed || more.noticed) Object.assign(window, { ...(lobby === 'no game yet' ? {} : { ARENA_ROW_SEARCH: new Map([[RID, '?node=https://seat.example']]) }), ARENA_SHOW_NOTICE: (title, words, link, act) => { notices.push(words); return more.noticed && more.noticed(words, act); } });
  if (on.items) Object.assign(window, { ARENA_ITEMS_MANIFEST_OF: () => SOLD, ARENA_ITEMS_FOR_ENTRY: async () => (await during('items')) || [] });
  new Function('window', EXPIRY_AT)(window);
  // kanban #6120: at 'Choose an App' the lobby stands until a game is tapped, and has no list of rows: of its own start only what runs before that
  if (lobby === 'no game yet') { const start = TEXT.slice(0, TEXT.indexOf('await chooseTheGame(')), said = start.match(/^ *window\.ARENA_LOBBY_AT = [^\n]*$/m); if (said) new Function('window', 'testnet', 'search', said[0])(window, { search: '?node=https://seat.example' }, '?node=https://main.example'); }
  const C = {
    roundKnown: async () => ({ ok: true }), censusConfirmed: () => true, mayMoveByItself: async () => ({ ok: true }),   // kanban #8013, #8017: an honest round
    toHex, fromHex, framedPlayer, framedRoundOf, noteFramedRound, pocketNext, pocketOrder, pocketPaidBefore, pocketOrderTooHigh: async () => null, roundCoreHex: () => 'core', roundPays, roundLocks, namedClaims, joinPress, entryChoice, buildChosenEntry: build, fillEntry, entryFor, hiddenMove: H.hiddenMove, moveCommitment: H.moveCommitment,
    joinFromQuery: async (q) => { const n = read ? await read(q) : named; n.nodes = named.nodes; n.federation = 'fed1'; await during('read'); return n; }, inviteNamesFederation: () => true, tabSeed: () => F.seed, seedOrigin: () => 'minted', playerFor, donationNotedState: () => null,
    ...K, changeKeptPress, keptLocks, nameLockEntry, decodeEntryContract, handoffEntersInGame, choiceWords, ...S, takeUpStake: takeUp, lobbyJoinSearch, firstChoiceSaid, STAKE_CHECKED, STILL_PLACED, ...(disk ? { entryHeldAt: async (x) => ({ entryId: x.entryId, asked: 7, answered: 7 - silent, heldBy }), handoffHostedRound, roundPaysReserves: () => !manifest } : {}),   // a new stake in such a round waits for its donation set, which needs the manifest
    savedLock: (_, who) => { if (!disk) return kept; const { state, record } = lockRecordOf(disk, who); return record && state !== 'intent' ? { stake: F.stake, lock: F.lockOf(named.round), committedTo: record.committedTo, entry: record.entry, state, stakeMsat: keptStakeMsat(record) } : null; },
    reconcileKeptLock: async (_, who) => { const { key, record } = lockRecordOf(disk, who); disk.setItem(key, JSON.stringify({ ...record, state: 'accepted' })); return C.savedLock(disk, who); },   // the guardians hold a submitted one
    holdJoin: () => {}, joinOver: () => () => true, keptLockUse: disk ? keptLockUse : (k) => (k ? { use: 'reuse', kept: k, ...k.as } : { use: 'new' }), joinFundingPlan: () => ({ coveredBy: 'merge', mergeFirst: ['ab'], askEarly: short }), earlyDepositOffer: async () => { moved.push('early deposit'); return null; },
    checkedCensusFor: () => [], ledgerFederations: () => ['cd'.repeat(32)], federationStatus: async ({ federationIdHex: f }) => (f.startsWith('cd') ? { status: 'DRAINING', successorId: toHex(F.roundOf(w.game).federationId), invite: 'x' } : { status: 'ok' }),
    migratePlayerWallet: async () => { moved.push('succession'); return { moved: 0n, state: 'moved' }; }, locksForRound: async () => ({}), oneRoundNeedMsat: () => 1n, encodeRoundContract: () => new Uint8Array(1),
    playerWallet: () => open || (steps.push('open'), open = (slow ? seats(slow.open) : beat()).then(() => wallet)),   // one client per wallet, as page-lock.js keeps it
    fundPlayerWallet: async () => { await C.playerWallet(); moved.push('deposit'); }, notSpendableYet: () => false, takeSeatedList: async () => {}, roundEndMs: () => Date.now() + 60000,
    awaitAttestedClaimKey: async () => { await seats(); return claimKey; }, stakeFor: async () => F.stake, sharesNeededFor: () => 1, postHandout: async (s, n, { out }) => { out.posted = POSTS; await during('handout'); await seats(); return { ok: true, accepted: 7, refused: [] }; }, bindsIdentity: () => true,
    marketForRound: disk ? marketForRound : () => null, chooseDonation: () => ({ bps: 0, donationMsat: gift }), isLateJoinRound: () => false, lockLine: () => '', saveCollect: (s, x) => { collects.push(x); return true; }, askedEntryVerdict: () => (answers ? { ok: false, why: answers[0].why } : { ok: true, held: 1, needed: 1 }),
    lockStake: async (x) => { moved.push('LOCK'); if (lockFails) throw new Error(lockFails);
      if (disk) { const l = F.lockOf(x.round), more = { claimPk: F.fill(1), refundPk: F.fill(2), expiration: 900144 };
        saveLock(disk, { roundId: x.roundId, playerPubkey: x.playerPubkey, stake: { preimage: F.fill(3), body: F.fill(4) }, press: x.press, owner: x.owner, pressedMs: x.pressedMs, closeMs: x.closeMs, stakeMsat: stakeOf(x.round), lock: { ...l, fields: { amountMsat: 1n, ...l.fields, ...more }, feeLock: { ...l.feeLock, fields: { ...l.feeLock.fields, ...more } }, donations: [] } }); }
      if (closed === 'lock') return pageGone(); locked.push(x.round); steps.push(`lock after ${Math.round(performance.now() - t0)} ms`); return { ...F.lockOf(x.round), feeGate: {} }; }, lateJoinTick: () => ({ joinTick: 40, atMs: null }), entryUnlocks: (e, sold) => (sold === SOLD ? (e.items || []).map((x) => x.itemId) : []), pickRecord: () => ({}), orderPlacedSeats: () => 1,
    entryId: disk ? entryId : () => F.fill(9), submitPick: async (x) => { if (x.stopped && x.stopped()) return { ok: false, why: 'given up', entries: [], entryId: '09'.repeat(32) }; sent.push(x.entry); handed.push(x.handedOut);
      if (closed === 'post') return pageGone();
      if (answers) { if (x.onEntries) x.onEntries({ entryId: '09'.repeat(32), entries: answers }); return { ok: false, why: answers[0].why, entries: answers, entryId: '09'.repeat(32) }; }
      if (disk) markLockCommitted(disk, { roundId: named.round.id, playerPubkey: x.entry.playerPubkey, entryId: entryId(x.entry) }); if (x.stakeLock.onHeld) { x.stakeLock.onHeld(1); x.stakeLock.onCommitted('09'.repeat(32)); } return { ok: true, entries: [{ status: 201 }], entryId: '09'.repeat(32) }; }, seatCommittedLock: disk ? seatCommittedLock : () => {}, seatClockAheadMs: () => 0, h2hLockRecheck: async () => null, fetchDonationSet: async () => { await during('seats'); return { ok: false, why: 'none' }; },
  };
  if (page) Object.assign(C, page.stubs({ moved, locked, sent }));
  const none = store(), vault = () => disk || none; window.ARENA_BROWSER_STORE = vault; if (!window.sessionStorage.getItem('arena.player.seed')) window.sessionStorage.setItem('arena.player.seed', toHex(F.seed));
  const seedTag = new Function('window', 'ARENACLIENT', 'vault', STAKES)(window, C, vault);
  if (disk) new Function('window', 'ARENACLIENT', 'vault', KEPT_LOCK)(window, C, vault);
  const nothing = () => null, params = {
    window, ARENACLIENT: C, seedTag, console: { log: say, warn: say, error: say }, vault, sessionStorage: window.sessionStorage,   // kanban #8249: the page's check of whose pocket pays stands above the join and reads the tab's own store
    HIDDEN_KEEP_MS: 3600000, askClock: (n) => { n.clockAsked = true; }, clockWord: () => during('last'), warmTheSession: nothing,
    donationBps: () => 200, pageFrontendPk: () => F.frontendPk, clockWrong: nothing, noHomeFor: nothing, hosterWord: async () => {}, askHosters: nothing, moreSeatsBeforeStake: async () => false,
    prepRound: () => ({ signer: seats().then(() => ({ signerNodes: [F.fill(1)], agreed: 1 })) }), ROUND_PREP: new Map(), takeStake: async () => null, prepStake: nothing, pocketKept: closed === 'press' ? pageGone : pocketKept, pocketProof,
    readPicks: () => [], rememberPick: nothing, rememberHidden: nothing, forgetHidden: (id) => { forgot.push(id); }, document: { getElementById: nothing, createElement: () => ({ style: {}, setAttribute() {} }), body: { appendChild() {} } },
    location: { search: '?round=' + RID, hostname: 'localhost', origin: 'https://page.example', pathname: '/' }, history: { replaceState: () => steps.push('address') }, marketNotOpen: nothing, marketClosing: nothing, clockSaid: nothing, seatsAheadMs: async () => 7000, orderAheadMs: async () => 7000,   // #7538: the seats' signed time an order with an end asks for before its lock
    pageEd25519Verify: nothing, showDepositOffer: nothing, lockBeforeEntry: async () => ({ ok: true }),
    // the browser's: the first bytes a join draws are drawn as its choice is settled
    crypto: { subtle: crypto.subtle, getRandomValues: (a) => { if (on.choice) { const f = on.choice; delete on.choice; f(window); } return crypto.getRandomValues(a); } },
    setTimeout: (f, ms) => { const t = setTimeout(f, ms); if (ms > 1000) t.unref(); return t; },
  };
  if (page) Object.assign(params, page.params);
  const run = pageFunction(PAGE, Object.keys(params), [KNOWN, JOIN], '\n    }\n    return ' + (lobby ? 'window.ARENA_STAKES_ON(' + JSON.stringify(RID) + ')' : 'joinTheRoundIfOneWasNamed()') + ';');
  let threw = null, done; try { done = await (Promise.race([gone, run(...Object.values(params))])); } catch (e) { threw = e; }
  await (disk ? new Promise((go) => setTimeout(go, 60)) : beat());   // a kept lock beside this one is gone on with after the join
  return { moved, forgot, handed, collects, threw, done, logs, locked, steps, press, sent: window.ARENA_ENTRY || sent[0] || null, all: sent, refused: window.ARENA_JOIN_REFUSED || null, shown: shown(window, window.ARENA_JOIN_REFUSED || null), tile: window.ARENA_JOIN_REFUSED ? onTile(window, window.ARENA_JOIN_REFUSED) : null, notices, window };
}
