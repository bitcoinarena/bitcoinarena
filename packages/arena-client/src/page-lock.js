// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE PLAYER'S STAKE LOCK, MADE FROM THE PAGE (W1b; v4.6.2 §23.1 steps 3-5).
//
// The lock client (lock-client/, the stock fedimint 0.12.0 client crates built
// to wasm) is INJECTED, like the curve: this bundle carries no crypto and no
// federation code. What is here decides only what the lock client is asked -
// which federation, under whose secret, how much, to which keys, until when,
// all read off the round, the dealt stake and the attested claim key - and it
// refuses an answer that is not the lock it asked for (`lockFromClient`).
//
// AND IT HANDS THE LOCK TO THE SIGNER NODES once they hold the entry: a signer node verifies
// it in the federation and only then counts the stake (§23.1 step 5).
//
// A RELOAD LOSES NOTHING. The lock client's wallet is kept in the tab
// (`lockStoreFor`), so a reload between the deposit and the lock reopens the
// wallet that holds it; and a lock already made, that no signer node has committed
// yet, is kept with its stake (`saveLock`), so a reload before the signer node takes
// the entry uses that lock instead of dealing and paying again.
import { ANCESTOR_TAG } from '../../arena-protocol/src/ancestor.js';
import { noteInvite, wholeInvite } from './guardian-invites.js';
import { taggedHash, toHex, fromHex, sha256 } from '../../arena-protocol/src/hash.js';
import { settledListDigest } from '../../arena-protocol/src/settled-list.js';
import { gatewayFeeWithin } from '../../arena-protocol/src/federation-record.js';
import { TAG, networkOf, FINAL_TOLERANCE_MS } from '../../arena-protocol/src/constants.js';
import { MARKET_CUT_GRACE_MS } from '../../arena-protocol/src/attested.js';
import { netStakeMsat } from '../../arena-protocol/src/payout.js';
import { entryFeeMsat } from '../../arena-protocol/src/fee.js';
import { feeBpsForRound, stakeOf, splitForRound } from './join.js';
import { refundKeyOf, lockFieldsToJson, lockFieldsFromJson } from '../../arena-protocol/src/stake-lock.js';
import { lostWords, stakesOf } from './stakes.js';   // kanban #7814
import { decodeHandout, handoutId } from '../../arena-protocol/src/handout.js';
import { lockFromClient } from './lock-result.js';
import { feeLockPays } from '../../arena-protocol/src/lock-settlement.js';
import { roundLocks, playerFor, sharesNeededFor, sourceKey, keptRoundContract, keepRoundContract, seriesTemplateHashed, seriesOnlySilent, round404Until, noteRound404, clearRound404, forgetRounds } from './join.js';
import { seatsOf, seatsPossible, seatVoice, hostOf } from './seat-identity.js';
import { bindsIdentity } from '../../arena-protocol/src/identity-proof.js';   // kanban #3800
import { encodeRoundContract, decodeRoundContract, decodeEntryContract, roundId, idBodyOf, custodyFieldsAreValid, entryId } from '../../arena-protocol/src/contracts.js';
import { seriesRoundCheck } from '../../arena-protocol/src/series.js';
import { decodeBolt11 } from '../../arena-protocol/src/bolt11.js';
import { takesDeposits } from '../../arena-protocol/src/known-federations.js';
import { splitDonation, donationSetPaysKeys } from '../../arena-protocol/src/donation.js';
import { namedClaims, namedClaimKeys, arenaLockFor, arenaLockContractId, arenaLockValid, arenaLockFieldsToJson, lockStallBlocks, fallbackAfterFor } from '../../arena-protocol/src/arena-lock.js';
import { lockClaimDigest } from '../../arena-protocol/src/lock-claim.js';
import { readJsonUpTo } from './item-buy.js';   // kanban #3834
import { checkpointRow, furtherPoint, pointText, pointOfText, rulesGood, POINT_RULE, POINT_NOTES_MAX } from './restore-point.js';   // kanban #6019
import { bytesUpTo, reasonUpTo } from './reread.js';   // kanban #3945, #3946
import { returnAsker } from './lock-return.js';   // kanban #7819
import { turnLeftMs } from './recovery-turn.js';   // kanban #7016
import { askThoseSilent } from './federation-answers.js';   // kanban #7016

const namesNothing = (b) => !(b instanceof Uint8Array) || b.every((x) => x === 0);

/**
 * THE LOCK CLIENT'S SECRET FOR THIS ROUND, FROM THE PLAYER'S SEED. The ecash a
 * deposit buys, before it is locked, is then the seed's and not this tab's.
 */
export function lockSecretFor(seed, roundId) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32)
    throw new Error('the lock client\'s secret comes from the player\'s 32-byte seed, and none was given');
  if (!(roundId instanceof Uint8Array) || roundId.length !== 32)
    throw new Error('the lock client\'s secret is per round, and no round id was given');
  const msg = new Uint8Array(64);
  msg.set(seed, 0);
  msg.set(roundId, 32);
  return taggedHash(TAG.lockClientSecret, msg);
}

/**
 * A WRITE THE BROWSER REFUSES FOR ROOM (2026-10-30, order at "locking your stake": a wallet's write that throws QuotaExceededError ends in the lock
 * client's panic, and every wallet call of that page then hangs until a reload): `onStorageFull` frees what it can, and the write is tried once more.
 */
// A WALLET'S KEYS AND VALUES, PACKED (kanban #883, 2026-10-31, a phone's log: 4,992,831 characters in 3,759 keys, a deposit paid and never claimed): the client hands
// hex, two characters a byte, and iOS Safari gives 5 million characters. 15 bits to a character is under a third of that, and nothing has to be deleted for it.
const PACKED = '~';
export function packHex(hex) {
  const s = String(hex);
  if (!s || s[0] === PACKED || s.length % 2 || !/^[0-9a-f]+$/.test(s)) return s;
  const out = []; let acc = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    acc = (acc << 4) | parseInt(s[i], 16); bits += 4;
    if (bits >= 15) { bits -= 15; out.push(0x100 + ((acc >> bits) & 0x7fff)); acc &= (1 << bits) - 1; }
  }
  const pad = bits ? 15 - bits : 0;
  if (bits) out.push(0x100 + (acc << pad));
  let r = PACKED + String.fromCharCode(0x100 + pad);
  for (let i = 0; i < out.length; i += 4096) r += String.fromCharCode(...out.slice(i, i + 4096));
  return r;
}
export function unpackHex(s) {
  if (!s || s[0] !== PACKED) return s;
  const pad = s.charCodeAt(1) - 0x100;
  const nibbles = ((s.length - 2) * 15 - pad) / 4;
  const out = new Array(nibbles); let acc = 0, bits = 0, n = 0;
  for (let i = 2; i < s.length; i++) {
    acc = (acc << 15) | (s.charCodeAt(i) - 0x100); bits += 15;
    while (bits >= 4 && n < nibbles) { bits -= 4; out[n++] = ((acc >> bits) & 15).toString(16); }
    acc &= (1 << bits) - 1;
  }
  return out.join('');
}
// AND A LONG VALUE ONCE (measured: a federation's config, 68,888 hex, the same bytes in every wallet of it - 55 % of all values; e-cash itself does not compress, zlib saves 3 %)
const BLOB_PREFIX = 'arena.walletblob.', BLOB_MIN = 2048, BLOB_MARK = '^';
function keptValue(storage, hex) {
  const s = String(hex);
  if (s.length < BLOB_MIN || s.length % 2 || !/^[0-9a-f]+$/.test(s)) return packHex(s);
  const id = toHex(sha256(fromHex(s))).slice(0, 32);
  if (storage.getItem(BLOB_PREFIX + id) === null) putRoomy(storage, BLOB_PREFIX + id, packHex(s));
  return BLOB_MARK + id;
}
// A LONG VALUE WHOSE ENTRY IS BEING WRITTEN IS NOT SWEPT (kanban #1977, state audit 2026-11-12): the entry's write refused for quota runs the
// storage-full handler (ARENA_TIDY_STORAGE -> packWallets) before the entry naming the blob exists; its sweep took the blob as named by no wallet,
// the retried entry then fit and named a blob that was gone - the wallet database no longer opened. Held from keptValue until the entry's write ends.
const blobsWriting = new Map();
function putWalletValue(storage, key, hex) {
  const val = keptValue(storage, hex);
  const id = val[0] === BLOB_MARK ? val.slice(1) : null;
  if (id) blobsWriting.set(id, (blobsWriting.get(id) || 0) + 1);
  try { putRoomy(storage, key, val); } finally {
    if (id) { const n = blobsWriting.get(id) - 1; if (n > 0) blobsWriting.set(id, n); else blobsWriting.delete(id); }
  }
}
function valueOf(storage, s) {
  if (!s || s[0] !== BLOB_MARK) return unpackHex(s);
  const blob = storage.getItem(BLOB_PREFIX + s.slice(1));
  if (blob === null) throw new Error(`the wallet's long value ${s.slice(1, 9)} is gone from this browser`);
  return unpackHex(blob);
}
// AND A KEY WRITTEN PACKED LEAVES NO RAW ROW OF IT (kanban #1978): an older page's unpacked row of the same key would be a second, older value of it
// in entries(), and a packing pass would move it over the newer one. Removed only after the packed write took (as remove() drops both).
function dropRaw(storage, prefix, k) { if (packHex(k) !== String(k)) storage.removeItem(prefix + k); }
const WALLET_KEY = /^(arena\.(?:walletdb|lockdb)\.[0-9a-f]{16}\.[0-9a-f]{16}\.)(.*)$/s;
/** EVERY WALLET THIS BROWSER KEEPS, PACKED IN PLACE: nothing is lost, an entry already packed is left. Answers the characters freed. */
export function packWallets(storage) {
  if (!storage) return 0;
  let freed = 0;
  for (const k of storageKeys(storage)) {
    const m = WALLET_KEY.exec(k); if (!m) continue;
    const v = storage.getItem(k); if (v === null) continue;
    const key = m[1] + packHex(m[2]);
    // ONE KEY, TWO ROWS (kanban #1978): a raw row an older page left beside the packed row the wallet wrote since (a pass stopped by a full browser
    // leaves raw rows, and the wallet writes on under the packed key) - the packed row is the newer value; the raw one goes, never over it
    if (key !== k && storage.getItem(key) !== null) { freed += k.length + v.length; storage.removeItem(k); continue; }
    const val = v[0] === BLOB_MARK || (v[0] === PACKED && unpackHex(v).length < BLOB_MIN) ? v : keptValue(storage, unpackHex(v));
    if (key === k && val === v) continue;
    // the old one first: on a full browser the shorter copy fits only then, and it goes straight back if the browser refuses
    storage.removeItem(k);
    try { storage.setItem(key, val); freed += k.length + v.length - key.length - val.length; } catch (e) { storage.setItem(k, v); throw e; }
  }
  // a long value no wallet names any more
  const named = new Set();
  for (const k of storageKeys(storage)) if (WALLET_KEY.test(k)) { const v = storage.getItem(k); if (v && v[0] === BLOB_MARK) named.add(v.slice(1)); }
  for (const id of blobsWriting.keys()) named.add(id);   // kanban #1977: an entry naming it is being written right now
  for (const k of storageKeys(storage)) if (k.startsWith(BLOB_PREFIX) && !named.has(k.slice(BLOB_PREFIX.length))) { freed += k.length + String(storage.getItem(k) || '').length; storage.removeItem(k); }
  return freed;
}
let storageFull = null;
export function onStorageFull(fn) { storageFull = typeof fn === 'function' ? fn : null; }
// A WRITE STILL REFUSED IS SAID (kanban #883, 2026-10-31: "Du musst den Fehler abfangen damit es nicht silent failed"): the client panics in its own task and nothing reached the player
let storageRefused = null;
export function onStorageRefused(fn) { storageRefused = typeof fn === 'function' ? fn : null; }
export function putRoomy(storage, key, value) {
  try { storage.setItem(key, value); } catch (e) {
    const quota = /quota/i.test(`${e && e.name} ${e && e.message}`);
    if (!storageFull || !quota) { if (quota && storageRefused) storageRefused(e); throw e; }
    storageFull();
    try { storage.setItem(key, value); } catch (e2) { if (storageRefused) storageRefused(e2); throw e2; }
  }
}

/**
 * THE PLAYER'S WALLET KEEPS ITS ROOM (2026-10-30: "Your browser's storage is full", and 1000 sat paid but not claimed: each kept round's lock wallet
 * takes ~150 KB, 50 kept rounds fill the 5 million characters a browser gives, and the next write of the player's wallet then ends its task). Past
 * LOCK_ROOM_CHARS a round's lock wallet goes on in memory: it is the seed's and the round's, and joined anew when needed. Safari gives half of Chrome's room.
 */
const LOCK_ROOM_CHARS = 1500000;
const liveLockDbs = new Set();
const charsRead = new WeakMap();
function storageChars(storage) {
  const seen = charsRead.get(storage);
  if (seen && Date.now() - seen.atMs < 5000) return seen.chars;
  let chars = 0;
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k) chars += k.length + String(storage.getItem(k) || '').length; }
  charsRead.set(storage, { atMs: Date.now(), chars });
  return chars;
}

// A WALLET'S DATABASE WITHOUT ITS CORE VERSION ROW (kanban #4033, feedback #624's log, 2026-11-29 ~17:05Z: "blwp-lock-client panicked ... Unrecoverable
// decoding DatabaseValue as fedimint_client::db::OperationLogEntryV0", three times, each after "the wallet in federation b18947f0 did not open"). Fedimint
// reads a database that holds rows and no version row (0x50, the global module 0xff) as version 0 and runs every core migration over it: migration 1
// decodes each operation-log row as the 2024 format, and a row with an outcome fails to decode - a panic, and after it every call of the page's lock
// client ("RefCell already borrowed"), the other federation's wallet and the collects too, until a reload; and the next open of that wallet panics
// again. Every row this page's lock client writes is of its own version (4 - fedimint 0.12, both lines' forks); its first commit writes the version
// row, so a database with rows and none is one whose first rows left this browser while a client of it wrote on. The version row is handed with it.
// Only a database that holds a row a core migration reads (config 0x2f, operation log 0x2c, event logs 0x39/0x3a): a database of none has nothing to
// migrate, and an empty one stays a fresh join.
export const CORE_DB_VERSION_KEY = '50fd00ff', CORE_DB_VERSION = '04';
const MIGRATION_READS = /^(2f|2c|39|3a)/;
export function withCoreVersion(pairs) {
  if (!Array.isArray(pairs) || !pairs.length) return pairs;
  if (pairs.some(([k]) => String(k).toLowerCase() === CORE_DB_VERSION_KEY)) return pairs;
  if (!pairs.some(([k]) => MIGRATION_READS.test(String(k).toLowerCase()))) return pairs;
  return [...pairs, [CORE_DB_VERSION_KEY, CORE_DB_VERSION]];
}

/**
 * WHERE THE LOCK CLIENT'S WALLET IS KEPT: the tab's storage, one key per
 * database key, under this round and this seed's secret (its hash, never the
 * secret). The shape `lock-client/src/store.rs` reads: `entries()` as JSON.
 */
export function lockStoreFor(storage, roundId, secret) {
  const prefix = `arena.lockdb.${toHex(roundId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}.`;
  liveLockDbs.add(prefix);
  const kept = () => {
    const out = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k && k.startsWith(prefix)) out.push([unpackHex(k.slice(prefix.length)), valueOf(storage, storage.getItem(k))]);
    }
    return out;
  };
  const drop = (k) => { storage.removeItem(prefix + packHex(k)); storage.removeItem(prefix + k); };
  let inMemory = null;   // the whole database or none of it: a part of one left in storage would not open again
  const toMemory = () => { const all = kept(); inMemory = new Map(all); for (const [k] of all) drop(k); };
  return {
    entries() { return JSON.stringify(withCoreVersion(inMemory ? [...inMemory] : kept())); },   // kanban #4033
    put(k, v) {
      if (!inMemory && storageChars(storage) >= LOCK_ROOM_CHARS) toMemory();
      if (!inMemory) {
        try { putWalletValue(storage, prefix + packHex(k), v); dropRaw(storage, prefix, k); return; } catch (e) { if (!/quota/i.test(`${e && e.name} ${e && e.message}`)) throw e; toMemory(); }
      }
      inMemory.set(k, v);
    },
    remove(k) { if (inMemory) inMemory.delete(k); else drop(k); },
  };
}

/** The same shape, kept nowhere: for a caller that hands no storage. */
function unkeptLockStore() {
  const held = new Map();
  return { entries: () => JSON.stringify([...held]), put: (k, v) => { held.set(k, v); }, remove: (k) => { held.delete(k); } };
}

/** THE FEDERATION BLOCK FROM WHICH A ROUND'S SAVED LOCK COMES BACK TO THE PLAYER'S KEY, or null when none is kept. */
export function savedLockExpiration(storage, roundIdHex) {
  const prefix = `arena.lock.saved.${String(roundIdHex || '').toLowerCase()}.`;
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || !k.startsWith(prefix)) continue;
      const r = JSON.parse(storage.getItem(k));
      const e = Number(r && r.fields && r.fields.expiration);
      if (Number.isInteger(e) && e > 0) return e;
    }
  } catch { /* nothing kept */ }
  return null;
}

/**
 * THE PENDING LINE'S WORDS (WINDOW-10-SPECMF 18: "window closed … · paying out" forever when no payout came): before
 * the window's close its time; for 10 min after it "paying out"; from then "not paid yet", and when the lock comes back.
 */
export const PAYOUT_GRACE_MS = 600000;
// A SEAT THAT NEVER ANSWERS IS A SEAT THAT SAID NOTHING (measured 2026-10-27: a market bot's collect waited 13 min on one
// seat that took the connection and never answered): the reads collect makes of every seat give up after 15 s
const SEAT_READ_MS = 15000;
// ONE SEAT'S ANSWER IS READ UP TO A BOUND (kanban #3834, audit #1489 r40 client-2): findLock, settlementOf, federationSettlementsOf,
// forfeitOf and redeemSlashPayout took `r.json()` whole - one seat's gzip answer inflating to ~100 MB was held and parsed on every collect
// pass and killed a phone's tab. Honest answers are a few KB; a longer one is that seat's refusal, inside its own try.
const SEAT_ANSWER_BYTES_MAX = 1024 * 1024;
// BLOCKS AS TIME (kanban #827, 2026-10-31: "Sag wann das ist, in Xh 3m ETA"): nobody reads a block height as a moment
export const blocksAsTime = (blocks, secondsPerBlock = 600) => {
  const m = Math.max(1, Math.ceil((Number(blocks) * Number(secondsPerBlock)) / 60));
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`;
};
export function pendingWindowLine({ closeMs, provisional = false, nowMs = Date.now(), expiration = null, tipHeight = null, secondsPerBlock = 600 }) {
  if (!closeMs) return '';
  const t = new Date(Number(closeMs)).toISOString().slice(11, 19);
  if (nowMs < closeMs) return `window closes ${t} UTC${provisional ? ' \u00b7 provisional' : ''}`;
  if (nowMs < Number(closeMs) + PAYOUT_GRACE_MS) return `window closed ${t} UTC \u00b7 paying out`;
  return `window closed ${t} UTC \u00b7 not paid yet \u2013 the lock returns to your key ${!Number.isInteger(expiration) ? 'when it expires'
    : !Number.isInteger(tipHeight) ? `from block ${expiration}` : expiration > tipHeight ? `in about ${blocksAsTime(expiration - tipHeight, secondsPerBlock)}` : 'now'}`;
}

/** After the seats may settle, the settlement and this browser's collect: a guess, not yet measured against a payout (kanban #6956). */
export const PAYOUT_SETTLE_MS = 30000;
/**
 * WHEN THE WINNINGS COME, IN ONE SENTENCE (kanban #6956: after an Up or Down round the winner waits out the objection window, ten minutes, and nothing named the time): `owed` the pending payouts,
 * { msat, said }, `said` the /standing answers of the seats that name that figure. Only windows over a minute.
 * ONLY WHAT WILL COME: a replayed round's figure is over the results signed so far (`provisional`) and a better run can still take it, so nothing is said until more than half name it decided. A
 * market's `provisional` only means not final yet: its figure is its book's or table's. Nothing before the round's end: a lone finisher's figure is decided until the next run comes in.
 * THE TIME is the window's close, then what the seats still wait - a market's common cut plus MARKET_CUT_GRACE_MS, any other round the tolerance - then PAYOUT_SETTLE_MS, up to the next full
 * minute, on the player's clock. The times are the middle of what the seats name, never one seat's; one more than a day ahead is no time. The next one to come is said, with what comes then.
 * Past it nothing counts down: "a little longer", until PAYOUT_GRACE_MS after the window, from where pendingWindowLine speaks. '' else.
 */
export function payoutWhenWords(owed, nowMs = Date.now()) {
  const most = (said, f) => said.filter(f).length * 2 > said.length;
  const middle = (said, key) => { const t = said.map((x) => (/^\d+$/.test(String(x[key])) ? Number(x[key]) : NaN)).filter(Number.isFinite).sort((a, b) => a - b); return t.length ? t[(t.length - 1) >> 1] : NaN; };
  const due = (owed || []).map((o) => {
    const said = (o.said || []).filter(Boolean), market = most(said, (x) => x.market === true);
    return { sat: BigInt(o.msat) / 1000n, open: middle(said, 'windowOpenMs'), close: middle(said, 'windowCloseMs'), market, decided: market || most(said, (x) => x.provisional === false) };
  }).filter((x) => x.decided && x.sat > 0n && x.close - x.open > 60000 && nowMs >= x.open && x.close - nowMs < 86400000 && nowMs < x.close + PAYOUT_GRACE_MS)
    .map((x) => ({ sat: x.sat, at: Math.ceil((x.close + (x.market ? MARKET_CUT_GRACE_MS : Number(FINAL_TOLERANCE_MS)) + PAYOUT_SETTLE_MS) / 60000) * 60000 }));
  if (!due.length) return '';
  const late = due.filter((x) => x.at <= nowMs), next = Math.min(...due.map((x) => x.at));
  const sat = (late.length ? late : due.filter((x) => x.at === next)).reduce((sum, x) => sum + x.sat, 0n).toLocaleString('en-US');
  if (late.length) return `Your ${sat} sat take a little longer.`;
  const d = new Date(next), two = (n) => String(n).padStart(2, '0');
  return `Your ${sat} sat come at ${two(d.getHours())}:${two(d.getMinutes())}.`;
}

/**
 * THE LOCK, AS THE PLAYER IS SHOWN IT: how much, where, and when the contract
 * lets it come back to their own key if nobody settles it. The refund itself is
 * made by the player's key after that block (the lock's refund_pk).
 */
export function lockLine(stakeLock) {
  if (!stakeLock || !stakeLock.outpoint || !(stakeLock.outpoint.txid instanceof Uint8Array)) return '';
  const f = stakeLock.fields || {};
  return `stake locked in the round's federation: ${String(f.amountMsat)} msat at `
    + `${toHex(stakeLock.outpoint.txid).slice(0, 16)}…:${String(stakeLock.outpoint.outIdx)}`
    + (Number.isInteger(f.expiration) ? ` · back to your key from federation block ${f.expiration} if nobody settles it` : '');
}

/**
 * The net stake a lock holds: the stake less the node fee and the player's own
 * donation (§22A) - the same net the signer node's stake-lock check wants. It assumed
 * 0 before the page could write a donation (M3.2 6e): a 2% donor's lock would
 * have held 98000 msat where the signer node wants 96000.
 */
export const lockAmountMsat = (round, donationMsat = 0n) => {
  const stakeMsat = stakeOf(round);
  return netStakeMsat({ stakeMsat, feeMsat: entryFeeMsat(stakeMsat, feeBpsForRound(round)), donationMsat });
};

/**
 * WHAT ONE ENTRY'S STAKE IS MADE OF (§22A's transparency listMF 17: "nowhere does the phone page split the 100 sat
 * into stake, fee and donation"): the round's stake, the node fee and the player's donation out of it, and what the lock holds.
 */
export const entryBreakdown = (round, donationMsat = 0n) => {
  const stakeMsat = stakeOf(round);
  const feeMsat = entryFeeMsat(stakeMsat, feeBpsForRound(round));
  return { stakeMsat, feeMsat, donationMsat: BigInt(donationMsat), lockMsat: netStakeMsat({ stakeMsat, feeMsat, donationMsat: BigInt(donationMsat) }) };
};

/**
 * THE PLAYER WALLET'S SECRET (§24A.1, v4.6.3; RULED 2026-09-25): one e-cash wallet per player seed and
 * FEDERATION, kept in the browser, that stakes are spent from. A function of the seed and the federation id only -
 * never of a round: the per-round wallet (`lockSecretFor`) funded each stake with its own Lightning invoice, which is
 * the red of rehearsal item 8 (27e1fbb9).
 */
export function walletSecretFor(seed, federationId) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32)
    throw new Error('the player wallet\'s secret comes from the player\'s 32-byte seed, and none was given');
  if (!(federationId instanceof Uint8Array) || federationId.length !== 32 || namesNothing(federationId))
    throw new Error('the player wallet is per federation, and no federation id was given');
  const msg = new Uint8Array(64);
  msg.set(seed, 0);
  msg.set(federationId, 32);
  return taggedHash(TAG.playerWalletSecret, msg);
}

/**
 * THE SAME SEED'S PLAYER WALLET BEFORE THE ARENA/v1 TAGS (2026-10-08 pick (a); spec 0A.9 "the player
 * wallets' e-cash carries over"): the wallet a seed had on the BLWP network, under the ancestor's tag (ancestor.js). The
 * page opens it only to sweep its e-cash into the Arena wallet (index.html combineWallets); nothing is ever paid into it.
 */
export function ancestorWalletSecretFor(seed, federationId) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32)
    throw new Error('the player wallet\'s secret comes from the player\'s 32-byte seed, and none was given');
  if (!(federationId instanceof Uint8Array) || federationId.length !== 32 || namesNothing(federationId))
    throw new Error('the player wallet is per federation, and no federation id was given');
  const msg = new Uint8Array(64);
  msg.set(seed, 0);
  msg.set(federationId, 32);
  return taggedHash(ANCESTOR_TAG.playerWalletSecret, msg);
}

/**
 * HOW MUCH WALLET A KEPT PHRASE HAS IN THIS BROWSER (2026-10-02: "I should have more than 0 sats on my wallet" - a
 * tab took another kept phrase than the one that deposited: the history, kept per federation, showed the deposit and the
 * stake, the balance was the other phrase's empty wallet). For every federation this browser keeps a ledger for, the
 * entries the phrase's player wallet keeps there - 0 for a phrase that never had one. Read off the store's keys only.
 */
export function phraseWalletEntries(storage, seedHex, federationIdHex = null, { ancestor = false } = {}) {
  if (!storage || !/^[0-9a-f]{64}$/i.test(String(seedHex || ''))) return 0;
  const keys = storageKeys(storage);
  // the federation asked about, when named (a wallet with money and no history row is still a wallet), and every one
  // this browser keeps a history for
  const feds = keys.map(ledgerFedOfKey).filter(Boolean);
  if (/^[0-9a-f]{64}$/i.test(String(federationIdHex || ''))) feds.push(String(federationIdHex).toLowerCase());
  let n = 0;
  for (const f of new Set(feds)) {
    let secret; try { secret = (ancestor ? ancestorWalletSecretFor : walletSecretFor)(fromHex(String(seedHex).toLowerCase()), fromHex(f)); } catch { continue; }
    const prefix = `arena.walletdb.${f.slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}.`;
    n += keys.filter((k) => k.startsWith(prefix)).length;
  }
  return n;
}

// The wallet databases a phrase's secrets name here (per federation with a history, and the ancestor's), and which of them a payment out keeps.
// `known`: federations the page knows, history or not (kanban #7958): their kept databases are counted too, so the delete says it; nothing of theirs is removed.
function phraseStores(keys, seed, known = []) {
  const named = (feds) => feds.flatMap((f) => [walletSecretFor, ancestorWalletSecretFor].map((make) => {
    try { return `arena.walletdb.${f.slice(0, 16)}.${toHex(sha256(make(seed, fromHex(f)))).slice(0, 16)}.`; } catch { return null; } }).filter(Boolean));
  const ids = new Set(named(keys.map(ledgerFedOfKey).filter(Boolean)));
  const all = new Set([...ids, ...named([...known].map((f) => String(f).toLowerCase()).filter((f) => /^[0-9a-f]{64}$/.test(f)))]);
  return { ids, kept: [...all].filter((p) => { const ks = keys.filter((k) => k.startsWith(p)); return ks.length && keptForPayment(p, ks); }) };
}
/** How many of a phrase's wallet databases forgetPhrase would keep for a payment still out (kanban #7958). Changes nothing. */
export function phraseStoresHeld(storage, seedHex, federations = []) {
  if (!storage || !/^[0-9a-f]{64}$/i.test(String(seedHex || ''))) return 0;
  return phraseStores(storageKeys(storage), fromHex(String(seedHex).toLowerCase()), federations).kept.length;
}

// what the page still looks for belongs to one phrase (kanban #7531): the rows `fed16.tag` of arena.arriving that carry this phrase's tag
function forgetArrivingRows(storage, seed) {
  let all = null; try { all = JSON.parse(storage.getItem('arena.arriving') || 'null'); } catch { return 0; }
  const own = Object.keys(all || {}).filter((k) => /^[0-9a-f]{16}\./.test(k) && k === phraseRowName(seed, k.slice(0, 16)));
  for (const k of own) delete all[k];
  if (own.length) try { storage.setItem('arena.arriving', JSON.stringify(all)); } catch { return 0; }
  return own.length;
}

/**
 * THIS BROWSER FORGETS ONE PHRASE'S WALLETS (2026-10-11: "Im settings screen gibt es die Möglichkeit
 * seinen Account wieder zu löschen um sich mit Nostr oder ähnlich einzuloggen"): every player wallet database the phrase's
 * secrets name - per federation this browser keeps a history for, and the ancestor's - and its recover mark. Nothing is
 * sent and nothing is spent; the notes are the federation's, and the same 24 words (or the Nostr key that keeps them)
 * recover them in any browser (markSeedRecover). Answers how many entries went. A database with a payment out still running stays
 * (keptForPayment, kanban #7958), with where its next restore starts; `said.held` gets how many stayed.
 */
export function forgetPhrase(storage, seedHex, said = null, federations = []) {
  if (!storage || !/^[0-9a-f]{64}$/i.test(String(seedHex || ''))) return 0;
  const seed = fromHex(String(seedHex).toLowerCase());
  const keys = storageKeys(storage);
  const { ids, kept } = phraseStores(keys, seed, federations);
  let n = 0;
  for (const p of kept) ids.delete(p);
  if (said) said.held = kept.length;
  for (const k of keys) if ([...ids].some((p) => k.startsWith(p))) { storage.removeItem(k); n++; }
  // kanban #7968: a wallet store gone while the paid records stay is counted as a read-back is (after the rows went: they made room for it)
  for (const p of ids) if (p.startsWith('arena.walletdb.') && keys.some((k) => k.startsWith(p))) { try { countReadBack(storage, p.slice('arena.walletdb.'.length, -1)); } catch { /* no room */ } }
  if (storage.getItem(recoverMarkKey(seed)) !== null) { storage.removeItem(recoverMarkKey(seed)); n++; }
  n += forgetArrivingRows(storage, seed);
  // and the notes set aside for a background payment with their told row (kanban #5414): else the next start puts them back
  for (const p of ids) for (const row of ['arena.walletnotes.', 'arena.walletnotes.told.']) {
    const k = row + p.slice('arena.walletdb.'.length, -1);
    if (storage.getItem(k) !== null) { storage.removeItem(k); n++; }
  }
  // and where its next restore starts, with the notes open there (kanban #6019)
  for (const k of keys) if ([...ids].some((p) => POINT_ROWS.some((name) => k === `arena.wallet.${name}.${p.slice('arena.walletdb.'.length, -1)}`))) { storage.removeItem(k); n++; }
  return n;
}

/**
 * OLD WALLET DATABASES OUT OF THE BROWSER'S STORAGE (kanban #616, 2026-10-24 playtest: "Order not placed: ... Setting the value of
 * 'arena.lock.saved.42835aaa…' exceeded the quota" - "You need to clean up old storages"). Measured: a player wallet's database is ~115 KB
 * per federation (its config, every guardian's endpoint) and one order adds ~50 KB; a browser that kept phrase after phrase filled its
 * 5 MB. Removed, one federation's database at a time:
 *   - one no phrase this browser keeps can open (`seeds`: every kept phrase, 64 hex) - its secret is gone from here, so are its notes'
 *     keys; nothing in it can be spent from this browser;
 *   - one of a kept phrase other than `current` that its merge emptied - noted empty (arena.wallet.empty.*) with as many entries as it
 *     has now - unless another tab plays with that phrase (`held(hex)`); the phrase is marked to recover, so should money ever reach it,
 *     its next open finds it at the federation (markSeedRecover).
 * A database whose federation is not named here in full (`federations`, 64 hex, and every federation with a history) is left alone.
 * Answers { removed: keys, bytes: what they held (UTF-16), wallets: databases }.
 */
// NOR ONE WITH A LIGHTNING PAYMENT OUT STILL RUNNING (kanban #7958): its running step alone holds the key that brings the sats back should it fail.
// A store whose keys do not read counts as one, and a store once recovered as well: the rows of its recovery do not end its payment.
// A FAILED ONE IS PAID BACK BY A TRANSACTION: the send step has ended then, and until the refund is accepted only the transaction's running step
// (a1 <operation> fdffff) is left - so a running transaction step keeps the store too, also with no send step to go with it. paySteps and payingOut stay as
// they are: a transaction step holds a read-back up only as the refund of a send (refunding, kanban #6019). A round's own wallet (arena.lockdb.*, the same packing) is asked the same way.
export const keptForPayment = (prefix, ks) => { try { const rows = ks.map((k) => unpackHex(k.slice(prefix.length)).toLowerCase()); return paySteps(rows) || rows.some((k) => /^a1[0-9a-f]{64}fdffff/.test(k)); } catch { return true; } };

export function tidyStorage(storage, { seeds = [], current = null, federations = [], held = () => false, now = () => Date.now(), pressureChars = 0, archive = null } = {}) {
  if (!storage) return { removed: 0, bytes: 0, wallets: 0, held: 0 };
  const keys = storageKeys(storage);
  const feds = new Set([...federations.map((f) => String(f).toLowerCase()),
    ...keys.map(ledgerFedOfKey).filter(Boolean)].filter((f) => /^[0-9a-f]{64}$/.test(f)));
  const phrases = [...new Set([...seeds, ...(current ? [current] : [])].map((h) => String(h).toLowerCase()).filter((h) => /^[0-9a-f]{64}$/.test(h)))];
  const cur = current ? String(current).toLowerCase() : null;
  // every database a kept phrase can open: prefix -> { hex, fed, ancestor }
  const owned = new Map();
  for (const f of feds) for (const hex of phrases) for (const ancestor of [false, true]) {
    let secret; try { secret = (ancestor ? ancestorWalletSecretFor : walletSecretFor)(fromHex(hex), fromHex(f)); } catch { continue; }
    owned.set(`arena.walletdb.${f.slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}.`, { hex, fed: f, ancestor });
  }
  const fed16 = new Set([...feds].map((f) => f.slice(0, 16)));
  const groups = new Map();
  for (const k of keys) {
    const m = /^(arena\.walletdb\.([0-9a-f]{16})\.[0-9a-f]{16}\.)/.exec(k);
    if (m && fed16.has(m[2])) { if (!groups.has(m[1])) groups.set(m[1], []); groups.get(m[1]).push(k); }
  }
  let removed = 0, bytes = 0, wallets = 0;
  // A COLLECTED ROUND'S LOCK WALLET (kanban #625 follow-up, 2026-10-24 ~18:2xZ: "exceeded the quota" again on
  // arena.lock.saved.bd53423e; measured: each round a tab collects opens a lock wallet of its own, arena.lockdb.<round16>.<secret16>.*, 36 entries
  // and ~150 KB, and none was ever removed - a window every 15 min fills a phone's storage within a day): removed once the round's collect is
  // done and an hour old - its money is in the player wallet; a rescan that needs it again joins it anew (its key is the seed's and the round's)
  // ONE WALLET'S RECORDS, NOT ONE ROUND'S (kanban #1265, audit 4 #1257 CLIENT-1): the lock wallet is the phrase's and the round's (every order of the
  // phrase shares it), and it went once ANY record of the round was done - another order's e-cash, collected there and not withdrawn, went with it. A
  // wallet goes only when every collect record that maps to it (its seed and round) is done with the wallet read empty (tabMsat '0'), an hour after it was
  // kept; a round with a record that maps to no wallet here (no seed: an older page's) keeps every wallet of its round
  const walletOfRecord = (r) => { try { return `arena.lockdb.${String(r.roundIdHex).toLowerCase().slice(0, 16)}.${toHex(sha256(lockSecretFor(fromHex(String(r.seed)), fromHex(String(r.roundIdHex))))).slice(0, 16)}.`; } catch { return null; } };
  const recordsOfWallet = new Map(), unmapped = new Set();
  for (const k of keys) {
    if (!k.startsWith('arena.collect.')) continue;
    let r; try { r = JSON.parse(storage.getItem(k)); } catch { continue; }
    if (!r || !r.roundIdHex) continue;
    const w = walletOfRecord(r);
    if (!w) { unmapped.add(String(r.roundIdHex).toLowerCase().slice(0, 16)); continue; }
    if (!recordsOfWallet.has(w)) recordsOfWallet.set(w, []);
    recordsOfWallet.get(w).push(r);
  }
  const emptyWallet = (prefix, { ageMs = 3600000 } = {}) => {
    const rs = recordsOfWallet.get(prefix);
    if (!rs || !rs.length || unmapped.has(prefix.slice('arena.lockdb.'.length, 'arena.lockdb.'.length + 16))) return false;
    return rs.every((r) => r.done && r.done.tabMsat === '0' && now() - Number(r.savedMs || 0) > ageMs);
  };
  const forPayment = new Map();   // kanban #7958: prefix -> kept for its payment, each store read once a pass
  const paymentHolds = (prefix, ks) => { if (!forPayment.has(prefix)) forPayment.set(prefix, keptForPayment(prefix, ks)); return forPayment.get(prefix); };
  const doneRounds = new Set();
  for (const k of keys) {
    if (!k.startsWith('arena.collect.')) continue;
    // (kanban #1163: only a done that read the round's wallet empty - tabMsat '0'; a done an older page wrote goes only when the browser is full, below)
    try { const r = JSON.parse(storage.getItem(k)); if (r && r.done && r.done.tabMsat === '0' && r.roundIdHex && now() - Number(r.savedMs || 0) > 3600000) doneRounds.add(String(r.roundIdHex).toLowerCase().slice(0, 16)); } catch { /* unreadable: kept */ }
  }
  const lockGroups = new Map();
  for (const k of keys) {
    const m = /^(arena\.lockdb\.([0-9a-f]{16})\.[0-9a-f]{16}\.)/.exec(k);
    if (m && doneRounds.has(m[2]) && emptyWallet(m[1])) { if (!lockGroups.has(m[1])) lockGroups.set(m[1], []); lockGroups.get(m[1]).push(k); }
  }
  for (const [prefix, ks] of lockGroups) { if (paymentHolds(prefix, ks)) continue; for (const k of ks) { bytes += (k.length + String(storage.getItem(k) || '').length) * 2; storage.removeItem(k); removed++; } wallets++; }
  // A DONE ROUND'S RECORDS SHRINK TO A LINE (kanban #4198, ruling #4444): every pass, after the lock wallets above went
  { const c = compactDoneCollects(storage, { now }); removed += c.removed; bytes += c.bytes; }
  // THE HISTORY'S OLDEST ROWS INTO THEIR MONTHS (kanban #4452, ruling #4444 item 5)
  for (const f of feds) { const c = compactLedger(storage, f); removed += c.removed; bytes += c.bytes; }
  for (const [prefix, ks] of groups) {
    const o = owned.get(prefix);
    let go = !o, mark = null;
    if (o && o.hex !== cur && !held(o.hex)) {
      mark = 'arena.wallet.empty.' + (o.ancestor ? 'blwp.' : '') + o.fed.slice(0, 16) + '.' + o.hex.slice(0, 16);
      go = storage.getItem(mark) !== null && storage.getItem(mark) === String(phraseWalletEntries(storage, o.hex, o.fed, { ancestor: o.ancestor }));
    }
    if (!go || paymentHolds(prefix, ks)) continue;
    if (mark) { storage.removeItem(mark); markSeedRecover(storage, o.hex); }
    for (const k of ks) { bytes += (k.length + String(storage.getItem(k) || '').length) * 2; storage.removeItem(k); removed++; }
    wallets++;
  }
  // A BROWSER STILL FULL (2026-10-30: "exceeded the quota" on the wallet of federation 4dc88be7 itself, 19 kept phrases: the wallet would not
  // open, a paid deposit could not be claimed, the order hung): above `pressureChars` what can be had again from the seed goes too. A done round's
  // lock wallet at any age, then the database of a kept phrase that no tab plays with, that holds no known balance, has no e-cash on its way and no
  // deposit waiting in its federation; the phrase stays kept and is marked to recover, so its next open reads it back from the federation. The
  // playing phrase is never touched. Oldest words of the rule: nothing here can be spent from a removed database, and nothing is lost by it.
  if (pressureChars) {
    const used = () => storageKeys(storage).reduce((n, k) => n + k.length + String(storage.getItem(k) || '').length, 0);
    let now_ = used();
    const take = (ks) => { for (const k of ks) { if (storage.getItem(k) === null) continue; const c = k.length + String(storage.getItem(k) || '').length; bytes += c * 2; now_ -= c; storage.removeItem(k); removed++; } wallets++; };
    if (now_ > pressureChars) {
      const done = new Set();
      for (const k of storageKeys(storage)) {
        if (!k.startsWith('arena.collect.')) continue;
        try { const r = JSON.parse(storage.getItem(k)); if (r && r.done && r.roundIdHex) done.add(String(r.roundIdHex).toLowerCase().slice(0, 16)); } catch { /* unreadable: kept */ }
      }
      const byDb = new Map();
      for (const k of storageKeys(storage)) { const m = /^(arena\.lockdb\.([0-9a-f]{16})\.[0-9a-f]{16}\.)/.exec(k); if (m && done.has(m[2]) && emptyWallet(m[1], { ageMs: -1 })) { if (!byDb.has(m[1])) byDb.set(m[1], []); byDb.get(m[1]).push(k); } }   // kanban #1265
      for (const [prefix, ks] of byDb) { if (now_ <= pressureChars) break; if (!paymentHolds(prefix, ks)) take(ks); }
    }
    // AND A LOCK WALLET OF A ROUND STILL OPEN, an hour after it was kept and with no client of this page on it: copied to `archive` (the page's IndexedDB) and
    // removed here at once, because a refused write is tried again right after this returns (kanban #803); joined anew from the seed when needed (LOCK_ROOM_CHARS)
    if (now_ > pressureChars && archive) {
      const recent = new Set();
      for (const k of storageKeys(storage)) {
        if (!k.startsWith('arena.collect.')) continue;
        try { const r = JSON.parse(storage.getItem(k)); if (r && r.roundIdHex && now() - Number(r.savedMs || 0) <= 3600000) recent.add(String(r.roundIdHex).toLowerCase().slice(0, 16)); } catch { /* unreadable: its wallet goes as any other */ }
      }
      const byDb = new Map();
      for (const k of storageKeys(storage)) { const m = /^(arena\.lockdb\.([0-9a-f]{16})\.[0-9a-f]{16}\.)/.exec(k); if (m && !recent.has(m[2]) && !liveLockDbs.has(m[1]) && !(recordsOfWallet.get(m[1]) || []).some((r) => !(r.done && r.done.tabMsat === '0')) && !unmapped.has(m[2])) { if (!byDb.has(m[1])) byDb.set(m[1], []); byDb.get(m[1]).push(k); } }   // kanban #1265: no wallet with a record still open
      for (const [prefix, ks] of byDb) {
        if (now_ <= pressureChars) break;
        if (paymentHolds(prefix, ks)) continue;   // nothing reads the archive back
        archive(ks.map((k) => [k, storage.getItem(k)]));
        take(ks);
      }
    }
    if (now_ > pressureChars) {
      const travelling = new Set();
      for (const k of storageKeys(storage)) if (k.startsWith('arena.ecash.pending.')) { try { travelling.add(String(JSON.parse(storage.getItem(k)).fed || '').slice(0, 16)); } catch { /* unreadable: its federation stays */ } }
      // A DEPOSIT WAITING HOLDS ONLY THE WALLET THAT MADE IT (kanban #803: one unclaimed invoice in a federation held all 22 kept phrases' wallets there, so the
      // storage stayed full and the claim could not be written): that wallet's keys name its operation
      const waitingOps = [];
      // (kanban #1179: the old list arena.deposit.pending.<fed> and one key per deposit, arena.deposit.pending.<fed>.<operation>, each a list)
      for (const k of storageKeys(storage)) if (k.startsWith(PENDING_PREFIX)) { try { for (const p of JSON.parse(storage.getItem(k))) waitingOps.push(String(p.operation).toLowerCase()); } catch { travelling.add(k.slice(PENDING_PREFIX.length, PENDING_PREFIX.length + 16)); } }
      for (const [prefix] of groups) {
        if (now_ <= pressureChars) break;
        const o = owned.get(prefix);
        if (!o || o.hex === cur || held(o.hex) || travelling.has(o.fed.slice(0, 16))) continue;
        let known = 0n; try { known = BigInt(storage.getItem(`arena.wallet.known.${o.fed.slice(0, 16)}.${o.hex.slice(0, 16)}`) || 0); } catch { known = 1n; }
        if (known > 0n) continue;
        const ks = storageKeys(storage).filter((k) => k.startsWith(prefix));
        if (!ks.length || paymentHolds(prefix, ks) || ks.some((k) => { const tail = unpackHex(k.slice(prefix.length)).toLowerCase(); return waitingOps.some((op) => tail.includes(op)); })) continue;
        take(ks); markSeedRecover(storage, o.hex);
      }
    }
  }
  return { removed, bytes, wallets, held: [...forPayment.values()].filter(Boolean).length };
}

/** WHERE THE PLAYER WALLET IS KEPT: the tab's storage, under the federation and the secret's hash, never the secret. */
// ANOTHER TAB'S SPEND IS SEEN BEFORE THIS TAB SPENDS (kanban #3237, feedback #374/#375 "invalid input: 2-The note is already spent"): a lock
// client reads the wallet from storage once, when it opens, and spends from its own copy in memory after. Two tabs of one phrase (or a tab left
// open while another one played) each held the same notes: one spent them, the other's copy still listed them and handed them to the
// federation again - refused as already spent, the buy or the stake gone with an error. Every write of a wallet now leaves a mark beside it
// (arena.walletgen.<fed16>.<secret16>, this tab's id and a count); a client whose store last saw another mark is stale, and the player wallet
// (openPlayerWallet's freshWallet) opens again from storage before it spends.
const WALLET_GEN_PREFIX = 'arena.walletgen.';
const TAB_MARK = (() => { try { const b = new Uint8Array(6); globalThis.crypto.getRandomValues(b); return toHex(b); } catch { return Math.random().toString(16).slice(2, 14); } })();
let walletGenCount = 0;
// A WALLET CLIENT THAT BROKE WRITES NOTHING MORE (kanban #6823): after a trap in the lock client its memory is not to be trusted. `why` a text: every write of a wallet's store is refused from
// here on, as after a crash of the tab - the next page opens the store as the last whole write left it. null opens them again
let storesShut = null;
export function shutWalletStores(why) { storesShut = why || null; }
const storeOpen = () => { if (storesShut) throw new Error(storesShut); };
export function walletStoreFor(storage, federationId, secret) {
  return walletStoreNamed(storage, `${toHex(federationId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}`);
}
/** The same by the database's name alone (walletName): what puts a kept row back needs no seed (old-store-finish.js, kanban #5414). */
export function walletStoreNamed(storage, name) {
  const prefix = `arena.walletdb.${name}.`;
  const genKey = WALLET_GEN_PREFIX + prefix.slice('arena.walletdb.'.length, -1);
  let seen = null;
  const readGen = () => { try { return storage.getItem(genKey); } catch { return null; } };
  // not marked (storage full): another tab does not see this write - the refusal path below (already spent: opened again, once more) covers it
  // A WRITE NEVER HIDES ANOTHER CLIENT'S (kanban #3783, feedback #560): this set `seen` to its own mark on every write, so a client that wrote after
  // another one (an older client of this tab still finishing a refund's notes, or another tab) took the other's write as seen and never opened
  // again - the refund's 1,940 sat were in storage, the balance read the client's own copy without them. A write over a mark this store did not
  // see leaves it stale, until it is opened again from storage.
  const mark = () => { const t = `${TAB_MARK}.${++walletGenCount}`; try { const was = readGen(); storage.setItem(genKey, t); seen = was === seen ? t : '\u0000another'; } catch { /* see above */ } };
  return {
    stale() { return readGen() !== seen; },
    entries() {
      seen = readGen();
      const out = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith(prefix)) out.push([unpackHex(k.slice(prefix.length)), valueOf(storage, storage.getItem(k))]);
      }
      return JSON.stringify(withCoreVersion(out));   // kanban #4033
    },
    put(k, v) { storeOpen(); putWalletValue(storage, prefix + packHex(k), v); dropRaw(storage, prefix, k); mark(); },   // kanban #1978: the raw row goes once the packed one is written; #3237 the mark
    remove(k) { storeOpen(); storage.removeItem(prefix + packHex(k)); storage.removeItem(prefix + k); mark(); },
  };
}

// THE SPENDS A STALE WALLET NEVER MAKES (kanban #3237): each is made by the wallet as storage holds it now - opened again first when another tab
// wrote it since. And refused as already spent (a write another tab could not mark, an older page's tab), the wallet is opened again from storage
// and the spend made once more - only where the refusal comes with the call itself, so nothing was paid: a submission accepted behind
// (lockSubmit, paySubmit -> lockAccepted) is never made twice here; its refusal opens the wallet again for the next press.
// kanban #3783: and a lock's refund or redeem - its notes are issued by the client that makes it, so it is made by the wallet as storage holds it now
const FRESH_SPENDS = new Set(['sendEcash', 'sendAllEcash', 'withdraw', 'lock', 'lockBoth', 'lockHash', 'lockWithDonations', 'lockSubmit', 'paySubmit',
  'balanceMsat', 'withdrawableMsat', 'refund', 'redeem', 'lockKeptUnder', 'locksByRefundKey', 'paySubmittedFor']);   // kanban #7968: an outdated copy says 'not submitted' for a payment made
// kanban #3783: the client that made a refund or redeem is held while its notes are issued - a client no longer referenced is freed by the
// lock client's FinalizationRegistry, and with it the state machines that would have issued the notes
const ISSUES_NOTES = new Set(['refund', 'redeem']);
const HELD_ISSUERS = 16;
// the acceptance of a submission is read by the client that made it (never one opened since); its refusal as already spent opens the wallet again
const REFUSED_BEHIND = new Set(['lockAccepted']);
const RETRY_SPENDS = new Set(['sendEcash', 'sendAllEcash', 'withdraw', 'lock', 'lockBoth', 'lockHash', 'lockWithDonations']);
const isAlreadySpent = (e) => /already spent/i.test(String((e && e.message) || e));
// kanban #3665: a lock refused as already spent is made again from the notes left - this often at most, no later than the close less this lead,
// the refund of its good notes waited for this long at most
const RELOCK_TRIES = 4, RELOCK_CLOSE_LEAD_MS = 3000, RELOCK_POLL_MS = 150, RELOCK_WAIT_MS = 5000;
// how long a submission's answer is waited for before the entry goes out: a refusal came 183 ms after it (#3664), an acceptance takes ~1.9 s
export const EARLY_REFUSAL_MS = 400;
// THE SAME WALLET SPENT ON ANOTHER ORIGIN (kanban #3995, #3930 step 3, spec §24C.1): a wallet signed in by name + PIN (or by its words) is open
// at more than one origin - the login page at its main place and an IPFS copy, two devices - and no origin sees another's storage. The federation
// spends a note once: the second spend is refused "already spent" and nothing of it is paid. Opened again from this origin's storage, the client
// still lists the notes the other origin spent and lacks the change the other origin was issued. So a refusal that no write of this browser
// explains (the store not stale: no tab here wrote since the client read it), or a refusal of a client already opened again after one, is
// another origin's spend: the wallet is RECOVERED from the federation (`recoverAfresh`: Fedimint's mintv2 recovery into an emptied store, the stale copy kept beside it)
// and the spend made once more from the notes the federation says are left - or refused by name when they no longer cover it.
const AFRESH_STEP = 'your wallet is being read back from the federation', notReadNow = (waits) => Object.assign(new Error(`the wallet is not read back now: ${waits}`), { waits });
const ELSEWHERE_STEP = 'this wallet was spent on another page or device - recovering it from the federation and spending once more';
// THE RECOVERED NOTES ARE NOT ALL IN AT ONCE (measured on the devnet, 2026-11-29: the recovering client spent at once read "Insufficient funds"
// while the store it recovered into held 1 700 384 msat; the other origin's change may also still be being issued): a recovered wallet that
// cannot cover the spend is opened again from its store after elsewhereSettleMs, ELSEWHERE_TRIES passes in all, before the refusal is said
export const ELSEWHERE_TRIES = 3;
let elsewhereSettleMs = 3000;
export function setElsewhereSettleMs(ms) { elsewhereSettleMs = Math.max(0, Number(ms) || 0); }
let elsewherePaysMs = 3000;   // how long a payment out that was itself refused is given to end its step (kanban #6019: gone within 0.4 s on the test network)
export function setElsewherePaysMs(ms) { elsewherePaysMs = Math.max(0, Number(ms) || 0); }
/** Is a Lightning payment out of this wallet running? Its step, as the shipped client writes it (measured 2026-12-23): a1 <operation> 00 (the Lightning module, in all three federations' configs) 00 (a send) <length> <operation> ... -
 *  the e-cash module's stand under 02, an invoice in under 00 01, a transaction under ff. */
const paySteps = (keys) => keys.some((k) => { const m = /^a1([0-9a-f]{64})0000(?:fd[0-9a-f]{4}|[0-9a-f]{2})([0-9a-f]{64})/.exec(k); return !!m && m[1] === m[2]; });
const payingOut = (keys) => !keys.some((k) => /^ff002[01]/.test(k)) && paySteps(keys);
/** Is a failed Lightning payment being refunded (kanban #7958)? A transaction's running step (a1 <operation> fdffff) whose operation also has a send step, running or ended
 *  (a1 / a2 <operation> 0000; an ended step is kept under a2, read in real stores). A transaction step of an operation with no send step is not one. */
const refunding = (keys) => keys.some((k) => { const m = /^a1([0-9a-f]{64})fdffff/.exec(k); return !!m && keys.some((s) => (s.startsWith(`a1${m[1]}0000`) || s.startsWith(`a2${m[1]}0000`))); });
const moneyOut = (keys) => payingOut(keys) || refunding(keys);   // a read-back waits for either, and no copy holding either is written over
const isShort = (e) => /insufficient (funds|balance)/i.test(String((e && e.message) || e));
const READS_ONLY = new Set(['balanceMsat', 'withdrawableMsat', 'issuingMsat', 'issuingDetail', 'pendingOutputs', 'gateways', 'gatewayFees', 'feeRule', 'guardians', 'lockStatus', 'sendLog', 'sentEcash', 'warmBlockCount', 'paySubmittedFor', 'lockKeptUnder', 'locksByRefundKey']);
export function freshWallet(client, store, reopen, onStep = () => {}, recoverAfresh = null, putOff = false, readBacks = null) {
  if (!client || typeof client !== 'object' || !store || typeof store.stale !== 'function') return client;
  let inner = client, st = store, reopening = null, forced = false, elsewhere = putOff && typeof recoverAfresh === 'function';
  const madeBy = new Map();   // kanban #3781: operation -> the client that made the receive
  const issuers = [];          // kanban #3783: the clients that made the last refunds and redeems, held
  const afterRefusal = new WeakSet();   // kanban #3995: the clients opened again from storage because a spend was refused
  const canAfresh = typeof recoverAfresh === 'function';
  // kanban #6824: THE CALLS THAT RUN: a withdrawal asks a gateway before the wallet writes anything of it. Reads move nothing
  let running = 0, paying = 0;   // `paying`: withdrawals among them
  const counted = (p, v) => { if (READS_ONLY.has(p) || !v || typeof v.then !== 'function') return v; const out = p === 'withdraw' ? 1 : 0; running++; paying += out; const done = () => { running--; paying -= out; }; v.then(done, done); return v; };
  const again = (why, cause = 'stale', heal = null, spend = null) => {
    if (!reopening) {
      reopening = (async () => {
        onStep(why);
        const r = cause === 'elsewhere' || cause === 'heal' ? await recoverAfresh(inner, heal && { ...heal, idle: () => running === 0 && heal.idle() }, { pays: () => paying > (spend && spend.own ? 1 : 0), waitMs: spend && spend.refused ? elsewherePaysMs : 0 }) : await reopen();
        inner = r.client; st = r.store; forced = false; elsewhere = false;
        if (cause === 'refused') afterRefusal.add(inner);
        return inner;
      })().finally(() => { reopening = null; });
    }
    return reopening;
  };
  // kanban #3995: recovered from the federation and spent once more - recovered again while the notes found do not cover it (see above)
  const spendRecovered = async (p, a) => {
    let last = null;
    for (let i = 0; i < ELSEWHERE_TRIES; i++) {
      if (i) await new Promise((r) => setTimeout(r, elsewhereSettleMs));
      // the first pass recovers; the later ones open the recovered store again (measured: the recovering client still read 0 msat while its
      // store held the 1 700 384 recovered - a client opened again from that store spent them; recovering again would only start over)
      const c = await again(i ? 'the recovered notes are not all in yet - opening the recovered wallet again' : ELSEWHERE_STEP, i ? 'stale' : 'elsewhere', null, { own: p === 'withdraw', refused: true }).catch((e) => { if (e && e.waits) elsewhere = true; throw e; });   // put off: the next call asks again
      try { return await c[p](...a); } catch (e) { last = e; if (!isShort(e) && !isAlreadySpent(e)) throw e; }
    }
    throw last;
  };
  const current = (p) => (reopening ? reopening : elsewhere ? again(ELSEWHERE_STEP, 'elsewhere', null, { own: p === 'withdraw' }).catch((e) => { if (e && e.waits && (READS_ONLY.has(p) || ISSUES_NOTES.has(p))) return inner; throw e; })   // a balance is read as this copy knows it, and a payout or a refund spends no note of it
    : (forced || st.stale()) ? again('another tab of this browser changed this wallet - opening it again from storage', forced ? 'refused' : 'stale') : Promise.resolve(inner));
  const wrapped = new Proxy(client, {
    get(_t, p) {
      if (p === FRESH_INNER) return inner;
      if (p === 'reopening') return reopening;   // kanban #7924: whoever gives the wallet up keeps its phrase until this has ended (left-locks.js)
      if (p === 'readBacks' && readBacks) return readBacks;   // kanban #7968: a write-ahead keeps it (paid-records.js)
      // kanban #5414: asked for by a caller whose handed-out notes the federation refused as spent; opened once more after, as spendRecovered does (the notes are not all in at once)
      // WHOEVER ASKS (kanban #6019: "Read everything" and the look after another device's full read asked with no word, and emptied a wallet whose withdrawal was running): the same checks before the
      // store is emptied (notNow), and not while a call of the wallet runs. It throws with the reason; nothing is emptied then
      if (p === 'recoverAfresh') return canAfresh ? async (ask = {}) => { let begun = false; const heal = { asked: true, idle: () => true, now: () => Date.now(), ...(ask || {}), begun: () => { begun = true; if (ask && ask.begun) ask.begun(); } }; await again(heal.asked && !heal.look ? AFRESH_STEP : HEAL_WORDS, 'heal', heal); if (!begun) throw notReadNow('it was just being opened again'); await new Promise((r) => setTimeout(r, elsewhereSettleMs)); await again('the recovered wallet is opened', 'stale'); } : undefined;
      const v = inner[p];
      if (typeof v !== 'function') return v;
      // A RECEIVE IS AWAITED ON THE CLIENT THAT MADE IT (kanban #3781, feedback #511: the second faucet top-up was paid, the wallet was opened again
      // from storage by a balance read between the invoice and its wait, and the wait went to the new client - "Operation not found", nothing
      // claimed). The operation lives in the state machines of the client that made it; that client is kept for its wait.
      if (p === 'receive') {
        const made = inner;
        return (...a) => counted(p, (async () => {
          const r = await made.receive(...a);
          try { const op = JSON.parse(r).operation; if (op) { madeBy.set(String(op), made); if (madeBy.size > 256) madeBy.delete(madeBy.keys().next().value); } } catch { /* no operation named: waited on the current client */ }
          return r;
        })());
      }
      if (p === 'awaitReceive') {
        // kept after the wait too: a page's resume and the offer's own watch may both wait on one operation
        return (op, ...a) => counted(p, (async () => (madeBy.get(String(op)) || inner).awaitReceive(op, ...a))());
      }
      const made = inner;
      if (typeof p !== 'string' || !(FRESH_SPENDS.has(p) || REFUSED_BEHIND.has(p))) return (...a) => counted(p, v.apply(made, a));
      return (...a) => counted(p, (async () => {
        const c = REFUSED_BEHIND.has(p) ? made : await current(p);
        if (ISSUES_NOTES.has(p) && !issuers.includes(c)) { issuers.push(c); if (issuers.length > HELD_ISSUERS) issuers.shift(); }
        try { return await c[p](...a); } catch (e) {
          if (!isAlreadySpent(e)) throw e;
          // kanban #3995: no tab of this browser wrote the wallet since it was read (or it was read again after a refusal already): spent elsewhere
          const spentElsewhere = canAfresh && (afterRefusal.has(c) || !st.stale());
          if (!RETRY_SPENDS.has(p)) { if (spentElsewhere) elsewhere = true; else forced = true; throw e; }
          if (spentElsewhere) return spendRecovered(p, a);
          const c2 = await again('the federation counts a note of this wallet spent - opening the wallet again from storage and spending once more', 'refused');
          try { return await c2[p](...a); } catch (e2) {
            if (!isAlreadySpent(e2) || !canAfresh) throw e2;
            return spendRecovered(p, a);
          }
        }
      })());
    },
  });
  return wrapped;
}
const FRESH_INNER = Symbol('freshWallet.inner');

/**
 * A SEED BROUGHT FROM ANOTHER DEVICE RECOVERS ITS WALLET (2026-10-04: "patch Fedimint's recovery so it runs in
 * the browser, then measure the second device finding the notes the first device held"). The page marks a seed the player
 * typed in (24 words or 64 hex); a player wallet of that seed that this browser keeps nothing of is then RECOVERED from the
 * federation (LockClient.recover: Fedimint's own mintv2 recovery, the notes this secret's keys made) instead of joined
 * empty. Only an imported seed: a seed this page made has no notes anywhere else, and its first open stays a plain join.
 * The mark is per seed, never the seed: the key is a hash of it. A wallet already kept here opens as before.
 */
const recoverMarkKey = (seed) => `arena.recover.${toHex(sha256(seed)).slice(0, 16)}`;
export function markSeedRecover(storage, seedHex) {
  if (!storage || !/^[0-9a-f]{64}$/i.test(String(seedHex || ''))) return false;
  storage.setItem(recoverMarkKey(fromHex(String(seedHex).toLowerCase())), '1');
  return true;
}
export const seedRecovers = (storage, seed) => {
  try { return !!(storage && seed instanceof Uint8Array && storage.getItem(recoverMarkKey(seed)) === '1'); } catch { return false; }
};

/**
 * THE CHECKS A PAYING ROUND'S STAKE IS HELD TO, before the player wallet is even opened: a round that names a
 * federation, custody fields in full (M3 W7, §23), an invite to reach it, a lock client to reach it with.
 */
function paysIntoALock(round, invite, LockClient) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so its stake is not a lock');
  // A MARKET ROUND'S LOCK SPAN is checked by its terms - the page set them on the round (its market's); else 144
  const custody = custodyFieldsAreValid(round, { manifest: round.marketTerms ? { resultType: 2, marketTerms: round.marketTerms } : null });
  if (!custody.ok) throw new Error(`no stake is locked to this round: ${custody.why}`);
  if (!invite)
    throw new Error('this round\'s stake goes into a federation lock, and the link names no federation '
      + 'to make it in - add federation=<invite code>');
  if (!LockClient || typeof LockClient.join !== 'function')
    throw new Error('a stake lock is made by the lock client, and none was loaded');
}

/**
 * THE PLAYER WALLET FOR THIS ROUND'S FEDERATION: joined under `walletSecretFor(seed, federationId)`, kept in the tab
 * per federation. Two paying rounds of one federation open the same wallet. Returns the lock client over it.
 */
// ONE OPEN WALLET PER LOCK CLIENT, TAB STORE AND WALLET SECRET (INSTANT-1527, 2026-09-30 15:23: the slow steps do
// not sit in front of the user). The page opens the player wallet in the lobby, before PLAY - joining the federation is
// the slowest step of a paying join - and the deposit, the lock and the withdraw use that same open client rather than
// joining again on the same store. A join that failed is not kept.
const openWallets = new WeakMap();
// kanban #6018: the opens that recover a wallet from the federation (a heavy download: the federation's whole issuance history), kept while they run
const stillRecovering = new WeakMap();   // the open -> its progress
const notOpenedIn = (ms, recoveryRunning) => Object.assign(new Error(`the federation did not open the player wallet in ${Math.round(ms / 1000)} s - press PLAY again`
  + (recoveryRunning ? ' (its recovery from the federation goes on and is resumed)' : '')), { recoveryRunning: !!recoveryRunning });
// ONE RECOVERY AT A TIME IN A TAB (kanban #6018, #7016): the next one starts when none that runs has read on for its own standstill limit (the player's federation sooner, beside one read at the most, recovery-turn.js). One federation that does not answer so holds no other
// wallet: it runs on beside the next. What another recovery reads is no progress of this one's
const recoveriesRun = new Set(), recoveriesWait = [];   // { progress, storage, seed, atMs, start }
const RECOVERY_FIRST_MS = 10000;   // so long an older federation's recovery waits for the one the player is in to be opened (after a reload the older one may be asked for first)
let recoveryLook = null, recoveryFirst = null;
// THE ONE CLOCK OF THE TURN, THE REFUSAL AND THE WORDS: a read is silent after its limit of time awake. A beat every 5 s while anything is waited for; one that comes late: the page slept, and what runs
// gets its time again. A hidden tab's timers come up to a minute late, one after the other, and it is awake: only the first of such a row counts as a sleep, unless one is over 90 s late
const BEAT_MS = 5000, BEAT_LATE_MS = 10000, PAGE_SLEPT_MS = 90000;
const clock = { users: new Set(), beatMs: 0, wokeMs: 0, late: false, timer: null };
function awake() {
  const now = Date.now(), gap = now - clock.beatMs;
  if (!clock.users.size || gap < BEAT_MS / 2) return;   // another timer beside the beat
  const late = gap > BEAT_LATE_MS;
  if (late && (!clock.late || gap > PAGE_SLEPT_MS)) clock.wokeMs = now;
  clock.late = late; clock.beatMs = now;
}
function watchClock(user) {
  awake(); clock.users.add(user);
  if (clock.timer) return;
  clock.beatMs = Date.now(); clock.late = false;
  const beat = () => { awake(); clock.timer = clock.users.size ? setTimeout(beat, BEAT_MS) : null; if (clock.timer && clock.timer.unref) clock.timer.unref(); };
  beat();
}
const silentSince = (r) => Math.max(r.atMs, clock.wokeMs);
// THE READS OF EACH STORE THAT HAVE NOT ENDED: storage -> `<federation>:<secret>` -> { progress, ended }. Two readers never run over one store, however long the first is silent and whoever has given it up:
// both write the store, and a late row of one could bring back notes the other's wallet has spent
const storeReads = new WeakMap();
const storeRead = (storage, key) => (storage && storeReads.get(storage) ? storeReads.get(storage).get(key) : undefined);
function holdStore(storage, key, read, progress) {
  if (!storage) return;
  const m = storeReads.get(storage) || storeReads.set(storage, new Map()).get(storage), r = { progress }, done = () => { if (m.get(key) === r) m.delete(key); };
  r.ended = read.then(done, done); m.set(key, r);
}
// HOW FAR A RECOVERY IS, READ FROM ITS OWN CHECKPOINT (kanban #6019, play tests 2026-12-21: 4 runs gave a recovery up at 180 s that was still reading;
// measured on the shipped lock client: 1,626,251 items in slices of 10,000, about 1.1 MB each). Fedimint's mintv2 recovery writes its state row into
// this page's store after every slice it scanned - module key ff<instance>21, value: next item and total, each a BigSize. Only that row counts as
// progress: the client writes others (the guardians' addresses) whether or not anything of the history arrives.
const RECOVERY_ROW = /^ff(?:[0-9a-f]{2}|fd[0-9a-f]{4})21$/i;
export function recoveryCheckpoint(keyHex, valueHex) {
  if (!RECOVERY_ROW.test(String(keyHex || ''))) return null;
  const v = String(valueHex || '');
  let at = 0;
  const next = () => {
    const first = parseInt(v.slice(at, at + 2), 16), len = first < 0xfd ? 0 : first === 0xfd ? 4 : first === 0xfe ? 8 : 16;
    const hex = len ? v.slice(at + 2, at + 2 + len) : v.slice(at, at + 2);
    if (Number.isNaN(first) || hex.length < (len || 2) || !/^[0-9a-f]+$/i.test(hex)) throw new Error('short');
    at += 2 + len;
    return Number(BigInt('0x' + hex));
  };
  try { const done = next(), total = next(); return done <= total ? { done, total } : null; } catch { return null; }
}
// THE POINTS KEPT FOR A WALLET'S OTHER DEVICES (wallet-point.js restorePoints: { load, save }), set by a page that has the player's way out of a faulty one (wallet-page.js: "Read everything",
// and readAgainDue at every open). Not set: no point is learned or used, every read back is a full one.
// `learnOnly` (kanban #7016, #7595): a lobby that holds the phrase itself has no such way out, so it never starts a read at a point; but each full read it makes anyway leaves one, and the
// wallet of a player of today opens in the wallet frame from there instead of reading the whole history (187 MB) once more
let restoreRelay = null;
export function useRestorePoints(b) { restoreRelay = b && typeof b.load === 'function' && typeof b.save === 'function' ? b : null; }
const POINT_ROWS = Object.freeze(['point', 'pointasked', 'pointread', 'pointbegan', 'fullread']);
const pointRow = (name, federationId, secret) => `arena.wallet.${name}.${toHex(federationId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}`;
const heardOf = (named) => restoreRelay.load(named).catch(() => ({ heard: false, point: null }));
/** HOW A READ BEGAN: { full: the player asked for all of it, g: the generation it knew, rules: those that learned the point it started from (0: it started at the first item) } */
const readRow = (t) => { try { const j = JSON.parse(t); return j && Number.isSafeInteger(j.g) && Number.isSafeInteger(j.rules) ? { full: j.full === true, g: j.g, rules: j.rules, n: Number.isSafeInteger(j.n) ? j.n : 0 } : null; } catch { return null; } };
const pointEnds = new Map();   // the reads that ended and are still being written down, by the wallet's row
/** THE PLAYER ASKS FOR A FULL READ (kanban #6019: a point that misses a note would hide it for good): the wallet's next read back starts at the first item, on this device, also after a
 *  reload, and what it learns is a new generation: every earlier point, here and on the relay, stands no more. */
export function askFullRead(storage, seed, federationId) { storage.setItem(pointRow('fullread', federationId, walletSecretFor(seed, federationId)), '1'); }
/**
 * IS THIS COPY OF THE WALLET TO BE READ BACK ONCE MORE? When it was read from a point of a rule that was voided since; and when the player has read the wallet in full on another device since -
 * the point this copy started from may have been the faulty one. The relay is asked once a day at most, and what this device has not told it yet is told on the same way.
 */
export async function readAgainDue(storage, seed, federationId, { now = () => Date.now(), bad = undefined } = {}) {
  if (!restoreRelay) return false;
  const secret = walletSecretFor(seed, federationId), named = { secret, federation: toHex(federationId) }, askedRow = pointRow('pointasked', federationId, secret), readKey = pointRow('pointread', federationId, secret);
  await pointEnds.get(readKey);
  const read = readRow(storage.getItem(readKey)) || { g: 0, rules: 0 };
  if (!rulesGood(read.rules, bad)) return true;
  if (now() - Number(storage.getItem(askedRow) || 0) < 86_400_000) return false;
  const own = pointOfText(storage.getItem(pointRow('point', federationId, secret)), bad), got = await heardOf(named);
  if (!got.heard) return false;
  const told = !own || furtherPoint(got.point, own) !== own || await restoreRelay.save({ ...named, point: own }).catch(() => false);
  if (told) storage.setItem(askedRow, String(now()));
  return !!got.point && got.point.g > read.g;
}
/**
 * THE FIRST POINT OF A WALLET MADE JUST NOW (kanban #6019; wallet-born.js): `n` an item of the federation's history before anything of this wallet, nothing open there. Kept here and told to the
 * relay like the point of a read. Not over one that is there: that wallet was read before, and is not new. -> whether it is kept here
 */
export async function keepFirstPoint(storage, seed, federationId, n) {
  if (!restoreRelay || !storage || !Number.isSafeInteger(n) || n <= 0) return false;
  const secret = walletSecretFor(seed, federationId), named = { secret, federation: toHex(federationId) }, row = pointRow('point', federationId, secret);
  if (storage.getItem(row) !== null || (await heardOf(named)).point || storage.getItem(row) !== null) return false;
  const point = { n, open: [], g: 0, rules: POINT_RULE };
  storage.setItem(row, pointText(point));   // should telling the relay fail, readAgainDue tells it
  if (await restoreRelay.save({ ...named, point }).catch(() => false)) storage.setItem(pointRow('pointasked', federationId, secret), String(Date.now()));
  return true;
}
const recoveries = new Map();   // `<federation>:<secret print>` -> { federation, done, total, running, atMs } of this tab
const standsStill = (r) => !!(r && r.running) && Date.now() - clock.beatMs <= BEAT_LATE_MS && Date.now() - silentSince(r) >= r.stillMs;   // no beat since: it has just woken
/** Resolves as `p` does; rejects by name once the recovery `progress` tells of has read nothing for `stillMs` (a page that slept starts the wait again). Waiting for its turn is no standstill (kanban #7016). */
function untilStandstill(p, stillMs, progress) {
  let since = 0, timer = null, over = false; const user = {};
  return new Promise((ok, no) => {
    const look = () => {
      awake(); const left = Math.max(since, silentSince(progress)) + stillMs - Date.now();
      if (left <= 0) { no(notOpenedIn(stillMs, true)); return; }
      timer = setTimeout(look, left);
    };
    progress.turn.then(() => { if (!over) { watchClock(user); since = Date.now(); look(); } });
    p.then(ok, no);
  }).finally(() => { over = true; clearTimeout(timer); clock.users.delete(user); });
}
const percentOf = (r) => (r && r.total > 0 ? Math.floor(100 * r.done / r.total) : null);
/** The recovery running in this tab, for the page to say - the player's federation while it is read, else the one that moved last: { federation, done, total, percent, still }; null when none runs. `still`: its federation does not answer. */
export function recoveryNow() {
  const r = [...recoveries.values()].filter((x) => x.running).sort((a, b) => (b.federation === recoveryFirst) - (a.federation === recoveryFirst) || b.atMs - a.atMs)[0];
  return r ? { federation: r.federation, done: r.done, total: r.total, percent: percentOf(r), still: standsStill(r) } : null;
}
/**
 * WHETHER THIS SEED'S WALLET IN `federationId` STILL HAS TO BE RECOVERED HERE (kanban #6019): null when it is open for use; else
 * { running, done, total, percent, still } - so no stake or order is started for a round before the wallet that pays it is there.
 */
export function walletRestoring(storage, seed, federationId) {
  try {
    if (!storage || !(seed instanceof Uint8Array)) return null;
    const fed = toHex(federationId), secret = walletSecretFor(seed, federationId), print = toHex(sha256(secret)).slice(0, 16);
    const r = recoveries.get(`${fed}:${print}`);
    const begun = storage.getItem(`arena.wallet.recovering.${fed.slice(0, 16)}.${print}`) === '1';
    const due = !begun && seedRecovers(storage, seed) && storage.getItem(`arena.wallet.recovered.${fed.slice(0, 16)}.${print}`) === null && !pendingDeposits(storage, federationId).length
      || !begun && pocketReadNow(storage, seed, federationId);   // kanban #7593
    if (!begun && !due) return null;
    return { running: !!(r && r.running), done: r ? r.done : 0, total: r ? r.total : 0, percent: percentOf(r), still: standsStill(r), ...(storage.getItem(`arena.wallet.healing.${fed.slice(0, 16)}.${print}`) === '1' ? { heal: true } : {}) };
  } catch { return null; }
}
/** The same in a player's words. */
export const restoringWords = (r) => r && r.heal ? HEAL_WORDS + (r.percent !== null && r.percent !== undefined ? ' (' + r.percent + ' % read)' : '')
  : r && r.still ? 'The federation that holds this wallet does not answer at the moment, so your wallet is not restored yet. Your sats are safe; it goes on as soon as the federation answers.'
  : 'Your wallet is being restored on this device' + (r && r.percent !== null && r.percent !== undefined ? ': ' + r.percent + ' % read' : '') + '. Your sats are safe; you can play as soon as it is done.';
/**
 * A WALLET JOINED EMPTY BEFORE #6780 IS READ BACK (kanban #6824): its store was emptied for a read-back that never got going, and a new, empty wallet was joined there - 0 sat, or only what
 * came in since. It is known by two things together: the copy kept when the store was emptied (arena.walletstale.*), and a lock client that says it is a new wallet (row 31 below, measured on the
 * shipped client; no such row reads as that too). A read-back that worked leaves another word there for good, so this happens once. Its present notes are the same seed's: the read finds
 * them with the old ones.
 */
const FRESH_WALLET = new Set(['01020000', '00020000']);   // complete, and still being set up; a recovered one: 0003010100, then 01020100
export const HEAL_AGAIN_MS = 86_400_000, HEAL_WORDS = 'We are checking your wallet again, this can take some minutes; your balance may go up';
export const walletName = (federationId, secret) => `${toHex(federationId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}`, healRow = (name, federationId, secret) => `arena.wallet.${name}.${walletName(federationId, secret)}`;
/** kanban #7531: the name a row of one phrase and one federation is kept under in this browser - `fed16.tag`, the form of walletName: one-way, never the phrase or a secret. `fed16`: the federation's first 16 hex (the wallet secret takes 32 bytes: filled with zeros). */
export const phraseRowName = (seed, fed16) => walletName(fromHex(fed16), walletSecretFor(seed, fromHex(fed16 + '0'.repeat(48))));
/** HOW OFTEN THIS WALLET'S STORE WAS EMPTIED (kanban #7968), `name` as walletName: a read-back from the federation does not show single payments, so a
 *  payment's tag from before it is gone (paid-records.js paidRecordSubmittedFor). Raised before the store is emptied; only ever compared, never a clock. */
const readBacksOf = (storage, name) => Number(storage.getItem(`arena.wallet.readbacks.${name}`) || 0);
const countReadBack = (storage, name) => putRoomy(storage, `arena.wallet.readbacks.${name}`, String(readBacksOf(storage, name) + 1));
const walletRows = (storage, federationId, secret) => new Map(JSON.parse(walletStoreFor(storage, federationId, secret).entries()).map(([k, v]) => [String(k).toLowerCase(), String(v).toLowerCase()]));
const joinedEmpty = (storage, federationId, secret) => {
  if (storage.getItem(`arena.walletstale.${walletName(federationId, secret)}`) === null) return false;
  const rows = walletRows(storage, federationId, secret);
  return rows.has('2f') && (!rows.has('31') || FRESH_WALLET.has(rows.get('31')));
};
// e-cash of this federation out of a wallet and not in another yet (ecash-transfer.js): a read-back finds those notes again beside their record. A short or refused one is evidence, no money
const ecashOut = (storage, fed16) => storageKeys(storage).some((k) => {
  const [, kind] = /^arena\.ecash\.(pending|exchange)\./.exec(k) || []; if (!kind) return false;
  let r = null; try { r = JSON.parse(storage.getItem(k)); } catch { /* counts */ }
  if (r && (r.state === 'short' || r.state === 'refused' || r.look)) return false;
  const of = r ? [r.fed, ...(kind === 'exchange' ? [r.from, r.to] : [])].filter((x) => /^[0-9a-f]{16,}$/i.test(String(x))).map((x) => String(x).toLowerCase().slice(0, 16)) : [];
  return !of.length || of.includes(fed16);
});
const HEAL_ROUND_MS = 2 * 86_400_000, HEAL_SAY_MS = 3 * 86_400_000, UNWITNESSED_HOLD_MS = 14 * 86_400_000;
/**
 * A POCKET MOVED THIS PLAYER'S SATS (kanban #7593: the pocket was on for some hours; signed in again without it, the node opened its copy from before, and what had come and gone was missing
 * from the balance). With a pocket the wallet frame's own copy pays and receives and the one kept at this node is told nothing. So a wallet that was signed in to is read on from its own point (below), once for each
 * mark of a pocket: the time its lobby last ran or its main balance last changed (pocket-lobby.js), or, of a page from before that mark, the wallet frame it left here.
 */
export const POCKET_USED_KEY = 'arena.pocket.used';
const pocketMark = (storage) => storage.getItem(POCKET_USED_KEY) || (storage.getItem('arena.wallet.frame') !== null ? 'frame' : null);
const notePocketRead = (storage, federationId, secret) => { try { const m = pocketMark(storage); if (m !== null) storage.setItem(healRow('pocketread', federationId, secret), m); } catch { /* no room: read once more */ } };
// only the wallet of the phrase this tab plays with: one of another phrase, opened for a moment to move its sats, would read for minutes behind a wait of seconds. It is read at its own sign-in
let ownPhrase = null;
export function useOwnPhrase(fn) { ownPhrase = typeof fn === 'function' ? fn : null; }
const pocketReadOwed = (storage, seed, federationId) => {
  if (ownPhrase && String(ownPhrase()).toLowerCase() !== toHex(seed)) return false;
  const m = seedRecovers(storage, seed) ? pocketMark(storage) : null;
  return m !== null && storage.getItem(healRow('pocketread', federationId, walletSecretFor(seed, federationId))) !== m;
};
// a stake handed to the guardians by a tab that closed before it had the answer: the wallet's own log alone can tell whether it was made (keptLockStake), and a read-back does not bring the log back
// Answers what to say, or null. Only stakes of rounds closed unchecked (unnamedStake) are left: the words say when the read is open again.
// An old "failed" needs one answered look too (kanban #7986): the 2 days alone never empty the only log that may name its stake
// Past the 2 days it holds up only a store that may name its stake: the one with its witness row. Without a witness any store, for 14 days (no curve here to say whose refund key it is)
const lockUnanswered = (storage, seed, federationId, now) => {
  let until = 0, old = 0, unasked = false;
  const mayName = (r) => {
    if (!LOG_ROW.test(String(r.log || ''))) return now() - Number(r.atMs) <= UNWITNESSED_HOLD_MS;
    try { return storeKeysOf(storage, federationId, seed).includes(r.log); } catch { return true; }
  };
  for (const k of storageKeys(storage)) {
    if (!k.startsWith('arena.lock.intent.')) continue;
    const r = readJson(storage, k);
    if (r && ((r.failed && !oldFailed(r)) || r.txid)) continue;   // an old "failed" may stand over a stake that is out
    if (oldFailed(r) && r.lookedMs) continue;   // until the wallet's list was asked about it (markLooked)
    if (r && now() - Number(r.atMs) > HEAL_ROUND_MS) { unasked = unasked || (oldFailed(r) && !r.askedMs && mayName(r)); continue; }
    if (!r || !(r.closed || oldFailed(r)) || !Number.isFinite(Number(r.atMs))) return 'a stake of it is still being locked';
    if (oldFailed(r) && !r.closed) old = Math.max(old, Number(r.atMs) + HEAL_ROUND_MS);
    else until = Math.max(until, Number(r.atMs) + HEAL_ROUND_MS);
  }
  const at = (ms) => new Date(Math.ceil(ms / 60000) * 60000).toISOString().slice(0, 16).replace('T', ' ');
  if (unasked) return 'A stake of an earlier round could not be checked yet. Open the lobby with your wallet online, then try again.';
  if (old) return `A stake of an earlier round could not be checked yet. The whole wallet can be read again after ${at(Math.max(old, until))} UTC.`;
  return until ? `A stake of an earlier round could not be checked. The whole wallet can be read again after ${at(until)} UTC.` : null;
};
// a round still open or owed holds nothing up: its payout is asked of the seats by its own record, not by this store
const pocketWaits = (storage, seed, federationId, { now = () => Date.now(), invoices = true } = {}) => notNow(storage, seed, federationId, { now, invoices, rounds: false }) || lockUnanswered(storage, seed, federationId, now);
// ITS OWN POINT: Fedimint leaves the state of a finished read in the store for good - the item it ended at and every note open there (lib.rs recover) - and that is a point (restore-point.js) made by
// this very wallet, whatever it spent since. A read from there takes what the federation did since the last read here, about 1.4 MB a day, and not the whole history (some 200 MB: never by itself).
// null: a wallet made new here, or more notes than a point carries; it is opened as it is, and the page offers the whole read as a button (readWholeWallet)
const ownPoint = (rows) => { const found = [...rows].map(([k, v]) => (RECOVERY_ROW.test(k) ? checkpointRow(k, v) : undefined)).filter((c) => c !== undefined), c = found.length === 1 ? found[0] : null; return c && c.n > 0 && c.open.length <= POINT_NOTES_MAX ? { n: c.n, open: c.open, g: 0, rules: POINT_RULE } : null; };
const pocketPoint = (storage, seed, federationId) => (pocketReadOwed(storage, seed, federationId) ? ownPoint(walletRows(storage, federationId, walletSecretFor(seed, federationId))) : null);
const pocketReadNow = (storage, seed, federationId) => pocketPoint(storage, seed, federationId) !== null && !pocketWaits(storage, seed, federationId);
/** Something of this wallet was taken that this copy does not know of: it is read on from its own point once more at its next open. */
export function readOnAgain(storage, seed, federationId) { storage.removeItem(healRow('pocketread', federationId, walletSecretFor(seed, federationId))); }
/** What the page offers beside the balance of a wallet a pocket paid from: 'due' - it was not read since, the number may be wrong; 'read' - it was read on from its own point, and the whole read stays
 *  as the player's way out; null - no pocket, or he had the whole read already. */
export function pocketReadState(storage, seed, federationId) {
  try {
    if (pocketReadOwed(storage, seed, federationId)) return 'due';
    const m = seedRecovers(storage, seed) ? pocketMark(storage) : null; return m === null || (ownPhrase && String(ownPhrase()).toLowerCase() !== toHex(seed)) || storage.getItem(healRow('pocketwhole', federationId, walletSecretFor(seed, federationId))) === m ? null : 'read';
  } catch { return null; }
}
/** 'read' where this copy of the wallet was read from a kept point (kanban #8375), else null: what the page offers for a play wallet, as pocketReadState for the main one. */
export function readFromPoint(storage, seed, federationId) { const r = readRow(storage.getItem(pointRow('pointread', federationId, walletSecretFor(seed, federationId)))); return r && r.rules ? 'read' : null; }
/** THE WHOLE READ, ASKED FOR BY THE PLAYER: throws with the reason (`waits`) when it may not begin now; nothing is emptied then. */
export async function readWholeWallet(client, { storage, seed, federationId, idle = () => true }) {
  const why = !client || typeof client.recoverAfresh !== 'function' ? 'this browser cannot read it back' : pocketWaits(storage, seed, federationId); if (why) throw notReadNow(why);
  const secret = walletSecretFor(seed, federationId), m = pocketMark(storage); storage.removeItem(healRow('pocketpoint', federationId, secret));
  if (restoreRelay && !restoreRelay.learnOnly) askFullRead(storage, seed, federationId);   // kanban #8375: else it would start at the point that may be the faulty one
  await client.recoverAfresh({ idle, rounds: false }); try { if (m !== null) storage.setItem(healRow('pocketwhole', federationId, secret), m); } catch { /* offered again */ }
}
/** Is a wallet of this phrase to be read back here before its sats are known? The number kept from the last visit is then not said (index.html). */
export function readBackOwed(storage, seed) {
  try { return ledgerFederations(storage).map(fromHex).some((f) => storage.getItem(healRow('recovering', f, walletSecretFor(seed, f))) === '1' || pocketReadNow(storage, seed, f)); } catch { return false; }
}
/**
 * IS IT SUCH A WALLET, AND WHY IS IT NOT READ BACK NOW: { empty, why } - `why` null: it may be, or a player's words for what it waits for: something of it under way (a state machine the lock
 * client still runs, rows a1: a payment out that may come back, notes being issued), its e-cash on the way, an open invoice of this phrase (its claim lives in the store; after two days it has run
 * out, and one paid is found by the deposit scan. `invoices` false: the caller has seen to them), a paid round of the seed open or owed (a collect not done, up to two days after its entry
 * closed), another read-back, or one begun within a day.
 */
function healState(storage, seed, federationId, { now = () => Date.now(), invoices = true } = {}) {
  const secret = walletSecretFor(seed, federationId), row = (name) => storage.getItem(healRow(name, federationId, secret));
  const pocket = !joinedEmpty(storage, federationId, secret) && pocketPoint(storage, seed, federationId) !== null;   // kanban #7593: put off at its open, or the pocket went on in another tab
  if (!pocket && !joinedEmpty(storage, federationId, secret)) return { empty: false, why: null };
  if (row('healsince') === null) { try { storage.setItem(healRow('healsince', federationId, secret), String(now())); } catch { /* said later */ } }
  const why = (pocket ? pocketWaits : notNow)(storage, seed, federationId, { now, invoices })
    || (now() - Number(row('healtry') || 0) < HEAL_AGAIN_MS ? (pocket ? 'it was read within the last day, and that is done once a day' : 'the last try did not get through, and it is tried once a day') : null);
  return { empty: true, pocket, why };
}
/** Does a payment out of this wallet still run, or anything else of it, so that its sats may come back here (kanban #7202)? In a player's words, or null. */
export const walletBusy = (storage, seed, federationId) => notNow(storage, seed, federationId, { invoices: false, rounds: false });
/** WHY A WALLET'S STORE IS NOT EMPTIED FOR A READ-BACK NOW (kanban #6824, #6915), in a player's words, or null: the one place for every caller. `invoices`,
 *  `rounds` false: the caller has seen to them. `marked` false: nothing reads it now, so the mark of a read-back that failed is no reason to wait. The steps that still run of a
 *  receive the federation refused hold nothing up: they bring and take nothing (gone within two seconds on the shipped client, 2026-12-23, but
 *  a page closed before that leaves them). */
function notNow(storage, seed, federationId, { now = () => Date.now(), invoices = true, rounds = true, marked = true } = {}) {
  const secret = walletSecretFor(seed, federationId), row = (name) => storage.getItem(healRow(name, federationId, secret)), rows = [...walletRows(storage, federationId, secret).keys()];
  const phrase = phraseOfSeed(seed), invoiced = () => pendingDeposits(storage, federationId).some((p) => (!p.phrase16 || String(p.phrase16).toLowerCase() === phrase) && !(now() - Number(p.atMs) > HEAL_ROUND_MS));
  return marked && row('recovering') !== null ? 'it is being read already'
    : rows.some((k) => k.startsWith('a1') && receiveIn(rows, k.slice(2, 66)) !== 'refused') ? 'a payment of it is still under way'
    : ecashOut(storage, toHex(federationId).slice(0, 16)) ? 'sats of it are still on the way to another wallet'
    : invoices && invoiced() ? 'an invoice of it is still open'
    : rounds && savedCollects(storage, { seed }).some((r) => !r.done && r.round && now() - Number(r.round.entryCloseMs) < HEAL_ROUND_MS) ? 'a paid round of yours is not settled yet' : null;
}
export function healDue(storage, seed, federationId, o = {}) { try { const s = healState(storage, seed, federationId, o); return s.empty && !s.why; } catch { return false; } }
/** Three days due and not done yet: what the player reads in his wallet, or null. `idle`: the page is quiet. */
export function healNote(storage, seed, federationId, { now = () => Date.now(), idle = true, ...o } = {}) {
  try {
    const s = healState(storage, seed, federationId, { now, ...o }); if (!s.empty || (!s.pocket && now() - Number(storage.getItem(healRow('healsince', federationId, walletSecretFor(seed, federationId))) || now()) < HEAL_SAY_MS)) return null;
    const then = !s.why ? `: ${idle ? 'it starts in a moment' : 'leave this page open and untouched for a few minutes'}` : /^[A-Z]/.test(s.why) ? `. ${s.why}` : `: it waits because ${s.why}`;   // a reason that is whole sentences stands for itself
    return `your wallet still has to be checked again, your balance may ${s.pocket ? 'change' : 'go up'}${then}`;
  } catch { return null; }
}
/** Read back, where it is due and `idle` says nothing else is going on: -> true once it is through. The wallet stays open and in use until the store is emptied, after the last wait: both are asked
 *  again right then, and no call of this wallet may be running. */
export async function healWallet(client, { storage, seed, federationId, idle = () => true, now = () => Date.now(), invoices = true } = {}) {
  if (!client || typeof client.recoverAfresh !== 'function' || !idle() || !healDue(storage, seed, federationId, { now, invoices })) return false;
  await client.recoverAfresh({ asked: false, idle, now, invoices }); return true;
}
/** What the lock client's rows say of the e-cash `ecash` received into this wallet (kanban #6915): 'in' - its new notes are in the wallet; 'coming'; 'refused' - the federation refused it, or its notes
 *  never came; null - this wallet knows nothing of it. Rows a1 (running) and a2 (ended) of its operation, measured on the shipped client 2026-12-23: <module> 02 <length> <operation> <txid> then the
 *  receive's state 00 pending, 01 success, 02 rejected; <module> 01 ... an issued output, ending 0300 when its notes were added. */
export function receivedInto(storage, seed, federationId, ecash) {
  return receiveIn([...walletRows(storage, federationId, walletSecretFor(seed, federationId)).keys()], toHex(sha256(ecashBytes(ecash))));
}
function receiveIn(keys, op) {
  const known = keys.includes(`2c${op}`);
  const of = (n) => keys.filter((k) => k.startsWith(`a${n}${op}`)).map((k) => k.slice(66)), runs = of(1), ended = of(2);
  const receive = (rows, state) => rows.some((x) => new RegExp(`^(?:[0-9a-e].|f[0-9a-c]|fd....)02(?:[0-9a-e].|f[0-9a-c]|fd....)${op}.{64}${state}`).test(x)), output = (x) => /^(?:[0-9a-e].|f[0-9a-c]|fd....)01/.test(x);
  if (receive(ended, '01')) return runs.some(output) ? 'coming' : ended.some((x) => output(x) && x.endsWith('0300')) ? 'in' : 'refused';
  return receive([...ended, ...runs], '02') ? 'refused' : known ? 'coming' : null;
}
const ECASH_B32 = '0123456789abcdefghijklmnopqrstuv';
function ecashBytes(ecash) {
  const out = []; let buf = 0, bits = 0;
  for (const c of String(ecash).trim().toLowerCase().slice('fedimint'.length)) { buf |= ECASH_B32.indexOf(c) << bits; bits += 5; while (bits >= 8) { out.push(buf & 0xff); buf >>= 8; bits -= 8; } }
  return Uint8Array.from(out);
}
/** THE WALLET A KEPT RECORD IS RECEIVED INTO, as ecash-transfer.js receiveKeptEcash asks it (kanban #6915). `readBack` throws with the reason when it may not begin now (notNow), else calls `begun` once the
 *  read is owed, before the store is emptied. */
export function receivingWallet({ client, storage, seed, federationId, idle = () => true, now = () => Date.now() }) {
  const issuing = async () => (typeof client.issuingMsat === 'function' ? BigInt(await client.issuingMsat()) : 0n), secret = walletSecretFor(seed, federationId);
  return {
    /** opened again from its store when another tab wrote it since: its own receive of the string is then known, and not refused */
    fresh: () => client.balanceMsat(),
    received: (ecash) => receivedInto(storage, seed, federationId, ecash),
    owed: () => storage.getItem(healRow('recovering', federationId, secret)) !== null,
    /** a read-back of this wallet that began after `atMs` found whatever was lost before: one answers for every record */
    readSince: (atMs) => Number(storage.getItem(healRow('lookread', federationId, secret)) || 0) > atMs, now,
    readBack: async (begun) => {
      const why = typeof client.recoverAfresh !== 'function' ? 'this browser cannot read it back' : notNow(storage, seed, federationId, { now }); if (why) throw new Error(why);
      await client.recoverAfresh({ look: true, begun: () => { storage.setItem(healRow('lookread', federationId, secret), String(now())); begun(); }, idle, now, invoices: true });
    },
    holds: async () => { for (let i = 0; i < 80 && await issuing() > 0n; i++) await new Promise((ok) => setTimeout(ok, 250)); return String(BigInt(await client.balanceMsat()) + await issuing()); },
  };
}
/** THE FEDERATION THE PLAYER IS IN - the lobby's, or that of the round he enters - is restored before every other one that waits, also after a reload (kanban #7016). One that runs is not stopped; a silent one holds it for FIRST_BESIDE_MS only, two that run hold it as they hold any other (recovery-turn.js). */
export function restoreFirst(storage, federationId) {
  const was = recoveryFirst; recoveryFirst = toHex(federationId);
  try { if (storage.getItem('arena.restore.first') !== recoveryFirst) storage.setItem('arena.restore.first', recoveryFirst); } catch { /* this page only */ }
  if (was !== recoveryFirst) nextRecovery();
}
const isFirst = (w) => { let f = recoveryFirst; if (!f) { try { f = w.storage.getItem('arena.restore.first'); } catch { f = null; } } return { f, first: !!f && f === w.progress.federation }; };
// how long `w` still leaves the first place free: only while the wallet that has it is still to be restored and does not run
function leavesFirstMs(w, now) {
  const { f } = isFirst(w); if (!/^[0-9a-f]{64}$/.test(String(f))) return 0;
  const left = w.atMs + RECOVERY_FIRST_MS - now; if (left <= 0) return 0;
  const r = walletRestoring(w.storage, w.seed, Uint8Array.from(f.match(/../g), (x) => parseInt(x, 16)));
  return r && !r.running ? left : 0;
}
function nextRecovery() {
  clearTimeout(recoveryLook); recoveryLook = null; awake();
  if (!recoveriesWait.length) return;
  const now = Date.now(), own = () => (recoveriesWait.find((w) => isFirst(w).first) || {}).progress;
  let left = turnLeftMs(recoveriesRun, own(), silentSince, now), next = null;
  if (left <= 0) {
    next = recoveriesWait.find((w) => isFirst(w).first) || recoveriesWait.find((w) => leavesFirstMs(w, now) <= 0);
    if (next) { recoveriesWait.splice(recoveriesWait.indexOf(next), 1); next.start(); }
    if (!recoveriesWait.length) return;
    left = next ? next.progress.stillMs : Math.min(...recoveriesWait.map((w) => leavesFirstMs(w, now)));
  }
  recoveryLook = setTimeout(nextRecovery, recoveriesWait.length ? Math.min(left, askThoseSilent(recoveriesRun, own(), silentSince, Date.now(), nextRecovery)) : left);
}
function oneRecoveryAtATime(fn, progress, storage, seed) {
  let begun = null; progress.turn = new Promise((r) => { begun = r; });
  const run = new Promise((ok, no) => {
    const start = () => {
      recoveriesRun.add(progress); watchClock(progress); progress.running = true; progress.atMs = Date.now(); begun();
      fn().finally(() => { progress.running = false; recoveriesRun.delete(progress); clock.users.delete(progress); nextRecovery(); }).then(ok, no);
    };
    recoveriesWait.push({ progress, storage, seed, atMs: Date.now(), start });
  });
  Promise.resolve().then(nextRecovery);   // not at once: the open is kept first, and those asked for together are put in order
  return run;
}
// THE OPEN WALLETS OF EACH PHRASE (kanban #1387, audit 2 #1204 CLIENT-15): seed hex (16) -> [{ map, key }], or [{ drop }] of an open that waits - what forgetPhraseWallets drops
const phraseWallets = new Map();
/**
 * ANOTHER PHRASE'S WALLET CLIENTS LEAVE THE CACHE WITH ITS LOCK (kanban #1387, audit 2 #1204 CLIENT-15): a client this tab opened for a kept phrase it
 * collected or merged under that phrase's lock stayed cached after the lock went; another tab then used the phrase, and the next collect here got the
 * old client back - its in-memory store did not see the other tab's notes (the balance read 0, merges refused). The page calls this in the finally
 * that releases the lock; the next open of that phrase opens it afresh from its store. The client itself is not freed (a call may still hold it).
 */
export function forgetPhraseWallets(seedHex) {
  const k = String(seedHex || '').toLowerCase().slice(0, 16);
  const list = phraseWallets.get(k) || [];
  for (const { map, key, drop } of list) { if (drop) drop(); else map.delete(key); }
  phraseWallets.delete(k);
  return list.length;
}
/** An open waits for the read of its store that somebody gave up, until that has ended, well or not. Refused by name as every open is, once that read is silent; and when its phrase is forgotten
 *  meanwhile: it may not open the wallet after the phrase's lock has gone. */
async function readEndedFirst(before, seed, joinWaitMs) {
  const ph = seed instanceof Uint8Array ? toHex(seed).slice(0, 16) : '', entry = {};
  const left = new Promise((_, no) => { entry.drop = () => no(Object.assign(new Error('this wallet is still being read back from the federation - open it again'), { recoveryRunning: true })); });
  if (!phraseWallets.has(ph)) phraseWallets.set(ph, []);
  const list = phraseWallets.get(ph); list.push(entry);
  try { await untilStandstill(Promise.race([before.ended, left]), joinWaitMs, before.progress); } finally { list.splice(list.indexOf(entry), 1); }
}
// THE PAGE'S GATE ON A PHRASE'S WALLETS (kanban #1164): fn(seedHex) -> a promise that resolves once this tab may open that phrase's wallets
let walletGate = null;
export function useWalletGate(fn) { walletGate = typeof fn === 'function' ? fn : null; }
export async function playerWallet({ round, invite, seed, LockClient, storage, onStep = () => {}, openWaitMs = 15000, joinWaitMs = 180000, ancestor = false } = {}) {
  paysIntoALock(round, invite, LockClient);
  return openPlayerWallet({ federationId: round.federationId, invite, seed, LockClient, storage, onStep, openWaitMs, joinWaitMs, ancestor });
}

/**
 * THE SAME PLAYER WALLET, OPENED FROM ITS FEDERATION ALONE (2026-10-12: the cold first deposit waited
 * 41.5 s - the join of the federation began at the Deposit tap). The page opens it before any round is listed, from the
 * invite daily.json names; it is kept under the same key a round's playerWallet asks for, so the deposit and the join find
 * it open. `federationId` is its 32 bytes.
 */
export async function openPlayerWallet({ federationId, invite, seed, LockClient, storage, onStep = () => {}, openWaitMs = 15000, joinWaitMs = 180000, ancestor = false } = {}) {
  if (!(federationId instanceof Uint8Array) || federationId.length !== 32) throw new Error('a player wallet is opened for a 32-byte federation id');
  if (!invite || typeof invite !== 'string') throw new Error('a player wallet is opened from its federation\'s invite');
  if (!LockClient || typeof LockClient.join !== 'function') throw new Error('a player wallet is opened by the lock client, and none was loaded');
  // NOT BEFORE THIS TAB HOLDS ITS PHRASE (kanban #1164): while another tab's collect holds the phrase's lock, a wallet of it opened here ran a
  // second client on the same store - the open waits for the lock (the page's seed keeper, useWalletGate)
  if (walletGate && seed instanceof Uint8Array) {
    let waited = false;
    const said = setTimeout(() => { waited = true; onStep('waiting for another tab of this browser to finish with this phrase'); }, 500);
    if (said.unref) said.unref();
    try { await walletGate(toHex(seed)); } finally { clearTimeout(said); }
    if (waited) onStep('this tab holds its phrase now');
  }
  const round = { federationId };
  if (!ancestor) rememberInvite(storage, federationId, invite);
  // `ancestor`: the seed's BLWP-era wallet (ancestorWalletSecretFor), opened only to be swept into this one
  const secret = (ancestor ? ancestorWalletSecretFor : walletSecretFor)(seed, round.federationId);
  const key = `${toHex(round.federationId)}:${toHex(secret)}`;
  const byStore = storage && (openWallets.get(LockClient) || openWallets.set(LockClient, new WeakMap()).get(LockClient));
  const open = byStore && byStore.get(storage);
  // THE WALLET THE LOBBY OPENED, IF IT DID OPEN (JOIN-TIME-1359, measured 2026-10-02 on testnet4: 2 of 12 paid joins sat at
  // "the player wallet is open" for good - the lobby's join of the federation never settled, and PLAY took that promise
  // as an open wallet; a named step is never cut by time). Given `openWaitMs`; then, unsettled or failed, joined again.
  // ONE CLIENT PER WALLET, NEVER TWO (measured 2026-10-16 on live UI 147 with one pinned seed: the lobby's open took
  // 21-25 s, PLAY gave up on it after openWaitMs, "the player wallet did not open in 15 s - joining the federation again", and a
  // SECOND lock client opened the same store beside the first. Each keeps its own notes and operations in memory: the deposit
  // invoiced by one was "Operation not found" to the other, and a balance read off one (the owner's 400 sat) was quoted on the other,
  // "insufficient funds"). An open still running is waited for, however long - it is refused by name after joinWaitMs, and only a
  // refused or failed open is joined again; past openWaitMs the wait is said.
  if (open && open.has(key) && stillRecovering.has(open.get(key))) {
    // kanban #6018: A RECOVERY STILL RUNNING IS NEVER RUN TWICE (measured 2026-12-20 on the test machine: an imported seed's recovery read 183 MB
    // from the 7 guardians; cut at 180 s on a slow link it went on downloading, and every lobby answer after the cut started one more beside it -
    // 12 of them in 25 min, ~245 connections, the whole link). The running one is waited for again, cut by name after joinWaitMs, and left running.
    const kept = open.get(key);
    onStep('the player wallet is still being recovered from the federation - the same recovery, waited for');
    // kanban #6019: cut only once nothing more has arrived for joinWaitMs, not that long after the open
    try { const v = await untilStandstill(kept, joinWaitMs, stillRecovering.get(kept)); onStep('the player wallet is open'); return v; }
    catch (e) {
      if (e && e.recoveryRunning) throw e;
      if (open.get(key) === kept) open.delete(key);
      onStep(`the player wallet was not recovered (${e && e.message ? e.message : e}) - joining the federation again`);
    }
  }
  if (open && open.has(key)) {
    const kept = open.get(key);
    const said = setTimeout(() => onStep(`the player wallet is still opening (over ${Math.round(openWaitMs / 1000)} s) - one wallet, waited for`), openWaitMs);
    if (said.unref) said.unref();
    try { const v = await kept; onStep('the player wallet is open'); return v; }
    catch (e) {
      if (open.get(key) === kept) open.delete(key);
      onStep(`the player wallet did not open (${e && e.message ? e.message : e}) - joining the federation again`);
    } finally { clearTimeout(said); }
  }
  // A READ OF THIS STORE THAT WAS GIVEN UP RUNS ON, OR WAITS FOR ITS TURN (forgetPhraseWallets dropped it here): nothing is opened, emptied or queued beside it. Then asked afresh: the wallet is there and
  // is joined from its store, or, that read having failed, it goes on from where it stood - one of those that waited does it, the others wait for that one
  const before = storeRead(storage, key);
  if (before) {
    onStep('the player wallet is still being recovered from the federation - the same recovery, waited for');
    await readEndedFirst(before, seed, joinWaitMs);
    return openPlayerWallet({ federationId, invite, seed, LockClient, storage, onStep, openWaitMs, joinWaitMs, ancestor });
  }
  const store = storage ? walletStoreFor(storage, round.federationId, secret) : unkeptLockStore();
  let kept = JSON.parse(store.entries()).length;
  // A KEPT WALLET THAT WAS JOINED EMPTY IS RECOVERED ONCE (kanban #4904, after #4903: a browser that signed in before the fix joined the wallet of a
  // signed-in seed empty and keeps that store - "reopening" it read 0 sat for good, while the federation held the seed's notes). A wallet of a seed
  // marked to recover that this browser keeps but never recovered (no arena.wallet.recovered.<fed16>.<secret16>) is recovered from the federation
  // into its store, emptied first; what it held is kept beside it (arena.walletstale.<fed16>.<secret16>.joined). Not while a deposit of this federation
  // is still being claimed here (its operation lives in that store), nor while a payment out of it runs (keptForPayment, kanban #7958): the next open does it.
  const recoveredKey = `arena.wallet.recovered.${toHex(round.federationId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}`;
  const marked = !ancestor && !!storage && typeof LockClient.recover === 'function' && seedRecovers(storage, seed);
  let again = false;
  const readBack = () => countReadBack(storage, walletName(round.federationId, secret));
  const dbPrefix = `arena.walletdb.${walletName(round.federationId, secret)}.`;
  const paying = () => keptForPayment(dbPrefix, storageKeys(storage).filter((k) => k.startsWith(dbPrefix)));
  if (kept && marked && storage.getItem(recoveredKey) === null && !pendingDeposits(storage, round.federationId).length && !paying()) {
    const rows = JSON.parse(store.entries());
    let keptAside = false;
    try { putRoomy(storage, `arena.walletstale.${toHex(round.federationId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}.joined`, JSON.stringify({ atMs: Date.now(), rows })); readBack(); keptAside = true; } catch { /* no room for the copy: reopened as kept */ }
    if (keptAside) { for (const [k] of rows) store.remove(k); kept = 0; again = true; }
  }
  const recoveringMark = healRow('recovering', round.federationId, secret);
  // THE COPY FROM BEFORE A POCKET IS NOT OPENED AS IT IS (kanban #7593): read on from its own point, once. The point, the copy aside and the mark of a read-back are written before a row goes, and the row without which the
  // store counts as not set up goes first: a tab closed anywhere after that is owed the read (`owed` below); that it was done for this pocket is noted last. What holds it up is asked in pocketWaits; then the lobby does it at a quiet moment (healWallet)
  let pocketRead = false;
  const pointFrom = healRow('pocketpoint', round.federationId, secret);
  if (kept && marked && typeof LockClient.recoverFromPoint === 'function' && storage.getItem(recoveredKey) !== null && storage.getItem(recoveringMark) === null && pocketReadNow(storage, seed, round.federationId)) {
    const rows = JSON.parse(store.entries());
    try {
      storage.setItem(pointFrom, pointText(pocketPoint(storage, seed, round.federationId)));
      putRoomy(storage, `arena.walletstale.${walletName(round.federationId, secret)}.pocket`, JSON.stringify({ atMs: Date.now(), rows }));
      readBack(); storage.setItem(recoveringMark, '1'); pocketRead = true;
    } catch { storage.removeItem(recoveringMark); storage.removeItem(pointFrom); }   // no room: opened as kept, and asked again
    if (pocketRead) { store.remove('2f'); for (const [k] of rows) store.remove(k); storage.removeItem(healRow('elsewhere', round.federationId, secret)); kept = 0; }
  }
  if (!kept && storage && !ancestor) notePocketRead(storage, round.federationId, secret);   // emptied, or new here: nothing of it is from before
  const recoveringKey = `arena.wallet.recovering.${toHex(round.federationId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}`;
  // A READ-BACK THAT NEVER GOT GOING IS STILL OWED (kanban #6780): its store was emptied, and closed, refused or out of room, before the lock client was set up in it. A join there makes an empty
  // wallet, 0 sat for good - so it is recovered, whoever made the seed. Set up: its config (row 2f) and its state (31, written after it; without it Fedimint takes the wallet for a new one that is
  // complete). Then the lock client goes on by itself; a new wallet has no such mark. The mark is every tab's: it goes only from a store that is set up at that moment, never from one another
  // tab has just emptied
  const setUp = () => { const rows = new Set(JSON.parse(walletStoreFor(storage, round.federationId, secret).entries()).map(([k]) => String(k).toLowerCase())); return rows.has('2f') && rows.has('31'); };
  const owed = () => !!storage && typeof LockClient.recover === 'function' && storage.getItem(recoveringKey) === '1' && !setUp();
  const noLongerOwed = () => { if (storage && storage.getItem(recoveringKey) !== null && setUp()) { storage.removeItem(recoveringKey); for (const name of ['healing', 'healsince', 'pocketpoint']) storage.removeItem(healRow(name, round.federationId, secret)); } };
  // kanban #7017: where the look for late deposits ended goes with the store: one found and not claimed to its end is known to the old store alone
  const lookAnew = () => { try { if (storage && !ancestor) storage.removeItem(depositSeenKey(toHex(round.federationId), toHex(seed))); } catch { /* looked from there on */ } };
  const clear = (st) => { lookAnew(); for (const [k] of JSON.parse(st.entries())) st.remove(k); };
  if (kept && owed()) { clear(store); kept = 0; }
  if (!kept) lookAnew();
  const recover = !kept && (marked || owed());
  // kanban #6018: A RECOVERY IS RESUMED, NEVER STARTED OVER. Fedimint keeps a recovery's progress in the store after every slice it scanned and
  // resumes it when the store is opened again (lib.rs start). The mark that this wallet was recovered was written only once the recovery had
  // finished, so a recovery cut at joinWaitMs left a store the step above took for one "joined empty": emptied, and recovered from zero on every
  // retry. Marked when the recovery begins; a wallet whose recovery has not finished yet (`recoveringKey`) is opened as one heavy download.
  if (recover) {
    // kanban #7968: the count before the marks. Without it no read begins and nothing is joined: a read's own rows make room for themselves, and an
    // uncounted read would let a payment's lost tag read as "not submitted". The next open tries again
    try { readBack(); } catch (e) { throw new Error(`your browser's storage is full: your wallet is not recovered yet. Press "Fix it" in the notice about the storage, then open it again; do not clear this site's data (${(e && e.message) || e})`); }
    try { storage.setItem(recoveredKey, '1'); storage.setItem(recoveringKey, '1'); } catch { /* no room: the next open may recover again */ }
  }
  const heavy = recover || (!!storage && storage.getItem(recoveringKey) === '1');
  onStep(kept ? 'reopening the player wallet this tab keeps for this federation'
    : again ? 'this wallet was joined empty here before - recovering it from the federation once'
    : pocketRead ? 'a pocket paid from this wallet since it was opened here - reading what the federation did since then, once'
    : recover ? 'recovering the player wallet of this seed from the federation' : 'joining the federation with the player wallet');
  // kanban #6019: THE RECOVERY'S CHECKPOINTS READ AS THEY ARE WRITTEN - said each 5 %, and what the wait below is measured from
  const progress = { federation: toHex(round.federationId), done: 0, total: 0, running: false, atMs: Date.now(), stillMs: joinWaitMs, invite };
  let saidAt = -5;
  // WHERE THE NEXT READ OF THIS WALLET STARTS (kanban #6019, restore-point.js): the last checkpoint before the end of every read that ended. Before the end, so that a later read has always
  // something to read from there: Fedimint takes a state that stands at the end for a recovery that is over, and hands out nothing
  const keeps = !!storage && !ancestor && !!restoreRelay, named = { secret, federation: toHex(round.federationId) }, rowOf = (name) => pointRow(name, round.federationId, secret), modules = new Set();
  let at = null, planned = null;
  const learn = (k, v) => { if (!recoveryCheckpoint(k, v)) return false; modules.add(k); const c = checkpointRow(k, v); if (c && c.n > 0 && c.n < c.total) at = c; return true; };
  // HOW THE READ IN THIS STORE BEGAN, written again with every checkpoint: two tabs may read one store at once, and the row always tells of the one whose state stands there. A read broken off
  // goes on in a plain open, on another day or in another tab, and ends as what it began as - whatever was asked for or heard of meanwhile
  let began = null;
  if (keeps && kept && storage.getItem(recoveringKey) === '1') { for (const [k, v] of JSON.parse(store.entries())) learn(k, v); began = readRow(storage.getItem(rowOf('pointbegan'))); }
  const tellBegan = () => { storage.removeItem(rowOf('pointbegan')); if (began) { try { storage.setItem(rowOf('pointbegan'), JSON.stringify(began)); } catch { /* no room: broken off, it ends as nothing */ } } };
  const learned = (st) => (keeps ? { ...st, put(k, v) { st.put(k, v); if (learn(k, v)) tellBegan(); } } : st);
  // where the next read starts and as what, asked while this wallet still has its store
  const plan = async () => {
    const full = storage.getItem(rowOf('fullread')) !== null, best = furtherPoint(pointOfText(storage.getItem(rowOf('point'))), (await heardOf(named)).point);
    const from = !full && !restoreRelay.learnOnly && best && best.n > 0 && typeof LockClient.recoverFromPoint === 'function' ? best : null;
    return { from, began: { full, g: best ? best.g : 0, rules: from ? from.rules : 0, n: from ? from.n : 0 } };
  };
  const readEnded = async (b, c, one) => {
    const was = furtherPoint(pointOfText(storage.getItem(rowOf('point'))), (await heardOf(named)).point);
    const g = b.full ? Math.max(Math.floor(Date.now() / 1000), (was ? was.g : 0) + 1) : b.g, rules = b.rules | POINT_RULE;   // a point learned from a point is no better than that one was
    let point = c && one && c.open.length <= POINT_NOTES_MAX ? { n: c.n, open: c.open, g, rules } : null;   // two e-cash modules: whose items these are is not known
    if (!point && b.full) point = { n: 0, open: [], g, rules };   // nothing learned, and the ones before stand no more all the same
    storage.removeItem(rowOf('pointasked')); storage.setItem(rowOf('pointread'), JSON.stringify({ g, rules: b.rules })); storage.removeItem(rowOf('pointbegan')); if (b.full) storage.removeItem(rowOf('fullread'));
    if (!point || furtherPoint(was, point) !== point) return;
    storage.setItem(rowOf('point'), pointText(point));   // should telling the relay fail, readAgainDue tells it
    if (await restoreRelay.save({ ...named, point })) storage.setItem(rowOf('pointasked'), String(Date.now()));
  };
  const ended = () => {
    if (!began) return; const row = rowOf('pointread');
    const p = readEnded(began, at, modules.size === 1).catch(() => { /* no room, or no relay: the next read is as long as this one */ }).finally(() => { if (pointEnds.get(row) === p) pointEnds.delete(row); });
    began = null; pointEnds.set(row, p);
  };
  const moves = (p, c) => { if (c.done > p.done || !p.total) { if (c.done > 0 && c.done !== p.from) p.gapMs = Math.max(p.gapMs || 0, Date.now() - p.atMs); p.atMs = Date.now(); } Object.assign(p, c); };   // gapMs: recovery-turn.js, from the slice before - a waking is no slice
  // A READ BEGUN BY A CLIENT ALREADY OPEN (kanban #7016) has a progress of its own, counted from nothing again: an open that waits for it is refused only once this read stands still
  const ownProgress = () => ({ turn: Promise.resolve(), done: 0, total: 0, atMs: Date.now() });
  const movedBy = (st, p) => ({ ...st, readsFrom: (n) => { p.from = n; }, put(k, v) { st.put(k, v); const c = recoveryCheckpoint(k, v); if (c) moves(p, c); } });
  // WHERE A READ BEGINS (kanban #7016): what the kept rows hold, else the item of the point it starts at, else nothing. What it writes there at once is no slice and measures no pace
  const beginsAt = (st, n) => {
    // (a page closed between row 0 and the jump to the point: the jump is still to come, and the point's item is what the rows of that read say)
    const from = JSON.parse(st.entries()).reduce((max, [k, v]) => Math.max(max, recoveryCheckpoint(k, v)?.done || 0), 0) || n
      || (storage && (readRow(storage.getItem(rowOf('pointbegan')))?.n || pointOfText(storage.getItem(pointFrom))?.n)) || 0;
    progress.from = from; st.readsFrom?.(from);
  };
  const watched = (st) => (heavy || again ? { ...st, put(k, v) {
    st.put(k, v);
    const c = recoveryCheckpoint(k, v);
    if (!c) return;
    moves(progress, c);
    const pct = percentOf(progress);
    if (pct !== null && pct >= saidAt + 5) { saidAt = pct; onStep(`the player wallet is being recovered from the federation: ${pct} % read`); }
  } } : st);
  if (heavy && !ancestor) recoveries.set(`${toHex(round.federationId)}:${toHex(sha256(secret)).slice(0, 16)}`, progress);
  // AND A JOIN THAT NEVER ANSWERS IS REFUSED BY NAME after `joinWaitMs`, so PLAY can be pressed again
  let timer = null;
  // A CONFIG NO GUARDIAN OF THE INVITE GAVE (one guardian down): once more, with an invite naming every guardian this client has seen named
  // for the federation (guardian-invites.js)
  const enter = async (inv, st = store, how = recover ? LockClient.recover : LockClient.join) => {
    const args = [inv, toHex(round.federationId), toHex(secret), learned(watched(st))];
    // (a read broken off goes on in a plain open: it ends here too)
    const p = how === LockClient.recover && !ancestor && storage && typeof LockClient.recoverFromPoint === 'function' ? pointOfText(storage.getItem(pointFrom)) : null;   // kanban #7593: also begun again on a later page
    if (how !== LockClient.recover || !keeps || p) {
      if (p) { began = null; tellBegan(); }   // its own point goes before the ones kept for other places (a lobby only learns those), and what it reads is no full read: nothing is learned
      beginsAt(st, p ? p.n : 0);
      const c = await (p ? LockClient.recoverFromPoint(...args, p.n, p.open.join('')) : how.apply(LockClient, args)); if (p) console.log(`[arena] #7593 the wallet was read from its own point, item ${p.n}`); ended(); return c;
    }
    // kanban #6019: from the point, where one is known, this lock client can and the player did not ask for all of it
    const { from, began: b } = planned || await plan(); at = null; modules.clear(); began = b; tellBegan();
    try { storage.setItem(rowOf('pointread'), JSON.stringify({ g: b.g, rules: b.rules })); } catch { /* no room: said at its end */ }   // what this copy is from here on, also when the page closes before its end is written down
    beginsAt(st, from ? from.n : 0);
    const c = await (from ? LockClient.recoverFromPoint(...args, from.n, from.open.join('')) : how.apply(LockClient, args));
    console.log(`[arena] #6019 the wallet was read from item ${from ? from.n : 0}${at ? ` of ${at.total}` : ''}`);
    ended();
    return c;
  };
  const joinOnce = (st = store, how = undefined) => enter(invite, st, how).catch((e) => {
    const whole = /download client config/i.test(String((e && e.message) || e)) ? wholeInvite(invite) : null;
    if (!whole) throw e;
    onStep('one of the federation\'s guardians did not answer - reading its configuration from the others');
    return enter(whole, st, how);
  });
  // kanban #3237: opened again from what storage holds now (a join of the kept wallet; a recovery only where one is owed, kanban #6780)
  const reopen = async () => {
    for (let r; (r = storeRead(storage, key));) await r.ended;   // another client's read of this store: never beside it
    const st = storage ? walletStoreFor(storage, round.federationId, secret) : unkeptLockStore();
    const due = owed(); if (due) { readBack(); clear(st); }
    const mine = ownProgress(), reading = joinOnce(movedBy(st, mine), due ? LockClient.recover : LockClient.join);
    if (due || (storage && storage.getItem(recoveringKey) === '1')) holdStore(storage, key, reading, mine);
    const c = await reading;
    noLongerOwed();   // an open waits for a recovery still under way: nothing is owed any more
    noteClientFederation(c, toHex(round.federationId));   // the tweak feed already running goes on through the wallet to this client
    return { client: c, store: st };
  };
  // kanban #3995: the wallet spent at another origin - recovered from the federation into this store, emptied first; what it held is kept
  // beside it (arena.walletstale.<fed16>.<secret16>), and never dropped while money is still being issued to it
  // put off, it is remembered over a reload (`elsewhereKey`): the spend that found it out may never be made again
  const elsewhereKey = `arena.wallet.elsewhere.${toHex(round.federationId).slice(0, 16)}.${toHex(sha256(secret)).slice(0, 16)}`;
  // SPENT ELSEWHERE, WITH A LIGHTNING PAYMENT OUT STILL RUNNING (kanban #6019): its running step alone holds the key that brings its sats back should it fail, so the store is not emptied before it
  // ends; nothing is lost by the wait, the spend is refused. Only that step and a refund's (refunding, kanban #7958) hold this up: the e-cash steps are found again by the read, a refused spend
  // leaves some of its own for a moment (its own payment too: given elsewherePaysMs), and a step of a kind not known here is no reason to stay with a stale copy
  const recoverAfresh = storage && typeof LockClient.recover === 'function' ? async (stale, heal = null, { pays: paying = () => false, waitMs = 0 } = {}) => {
    // THE ORDER (kanban #6780, #6824): the relay's answer, the wait for money still being issued, then the last look and - with nothing waited for any more - the mark and the empty store
    const pays = () => paying() || moneyOut([...walletRows(storage, round.federationId, secret).keys()]), putOff = () => {
      try { storage.setItem(elsewhereKey, '1'); } catch { /* this page only */ }
      return Object.assign(new Error('your wallet was used on another device or page and has to be read again first; that waits because a Lightning payment out of it is still running. Nothing was paid now: try again when that payment is through'), { waits: 'a Lightning payment out of it is still running' });
    };
    if (!heal && !waitMs && pays()) throw putOff();   // known before anyone is asked
    const start = keeps ? await plan() : null;
    if (stale && typeof stale.issuingDetail === 'function') {
      let issuing = []; try { issuing = JSON.parse(await stale.issuingDetail()); } catch { issuing = []; }
      if (Array.isArray(issuing) && issuing.length) throw new Error('this wallet was spent on another page or device while money is still arriving here - wait until it has arrived, then try again');
    }
    if (!heal) for (const until = Date.now() + waitMs; pays() && Date.now() < until;) await new Promise((ok) => setTimeout(ok, 100));
    // FROM HERE TO THE EMPTY STORE NOTHING IS WAITED FOR (kanban #6780, #6824). A wallet joined empty is asked for once more: another tab may have read it back, a payment may have begun meanwhile
    const now = heal ? heal.now : () => Date.now(), empty = joinedEmpty(storage, round.federationId, secret);
    const asked = !!heal && (heal.look || heal.asked);   // else a wallet joined empty (healWallet)
    if (heal) { const s = asked ? null : healState(storage, seed, round.federationId, heal), why = asked ? notNow(storage, seed, round.federationId, { ...heal, marked: !!heal.look || progress.running }) : s.why, was = !asked && !s.empty; if (was || why || !heal.idle()) throw notReadNow(was ? 'it was already' : why || 'something is going on'); }
    if (!heal && pays()) throw putOff();
    if (storeRead(storage, key)) throw notReadNow('it is being read already');   // by another client of this tab
    const st = walletStoreFor(storage, round.federationId, secret), rows = JSON.parse(st.entries()), had = storage.getItem(recoveringKey), healing = healRow('healing', round.federationId, secret);
    // the mark before the store is emptied - from here to the end of the read this wallet is owed one, also after a reload - and before the copy, which it does not leave behind when it finds no room
    if (heal && !asked) storage.setItem(healRow('healtry', round.federationId, secret), String(now()));
    // kanban #7593: a quiet read after a pocket. kanban #7595: so is a note spent elsewhere, where the relay's points may not be used (a wallet frame keeps plan()'s point)
    const own = !asked && !empty && (heal || !keeps || restoreRelay.learnOnly) ? ownPoint(rows) : null;
    storage.setItem(recoveringKey, '1');
    try {
      // room is made for the point as for the copy; where there is none even then, the whole history is read, as without a point
      if (own) { try { putRoomy(storage, pointFrom, pointText(own)); } catch { storage.removeItem(pointFrom); } } else storage.removeItem(pointFrom);
      if (heal && (!heal.asked || heal.look)) storage.setItem(healing, '1');
      // the copy of a wallet joined empty goes beside the old one, never over it; nor does any copy go over one that holds a running payment out: its way back is nowhere else. One more place beside
      // it takes the later ones (and only one that holds such a payment itself makes the next stand apart)
      const copy = `arena.walletstale.${walletName(round.federationId, secret)}`, held = (k) => { const c = readJson(storage, k); return !!c && Array.isArray(c.rows) && moneyOut(c.rows.map(([x]) => String(x))); };
      putRoomy(storage, empty ? `${copy}.empty${now()}` : !held(copy) ? copy : !held(`${copy}.after`) ? `${copy}.after` : `${copy}.after${now()}`, JSON.stringify({ atMs: Date.now(), rows }));
      readBack();   // kanban #7968: the last step before the store is emptied - not written, the read-back does not begin
    } catch (e) { if (had === null) storage.removeItem(recoveringKey); storage.removeItem(healing); storage.removeItem(pointFrom); throw e; }
    if (heal && heal.begun) heal.begun();
    lookAnew(); for (const [k] of rows) st.remove(k);
    notePocketRead(storage, round.federationId, secret);   // kanban #7593: any read-back is one
    storage.removeItem(elsewhereKey); planned = start; const mine = ownProgress(), reading = joinOnce(movedBy(st, mine), LockClient.recover).finally(() => { planned = null; }); holdStore(storage, key, reading, mine); const c = await reading;
    noLongerOwed();
    noteClientFederation(c, toHex(round.federationId));
    return { client: c, store: st };
  } : null;
  noteInvite(invite);
  // kanban #6018: one recovery of this tab at a time - two federations' recoveries side by side each got half the link, and a slice that is not
  // in within Fedimint's slice timeout is dropped and downloaded again
  const opening = (heavy ? oneRecoveryAtATime(() => joinOnce(), progress, storage, seed) : joinOnce()).then((c) => (storage ? freshWallet(c, store, reopen, onStep, recoverAfresh, storage.getItem(elsewhereKey) !== null, () => readBacksOf(storage, walletName(round.federationId, secret))) : c));
  if (heavy && storage) opening.then(() => { try { noLongerOwed(); } catch { /* opened as a recovery again: cheap once it is done */ } }, () => {});
  if (heavy) holdStore(storage, key, opening, progress);
  // kanban #6019: A RECOVERY IS WAITED FOR AS LONG AS IT READS ON - the federation's whole history, minutes on a slow link; cut after joinWaitMs without any
  const joining = heavy ? untilStandstill(opening, joinWaitMs, progress) : Promise.race([
    opening,
    new Promise((_, no) => { timer = setTimeout(() => no(notOpenedIn(joinWaitMs, false)), joinWaitMs); }),
  ]).finally(() => clearTimeout(timer));
  joining.then((c) => noteClientFederation(c, toHex(round.federationId)), () => {});
  // kanban #4904: a wallet recovered here (or of a seed not marked to recover, joined) is never recovered again by the step above
  if (storage && (recover || !marked)) joining.then(() => { try { storage.setItem(recoveredKey, '1'); } catch { /* recovered again on the next open */ } }, () => {});
  joining.then((c) => { try { feedTweaks(c); } catch { /* the lock client grinds its own */ } }, () => {});
  if (byStore) {
    const m = open || new Map(); if (!open) byStore.set(storage, m);
    // kanban #6018: a recovery is kept here while it runs, past joinWaitMs too, so the next open waits for it instead of starting another
    const entry = heavy ? opening : joining;
    if (heavy) stillRecovering.set(opening, progress);
    m.set(key, entry);
    entry.catch(() => { if (m.get(key) === entry) m.delete(key); });
    if (seed instanceof Uint8Array) { const ph = toHex(seed).slice(0, 16); if (!phraseWallets.has(ph)) phraseWallets.set(ph, []); phraseWallets.get(ph).push({ map: m, key }); }
  }
  return joining;
}

// TWEAKS GROUND ON EVERY CORE (kanban #1391, the owner 2026-11-09: "Yes fork it", "Make sure it is everything fast"): a new wallet's first locks waited
// 18-37 s for change-note tweaks - the lock client grinds them on the page's one wasm thread, about one a second, and a lock takes 7-22. Web Workers
// grind them here (one SHA-256 block each; 18.6 a second a core measured on the test host) and hand them to the lock client (addTweaks), which checks
// each against the wallet's own filter before it takes it. They stop at `high` ready and start again under `low`; `high` is the queue's whole 256, so the
// lock client's own grinder - SHA-256 on the page's one thread, 1.84 s a minute profiled on stage UI 604 - waits on a full queue. A client without addTweaks: nothing.
const TWEAK_WORKER_SRC = "// the worker body (kanban #1391): grinds tweaks that pass SHA-256(tweak || filter)[0..2] == 0, one compression each\nconst K = new Uint32Array([0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2]);\nlet F = null, on = false, running = false;\nconst W = new Uint32Array(64), t = new Uint32Array(4);\nconst hex8 = (x) => (x >>> 0).toString(16).padStart(8, '0');\nfunction first(w0, w1, w2, w3) {\n  W[0] = w0; W[1] = w1; W[2] = w2; W[3] = w3;\n  for (let i = 16; i < 64; i++) {\n    const a = W[i - 15], b = W[i - 2];\n    const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);\n    const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);\n    W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;\n  }\n  let A = 0x6a09e667, B = 0xbb67ae85, C = 0x3c6ef372, D = 0xa54ff53a, E = 0x510e527f, G = 0x9b05688c, H = 0x1f83d9ab, I = 0x5be0cd19;\n  for (let i = 0; i < 64; i++) {\n    const S1 = ((E >>> 6) | (E << 26)) ^ ((E >>> 11) | (E << 21)) ^ ((E >>> 25) | (E << 7));\n    const t1 = (I + S1 + ((E & G) ^ (~E & H)) + K[i] + W[i]) | 0;\n    const S0 = ((A >>> 2) | (A << 30)) ^ ((A >>> 13) | (A << 19)) ^ ((A >>> 22) | (A << 10));\n    const t2 = (S0 + ((A & B) ^ (A & C) ^ (B & C))) | 0;\n    I = H; H = G; G = E; E = (D + t1) | 0; D = C; C = B; B = A; A = (t1 + t2) | 0;\n  }\n  return (A + 0x6a09e667) >>> 0;\n}\nfunction grind(ms) {\n  const found = [];\n  const until = Date.now() + ms;\n  while (Date.now() < until) {\n    crypto.getRandomValues(t);\n    for (let n = 0; n < 65536; n++) {\n      const w3 = (t[3] + n) >>> 0;\n      if ((first(t[0], t[1], t[2], w3) >>> 16) === 0) found.push(hex8(t[0]) + hex8(t[1]) + hex8(t[2]) + hex8(w3));\n    }\n  }\n  return found;\n}\nfunction loop() {\n  if (!on || !F) { running = false; return; }\n  running = true;\n  const found = grind(150);\n  if (found.length) postMessage(found);\n  setTimeout(loop, 0);\n}\nonmessage = (e) => {\n  const d = e.data || {};\n  if (d.filter) { F = d.filter; for (let i = 0; i < 8; i++) W[4 + i] = parseInt(F.slice(8 * i, 8 * i + 8), 16) | 0; W[12] = 0x80000000 | 0; W[13] = 0; W[14] = 0; W[15] = 384; }\n  if ('on' in d) on = !!d.on;\n  if (on && !running) loop();\n};\n";
const tweakFed = new WeakSet();
export function feedTweaks(client, { WorkerCtor = globalThis.Worker, workers = null, high = 256, low = 200, everyMs = 500 } = {}) {
  if (!client || typeof client.tweakFilter !== 'function' || typeof client.addTweaks !== 'function' || typeof client.tweaksReady !== 'function'
    || typeof WorkerCtor !== 'function' || typeof Blob !== 'function' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || tweakFed.has(client)) return null;
  tweakFed.add(client);
  let filter; try { filter = String(client.tweakFilter()); } catch { return null; }
  const n = workers || Math.max(1, Math.min(4, ((globalThis.navigator && navigator.hardwareConcurrency) || 2) - 1));
  const url = URL.createObjectURL(new Blob([TWEAK_WORKER_SRC], { type: 'text/javascript' }));
  const pool = []; let on = null, timer = null, taken = 0;
  const stop = () => { clearInterval(timer); for (const w of pool) { try { w.terminate(); } catch { /* gone */ } } pool.length = 0; try { URL.revokeObjectURL(url); } catch { /* kept */ } };
  const set = (v) => { if (v === on) return; on = v; for (const w of pool) w.postMessage({ on: v }); };
  for (let i = 0; i < n; i++) {
    let w; try { w = new WorkerCtor(url); } catch { break; }
    w.onmessage = (e) => { try { taken += Number(client.addTweaks((e.data || []).join(''))) || 0; } catch { stop(); } };
    w.postMessage({ filter }); pool.push(w);
  }
  if (!pool.length) { stop(); return null; }
  const check = () => { let ready; try { ready = Number(client.tweaksReady()); } catch { stop(); return; } if (ready >= high) set(false); else if (ready < low) set(true); };
  check(); timer = setInterval(check, everyMs);
  return { workers: pool.length, taken: () => taken, stop };
}

/**
 * WHAT THIS ROUND'S LOCKS ARE, off the federation the wallet joined: the net stake, the fee lock when Pick b's gate says
 * it pays a sitting signer node, and a refusal of a federation that charges a base fee (FEDERATION.md item 4; §22A) -
 * before anything is deposited or locked. An unknown rule is not a base fee (the gate then mints no fee lock).
 */
export async function locksForRound(round, client, donationMsat, donationRecipients = null) { return locksFor(round, client, donationMsat, donationRecipients); }
/**
 * THE DONATION, PAID FROM THE PLAYER WALLET TOO (2026-10-01: "donation is paid by the player as well"): what its
 * shares take from the wallet - each share is its own Lightning payment, so each is rounded up to whole notes. With no
 * set to split by, the donation as one share.
 */
export function donationCostMsat(donationMsat, recipients = null) {
  const d = BigInt(donationMsat || 0n);
  if (d <= 0n) return 0n;
  // a version-11 target: the developers' shares and the reserve output, each its own payment
  if (recipients && recipients.reserve) return donationKeyShares(d, recipients).reduce((t, s) => t + (s.amountMsat > 0n ? ceilNote(s.amountMsat) : 0n), 0n);
  // one set, or a round's two (protocol devs and game dev, §0A.8)
  const split = recipients ? splitDonation({ donationMsat: d, recipients }) : null;
  const shares = split && split.owed ? split.shares.map((x) => x.amountMsat) : [d];
  return shares.reduce((t, m) => t + (m > 0n ? ceilNote(m) : 0n), 0n);
}
async function locksFor(round, client, donationMsat, donationRecipients = null) {
  const amount = lockAmountMsat(round, donationMsat);
  let feeRule = null;
  if (typeof client.feeRule === 'function') {
    try { const r = JSON.parse(await client.feeRule()); feeRule = { ppm: BigInt(r.fee_ppm), baseMsat: BigInt(r.fee_base_msat) }; }
    catch { feeRule = null; }
  }
  if (feeRule && feeRule.baseMsat > 0n)
    throw new Error(`no stake is locked to this round: its federation charges a base fee of ${feeRule.baseMsat} msat `
      + 'on every input and output - a federation for BLWP runs with disable_base_fees (FEDERATION.md)');
  // its fee lock on what this entry stakes: an order's own amount, else the round's
  const feeGate = feeLockPays({ contract: { ...round, stakeMsat: stakeOf(round) }, fees: feeRule, feeBps: feeBpsForRound(round), split: splitForRound(round) });
  // A FEDERATION WITH NO FEES (0/0) quotes every lock exactly - its amount in whole notes - so the stake check needs no
  // allowance on top (2026-10-01: the 2 sat "reserve" made one 100 sat round ask 100.352 + 2.006)
  const zeroFees = !!feeRule && feeRule.baseMsat === 0n && feeRule.ppm === 0n;
  return { amount, feeGate, feeMsat: feeGate.pays ? feeGate.lockMsat : 0n, zeroFees,
    donationCostMsat: donationCostMsat(donationMsat, donationRecipients) };
}

/**
 * WHAT THE PLAYER WALLET MUST HOLD FOR THIS ROUND'S LOCKS, each quoted on its own (two locks are two transactions, each
 * with its own fees), and the fee lock's stock allowance again as its margin: the fee lock is quoted a second time over
 * the notes the stake lock leaves (measured in a real browser, 0.0.1236: 21504 msat left for a 20000 msat fee lock that
 * then cost more). `null` quotes: the wallet holds too little to be quoted at all (the stock dry run).
 */
// A LOCK'S QUOTE, KEPT FOR THE WALLET AS IT STANDS (2026-10-02, the join's 2-3 s): the lock client's quote is a dry
// run over the notes held, asked once for the deposit check and again for the lock - measured 1.9 s between 'the player
// wallet is open' and 'locking' in a paid join. Kept per client, amount and balance (a deposit or a spend is another
// wallet and quotes afresh), for two minutes; the two locks' quotes are asked together.
const QUOTES = new WeakMap();
async function quoteLock(client, m) {
  let byKey = QUOTES.get(client);
  if (!byKey) { byKey = new Map(); QUOTES.set(client, byKey); }
  let balance = '';
  try { balance = String(await client.balanceMsat()); } catch { balance = 'unknown'; }
  const key = `${m}|${balance}`;
  const hit = byKey.get(key);
  if (hit && Date.now() - hit.at < 120000) return hit.msat;
  const msat = BigInt(await client.lockCostMsat(String(m)));
  byKey.set(key, { at: Date.now(), msat });
  return msat;
}
async function needFor(client, LockClient, { amount, feeMsat, zeroFees = false, donationCostMsat: donation = 0n }) {
  const locks = feeMsat > 0n ? [amount, feeMsat] : [amount];
  // A FEDERATION WITH NO FEES IS NOT DRY-RUN (kanban #618, measured 2026-10-24 on testnet4 federation 4dc88be7 from Node: the same
  // lockCostMsat(99000) answered in 5 ms, 19 ms and 1712 ms, two in parallel in 28-1180 ms - 2.7 s of a 5.5 s order went to the quote -
  // and every answer was the amount itself): its quote is each lock's amount in whole notes, which is what the floor below already
  // counts (the allowance is ceilNote - amount); a wallet holding less is "insufficient funds" exactly as the dry run says it
  if (zeroFees) {
    const floor = locks.reduce((t, m) => t + ceilNote(m), 0n) + donation;
    let have = null; try { have = BigInt(await client.balanceMsat()); } catch { have = null; }
    const short = have !== null && have < floor;
    return { locks, need: short ? null : floor, floor, quoteWhy: short ? `insufficient funds: the wallet holds ${have} msat, the locks take ${floor}` : null };
  }
  let quoted = 0n;
  const quotes = await Promise.all(locks.map((m) => quoteLock(client, m).then((q) => ({ q }), (e) => ({ e }))));
  let quoteWhy = null;
  for (const { q, e } of quotes) {
    if (e) {
      if (!/insufficient funds/i.test(String((e && e.message) || e))) throw e;
      quoted = null; quoteWhy = String((e && e.message) || e).slice(0, 160);
      break;
    }
    quoted += q;
  }
  const margin = feeMsat > 0n && !zeroFees ? BigInt(LockClient.lockAllowanceMsat(String(feeMsat))) : 0n;
  const allowance = zeroFees ? locks.reduce((t, m) => t + (ceilNote(m) - m), 0n) : locks.reduce((t, m) => t + BigInt(LockClient.lockAllowanceMsat(String(m))), 0n);
  // and the donation's shares, paid from the same wallet once the stake is counted
  return { locks, need: quoted === null ? null : quoted + margin + donation, floor: locks.reduce((t, m) => t + m, 0n) + allowance + margin + donation, quoteWhy };
}

/**
 * THE LOCK QUOTES ASKED AHEAD (2026-10-02, PRIORITIES 19:05, the join's 2-3 s): what a join's deposit check and lock
 * will ask the lock client, asked by the lobby once its wallet is open, so PLAY finds them kept (quoteLock: per client,
 * amount and balance - a deposit or a spend in between quotes afresh). Measured on 0.0.2474: the first quote was 0.47 s of
 * a funded paid join after the click. Spends nothing; answers what the round's locks would need.
 */
export async function warmLockQuotes({ round, client, LockClient, donationMsat = 0n, donationRecipients = null } = {}) {
  const locks = await locksFor(round, client, BigInt(donationMsat), donationRecipients);
  const n = await needFor(client, LockClient, locks);
  return { need: n.need };
}

/**
 * THE TOP-UP: a Lightning deposit INTO THE PLAYER WALLET, its own act and never inside a stake (§24A.1: "if short, a
 * Lightning deposit via any listed gateway"; RULED 2026-09-25: no Lightning between the players). Deposits only what
 * the wallet is short of this round's locks - nothing when it already holds them. `onDeposit({ invoice, amountMsat,
 * creditsMsat })` is told each invoice the player's own Lightning wallet must pay. Returns the deposits made.
 */
/**
 * THE GATEWAY A DEPOSIT GOES THROUGH (2026-09-30 14:30: "A deposit goes only to a gateway that holds e-cash ...
 * Do not pick a gateway at random"). The lock client's own plan picks among the federation's gateways at random, and a
 * gateway with no e-cash in the federation cannot fund the receive: measured on testnet4, gateway A (0 msat in 337ae01a)
 * was picked for five of eight deposits. Given the operator's list of funded gateways, the deposit goes through the
 * planned one only if it is listed, else the first listed - never an unlisted one. With no list, the plan stands.
 */
export function depositGateway(planned, funded = []) {
  const norm = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
  const list = (funded || []).map(norm).filter(Boolean);
  if (!list.length) return String(planned || '');
  const i = list.indexOf(norm(planned));
  return (funded || []).filter((u) => norm(u))[i >= 0 ? i : 0];
}

// ANY GATEWAY THE FEDERATION LISTS, AND THE NEXT ONE AFTER A TIMEOUT (spec §23.1: "a deposit invoice, made
// through any gateway the federation lists ... It can delay: the invoice's CLTV is short, and a client moves to the next
// gateway after a timeout - a slow gateway costs the round, never the money"). The gateways in turn: the lobby's named
// first, then the federation's (LockClient.gateways, the guardians' lists); one that makes no invoice in
// GATEWAY_INVOICE_MS is passed over at once; an invoice that ends Expired or Failure, or is not claimed in
// GATEWAY_UNCLAIMED_MS, gets a fresh invoice from the next gateway - the first stays payable, so a player who pays both
// has both in the wallet. The invoice lives 600 s (the lock client's DEPOSIT_INVOICE_SECS).
export const GATEWAY_INVOICE_MS = 10000;
export const GATEWAY_UNCLAIMED_MS = 120000;
const gwKey = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
/** The gateways to try, in order, each once: `named` (the lobby's) first, then `listed` (the federation's). */
export function gatewayOrder(named = [], listed = []) {
  const out = []; const seen = new Set();
  for (const u of [...(named || []), ...(listed || [])]) { const k = gwKey(u); if (!k || seen.has(k)) continue; seen.add(k); out.push(String(u).trim()); }
  return out;
}
// THE FEDERATION'S SEATED GATEWAYS FIRST (spec §23A.9: "clients use those two first"; kanban #559, 2026-10-20: "Fix all of it"):
// the page names a lookup - async (federation hex) -> the seated gateways' URLs, as the federation's guardians rank them - and every
// deposit, and both legs of a swap, try those before the lobby's named gateway and the federation's list
let seatedLookup = null;
const federationOfClient = new WeakMap();
/** The page's lookup of a federation's seated gateways (null: none). */
export const SEATED_AGREE = 2;   // kanban #3183: seat answers that must name a gateway seated
// `keys` (the network's seat keys, hex, or a function answering them: the page's ARENA_CENSUS_KEYS), `verify` (BIP-340) and `fetcher`: how the
// answers' seats are told apart (kanban #3588, seat-identity.js seatsOf)
let seatedProofs = {};
export function useSeatedGateways(lookup, { keys = null, verify = null, fetcher = null } = {}) {
  seatedLookup = typeof lookup === 'function' ? lookup : null; seatedProofs = { keys, verify, fetcher };
}
/** Which federation a lock client is a wallet of (openPlayerWallet notes it). */
export function noteClientFederation(client, federationHex) { if (client && typeof client === 'object' && federationHex) federationOfClient.set(client, String(federationHex).toLowerCase()); }
/**
 * THE GATEWAYS A GUARDIAN SEAT NAMES (GET /gateway-seats): the seated ones first, then every other that stands. A seat says them from signed claims,
 * so a new tunnel's address reaches the page from there; the site's own list is only what it was when the site was last deployed.
 */
export function gatewayUrlsOfView(view) {
  const g = (view && view.gateways) || {};
  const seated = ((view && view.seated) || []).map((n) => g[n] && g[n].url).filter(Boolean);
  return [...new Set([...seated, ...Object.values(g).map((x) => x && x.url).filter(Boolean)])];
}

/** The seated gateways of `client`'s federation, [] when the page names no lookup or it cannot say. */
export async function seatedGatewaysOf(client) {
  const f = client && typeof client === 'object' ? federationOfClient.get(client) : null;
  if (!f || !seatedLookup) return [];
  let got; try { got = await Promise.race([seatedLookup(f), new Promise((ok) => setTimeout(() => ok([]), 3000))]); } catch { return []; }
  // NOT ONE SEAT'S RANKING (kanban #3183, #1489 r1120b-refute-15-s2; gap in #3029): the federation's list (gateways()) is the union of every
  // guardian's, so a guardian seat added a gateway of its own there and, answering first, named it seated - it led every deposit and the swap's
  // receive leg. The lookup now hands each seat's answer ({ answers: [[url, ...], ...] }); a gateway is seated only when at least
  // SEATED_AGREE answers name it, in the order the first of them gives. A bare list is one seat's word: nothing seated from it.
  // ONE SEAT, ONE ANSWER (kanban #3588, audit client-a7-2-1, the gap in #3183): the answers carried no seat, so one guardian seat named in a link
  // under two paths of its box (https://evil.example/a, /b) was the two seats SEATED_AGREE asks for, and its own gateway led the deposit and the
  // swap legs again. The lookup hands each answer with the address it came from ({ seat, urls }); the addresses are grouped into seats as
  // seat-identity.js seatsOf does (one host is one seat unless each of its URLs proves a distinct key of the network's seats), and a seat's
  // answers are one answer - none when they disagree. A bare list (an older lookup) is a seat of its own.
  const raw = got && Array.isArray(got.answers) ? got.answers : [];
  const tagged = raw.map((a, i) => (Array.isArray(a) ? { seat: `#${i}`, urls: a } : a && Array.isArray(a.urls) ? { seat: String(a.seat || `#${i}`), urls: a.urls } : null)).filter(Boolean);
  const idOf = new Map();
  try {
    const { keys, verify, fetcher } = seatedProofs;
    const bases = tagged.map((a) => a.seat).filter((x) => /^https?:\/\//.test(x));
    const several = new Set(bases.map(hostOf)).size < bases.length;
    const ks = !several ? [] : typeof keys === 'function' ? await keys() : keys;
    for (const g of await seatsOf(bases, { keys: Array.isArray(ks) ? ks : [], verify, fetcher: fetcher || fetch, ms: 2500 })) for (const u of g.urls) idOf.set(u, g.id);
  } catch { /* each address then by its host */ }
  const bySeat = new Map();
  for (const a of tagged) {
    const id = idOf.get(a.seat) || (/^https?:\/\//.test(a.seat) ? `host:${hostOf(a.seat)}` : a.seat);
    if (!bySeat.has(id)) bySeat.set(id, []);
    bySeat.get(id).push(a.urls);
  }
  const answers = [];
  // a seat's answers agree when they name the same gateways, in any order
  for (const said of bySeat.values()) { const v = seatVoice(said, (urls) => JSON.stringify([...new Set(urls.filter(Boolean).map((x) => gwKey(x)))].sort())); if (v) answers.push(v); }
  const seen = new Map();
  for (const a of answers) for (const u of new Set(a.filter(Boolean).map((x) => gwKey(x)))) seen.set(u, (seen.get(u) || 0) + 1);
  // MOST SEATS, NOT TWO (kanban #4222, audit #4138 q91-collusion-client-1): SEATED_AGREE alone let 2 colluding seats of 7 seat their own gateway
  // against the other five and, answering first, rank it first. A gateway is seated only when more than half of the seats that answered name
  // it (and at least SEATED_AGREE), and the seated are ranked by how many seats name each - the first answer's order only between equals.
  const need = Math.max(SEATED_AGREE, Math.floor(answers.length / 2) + 1);
  const l = [];
  for (const a of answers) for (const u of a.filter(Boolean).map(String)) if ((seen.get(gwKey(u)) || 0) >= need && !l.some((x) => gwKey(x) === gwKey(u))) l.push(u);
  l.sort((x, y) => (seen.get(gwKey(y)) || 0) - (seen.get(gwKey(x)) || 0));
  // ONLY A GATEWAY THE FEDERATION ITSELF LISTS (kanban #3029, audit client r2-1, measured 2026-11-19: the page took the first seat's unsigned
  // GET /gateway-seats answer, so one non-guardian seat listed first put a gateway of its own first in every deposit and on both legs of a
  // swap - the pay leg's LNv2 contract funded to it, held up to its expiry). A seated gateway is registered at its federation, so the lock
  // client's own list (gateways(), read from the guardians) names it; a URL it does not name is not tried first, nor passed as `preferred`.
  const listed = new Set((await federationGateways(client)).map(gwKey));
  return l.filter(Boolean).map(String).filter((u) => listed.has(gwKey(u)));
}
// ONLY A NAMED GATEWAY THE FEDERATION ITSELF LISTS (kanban #3150, refute of #3029): the page's named gateways - window.ARENA_LEDGER_GATEWAYS,
// read straight from the page URL's ?gateway= - led both legs of a swap, every deposit and the withdraw's preferred gateway unchecked, so a
// crafted link https://<site>/?gateway=https://evil/ funded the pay leg's LNv2 contract to a gateway no federation lists. The #3029 rule now
// holds for them too: a named gateway is kept only when `client`'s federation lists it (the lock client's own gateways(), from the guardians).
/** `named` kept in order where `client`'s federation lists it (gwKey match); none when it lists none or cannot say. */
export async function listedNamedGateways(client, named = []) {
  if (!Array.isArray(named) || !named.length) return [];
  const listed = new Set((await federationGateways(client)).map(gwKey));
  return named.filter(Boolean).map(String).filter((u) => listed.has(gwKey(u)));
}
const listedOf = new WeakMap();
/** The gateways the federation lists, as the lock client reads them (asked once per wallet); none when it cannot say. */
export async function federationGateways(client) {
  if (!client || typeof client.gateways !== 'function') return [];
  if (!listedOf.has(client)) listedOf.set(client, (async () => { try { const l = JSON.parse(await client.gateways()); return Array.isArray(l) ? l : []; } catch { return []; } })());
  return listedOf.get(client);
}
// the timer goes with the race: left running, it held a process open long after the answer (kanban #7588)
const withinMs = (p, ms, what) => {
  let timer;
  return Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`${what}: no answer in ${ms / 1000} s`)), ms); })]).finally(() => clearTimeout(timer));
};
/**
 * AN INVOICE FROM THE FIRST GATEWAY OF `order` THAT MAKES ONE IN `timeoutMs` (none named: the lock client's own pick).
 * Answers { invoice, operation, gateway, tried: [{ gateway, why, ms }] } or throws naming every gateway tried.
 */
export async function invoiceThroughGateways(client, amountMsat, order = [], { timeoutMs = GATEWAY_INVOICE_MS, nowMs = () => Date.now() } = {}) {
  const list = order.length ? order : [''];
  const tried = [];
  for (const gateway of list) {
    const t0 = nowMs();
    try {
      const got = JSON.parse(await withinMs(client.receive(String(amountMsat), gateway), timeoutMs, `gateway ${gateway || '(the federation\'s pick)'}`));
      // AN INVOICE OF THE FEDERATION'S NETWORK (kanban #4286, audit q92-outsider-client-1): a listed gateway answered the receive with a MAINNET
      // (lnbc) invoice over the contract's hash and amount, and it was shown and handed to the player's NWC / WebLN wallet as the testnet
      // deposit - a mainnet wallet paid real sats the gateway settled with test e-cash. The networks the arena runs on are test networks
      // (constants.js networkOf: regtest, testnet4), so an invoice that reads as mainnet is refused and the next gateway asked
      let net = null; try { net = decodeBolt11(String(got && got.invoice)).network; } catch { net = null; }
      if (net === 'bitcoin') throw new Error('it made a mainnet invoice for a test-network deposit');
      return { ...got, gateway, tried };
    } catch (e) { tried.push({ gateway, why: String((e && e.message) || e), ms: nowMs() - t0 }); }
  }
  // NO GATEWAY ADDRESS IN WHAT THE PLAYER READS (kanban #2959, feedback #299): the message named every gateway tried with its address, a private
  // tailnet host among them; the player now reads one plain sentence, and the gateways with their answers ride on the error (e.tried) for the log
  const tooSmall = tried.length > 0 && tried.some((t) => /too small to cover fees/i.test(t.why));
  const e = new Error(tooSmall ? 'That amount is too small to cover the Lightning gateway fees - deposit a few sat more.'
    : `No Lightning gateway could make a deposit invoice right now (${tried.length} tried) - try again in a minute.`);
  e.tried = tried;
  throw e;
}
/**
 * WATCH ONE INVOICE AND FAIL OVER: `d` ({ invoice, operation, gateway }) is awaited; when it ends Expired or Failure, or
 * is not claimed in `unclaimedMs`, the next gateway of `order` after d.gateway makes a fresh invoice, handed to
 * `onInvoice(next)` and watched the same way. `onEnd(d, final)` for every invoice that ends; `done()` true stops it.
 */
export function followWithFailover(client, d, { amountMsat, order = [], unclaimedMs = GATEWAY_UNCLAIMED_MS, onInvoice = () => {},
  onEnd = () => {}, onExhausted = () => {}, done = () => false, timeoutMs = GATEWAY_INVOICE_MS } = {}) {
  let moved = false;
  const at = order.findIndex((g) => gwKey(g) === gwKey(d.gateway));
  const rest = order.slice(at + 1);
  // `onEnd(d, final, failover)`: `failover` true when a next gateway's invoice is still to come
  const next = async (why) => {
    if (moved || done()) return; moved = true;
    if (!rest.length) { onExhausted(why); return; }
    try {
      const got = await invoiceThroughGateways(client, amountMsat, rest, { timeoutMs });
      if (done()) return;
      const n = { ...d, invoice: got.invoice, operation: got.operation, gateway: got.gateway, tried: got.tried, failoverFrom: d.gateway, failoverWhy: why };
      onInvoice(n);
      followWithFailover(client, n, { amountMsat, order, unclaimedMs, onInvoice, onEnd, onExhausted, done, timeoutMs });
    } catch (e) { onExhausted(String((e && e.message) || e)); /* the invoices made stay payable */ }
  };
  const timer = setTimeout(() => next(`not claimed in ${unclaimedMs / 1000} s`), unclaimedMs);
  if (timer.unref) timer.unref();
  const ended = (final, why) => {
    clearTimeout(timer);
    const failover = final !== 'Claimed' && !moved && !done() && rest.length > 0;
    onEnd(d, final, failover);
    if (final !== 'Claimed') next(why);
  };
  client.awaitReceive(d.operation).then((final) => ended(final, `it ended ${final}`),
    (e) => ended('Failure: ' + String((e && e.message) || e), 'its wait failed'));
}
// THE DEPOSIT IS THE GROSS ROUND AMOUNT, IN ROUNDS (2026-09-30 20:53, GROSS-INVOICE-2053: "A 10000 sat round
// invoices 10000 sat, not 9906. Fee and donation are not subtracted from the invoice ... The tabs are '1 round', '2
// rounds', '5 rounds', '10 rounds', and 'Custom' ... The amount is this round's stake times the count"). The gateway's
// receive fee and the lock allowance come out of what the wallet is credited: measured on testnet4, a gross 10000 sat
// invoice credits 9968 sat, more than one round's locks; a gross 100 sat one credits 97.7 sat, 0.6 sat short of one
// 100 sat round with the 2% donation - the page then says the wallet cannot fund the round, and two rounds cover.
export const DEPOSIT_ROUNDS = [1, 2, 5, 10];
// N ROUNDS PLAY N ROUNDS (2026-10-01: "so rounds can always be played. 10 rounds deposit must be capable of playing
// 10 rounds"). Measured: the federation issues e-cash in powers of two from 512 msat, so a deposit credits only its whole
// 512 msat (100000 -> 99840, 5000 -> 4608), and a lock costs its amount rounded up to 512 msat (98000 -> 98304; the fee
// rule is 0/0). So a deposit is sized in whole notes, and N rounds is N x one round's locks plus the stake check's margin.
// 1 SAT = 1 SAT (2026-10-01: "Fix it instead right now and rebuild rust ... we want 1 sat = 1 sat and round 100
// sat round numbers"): the lock client is rebuilt with the mint client issuing and spending notes from 1 msat
// (client_denominations 0..41 - the federation signs those already), so a whole note is any msat: nothing is rounded,
// a 100 sat deposit credits 100 sat, and a 100 sat round takes exactly 100 sat. (512 was the stock client's floor.)
export const NOTE_MSAT = 1n;
export const ceilNote = (msat) => (BigInt(msat) + NOTE_MSAT - 1n) / NOTE_MSAT * NOTE_MSAT;
/** What one round takes from the wallet: each lock's amount in whole notes, and the donation's shares (each in whole notes). */
export const roundCostMsat = ({ amount, feeMsat = 0n, donationCostMsat: donation = 0n }) =>
  ceilNote(amount) + (BigInt(feeMsat) > 0n ? ceilNote(feeMsat) : 0n) + BigInt(donation || 0n);
export const floorNote = (msat) => BigInt(msat) / NOTE_MSAT * NOTE_MSAT;
/** What a whole-sat invoice is credited: its whole notes. */
export const creditedMsat = (msat) => floorNote(msat);
/** What one round needs the wallet to hold: its locks and donation, plus the stake check's margin where fees are charged. */
export function oneRoundNeedMsat(locks, LockClient) {
  const margin = BigInt(locks.feeMsat || 0n) > 0n && !locks.zeroFees ? BigInt(LockClient.lockAllowanceMsat(String(locks.feeMsat))) : 0n;
  return roundCostMsat(locks) + margin;
}
/**
 * THE PRICE PER ROUND, IN WHOLE SATS (2026-10-01: "which amounts are safe, so we show no odd amounts" - "yes"): the
 * smallest whole sat P such that N x P sat, credited in whole notes, holds N rounds for every tab (1, 2, 5, 10). A 100
 * sat round with a two-recipient donation: 101 sat (101 -> 100864 credited = one round's 100864).
 */
export function oneRoundDepositMsat(locks, LockClient) {
  const need = oneRoundNeedMsat(locks, LockClient);
  let p = (need + 999n) / 1000n;
  while (DEPOSIT_ROUNDS.some((n) => creditedMsat(BigInt(n) * p * 1000n) < BigInt(n) * need)) p += 1n;
  return p * 1000n;
}
/** N ROUNDS ARE N x ONE ROUND (2026-10-01: "1 round" 100.xx sat; then 2 rounds 198.656 beside it read as wrong):
 * every round funded as the first is - each with its own margin - so the tabs are 1, 2, 5, 10 x the "1 round" amount. */
export function roundsDepositMsat(n, locks, LockClient) {
  return BigInt(n) * oneRoundDepositMsat(locks, LockClient);
}
/**
 * WHERE A ROUND'S STAKE COMES FROM, BEFORE ANY DEPOSIT IS ASKED (2026-10-22 playtest: 2,901 sat shown with ⇄, a 100 sat Up/Down order
 * in a 337ae01a round asked "Not enough sats ... Deposit with Lightning?"; "Deposits from different federations must work"). The balance the
 * page shows counts money still merging in from this browser's other wallets (other phrases, e-cash between a send and its receive), and
 * this phrase's own wallets in other federations. `parts` = the page's [{ federation (64 or 16 hex), sats, merging? }], `roundFederation`
 * 64 hex, `needMsat` what the round takes. Answers:
 *   ownHere    sat this phrase's wallet in the round's federation holds (spendable now)
 *   coveredBy  'here' | 'swap' | 'merge' | null - what pays it without a deposit, in that order: the wallet as it is, a swap from the
 *              player's own notes in other federations, or money still merging in (waited for only then)
 *   mergeFirst the federations (16 hex, the round's first) merged before the round is funded - only when coveredBy is 'merge'
 *   swapFrom   the other federations (16 hex), the fullest first, a shortfall is swapped in from
 *   askEarly   whether the deposit is asked at the press - only when nothing the player holds anywhere covers the round
 */
export function joinFundingPlan({ parts = [], roundFederation, needMsat }) {
  const p16 = (f) => String(f || '').toLowerCase().slice(0, 16);
  const here = p16(roundFederation);
  const need = BigInt(needMsat || 0);
  const sat = (x) => BigInt(Math.max(0, Math.floor(Number(x || 0)))) * 1000n;
  const by = new Map();
  for (const x of parts || []) {
    if (!x || !x.federation) continue;
    const f = p16(x.federation), a = by.get(f) || { own: 0n, merging: 0n };
    // kanban #3561: a move on its way (`moving`) is the player's but not spendable yet - neither own nor merging
    // kanban #6937: what waits for the player's tap (`waiting`, part of `merging`) pays nothing by itself: left out, so a short wallet asks at the press
    const waiting = sat(x.waiting), merging = sat(x.merging) > waiting ? sat(x.merging) - waiting : 0n, moving = sat(x.moving), all = sat(x.sats) > waiting ? sat(x.sats) - waiting : 0n;
    a.merging += merging; a.own += all > merging + moving ? all - merging - moving : 0n;
    by.set(f, a);
  }
  const at = by.get(here) || { own: 0n, merging: 0n };
  const others = [...by.entries()].filter(([f]) => f !== here);
  const elsewhere = others.reduce((t, [, a]) => t + a.own + a.merging, 0n);
  const ownElsewhere = others.reduce((t, [, a]) => t + a.own, 0n);
  const swapFrom = others.filter(([, a]) => a.own + a.merging > 0n).sort((x, y) => (y[1].own + y[1].merging > x[1].own + x[1].merging ? 1 : -1)).map(([f]) => f);
  // SPENDABLE MONEY FIRST, THE MERGE ONLY WHEN NOTHING ELSE PAYS (2026-10-22: "Placing a market order takes 10+ seconds" - every order
  // waited for the merge whenever anything was merging): the round's wallet, else a swap from the player's own notes elsewhere, and only
  // then the money still merging in - the federations to merge named only in that case
  const coveredBy = at.own >= need ? 'here' : at.own + ownElsewhere >= need ? 'swap' : at.own + ownElsewhere + at.merging + elsewhere - ownElsewhere >= need ? 'merge' : null;
  const mergeFirst = coveredBy !== 'merge' ? [] : [...(at.merging > 0n ? [here] : []), ...others.filter(([, a]) => a.merging > 0n).map(([f]) => f)];
  return { ownHere: Number(at.own / 1000n), coveredBy, mergeFirst, swapFrom, askEarly: coveredBy === null };
}

/** NOT SPENDABLE YET (the same playtest): this phrase's wallet in the round's federation short of the round, and what is still merging in would
 *  fill the gap - said by name instead of a deposit request. `mergingSat` the page's merging total in sat. */
export function notSpendableYet({ haveMsat, mergingSat, needMsat }) {
  const have = BigInt(haveMsat || 0), need = BigInt(needMsat || 0), merging = BigInt(Math.max(0, Math.floor(Number(mergingSat || 0)))) * 1000n;
  return have < need && merging > 0n && have + merging >= need;
}

export const DEPOSIT_INSUFFICIENT = 'Not enough sats in your player wallet to play this round. Deposit with Lightning?';
/** The deposit tabs for a round of `stakeMsat`: n rounds at n x the stake, then Custom (an amount the player names). */
export function depositChoices(stakeMsat, sizeOf = null) {
  const stake = BigInt(stakeMsat || 0n);
  return [...DEPOSIT_ROUNDS.map((n) => ({ key: String(n), label: n === 1 ? '1 round' : `${n} rounds`, rounds: n, msat: sizeOf ? sizeOf(n) : stake * BigInt(n) })),
    { key: 'custom', label: 'Custom', rounds: null, msat: null }];
}
/**
 * THE WITHDRAWAL TABS (2026-09-30: "The withdrawal is different: 25% 50% 100% custom - you enter a custom
 * amount"): shares of what the wallet can send after its fees, in whole sat (an invoice names sat), then Custom.
 */
export const WITHDRAW_SHARES = [25, 50, 100];
/** THE AMOUNT AN INVOICE ASKS (2026-10-01: the invoice defines the amount - no withdraw selector): msat, or why not. */
export function invoiceAmountMsat(invoice) {
  const text = String(invoice || '').trim();
  if (!text) return { ok: false, why: '' };
  let d;
  try { d = decodeBolt11(text); } catch { return { ok: false, why: 'That is not a Lightning invoice.' }; }
  if (d.amountMsat === null || d.amountMsat === undefined || BigInt(d.amountMsat) <= 0n) return { ok: false, why: 'Please use an invoice with an amount.' };
  return { ok: true, msat: BigInt(d.amountMsat) };
}
export function withdrawChoices(withdrawableMsat) {
  const all = BigInt(withdrawableMsat || 0n);
  return [...WITHDRAW_SHARES.map((pct) => ({ key: String(pct), label: `${pct}%`, pct, msat: (all * BigInt(pct) / 100n) / 1000n * 1000n })),
    { key: 'custom', label: 'Custom', pct: null, msat: null }];
}
/** What the player wallet can send now, after the send's fees, in msat (0 when its fees would eat all of it). Spends nothing. */
export async function playerWithdrawable({ round, invite, seed, LockClient, storage, onStep = () => {} } = {}) {
  const client = await playerWallet({ round, invite, seed, LockClient, storage, onStep });
  try { return BigInt(await client.withdrawableMsat()); } catch (e) {
    if (/too low to send any amount after fees/i.test(String((e && e.message) || e))) return 0n;
    throw e;
  }
}
/**
 * ONE DEPOSIT OFFER: `invoice(msat)` asks the wallet's gateway for a gross invoice of exactly that amount (a new one at
 * every tab switch); `claimed` resolves with whichever invoice was paid first, `close()` rejects it. Every invoice made
 * stays payable: one paid after another was claimed is credited to the same wallet.
 */
// `phrase16`: the depositing phrase's first 16 hex, kept on each pending entry so a scan with another phrase's key never drops it (kanban #1233)
export function depositOffer({ client, stakeMsat, haveMsat = null, needMsat = null, gateways = [], onDeposit = () => {},
  storage = null, federationId = null, restMsat = null, sizeOf = null, choices = null, phrase16 = null } = {}) {
  // THE LAST WORD ON WHERE NEW MONEY GOES (kanban #807): whichever path asked, no invoice is made for a federation that takes no new deposits
  if (federationId && !takesDeposits(federationId)) throw new Error('this federation takes no new deposits');
  let settle; let fail;
  // WHAT CAME OF IT (option 2, 2026-10-01): once a paid deposit is claimed, the round is looked at again -
  // `outcome` resolves { funded: true } or { funded: false, rest } with the offer for exactly the rest
  let decide;
  const outcome = new Promise((res) => { decide = res; });
  const claimed = new Promise((res, rej) => { settle = res; fail = rej; });
  claimed.catch(() => {});
  const made = [];
  // THE DEPOSIT'S STATUS (2026-09-30): each invoice's end - "Claimed", "Expired", "Failure" or the wait's own
  // error - to whoever watches the offer (the page's status line and bar under the invoice).
  const watchers = [];
  const said = (d, final) => { for (const w of watchers) { try { w(d, final); } catch { /* a watcher's own fault */ } } };
  const invoice = async (msat) => {
    // AS ASKED, IN WHOLE SATS: the tabs are priced so their whole notes hold the rounds (oneRoundDepositMsat)
    const amount = BigInt(msat);
    if (amount <= 0n) throw new Error('a deposit is more than 0 sat');
    // ANY LISTED GATEWAY, THE NEXT AFTER A TIMEOUT: the lobby's first, then the federation's
    const order = gatewayOrder([...await seatedGatewaysOf(client), depositGateway('', await listedNamedGateways(client, gateways))].filter(Boolean), await federationGateways(client));
    const got = await invoiceThroughGateways(client, amount, order);
    let settled = false;
    const shown = (x) => {
      const d = { invoice: x.invoice, amountMsat: amount, creditsMsat: null, gateway: x.gateway, tried: x.tried || [],
        ...(x.failoverFrom !== undefined ? { failoverFrom: x.failoverFrom, failoverWhy: x.failoverWhy } : {}) };
      made.push(d);
      // KEPT UNTIL IT ENDS: a reload between the payment and the claim leaves this page, and the next page's wallet
      // (resumeDeposits) waits on the same operation and writes its history row
      pendingAdd(storage, federationId, { invoice: d.invoice, operation: x.operation, msat: String(amount), ...(phrase16 ? { phrase16: String(phrase16).toLowerCase() } : {}) });
      onDeposit(d);
      return d;
    };
    const first = shown(got);
    const byOp = new Map([[got.operation, first]]);
    followWithFailover(client, { invoice: got.invoice, operation: got.operation, gateway: got.gateway }, { amountMsat: amount, order,
      done: () => settled,
      onInvoice: (n) => { byOp.set(n.operation, shown(n)); },
      onEnd: (x, final) => {
        const d = byOp.get(x.operation) || first;
        depositEnded(storage, federationId, x.operation, final, d);
        said(d, final); if (final === 'Claimed' && !settled) { settled = true; settle(d); }
      } });
    return first;
  };
  const rest = restMsat === null ? null : BigInt(restMsat);
  // what the rest invoice asks: the rest itself, or the 5 sat floor when the rest is under it
  const restPay = rest === null ? null : restInvoiceMsat(rest);
  return { stakeMsat: BigInt(stakeMsat || 0n), perRoundStake: BigInt(stakeMsat || 0n), haveMsat, needMsat, invoice, claimed, made, restMsat: rest, restPayMsat: restPay,
    // THE TABS (1, 2, 5, 10 rounds and Custom, gross), or - for the rest of a round's fees - the one amount
    choices: choices || (rest === null ? depositChoices(stakeMsat, sizeOf) : [{ key: 'rest', label: 'The rest', rounds: null, msat: restPay }]),
    outcome, decided: (o) => decide(o),
    watch: (fn) => { watchers.push(fn); },
    close: (why) => fail(new Error(why || 'the deposit was closed: nothing was paid')) };
}
// DEPOSITS NOT YET ENDED (arena.deposit.pending.<fed>.<operation>): every invoice made, until its receive ends.
// ONE KEY PER DEPOSIT (kanban #1179, the 2026-11-06 state-machine audit): the list was one key per federation, read, changed and written back,
// and two tabs on two phrases depositing in one federation share the browser's storage: a write of one tab could drop the other's entry,
// and its deposit was never resumed - nor held its wallet against tidyStorage. Now each deposit is its own key, a one-entry list, written
// once and removed once, so no tab ever writes another's. The list a page before this kept (arena.deposit.pending.<fed>) is still read,
// and an entry of it leaves it only when its deposit ends.
//   pending --(its receive ends: Claimed, the history row written first)--> gone
//   pending --(Expired | Failure)--> gone
const PENDING_PREFIX = 'arena.deposit.pending.';
export const DEPOSIT_STATE = Object.freeze({ PENDING: 'pending', CLAIMED: 'Claimed', EXPIRED: 'Expired', FAILED: 'Failure' });
const pendingOpKey = (federationId, operation) => `${PENDING_PREFIX}${fedHexOf(federationId)}.${String(operation)}`;
const readList = (raw) => { const l = raw ? JSON.parse(raw) : []; return Array.isArray(l) ? l : [l]; };
export function pendingDeposits(storage, federationId) {
  if (!storage || !fedHexOf(federationId)) return [];
  const base = PENDING_PREFIX + fedHexOf(federationId), byOp = new Map();
  try { for (const p of readList(storage.getItem(base))) if (p && p.operation) byOp.set(String(p.operation), p); } catch { /* unreadable: the keys below still count */ }
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(`${base}.`)) continue;
    try { for (const p of readList(storage.getItem(k))) if (p && p.operation) byOp.set(String(p.operation), p); } catch { /* that one unreadable */ }
  }
  return [...byOp.values()];
}
const phraseOfSeed = (seed) => (seed instanceof Uint8Array && seed.length ? toHex(seed).slice(0, 16) : (typeof seed === 'string' && /^[0-9a-f]{16,}$/i.test(seed) ? seed.slice(0, 16).toLowerCase() : null));
// ANSWERS WHETHER THE ENTRY LANDED (kanban #2183, refuting #1774): the write is read back, so a refused one (QuotaExceededError on a full
// store, kanban #803) is told apart from a kept one - a Move's receive leg that did not land must stop its payment (moveLegAhead)
function pendingAdd(storage, federationId, p) {
  if (!storage || !fedHexOf(federationId) || !p || !p.operation) return false;
  const kept = () => { try { return pendingDeposits(storage, federationId).some((x) => String(x.operation) === String(p.operation)); } catch { return false; } };
  // A STORE THAT CANNOT LIST ITS KEYS keeps the one list, as before
  // THROUGH putRoomy, AS EVERY WALLET WRITE (kanban #2427 / #2484, refuting #2183): a raw setItem never asked the page's storage relief
  // (onStorageFull -> ARENA_TIDY_STORAGE, kanban #803), so a full browser where one tidy makes room stopped every Move and evacuation.
  // Only a write still refused after the relief stops the move (and putRoomy says so: onStorageRefused -> the page's storage-full alert).
  if (typeof storage.key !== 'function') {
    try { putRoomy(storage, PENDING_PREFIX + fedHexOf(federationId), JSON.stringify([...pendingDeposits(storage, federationId).filter((x) => x.operation !== p.operation), { atMs: Date.now(), ...p }])); } catch { /* not kept */ }
    return kept();
  }
  try { putRoomy(storage, pendingOpKey(federationId, p.operation), JSON.stringify([{ atMs: Date.now(), ...p }])); }
  catch { /* a tab that cannot write keeps no note; the money is not touched */ }
  return kept();
}
function pendingDrop(storage, federationId, operation) {
  if (!storage || !fedHexOf(federationId)) return;
  try { storage.removeItem(pendingOpKey(federationId, operation)); } catch { /* kept */ }
  // AN ENTRY OF THE OLD LIST: that list only ever loses the one entry that ended
  const base = PENDING_PREFIX + fedHexOf(federationId);
  try {
    const raw = storage.getItem(base);
    if (raw === null) return;
    const left = readList(raw).filter((x) => x && String(x.operation) !== String(operation));
    if (left.length) storage.setItem(base, JSON.stringify(left)); else storage.removeItem(base);
  } catch { /* kept as it was */ }
}
/**
 * A DEPOSIT'S RECEIVE ENDED: THE ONE TRANSITION (kanban #1179). Claimed writes its history row before the entry goes, so a page closed between the two
 * keeps the entry and its next resume finds the row there and writes no second; any final state removes the entry, and anything else leaves it. `d`
 * { invoice, amountMsat }, or { operation, amountMsat } for a deposit found at the federation without its invoice. Answers whether a new row was written.
 */
export function depositEnded(storage, federationId, operation, final, d) {
  let added = false;
  if (final === DEPOSIT_STATE.CLAIMED) {
    added = depositRowOnce(storage, federationId, d);
    // THE ROW FIRST, THEN THE ENTRY (kanban #2534, the #1179 order): a full browser refuses the history row (ledgerAppend answers false), and
    // dropping the pending entry anyway left a claimed deposit named nowhere - its federation's only record, so ledgerFederations no longer
    // named a wallet that holds the sats. The entry is dropped only once the row is held (written now, or by an earlier page); else the next
    // page (resumeDeposits) writes it.
    if (!added && !depositRowHeld(storage, federationId, d)) return false;
    // AND THE OUT ROW AS THE IN ROW (kanban #4112, state audit sm1-page-13): a full browser refused the paying side's out row too, and the
    // leg was dropped anyway - the paying federation's balance fell with no row naming it, and no later page could write one. The leg is
    // dropped only once the out row is held (written now, or by the paying tab / an earlier page); else the next resume writes it
    if (moveOutRowOfClaim(storage, federationId, d) === false) return added;
  }
  if (final === DEPOSIT_STATE.CLAIMED || final === DEPOSIT_STATE.EXPIRED || final === DEPOSIT_STATE.FAILED) pendingDrop(storage, federationId, operation);
  return added;
}
// A MOVE'S LEG CLAIMED NAMES ITS PAYING SIDE TOO (kanban #4072, state audit 2026-11-12, SM-C5 x SM-L4 x SM-L5): the out row (moved-out /
// swapped-out) was written only by the tab that saw `from.withdraw` answer Success, so a tab closed while the Lightning payment was in flight
// left the paying federation's balance fallen with no row naming it - the claim (resumeDeposits on the next page) wrote only the in row. A
// claimed leg is a payment that left `row.from`: its out row is written there, by the invoice's id `out-<hash>` (moveOutRowOnce), so the
// paying tab's own row - written first, with its exact fee - is never doubled. The fee is not known here (`feeUnknown`).
const MOVE_OUT_KIND = Object.freeze({ 'moved-in': 'moved-out', 'swapped-in': 'swapped-out' });
// Answers null for a leg that is no move's (no out row to write), else whether the out row is held now (kanban #4112)
function moveOutRowOfClaim(storage, toFederationId, d) {
  const row = d && d.row;
  if (!row || !Object.prototype.hasOwnProperty.call(MOVE_OUT_KIND, row.kind) || !/^[0-9a-f]{64}$/.test(String(row.from || '').toLowerCase()) || !d.invoice) return null;
  const from = fromHex(String(row.from).toLowerCase());
  if (moveOutRowOnce(storage, from, { invoice: d.invoice }, { kind: MOVE_OUT_KIND[row.kind], msat: String(d.amountMsat), feeUnknown: true, to: fedHexOf(toFederationId) })) return true;
  let h = null; try { h = toHex(decodeBolt11(d.invoice).paymentHash); } catch { h = null; }
  try { return !!h && ledgerRows(storage, from).some((r) => ledgerRowNames(r, MOVE_OUT_KIND[row.kind], h)); } catch { return false; }
}
/** Is this claimed deposit's history row held in this browser (kanban #2534)? By its invoice's hash, else by its operation's row key. */
function depositRowHeld(storage, federationId, d) {
  if (!storage || !fedHexOf(federationId)) return false;
  let invoiceHash = null;
  try { invoiceHash = toHex(decodeBolt11(d.invoice).paymentHash); } catch { invoiceHash = null; }
  const kind = d.row && typeof d.row.kind === 'string' ? d.row.kind : 'deposit';
  if (invoiceHash) return ledgerRows(storage, federationId).some((r) => ledgerRowNames(r, kind, invoiceHash));
  if (d.operation) return ledgerIdHeld(storage, federationId, `dep-op-${String(d.operation)}`);
  return false;
}
/** THE WELCOME THAT CAME AS E-CASH (kanban #1381): one deposit row per e-cash string, however many pages received it. */
export function faucetEcashRowOnce(storage, federationId, { ecash, msat }) {
  if (!storage || !fedHexOf(federationId) || !ecash) return false;
  const id = `dep-faucet-${toHex(taggedHash('arena/faucet/ecash/v1', new TextEncoder().encode(String(ecash)))).slice(0, 32)}`;
  return ledgerAppend(storage, federationId, { kind: 'deposit', msat: String(msat), invoiceHash: null, faucet: true }, id);
}
/** One history row per paid invoice, however many pages saw it claimed. */
function depositRowOnce(storage, federationId, d) {
  if (!storage || !fedHexOf(federationId)) return false;
  let invoiceHash = null;
  try { invoiceHash = toHex(decodeBolt11(d.invoice).paymentHash); } catch { invoiceHash = null; }
  // A MOVE'S RECEIVE LEG (kanban #1774) writes its own row (moved-in / swapped-in, `d.row`), once per invoice as a deposit's
  const row = d.row && typeof d.row.kind === 'string' ? d.row : { kind: 'deposit' };
  if (invoiceHash && ledgerRows(storage, federationId).some((r) => ledgerRowNames(r, row.kind, invoiceHash))) return false;
  // ITS ROW'S KEY IS THE INVOICE'S (kanban #1179), or the operation's for a deposit found without its invoice: two tabs that see one claim write one key
  const id = invoiceHash ? `dep-${invoiceHash}` : d.operation ? `dep-op-${String(d.operation).toLowerCase()}` : null;
  return ledgerAppend(storage, federationId, { ...row, msat: String(d.amountMsat), invoiceHash }, id);
}
/**
 * THE DEPOSITS AN EARLIER PAGE LEFT (2026-09-30: a reload of the deposit page lands on the lobby, and a payment
 * made just before it must still be in the history): the reopened wallet waits on each kept operation; a claimed one
 * gets its row, and every ended one leaves the list. `onClaimed(d)` for each new row. Spends nothing.
 */
export function resumeDeposits({ client, storage, federationId, onClaimed = () => {}, others = async () => [], onLost = () => {} } = {}) {
  const d0 = (p) => ({ invoice: p.invoice, amountMsat: BigInt(p.msat), ...(p.row ? { row: p.row } : {}) });
  const ended = (p, final, from = null) => {
    if (depositEnded(storage, federationId, p.operation, final, d0(p))) onClaimed({ ...d0(p), ...(from ? { from } : {}) });
    return from ? `${final} (in wallet ${from.label})` : final;
  };
  return Promise.all(pendingDeposits(storage, federationId).map((p) => client.awaitReceive(p.operation).then((final) => ended(p, final),
    // A DEPOSIT ANOTHER OF THIS BROWSER'S WALLETS MADE (2026-10-20 17:5xZ: "unknown (operation 3d41502f316a: Operation not found)" - the
    // pending list is per federation, the wallet database per federation and phrase; the invoice was made under another phrase this browser
    // keeps): every other kept wallet of the federation (`others()`: [{ client, label }]) is asked for it, and the one that holds it claims it
    async (e) => {
      const why = String((e && e.message) || e);
      if (/operation not found/i.test(why)) {
        let alts = []; try { alts = (await others()) || []; } catch { alts = []; }
        for (const o of alts) {
          // A CLAIM LEFT TO THAT PHRASE'S OWN TAB (kanban #1285): the wallet holds the operation and its claim did not end while its phrase was held here -
          // not lost; the entry stays
          try { return ended(p, await o.client.awaitReceive(p.operation), o); } catch (e2) { if (e2 && e2.stillWaiting) return `waiting (in wallet ${o.label}: ${String(e2.message).slice(0, 120)})`; }
        }
      }
      // THE REASON A RESUME COULD NOT BE READ, said (17:4xZ: it printed only "unknown"); the entry stays, so the next page tries again
      onLost(p, why);
      return `unknown (operation ${String(p.operation).slice(0, 12)}: ${why.slice(0, 160)})`;
    })));
}
/**
 * THE DEPOSITS THE WALLET'S DATABASE LOST, FOUND AT THE FEDERATION (kanban #883, a full browser: the invoice paid, the operation never written, "Operation not found"). The
 * federation's incoming contracts are read from the start and each is tried against this wallet's key: only a deposit really paid has one, so what this credits is
 * what arrived, and `lost` - invoices that may never have been paid - is dropped once the whole stream was read. The federation holds a read at the stream's end: `timeoutMs` ends it.
 */
// `from` (kanban #7017): where the read starts, an earlier read's `next`; `lost` is dropped by a read from the start only. What it finds not claimed yet is every player's, 858 bytes each from every guardian
// (measured on the test network: 56 of 1,689 stood, about 336 KB from seven), so one that was here before reads what came since. `open`: receives it began that did not end
// `phrase16`: the scanning wallet's phrase; `dropUnnamed`: an entry that names no phrase may go (the browser keeps one phrase only) - kanban #1233
/** Where one phrase's last whole look in one federation ended, in this browser (kanban #7017). */
export const depositSeenKey = (fedHex, seedHex) => `arena.deposit.seen.${String(fedHex).slice(0, 16)}.${String(seedHex).slice(0, 16)}`;
export async function scanLostDeposits({ client, storage, federationId, lost = [], onClaimed = () => {}, timeoutMs = 15000, phrase16 = null, dropUnnamed = true, from = '0' } = {}) {
  if (typeof client.scanDeposits !== 'function') return { read: false, msat: 0n, found: 0 };
  let next = String(from), done = false, msat = 0n, foundN = 0;
  const waits = [];
  const unresolved = new Set();
  while (!done) {
    let got;
    try { got = JSON.parse(await withinMs(client.scanDeposits(next), timeoutMs, 'the federation held the read')); }
    catch { break; }
    next = got.next; done = !!got.done;
    for (const f of got.found) {
      foundN++;
      // BOUNDED, ONE BY ONE (kanban #883, the owner's phone: one wait that never ended held the whole scan, so its "done" never came and unpaid invoices stayed in the red line)
      // AND ITS ENTRY GOES WHEN ITS RECEIVE ENDS, not before it (kanban #1179): a page closed meanwhile resumes it
      waits.push(withinMs(client.awaitReceive(f.operation), 60000, 'the claim did not end').then((final) => {
        if (!depositEnded(storage, federationId, f.operation, final, { operation: f.operation, amountMsat: BigInt(f.msat) })) return;
        msat += BigInt(f.msat);
        onClaimed({ amountMsat: BigInt(f.msat), operation: f.operation });
      }, () => { unresolved.add(String(f.operation)); }));
    }
  }
  await Promise.all(waits);
  // THE INVOICES THAT MAY NEVER HAVE BEEN PAID GO ONLY AFTER A WHOLE READ (kanban #1179): before, a read that failed after its first page still dropped every
  // one of them, and a paid one past that page was never looked for again. `read` is false then, and the next page reads again
  if (!done) return { read: false, partial: next !== String(from), msat, found: foundN };
  // ONLY WHAT THIS SCAN COULD HAVE FOUND (kanban #1233, audit 3 #1210 FIXES-4): the stream is read with this wallet's key, so another phrase's paid
  // deposit is never found here - its entry stays for its own phrase's scan; and an entry whose claim was found but did not end stays too
  const mine = phrase16 ? String(phrase16).toLowerCase() : null;
  let kept = 0;
  for (const p of String(from) === '0' ? lost : []) {
    const ours = p.phrase16 ? (mine !== null && String(p.phrase16).toLowerCase() === mine) : dropUnnamed;
    if (!ours || unresolved.has(String(p.operation))) { kept++; continue; }
    pendingDrop(storage, federationId, p.operation);
  }
  return { read: true, msat, found: foundN, kept, next, open: unresolved.size };
}
/** A deposit into the player wallet from Settings: the same tabs, this round's stake, no round to fund. */
export async function settingsDepositOffer({ round, invite, seed, LockClient, storage, gateways = [], donationMsat = 0n, donationRecipients = null, onDeposit = () => {}, onClaimed = () => {} } = {}) {
  const client = await playerWallet({ round, invite, seed, LockClient, storage });
  const locks = await locksFor(round, client, donationMsat, donationRecipients);
  const offer = depositOffer({ phrase16: phraseOfSeed(typeof seed !== 'undefined' ? seed : null), client, stakeMsat: stakeOf(round), haveMsat: BigInt(await client.balanceMsat()), gateways, onDeposit,
    storage, federationId: round.federationId, sizeOf: (n) => roundsDepositMsat(n, locks, LockClient) });
  offer.claimed.then((d) => { depositRow(storage, round, d); onClaimed(d); offer.decided({ funded: true }); }, () => {});
  return offer;
}
function depositRow(storage, round, d) { depositRowOnce(storage, round.federationId, d); }
/**
 * A DEPOSIT BEFORE ANY ROUND (2026-10-12 "Yes" to Deposit on the games screen before a game is picked): no
 * round to count rounds in, so the tabs are plain amounts - 1,000 / 5,000 / 10,000 / 50,000 sat and Custom - into the same
 * player wallet, opened from its federation alone (openPlayerWallet).
 */
export const WALLET_DEPOSIT_SATS = Object.freeze([1000, 5000, 10000, 50000]);
export const walletDepositChoices = () => [...WALLET_DEPOSIT_SATS.map((sat) => ({ key: `sat${sat}`, label: `${sat.toLocaleString('en-US')} sat`, rounds: null, msat: BigInt(sat) * 1000n })),
  { key: 'custom', label: 'Custom', rounds: null, msat: null }];
export async function walletDepositOffer({ federationId, invite, seed, LockClient, storage, gateways = [], onDeposit = () => {}, onClaimed = () => {} } = {}) {
  if (federationId && !takesDeposits(federationId)) throw new Error('this federation takes no new deposits');   // before a wallet is opened in it (kanban #807)
  const client = await openPlayerWallet({ federationId, invite, seed, LockClient, storage });
  const offer = depositOffer({ phrase16: phraseOfSeed(typeof seed !== 'undefined' ? seed : null), client, stakeMsat: 0n, haveMsat: BigInt(await client.balanceMsat()), gateways, onDeposit, storage, federationId,
    choices: walletDepositChoices() });
  offer.claimed.then((d) => { depositRowOnce(storage, federationId, d); onClaimed(d); offer.decided({ funded: true }); }, () => {});
  offer.client = client;   // the page keeps it with its other wallets: summed, and its pending deposits waited on (2026-10-20)
  return offer;
}
/**
 * TEST SATS FROM THE FAUCET (kanban #926): the invoice `offer` makes for this wallet, paid by the faucet; `offer.claimed` says when it landed. `account` is a
 * hash of the seed, so the faucet can pay a welcome once and learns no key. Throws naming why it gave nothing.
 */
// THE TOP-UP IS 300 (kanban #1088, the owner 2026-11-03: "Get 300 sats, aus dem faucet. Im deposit auch 300. Bis zu 5x faucet am Tag"): the faucet pays it up to 5 times a day per account
export const FAUCET_GRANTS = Object.freeze({ welcome: { sats: 3000, invoiceMsat: 3000000n }, topup: { sats: 300, invoiceMsat: 300000n } });
export const faucetAccountOf = (seed) => toHex(taggedHash('arena/faucet/account/v1', seed instanceof Uint8Array ? seed : fromHex(String(seed))));
// `ecash` (kanban #1381): the federation id in hex - the welcome comes as ready e-cash of that federation when the faucet holds some ({ ok, sats, ecash });
// without an invoice and none ready, the answer is `noEcash` and nothing is given (the page then asks again with an invoice)
export async function askFaucet({ url, kind, invoice, seed, ecash, fetcher = fetch } = {}) {
  const r = await fetcher(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, account: faucetAccountOf(seed), invoice, ...(ecash ? { ecash } : {}) }), signal: AbortSignal.timeout(45000) });
  const j = await r.json().catch(() => ({ ok: false, why: `the faucet answered ${r.status}` }));
  if (!j.ok && j.noEcash) return j;
  if (!j.ok) throw new Error(j.why || 'the faucet gave nothing');
  return j;
}
export const DEPOSIT_MARGIN_PPM = 6000n;
export const DEPOSIT_MARGIN_MSAT = 10000n;
/**
 * THE REST OF A ROUND'S FEES, AS ONE INVOICE (option 2, 2026-10-01: "This round needs N more sat for fees. Pay the
 * rest to join." - measured: a 100 sat round's gross 100 sat credited 99840 msat, short of its locks). What the wallet is
 * short, plus 1 sat for the claim of this small deposit itself, in whole sat.
 */
export const REST_MARGIN_MSAT = 1000n;
/** THE SMALLEST DEPOSIT THE FEDERATION TAKES (measured 2026-10-01 through gateway B: 2, 3, 4 sat refused "Amount is too
 * small to cover fees", 5 sat made). A rest under it is invoiced at it; the extra stays in the player wallet. */
export const REST_FLOOR_MSAT = 5000n;   // the smallest deposit the federation takes (measured: 2, 3, 4 sat refused)
export const restInvoiceMsat = (restMsat) => (BigInt(restMsat) < REST_FLOOR_MSAT ? REST_FLOOR_MSAT : BigInt(restMsat));
/** A donation the player wallet paid, a history row (every deduction is a row - 2026-09-30 16:15). A gift from the page names its
 *  federation transaction and to whom (kanban #682: "I just did a donation and it doesn't show in the user history"). */
export function recordDonation(storage, federationId, { msat, round, txid = null, to = null }) {
  ledgerAppend(storage, federationId, { kind: 'donation', msat: String(msat), round: round ? String(round) : null, ...(txid ? { txid: String(txid) } : {}), ...(to ? { to: String(to) } : {}) });
}
/** WHAT CAME IN TO THIS PLAYER'S KEY, a history row once collected (kanban #681): 'referral' - 10 % of the nodes' fee on an entry its
 *  referral link brought, `round` the round that paid it - or 'zap-in', a zap from another player. `outpoint` is the payout collected. */
export function recordReceived(storage, federationId, { kind, msat, round = null, outpoint = null, walletMsat = null }) {
  // 'returned' (kanban #3087, feedback #368): sat the wallet fetched back from the federation (Rescan's reissue, a lost deposit found and claimed)
  if (kind !== 'referral' && kind !== 'zap-in' && kind !== 'returned') return;
  if (kind === 'returned') return recordReturned(storage, federationId, { msat, outpoint, walletMsat });
  // kanban #2319: one row per collected outpoint (content id 'zap-<outpoint>'): two tabs, or a pass that books what an unfinished one began, write it once
  ledgerAppend(storage, federationId, { kind, msat: String(msat), round: round ? String(round) : null, ...(outpoint ? { outpoint: String(outpoint) } : {}) }, outpoint ? `zap-${outpoint}` : null);
}
/** The kinds the history adds (the wallet screen draws them as plus rows); every other kind takes off. */
const LEDGER_PLUS = new Set(['deposit', 'winnings', 'refund', 'returned', 'slash-payout', 'moved-in', 'swapped-in', 'referral', 'zap-in']);
/** One row's part of the net: + for a plus kind, - for every other; a month's roll-up (kanban #4452) its own signed total. */
const ledgerRowNetMsat = (r) => (r && r.kind === LEDGER_ROLLUP_KIND ? BigInt(r.netMsat || 0) : (LEDGER_PLUS.has(r.kind) ? 1n : -1n) * BigInt(r.msat || 0));
/** What this federation's history adds up to, in msat: its plus rows less every other row. */
export function ledgerNetMsat(storage, federationId) {
  let n = 0n;
  for (const r of ledgerRowsKept(storage, federationId)) { try { n += ledgerRowNetMsat(r); } catch { /* a row with no amount */ } }
  return n;
}
/**
 * SAT FETCHED BACK FROM THE FEDERATION, A HISTORY ROW (kanban #3087, feedback #368; refute s4 of #1489: #3138, #3139).
 * #3139: what Rescan reissues is notes the history mostly never took off - a stake's change (the stake row books only the stake, not the
 * notes that went in) or the inputs of a transaction the federation never knew (its stake row took off sat that never left). The whole
 * reissue as a plus row counted that change a second time (deposit +1000, stake -100, returned +900 = 1800 while the wallet holds 900).
 * With `walletMsat` (what the wallet holds and is being issued, the reissue included) the row books only what the history lacks to
 * agree with the wallet, at most the reissue and never below 0 - the change counted already books 0, an unknown stake's inputs book back
 * that stake - and keeps the whole reissue as `fetchedMsat`, which the history names. Without `walletMsat` the whole reissue (as before).
 * #3138: the row goes through putRoomy (the page's storage relief, and its storage-full alert when still refused). A full browser - the
 * very state behind #910 - refused the one setItem and the row was lost for good: the reissue was already committed in the wallet, the
 * next page saw no stuck transaction and wrote nothing, the sat came in with no row (the #368 report). A refused row is now OWED: kept
 * and written by the next read of this federation's history (ledgerRows, which the wallet screen draws from) once the browser has room.
 * Answers whether the row is held.
 */
const ledgerOwed = new Map();   // ledger key -> { fed, row }: rows the browser refused, written by the next ledgerRows with room
export function recordReturned(storage, federationId, { msat, outpoint = null, walletMsat = null }) {
  if (!storage || !fedHexOf(federationId)) return false;
  const fetched = BigInt(msat);
  // a store that cannot list its keys keeps the one list (ledgerAppend's own path), the whole reissue as before
  if (typeof storage.key !== 'function') return ledgerAppend(storage, federationId, { kind: 'returned', msat: String(fetched), round: null, ...(outpoint ? { outpoint: String(outpoint) } : {}) }, outpoint ? `zap-${outpoint}` : null);
  const id = outpoint ? `zap-${String(outpoint).toLowerCase().replace(/[^0-9a-z_-]/g, '')}` : ledgerRowId();
  const key = `${ledgerKey(federationId)}.${id}`;
  if (ledgerOwed.has(key)) return writeOwed(storage, key);
  if (outpoint && ledgerIdHeld(storage, federationId, id)) return true;   // kanban #4452: its key, or a month's roll-up that replaced it
  let book = fetched;
  if (walletMsat !== null && walletMsat !== undefined) {
    const lack = BigInt(walletMsat) - ledgerNetMsat(storage, federationId);
    book = lack < 0n ? 0n : lack > fetched ? fetched : lack;
  }
  const row = { atMs: Date.now(), kind: 'returned', msat: String(book), round: null, ...(outpoint ? { outpoint: String(outpoint) } : {}), ...(book !== fetched ? { fetchedMsat: String(fetched) } : {}) };
  ledgerOwed.set(key, { fed: fedHexOf(federationId), row });
  return writeOwed(storage, key);
}
function writeOwed(storage, key) {
  const o = ledgerOwed.get(key);
  if (!o) return true;
  try {
    if (storage.getItem(key) === null && !ledgerIdHeld(storage, o.fed, key.slice(ledgerKey(o.fed).length + 1))) putRoomy(storage, key, JSON.stringify([o.row]));
    ledgerOwed.delete(key);
    return true;
  } catch { return false; /* still refused: owed, the next read of the history writes it */ }
}
/** The rest: the smallest whole sat whose whole notes cover what the wallet is short. */
export function restOfFeesMsat(shortMsat) {
  const short = shortMsat > 0n ? BigInt(shortMsat) : 1n;
  let sat = (short + 999n) / 1000n;
  while (creditedMsat(sat * 1000n) < short) sat += 1n;
  return sat * 1000n;
}
/** A wallet that holds most of a round and is short only by its fees (no more than a tenth of the stake) is asked the rest. */
export const shortOnlyByFees = (haveMsat, shortMsat, stakeMsat) => haveMsat > 0n && shortMsat > 0n && shortMsat * 10n <= BigInt(stakeMsat || 0n);
/**
 * NOTES STILL BEING ISSUED (the join that never started): a wallet's e-cash counts in `balanceMsat` only once the
 * guardians' blind signatures for it are in - a restored wallet's notes are re-issued by an output state machine AFTER `recover`
 * returns, a deposit's after its claim, a payment's change after the payment. Measured on a page with one pinned seed (6b360bd8,
 * a fresh profile): the balance read 0 sat for more than 6 minutes while the seed held 3000 sat, and a deposit "Claimed" at 78 s
 * still read 0 - a quote in that window called a funded wallet "insufficient" and sent it to deposit. `issuingMsat` (lock client)
 * is what is being issued; 0 from a client that cannot tell.
 */
export const ISSUE_POLL_MS = 1000;
/** How often a wallet waiting on a deposit is looked at, and what the wait ends with when it covers the round. */
export const LANDED_POLL_MS = 2000;
const LANDED = Object.freeze({ landed: true });
export const ISSUE_WAIT_MS = 600000;
/** How long a join waits for notes still being issued before it goes on without them (kanban #2869). */
export const ISSUE_JOIN_WAIT_MS = 12000;
export async function issuingMsat(client) {
  if (!client || typeof client.issuingMsat !== 'function') return 0n;
  try { return BigInt(await client.issuingMsat()); } catch { return 0n; }
}
/** Waits until nothing is being issued to the wallet (or `untilMs`, or ISSUE_WAIT_MS), saying so; answers { have, issuing }. */
export async function awaitIssued(client, { untilMs = null, onStep = () => {} } = {}) {
  const end = Math.min(untilMs === null || untilMs === undefined || !Number.isFinite(Number(untilMs)) ? Infinity : Number(untilMs), Date.now() + ISSUE_WAIT_MS);
  let saidAt = 0;
  for (;;) {
    const have = BigInt(await client.balanceMsat());
    const issuing = await issuingMsat(client);
    if (issuing === 0n || Date.now() >= end) return { have, issuing };
    if (Date.now() - saidAt >= 5000) {
      onStep(`the player wallet holds ${have} msat and is being issued ${issuing} msat more (a restore, a deposit or a payment's change): waiting for those notes`);
      saidAt = Date.now();
    }
    await new Promise((r) => setTimeout(r, ISSUE_POLL_MS));
  }
}
/**
 * A WALLET SHORT OF THE STAKE IS ASKED AT THE PRESS (2026-10-18, playtest: "I have no money deposited yet it is trying to place
 * the order. It takes a while then the deposit screen comes. It shouldn't take so long" - measured 27.25 s, 24.8 of them in front of the
 * deposit waiting on the round's donation set from a seat that did not answer). Before the round's other steps: the player wallet opened
 * and read; holding less than the stake it surely cannot enter, so the deposit offer is made now - `fundPlayerWallet({ early })` waits
 * on this same offer instead of asking again. Holding the stake or more: null, and the round's own quote decides as before.
 */
export async function earlyDepositOffer({ round, invite, seed, LockClient, storage, gateways = [], onDeposit = () => {}, onStep = () => {} } = {}) {
  const client = await playerWallet({ round, invite, seed, LockClient, storage, onStep });
  const have = BigInt(await client.balanceMsat());
  const issuing = await issuingMsat(client);
  if (have + issuing >= stakeOf(round)) return null;
  onStep(`the player wallet holds ${have} msat, less than this round's stake of ${stakeOf(round)} msat: a deposit is asked at once`);
  return depositOffer({ phrase16: phraseOfSeed(typeof seed !== 'undefined' ? seed : null), client, stakeMsat: stakeOf(round), haveMsat: have, needMsat: null, gateways, onDeposit, storage, federationId: round.federationId });
}

export async function fundPlayerWallet({ round, invite, seed, LockClient, storage, donationMsat = 0n, donationRecipients = null, gateways = [],
  estimateDeposit = false, askDeposit = null, onDeposit = () => {}, onStep = () => {}, entryClosesMs = null, early = null, onLanded = () => {} } = {}) {
  const client = await playerWallet({ round, invite, seed, LockClient, storage, onStep });
  const locks = await locksFor(round, client, donationMsat, donationRecipients);
  const deposits = [];
  let prev = null;
  for (let tries = 0; ; tries++) {
    let have = BigInt(await client.balanceMsat());
    let n = await needFor(client, LockClient, locks);
    // A WALLET WHOSE NOTES ARE STILL BEING ISSUED (2026-10-16 06:25Z, right after buying the larger truck:
    // "stake lock: the player wallet holds 400000 msat; this round's locks need more than that" - the join asked a deposit and
    // never started): short of the quote, but not once what is being issued has landed - those notes are waited for, then the
    // round is quoted again. Nothing being issued, the quote stands and its own words are said.
    if (n.need === null || have < n.need) {
      const issuing = await issuingMsat(client);
      if (issuing > 0n && have + issuing >= (n.need !== null ? n.need : n.floor)) {
        // AT MOST ISSUE_JOIN_WAIT_MS (kanban #2869, the owner's order #096 2026-11-15 22:11Z: 161 sat being issued after the test host reboot never landed, the
        // order waited silently for them until the round's close - "ich hab 517 sats, kann aber keine Order machen"): then the quote stands as it is and
        // the player is asked for the rest, with the notes still arriving named
        const joinEnd = Date.now() + ISSUE_JOIN_WAIT_MS;
        const w = await awaitIssued(client, { untilMs: entryClosesMs === null || entryClosesMs === undefined ? joinEnd : Math.min(Number(entryClosesMs), joinEnd), onStep });
        if (w.issuing > 0n) onStep(`${Math.ceil(Number(w.issuing) / 1000)} sat of your balance are still being issued by the federation (not spendable yet)`);
        have = w.have; n = await needFor(client, LockClient, locks);
      }
    }
    onStep(`the player wallet holds ${have} msat; this round's locks need ${n.need === null ? `more than that (${n.quoteWhy || 'insufficient funds'})` : `${n.need} msat`}`);
    if (n.need !== null && have >= n.need) { if (prev) prev.decided({ funded: true }); break; }
    // THE PLAYER CHOOSES THE DEPOSIT (GROSS-INVOICE-2053): the page shows the offer - the tabs, the invoice, a close - and
    // this waits for whichever invoice is paid, then looks again.
    // STILL SHORT AFTER A PAID DEPOSIT, OR SHORT ONLY BY THE FEES (option 2, 2026-10-01): not the tabs again - the
    // rest, as one exact invoice, handed to the paid offer's `outcome` (the modal stays and shows it) or, with no paid
    // deposit before it, asked for at once.
    if (askDeposit) {
      const short = (n.need !== null ? n.need : n.floor) - have;
      const restMsat = prev || shortOnlyByFees(have, short, stakeOf(round)) ? restOfFeesMsat(short > 0n ? short : 0n) : null;
      // THE OFFER ALREADY SHOWN AT THE PRESS (earlyDepositOffer, 2026-10-18): a wallet short of the stake was asked at once,
      // while the round's other steps ran - that offer is this one; it is waited for, not made or asked again
      const adopt = !prev && early && !early.adopted && restMsat === null;
      if (adopt) early.adopted = true;
      const offer = adopt ? early : depositOffer({ phrase16: phraseOfSeed(typeof seed !== 'undefined' ? seed : null), client, stakeMsat: stakeOf(round), haveMsat: have, needMsat: n.need, gateways, onDeposit,
        storage, federationId: round.federationId, restMsat, sizeOf: (k) => roundsDepositMsat(k, locks, LockClient) });
      if (adopt) { /* already on the screen */ } else if (prev) prev.decided({ funded: false, rest: offer }); else askDeposit(offer);
      onStep(restMsat === null ? 'waiting for the deposit into the player wallet' : `waiting for the rest of this round's fees: ${restMsat} msat`);
      // NOT PAST THE ROUND'S ENTRY (MF 18: a deposit left open was still waiting 30 s and 151 s past the close, the round's
      // clock at 0:00 behind it, no error): at the round's last entry instant the request is closed with the reason - the join is
      // refused by name. Its invoice is still followed: paid later, it lands in the player wallet, for the next round.
      let closeTimer = null;
      // SATS THAT COME ANOTHER WAY END THE WAIT (kanban #1042, measured 2026-11-02 on a fresh wallet: a tap at 47 s, the faucet's 500 sat landing at about 60 s, and the join sat
      // on the invoice until the entry closed): the wallet is looked at while the invoice stands, and once it covers the round the funding goes on
      let stopLook = () => {};
      const landed = new Promise((go) => {
        const look = setInterval(async () => { try { const h = BigInt(await client.balanceMsat()), m = await needFor(client, LockClient, locks); if (m.need !== null && h >= m.need) go(LANDED); } catch { /* the next look */ } }, LANDED_POLL_MS);
        stopLook = () => clearInterval(look);
      });
      let got = null;
      // A DEPOSIT ASKED BECAUSE THE WALLET WAS SHORT IS THE WALLET'S, NOT THE ROUND'S (2026-10-18 playtest, RPS with 0 sat: "No deposit
      // screen comes" - measured on the test host: an RPS round's entry closed 3 s after the press, which closed the offer before it was ever
      // seen): at the round's entry close the join ends by name, and the early offer stays on the screen - its invoice still followed, paid
      // later it lands in the player wallet for the next round
      if (adopt && entryClosesMs !== null && entryClosesMs !== undefined && Number.isFinite(Number(entryClosesMs))) {
        const why = `the round's entry closed at ${new Date(Number(entryClosesMs)).toISOString().slice(11, 19)} UTC before the deposit arrived: nothing was taken for this round; the deposit is still open and goes into your wallet for the next round`;
        const left = Math.max(0, Number(entryClosesMs) - Date.now());
        got = await Promise.race([offer.claimed, landed, new Promise((resolve, reject) => { closeTimer = setTimeout(() => reject(new Error(why)), left); })])
          .finally(() => { if (closeTimer) clearTimeout(closeTimer); stopLook(); });
      } else if (entryClosesMs !== null && entryClosesMs !== undefined && Number.isFinite(Number(entryClosesMs))) {
        const why = `the round's entry closed at ${new Date(Number(entryClosesMs)).toISOString().slice(11, 19)} UTC before the deposit arrived: nothing was taken for this round`;
        const left = Number(entryClosesMs) - Date.now();
        if (left <= 0) offer.close(why); else closeTimer = setTimeout(() => offer.close(why), left);
      }
      const d = got || await Promise.race([offer.claimed, landed]).finally(() => { if (closeTimer) clearTimeout(closeTimer); stopLook(); });
      if (d === LANDED) { onStep('the wallet covers this round now: the invoice is left unpaid'); onLanded(offer); continue; }
      deposits.push(d);
      depositRow(storage, round, d);
      prev = offer;
      continue;
    }
    if (tries >= 3) throw new Error(`after ${tries} deposits the player wallet holds ${have} msat and cannot fund this round's locks`);
    const shortBy = n.need !== null ? n.need - have : n.floor - have;
    // NEVER A DEPOSIT SMALLER THAN THE LOCKS' ALLOWANCE: a Lightning receive that small is refused (measured, 556 msat).
    const least = n.locks.reduce((t, m) => t + BigInt(LockClient.lockAllowanceMsat(String(m))), 0n);
    const asked = shortBy > least ? shortBy : least;
    // THE INVOICE AT ONCE (INSTANT-1527, 2026-09-30 15:23: "PLAY to the deposit invoice is a Lightning payment").
    // Measured in a page on testnet4: the lock client's depositFor took 256.8 s - it searches the invoice amount with a
    // receive-fee quote over the network at every step - against 1.3 s for the receive itself. With `estimateDeposit`
    // the invoice is sized from the fees here: measured, gateway B's receive plus the claim took 31698 msat of 9899474
    // (0.32%); DEPOSIT_MARGIN_PPM and DEPOSIT_MARGIN_MSAT cover that with room, and what is over stays in the player's
    // own wallet. A credit that still falls short is topped up by this loop's next deposit.
    // GROSS (GROSS-INVOICE-2053): the invoice is the round's stake, never the shortfall less fee and donation
    const plan = estimateDeposit
      ? { invoice_msat: String(stakeOf(round) > 0n ? stakeOf(round) : asked), credited_msat: String(asked), gateway: '' }
      : JSON.parse(await client.depositFor(String(asked)));
    // ANY LISTED GATEWAY, THE NEXT AFTER A TIMEOUT: the named first, then the federation's list
    const order = gatewayOrder([...await seatedGatewaysOf(client), depositGateway(plan.gateway, await listedNamedGateways(client, gateways))].filter(Boolean), await federationGateways(client));
    const invoice = await invoiceThroughGateways(client, plan.invoice_msat, order);
    const d = { invoice: invoice.invoice, amountMsat: BigInt(plan.invoice_msat), creditsMsat: BigInt(plan.credited_msat), gateway: invoice.gateway, tried: invoice.tried };
    deposits.push(d);
    onDeposit(d);
    onStep('waiting for the deposit into the player wallet');
    const final = await new Promise((resolve) => {
      let open = 1, over = false;
      followWithFailover(client, invoice, { amountMsat: plan.invoice_msat, order, done: () => over,
        onInvoice: (n) => { open++; const e = { ...d, invoice: n.invoice, gateway: n.gateway, failoverFrom: n.failoverFrom, failoverWhy: n.failoverWhy }; deposits.push(e); onDeposit(e);
          onStep(`gateway ${n.failoverFrom || 'one'} ${n.failoverWhy}: a fresh invoice from the next gateway - either may be paid`); },
        onEnd: (x, f, failover) => { if (over) return; if (f === 'Claimed') { over = true; resolve(f); return; } open--; if (!failover && open <= 0) { over = true; resolve(f); } },
        onExhausted: () => { if (!over && open <= 0) { over = true; resolve('no gateway left'); } } });
    });
    if (final !== 'Claimed') throw new Error(`the deposit into the player wallet was not claimed: ${final}`);
    depositRow(storage, round, d);
  }
  return { client, deposits, heldMsat: BigInt(await client.balanceMsat()) };
}

/** The shares a donation pays in the federation: for a set of keys, each share above 0 msat, in the set's order; else none. */
export function donationKeyShares(donationMsat, recipients) {
  // A VERSION-11 TARGET (§27A.9.2): { network, game, reserve: { recipientPk, amountMsat } } - the developers' part of
  // the donation over their sets, then one share to the federation's reserve key, marked, last
  if (recipients && recipients.reserve && typeof donationMsat === 'bigint') {
    const r = recipients.reserve;
    const devs = donationMsat - BigInt(r.amountMsat);
    if (devs < 0n) throw new Error('the donation is smaller than its reserve part');
    const shares = devs > 0n ? donationKeyShares(devs, { network: recipients.network, game: recipients.game }) : [];
    return [...shares, { recipientPk: r.recipientPk, amountMsat: BigInt(r.amountMsat), label: 'protocol reserves', reserve: true }];
  }
  if (typeof donationMsat !== 'bigint' || donationMsat <= 0n || !donationSetPaysKeys(recipients)) return [];
  const split = splitDonation({ donationMsat, recipients });
  if (!split.owed) throw new Error(`the donation cannot be split over this round's set: ${split.why}`);
  return split.shares.filter((s) => s.amountMsat > 0n);
}

/**
 * THE DONATION OUTPUTS THE LOCK CLIENT MADE, CHECKED: one per share, in order, each the contract the guardians store, to that
 * share's key, for exactly its amount - or no lock answer is taken. Outpoints as the entry names them.
 */
export function donationOutputsFromClient(said, shares) {
  if (!Array.isArray(said) || said.length !== shares.length)
    throw new Error(`the lock client made ${Array.isArray(said) ? said.length : 'no'} donation output(s), and the donation owes ${shares.length}`);
  return said.map((d, i) => {
    if (d.ids_match !== true) throw new Error('the guardians hold another contract at a donation output than the one built');
    if (String(d.recipient_pk).toLowerCase() !== toHex(shares[i].recipientPk)) throw new Error(`donation output ${i} pays another key than the set's`);
    if (BigInt(d.amount_msat) !== shares[i].amountMsat) throw new Error(`donation output ${i} holds ${d.amount_msat} msat, and its share is ${shares[i].amountMsat}`);
    if (!/^[0-9a-f]{64}$/.test(String(d.txid)) || !Number.isInteger(d.out_idx)) throw new Error('the lock client named no donation outpoint');
    return { txid: fromHex(d.txid), outIdx: BigInt(d.out_idx), recipientPk: shares[i].recipientPk, amountMsat: shares[i].amountMsat, ...(shares[i].reserve ? { reserve: true } : {}) };
  });
}

/**
 * THE STAKE, SPENT FROM THE PLAYER WALLET INTO THE ROUND'S LOCK (§24A.1, §23.1 steps 3-5). Opens the player wallet for
 * the round's federation - never a per-round wallet - and locks the net stake (and the fee lock, when Pick b's gate
 * says it pays) from its notes. It asks for NO deposit: a wallet short of the round's locks is refused by name, and
 * the top-up is `fundPlayerWallet`, before. Returns the outpoint and the contract (`lockFromClient`), the client that
 * holds it, and the wallet's balance before and after.
 */
export async function lockStake(ask = {}) {
  // `keep`: the page's join (kanban #1162) - the lock is written ahead, kept and stepped as one record (keptLockStake); a caller that keeps its
  // own (a bot, a tool) leaves it out, and nothing changes for it
  return ask.keep ? keptLockStake(ask) : lockStakeNow(ask);
}
async function lockStakeNow({ round, roundId, invite, seed, stake, claimKey, playerPubkey, LockClient,
  storage, donationMsat = 0n, donationRecipients = null, onStep = () => {}, seating = null, onSubmitted = () => {}, onSubmitting = () => {}, submitTag = '',
  onRelocking = () => {}, relockUntilMs = undefined } = {}) {
  paysIntoALock(round, invite, LockClient);
  if (!stake || namesNothing(stake.stakePoint)) throw new Error('a lock is to the stake\'s point, and this stake names none');
  // A PROTOCOL-27 ROUND LOCKS TO AN ARENA LOCK (kanban #1044 B1, ruling #1131 2): its claim names the round's settlement seats' own node keys,
  // so there is no per-round claim key and no step-0 attestation to wait for
  if (namedClaims(round)) return lockArenaStake({ round, roundId, invite, seed, stake, playerPubkey, LockClient, storage, donationMsat, donationRecipients, onStep, seating, onSubmitted, onSubmitting, submitTag });
  if (!claimKey || !claimKey.ok || namesNothing(claimKey.claimPk))
    throw new Error('no claim key has its seats\' attestation: a client must refuse to lock to a key without it (23.1 step 0)');
  if (!(playerPubkey instanceof Uint8Array) || playerPubkey.length !== 32)
    throw new Error('a lock refunds to the player\'s key, and that is 32 bytes');

  const client = await playerWallet({ round, invite, seed, LockClient, storage, onStep });
  // THE SAME CHECK THE FUNDING MADE (measured in the tests with 1 msat notes: given only { amount, feeMsat } this check
  // dropped the fee-free flag and the donation and asked the reserve back - a wallet funded for exactly its round refused)
  const locks = await locksFor(round, client, donationMsat, donationRecipients);
  const { amount, feeGate, feeMsat } = locks;
  const before = BigInt(await client.balanceMsat());
  const n = await needFor(client, LockClient, locks);
  if (n.need === null || before < n.need)
    throw new Error(`no stake is locked to this round: the player wallet holds ${before} msat and this round's locks need `
      + `${n.need === null ? `at least ${n.floor}` : n.need} msat - top the player wallet up first; the stake itself asks for no deposit`);

  onStep(`the player wallet holds ${before} msat; locking ${amount} msat (and ${feeMsat} msat of node fee after it) from it`);
  const refundPk = refundKeyOf(playerPubkey);
  // A LOCK IS MADE FOR EXACTLY stake_expiry_blocks (§23.1 step 4, RULED 2026-09-24: no margin).
  const delta = Number(round.stakeExpiryBlocks);
  // THE STAKE AND THE FEE IN ONE TRANSACTION (2026-10-02, the join's 2-3 s): `lockBoth` when the lock client has it
  // and a fee is due - one block count, one transaction, one acceptance, both outpoints read together - each half checked
  // exactly as a lone lock is. Measured before: the two locks one after the other, 7.2 s of a paid join (Q4).
  // THE LOCK ANSWERED ON SUBMISSION, ITS ACCEPTANCE CHECKED AFTER (2026-10-03, OPEN-LIST-2140 item 3: PLAY to the
  // entry committed was 3.5-4.7 s, the lock's federation acceptance 1.9-2.6 s of it). `lockSubmit` hands the guardians the
  // one transaction - stake, fee lock when due, donation outputs - and answers its outpoints at once; the entry names them
  // and goes to the signer nodes while the guardians accept it. `accepted` is the old answer's every check, made when they
  // have: a lock refused there refuses the join by name (the signer nodes never count a stake they cannot find).
  if (typeof client.lockSubmit === 'function' && typeof client.lockAccepted === 'function') {
    const donationShares = donationKeyShares(donationMsat, donationRecipients);
    onStep(`locking the stake${feeGate.pays ? ', the node fee' : ''}${donationShares.length ? ' and the donation' : ''} (submitted, accepted behind)`);
    const preimage = feeGate.pays ? feeSecretFor(seed, roundId) : null;
    const image = preimage ? sha256(preimage) : null;
    // THE SUBMISSION MARKED BEFORE IT IS MADE, AND TAGGED (kanban #2459): the lock client hands the transaction to the guardians before it
    // answers, so a tab closed in that window left an intent with no transaction id; the intent now says it was handed on (onSubmitting - a
    // throw here submits nothing), and the 2.0 lock client keeps the submission under `submitTag` in the wallet's operation log
    // (lockKeptUnder), as sendEcash(msat, key) keeps an e-cash send. An older lock client ignores the extra argument.
    onSubmitting(client);
    // one submission on `c` (the wallet's client), its outputs checked as built: the first one here, a relock (#3665) on the same client after it
    const submitOn = async (c, tag) => {
      const submitted = JSON.parse(await c.lockSubmit(toHex(stake.stakePoint), String(amount), image ? toHex(image) : '',
        String(feeGate.pays ? feeMsat : 0n), toHex(claimKey.claimPk), toHex(refundPk), delta,
        JSON.stringify(donationShares.map((d) => ({ pk: toHex(d.recipientPk), msat: String(d.amountMsat), image: toHex(playerPubkey) }))),
        ...(tag ? [tag] : [])));
      onSubmitted(submitted);   // named first: a check below that throws does not make it a lock that never went out (kanban #7782)
      // WHERE THE LOCK'S TIME WENT, AS THE LOCK CLIENT MEASURED IT (kanban #623: a browser lock 0.3-2.7 s, a bot's 60-160 ms on the same
      // federation): the block count (kept or read), building the outputs, finalizing and submitting, the mint outputs' wait, the store
      if (submitted.timing) console.log('[arena] TIMED lock inside: ' + JSON.stringify(submitted.timing));
      const asBuilt = (o, image) => ({ outpoint: { txid: fromHex(submitted.txid), outIdx: BigInt(o.out_idx) },
        fields: { paymentImage: image, amountMsat: BigInt(o.amount_msat), claimPk: claimKey.claimPk, refundPk, expiration: o.computed_expiration },
        contractId: o.computed_contract_id });
      const outs = submitted.outputs || [];
      const stakeOut = outs.find((o) => o.role === 'stake');
      const feeOut = outs.find((o) => o.role === 'fee');
      if (!stakeOut || BigInt(stakeOut.amount_msat) !== amount) throw new Error(`the lock client built ${stakeOut ? stakeOut.amount_msat : 'no'} msat of stake, and this entry's net stake is ${amount}`);
      if (feeGate.pays && (!feeOut || BigInt(feeOut.amount_msat) !== feeMsat)) throw new Error(`the lock client built ${feeOut ? feeOut.amount_msat : 'no'} msat of fee lock, and this entry's fee is ${feeMsat}`);
      const lock = asBuilt(stakeOut, { kind: 'point', bytes: stake.stakePoint });
      const feeLock = feeGate.pays ? { ...asBuilt(feeOut, { kind: 'hash', bytes: image }), preimage } : null;
      const donations = donationOutputsFromClient(outs.filter((o) => o.role === 'donation').map((o) => ({ ...o, txid: submitted.txid, ids_match: true })), donationShares);
      return { submitted, lock, feeLock, donations };
    };
    const acceptedOn = async (c, { submitted, lock, feeLock }) => {
      const all = JSON.parse(await c.lockAccepted(JSON.stringify(submitted)));
      const got = lockFromClient(all.stake, { point: stake.stakePoint, claimPk: claimKey.claimPk, refundPk });
      if (got.contractId !== lock.contractId || got.outpoint.outIdx !== lock.outpoint.outIdx)
        throw new Error('the guardians hold the stake lock at another output than the entry names');
      if (feeLock) {
        const f = lockFromClient(all.fee, { hash: image, claimPk: claimKey.claimPk, refundPk });
        if (f.contractId !== feeLock.contractId || f.outpoint.outIdx !== feeLock.outpoint.outIdx)
          throw new Error('the guardians hold the fee lock at another output than the entry names');
      }
      donationOutputsFromClient(all.donations, donationShares);
    };
    // the client that made the lock (freshWallet's inner one): a refused transaction's refund runs there, and a relock is made there (#3665)
    const owner = (client && client[FRESH_INNER]) || client;
    // A WALLET THAT KEPT NOTES THE FEDERATION COUNTS SPENT LOCKS AGAIN BEFORE THE ENTRY GOES OUT (kanban #3665, found in #3664): a browser killed
    // seconds after a wallet write (localStorage commits late) reopens with notes the federation already counted spent; every lock that picked one
    // was refused ("The transaction had an invalid input: 2-The note is already spent"), and the entry - which names the lock's outpoint - had
    // already gone out: the round VOID. Reopening from storage (#3237) reads the same notes. The refusal itself sorts them out: the lock client's
    // input state machine (fedimint#9497, build-wasm.sh) refunds the refused transaction's notes one by one, a spent one is refused and dropped from
    // the wallet, the good ones are issued back - a note known spent is never handed in again. And the refusal comes at once (measured #3664,
    // 3f539d34: 183 ms after the submission; an acceptance takes ~1.9 s, the entry went out 2.1 s after it). So each submission's answer is waited
    // for EARLY_REFUSAL_MS: refused as already spent, the stake is locked once more from the notes the wallet holds now (a new transaction, the
    // same stake point, claim key, refund key and amounts; the intent names the new transaction, onSubmitted), up to RELOCK_TRIES, and never past
    // `relockUntilMs` (default: the entry close less RELOCK_CLOSE_LEAD_MS); the entry names the lock that was not refused. Accepted or still
    // pending after the wait, it is answered as before, its acceptance behind.
    const deadline = Number.isFinite(Number(relockUntilMs)) && Number(relockUntilMs) > 0 ? Number(relockUntilMs)
      : (round && round.entryCloseMs !== undefined ? Number(round.entryCloseMs) - RELOCK_CLOSE_LEAD_MS : 0);
    let cur = await submitOn(client, submitTag);
    let acc = null, tries = 0;
    for (;;) {
      // the first acceptance through the wallet as before (a refusal there marks it for #3237); a relock's on the client that made it
      acc = acceptedOn(tries ? owner : client, cur);
      acc.catch(() => { /* raced below, and handed to the caller */ });
      const early = await Promise.race([acc.then(() => null, (e) => e), new Promise((r) => setTimeout(() => r(null), EARLY_REFUSAL_MS))]);
      if (!early || !isAlreadySpent(early) || tries >= RELOCK_TRIES || Date.now() >= deadline) break;
      tries += 1;
      onStep(`the federation counts a note this wallet kept as spent - the wallet drops it and locks again (${tries} of ${RELOCK_TRIES})`);
      console.log(`[arena] #3665 lock ${cur.submitted.txid.slice(0, 16)} refused (${String(early.message || early).slice(0, 120)}): relock ${tries}`);
      // the notes of the refused transaction are out of the balance until the refund issues the good ones back: wait until it holds the locks
      const waitUntil = Math.min(deadline, Date.now() + RELOCK_WAIT_MS);
      let held = 0n;
      for (;;) {
        try { held = BigInt(await owner.balanceMsat()); } catch { held = 0n; }
        if (n.need !== null && held >= n.need) break;
        if (Date.now() + RELOCK_POLL_MS >= waitUntil) break;
        await new Promise((r) => setTimeout(r, RELOCK_POLL_MS));
      }
      if (n.need === null || held < n.need) {
        acc = Promise.reject(new Error(`${early.message || early} - and after it the player wallet held ${held} msat of the ${n.need} msat this round's locks need`));
        acc.catch(() => {});
        break;
      }
      // THE RELOCK MARKED BEFORE IT IS MADE, AS THE FIRST SUBMISSION IS (kanban #3813, #2459): the intent named the refused transaction while
      // the relock was handed on, so a tab closed before lockSubmit answered left the relock's accepted stake named nowhere and the next PLAY
      // never asked the operation log; onRelocking puts the refused one aside in the intent and names the relock's tag (a throw: no relock)
      const relockTag = submitTag ? `${submitTag}.r${tries}` : '';
      onRelocking(relockTag, cur.submitted);
      cur = await submitOn(owner, relockTag);
    }
    const made = { ...cur.lock, client, feeLock: cur.feeLock, feeGate, donations: cur.donations, walletBeforeMsat: before, walletAfterMsat: null,
      submitted: cur.submitted, ...(tries ? { relocked: tries } : {}) };
    const by = tries ? owner : client;
    made.accepted = acc.then(async () => ({ ok: true, walletAfterMsat: BigInt(await by.balanceMsat()) }));
    made.accepted.catch(() => { /* the caller is handed it; unobserved, it must not be an unhandled rejection */ });
    return made;
  }
  // THE DONATION IN THE SAME TRANSACTION (2026-10-03, FEDERATION.md "Donations in the federation"): a round whose set
  // pays keys gets one payout contract per share above 0 msat, in the set's order, beside the stake (and the fee lock) -
  // `lockWithDonations`. The entry names the outpoints; the seats check them with the federation before the stake counts.
  const donationShares = donationKeyShares(donationMsat, donationRecipients);
  if (donationShares.length) {
    if (typeof client.lockWithDonations !== 'function')
      throw new Error('this round pays its donation in the federation, and this page\'s lock client cannot - reload the page');
    onStep(`locking the stake${feeGate.pays ? ', the node fee' : ''} and the donation together`);
    const preimage = feeGate.pays ? feeSecretFor(seed, roundId) : null;
    const image = preimage ? sha256(preimage) : null;
    const all = JSON.parse(await client.lockWithDonations(toHex(stake.stakePoint), String(amount), image ? toHex(image) : '',
      String(feeGate.pays ? feeMsat : 0n), toHex(claimKey.claimPk), toHex(refundPk), delta,
      JSON.stringify(donationShares.map((d) => ({ pk: toHex(d.recipientPk), msat: String(d.amountMsat), image: toHex(playerPubkey) })))));
    const lock = lockFromClient(all.stake, { point: stake.stakePoint, claimPk: claimKey.claimPk, refundPk });
    if (lock.fields.amountMsat !== amount)
      throw new Error(`the lock client locked ${lock.fields.amountMsat} msat, and this entry's net stake is ${amount}`);
    let feeLock = null;
    if (feeGate.pays) {
      const made = lockFromClient(all.fee, { hash: image, claimPk: claimKey.claimPk, refundPk });
      if (made.fields.amountMsat !== feeMsat)
        throw new Error(`the lock client locked ${made.fields.amountMsat} msat as the fee, and this entry's fee is ${feeMsat}`);
      feeLock = { ...made, preimage };
    }
    const donations = donationOutputsFromClient(all.donations, donationShares);
    return { ...lock, client, feeLock, feeGate, donations, walletBeforeMsat: before, walletAfterMsat: BigInt(await client.balanceMsat()) };
  }
  if (feeGate.pays && typeof client.lockBoth === 'function') {
    onStep('locking the stake and the node fee together');
    const preimage = feeSecretFor(seed, roundId);
    const image = sha256(preimage);
    const both = JSON.parse(await client.lockBoth(toHex(stake.stakePoint), String(amount), toHex(image), String(feeMsat),
      toHex(claimKey.claimPk), toHex(refundPk), delta));
    const lock = lockFromClient(both.stake, { point: stake.stakePoint, claimPk: claimKey.claimPk, refundPk });
    if (lock.fields.amountMsat !== amount)
      throw new Error(`the lock client locked ${lock.fields.amountMsat} msat, and this entry's net stake is ${amount}`);
    const made = lockFromClient(both.fee, { hash: image, claimPk: claimKey.claimPk, refundPk });
    if (made.fields.amountMsat !== feeMsat)
      throw new Error(`the lock client locked ${made.fields.amountMsat} msat as the fee, and this entry's fee is ${feeMsat}`);
    return { ...lock, client, feeLock: { ...made, preimage }, feeGate, walletBeforeMsat: before, walletAfterMsat: BigInt(await client.balanceMsat()) };
  }
  onStep('locking the stake');
  const answer = await client.lock(toHex(stake.stakePoint), String(amount), toHex(claimKey.claimPk), toHex(refundPk), delta);
  const lock = lockFromClient(answer, { point: stake.stakePoint, claimPk: claimKey.claimPk, refundPk });
  if (lock.fields.amountMsat !== amount)
    throw new Error(`the lock client locked ${lock.fields.amountMsat} msat, and this entry's net stake is ${amount}`);

  let feeLock = null;
  if (feeGate.pays) {
    onStep('locking the node fee');
    const preimage = feeSecretFor(seed, roundId);
    const image = sha256(preimage);
    const said = await client.lockHash(toHex(image), String(feeMsat), toHex(claimKey.claimPk), toHex(refundPk), delta);
    const made = lockFromClient(said, { hash: image, claimPk: claimKey.claimPk, refundPk });
    if (made.fields.amountMsat !== feeMsat)
      throw new Error(`the lock client locked ${made.fields.amountMsat} msat as the fee, and this entry's fee is ${feeMsat}`);
    feeLock = { ...made, preimage };
  }
  return { ...lock, client, feeLock, feeGate, walletBeforeMsat: before, walletAfterMsat: BigInt(await client.balanceMsat()) };
}

/**
 * THE ARENA LOCK OF A PROTOCOL-27 ROUND (kanban #1044 B1, rulings #1131 1-2, #1134): the stake lock and, when Pick b's gate says it pays, the
 * fee lock are the fork's ArenaLockContract - the round's settlement seats' node keys in seat order (the round contract's `nodes`), its
 * threshold, its round id, the player's refund key - and the donation outputs ride in the SAME transaction (the seats' verifyEntryGifts reads
 * them there). `seating`, when given, is the settlement seating this page verified (§5A.5): the keys must be exactly it. Submitted at once
 * (`arenaLockSubmit`), accepted behind (`arenaLockAccepted`), each output checked against the id computed here; the entry hands the seats
 * the lock's JSON (lockFieldsToJson, `arena: true`).
 */
export async function lockArenaStake({ round, roundId, invite, seed, stake, playerPubkey, LockClient, storage, donationMsat = 0n,
  donationRecipients = null, onStep = () => {}, seating = null, onSubmitted = () => {}, onSubmitting = () => {}, submitTag = '' } = {}) {
  if (!(playerPubkey instanceof Uint8Array) || playerPubkey.length !== 32)
    throw new Error('a lock refunds to the player\'s key, and that is 32 bytes');
  if (!(roundId instanceof Uint8Array) || roundId.length !== 32) throw new Error('an Arena lock names its round, and this one names none');
  const { seatKeys, threshold } = namedClaimKeys(round);
  // the contract fixes the order (its sorted `nodes`, the seats' order); the seating the page verified must be the same keys
  const seen = new Set((seating || []).map((k) => toHex(k)));
  if (seating && (seen.size !== seatKeys.length || seatKeys.some((k) => !seen.has(toHex(k)))))
    throw new Error('this round\'s settlement seats are not the seating this page verified: no stake is locked to them');
  const client = await playerWallet({ round, invite, seed, LockClient, storage, onStep });
  if (typeof client.arenaLockSubmit !== 'function' || typeof client.arenaLockAccepted !== 'function')
    throw new Error('this round locks to an Arena lock (protocol 27), and this page\'s lock client cannot - reload the page');
  const locks = await locksFor(round, client, donationMsat, donationRecipients);
  const { amount, feeGate, feeMsat } = locks;
  const before = BigInt(await client.balanceMsat());
  const n = await needFor(client, LockClient, locks);
  if (n.need === null || before < n.need)
    throw new Error(`no stake is locked to this round: the player wallet holds ${before} msat and this round's locks need `
      + `${n.need === null ? `at least ${n.floor}` : n.need} msat - top the player wallet up first; the stake itself asks for no deposit`);
  const refundPk = refundKeyOf(playerPubkey);
  const delta = Number(round.stakeExpiryBlocks);
  const donationShares = donationKeyShares(donationMsat, donationRecipients);
  const preimage = feeGate.pays ? feeSecretFor(seed, roundId) : null;
  const image = preimage ? sha256(preimage) : null;
  const entry = { playerPubkey };
  const stakeFields = { ...arenaLockFor({ kind: 'stake', entry, roundId, seatKeys, threshold, amountMsat: amount, imageBytes: stake.stakePoint }), refundPk };
  const feeFields = feeGate.pays ? { ...arenaLockFor({ kind: 'fee', entry, roundId, seatKeys, threshold, amountMsat: feeMsat, imageBytes: image }), refundPk } : null;
  // THE FALLBACK HEIGHT (spec §23.2, kanban #1281): the guardians' count at the lock plus the round's network's stall_blocks - the lock client adds it
  let stallBlocks = null; try { stallBlocks = lockStallBlocks(networkOf(round.networkId)); } catch { stallBlocks = null; }
  if (!Number.isInteger(stallBlocks)) throw new Error('this round\'s network names no stall_blocks: no Arena lock is made for it');
  for (const [what, f] of [['stake', stakeFields], ['fee', feeFields]]) {
    if (!f) continue;
    const v = arenaLockValid({ ...f, expiration: delta, fallbackAfter: stallBlocks });   // as from a count of 0: the fallback opens before the refund
    if (!v.ok) throw new Error(`no ${what} lock is made for this round: ${v.why}`);
  }
  const asJson = (f) => { const j = arenaLockFieldsToJson({ ...f, expiration: 0, fallbackAfter: 0 }); delete j.expiration; delete j.fallbackAfter; j.stallBlocks = stallBlocks; return JSON.stringify(j); };
  onStep(`locking the stake${feeGate.pays ? ', the node fee' : ''}${donationShares.length ? ' and the donation' : ''} to the round's ${seatKeys.length} settlement seats, ${threshold} named signers (submitted, accepted behind)`);
  // marked as handed on, as the stock lock is (kanban #7782), and tagged where the lock client keeps an Arena lock's tag (kanban #7959)
  const tagged = !!submitTag && typeof client.arenaLockKeptUnder === 'function';
  onSubmitting(tagged ? client : null);
  const submitted = JSON.parse(await client.arenaLockSubmit(asJson(stakeFields), feeFields ? asJson(feeFields) : '', delta,
    JSON.stringify(donationShares.map((d) => ({ pk: toHex(d.recipientPk), msat: String(d.amountMsat), image: toHex(playerPubkey) }))), ...(tagged ? [submitTag] : [])));
  onSubmitted(submitted);
  if (submitted.arena !== true) throw new Error('the lock client answered a stock lock for a round that locks to an Arena lock');
  const outs = submitted.outputs || [];
  const built = (o, fields) => {
    if (!o) return null;
    const f = { ...fields, expiration: Number(o.computed_expiration), fallbackAfter: Number(o.computed_fallback_after), arena: true };
    if (f.fallbackAfter !== fallbackAfterFor(f.expiration, stallBlocks, delta)) throw new Error('the lock client built another fallback height than the lock\'s count plus stall_blocks');
    if (BigInt(o.amount_msat) !== f.amountMsat) throw new Error(`the lock client built ${o.amount_msat} msat, and this lock holds ${f.amountMsat}`);
    if (!Number.isSafeInteger(f.expiration) || f.expiration < 1) throw new Error('the lock client built no expiration');
    const id = toHex(arenaLockContractId(f));
    if (String(o.computed_contract_id).toLowerCase() !== id) throw new Error('the lock client built another Arena lock than the one this page computes');
    return { outpoint: { txid: fromHex(submitted.txid), outIdx: BigInt(o.out_idx) }, fields: f, contractId: id };
  };
  const lock = built(outs.find((o) => o.role === 'stake'), stakeFields);
  if (!lock) throw new Error('the lock client built no stake lock');
  const feeMade = feeFields ? built(outs.find((o) => o.role === 'fee'), feeFields) : null;
  if (feeFields && !feeMade) throw new Error('the lock client built no fee lock, and this entry pays one');
  const feeLock = feeMade ? { ...feeMade, preimage } : null;
  const donations = donationOutputsFromClient(outs.filter((o) => o.role === 'donation').map((o) => ({ ...o, txid: submitted.txid, ids_match: true })), donationShares);
  const held = (said, made, what) => {
    if (!said || said.ids_match !== true || String(said.stored_contract_id).toLowerCase() !== made.contractId || BigInt(said.out_idx) !== made.outpoint.outIdx)
      throw new Error(`the guardians hold the ${what} lock at another output than the entry names`);
    // kanban #4873 (prepub K-17): no check of said.stored_expiration - the held id is the hash of the lock built with
    // made.fields.expiration, so it commits to that expiration; the blocks-left count behind stored_expiration is one any
    // byzantine guardian could set low, which made every funded lock refused.
  };
  const accepted = (async () => {
    const all = JSON.parse(await client.arenaLockAccepted(JSON.stringify(submitted)));
    held(all.stake, lock, 'stake');
    if (feeLock) held(all.fee, feeLock, 'fee');
    donationOutputsFromClient(all.donations, donationShares);
    return { ok: true, walletAfterMsat: BigInt(await client.balanceMsat()) };
  })();
  accepted.catch(() => { /* the caller is handed it; unobserved, it must not be an unhandled rejection */ });
  return { ...lock, client, feeLock, feeGate, donations, accepted, submitted, walletBeforeMsat: before, walletAfterMsat: null };
}

const FEE_SECRET_TAG = new TextEncoder().encode('blwp fee preimage v1');

/**
 * THE FEE LOCK'S F, FROM THE SEED AND THE ROUND - handed over openly in the entry
 * (F5), never the stake's P. Derived, so a reload that kept the lock names the
 * same F.
 */
export function feeSecretFor(seed, roundId) {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('a fee secret comes from the player\'s 32-byte seed');
  if (!(roundId instanceof Uint8Array) || roundId.length !== 32) throw new Error('a fee secret is per round');
  const m = new Uint8Array(FEE_SECRET_TAG.length + 64);
  m.set(FEE_SECRET_TAG); m.set(seed, FEE_SECRET_TAG.length); m.set(roundId, FEE_SECRET_TAG.length + 32);
  return sha256(m);
}

// THE WALLET'S HISTORY (2026-09-30 16:15: "Settings, under the balances, shows a transaction history. Every deposit,
// every withdrawal, and every deduction for a game stake. A stake row names the round"). APPEND-ONLY, ONE LIST PER
// FEDERATION, in the tab's vault under arena.ledger.<federation id hex>: a deposit row once its receive is claimed
// (fundPlayerWallet), a stake row when saveLock keeps the lock (markLockCommitted adds its entry), a withdrawal row when a
// withdraw succeeds. Rows are what this tab did; nothing here asks the federation.
const LEDGER_PREFIX = 'arena.ledger.';
const LEDGER_READ_PREFIX = 'arena.ledger.read.';
const fedHexOf = (f) => (f instanceof Uint8Array ? toHex(f) : String(f || '')).toLowerCase();
export const ledgerKey = (federationId) => `${LEDGER_PREFIX}${fedHexOf(federationId)}`;
/**
 * ONE KEY PER ROW (kanban #1179, the 2026-11-06 state-machine audit): the history was one list per federation, read, appended to and written back, and the
 * tabs of a browser share it: two tabs appending at once kept one row of the two. Now a row is its own key, arena.ledger.<fed>.<id>, a one-row list written
 * once; a row two tabs may both write (a deposit's, by its invoice) has a key of its own content, so it is one row. The list a page before this kept,
 * arena.ledger.<fed>, is read first and still written by nobody but an older page.
 */
const LEDGER_ROW_RE = /^arena\.ledger\.([0-9a-f]{64})(?:\.([0-9a-z_-]+))?$/i;
/** The federation (hex) a history key belongs to, the list or one row of it; null for any other key. */
export const ledgerFedOfKey = (k) => { const m = LEDGER_ROW_RE.exec(String(k || '')); return m ? m[1].toLowerCase() : null; };
/** This federation's rows, oldest first, as kept: the old list as it was, then each row of its own key by its time. */
export function ledgerRows(storage, federationId) {
  if (!storage) return [];
  // kanban #3138: a row the browser refused is written first, now that it may have room
  if (ledgerOwed.size && typeof storage.key === 'function') for (const [k, o] of [...ledgerOwed]) if (o.fed === fedHexOf(federationId)) writeOwed(storage, k);
  return ledgerRowsKept(storage, federationId);
}
function ledgerRowsKept(storage, federationId) {
  if (!storage) return [];
  const fed = fedHexOf(federationId);
  const base = ledgerKey(federationId);
  let rows = [];
  try { const raw = storage.getItem(base); const l = raw ? JSON.parse(raw) : []; rows = Array.isArray(l) ? l : []; } catch { rows = []; }
  const own = [], rolled = new Set();
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(`${base}.`) || !LEDGER_ROW_RE.test(k)) continue;
    try { const l = JSON.parse(storage.getItem(k)); for (const r of Array.isArray(l) ? l : [l]) if (r) { own.push({ k, r }); if (r.kind === LEDGER_ROLLUP_KIND && Array.isArray(r.ids)) for (const id of r.ids) rolled.add(`${base}.${id}`); } } catch { /* that row unreadable */ }
  }
  // kanban #4452: a row whose month's roll-up already names it (a tidy that stopped between the roll-up and the removal) is counted there, once
  if (rolled.size) for (let i = own.length - 1; i >= 0; i--) if (own[i].r.kind !== LEDGER_ROLLUP_KIND && rolled.has(own[i].k)) own.splice(i, 1);
  own.sort((a, b) => (Number(a.r.atMs) || 0) - (Number(b.r.atMs) || 0) || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  const all = [...rows, ...own.map((x) => x.r)];
  if (!fed || !all.some((r) => r && r.kind === 'stake' && r.read === true && r.round)) return all;
  // kanban #3717: hide any earlier `read: true` stake row copied into this federation by an older page when the lock belongs
  // to another federation (named on the saved lock, or already recorded as a non-read stake row in another federation's ledger)
  const otherStakes = new Set();
  const otherRounds = new Set();
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(LEDGER_PREFIX) || k.startsWith(LEDGER_READ_PREFIX)) continue;
    const kFed = ledgerFedOfKey(k);
    if (!kFed || kFed === fed) continue;
    let l; try { l = JSON.parse(storage.getItem(k)); } catch { continue; }
    for (const r of Array.isArray(l) ? l : [l]) {
      if (r && r.kind === 'stake' && !r.read && r.round) {
        const rr = String(r.round).toLowerCase();
        if (r.player) otherStakes.add(`${rr}.${String(r.player).toLowerCase()}`);
        else otherRounds.add(rr);
      }
    }
  }
  return all.filter((r) => {
    if (!(r && r.kind === 'stake' && r.read === true && r.round)) return true;
    const rr = String(r.round).toLowerCase();
    const pp = r.player ? String(r.player).toLowerCase() : '';
    if (otherRounds.has(rr) || (pp && otherStakes.has(`${rr}.${pp}`))) return false;
    if (pp) {
      try {
        const j = JSON.parse(storage.getItem(`arena.lock.saved.${rr}.${pp}`) || 'null');
        const lockFed = j && j.federationId ? fedHexOf(j.federationId) : '';
        if (lockFed && lockFed !== fed) return false;
      } catch { /* unreadable saved lock */ }
    }
    return true;
  });
}
/**
 * WHAT THE WALLET HISTORY DRAWS (2026-10-04 15:45: "One line: Stake round xxx -100 sat. The 100 is the
 * stake plus the donation. No Donation row."): every donation row whose round has a stake row is folded into that stake row
 * - the amounts summed, the stake row's own time, round, entry and player kept. A donation with no stake row of its round
 * stays its own line, so nothing paid disappears. Drawing only: the stored ledger is not rewritten.
 */
export function ledgerHistory(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const stakeOf = new Map();
  for (const r of list) if (r && r.kind === 'stake' && r.round && !stakeOf.has(r.round)) stakeOf.set(r.round, { ...r });
  const out = [];
  for (const r of list) {
    if (r && r.kind === 'donation' && r.round && stakeOf.has(r.round)) {
      const s = stakeOf.get(r.round);
      s.msat = String(BigInt(s.msat || 0) + BigInt(r.msat || 0));
      continue;
    }
    out.push(r && r.kind === 'stake' && r.round && stakeOf.has(r.round) && !out.includes(stakeOf.get(r.round)) ? stakeOf.get(r.round) : r);
  }
  return out;
}
let ledgerSeq = 0;
const ledgerRowId = () => {
  const r = new Uint8Array(6);
  try { globalThis.crypto.getRandomValues(r); } catch { for (let i = 0; i < r.length; i++) r[i] = Math.floor(Math.random() * 256); }
  ledgerSeq = (ledgerSeq + 1) % 1296;
  return `${Date.now().toString(36)}-${ledgerSeq.toString(36).padStart(2, '0')}${toHex(r)}`;
};
/** One row, under its own key: `id` names it (a key of the row's content, written once by whoever writes it first), else a fresh one. Answers whether it was written. */
function ledgerAppend(storage, federationId, row, id = null) {
  if (!storage || !fedHexOf(federationId)) return false;
  // A STORE THAT CANNOT LIST ITS KEYS could not read a row of its own key back: the one list, as before
  if (typeof storage.key !== 'function') {
    try { const rows = ledgerRows(storage, federationId); rows.push({ atMs: Date.now(), ...row }); storage.setItem(ledgerKey(federationId), JSON.stringify(rows)); return true; } catch { return false; }
  }
  const key = `${ledgerKey(federationId)}.${id ? String(id).toLowerCase().replace(/[^0-9a-z_-]/g, '') : ledgerRowId()}`;
  try {
    if (id && ledgerIdHeld(storage, federationId, id)) return false;   // kanban #4452: a row rolled up into its month is held too
    storage.setItem(key, JSON.stringify([{ atMs: Date.now(), ...row }]));
    return true;
  } catch { return false; /* a tab that cannot write keeps no history; the money is not touched */ }
}
export const storageKeys = (storage) => {
  const out = [];
  try { for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k) out.push(k); } } catch { /* none */ }
  return out;
};
/**
 * THE HISTORY IS CAPPED (kanban #4452, ruling #4444 item 5): a federation's rows of their own keys past LEDGER_ROWS_CAP are rolled up, oldest
 * first, into one row per month (arena.ledger.<fed>.rollup-<YYYY-MM>, rows with no time into rollup-earlier) until LEDGER_ROWS_KEEP are left.
 * A roll-up keeps what the net needs and what a row's key kept: its signed total (netMsat - ledgerNetMsat sums it, so the balance check
 * and Rescan's 'returned' row read the same net), every row key it replaced (`ids`: an id-keyed row - dep-op-*, zap-*, out-*, read-* - is
 * written once by whoever comes first, and a key gone would let a later page write it again: a deposit counted twice) and each kind's
 * invoice hashes (`invoices`: the deposit and move rows are also deduped by them). The roll-up is written first and read back; only the rows
 * it names are removed, a few at a time (LEDGER_ROLLUP_CHUNK) so a full browser frees room as it goes; a row still there that a roll-up
 * names is read once (ledgerRowsKept). Runs on every tidyStorage pass and so in the storage-full handler.
 */
export const LEDGER_ROWS_CAP = 400;
export const LEDGER_ROWS_KEEP = 300;
const LEDGER_ROLLUP_CHUNK = 50;
const LEDGER_ROLLUP_KIND = 'rollup';
const LEDGER_ROLLUP_ID_RE = /^rollup-(?:\d{4}-\d{2}|earlier)$/;
const ledgerIdOf = (id) => String(id).toLowerCase().replace(/[^0-9a-z_-]/g, '');
const readLedgerRow = (storage, k) => { try { const l = JSON.parse(storage.getItem(k)); return Array.isArray(l) ? (l.length === 1 ? l[0] : null) : l; } catch { return null; } };
/** Does a row (or a month's roll-up) name this kind's invoice hash? */
export function ledgerRowNames(r, kind, invoiceHash) {
  if (!r || !invoiceHash) return false;
  if (r.kind === LEDGER_ROLLUP_KIND) return !!(r.invoices && Array.isArray(r.invoices[kind]) && r.invoices[kind].includes(invoiceHash));
  return r.kind === kind && r.invoiceHash === invoiceHash;
}
/** Is the row of this id held - its own key, or a month's roll-up that replaced it? */
function ledgerIdHeld(storage, federationId, id) {
  if (!storage || !fedHexOf(federationId) || id === null || id === undefined) return false;
  const base = ledgerKey(federationId), clean = ledgerIdOf(id);
  try { if (storage.getItem(`${base}.${clean}`) !== null) return true; } catch { return false; }
  if (typeof storage.key !== 'function') return false;
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(`${base}.rollup-`)) continue;
    const r = readLedgerRow(storage, k);
    if (r && r.kind === LEDGER_ROLLUP_KIND && Array.isArray(r.ids) && r.ids.includes(clean)) return true;
  }
  return false;
}
const ledgerMonthOf = (r) => { const t = r && r.atMs !== null && r.atMs !== undefined ? Number(r.atMs) : NaN; try { return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 7) : 'earlier'; } catch { return 'earlier'; } };
/** Rolls this federation's oldest rows into their months' totals (above). Answers { removed, bytes, rolled }. */
export function compactLedger(storage, federationId, { cap = LEDGER_ROWS_CAP, keep = LEDGER_ROWS_KEEP } = {}) {
  const out = { removed: 0, bytes: 0, rolled: 0 };
  if (!storage || typeof storage.key !== 'function' || !fedHexOf(federationId)) return out;
  const base = ledgerKey(federationId);
  const rows = [], rolled = new Set();
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(`${base}.`) || !LEDGER_ROW_RE.test(k)) continue;
    const r = readLedgerRow(storage, k);
    if (!r) continue;   // unreadable, or a list of several: left as it is
    if (r.kind === LEDGER_ROLLUP_KIND) { if (Array.isArray(r.ids)) for (const id of r.ids) rolled.add(String(id)); continue; }
    rows.push({ k, id: k.slice(base.length + 1), r });
  }
  const drop = (k) => { try { out.bytes += (k.length + String(storage.getItem(k) || '').length) * 2; storage.removeItem(k); out.removed++; } catch { /* the next pass */ } };
  // a row its roll-up already names (a pass that stopped between the two): removed, it is counted there
  for (let i = rows.length - 1; i >= 0; i--) if (rolled.has(rows[i].id)) { drop(rows[i].k); rows.splice(i, 1); }
  if (rows.length <= cap) return out;
  rows.sort((a, b) => (Number(a.r.atMs) || 0) - (Number(b.r.atMs) || 0) || (a.k < b.k ? -1 : a.k > b.k ? 1 : 0));
  const take = rows.slice(0, rows.length - Math.min(keep, cap));
  const byMonth = new Map();
  for (const x of take) { const m = ledgerMonthOf(x.r); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(x); }
  for (const [month, xs] of byMonth) {
    const key = `${base}.rollup-${month}`;
    for (let i = 0; i < xs.length; i += LEDGER_ROLLUP_CHUNK) {
      const chunk = xs.slice(i, i + LEDGER_ROLLUP_CHUNK);
      const was = readLedgerRow(storage, key);
      const up = was && was.kind === LEDGER_ROLLUP_KIND ? { ...was, ids: [...(was.ids || [])], invoices: { ...(was.invoices || {}) } }
        : { atMs: null, kind: LEDGER_ROLLUP_KIND, month, rows: 0, netMsat: '0', ids: [], invoices: {} };
      let net = 0n; try { net = BigInt(up.netMsat || 0); } catch { net = 0n; }
      const has = new Set(up.ids);
      for (const x of chunk) {
        if (has.has(x.id)) continue;
        try { net += ledgerRowNetMsat(x.r); } catch { /* a row with no amount */ }
        up.ids.push(x.id); has.add(x.id);
        up.rows = (Number(up.rows) || 0) + 1;
        if (x.r.invoiceHash) { const l = Array.isArray(up.invoices[x.r.kind]) ? [...up.invoices[x.r.kind]] : []; if (!l.includes(x.r.invoiceHash)) l.push(x.r.invoiceHash); up.invoices[x.r.kind] = l; }
        const t = Number(x.r.atMs);
        if (x.r.atMs !== null && x.r.atMs !== undefined && Number.isFinite(t) && !(Number(up.atMs) >= t)) up.atMs = t;
      }
      up.netMsat = String(net);
      up.msat = String(net < 0n ? -net : net);
      up.plus = net >= 0n;
      try { storage.setItem(key, JSON.stringify([up])); } catch { break; }   // no room even for the roll-up: the rows stay, the next pass
      const back = readLedgerRow(storage, key);
      const named = new Set(back && Array.isArray(back.ids) ? back.ids : []);
      for (const x of chunk) if (named.has(x.id)) { drop(x.k); out.rolled++; }
    }
  }
  return out;
}
const lockTotalMsat = (j) => BigInt(j.fields && j.fields.amountMsat ? j.fields.amountMsat : 0)
  + BigInt(j.feeLock && j.feeLock.fields && j.feeLock.fields.amountMsat ? j.feeLock.fields.amountMsat : 0);
/**
 * THE STAKES THIS TAB KEPT BEFORE THE HISTORY EXISTED, READ ONCE (per federation): every arena.lock.saved.<round>.<player>
 * without a stake row becomes one, its time unknown (null). A saved lock that names its federation is read only into that
 * federation; a legacy saved lock without one is skipped when any federation's ledger already holds a stake row for that
 * round and player (kanban #3717).
 */
export function ledgerReadSavedStakes(storage, federationId) {
  const fed = fedHexOf(federationId);
  if (!storage || !fed) return 0;
  const flag = `${LEDGER_READ_PREFIX}${fed}`;
  try { if (storage.getItem(flag)) return 0; } catch { return 0; }
  const ownSeen = new Set();
  const ownRounds = new Set();
  const anySeen = new Set();
  const anyRounds = new Set();
  const note = (r, isOwn) => {
    if (!(r && r.kind === 'stake' && r.round)) return;
    const rr = String(r.round).toLowerCase();
    if (r.player) {
      const tag = `${rr}.${String(r.player).toLowerCase()}`;
      anySeen.add(tag);
      if (isOwn) ownSeen.add(tag);
    } else {
      anyRounds.add(rr);
      if (isOwn) ownRounds.add(rr);
    }
  };
  for (const r of ledgerRows(storage, federationId)) note(r, true);
  const base = ledgerKey(federationId);
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(LEDGER_PREFIX) || k.startsWith(LEDGER_READ_PREFIX)) continue;
    const kFed = ledgerFedOfKey(k);
    const isOwn = kFed === fed || k === base || k.startsWith(`${base}.`);
    let l; try { l = JSON.parse(storage.getItem(k)); } catch { continue; }
    for (const r of Array.isArray(l) ? l : [l]) note(r, isOwn);
  }
  let added = 0;
  for (const k of storageKeys(storage)) {
    const m = /^arena\.lock\.saved\.([0-9a-f]{64})\.([0-9a-f]{16})$/.exec(k);
    if (!m) continue;
    let j; try { j = JSON.parse(storage.getItem(k)); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    const lockFed = j.federationId ? fedHexOf(j.federationId) : '';
    const tag = `${m[1]}.${m[2]}`;
    if (lockFed) {
      if (lockFed !== fed) continue;
      if (ownSeen.has(tag) || ownRounds.has(m[1])) continue;
    } else {
      if (anySeen.has(tag) || anyRounds.has(m[1])) continue;
    }
    // EACH ITS OWN ROW (kanban #1179), keyed by its round and player: two tabs reading at once write one
    if (ledgerAppend(storage, federationId, { atMs: null, kind: 'stake', round: m[1], player: m[2], entry: j.committedTo || null, msat: String(lockTotalMsat(j)), read: true }, `read-${m[1]}-${m[2]}`)) {
      ownSeen.add(tag);
      anySeen.add(tag);
      added++;
    }
  }
  try { storage.setItem(flag, String(Date.now())); } catch { return 0; }
  return added;
}

const savedLockKey = (roundId, playerPubkey) => `arena.lock.saved.${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`;
const lockIntentKey = (roundId, playerPubkey) => `arena.lock.intent.${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`;

/**
 * ONE STAKE LOCK, ONE RECORD, ONE TRANSITION FUNCTION (kanban #1162, the 2026-11-06 state-machine audit). The lock was made first and kept
 * after, with a raw write: a full browser (QuotaExceededError, #616) or a tab closed between the two left a lock no record names, the join
 * refused, and the next PLAY locked the same round again; a lock the guardians refused was kept anyway and reused on every reload; and the
 * entry it was named in lived only in memory, so a reload reused it under a new entry the seats that took the first refuse.
 *   none --(the intent written, room taken: nothing spent before it)--> intent --(lockSubmit answered)--> submitted
 *   submitted --(the guardians accept it, or a reload reads it stored: lockStatus)--> accepted --(needed seats took it)--> committed
 *   submitted --(the guardians' final refusal of that transaction, never a "not stored")--> refused --(a new PLAY)--> intent
 *   intent --(a lock client that answers only once accepted)--> accepted;  intent --(a new PLAY over one that failed)--> intent
 * Only an accepted or committed lock is reused; a submitted one is read first (keptLockUse 'check', reconcileKeptLock). The entry a lock is
 * named in is written before that entry goes out (bindLockEntry), once; committed is final.
 */
export const LOCK_RECORD_STATES = Object.freeze({ NONE: 'none', INTENT: 'intent', SUBMITTED: 'submitted', ACCEPTED: 'accepted', REFUSED: 'refused', COMMITTED: 'committed' });
const LOCK_RECORD_EDGES = Object.freeze({ none: ['intent'], intent: ['intent', 'submitted', 'accepted'], submitted: ['accepted', 'refused', 'committed'],
  accepted: ['committed'], refused: ['intent'], committed: [] });
/** THE ONE TRANSITION: a record's state `from` to `to`. Throws for a step a lock does not take. */
export function lockRecordStep(from, to) {
  const f = from || 'none';
  if (!(LOCK_RECORD_EDGES[f] || []).includes(to)) throw new Error(`a stake lock goes ${f} -> ${(LOCK_RECORD_EDGES[f] || []).join(' | ') || 'nothing (final)'}, not -> ${to}`);
  return to;
}
/** A kept record's state. A record kept before #1162 names none: committed when it names its entry, else submitted - read before it is reused. */
// and 'refused' written from "not stored" reads alone (kanban #7789, pages before it) is no refusal: submitted, its outcome open
const lockStateOf = (j) => (j && j.state === 'refused' && j.readFrom === 'lockStatus' ? 'submitted'
  : j && j.state && j.state !== 'none' && LOCK_RECORD_EDGES[j.state] ? j.state : j && j.committedTo ? 'committed' : 'submitted');
const readJson = (storage, key) => { try { const raw = storage.getItem(key); return raw ? JSON.parse(raw) : null; } catch { return null; } };
/** The intent itself, also one a closed tab left beside a refused record, which `lockRecordOf` answers first (kanban #1946). */
export const lockIntentOf = (storage, { roundId, playerPubkey }) => (storage ? readJson(storage, lockIntentKey(roundId, playerPubkey)) : null);
/** WHERE A ROUND'S LOCK STANDS FOR THIS PLAYER: the kept record (its state), else the intent, else none. */
export function lockRecordOf(storage, { roundId, playerPubkey }) {
  const saved = storage ? readJson(storage, savedLockKey(roundId, playerPubkey)) : null;
  if (saved) return { state: lockStateOf(saved), record: saved, key: savedLockKey(roundId, playerPubkey) };
  const intent = storage ? readJson(storage, lockIntentKey(roundId, playerPubkey)) : null;
  if (intent) return { state: 'intent', record: intent, key: lockIntentKey(roundId, playerPubkey) };
  return { state: 'none', record: null, key: null };
}
/**
 * EVERY LOCK THIS BROWSER KEEPS FOR A ROUND, whatever its order number (kanban #7814): each { key, player16, state, record }. Not one given back or booked back as refused, and
 * not an intent that failed or was never handed to the lock client, nor what the guardians refused for good: nothing is locked by these. An intent of an older page does not
 * say whether it was handed on, so it counts; so does its "failed" over one it did hand on (oldFailed). An 'orphan' was kept aside for a newer lock: the guardians may hold it (#1584).
 */
export function keptLocks(storage, roundIdHex) {
  const round = String(roundIdHex).toLowerCase(), keys = storageKeys(storage), out = [];
  for (const k of keys) {
    const m = /^arena\.lock\.(saved|intent|orphan)\.([0-9a-f]{64})\.([0-9a-f]{16})(?=\.|$)/.exec(k);
    if (!m || m[2] !== round) continue;
    const record = readJson(storage, k), intent = m[1] === 'intent';
    if (!record || (record.failed && !(intent && oldFailed(record))) || record.gone || (intent && Number(record.v) >= 4 && !record.submitting && !record.txid) || (record.state === 'refused' && record.readFrom !== 'lockStatus')) continue;
    const tx = String((record.outpoint && record.outpoint.txid) || record.txid || '').toLowerCase();
    if (m[1] === 'orphan' && !tx && record.submitting) continue;   // an older page's: its wallet said that nothing was handed on
    // given back: noted under the refund key, which is 02 and the player's (noteKeyOf)
    if (keys.some((x) => x.startsWith(`${STAKE_NOTE}${round}.02${m[3].slice(0, 14)}`)) || (tx && keys.some((x) => x.endsWith(`.refused-${tx}`)))) continue;
    out.push({ key: k, player16: m[3], state: m[1] === 'saved' ? lockStateOf(record) : m[1], record });
  }
  return out;
}
/**
 * One step on a lock's record that no other tab is in; every write to a record is one, and it looks at the record again inside (kanban #7814). It waits its turn: a tab that is
 * locking for this round, whatever the order number, has the same name (keptLockStake). `wait` false: not done while another is in.
 */
export function onLockRecord({ roundId }, step, { wait = true } = {}) {
  const locks = typeof navigator !== 'undefined' && navigator ? navigator.locks : null;
  return locks && typeof locks.request === 'function' ? locks.request(lockName(roundId), { ifAvailable: !wait }, async (held) => (held ? step() : undefined)) : Promise.resolve().then(step);
}
const lockName = (roundId) => `arena.lock.${toHex(roundId)}`;
/** What stays of an order's press once nothing is entered with it any more: its key and when that goes. */
export const orderKeyLeft = ({ press, orderKey }) => ({ press: undefined, orderKey: orderKey || (press && press.own && press.own.limitPrice && press.key ? { key: press.key, untilMs: press.untilMs } : undefined) });
/** The press of a lock's record, written again by `change` (null: taken away, with its key and salt), inside onLockRecord. Answers whether a record had one. */
export function changeKeptPress(storage, roundIdHex, change) {
  let any = false;
  for (const { key, player16, record, state } of keptLocks(storage, roundIdHex)) {
    if (!record.press) continue;
    const press = change(record.press, { player16, state, entry: record.entry || null });
    if (press === record.press) continue;
    any = true;
    try { storage.setItem(key, JSON.stringify({ ...record, press })); } catch { /* as it was */ }
  }
  return any;
}

// the state written: compare-and-set on what is kept now, never on what a caller read earlier
function stepLockRecord(storage, who, to, patch = {}) {
  const now = lockRecordOf(storage, who);
  lockRecordStep(now.state, to);
  const next = { ...(now.record || {}), ...patch, state: to, stateMs: Date.now(), ...(to === 'refused' ? { press: undefined } : {}) };   // nothing is entered on it: no key or salt lies there
  putRoomy(storage, savedLockKey(who.roundId, who.playerPubkey), JSON.stringify(next));
  return next;
}

/**
 * DID AN UNANSWERED STAKE LOCK GO OUT (kanban #7782)? Asked of the PLAYER's own wallet (never a round's), under the round's navigator lock.
 * The lock client's `lockKeptUnder(tag)` speaks for the store it runs on only: a store emptied, recovered or fresh since answers "null" for a
 * lock that did go out, and so does a new lock client for one an older client sent (it kept no tag). So the intent keeps, from the moment of the
 * submission, `log`: one operation the wallet's store held then (its row's key; Fedimint removes no operation, a recovery brings none back), and
 * only when the submitting client keeps tags. Answers:
 *   { txid, operation, outputs, claimPk }  it went out;
 *   null                                   it never did: that operation is still in the store, the tag's is not, and the wallet says "null" too;
 *   undefined                              nobody can say - no second lock, and the record stays.
 * "null" IS PROOF ONLY WHILE THE TAB THAT SUBMITTED LIVES: the operation is written to localStorage before the transaction goes out, but a browser
 * writes localStorage to the disk seconds later (#3665), so one killed in between has the intent and not the operation. A later load takes it as no answer.
 */
const LOG_ROW = /^2c[0-9a-f]{64}$/;   // Fedimint's operation log: 2c <operation id>
export const lockLogRow = (tag) => `2c${toHex(sha256(new TextEncoder().encode(`blwp-lock-submit:${tag}`)))}`;   // lib.rs lock_operation_of
const storeKeysOf = (storage, federationId, seed) => JSON.parse(walletStoreFor(storage, federationId, walletSecretFor(seed, federationId)).entries()).map(([k]) => String(k).toLowerCase());
export const logRowsOf = (storage, federationId, seed) => new Set(storeKeysOf(storage, federationId, seed).filter((k) => LOG_ROW.test(k)));
/** When a row of the log's time order was written, in ms; NaN when it does not read. Its key: 2d <seconds> <nanoseconds> <operation id>,
 *  each number one byte below fd, else fd, fe or ff and 2, 4 or 8 bytes, big-endian (fedimint-client oplog.rs, ChronologicalOperationLogKey). */
function loggedMs(key) {
  let at = 2;
  const take = (n) => { const h = key.slice(at, at + n); at += n; return h.length === n ? parseInt(h, 16) : NaN; };
  const number = () => { const head = take(2); return head < 0xfd ? head : take(4 << (head - 0xfd)); };
  const secs = number(), nanos = number();
  return key.length === at + 64 ? secs * 1000 + nanos / 1e6 : NaN;
}
/** Is the intent's witness in the store, and was its operation written before the intent? A read-back can write an operation again under its old id
 *  (a deposit's id comes from its contract): that row proves nothing about the time in between. No proof while a time does not fit (an intent later than
 *  now, a row later than now + 20 s or one that does not read): the wallet's list starts at now + 30 s and goes back, so it leaves out what was written
 *  by a clock that ran fast. */
function witnessHolds(storage, federationId, seed, intent) {
  const row = String((intent && intent.log) || '');
  const now = Date.now();
  if (!LOG_ROW.test(row) || Number(intent.atMs) > now) return false;
  try {
    const keys = storeKeysOf(storage, federationId, seed), rows = keys.filter((k) => k.startsWith('2d'));
    const times = rows.filter((k) => k.endsWith(row.slice(2))).map(loggedMs);
    return keys.includes(row) && times.length > 0 && times.every((t) => t < Number(intent.atMs)) && rows.every((k) => loggedMs(k) <= now + 20000);
  } catch { return false; }
}
const keepsLockTags = (wallet) => !!wallet && typeof wallet.lockKeptUnder === 'function';
/** The operation an intent names as its store's witness, or '' when there is none (a fresh or recovered store) or the client keeps no tags. */
function logWitness(storage, federationId, seed, wallet) {
  try { return keepsLockTags(wallet) ? [...logRowsOf(storage, federationId, seed)].sort()[0] || '' : ''; } catch { return ''; }
}
const hasLocks = () => typeof navigator !== 'undefined' && !!navigator && !!navigator.locks && typeof navigator.locks.request === 'function';
/** `before`: the store's operations as the tab that submitted read them the moment its submission threw. That tab is alive, so "null" is proof without a witness too. */
async function lockWentOut(storage, { wallet, federationId, seed, intent, before = null }) {
  const tag = intent && intent.submitTag;
  if (!tag || !keepsLockTags(wallet)) return undefined;
  let said;
  try { said = JSON.parse(await wallet.lockKeptUnder(tag)); } catch { return undefined; }
  if (said) return foundLock(said);
  const witness = LOG_ROW.test(String(intent.log || '')) ? intent.log : '';
  if (said !== null || (!witness && !before)) return undefined;
  try {
    const rows = logRowsOf(storage, federationId, seed);   // read after the wallet's answer: opening it may have emptied the store
    const all = before ? [before, rows] : [rows];
    if (before && [...before].some((k) => !rows.has(k))) return undefined;   // emptied while it was asked
    return all.every((x) => (!witness || x.has(witness)) && !x.has(lockLogRow(tag))) ? null : undefined;
  } catch { return undefined; }
}
/** What an Arena lock's output keeps beside a stock one's: the contract id the lock client built it under, and its fallback height. */
const arenaOutputOf = (o) => ({ contractId: String(o.computed_contract_id || '').toLowerCase(), fallbackAfter: Number(o.computed_fallback_after) });
/** Does the wallet's list by refund key name no transaction of the round that its records do not? A lock to named seats never went out only when it says so too (kanban #7986). */
async function noneListed(storage, { wallet, tag, refundPk }) {
  try {
    const list = JSON.parse(await wallet.locksByRefundKey(refundPk)), known = txidsOf(recordsOf(storage, tag));
    return Array.isArray(list) && list.every((x) => known.has(String(x && x.txid).toLowerCase()));
  } catch { return false; }
}
/** The lock client's answer as an intent names its lock (onSubmitted's shape), or undefined when it does not read. */
function foundLock(said) {
  if (!/^[0-9a-f]{64}$/i.test(String((said && said.txid) || ''))) return undefined;
  const outs = (Array.isArray(said.outputs) ? said.outputs : []).filter((o) => o && (o.role === 'stake' || o.role === 'fee'));
  const claimPk = String(said.claim_pk || (outs[0] && outs[0].claim_pk) || '').toLowerCase();
  const arena = said.arena === true;
  return { txid: String(said.txid).toLowerCase(), operation: String(said.operation || ''), submitted: lockSubmissionOf(said), claimPk: /^0[23][0-9a-f]{64}$/.test(claimPk) ? claimPk : null,
    ...(arena && Array.isArray(said.claim_keys) && said.claim_keys.length && said.threshold ? { arena: { claimKeys: said.claim_keys, threshold: said.threshold } } : {}),
    outputs: outs.map((o) => ({ role: o.role, outIdx: Number(o.out_idx), amountMsat: String(o.amount_msat), expiration: Number(o.computed_expiration), ...(arena ? arenaOutputOf(o) : {}) })) };
}

/**
 * WHAT THE PLAYER'S OWN WALLET NAMES FOR THE STAKES THIS BROWSER CANNOT (kanban #7782): an intent (or its copy kept aside) with no transaction, or with one but
 * without its outputs, takes them from the wallet of that phrase and federation: by its tag, else by the round's refund key (a stake an older client sent).
 * Nothing is spent. Answers { open: how many there were, asked: the wallet answered for all of them }.
 */
const recordsOf = (storage, tag) => {
  const mine = [];
  for (const k of storageKeys(storage)) if (k === `arena.lock.intent.${tag}` || k === `arena.lock.saved.${tag}` || k.startsWith(`arena.lock.orphan.${tag}.`)) { const r = readJson(storage, k); if (r) mine.push([k, r]); }
  return mine;
};
/** Is what a record's refund is built from all there: an Arena lock's claim keys and contract ids, a stock lock's claim key? */
const wholeRecord = (r) => !!(Array.isArray(r.outputs) && r.outputs.length
  && (r.arena || (r.submitted && r.submitted.arena === true) ? r.arena && r.arena.claimKeys && r.outputs.every((o) => o.contractId) : r.claimPk));
const txidsOf = (records) => new Set(records.flatMap(([, r]) => [r.txid, r.outpoint && r.outpoint.txid, ...(r.refused || []).map((x) => x && x.txid)]).filter(Boolean).map((t) => String(t).toLowerCase()));
/** The ones a record of the round is done with: it is gone, the guardians refused it for good, or it notes their refusal. */
const overTxids = (records) => txidsOf(records.map(([k, r]) => [k, r.gone || lockStateOf(r) === 'refused' ? r : { refused: r.refused }]));
/** A find no record of the round names, kept as its own copy (never over a key): the wallet's tries share one operation, and any of them may be the one held. Throws with no room. */
function keepFind(storage, tag, r, f) {
  const key = `arena.lock.orphan.${tag}.${f.txid.slice(0, 16)}`;
  if (storage.getItem(key) !== null) return;
  putRoomy(storage, key, JSON.stringify({ body: r.body, refundPk: r.refundPk, arena: f.arena || r.arena, submitTag: r.submitTag, atMs: r.atMs, v: r.v, state: r.state, txid: f.txid, outputs: f.outputs, claimPk: f.claimPk }));
}
export async function nameByWallet(storage, { roundId, playerPubkey, federationId, seed, wallet, tag = `${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`, refundPk = null, marks = true, roundRead = true }) {
  const mine = recordsOf(storage, tag);
  const open = mine.filter(([, r]) => r.state === 'intent' && lockLooked(r) && !(r.txid && wholeRecord(r))).sort((a, b) => Number(b[1].atMs || 0) - Number(a[1].atMs || 0));
  if (!open.length || !wallet) return { open: open.length, asked: false };
  const write = (k, r, found) => onLockRecord({ roundId }, () => {
    const j = readJson(storage, k);   // the wallet was asked meanwhile: another try's intent is left as it is
    // a find by refund key carries no submission: an Arena one the record has stays, it says whose lock this is
    const own = !found.submitted && j && j.submitted && j.submitted.arena === true ? { submitted: j.submitted } : {};
    if (!sameTry(j, r) || (j.txid || null) !== (r.txid || null) || (j.failed && !oldFailed(j)) || j.gone) return;
    const { failed, ...was } = j;   // an old "failed" over a transaction the wallet names was wrong
    putRoomy(storage, k, JSON.stringify({ ...was, ...found, ...own, foundMs: Date.now(), closed: 0, room: '' }));
  });
  // for an old "failed" only a transaction no record of the round has counts
  const takes = (r, found) => !(oldFailed(r) && known.has(found.txid));
  const known = txidsOf(mine), rest = [], names = [];
  for (const [k, r] of open) {
    const found = r.txid ? null : await lockWentOut(storage, { wallet, federationId, seed, intent: r });
    if (found && takes(r, found)) { known.add(found.txid); names.push([k, r, found]); } else rest.push([k, r]);
  }
  const lists = typeof wallet.locksByRefundKey === 'function';
  let listed = null;   // every transaction the wallet's list names, when it answered with a list
  if (lists) {   // asked even when the tag named one: it names the last try's transaction only
    let list; try { list = JSON.parse(await wallet.locksByRefundKey(refundPk || toHex(refundKeyOf(playerPubkey)))); } catch { return { open: open.length, asked: false }; }
    if (Array.isArray(list)) listed = list.map((x) => String(x && x.txid).toLowerCase());
    const named = (Array.isArray(list) ? list : []).map(foundLock).filter((f) => f && (f.claimPk || f.submitted.arena === true) && f.outputs.some((o) => o.role === 'stake'))
      // an Arena entry is a whole submission (operation, txid, outputs), all arenaLockAccepted reads: its refusal is heard by it
      .map((f) => ({ ...f, submitted: f.submitted.arena === true ? f.submitted : null }));
    const free = named.filter((f) => !known.has(f.txid));
    for (const [k, r] of rest) {
      const found = r.txid ? named.find((f) => f.txid === String(r.txid).toLowerCase()) : free.shift();
      if (found && takes(r, found)) names.push([k, r, found]);
    }
    const [, base] = open.find(([k]) => k === `arena.lock.intent.${tag}`) || open[0];
    // the copies first: with no room for one the intent stays unnamed, and the next look asks again
    try { for (const f of free) keepFind(storage, tag, base, f); } catch { return { open: open.length, asked: false }; }
  }
  for (const [k, r, found] of names) await write(k, r, found);
  const main = readJson(storage, `arena.lock.intent.${tag}`);
  if (marks && listed && main && listsKind(wallet, main)) {
    await onLockRecord({ roundId }, () => {
      markLooked(storage, { tag, federationId, seed, listed });
      markAsked(storage, { tag, federationId, seed, roundRead });
    });
  }
  return { open: open.length, asked: lists || !rest.length };
}

export const STAKE_CHECKED = 'your earlier stake for this round is still being checked: no second stake is sent and nothing is paid now. Try again in a moment';
/** How every refusal of a stake that is out already begins. */
export const STAKE_OUT = 'your stake for this round already went out';
const STAKE_IS_OUT = STAKE_OUT + ': no second stake is sent, and it comes back by itself if the round does not take it';
/** Of a hand-over nobody can name: the stake may be out, so nothing is said of what was paid; and a round of many orders takes another one after STAKE_FIND_MS, so it says "now". */
export const STAKE_UNFINISHED = 'This page got no answer about an earlier payment for this round, so it cannot tell whether your stake went out. To be safe, it pays nothing more for this round now. Other rounds are not affected by this.';
const LOCK_ANSWER_MS = 10000;
/**
 * THE GUARDIANS' OWN WORD ON ONE LOCK TRANSACTION: 'held', 'refused' (final) or 'open' (no answer, an error, nobody to ask). Never throws; it may
 * come late. The wallet's own state machine sends a transaction that has no answer yet again each time the wallet is opened, the same one.
 */
async function guardiansWord(wallet, sub) {
  const ask = sub && sub.arena === true ? wallet.arenaLockAccepted : wallet && wallet.lockAccepted;
  if (!sub || !sub.operation || typeof ask !== 'function') return 'open';
  try { await ask.call(wallet, JSON.stringify(sub)); return 'held'; } catch (e) { return lockRefusedByFederation(e) ? 'refused' : 'open'; }
}
/** Was this intent's lock handed on, with its outcome open? One that failed before it went out, or that the guardians refused for good, is not. */
export const lockInDoubt = (r) => !!r && !r.failed && !r.gone && !!(r.txid || r.submitting || !(Number(r.v) >= 4));   // an older page did not mark every hand-over
/** A "failed" without the mark of the rule (kanban #7986): the page before wrote it also over a call that broke off after the stake was out.
 *  The wallet's own refusal for too little money (isShort) came before any transaction: that one is believed as it is. */
const oldFailed = (r) => !!r && !!r.failed && !r.gone && !!r.submitting && r.failedRule !== 2 && !isShort(r.failed);
/** Is the wallet asked about this intent outside a press: one in doubt, and an old "failed". */
const lockLooked = (r) => lockInDoubt(r) || oldFailed(r);
/** Does this wallet list this kind of lock? Named seats (the intent's `arena`, or its submission) only where it keeps their tags, as askOldFailed asks. */
const listsKind = (wallet, r) => typeof wallet.locksByRefundKey === 'function' && (!(r.arena || (r.submitted && r.submitted.arena === true)) || typeof wallet.arenaLockKeptUnder === 'function');
/** An old "failed" the wallet's list was answered about, with nothing left to take up, from a store that still holds its witness: the whole read need not wait for it. */
function markLooked(storage, { tag, federationId, seed, listed }) {
  const known = overTxids(recordsOf(storage, tag)), iKey = `arena.lock.intent.${tag}`, j = readJson(storage, iKey);
  if (!oldFailed(j) || j.lookedMs || !listed.every((t) => known.has(t)) || !witnessHolds(storage, federationId, seed, j)) return;
  try { storage.setItem(iKey, JSON.stringify({ ...j, lookedMs: Date.now() })); } catch { /* the read waits the 2 days */ }
}
/** An old "failed" the wallet was asked about, its list answered and nothing taken up: past the 2 days the whole read need not wait for another look. Only the
 *  store that may name its stake counts: the one with its witness row; without a witness that of the intent's federation, or, where it names none, of a round that could be read. */
function markAsked(storage, { tag, federationId, seed, roundRead }) {
  const iKey = `arena.lock.intent.${tag}`, j = readJson(storage, iKey);
  if (!oldFailed(j) || j.askedMs) return;
  if (LOG_ROW.test(String(j.log || ''))) {
    try { if (!storeKeysOf(storage, federationId, seed).includes(j.log)) return; } catch { return; }
  } else if (j.federationId ? String(j.federationId).toLowerCase() !== toHex(federationId) : !roundRead) return;
  try { storage.setItem(iKey, JSON.stringify({ ...j, askedMs: Date.now() })); } catch { /* asked again at the next look */ }
}
/**
 * ASKED BEFORE A NEW STAKE OVER SUCH A "failed": the wallet's list by refund key. That list speaks for the wallet's log only, and a read-back empties
 * it: a list that names no transaction but those the round's records are done with (gone, or refused) is proof only while the intent's witness (a row of that log) is still in the store,
 * read after the answer. The wallet's tag is asked too (the list leaves out what it cannot page to), and what it finds counts as a find of the list;
 * without its answer nothing is proof. Then the word stands, marked, and null is answered. Otherwise the intent is in doubt again and is answered: a stake the list
 * names is taken up, and one nobody can name closes the round (unnamedStake). No answer, no list, or a lock to named seats on a wallet that keeps none
 * of their tags: nothing is paid, and the next press asks again.
 */
async function askOldFailed(storage, { who, iKey, intent, wallet, round, seed }) {
  const refundPk = intent.refundPk || toHex(refundKeyOf(who.playerPubkey));
  let list = null, went, timer = null;
  const ask = async () => [JSON.parse(await wallet.locksByRefundKey(refundPk)), await lockWentOut(storage, { wallet, federationId: round.federationId, seed, intent })];
  try {
    if (typeof wallet.locksByRefundKey === 'function' && (!namedClaims(round) || typeof wallet.arenaLockKeptUnder === 'function'))
      [list, went] = await Promise.race([ask(), new Promise((go) => { timer = setTimeout(() => go([null]), LOCK_ANSWER_MS); })]);
  } catch { /* not answered */ } finally { clearTimeout(timer); }
  // asked outside the round's lock, written inside it (kanban #7814)
  return onLockRecord(who, () => {
    const j = readJson(storage, iKey);
    if (!Array.isArray(list) || !sameTry(j, intent)) throw new Error(STAKE_CHECKED);
    if (!oldFailed(j)) return lockInDoubt(j) ? j : null;   // another tab asked meanwhile
    const known = overTxids(recordsOf(storage, iKey.slice('arena.lock.intent.'.length)));   // one only named, not over, may be held
    let proof = false;
    // the witness after the answer: opening the wallet may have emptied the store
    if (list.every((x) => known.has(String(x && x.txid).toLowerCase())) && !(went && !known.has(went.txid))) proof = witnessHolds(storage, round.federationId, seed, j);
    if (proof && went === undefined) throw new Error(STAKE_CHECKED);   // the tag did not say
    if (proof) {
      try { storage.setItem(iKey, JSON.stringify({ ...j, failedRule: 2, room: '' })); } catch { /* asked again the next time */ }
      return null;
    }
    const { failed, ...open } = { ...j, refundPk, room: '' };
    try { storage.setItem(iKey, JSON.stringify(open)); } catch { throw new Error(STAKE_CHECKED); }
    return open;
  });
}
/**
 * WHERE AN EARLIER TRY'S LOCK STANDS (kanban #7782), asked before any new stake: first its transaction (the intent's, or the wallet's by its tag),
 * then the federation. { state: 'held' | 'refused', intent, submitted }; throws "still being checked" for anything else - never a second stake then.
 */
async function askTheFederation(storage, ask) {
  // 30 s in all: an ask that never answers ends in "still being checked", and the round's navigator lock is free again
  let timer = null;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(STAKE_CHECKED)), KEPT_LOCK_WAIT_MS); });
  try {
    return await Promise.race([earlierStakeAt(storage, ask), late]);
  } finally { clearTimeout(timer); }
}
/** Is the stored intent still that try's? What is answered late never writes over a newer one. */
const sameTry = (j, r) => !!j && j.submitTag === r.submitTag && j.atMs === r.atMs;
async function earlierStakeAt(storage, { who, iKey, intent, wallet, federationId, seed }) {
  let r = intent, sub = r.submitted || null;
  if (!r.txid) {
    const found = await lockWentOut(storage, { wallet, federationId, seed, intent: r });
    if (!found) return unnamedStake(storage, { who, iKey, intent, wallet, federationId, seed });
    r = { ...r, ...found, foundMs: Date.now() }; sub = found.submitted;
    await onLockRecord(who, () => {
      const j = readJson(storage, iKey);
      if (sameTry(j, intent) && !j.txid && !j.failed && !j.gone) try { storage.setItem(iKey, JSON.stringify({ ...j, ...found, foundMs: r.foundMs, room: '' })); } catch { /* asked again the next time */ }
    });
  } else if (!sub && r.submitTag && keepsLockTags(wallet)) {
    try { const said = JSON.parse(await wallet.lockKeptUnder(r.submitTag)); if (said && String(said.txid).toLowerCase() === String(r.txid).toLowerCase()) sub = lockSubmissionOf(said); } catch { /* the federation is asked all the same */ }
  }
  const arena = !!r.arena || (!!sub && sub.arena === true);   // a find by refund key has no submission
  const at = (r.outputs || []).find((o) => o && o.role === 'stake'), outIdx = at ? Number(at.outIdx) : 0;
  let st;
  try { st = JSON.parse(await (arena ? wallet.arenaLockStatus(String(r.txid), outIdx) : wallet.lockStatus(String(r.txid), outIdx))); } catch { throw new Error(STAKE_CHECKED); }
  if (st && st.stored) return { state: 'held', intent: r, submitted: sub };
  // not stored is not refused (#1584): only the guardians' own final answer is
  let timer = null;
  const asked = (async () => guardiansWord(wallet, sub || (arena ? null : await listedSubmission(storage, { iKey, r, wallet }))))();
  const said = await Promise.race([asked, new Promise((go) => { timer = setTimeout(() => go('open'), LOCK_ANSWER_MS); })]);
  clearTimeout(timer);
  if (said !== 'held') await onlyRefusedBesides(storage, { iKey, intent, r, wallet });
  if (said !== 'open') return { state: said, intent: r, submitted: sub };
  throw new Error(STAKE_CHECKED);
}
/**
 * A STOCK ENTRY OF THE WALLET'S LIST IS NO SUBMISSION YET (kanban #7959): lockAccepted wants block_count_at_lock and expiry_delta, which the list
 * does not name. The one this browser kept is asked, else the entry with 0 for both, as paySubmit hands them: they are only handed back, never checked.
 */
const stockSubmission = (storage, iKey, f) => recordsOf(storage, iKey.slice('arena.lock.intent.'.length)).map(([, x]) => x.submitted)
  .find((x) => !!x && String(x.txid).toLowerCase() === f.txid) || { ...f.submitted, block_count_at_lock: 0, expiry_delta: 0 };
/** The submission of a stock try known only by its refund key, from the wallet's list; null when the list does not name it. Never throws. */
async function listedSubmission(storage, { iKey, r, wallet }) {
  try {
    const f = JSON.parse(await wallet.locksByRefundKey(r.refundPk)).map(foundLock).find((x) => x && x.txid === String(r.txid).toLowerCase());
    return f && f.submitted.arena !== true ? stockSubmission(storage, iKey, f) : null;
  } catch { return null; }
}
/**
 * NOT STORED IS NOT THE END (kanban #7959): the wallet's tries share their notes, so one is refused because another was taken. Every other transaction under
 * this round's refund key: held, it is kept as a copy and no stake is sent again; one without a final answer, still being checked. Returns only when all are refused.
 */
async function onlyRefusedBesides(storage, { iKey, intent, r, wallet }) {
  if (typeof wallet.locksByRefundKey !== 'function') return;
  let others;
  try {
    others = JSON.parse(await wallet.locksByRefundKey(r.refundPk)).map(foundLock).filter((f) => f && f.txid !== String(r.txid).toLowerCase() && f.outputs.some((o) => o.role === 'stake'));
  } catch { throw new Error(STAKE_CHECKED); }
  // a stock entry is asked by stockSubmission. A refusal this browser already heard as final (`refused`) stands
  const mine = recordsOf(storage, iKey.slice('arena.lock.intent.'.length)).map(([, x]) => x);
  const words = await Promise.all(others.map(async (f) => {
    const arena = !!r.arena || f.submitted.arena === true, outIdx = f.outputs.find((o) => o.role === 'stake').outIdx;
    const same = (x) => !!x && String(x.txid).toLowerCase() === f.txid;
    if (!arena && mine.some((x) => (x.refused || []).some(same))) return 'refused';
    const sub = arena ? f.submitted : stockSubmission(storage, iKey, f);
    let timer = null;
    const word = (async () => {
      try { if (JSON.parse(await (arena ? wallet.arenaLockStatus(f.txid, outIdx) : wallet.lockStatus(f.txid, outIdx))).stored) return 'held'; } catch { return 'open'; }
      return guardiansWord(wallet, sub);
    })();
    try { return await Promise.race([word, new Promise((go) => { timer = setTimeout(() => go('open'), LOCK_ANSWER_MS); })]); } finally { clearTimeout(timer); }
  }));
  const held = others.find((f, i) => words[i] === 'held');
  if (held) {
    const tag = iKey.slice('arena.lock.intent.'.length), j = readJson(storage, iKey);
    if (!sameTry(j, intent)) throw new Error(STAKE_CHECKED);
    try { if (!txidsOf(recordsOf(storage, tag)).has(held.txid)) keepFind(storage, tag, r, held); } catch { throw new Error(STAKE_CHECKED); }
    closeStake(storage, iKey, j);
    throw new Error(STAKE_IS_OUT);
  }
  if (words.includes('open')) throw new Error(STAKE_CHECKED);
}
/**
 * NO TRANSACTION, AND THE WALLET DOES NOT NAME ONE BY ITS TAG (kanban #7782): looked for by the round's refund key; a wallet that answers and knows none is no
 * proof after a reload, so this round takes no second stake from this browser, ever (`closed`, roundsNotPaidAgain), and the player goes on with the next one.
 */
async function unnamedStake(storage, { who, iKey, intent, wallet, federationId, seed }) {
  try {
    if (intent.submitTag && keepsLockTags(wallet)) JSON.parse(await wallet.lockKeptUnder(intent.submitTag));
    const got = await nameByWallet(storage, { ...who, refundPk: intent.refundPk, federationId, seed, wallet });
    if (!got.asked && typeof wallet.locksByRefundKey === 'function') throw new Error('no answer');
  } catch { throw new Error(STAKE_CHECKED); }
  const j = await onLockRecord(who, () => {
    const now = readJson(storage, iKey);
    if (!sameTry(now, intent)) throw new Error(STAKE_CHECKED);
    if (!now.txid) closeStake(storage, iKey, now);
    return now;
  });
  if (!j.txid) throw new Error(STAKE_UNFINISHED);
  return earlierStakeAt(storage, { who, iKey, intent: j, wallet, federationId, seed });
}
function closeStake(storage, iKey, j) { try { storage.setItem(iKey, JSON.stringify({ ...j, room: '', closed: Date.now() })); } catch { /* said again at the next PLAY */ } }
/** The rounds (hex) this browser pays no stake for any more, for the player of `seed` (order 0, a tile's round): the tile's pick passes over them. Reads storage only. */
export function roundsNotPaidAgain(storage, { seed, curve }) {
  const out = new Set();
  for (const k of storageKeys(storage)) {
    const m = /^arena\.lock\.intent\.([0-9a-f]{64})\./.exec(k), r = m && readJson(storage, k);
    if (r && r.closed && lockInDoubt(r) && owedKeyOf(seed, m[1], 0, curve) === String(r.refundPk).toLowerCase()) out.add(m[1]);
  }
  return out;
}
/** A held lock an intent names becomes the round's kept record (accepted), its own stake with it. Throws, the intent as it was, when it cannot be rebuilt. */
function keepHeldLock(storage, { roundId, playerPubkey, federationId, seed, intent, submitted }) {
  const outs = (submitted && submitted.outputs) || [], stakeOut = outs.find((o) => o.role === 'stake'), feeOut = outs.find((o) => o.role === 'fee');
  const refundPk = refundKeyOf(playerPubkey);
  // an Arena lock's fields are not in the intent, nor a stake's donations without the whole answer: that stake comes back by the collect
  if (!stakeOut || submitted.arena === true || !intent.claimPk || !intent.body || String(stakeOut.amount_msat) !== String(intent.amountMsat)
    || String(intent.refundPk).toLowerCase() !== toHex(refundPk)) { closeStake(storage, lockIntentKey(roundId, playerPubkey), intent); throw new Error(STAKE_IS_OUT); }
  const preimage = fromHex(intent.preimage), body = fromHex(intent.body), txid = fromHex(submitted.txid);
  const fee = feeOut ? feeSecretFor(seed, roundId) : null;
  const built = (o, paymentImage) => ({ outpoint: { txid, outIdx: BigInt(o.out_idx) },
    fields: { paymentImage, amountMsat: BigInt(o.amount_msat), claimPk: fromHex(intent.claimPk), refundPk, expiration: Number(o.computed_expiration) } });
  const lock = { ...built(stakeOut, { kind: 'point', bytes: decodeHandout(body).commitments[0] }), submitted,
    feeLock: feeOut ? { ...built(feeOut, { kind: 'hash', bytes: sha256(fee) }), preimage: fee } : null,
    donations: outs.filter((o) => o.role === 'donation').map((o) => ({ txid, outIdx: BigInt(o.out_idx), recipientPk: fromHex(o.recipient_pk), amountMsat: BigInt(o.amount_msat) })) };
  const iKey = lockIntentKey(roundId, playerPubkey), was = storage.getItem(iKey), old = readJson(storage, savedLockKey(roundId, playerPubkey));
  if (old && lockStateOf(old) === 'refused')
    putRoomy(storage, `arena.lock.orphan.${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}.${Number(old.refusedMs || old.stateMs || Date.now())}`, JSON.stringify(old));
  storage.removeItem(iKey);
  // with the press it was made for, its wallet and its order number (kanban #7814)
  try { saveLock(storage, { roundId, playerPubkey, stake: { preimage, body }, lock, federationId, state: 'accepted', press: intent.press || null, owner: intent.owner || null, pressedMs: intent.pressedMs || 0, closeMs: intent.closeMs || 0, stakeMsat: intent.stakeMsat }); }
  catch (e) { try { storage.setItem(iKey, was); } catch { /* nothing left to write it to */ } throw e; }
}
/** Does this browser keep an earlier try at this round's stake whose outcome is open? Reads storage only. */
export const stakeInDoubt = (storage, { roundId, playerPubkey }) => !['submitted', 'accepted', 'committed'].includes(lockRecordOf(storage, { roundId, playerPubkey }).state)
  && [lockInDoubt, oldFailed].some((is) => is(readJson(storage, lockIntentKey(roundId, playerPubkey))));
/**
 * PLAY OVER AN EARLIER TRY (kanban #7782): held by the federation, that lock is this round's stake and the join goes on with it ('held'); refused for
 * good, a new stake is allowed ('refused'); nothing open: 'none'. Anything else throws and nothing is paid. `client` is the PLAYER's wallet.
 */
export async function takeUpStake(storage, { round, roundId, playerPubkey, seed, client }) {
  const who = { roundId, playerPubkey }, iKey = lockIntentKey(roundId, playerPubkey);
  // a tab that is locking holds the round's lock all the while: with it free, nobody is at this try any more
  let intent = await exclusively(lockName(roundId), async () => (stakeInDoubt(storage, who) ? readJson(storage, iKey) : null));
  if (oldFailed(intent)) intent = await askOldFailed(storage, { who, iKey, intent, wallet: client, round, seed });
  if (!intent) return 'none';
  if (!hasLocks() && Date.now() - Number(intent.atMs || 0) < LOCK_INTENT_LIVE_MS) throw new Error(STAKE_CHECKED);
  // ASKED OUTSIDE THE ROUND'S LOCK, WRITTEN INSIDE IT (kanban #7814): the guardians may take half a minute, and another entry's name and commit wait for that lock
  // an older page marked each hand-over of a stock lock, not of an Arena one: unmarked, a stock lock never went out
  const unsent = Number(intent.v) === 3 && !intent.submitting && !intent.txid && !namedClaims(round);
  const at = unsent ? { state: 'refused', intent } : await askTheFederation(storage, { who, iKey, intent, wallet: client, federationId: round.federationId, seed });
  return onLockRecord(who, () => {
    if (!sameTry(readJson(storage, iKey), intent)) {
      if (['accepted', 'committed'].includes(lockRecordOf(storage, who).state)) return 'held';   // another tab took it up meanwhile
      throw new Error(STAKE_CHECKED);
    }
    if (at.state === 'held') keepHeldLock(storage, { ...who, federationId: round.federationId, seed, ...at });
    else storage.setItem(iKey, JSON.stringify({ ...at.intent, press: undefined, room: '', gone: Date.now() }));
    return at.state;
  });
}

/** Said to a press for a round whose earlier stake is not settled (kanban #7814). */
export const STILL_PLACED = 'Your earlier choice for this round is still being placed. Nothing was locked for this one; try again in a moment';
/** Said to a press of another choice, or another amount, than the round's kept stake was made for: the stake stays with the first one, named by `words` (choiceWords) where the page can. */
export const firstChoiceSaid = (words = '') => `Your stake for this round belongs to ${words ? `your first choice: ${words}. That one is sent.` : 'the choice you made first in the game, and that one is sent.'} Nothing was locked for this one.`;
/** An intent younger than this is another tab still asking its lock client; an older one that did not fail is a tab that closed meanwhile. */
export const LOCK_INTENT_LIVE_MS = 120000;
// A SUBMITTED LOCK'S ANSWER, WRITTEN ONLY ON THAT LOCK while no answer stands (kanban #7814): another tab may have noted its commit meanwhile, or put a newer lock there. Answers the record as it is then
const settleLock = (storage, who, { txid }, to, patch) => onLockRecord(who, () => {
  const { state, record } = lockRecordOf(storage, who);
  if (state === 'submitted' && record.outpoint && record.outpoint.txid === toHex(txid)) stepLockRecord(storage, who, to, patch);
  return savedLock(storage, who);
});
// what a kept record needs beyond its intent's stake: outpoints, the contract's fields, the fee lock, a few donation outputs
const LOCK_RECORD_ROOM = 2400;
// one tab at a time, never waited for: a lock another tab (or a lock client of this one that never answered) holds refuses this PLAY by name
// (a step on a record, onLockRecord, holds the same name for a moment: that is waited out)
const exclusively = async (name, fn) => {
  const locks = typeof navigator !== 'undefined' && navigator ? navigator.locks : null, BUSY = {};
  if (!locks || typeof locks.request !== 'function') return fn();
  for (let n = 0; n < 4; n++) {
    if (n) await new Promise((r) => setTimeout(r, 150));
    const got = await locks.request(name, { ifAvailable: true }, (held) => (held ? fn() : BUSY));
    if (got !== BUSY) return got;
  }
  throw new Error('another tab is locking this round\'s stake right now: no second lock is made');
};

/**
 * THE PAGE'S LOCK, WRITTEN AHEAD (kanban #1162): one navigator lock per round and player around the steps; the intent (the stake, the net
 * amount, the refund key) written with room taken BEFORE the lock client is asked, so a browser too full to keep it spends nothing; the
 * submitted transaction's id written into it the moment it is answered; then the record (saveLock) and the acceptance stepped behind. A lock
 * made that then cannot be kept is still handed back (the entry goes out and names it), said in `kept` - never a refused join.
 */
async function keptLockStake(ask) {
  const { storage, roundId, playerPubkey, stake, federationId = null, oneEntry = false } = ask;
  // whose stake it is (stakes.js): the wallet whose collect record names it, the order's number, and whether the wallet's frame signs for it
  const owner = ask.owner || { wallet: ask.seed instanceof Uint8Array ? toHex(ask.seed).slice(0, 16) : null, order: Number(ask.order) || 0, framed: false };
  const closeMs = Number(ask.closeMs) || Number(ask.round && ask.round.entryCloseMs) || 0;   // the last moment an entry can go in
  if (!storage || !(roundId instanceof Uint8Array) || !(playerPubkey instanceof Uint8Array)) return lockStakeNow(ask);
  const who = { roundId, playerPubkey };
  const tag = `${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`;
  // NO SECOND STAKE OVER A FIRST ONE THAT WENT OUT, OR MAY HAVE (kanban #2459, #7782), with this key never again: the page asks before it deals a stake; here once more.
  // Held: it is this round's stake and the next PLAY goes on with it; refused for good: a new lock; else refused by name
  const before = readJson(storage, lockIntentKey(roundId, playerPubkey));
  if (stakeInDoubt(storage, who) && (oldFailed(before) || Date.now() - Number(before.atMs || 0) >= LOCK_INTENT_LIVE_MS)) {
    const client = await playerWallet({ round: ask.round, invite: ask.invite, seed: ask.seed, LockClient: ask.LockClient, storage, onStep: ask.onStep || (() => {}) });
    if (await takeUpStake(storage, { round: ask.round, ...who, seed: ask.seed, client }) === 'held')
      throw new Error(STAKE_OUT + ' and the federation holds it: no second stake is sent. Tap PLAY again to go on with it');
  }
  let noted = false;   // kanban #7781: this call wrote the round's unanswered collect record
  return exclusively(lockName(roundId), async () => {
    const now = lockRecordOf(storage, who);
    if (['submitted', 'accepted', 'committed'].includes(now.state))
      throw new Error(`no second lock is made for this round: this player's stake lock for it is already ${now.state}`);
    const iKey = lockIntentKey(roundId, playerPubkey);
    // kanban #1946: the intent key is read whatever the saved record says - lockRecordOf answers the saved record first, so an intent a dead
    // tab left under a REFUSED record (PLAY 2 after a refused PLAY 1) was invisible and written over, its submitted transaction named nowhere
    const pending = now.state === 'intent' ? now.record : readJson(storage, iKey);
    if (pending) {
      const r = pending;
      // the intent itself is what is kept aside below - under a REFUSED record now.record is that record, not the intent (kanban #1946)
      let kept = r;
      if (!r.failed && !r.gone && Date.now() - Number(r.atMs || 0) < LOCK_INTENT_LIVE_MS)
        throw new Error('another tab is locking this round\'s stake for this player right now: no second lock is made');
      if (lockLooked(r)) throw new Error(STAKE_CHECKED);   // began, or came back, since it was asked above
      // a tab closed while its lock client was asked: the transaction it names (if any) may hold the stake - kept aside, never written over
      if (!r.failed || (r.refused && r.refused.length)) {   // one that failed in a relock still names the refused transaction
        const o = { ...kept, press: undefined };   // no entry goes out under it any more, so no key or salt lies there (kanban #7814)
        try { putRoomy(storage, `arena.lock.orphan.${tag}.${Number(o.atMs || 0)}`, JSON.stringify(o)); } catch { /* the next intent is refused for room below */ }
        console.warn(`[arena] #1162 an earlier stake lock for this round did not finish (${o.txid ? `transaction ${String(o.txid).slice(0, 16)}… submitted` : 'nothing answered'}): kept as arena.lock.orphan.${tag}.*`);
      }
    }
    // A REFUSED RECORD IS KEPT ASIDE BEFORE THE NEW LOCK WRITES OVER IT (kanban #1584): 'refused' is the guardians' final word (kanban #7789);
    // the copy is kept all the same. Its outpoint, fields and stake stay named in arena.lock.orphan.*; with no room for that copy this
    // PLAY is refused here, before anything is spent.
    if (now.state === 'refused') {
      const r = now.record;
      putRoomy(storage, `arena.lock.orphan.${tag}.${Number(r.refusedMs || r.stateMs || Date.now())}`, JSON.stringify({ ...r, press: undefined }));
      console.warn(`[arena] #1584 an earlier stake lock for this round was refused by the guardians (transaction ${String((r.outpoint && r.outpoint.txid) || '').slice(0, 16)}…): kept as arena.lock.orphan.${tag}.*`);
    }
    // NO STAKE BESIDE ONE THAT IS NOT SETTLED (kanban #7814), whatever its order number: asked here, where no other tab can lock meanwhile
    if (stakesOf(storage, toHex(roundId), { tab16: owner.wallet, frame: owner.framed, closeMs, oneEntry }).some((l) => (l.blocks || (l.row === 6 && l.second)) && l.player16 !== toHex(playerPubkey).slice(0, 16)))
      throw new Error(STILL_PLACED);
    lockRecordStep(now.state, 'intent');
    // ROOM FIRST: the intent holds the record's room (`room`, given back when the record takes its place), so the record written after it
    // fits where it was; refused here, nothing is spent
    const atMs = Date.now(), pressedMs = Number(ask.pressedMs) || atMs;
    const submitTag = `arena.lock.${tag}.${atMs}`;
    // kanban #7959: an Arena lock is rebuilt from the keys it names, so the intent keeps them from the start; a stock round's intent has no such key
    const keys = namedClaims(ask.round) ? namedClaimKeys(ask.round) : null;
    const arenaKeys = keys ? { arena: { claimKeys: keys.seatKeys.map((k) => toHex(k)), threshold: keys.threshold } } : {};
    putRoomy(storage, iKey, JSON.stringify({ v: 4, state: 'intent', atMs, pressedMs, closeMs, owner, submitTag, log: '', press: ask.press || null, preimage: toHex(stake.preimage), body: toHex(stake.body || new Uint8Array(0)),
      amountMsat: String(lockAmountMsat(ask.round, ask.donationMsat || 0n)), stakeMsat: String(stakeOf(ask.round)), refundPk: toHex(refundKeyOf(playerPubkey)), txid: null, ...arenaKeys, room: '-'.repeat(LOCK_RECORD_ROOM) }));
    let made, asked = null;
    try {
      made = await lockStakeNow({ ...ask, submitTag, onSubmitting: (client = null) => {
        // handed on from here (kanban #2459): written into the intent's own room; a browser that cannot write it submits nothing
        const r = readJson(storage, iKey);
        // another try's intent there: this tab slept while that one took the round over
        if (!r || r.submitTag !== submitTag) throw new Error('the stake lock\'s intent is gone from this browser: nothing is submitted');
        asked = client;
        storage.setItem(iKey, JSON.stringify({ ...r, room: '-'.repeat(LOCK_RECORD_ROOM - 150), submitting: true, log: logWitness(storage, ask.round.federationId, ask.seed, client) }));
        noted = noteUnanswered(storage, ask) || noted;
      }, onSubmitted: (sub) => {
        // the transaction's id the moment it is answered, before anything else can happen to the tab (written into the intent's own room)
        // and its stake and fee outputs with the claim key (kanban #2460): an intent left by a closed tab is refunded from these after its expiry
        try {
          const r = readJson(storage, iKey) || {};
          const outputs = ((sub && sub.outputs) || []).filter((o) => o && (o.role === 'stake' || o.role === 'fee'))
            .map((o) => ({ role: o.role, outIdx: Number(o.out_idx), amountMsat: String(o.amount_msat), expiration: Number(o.computed_expiration), ...(sub.arena === true ? arenaOutputOf(o) : {}) }));
          const more = { txid: String((sub && sub.txid) || ''), operation: String((sub && sub.operation) || ''), outputs, claimPk: !(sub && sub.arena === true) && ask.claimKey && ask.claimKey.claimPk ? toHex(ask.claimKey.claimPk) : null };
          const roomed = (x) => JSON.stringify({ ...r, room: '-'.repeat(Math.max(0, LOCK_RECORD_ROOM - 200 - JSON.stringify(x).length - JSON.stringify(r.refused || []).length)), ...x });
          // the whole answer too (kanban #7782: a later PLAY goes on with this lock); no room for it: the transaction alone
          try { storage.setItem(iKey, roomed({ ...more, submitted: lockSubmissionOf(sub) })); } catch { storage.setItem(iKey, roomed(more)); }
        } catch { /* the intent without it */ }
      }, onRelocking: (relockTag) => {
        // kanban #3813: a relock (#3665) is handed on from here - the refused transaction goes to `refused` (named in the orphan copy), the
        // intent is `submitting` again with no txid under the relock's tag, so a tab closed now is found again by keptLockStake (lockWentOut)
        const r = readJson(storage, iKey);
        if (!r) throw new Error('the stake lock\'s intent is gone from this browser: no relock is submitted');
        const refused = [...(r.refused || []), { txid: r.txid, operation: r.operation || '', submitTag: r.submitTag || '' }];
        storage.setItem(iKey, JSON.stringify({ ...r, room: '-'.repeat(Math.max(0, LOCK_RECORD_ROOM - 250 - JSON.stringify(refused).length)), refused,
          txid: null, operation: '', outputs: [], submitted: null, submitting: true, submitTag: relockTag }));
      } });
    } catch (e) {
      // nothing submitted: the intent failed, and the next PLAY writes over it; submitted and then refused by this page: it stays, for the collect
      let r = readJson(storage, iKey), before = null, never = false;
      try { before = logRowsOf(storage, ask.round.federationId, ask.seed); } catch { /* the wallet's answer is no proof then */ }   // before any await
      // A THROW IS NOT YET A LOCK THAT NEVER WENT OUT (kanban #7782): the client that was asked says so itself. Found, it is named; a client that
      // cannot say leaves the intent as it is. So does one that keeps no tag for this lock (an older client, a lock to named seats), unless its error
      // is the wallet's own refusal before it builds a transaction: a page that is closing breaks the open call off, and its lock may be out
      if (r && r.submitTag !== submitTag && !String(r.submitTag || '').startsWith(`${submitTag}.r`)) throw e;   // another try's
      if (r && !r.txid && r.submitting && !keepsLockTags(asked) && !isShort(e)) throw e;
      if (r && !r.txid && r.submitting && keepsLockTags(asked)) {
        let timer = null;
        const went = await Promise.race([before ? lockWentOut(storage, { wallet: asked, federationId: ask.round.federationId, seed: ask.seed, intent: r, before })
          .then(async (w) => (w === null && namedClaims(ask.round) && !(await noneListed(storage, { wallet: asked, tag, refundPk: r.refundPk })) ? undefined : w)) : undefined,
          new Promise((go) => { timer = setTimeout(() => go(undefined), LOCK_ANSWER_MS); })]);
        clearTimeout(timer);
        if (went === undefined || !sameTry(readJson(storage, iKey), r)) throw e;
        never = went === null;
        if (went) { r = { ...r, ...went, foundMs: Date.now() }; try { storage.setItem(iKey, JSON.stringify({ ...r, room: '' })); } catch { /* found again by its tag */ } }
      }
      // a relock (kanban #3813: `refused` names the refused one) is failed only when the wallet said it never went out; else the next PLAY asks for its tag
      if (r && !r.txid && (never || !(r.refused && r.refused.length))) { try { storage.setItem(iKey, JSON.stringify({ ...r, press: undefined, failed: String((e && e.message) || e).slice(0, 200), failedRule: 2 })); } catch { storage.removeItem(iKey); }
        if (noted) dropUnanswered(storage, ask);   // kanban #7781: nothing went out, so nothing is looked for
      } else if (r && r.txid && lockRefusedByFederation(e)) {
        // kanban #7781: the guardians' final refusal - this transaction holds nothing
        try { storage.setItem(iKey, JSON.stringify({ ...r, room: '', gone: Date.now() })); if (noted) dropUnanswered(storage, ask); } catch { /* the looks settle it */ }
      }
      throw e;
    }
    let kept = true;
    // the intent gives its room to the record; a record still refused puts the intent (its transaction named) back where it was
    const intentNow = storage.getItem(iKey);
    storage.removeItem(iKey);
    try {
      saveLock(storage, { ...who, stake, lock: made, federationId, press: ask.press || null, owner, pressedMs, closeMs, state: made.accepted ? 'submitted' : 'accepted', stakeMsat: stakeOf(ask.round) });
    } catch (e) {
      kept = false;
      try { if (intentNow) storage.setItem(iKey, intentNow); } catch { /* nothing left to write it to */ }
      console.error(`[arena] #1162 the stake lock is made and could not be kept in this browser (${e && e.message}): the entry still names it; the intent keeps its transaction`);
    }
    if (made.accepted && kept) {
      made.accepted.then(() => settleLock(storage, who, made.outpoint, 'accepted', { acceptedMs: Date.now() }).catch(() => { /* read again at the next load */ }), (e) => {
        // the lock client's refusal is its word only; the record stays submitted and the next load reads the federation (reconcileKeptLock)
        // kanban #3782: but a transaction the guardians rejected moved nothing - the stake row saveLock wrote is booked back
        if (federationId && lockRefusedByFederation(e)) {
          try { recordRefusedLock(storage, federationId, { roundId, playerPubkey, txid: toHex(made.outpoint.txid), msat: lockRowMsat(made) }); } catch { /* no row, the money is not touched */ }
        }
      });
    }
    return Object.assign(made, { kept });
  });
}

/**
 * A LOCK THIS TAB MADE, WITH THE STAKE IT LOCKS - kept so a reload before any
 * signer node has committed it uses the same stake and the same lock. The stake's
 * preimage is kept where the player's seed already is (the tab's storage), and
 * its handout as the bytes the signer nodes took. `state` (kanban #1162): submitted while the guardians' acceptance is still to come.
 */
/**
 * A STAKE LOCK THE GUARDIANS REJECTED, BOOKED BACK (kanban #3782, feedback #512, round a045a388): saveLock writes the stake row (and the donation
 * row) when the lock is submitted, before the guardians answer. A lock they then rejected ("The note is already spent", #3665, past the relock
 * window) moved nothing: its good input notes come back by the mint client's own refund (fedimint#9497, build-wasm.sh), with no page code
 * involved, so no row was ever written for them - the balance grew back by the inputs while the history kept the stake taken off. One
 * 'returned' row naming the round and the rejected transaction books back what the history took off for it (`msat`: stake, fee lock and
 * donations, as saveLock's rows). Keyed by that transaction (refused-<txid>), so two tabs write it once; and written only while this round and
 * player have more stake rows than rows booked back, so a stake row the browser refused is never booked back. Rescan's reissue (recoverStuck,
 * #3087) books only what the history still lacks (#3139), so this row is not counted twice there. Answers whether it was written.
 */
export const lockRefusedByFederation = (e) => /did not accept the lock transaction/i.test(String((e && e.message) || e));
export function lockRowMsat(lock) {
  const lockMsat = BigInt(lock.fields && lock.fields.amountMsat ? lock.fields.amountMsat : 0n)
    + BigInt(lock.feeLock && lock.feeLock.fields && lock.feeLock.fields.amountMsat ? lock.feeLock.fields.amountMsat : 0n);
  return lockMsat + (lock.donations || []).reduce((t, d) => t + BigInt(d.amountMsat), 0n);
}
export function recordRefusedLock(storage, federationId, { roundId, playerPubkey, txid, msat }) {
  if (!storage || !fedHexOf(federationId) || !/^[0-9a-f]{64}$/i.test(String(txid || '')) || !(BigInt(msat) > 0n)) return false;
  const round = toHex(roundId), player = toHex(playerPubkey).slice(0, 16), tx = String(txid).toLowerCase();
  const rows = ledgerRowsKept(storage, federationId);
  if (rows.some((r) => r && r.kind === 'returned' && r.refusedTx === tx)) return false;
  const staked = rows.filter((r) => r && r.kind === 'stake' && r.round === round && r.player === player).length;
  const back = rows.filter((r) => r && r.kind === 'returned' && r.refusedTx && r.round === round && r.player === player).length;
  if (staked <= back) return false;
  return ledgerAppend(storage, federationId, { kind: 'returned', msat: String(BigInt(msat)), round, player, refusedTx: tx }, `refused-${tx}`);
}

const lockSubmissionOf = (s) => { const o = { ...s }; delete o.timing; return o; };   // the lock client's timings are not kept

export function saveLock(storage, { roundId, playerPubkey, stake, lock, federationId = null, state = 'accepted', press = null, owner = null, pressedMs = 0, closeMs = 0, stakeMsat = null }) {
  const lockMsat = BigInt(lock.fields && lock.fields.amountMsat ? lock.fields.amountMsat : 0n)
    + BigInt(lock.feeLock && lock.feeLock.fields && lock.feeLock.fields.amountMsat ? lock.feeLock.fields.amountMsat : 0n);
  const was = lockRecordOf(storage, { roundId, playerPubkey }).state;
  // a new lock takes the place of none or of a refused one; a kept lock is never written over by another
  lockRecordStep(was === 'none' || was === 'refused' ? 'intent' : was, state);
  // THE RECORD FIRST, WITH ROOM (kanban #1162: a raw write the browser refused lost a lock already made); the history after it
  const fed = fedHexOf(federationId);
  putRoomy(storage, savedLockKey(roundId, playerPubkey), JSON.stringify({
    v: 2, state, stateMs: Date.now(),
    ...(fed ? { federationId: fed } : {}),
    ...(stakeMsat ? { stakeMsat: String(stakeMsat) } : {}),   // what the entry stakes (kanban #7545): the lock itself holds it less the fee and the donation
    preimage: toHex(stake.preimage), body: toHex(stake.body),
    outpoint: { txid: toHex(lock.outpoint.txid), outIdx: String(lock.outpoint.outIdx) },
    fields: lockFieldsToJson(lock.fields), committedTo: null, entry: null, ...(press ? { press } : {}), ...(owner ? { owner } : {}), ...(pressedMs ? { pressedMs, closeMs } : {}),   // kanban #7814
    // AND ITS FEE LOCK, when one was minted (Pick b): the same reload keeps it.
    feeLock: lock.feeLock ? { preimage: toHex(lock.feeLock.preimage),
      outpoint: { txid: toHex(lock.feeLock.outpoint.txid), outIdx: String(lock.feeLock.outpoint.outIdx) },
      fields: lockFieldsToJson(lock.feeLock.fields) } : null,
    // AND ITS DONATION OUTPUTS (2026-10-03): the entry names them, so a reload names the same
    donations: (lock.donations || []).map((d) => ({ txid: toHex(d.txid), outIdx: String(d.outIdx), recipientPk: toHex(d.recipientPk), amountMsat: String(d.amountMsat) })),
    // AND ITS SUBMISSION (kanban #5134): the lock client's answer to lockSubmit (its operation, txid, outputs), so a later load asks that client
    // for the guardians' result (keptLockRefusal) - without it a rejection seen only after a reload wrote no history row
    ...(lock.submitted && lock.submitted.operation && lock.submitted.txid ? { submitted: lockSubmissionOf(lock.submitted) } : {}),
  }));
  if (federationId) ledgerAppend(storage, federationId, { kind: 'stake', round: toHex(roundId), player: toHex(playerPubkey).slice(0, 16),
    entry: null, msat: String(lockMsat) });
  // THE DONATION IN THE WALLET'S HISTORY, paid with the stake
  const donated = (lock.donations || []).reduce((t, d) => t + BigInt(d.amountMsat), 0n);
  if (federationId && donated > 0n) ledgerAppend(storage, federationId, { kind: 'donation', msat: String(donated), round: toHex(roundId) });
}

/** The kept lock's record as it is stored (pocket mode: handed to the wallet frame, whose key takes the lock back), or null. Without its press, which nothing there needs (kanban #7814). */
export const savedLockRaw = (storage, { roundId, playerPubkey }) => { const r = readJson(storage, savedLockKey(roundId, playerPubkey)); return r ? JSON.stringify({ ...r, press: undefined }) : null; };
/** Such a record taken from another page: kept only when it reads and its lock comes back to this very player. Answers whether it is kept. */
export function takeSavedLock(storage, { roundId, playerPubkey, raw, aside = false }) {
  try {
    if (typeof raw !== 'string' || raw.length > 16384) return false;
    const mine = toHex(refundKeyOf(playerPubkey)), j = JSON.parse(raw);
    // a lock asked for and never answered (an intent, or one kept aside): only its transaction is known, and the federation says at the look whether it holds it (orphanLocksOf)
    if (!j.outpoint || aside) {
      const refundPk = j.refundPk || (j.fields && j.fields.refundPk), tx = j.txid || (j.outpoint && j.outpoint.txid);
      if (String(refundPk).toLowerCase() !== mine || !/^[0-9a-f]{64}$/.test(String(tx))) return false;
      storage.setItem(`arena.lock.orphan.${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}.${tx.slice(0, 16)}`, raw); return true;
    }
    const l = savedLock({ getItem: () => raw }, { roundId, playerPubkey });
    if (!l || [l.lock, l.lock.feeLock].some((x) => x && toHex(x.fields.refundPk) !== mine)) return false;
    storage.setItem(savedLockKey(roundId, playerPubkey), raw); return true;
  } catch { return false; }
}
/** What the order of a kept lock staked (kanban #7545): as its record says, else, of a page that did not write it down, what the lock, its fee and its donation add up to. null: it does not say, or nothing that can be an amount. */
export function keptStakeMsat(r) {
  try {
    if (!r.stakeMsat && (!r.outpoint || !r.fields || !r.fields.amountMsat)) return null;
    const msat = r.stakeMsat ? BigInt(r.stakeMsat) : BigInt(r.fields.amountMsat) + BigInt((r.feeLock && r.feeLock.fields.amountMsat) || 0) + (r.donations || []).reduce((t, d) => t + BigInt(d.amountMsat || 0), 0n);
    return msat > 0n ? msat : null;
  } catch { return null; }
}
/** The kept lock for this round and player, rebuilt - or null. `committedTo` names the entry a signer node committed it to; `state` where it stands. */
export function savedLock(storage, { roundId, playerPubkey }) {
  let raw = null;
  try { raw = storage && storage.getItem(savedLockKey(roundId, playerPubkey)); } catch { return null; }
  if (!raw) return null;
  const j = JSON.parse(raw);
  const preimage = fromHex(j.preimage);
  const body = fromHex(j.body);
  const handout = decodeHandout(body);
  if (toHex(handout.playerPubkey) !== toHex(playerPubkey)) return null;
  return {
    stake: { preimage, stakeCommitment: sha256(preimage), vssSharesRef: handoutId(handout),
      stakePoint: handout.commitments[0], handout, body },
    lock: { outpoint: { txid: fromHex(j.outpoint.txid), outIdx: BigInt(j.outpoint.outIdx) }, fields: lockFieldsFromJson(j.fields),
      feeLock: j.feeLock ? { preimage: fromHex(j.feeLock.preimage),
        outpoint: { txid: fromHex(j.feeLock.outpoint.txid), outIdx: BigInt(j.feeLock.outpoint.outIdx) },
        fields: lockFieldsFromJson(j.feeLock.fields) } : null,
      donations: (j.donations || []).map((d) => ({ txid: fromHex(d.txid), outIdx: BigInt(d.outIdx), recipientPk: fromHex(d.recipientPk), amountMsat: BigInt(d.amountMsat) })) },
    committedTo: j.committedTo || null,
    state: lockStateOf(j), entry: j.entry || j.committedTo || null, stakeMsat: keptStakeMsat(j),
  };
}

/**
 * A KEPT LOCK STILL SUBMITTED, READ WHERE THE GUARDIANS HOLD IT (kanban #1162, #7789): stored at its outpoint, or accepted by their own word -
 * reused; refused by their final word on that transaction - the next PLAY locks anew (it holds nothing). "Not stored" is neither: a slow lock is
 * stored later, and a second one would be paid beside it. So it is read every `waitMs` beside that word for `limitMs`, then this throws "still
 * being checked", nothing is paid and the record stays submitted; the word, when it comes after that, is written down all the same. A read that
 * fails throws too. A transaction that never arrived is sent again, the same one, by the wallet each time it is opened (guardiansWord).
 */
export async function reconcileKeptLock(storage, { roundId, playerPubkey, client, waitMs = 2000, limitMs = KEPT_LOCK_WAIT_MS } = {}) {
  const who = { roundId, playerPubkey };
  const kept = savedLock(storage, who);
  if (!kept || kept.state !== 'submitted') return kept;
  const txid = toHex(kept.lock.outpoint.txid), outIdx = Number(kept.lock.outpoint.outIdx);
  const word = settleKeptLock(storage, { ...who, client }).then((r) => r.said, () => 'open');
  const timers = new Set(), after = (ms, v) => new Promise((go) => { timers.add(setTimeout(() => go(v), ms)); });
  const limit = after(limitMs, 'late'), settled = word.then((w) => (w === 'open' ? new Promise(() => {}) : w));
  let open = false; word.then((w) => { open = w === 'open'; });
  try {
    for (let i = 0; ; i++) {
      const at = await Promise.race([(async () => JSON.parse(await lockStatusOf(client, kept.lock.fields, txid, outIdx)))(), settled, limit]);
      if (at && at.stored) return settleLock(storage, who, kept.lock.outpoint, 'accepted', { acceptedMs: Date.now(), readFrom: 'lockStatus' });
      // nobody to ask for the last word: a few reads, no long wait
      const next = at === 'held' || at === 'refused' || at === 'late' ? at : open && i >= 2 ? 'late' : await Promise.race([after(waitMs, null), settled, limit]);
      if (next === 'late') throw new Error(STAKE_CHECKED);
      if (next) return savedLock(storage, who);
    }
  } finally { for (const t of timers) clearTimeout(t); }
}
/** How long a PLAY waits for a kept lock nobody holds yet; guardians on a slow line answer after 6 to 15 s. */
const KEPT_LOCK_WAIT_MS = 30000;

/**
 * A KEPT LOCK'S REJECTION, BOOKED BACK ON A LATER LOAD (kanban #5134, remainder of #3782): the submit path books a lock the guardians rejected
 * (recordRefusedLock) only when that tab sees the answer; a tab closed or reloaded before it wrote no row, and the balance grew back by the
 * inputs while the history kept the stake taken off. The kept record names its submission (saveLock: `submitted`), and the lock client that
 * holds the wallet's operation log is asked for its result (lockAccepted / arenaLockAccepted, as item-buy.js does for a payment). Only the
 * federation's final "did not accept the lock transaction" books the row, never a "not stored" read (#1584, #7789): a slow lock accepted
 * later holds the stake, nothing came back. recordRefusedLock is keyed by the transaction (refused-<txid>), so the
 * submit path, two tabs and every reload write it once. Answers whether a row was written; a record without its submission: false.
 */
export const keptLockRefusal = async (storage, ask) => (await settleKeptLock(storage, ask)).booked;
/** The guardians' word on the kept lock, written down when it comes: its state, and a refusal's stake booked back. { said, booked }. */
async function settleKeptLock(storage, { roundId, playerPubkey, client } = {}) {
  const who = { roundId, playerPubkey }, j = readJson(storage, savedLockKey(roundId, playerPubkey)), sub = j && j.submitted;
  if (!sub || !sub.txid || !j.federationId || !client) return { said: 'open', booked: false };
  const said = await guardiansWord(client, sub);
  if (said === 'open') return { said, booked: false };
  const kept = savedLock(storage, who);
  // another lock is this round's by now, or the submission is not the kept lock's: nothing is said of the one kept
  if (!kept || toHex(kept.lock.outpoint.txid) !== String(sub.txid).toLowerCase()) return { said: 'open', booked: false };
  const booked = said === 'refused' && recordRefusedLock(storage, j.federationId, { roundId, playerPubkey, txid: String(sub.txid), msat: lockRowMsat(kept.lock) });
  await settleLock(storage, who, kept.lock.outpoint, said === 'held' ? 'accepted' : 'refused', { [said === 'held' ? 'acceptedMs' : 'refusedMs']: Date.now(), readFrom: 'lockAccepted' });
  return { said, booked };
}

/**
 * WHAT A TAB DOES WITH THE LOCK IT KEPT FOR THIS ROUND, ON A RELOAD (6d, W4 hole 1). None:
 * a new join. One no signer node committed: the same stake and lock, no second deposit (W1b).
 * One a signer node COMMITTED to an entry: that signer node is taken and its stake is locked - measured
 * before: the page dealt a new stake and set out to fund "980000 + 20000 msat of lock",
 * a second deposit for a round the player already stakes. A tab that kept the very entry the lock is committed to
 * plays it again (before the start) or resumes it (until the close); otherwise the join stops, says why, and the
 * payout and stake are still collected from the tab's kept record.
 * BY ITS STATE (kanban #1162): refused - a new join (it holds nothing); submitted - 'check' (reconcileKeptLock) before anything else; named
 * in an entry (bindLockEntry) - only that entry, never another.
 */
export function keptLockUse(kept, { entry = null, beforeStart = false, beforeClose = false, orderMsat = null } = {}) {
  const said = keptLockSaid(kept, { entry, beforeStart, beforeClose });
  // A LOCK OF ANOTHER AMOUNT IS NOT THIS ORDER'S (kanban #7545): an order names its own stake, and a lock kept from an earlier try was made for that try's. Taken
  // as it is, an order of 500 sat would go out on 100 sat. The join stops here, before anything is dealt: the order's number is
  // used up (arena.order.next), so the next tap has a place of its own.
  const held = said.use === 'reuse' ? kept.stakeMsat : undefined, none = 'Nothing was locked for this one: tap again for it.';
  if (held === undefined || orderMsat === null || orderMsat === undefined || (held !== null && BigInt(held) === BigInt(orderMsat))) return said;
  if (held === null) return { use: 'other', kept, why: `An earlier order in this round was locked and not placed, and its amount cannot be read. ${none} It comes back when that lock ends` };
  const sat = String(BigInt(held) / 1000n);
  return { use: 'other', kept, why: `An earlier order of ${sat} sat in this round was locked and not placed. ${none} The ${sat} sat come back when that lock ends` };
}

function keptLockSaid(kept, { entry, beforeStart, beforeClose }) {
  if (!kept) return { use: 'new' };
  if (kept.state === 'refused') return { use: 'new', refused: true };
  if (kept.state === 'submitted') return { use: 'check', kept };
  let keptId = null;
  // entryId by its own name: the bundle strips imports, and an "as" alias is undefined there (measured: 0.0.2491 refused)
  try { keptId = entry ? toHex(entryId(entry)) : null; } catch { keptId = null; }
  // NAMED IN AN ENTRY, NOT YET COMMITTED (kanban #1162): the seats that took that entry refuse the lock under any other ("one lock is one entry")
  if (!kept.committedTo && kept.entry && keptId !== String(kept.entry)) return { use: 'staked', kept,
    why: `this tab's stake in this round is already locked and named in entry ${String(kept.entry).slice(0, 16)}…: no second deposit - `
      + 'another entry cannot use it, and its stake comes back after the window' };
  if (!kept.committedTo) return { use: 'reuse', kept };
  // UNLESS THE TAB KEPT THAT VERY ENTRY AND THE ROUND HAS NOT STARTED (measured 2026-10-03 13:58:51Z on 0.0.2490: a reload
  // 10 s into a chained join, 84 s before its round's start, refused here - the lock was committed and the kept entry and
  // session key (PAID-NIGHT-2155) were never reached). Before the start there is no run to lose: the same entry is sent
  // again, the seats take it as the one they hold, and the run is played from its start.
  if (beforeStart && keptId && keptId === String(kept.committedTo)) return { use: 'reuse', kept, resumed: true };
  // AND AFTER THE START, UNTIL THE ROUND CLOSES (2026-10-03: "a reload after the round has started ... That run must
  // not be lost"): the same entry, lock and session key, and the run is RESUMED from what the seats hold of it (the bridge
  // replays the transcript and goes on from the adopted mark - blwp.jslib ARENA_RESUME). After the close only the collect.
  if (!beforeStart && beforeClose && keptId && keptId === String(kept.committedTo)) return { use: 'reuse', kept, resumed: 'running' };
  return { use: 'staked', kept,
    why: `this tab's stake in this round is already locked and committed to entry ${String(kept.committedTo).slice(0, 16)}…: `
      + 'no second deposit - the run cannot be resumed after a reload, and its payout and stake are collected after the window' };
}

/**
 * THE ENTRY A KEPT LOCK IS NAMED IN, WRITTEN BEFORE THAT ENTRY GOES OUT (kanban #1162): once - the same entry again is fine, another one
 * throws, and the entry is then not sent with it. Nothing kept (a tab that could not keep its lock): nothing to check, false.
 * ONLY ON ITS OWN LOCK (kanban #7814): `outpoint` is the lock the entry was made for; after a refusal the record may hold a newer one. `press`: kept with it, the entry's bytes in it.
 */
export function bindLockEntry(storage, { roundId, playerPubkey, entryId: eid, outpoint = null, press = null }) {
  const now = lockRecordOf(storage, { roundId, playerPubkey });
  if (now.state === 'none' || now.state === 'intent') return false;
  const id = toHex(eid);
  const named = now.record.entry || now.record.committedTo || null;
  if (named && named !== id) throw new Error(`this stake lock is named in entry ${named.slice(0, 16)}…, and one lock is one entry: entry ${id.slice(0, 16)}… is not sent with it`);
  if (now.state === 'refused') throw new Error('this stake lock was refused by the guardians: no entry is sent with it');
  const at = now.record.outpoint;
  if (outpoint && at && (toHex(outpoint.txid) !== at.txid || String(outpoint.outIdx) !== at.outIdx)) throw new Error('this entry was made for an earlier stake lock of this round, and a newer one is kept: it is not sent');
  if (named === id) return true;
  putRoomy(storage, now.key, JSON.stringify({ ...now.record, entry: id, ...(press ? { press } : {}) }));
  return true;
}
/** The same from a page, in its turn (onLockRecord). */
export const nameLockEntry = (storage, said) => onLockRecord(said, () => bindLockEntry(storage, said));

/**
 * WHICH SEATS HOLD AN ENTRY (kanban #1839): GET /entry?id= at each seat - 200 holds it, 404 does not, anything else (or no answer) is not an answer.
 * { entryId, asked, answered, heldBy }. GET /stake-lock lists only verified locks, so "no lock listed" is not "no entry took it".
 */
export async function entryHeldAt({ entryId, nodes, fetcher = fetch } = {}) {
  const id = typeof entryId === 'string' ? entryId.toLowerCase() : toHex(entryId);
  const asked = [...new Set(nodes || [])];
  const said = await Promise.all(asked.map(async (node) => {
    try {
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/entry?id=${id}`, { signal: AbortSignal.timeout(SEAT_READ_MS) });
      try { await r.arrayBuffer(); } catch { /* the body is not read */ }
      return r.status === 200 ? 'held' : r.status === 404 ? 'not' : 'silent';
    } catch { return 'silent'; }
  }));
  return { entryId: id, asked: asked.length, answered: said.filter((x) => x !== 'silent').length,
    heldBy: asked.filter((_, i) => said[i] === 'held').map((n) => String(n).replace(/\/+$/, '')) };
}

/**
 * A JOIN THAT GAVE UP ON ITS OWN SEATED ENTRY (kanban #5858, #5112 diagnosis 2026-12-19, round 6997a90c): the confirmation's join waited 90 s on slow
 * and blind seats and said "no seat took the entry"; its entry was stored, locked, certified and won. The game asked again and every seat answered
 * 400 "that round already seats ... 2 players" - the page showed "not entered" and the player never saw the win. After a timeout or a "round full" answer
 * the page asks the seats for its own entries of the round (GET /entry?id=, entryHeldAt) and finishes as entered when one is held.
 * NOT ON ONE SEAT'S WORD (the #3880 / #4157 bar): held by two of the listed addresses (one when only one is listed). A seat outside the round's
 * committee answers 404, so a majority of the listed seats is no bar here (5 of 10 listed hold every entry of a 5-seat round).
 * Answers { entryId, heldBy } for the newest of `entryIds` held so, else null.
 */
export const ROUND_FULL_WHY = /already seats .*players?|round is full|that table is full/i;   // round.js: 'that round already seats game "X"\'s 2 players'
export function joinSaidRoundFull(why) { return ROUND_FULL_WHY.test(String(why || '')); }
export async function ownEntrySeated({ entryIds, nodes, fetcher = fetch } = {}) {
  const ids = [...new Set((entryIds || []).map((x) => String(x || '').toLowerCase()).filter((x) => /^[0-9a-f]{64}$/.test(x)))].reverse();
  const addr = (n) => String(n).trim().replace(/\/+$/, '').toLowerCase();
  const bar = Math.min(2, new Set((nodes || []).map(addr)).size);
  if (!bar) return null;
  for (const id of ids) {
    const h = await entryHeldAt({ entryId: id, nodes, fetcher });
    if (new Set(h.heldBy.map(addr)).size >= bar) return { entryId: id, heldBy: h.heldBy };
  }
  return null;
}

/** A signer node committed the kept lock to `entryId`: from now on it is that entry's stake, not one to reuse. Final: never another entry. */
export function markLockCommitted(storage, { roundId, playerPubkey, entryId, outpoint = null }) {
  const who = { roundId, playerPubkey };
  const now = lockRecordOf(storage, who);
  if (now.state === 'none' || now.state === 'intent') return;
  // the word of a tab that holds an earlier lock of this round, which was called refused: not this lock's (kanban #7814)
  const at = now.record.outpoint;
  if (outpoint && at && (toHex(outpoint.txid) !== at.txid || String(outpoint.outIdx) !== String(at.outIdx))) { console.warn('[arena] #7814 a seat committed an earlier stake lock of this round: the newer one stays as it is'); return; }
  const id = toHex(entryId);
  const named = now.state === 'committed' ? now.record.committedTo : now.record.entry;
  if (named && named !== id) { console.error(`[arena] #1162 the stake lock is ${now.state === 'committed' ? 'committed to' : 'named in'} entry ${String(named).slice(0, 16)}…; a commit to ${id.slice(0, 16)}… is not written`); return; }
  if (now.state === 'committed') return;
  // the page said that this order is not placed, and its cancel is on its way: a yes that comes now does not make it one (kanban #7814, orderTraded does)
  if (now.record.givenUp) { console.log(`[arena] #7814 entry ${id.slice(0, 16)}… was given up: the seats' yes is not noted`); return; }
  // of the press nothing is needed any more but an order's key, for its cancel and its sell from another tab: it goes with the press's own time (kept-press.js dropOldPresses)
  try { stepLockRecord(storage, who, 'committed', { committedTo: id, entry: id, ...orderKeyLeft(now.record) }); } catch (e) { console.error(`[arena] #1162 ${e.message}`); return; }
  // AND THE STAKE ROW NAMES ITS ENTRY, in whichever federation's history holds it
  const round = toHex(roundId), player = toHex(playerPubkey).slice(0, 16);
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(LEDGER_PREFIX) || k.startsWith(LEDGER_READ_PREFIX)) continue;
    let rows; try { rows = JSON.parse(storage.getItem(k)); } catch { continue; }
    if (!Array.isArray(rows)) continue;
    let changed = false;
    for (const r of rows) if (r.kind === 'stake' && r.round === round && r.player === player && !r.entry) { r.entry = toHex(entryId); changed = true; }
    if (changed) { try { storage.setItem(k, JSON.stringify(rows)); } catch { /* kept as it was */ } }
  }
}

/** The same from a page, in its turn: no other tab puts a newer lock on the record between the look at it and the write (kanban #7814). */
export function seatCommittedLock(storage, said) {
  return onLockRecord(said, () => markLockCommitted(storage, said)).catch((e) => console.error(`[arena] #7814 the commit is not noted on the stake lock: ${e && e.message}`));
}

/**
 * THE PLAYER'S LOCKS IN A ROUND, FOUND BY THEIR REFUND KEY (W5a): what a
 * session holding only the seed can ask - the refund key is derived from it,
 * the outpoint and stake point were random. Each signer node answers with the locks it
 * verified; the lock client then refuses one the guardians do not hold as
 * rebuilt, so a lying signer node can point at nothing this key can spend.
 */
// (kanban #1531) a player has one stake lock in a round, a few versions of it at most (kanban #1273): what one seat's answer and all of them may name
export const LOCKS_PER_SEAT = 8;
export const LOCKS_FOUND_MAX = 64;
// ONE SEAT, ONE ENTRY (kanban #1876, #1531 skeptic 2, #1489): the node list's spellings of one seat ("http://evil", "http://evil/",
// "http://EVIL//") were asked and counted as that many seats. The fetch base: the origin (URL lower-cases the host, drops a default
// port) and the path with repeated and trailing slashes folded; the origin is what the per-host budget counts
const seatBaseOf = (node) => {
  const s = String(node);
  try {
    const u = new URL(s);
    if (/^https?:$/.test(u.protocol) && !u.search && !u.hash && !u.username && !u.password)
      return { base: (u.origin + u.pathname.replace(/\/{2,}/g, '/')).replace(/\/+$/, ''), origin: u.origin };
  } catch { /* not a URL: its own spelling */ }
  const base = s.replace(/\/+$/, '');
  // THE BUDGET IS WHERE THE FETCH GOES, NEVER A RAW SPELLING (kanban #2013, #1876, #1531 skeptic 3, #1489): a spelling with a fragment,
  // a query or a user ("http://evil#1" ... "http://evil#63", "http://evil?x", "http://u@evil") was not folded above and fell back to
  // its raw string as its "origin" - 64 of them took 64 budgets, though fetch asks the one seat http://evil for every one, and the
  // made-up locks they named outranked the honest seats' real lock. The origin is the one of the URL actually requested (resolved
  // against the page as fetch does); a spelling with no such origin (not a URL, data:, ...) names no lock that counts
  let origin;
  try { origin = new URL(`${base}/stake-lock`, globalThis.location && globalThis.location.href || undefined).origin; } catch { origin = undefined; }
  return { base, origin: origin && origin !== 'null' ? origin : undefined };
};
export async function findLock({ roundId, playerPubkey, nodes, fetcher = fetch } = {}) {
  const refund = toHex(refundKeyOf(playerPubkey));
  // WHO ANSWERED: the list carries how many signer nodes were asked, answered and named a lock, and each
  // one's reply in short - an empty list nobody answered is not "no lock".
  const asked = [];
  { const seen = new Set();
    for (const node of nodes || []) { const at = seatBaseOf(node); if (!seen.has(at.base)) { seen.add(at.base); asked.push({ node, ...at }); } } }
  // EVERY SIGNER NODE AT ONCE (kanban #593: one after another, 35 nodes and dead ones among them, a look took minutes and the
  // collect never reached the round owed): the answers in the nodes' order
  const answers = await Promise.all(asked.map(async ({ node, base, origin }) => {
    const name = String(node).replace(/^https?:\/\//, '').slice(0, 40);
    try {
      const r = await fetcher(`${base}/stake-lock?round=${toHex(roundId)}&refund=${refund}`, { signal: AbortSignal.timeout(SEAT_READ_MS) });
      if (!r.ok) return { said: `${name} ${r.status}`, got: [] };
      const raw = await readJsonUpTo(r, SEAT_ANSWER_BYTES_MAX);   // kanban #3834
      // ONE SEAT'S MALFORMED ANSWER STAYS ITS OWN (kanban #1489, audit WF1489 CLIENT-1): `{}` or `[null]` from one seat threw for the
      // whole look, outside this try, and every honest seat's lock was dropped - no payout, stake or refund collected while it answered so.
      // A seat's answer must be a list; an item that is not a lock (an object, a txid:index outpoint, fields the lock client reads) is skipped
      if (!Array.isArray(raw)) return { said: `${name} malformed`, got: [] };
      const got = [];
      for (const l of raw) {
        // EVERY FIELD USED LATER IS CHECKED HERE, IN THIS SEAT'S OWN TRY (kanban #1671, refute of #1489 CLIENT-1): an outpoint or entryId
        // String() cannot convert ({"toString":0,"valueOf":0}) threw in the merge key below, outside any try, and dropped every honest
        // seat's lock. The outpoint must be text, the entryId absent or text; the merge key is built here from the checked values
        if (!l || typeof l !== 'object' || typeof l.outpoint !== 'string' || !/^[0-9a-f]{64}:\d+$/.test(l.outpoint)) continue;
        if (l.entryId !== undefined && l.entryId !== null && typeof l.entryId !== 'string') continue;
        const [txid, outIdx] = l.outpoint.split(':');
        let lock, key;
        try {
          lock = { outpoint: { txid: fromHex(txid), outIdx: BigInt(outIdx) }, fields: lockFieldsFromJson(l.fields), entryId: l.entryId, ...(l.refused === true ? { refused: true } : {}) };
          key = `${l.outpoint}|${JSON.stringify(l.fields)}|${(l.entryId || '').toLowerCase()}`;
        } catch { continue; }
        // ONLY A LOCK THAT REFUNDS TO THIS PLAYER (kanban #4209, audit #4138; #1238's rule): one seat named another player's real held lock beside
        // the winner's, no seat could give a forfeit of it, and the winner's stake owed by forfeit read 'waiting' and could not be redeemed
        if (toHex(lock.fields.refundPk) !== refund) continue;
        got.push({ key, lock });
        if (got.length >= LOCKS_PER_SEAT) break;   // kanban #1531: no more of one seat's answer counts
      }
      return { said: `${name} ${got.length}`, got, node, base, origin };
    } catch (e) { return { said: `${name} ${String(e && e.message || e).slice(0, 40)}`, got: [] }; }
  }));
  const said = answers.map((a) => a.said);
  // WHAT ONE SEAT CAN ADD IS BOUNDED (kanban #1531, audit #1489 r2 client-3): one seat answered thousands of made-up locks under the
  // player's refund key, every one was kept, and the collect asked each a forfeit of every seat in turn (redeemStake) or a lockStatus of
  // the federation (heldByGuardians) - hours of requests. A seat's first LOCKS_PER_SEAT entries count, taken round-robin over the seats
  // (each seat's first lock before any seat's second), and the whole list stops at LOCKS_FOUND_MAX
  // EVERY SEAT'S VERSION OF AN OUTPOINT, NOT ONLY THE FIRST (kanban #1273, audit 4 #1257 seats-5): one seat listed first answered the real
  // outpoint with a field changed (or a made-up entry id), and the honest copies were dropped - the stake read "gone" for good, or waited for
  // its expiry. Each distinct version is kept; the federation's stored contract (heldByGuardians) and the forfeit check pick the real one
  // (kanban #1671) each version's key is built inside its seat's own try above: nothing here can throw for the whole look
  // THE BUDGET IS THE HOST'S, NOT THE LIST ENTRY'S (kanban #1876, #1531 skeptic 2): one operator behind one host named 64 path-prefixed
  // "seats" (or one seat under 64 spellings) ahead of the honest seats, each took a round-robin slot, and LOCKS_FOUND_MAX cut the player's
  // real lock off the list - redeemStake and refundStake then worked only on made-up locks. All the seats of one origin now share one
  // LOCKS_PER_SEAT budget of distinct locks (taken round-robin over that origin's seats)
  const byOrigin = new Map();
  for (const a of answers) if (Array.isArray(a.got) && a.got.length && a.origin !== undefined) {
    if (!byOrigin.has(a.origin)) byOrigin.set(a.origin, []);
    byOrigin.get(a.origin).push(a);
  }
  const named = new Map();   // key -> { lock, origins, seats, rank }
  const perOrigin = [];
  for (const [origin, seats] of byOrigin) {
    const keys = [];
    for (let i = 0; i < LOCKS_PER_SEAT; i++) for (const a of seats) {
      if (i >= a.got.length) continue;
      const { key, lock } = a.got[i];
      if (!keys.includes(key)) { if (keys.length >= LOCKS_PER_SEAT) continue; keys.push(key); }
      if (!named.has(key)) named.set(key, { lock, origins: new Set(), seats: new Set(), rank: Infinity });
      if (lock.refused) named.get(key).lock.refused = true;
      named.get(key).origins.add(origin); named.get(key).seats.add(a.base);
    }
    perOrigin.push(keys);
  }
  // each origin's first lock before any origin's second (kanban #1531)
  let rank = 0;
  for (let i = 0; i < LOCKS_PER_SEAT; i++) for (const keys of perOrigin) if (i < keys.length && named.get(keys[i]).rank === Infinity) named.get(keys[i]).rank = rank++;
  // A LOCK SEVERAL HOSTS AGREE ON IS NOT CUT FOR ONE HOST'S INVENTIONS (kanban #1876): the locks most distinct origins name come first
  // (then most distinct seats, then the round-robin order), and only then does the list stop at LOCKS_FOUND_MAX. To push out a lock k
  // origins name, made-up locks would need more than k origins each on all 64 slots - more than 8k hosts of the round's own node list
  const ranked = [...named.values()].sort((x, y) => (y.origins.size - x.origins.size) || (y.seats.size - x.seats.size) || (x.rank - y.rank));
  const out = ranked.slice(0, LOCKS_FOUND_MAX).map((x) => x.lock);
  out.asked = asked.length;
  out.answered = said.filter((x) => /\s\d+$/.test(x) && !/\s[45]\d\d$/.test(x)).length;
  out.said = said;
  // WHICH SEATS ANSWERED (kanban #1355, audit 4 fixesB-6 / CLIENT-5): a "none" counts only the round's own seats' answers
  out.answeredBy = answers.filter((a) => a.node !== undefined).map((a) => String(a.node).replace(/\/+$/, ''));
  return out;
}

/**
 * AN ARENA LOCK GOES BACK THROUGH ITS OWN CALL (protocol 27, kanban #1044 B1, ruling #1131 3): the guardians hold its fields, and
 * it is spent by its witness - the named signers' forfeit `{ kind: 'cancel', signers, signature }` or, from its expiration,
 * `{ kind: 'refund' }` - with the player's key through the lock client's arenaRedeem. A stock lock keeps refund / redeem.
 * The answer is the stock calls' shape (accepted, txid, error, balances, stored_before/after).
 */
export const isArenaLock = (fields) => !!(fields && fields.arena === true);
export async function arenaTakeBack(client, outpoint, witness, playerSecret) {
  if (!client || typeof client.arenaRedeem !== 'function')
    throw new Error('this lock client cannot take an Arena lock back (it has no arenaRedeem): the round locked to an Arena lock, which only the 2.0 lock client spends');
  return JSON.parse(await client.arenaRedeem(toHex(outpoint.txid), Number(outpoint.outIdx), JSON.stringify(witness), toHex(playerSecret)));
}
const lockStatusOf = (client, fields, txid, outIdx) => (isArenaLock(fields) ? client.arenaLockStatus(txid, outIdx) : client.lockStatus(txid, outIdx));
/** DID THIS BROWSER COLLECT OF A ROUND (kanban #6892)? Its own history says so, a credit still on its way too. `what` 'payout' or 'stake'. */
export function collectedHere(storage, federationId, roundIdHex, what) {
  const mine = (r) => !!r && String(r.round).toLowerCase() === String(roundIdHex).toLowerCase() && (r.kind === 'winnings' || (what !== 'payout' && r.kind === 'refund'));
  if (ledgerRows(storage, federationId).some(mine)) return true;
  return pendingCreditKeys(storage, federationId).some((k) => { try { return mine(JSON.parse(storage.getItem(k)).row); } catch { return false; } });
}
/** IS THE EXPIRY OF A LOCK OF THIS KEY PAST (kanban #6892)? By the federation's own block count: only from then on its owner alone could have taken it. `kept` savedLock's answer, or
 *  null: the locks the seats name. */
export async function lockExpired({ client, kept = null, roundId, playerPubkey, nodes, fetcher = fetch }) {
  const l = kept && kept.lock ? kept.lock : (await findLock({ roundId, playerPubkey, nodes, fetcher }))[0];
  if (!l) return false;
  const st = JSON.parse(await lockStatusOf(client, l.fields, toHex(l.outpoint.txid), Number(l.outpoint.outIdx)));
  return Number(st && st.block_count) >= Number(l.fields.expiration);
}
/** A STAKE THAT IS GONE, HANDED BACK OR LOST (kanban #6892)? The seats keep the forfeit they signed for one they handed back: true when one of them verifies for a lock of this key. */
export async function stakeWasReturned({ roundId, playerPubkey, nodes, curve, LockClient = null, fetcher = fetch }) {
  const contractIdOf = contractIdVia(LockClient);
  for (const l of (await findLock({ roundId, playerPubkey, nodes, fetcher })).slice(0, 4)) {
    const check = forfeitCheck({ curve, fields: l.fields, contractIdOf });
    if (check && l.entryId && (await forfeitOf({ roundId, entryId: l.entryId, nodes, fetcher, named: isArenaLock(l.fields), check })).ok) return true;
  }
  return false;
}
/** A KEPT LOCK STILL IN THE FEDERATION: what of it comes back by itself, and when (kanban #6892). `kept` savedLock's answer -> { msat, block, now } (its last expiry and the
 *  federation's block count) or null when none of it is held any more. Nothing is spent. */
export async function lockBackOf(client, kept) {
  return locksBackOf(client, kept && kept.lock ? [kept.lock, kept.lock.feeLock].filter(Boolean) : []);
}
/** THE SAME OF THE LOCKS THE SEATS NAME (kanban #6892), for a browser that did not make them: only those the federation holds under the very contract their fields make. */
export async function namedLockBackOf(client, { roundId, playerPubkey, nodes, LockClient = null, fetcher = fetch }) {
  const real = await heldByGuardians(client, [...await findLock({ roundId, playerPubkey, nodes, fetcher })], contractIdVia(LockClient));
  return locksBackOf(client, [...new Map(real.map((l) => [`${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`, l])).values()]);
}
async function locksBackOf(client, locks) {
  let msat = 0n, block = 0, now = 0;
  for (const l of locks) {
    const st = JSON.parse(await lockStatusOf(client, l.fields, toHex(l.outpoint.txid), Number(l.outpoint.outIdx)));
    if (!st || !st.stored) continue;
    msat += BigInt(l.fields.amountMsat); block = Math.max(block, Number(l.fields.expiration)); now = Number(st.block_count);
  }
  return msat > 0n ? { msat, block, now } : null;
}
// the contract id the guardians hold at a lock's outpoint (a forfeit's message, kanban #1163), or null when no wallet can ask
async function storedIdAt(client, l) {
  if (!client || !l || !l.outpoint) return null;
  try { const st = JSON.parse(await lockStatusOf(client, l.fields, toHex(l.outpoint.txid), Number(l.outpoint.outIdx))); return st && st.stored ? String(st.stored.contract_id || '') : null; } catch { return null; }
}
// a stock lock's contract id computed by the lock client's own code (its static outgoingContractId), when the lock client has it
const contractIdVia = (LockClient) => (LockClient && typeof LockClient.outgoingContractId === 'function'
  ? (f) => LockClient.outgoingContractId(JSON.stringify(lockFieldsToJson(f))) : null);
// THE LOCKS THE GUARDIANS HOLD, OF THE ONES THE SEATS NAME (kanban #1238, audit 2 CLIENT-1): findLock is the union of every seat's answer,
// and one seat's invented lock (its own claim key, a made-up outpoint) was forfeited in place of the real one - the stake read "owed by
// forfeit" for good and its expiry refund was never asked. A named lock counts only when the federation holds it at its outpoint under the
// id its fields compute (a stock lock, when the lock client can compute one). Without a wallet nothing can be asked: the list stands as named.
// NOT READ IS NOT "NOT HELD" (kanban #8061): a lock whose status call failed, or whose answer is no JSON or has no block count, is left out of the
// list and counted in its `unread` (0 when every lock was read): an empty list is "none is held" only when `unread` is 0.
async function heldByGuardians(client, locks, contractIdOf = null) {
  if (!client) return Object.assign([...(locks || [])], { unread: 0 });
  const out = Object.assign([], { unread: 0 });
  for (const l of locks || []) {
    if (!l || !l.outpoint || !l.fields) continue;
    // a wallet with no read of a lock's status cannot be asked: the lock stands as named, as with no wallet
    if (typeof (isArenaLock(l.fields) ? client.arenaLockStatus : client.lockStatus) !== 'function') { out.push(l); continue; }
    let st = null; try { st = JSON.parse(await lockStatusOf(client, l.fields, toHex(l.outpoint.txid), Number(l.outpoint.outIdx))); } catch { st = null; }
    if (!st || st.block_count == null || !Number.isFinite(Number(st.block_count))) { out.unread++; continue; }
    if (!st.stored) continue;
    if (typeof contractIdOf === 'function' && !isArenaLock(l.fields)) {
      let c = null; try { c = String(contractIdOf(l.fields) || '').toLowerCase(); } catch { c = null; }
      const stored = String(st.stored.contract_id || '').toLowerCase();
      if (/^[0-9a-f]{64}$/.test(c) && /^[0-9a-f]{64}$/.test(stored) && c !== stored) continue;
    }
    // AN ARENA LOCK COUNTS ONLY UNDER THE ID ITS FIELDS COMPUTE (kanban #4679, audit wf20 d1-page-settle-2, way around #4209): the refund key
    // #4209 filters on is the one in the fields THE SEAT wrote, and this check was made for stock locks alone - one seat named another player's
    // stored Arena lock outpoint with its refundPk rewritten to the winner's key, and it counted as held: its forfeit never verified, its amount
    // read 'waiting' and after its expiry a refund the guardians refuse was asked on every pass. The page computes an Arena lock's id itself
    // (arenaLockContractId), so the stored id vouches for its refund key and amount; fields that compute no id, or another one, are not held
    if (isArenaLock(l.fields)) {
      let c = null; try { c = toHex(arenaLockContractId(l.fields)).toLowerCase(); } catch { c = null; }
      if (c !== String(st.stored.contract_id || '').toLowerCase()) continue;
    }
    out.push(l);
  }
  return out;
}

/**
 * THE PLAYER'S REFUND, FROM THE SEED ALONE (§23.2: the default path - nobody
 * acts, the lock expires, the player's key takes it back). The seed gives the
 * round's player key and the lock client's secret; the signer nodes say where the lock
 * is; a fresh wallet under the seed's secret spends it with the player's key.
 * The guardians refuse it before the lock's expiration - reported, not thrown.
 */
export async function refundStake({ round, roundId, invite, seed, curve, LockClient, storage, nodes, fetcher = fetch,
  onStep = () => {}, order = 0 } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so its stake is not a lock');
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  onStep('asking the seats where this seed\'s lock is');
  const locks = await findLock({ roundId, playerPubkey: player.pubkey, nodes, fetcher });
  if (!locks.length) throw new Error('no seat knows a stake lock that refunds to this seed\'s key in this round');
  const secret = lockSecretFor(seed, roundId);
  const store = storage ? lockStoreFor(storage, roundId, secret) : unkeptLockStore();
  onStep('joining the federation');
  const client = await LockClient.join(invite, toHex(round.federationId), toHex(secret), store);
  // ONLY THE VERSIONS THE FEDERATION HOLDS (kanban #1273): findLock keeps every seat's version of an outpoint; a changed one is not refunded
  // (asked only when two seats named one outpoint differently: one version per outpoint is refunded as before, no status read added)
  let held = locks;
  const at = (l) => `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`;
  if (new Set(locks.map(at)).size < locks.length) { try { const h = await heldByGuardians(client, locks, contractIdVia(LockClient)); if (h.length) held = h; } catch { held = locks; } }
  const refunds = [];
  for (const l of held) {
    onStep('refunding the lock');
    const said = isArenaLock(l.fields)
      ? await arenaTakeBack(client, l.outpoint, { kind: 'refund' }, player.secret)
      : JSON.parse(await client.refund(toHex(l.outpoint.txid), Number(l.outpoint.outIdx),
        JSON.stringify(lockFieldsToJson(l.fields)), toHex(player.secret)));
    refunds.push({ outpoint: l.outpoint, ...said });
  }
  return { client, refunds };
}

/**
 * THE COMMITTEE'S FORFEIT OF THIS PLAYER'S LOCK, from the signer nodes (GET /forfeit,
 * W5b): a BIP-340 signature by the round's claim key over the lock's contract
 * id, made only for a qualifier after the window. The first signer node that has it
 * answers; a loser's is refused by every signer node, with the signer nodes' reasons. The
 * lock client checks it under the contract (and the guardians again) - a signer node
 * that answers with bytes that are not the forfeit gets nothing through.
 */
// `lock`: 'stake', or 'fee' - a market order's fee lock, which the seats return whole for an order the book
// never filled and claim at resolution for one it did
// `named`: the lock is an Arena lock (protocol 27): its forfeit names its signers (`signers`, t distinct seat indices ascending,
// ruling #1131 3), and an answer without them is not taken - the next signer node is asked
// `check` (kanban #1163, forfeitCheck): an answer whose signature does not verify here is no forfeit - the next signer node is asked
// EVERY SEAT AT ONCE, ONE ASK PER SOURCE (kanban #3745, audit client-a8-2-1; the #3060 bound of handRefusedLock): the seats were asked one
// after another, SEAT_READ_MS each, and only exact spellings were folded - a link naming one box under nine paths that takes GET /forfeit and
// never answers held every look of the record 9 x 15 s, past COLLECT_RECORD_MS, on every pass: the stake owed by forfeit never came back by
// itself, not even after its expiry. Now each seat URL (its spellings with and without trailing slashes once) is asked at once, each bounded by
// SEAT_READ_MS, so one ask of the forfeit takes at most SEAT_READ_MS however many paths the link names. With `check`, the first answer that
// verifies is the forfeit (whoever gave it: the signature is checked here, and the others are let go); without one, the first in the list's
// order that answered, as before.
// `sig` (kanban #7819): a refused lock goes back only on the ask of the key it returns to (lock-return.js); every other return is asked without one
export async function forfeitOf({ roundId, entryId, nodes, fetcher = fetch, lock = 'stake', named = false, check = null, sig = null } = {}) {
  const verified = async (j) => { if (typeof check !== 'function') return true; const v = await check(j); return v !== false; };
  const done = new AbortController();
  const signal = () => (AbortSignal.any ? AbortSignal.any([done.signal, AbortSignal.timeout(SEAT_READ_MS)]) : AbortSignal.timeout(SEAT_READ_MS));
  const seats = [];
  { const seen = new Set(); for (const n of nodes || []) { const k = String(n).replace(/\/+$/, ''); if (!seen.has(k)) { seen.add(k); seats.push(n); } } }   // the first spelling asks
  let settle = null;
  const first = new Promise((ok) => { settle = ok; });
  const asks = seats.map(async (node) => {
    try {
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/forfeit?round=${toHex(roundId)}&entry=${entryId}${lock === 'fee' ? '&lock=fee' : ''}${sig ? `&sig=${sig}` : ''}`, { signal: signal() });
      if (!r.ok) return { said: `${node}: ${r.status} ${(await reasonUpTo(r)).trim()}` };   // kanban #3946: its reason read to a bound
      const j = await readJsonUpTo(r, SEAT_ANSWER_BYTES_MAX);   // kanban #3834
      if (!/^[0-9a-f]{128}$/.test(String(j.signature))) return { said: `${node}: answered no signature` };
      let got;
      if (named) {
        const s = j.signers;
        const ok = Array.isArray(s) && s.length > 0 && s.every((i, k) => Number.isInteger(i) && i >= 0 && i < 7 && (k === 0 || i > s[k - 1]));
        if (!ok) return { said: `${node}: an Arena lock's forfeit names its signers, and this one does not` };
        if (!(await verified(j))) return { said: `${node}: its forfeit's signature does not verify` };
        got = { ok: true, signature: j.signature, contractId: j.contractId, signers: s.slice(), from: node };
      } else {
        if (!(await verified(j))) return { said: `${node}: its forfeit's signature does not verify` };
        got = { ok: true, signature: j.signature, contractId: j.contractId, claimPk: j.claimPk, from: node };
      }
      if (typeof check === 'function') settle(got);
      return { got };
    } catch (e) { return { said: `${node}: ${e.message}` }; }
  });
  const all = Promise.all(asks).then((said) => {
    const got = said.find((x) => x.got);
    return got ? got.got : null;
  });
  try {
    const got = await Promise.race([first, all]);
    if (got) return got;
    const said = await Promise.all(asks);
    const refused = said.map((x) => x.said).filter(Boolean);
    return { ok: false, why: `no seat gave a forfeit of this lock: ${refused.join('; ')}`, refused };
  } finally { done.abort(); }
}

/**
 * THE PLAYER'S REDEEM OF A FORFEITED LOCK, FROM THE SEED ALONE (§23.2 row 1:
 * "the player's own client redeems it, and only the player can"). The seed
 * gives the round's player key and the lock client's secret; the signer nodes say
 * where the lock is and give the committee's forfeit; a fresh wallet under the
 * seed's secret spends the lock with the player's key.
 */
export async function redeemStake({ round, roundId, invite, seed, curve, LockClient, storage, nodes, fetcher = fetch,
  client: given = null, onStep = () => {}, order = 0, joining = false } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so its stake is not a lock');
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  onStep('asking the seats where this seed\'s lock is');
  const named = await findLock({ roundId, playerPubkey: player.pubkey, nodes, fetcher });
  if (!named.length) throw new Error('no seat knows a stake lock that refunds to this seed\'s key in this round');
  // EVERY NAMED LOCK'S FORFEIT FIRST, nothing asked of the lock client when none is given (a loser's page); then only the locks the federation
  // holds are redeemed, each with its forfeit checked again against the id stored at its outpoint (kanban #1238: one seat's invented lock,
  // listed first and forfeited by that seat, stood in for the real one and the real one's refused forfeit threw for ever)
  // ALL NAMED LOCKS' FORFEITS ASKED AT ONCE (kanban #4369, audit #4138 client a10-1-1, gap in #1531/#3745): one after another, one seat's 8
  // made-up locks whose GET /forfeit it never answers held the redeem 8 x SEAT_READ_MS (120 s) - past COLLECT_RECORD_MS on every pass. At once,
  // the asks take one SEAT_READ_MS however many locks a seat names (at most LOCKS_PER_SEAT each, findLock)
  onStep('asking the seats for the forfeit of the lock');
  const ask = askerOf({ round, roundId, player, curve, storage, nodes, fetcher, joining });
  const asked = await Promise.all(named.map(async (l) => ({ lock: l, forfeit: await returnOf({ ask, lock: l, roundId, nodes, fetcher,
    check: forfeitCheck({ curve, fields: l.fields, contractIdOf: contractIdVia(LockClient) }) }) })));
  if (!asked.some((a) => a.forfeit.ok)) throw new Error(asked[0].forfeit.why);
  const secret = lockSecretFor(seed, roundId);
  const store = storage ? lockStoreFor(storage, roundId, secret) : unkeptLockStore();
  // THE WALLET THE PAYOUT WAS JUST COLLECTED INTO, when there is one (6d): one client over the tab's store, not a second opened beside it
  if (!given) onStep('joining the federation');
  const client = given || await LockClient.join(invite, toHex(round.federationId), toHex(secret), store);
  const cid = contractIdVia(LockClient || (client && client.constructor));
  const locks = await heldByGuardians(client, named, cid);
  if (!locks.length) throw new Error(locks.unread > 0 ? 'the federation could not be read, try again' : 'the federation holds none of the locks the seats name for this seed in this round');
  // ONE VERIFIED FORFEIT PER OUTPOINT, FROM ANY OF ITS VERSIONS, AND EACH OUTPOINT REDEEMED ONCE (kanban #1872, refute #2 of #1489 CLIENT-1, as
  // lookOwed reads it since #1273): a stranger seat of the lobby's list naming the real lock under a made-up entryId was a second held "version"
  // with no forfeit, and its refused forfeit threw on every collect, for good - past the lock's expiry too, since the look still said owed by forfeit.
  // A version without a verified forfeit is passed over; only an outpoint none of whose versions has one throws
  const at = (l) => `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`;
  const byOutpoint = new Map();
  for (const l of locks) { if (!byOutpoint.has(at(l))) byOutpoint.set(at(l), []); byOutpoint.get(at(l)).push(l); }
  const forfeits = [], waiting = [];
  for (const versions of byOutpoint.values()) {
    let why = null;
    let took = null;
    for (const l of versions) {
      const a = asked.find((x) => x.lock === l);
      if (!a || !a.forfeit.ok) { why = why || (a ? a.forfeit.why : 'no forfeit asked of this lock'); continue; }
      const check = forfeitCheck({ curve, fields: l.fields, storedId: await storedIdAt(client, l), contractIdOf: cid });
      if (check && check(a.forfeit) === false) { why = why || 'the forfeit given for this lock does not verify against the contract the federation holds at its outpoint'; continue; }
      took = { lock: l, forfeit: a.forfeit };
      break;
    }
    if (!took) { waiting.push({ outpoint: at(versions[0]), why: why || 'no seat gave a forfeit of this lock' }); continue; }
    forfeits.push(took);
  }
  // ONE LOCK WITHOUT A FORFEIT NO LONGER HOLDS BACK THE OTHERS (kanban #4322, audit #4138 n90-fixbypass-entry-1): every field of a winner's
  // stake lock but its outpoint is public, so a stranger locked 1 sat at a new outpoint under them, handed it to one seat's POST /refused-lock,
  // and its forfeit - never given - threw the whole redeem, the winner's own lock with it, until the stranger's chosen expiry. Each outpoint
  // with a standing forfeit is redeemed; the others are said (`waiting`) and come back by the refund key at their expiry. None standing throws.
  if (!forfeits.length) throw new Error(waiting.length ? waiting[0].why : 'no lock the federation holds has a forfeit');
  // AND THE ORDER'S FEE LOCK (measured 2026-10-11 by the bots on the regtest Up/Down market: an order the book
  // never filled came back without its 1 % - 54,450 of 55,000 msat, 55,440 of 56,000 - because only stake locks were ever
  // looked up). The tab's own record of it (this order's saved lock, under its own key); the seats give its forfeit only
  // when the order was not filled (or was cancelled, or the market refunded) - a fee they claim at resolution is refused,
  // and left alone.
  const kept = storage ? savedLock(storage, { roundId, playerPubkey: player.pubkey }) : null;
  let fee = kept && kept.lock && kept.lock.feeLock;
  // the fee lock's forfeit asked under the entry of a stake version whose own forfeit verified (kanban #1872): never a stranger's made-up entryId
  let feeEntry = forfeits.map((x) => x.lock).find((l) => l.entryId) || null;
  if (!fee) {   // no record of it here: the seats name it, under an entry that is this player's (kanban #7978)
    const named = await namedFeeLock({ roundId, player, nodes, fetcher, client, contractIdOf: cid, hint: feeEntry && feeEntry.entryId });
    if (named.fee) { fee = named.fee; feeEntry = { entryId: named.entryId }; }
  }
  if (fee && feeEntry) {
    onStep('asking the seats for the forfeit of the fee lock');
    const f = await feeReturnOf({ ask, entryId: feeEntry.entryId, fee, roundId, nodes, fetcher,
      check: forfeitCheck({ curve, fields: fee.fields, contractIdOf: contractIdVia(LockClient) }) });
    if (f.ok) forfeits.push({ lock: { outpoint: fee.outpoint, fields: fee.fields, entryId: feeEntry.entryId, fee: true }, forfeit: f });
  }
  // (the wallet the payout was just collected into, when there is one (6d): one client over the tab's store, not a second opened beside it)
  const redeems = [];
  for (const { lock: l, forfeit: f } of forfeits) {
    onStep('redeeming the lock');
    const said = isArenaLock(l.fields)
      ? await arenaTakeBack(client, l.outpoint, { kind: 'cancel', signers: f.signers, signature: f.signature }, player.secret)
      : JSON.parse(await client.redeem(toHex(l.outpoint.txid), Number(l.outpoint.outIdx),
        JSON.stringify(lockFieldsToJson(l.fields)), f.signature, toHex(player.secret)));
    redeems.push({ outpoint: l.outpoint, forfeitFrom: f.from, ...(l.fee ? { fee: true } : {}), ...said });
  }
  // (`unread`: the locks the federation could not be read about, 0 when all were read - they are neither redeemed nor in `waiting`, kanban #8061)
  return { client, redeems, waiting, unread: locks.unread };
}

/**
 * THE ROUND'S SETTLEMENT AS THE SIGNER NODES HOLD IT (GET /lock-settlement, W4): the
 * settlement the guardians ACCEPTED - its txid and what it moved. The
 * guardians check every payout again when it is spent, so a signer node that lies here
 * points at nothing this key can take.
 * ONE SEAT'S WORD NEVER FINALISES IT (kanban #1163): `needed` seats must answer the same txid and the same payouts for the answer to say
 * who is paid (`agreeing`); short of that, an answer that pays `payee` is still handed back (`short`: the federation checks it at the spend),
 * and one that pays it nothing is no answer - a seat omitting the player made the payout "none" and the round final. When `needed` seats
 * agree, their settlement is the answer, whatever a lone seat says.
 */
// a settlement's payout list as the page reads it (kanban #1489): each an object with a string pk and an integer msat
// (kanban #1671) and a kind that is text or absent, and an msat that is text or a number: nothing String() could throw on is kept
const wellFormedPayouts = (payouts) => Array.isArray(payouts) && payouts.every((p) => p && typeof p === 'object'
  && typeof p.pk === 'string' && (p.kind === undefined || p.kind === null || typeof p.kind === 'string')
  && (typeof p.msat === 'string' || typeof p.msat === 'number') && /^\d+$/.test(String(p.msat)));
// a settlement's txid as the page reads it (kanban #1671): 64 hex characters, or the answer is not counted
const wellFormedTxid = (txid) => typeof txid === 'string' && /^[0-9a-f]{64}$/i.test(txid);
// A SEAT'S PAYOUTS AS THE PAGE READS THEM (kanban #2014, refute #3 of #1489 CLIENT-1): the same values the settlement's group key is
// built from - an absent kind is 'qualifier', the pk lower case, the msat text. A group answers with its first member's copy; a seat
// listed first that left the kinds out joined the honest group under the same key and its copy made the winner's payout "none" (final).
// Every consumer reads this normalised copy, so whichever member stands for the group reads the same.
const payoutKind = (p) => p.kind || 'qualifier';
const normalPayouts = (payouts) => payouts.map((p) => ({ ...p, kind: payoutKind(p), pk: p.pk.toLowerCase(), msat: String(p.msat) }));
// the player's payout in a settlement (kanban #2014): its kind read as the group key reads it
const isQualifierTo = (p, pk) => payoutKind(p) === 'qualifier' && String(p.pk).toLowerCase() === String(pk).toLowerCase();
// ONE SEAT PER BOX, HOWEVER THE LINK SPELLS IT (kanban #3350, audit client-a6-1-1, high): http://liar.test, http://liar.test/ and
// http://liar.test// were three "seats" - their unsigned ACCEPTED settlement outvoted the round's two honest seats and the winner's payout
// read "none". A seat is its origin and first path segment (join.js sourceKey: seats behind one proxy differ by path); the first spelling asks.
export const distinctSeats = (nodes) => {
  const seen = new Set(), out = [];
  for (const n of nodes || []) { const k = sourceKey(String(n)) || String(n).replace(/\/+$/, ''); if (!seen.has(k)) { seen.add(k); out.push(n); } }
  return out;
};
// WHAT A NODE LIST'S UNPROVEN NAMES ARE WORTH (kanban #4542, audit wf20 d0-page-settle-1, the #3593/#4351 gap on GET /lock-settlement): seatsOf
// asks for proofs only where a host has several URLs, so one box under three DNS NAMES (liar1/2/3.test: wildcard DNS) was three host: seats,
// none proving a key of the round, and their unsigned ACCEPTED settlement that left the winner out outvoted the round's two seats - the payout
// read "none", final. The round names its n node keys (`keys`): at most n of the seats are the round's, so where more seats answer the list
// than that, the unproven seats beyond n are counted out of every group (#3593's addressesForShare, seat side): a group's seats are its seats
// that proved a key of the round, and its unproven ones less those beyond n. A seat proving a key counts as before; without keys, as before.
// Where the list names more hosts than the round has keys, every URL is asked for its proof (seatsOf `ask`), so the round's own seats prove
// themselves and keep their full vote; a list of at most n hosts is asked as before.
const roundKeyCount = (keys) => new Set((Array.isArray(keys) ? keys : []).map((k) => { try { return (typeof k === 'string' ? k : toHex(k)).toLowerCase(); } catch { return ''; } }).filter(Boolean)).size;
const askProofs = (nodes, keys) => { const n = roundKeyCount(keys); return n > 0 && new Set(distinctSeats(nodes).map(hostOf)).size > n; };
const seatWeigher = (seats, keys) => {
  const n = roundKeyCount(keys);
  const proven = seats.filter((s) => s.key).length, unproven = seats.length - proven;
  const beyond = n ? Math.max(0, unproven - Math.max(0, n - proven)) : 0;
  // `isProven(a)`: the answer came from a seat that proved a key of the round
  return (g, isProven) => { const p = g.filter(isProven).length; return p + Math.max(0, g.length - p - beyond); };
};
// the caller's threshold was capped by the URLs asked (settlementAgreement); where those URLs are fewer seats, by the seats (kanban #3574) - by
// those they may be, so seats that are silent never lower it (kanban #7613)
const agreementAmong = (seats, nodes, needed) => {
  const need = Number(needed) || 1;
  return Math.max(1, seats.length < distinctSeats(nodes).length ? Math.min(need, seatsPossible(seats)) : need);
};
// ONE VOTE PER SEAT, NOT PER URL (kanban #3574, audit client-a7-1-1, the gap in #3350): http://liar.test/a, /b and /c of one box were still
// three seats (distinctSeats keeps path-distinct URLs, as the live seats differ by path) and their unsigned ACCEPTED settlement outvoted the
// round's two. Now the URLs of one host are one seat unless each proves a distinct node key of the round (`keys`: round.nodes; `verify`: the
// page's curve.verify) at GET /identity?nonce= (seat-identity.js seatsOf); a seat with several URLs is asked at each and counts once, and
// not at all when they disagree. The threshold is capped by those seats, not by URLs.
// `advertised` (kanban #3730): the addresses the census adverts name per key (seat-identity.js; by default the ones this page checked) - a
// key proven elsewhere is a relay, not that seat.
// `bound` (kanban #3800): the round is of protocol 34+ - a URL proves a key only with a proof bound to its host (seatProofs sets it).
export async function settlementOf({ roundId, nodes, fetcher = fetch, needed = 1, payee = null, keys = [], verify = null, advertised, bound = false } = {}) {
  const seats = await seatsOf(nodes, { keys, verify, fetcher, advertised, bound, ask: askProofs(nodes, keys) });   // kanban #4542
  // EVERY SIGNER NODE AT ONCE (kanban #593)
  const asked = seats.flatMap((seat) => seat.urls.map((node) => ({ seat, node })));
  const answers = await Promise.all(asked.map(async ({ node }) => {
    try {
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/lock-settlement?round=${toHex(roundId)}`, { signal: AbortSignal.timeout(SEAT_READ_MS) });
      if (!r.ok) return { said: `${node}: ${r.status}` };
      const j = await readJsonUpTo(r, SEAT_ANSWER_BYTES_MAX);   // kanban #3834
      if (j && j.state === 'ACCEPTED' && j.moved && Array.isArray(j.moved.payouts)) {
        // EVERY PAYOUT WELL FORMED, OR THE ANSWER IS NOT COUNTED (kanban #1489, audit WF1489 CLIENT-1): a `null` payout threw in keyOf for
        // every seat's answer, and the honest seats' agreeing settlement was lost with it
        if (!wellFormedPayouts(j.moved.payouts)) return { said: `${node}: malformed` };
        // A TXID THAT IS NOT TEXT IS THIS SEAT'S OWN MALFORMED ANSWER (kanban #1671, refute of #1489 CLIENT-1): `{"toString":0}` threw in
        // keyOf below, outside this try, for every seat's answer. The settlement's key is built here, inside this seat's try
        if (!wellFormedTxid(j.txid)) return { said: `${node}: malformed` };
        // (kanban #2014) normalised here, in this seat's try: the answer kept is the key's own values
        const payouts = normalPayouts(j.moved.payouts), txid = j.txid.toLowerCase();
        const key = `${txid}|${JSON.stringify(payouts.map((p) => [p.kind, p.pk, p.msat]))}`;
        return { ok: true, txid, moved: { ...j.moved, payouts }, from: node, key };
      }
      return { said: `${node}: ${j && typeof j.state === 'string' ? j.state : 'malformed'}` };
    } catch (e) { return { said: `${node}: ${e.message}` }; }
  }));
  // (kanban #3574) one answer per seat: the one its URLs agree on, none when they disagree
  const bySeat = new Map(seats.map((seat) => [seat, []]));
  asked.forEach((q, i) => bySeat.get(q.seat).push(answers[i]));
  const accepted = [], provenAnswers = new Set();
  for (const [seat, said] of bySeat) {
    const v = seatVoice(said, (a) => (a.ok ? a.key : null));
    if (v) { const x = { ...v, urls: said.filter((a) => a.ok).map((a) => a.from) }; accepted.push(x); if (seat.key) provenAnswers.add(x); }   // kanban #4542
    else if (said.some((a) => a.ok)) answers.push({ said: `${seat.urls[0]}: its URLs disagree on the settlement - no vote` });
  }
  // the same settlement: its txid and its payouts in their order (an output's index is its place in the list)
  // (kanban #1671) each answer's key was built in its own seat's try
  const groups = new Map();
  for (const a of accepted) { const k = a.key; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
  const ranked = [...groups.values()].sort((x, y) => y.length - x.length);
  const need = agreementAmong(seats, nodes, needed);
  const pays = (a) => !!payee && a.moved.payouts.some((p) => isQualifierTo(p, payee));
  // (kanban #4542) the unproven seats beyond the round's n node keys count for nothing
  const weigh = seatWeigher(seats, keys);
  const agreed = ranked.find((g) => weigh(g, (a) => provenAnswers.has(a)) >= need) || null;
  // `seats`: the seats that answered this settlement (kanban #1355): the round's own, whose word a stake's "none" may rest on
  const seatsOfGroup = (g) => g.flatMap((a) => a.urls.map((u) => String(u).replace(/\/+$/, '')));
  if (agreed) return { ...agreed[0], agreeing: agreed.length, needed: need, seats: seatsOfGroup(agreed) };
  const paying = ranked.find((g) => g.some(pays));
  if (paying) return { ...paying[0], agreeing: paying.length, needed: need, short: true, seats: seatsOfGroup(paying) };
  const said = answers.filter((a) => !a.ok).map((a) => a.said);
  if (ranked.length) return { ok: false, agreeing: ranked[0].length, needed: need,
    why: `only ${ranked[0].length} of the ${need} seats needed agree on this round's settlement yet${said.length ? ` (${said.join('; ')})` : ''}` };
  return { ok: false, agreeing: 0, needed: need, why: `no seat holds an accepted settlement of this round yet (${said.join('; ')})` };
}
// WHAT A SEAT PROVES ITSELF AGAINST (kanban #3574): the round's node keys and the page's BIP-340 verify, for settlementOf's seatsOf
const seatProofs = (round, curve) => ({ keys: Array.isArray(round && round.nodes) ? round.nodes : [], bound: bindsIdentity(round && round.protocolVersion),   // kanban #3800
  verify: curve && typeof curve.verify === 'function' ? (sig, msg, key) => { try { return !!curve.verify(sig, msg, key); } catch { return false; } } : null });
/** HOW MANY SEATS MUST AGREE ON A ROUND'S SETTLEMENT (kanban #1163): its settlement threshold, never more than the seats asked. */
export const settlementAgreement = (round, nodes = []) => {
  let t = 1; try { t = sharesNeededFor(round); } catch { t = 1; }
  return Math.max(1, Math.min(Number(t) || 1, distinctSeats(nodes).length || 1));   // seats, not spellings (kanban #3350)
};

/**
 * A FORFEIT IS BELIEVED ONLY WHEN IT VERIFIES HERE (kanban #1163: the first 128-hex answer was taken - a fake signature made the stake "owed
 * by forfeit", the redeem failed, it was tried for ever and the expiry refund was never reached). The message is the lock's contract id: an
 * Arena lock's computed here from its fields (and refused when the guardians hold another id at its outpoint), a stock lock's the id the
 * guardians hold there (`storedId`, or `contractIdOf(fields)`); the key the claim key - a stock lock's claim_pk, an Arena lock's BIP-327 KeyAgg
 * of the named signers' keys (each 02 || x, index order). Answers check(answer) -> true | false, or null when nothing can be checked here
 * (no curve, no id): then the lock client's own check at the spend is all there is.
 */
export function forfeitCheck({ curve, fields, storedId = null, contractIdOf = null } = {}) {
  if (!curve || typeof curve.verify !== 'function' || !fields) return null;
  const stored = /^[0-9a-f]{64}$/i.test(String(storedId || '')) ? String(storedId).toLowerCase() : null;
  return (j) => {
    let sig; try { sig = fromHex(String(j.signature)); } catch { return false; }
    if (sig.length !== 64) return false;
    if (isArenaLock(fields)) {
      if (typeof curve.combinePoints !== 'function') return null;
      const id = arenaLockContractId(fields);
      if (stored && stored !== toHex(id)) return false;
      const signers = Array.isArray(j.signers) ? j.signers : [];
      if (signers.length !== Number(fields.threshold) || signers.some((i) => !fields.claimKeys[i])) return false;
      const pks = signers.map((i) => Uint8Array.from([0x02, ...fields.claimKeys[i]]));
      const list = taggedHash('KeyAgg list', concatBytes(pks));
      const second = pks.find((pk) => toHex(pk) !== toHex(pks[0])) || null;
      let q;
      try { q = curve.combinePoints(pks.map((pk) => ({ point: pk, coefficient: second && toHex(pk) === toHex(second) ? 1n : taggedHash('KeyAgg coefficient', concatBytes([list, pk])) }))); } catch { return false; }
      return !!curve.verify(sig, id, q.slice(1));
    }
    let id = stored ? fromHex(stored) : null;
    if (!id && typeof contractIdOf === 'function') { try { const c = String(contractIdOf(fields)); if (/^[0-9a-f]{64}$/i.test(c)) id = fromHex(c); } catch { id = null; } }
    if (!id || !(fields.claimPk instanceof Uint8Array) || fields.claimPk.length !== 33) return null;
    return !!curve.verify(sig, id, fields.claimPk.slice(1));
  };
}
const concatBytes = (parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };

/**
 * THE WINNER COLLECTS ITS PAYOUT (6d, W4): the pre-expired payout contract the
 * signer nodes' one settlement made to this seed's key for this round, spent by Refund
 * under that key - open at once, and only that key can. A loser, or a player the
 * table pays nothing on top of their own stake, finds no payout and is told so;
 * nothing is asked of the lock client then. The winner's own stake comes back by
 * its forfeit (`redeemStake`).
 */
export async function redeemPayout({ round, roundId, invite, seed, curve, LockClient, storage, nodes, fetcher = fetch,
  client: given = null, onStep = () => {}, order = 0 } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so it has no payout contract');
  // A PAYOUT THIS TAB ALREADY COLLECTED is answered from the tab's note: after a
  // reload the contract is spent, and asking the federation again could only fail
  // every time the page asks.
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  const mine = toHex(refundKeyOf(player.pubkey));
  const noted = noteKeyOf(PAYOUT_NOTE, roundId, mine, order);
  try {
    const kept = storage && storage.getItem(noted);
    if (kept) return { ...JSON.parse(kept), amountMsat: BigInt(JSON.parse(kept).amountMsat), ok: true, final: true, kept: true };
  } catch { /* an unreadable note is no note */ }
  onStep('asking the seats for the round\'s settlement');
  const s = await settlementOf({ roundId, nodes, fetcher, needed: settlementAgreement(round, nodes), payee: mine, ...seatProofs(round, curve) });
  if (!s.ok) return { ok: false, final: false, why: s.why };
  const at = s.moved.payouts.findIndex((p) => isQualifierTo(p, mine));
  if (at < 0) return { ok: false, final: true, txid: s.txid, why: 'the round\'s settlement pays this seed\'s key nothing: no payout to collect' };
  const p = s.moved.payouts[at];
  const fields = { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: String(p.msat), claimPk: mine, refundPk: mine, expiration: 0 };
  const secret = lockSecretFor(seed, roundId);
  const store = storage ? lockStoreFor(storage, roundId, secret) : unkeptLockStore();
  // THE WALLET THE WITHDRAW WILL PAY FROM, when the caller has it open (one client over the store).
  if (!given) onStep('joining the federation');
  const client = given || await LockClient.join(invite, toHex(round.federationId), toHex(secret), store);
  onStep('collecting the payout');
  const said = JSON.parse(await client.refund(s.txid, at, JSON.stringify(fields), toHex(player.secret)));
  // ALREADY SPENT: the guardians hold no contract there any more, and only this key could
  // spend it - collected before (a reload mid-collect, another tab). Final, and said so;
  // measured before: "waiting ... undefined" for ever, and the stake never asked.
  // kanban #2748: below the threshold (s.short) nothing at the outpoint is no proof it was spent - one seat may have named a made-up
  // txid - so it is not final: the page asks again, and collects once the seats' agreed settlement stands
  const spent = said.accepted !== true && (said.stored_before === null || said.stored_before === undefined) && !s.short;
  const got = { ok: said.accepted === true, final: said.accepted === true || spent, spent, txid: s.txid, outIdx: at, amountMsat: BigInt(p.msat), from: s.from,
    ...said, why: said.accepted === true ? undefined : spent ? 'the payout contract is already spent - by this seed\'s key, the only key that can'
      : s.short && (said.stored_before === null || said.stored_before === undefined) ? `only ${s.agreeing} of the ${s.needed} seats needed name this settlement yet, and its payout is not at its outpoint: waiting for them`
      : (said.error || 'the federation did not accept the refund') };
  if (got.ok && storage) {
    try { storage.setItem(noted, JSON.stringify({ ...got, amountMsat: String(got.amountMsat) })); } catch { /* unkept: a reload asks again */ }
  }
  return { ...got, client };
}
const PAYOUT_NOTE = 'arena.payout.';
// A NOTE IS THE PHRASE'S (kanban #1220, audit 3 #1210 PAGE-1): keyed by round and order only, a second phrase of this browser in the same round
// (two tabs are two players) read the first phrase's note as its own - its payout and stake "collected", its record closed while both stayed
// in their contracts. Now every note names the phrase's refund key too; a note of the old shape is not read (a phrase that did collect is
// told so by the federation: already spent, only its key could).
const noteKeyOf = (prefix, roundId, mineHex, order, extra = '') => `${prefix}${toHex(roundId)}.${String(mineHex).slice(0, 16)}${extra}${orderTag(order)}`;

/**
 * A ROUND THAT TAKES ANY FEDERATION'S SETTLEMENTS (2026.0.3 step 7): one transaction per federation, listed by the
 * seats' /lock-settlement as `federations` [{ federation, state, txid, moved: { payouts } }].
 * ONE SEAT'S WORD NEVER FINALISES IT (kanban #3859, audit r41 client-1; the #1163/#2748 rule of settlementOf): the first seat that answered
 * all ACCEPTED was the round's settlement - one seat listed first named a made-up txid, the collect found nothing there, read it as "already
 * spent", noted the payout collected and was final; the real payout the other seats named was never asked for. Now every seat is asked at
 * once (seatsOf / seatVoice: one vote per seat), and each federation's settlement is grouped by its txid and payouts as settlementOf's is:
 * a group of `needed` seats is the answer; short of that, a group that pays `payee` is handed back `short` (the federation checks it at the
 * spend, and nothing at its outpoint is no proof of a spend); a federation no group settles is `pending`.
 */
export async function federationSettlementsOf({ roundId, nodes, fetcher = fetch, needed = 1, payee = null, keys = [], verify = null, advertised, bound = false } = {}) {
  const seats = await seatsOf(nodes, { keys, verify, fetcher, advertised, bound, ask: askProofs(nodes, keys) });   // kanban #4542
  const asked = seats.flatMap((seat) => seat.urls.map((node) => ({ seat, node })));
  const answers = await Promise.all(asked.map(async ({ node }) => {
    try {
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/lock-settlement?round=${toHex(roundId)}`, { signal: AbortSignal.timeout(SEAT_READ_MS) });
      if (!r.ok) return { said: `${node}: ${r.status}` };
      const j = await readJsonUpTo(r, SEAT_ANSWER_BYTES_MAX);   // kanban #3834
      // (kanban #1489) a null federation or payout is a malformed answer, not a throw
      if (j && j.state === 'ACCEPTED' && Array.isArray(j.federations) && j.federations.length
        && j.federations.every((f) => f && f.state === 'ACCEPTED' && f.moved && wellFormedPayouts(f.moved.payouts)
          // (kanban #1671) the federation and txid are read with String() by the collect, outside any try: text only
          && typeof f.federation === 'string' && wellFormedTxid(f.txid))) {
        // (kanban #2014) each federation's payouts and txid normalised as settlementOf's are; each keyed by its txid and payouts
        const federations = j.federations.map((f) => {
          const payouts = normalPayouts(f.moved.payouts), txid = f.txid.toLowerCase(), fid = f.federation.toLowerCase();
          return { ...f, federation: fid, txid, moved: { ...f.moved, payouts }, key: `${txid}|${JSON.stringify(payouts.map((p) => [p.kind, p.pk, p.msat]))}` };
        });
        return { ok: true, federations, from: node, key: JSON.stringify(federations.map((f) => [f.federation, f.key])) };
      }
      return { said: `${node}: ${j && typeof j.state === 'string' ? j.state : 'malformed'}` };
    } catch (e) { return { said: `${node}: ${e.message}` }; }
  }));
  // (kanban #3574) one answer per seat: the one its URLs agree on, none when they disagree
  const bySeat = new Map(seats.map((seat) => [seat, []]));
  asked.forEach((q, i) => bySeat.get(q.seat).push(answers[i]));
  const voices = [], provenVoices = new Set();   // kanban #4542: the voices of seats that proved a key of the round
  for (const [seat, said] of bySeat) { const v = seatVoice(said, (a) => (a.ok ? a.key : null)); if (v) { voices.push(v); if (seat.key) provenVoices.add(v); } }
  const said = answers.filter((a) => !a.ok).map((a) => a.said);
  if (!voices.length) return { ok: false, why: `no seat holds every federation's settlement of this round accepted yet (${said.join('; ')})` };
  const need = agreementAmong(seats, nodes, needed);
  // per federation: its seats' answers grouped by txid and payouts, the largest group first
  const byFed = new Map();
  for (const v of voices) for (const f of v.federations) {
    if (!byFed.has(f.federation)) byFed.set(f.federation, new Map());
    const g = byFed.get(f.federation); if (!g.has(f.key)) g.set(f.key, []); g.get(f.key).push({ ...f, from: v.from, proven: provenVoices.has(v) });
  }
  const pays = (f) => !!payee && f.moved.payouts.some((p) => isQualifierTo(p, payee));
  const weigh = seatWeigher(seats, keys);   // kanban #4542
  const federations = [], pending = [];
  for (const [fid, groups] of byFed) {
    const ranked = [...groups.values()].sort((x, y) => y.length - x.length);
    const agreed = ranked.find((g) => weigh(g, (x) => x.proven) >= need);   // kanban #4542
    const paying = agreed ? null : ranked.find((g) => g.some(pays));
    const g = agreed || paying;
    if (!g) { pending.push({ federation: fid, why: `only ${ranked[0].length} of the ${need} seats needed agree on this federation's settlement yet` }); continue; }
    const { key, proven, ...f } = g[0];
    federations.push({ ...f, agreeing: g.length, needed: need, ...(agreed ? {} : { short: true }) });
  }
  return { ok: true, federations, pending, needed: need, from: voices[0].from };
}

/**
 * THE WINNER COLLECTS IN EVERY FEDERATION THAT PAID IT (2026.0.3 step 7): a round that takes any federation pays each winner the
 * same fraction of every federation's pot (federation-settlement.js), each a pre-expired payout contract to the same refund key
 * in that federation's own transaction. Each is spent by Refund into the player's wallet OF THAT FEDERATION - `clientFor(fidHex)`
 * the open wallet (the page keeps one per federation) - and noted per federation, so a reload asks only for what is left.
 * Answers { ok, final, collected: [{ federation, txid, outIdx, amountMsat }], waiting: [{ federation, why }], why }.
 */
export async function redeemPayoutsAcross({ round, roundId, seed, curve, storage, nodes, clientFor, fetcher = fetch, onStep = () => {}, order = 0 } = {}) {
  if (typeof clientFor !== 'function') throw new Error('a payout in several federations is collected into each federation\'s own wallet, and none was named');
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  const mine = toHex(refundKeyOf(player.pubkey));
  onStep('asking the seats for the round\'s settlements');
  // (kanban #3859) every seat asked, the round's settlement threshold of seats must agree per federation
  const s = await federationSettlementsOf({ roundId, nodes, fetcher, needed: settlementAgreement(round, nodes), payee: mine, ...seatProofs(round, curve) });
  if (!s.ok) return { ok: false, final: false, collected: [], waiting: [], why: s.why };
  // (kanban #3859) a federation no threshold of seats settles yet is waited for, never read as paying this key nothing
  const collected = [], waiting = (s.pending || []).map((p) => ({ federation: p.federation, why: p.why }));
  for (const f of s.federations) {
    const at = f.moved.payouts.findIndex((p) => isQualifierTo(p, mine));
    if (at < 0) continue;
    const fid = String(f.federation).toLowerCase();
    const noted = noteKeyOf(PAYOUT_NOTE, roundId, mine, order, `.${fid.slice(0, 16)}`);
    try { const kept = storage && storage.getItem(noted); if (kept) { const k = JSON.parse(kept); collected.push({ ...k, amountMsat: BigInt(k.amountMsat), kept: true }); continue; } } catch { /* no note */ }
    const p = f.moved.payouts[at];
    const fields = { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: String(p.msat), claimPk: mine, refundPk: mine, expiration: 0 };
    onStep(`collecting the payout in federation ${fid.slice(0, 8)}`);
    let said;
    try { said = JSON.parse(await (await clientFor(fid)).refund(f.txid, at, JSON.stringify(fields), toHex(player.secret))); }
    catch (e) { waiting.push({ federation: fid, why: e.message }); continue; }
    // (kanban #3859, the #2748 rule) below the threshold (f.short) nothing at the outpoint is no proof of a spend - one seat may have made
    // the txid up - so it is waited for, not noted, not final
    const spent = said.accepted !== true && (said.stored_before === null || said.stored_before === undefined) && !f.short;
    if (said.accepted === true || spent) {
      const got = { federation: fid, txid: f.txid, outIdx: at, amountMsat: BigInt(p.msat), spent };
      collected.push(got);
      if (storage) try { storage.setItem(noted, JSON.stringify({ ...got, amountMsat: String(got.amountMsat) })); } catch { /* a reload asks again */ }
    } else waiting.push({ federation: fid, why: f.short && (said.stored_before === null || said.stored_before === undefined)
      ? `only ${f.agreeing} of the ${f.needed} seats needed name this settlement yet, and its payout is not at its outpoint: waiting for them`
      : (said.error || 'the federation did not accept the refund') });
  }
  if (!collected.length && !waiting.length) return { ok: false, final: true, collected, waiting, why: 'the round\'s settlements pay this seed\'s key nothing: no payout to collect' };
  return { ok: !waiting.length, final: !waiting.length, collected, waiting,
    why: waiting.length ? waiting.map((w) => `${w.federation.slice(0, 8)}: ${w.why}`).join('; ') : undefined };
}

/**
 * A SLASH'S PAYOUT (spec §5A.3B: "the arbitration set pegs it into the round's federation and locks each share
 * to its player"): when a node of this round was slashed for this player's entry, the arbitration service lists the share it
 * locked to the player's refund key - the key a settlement payout names - at GET /slash-payouts?round=. It is a pre-expired
 * lock, collected by Refund under that key exactly as a settlement payout is (redeemPayout); nobody else's key can move it.
 */
export async function redeemSlashPayout({ round, roundId, invite, seed, curve, LockClient, storage, arbiter, fetcher = fetch,
  client: given = null, onStep = () => {}, order = 0, listed: given_list = null } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so it has no slash payout');
  if (!arbiter) return { ok: false, final: false, why: 'no arbitration service named' };
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  const noted = noteKeyOf(SLASH_PAYOUT_NOTE, roundId, toHex(refundKeyOf(player.pubkey)), order);
  try {
    const kept = storage && storage.getItem(noted);
    if (kept) return { ...JSON.parse(kept), amountMsat: BigInt(JSON.parse(kept).amountMsat), ok: true, final: true, kept: true };
  } catch { /* an unreadable note is no note */ }
  const mine = toHex(refundKeyOf(player.pubkey));
  onStep('asking the arbitration service for slash payouts');
  let listed = given_list;
  if (!listed) try {
    const r = await fetcher(`${String(arbiter).replace(/\/+$/, '')}/slash-payouts?round=${toHex(roundId)}`);
    if (!r.ok) return { ok: false, final: false, why: `the arbitration service answered ${r.status}` };
    listed = await readJsonUpTo(r, SEAT_ANSWER_BYTES_MAX);   // kanban #3834
  } catch (e) { return { ok: false, final: false, why: `the arbitration service did not answer: ${e.message}` }; }
  const p = (listed.payouts || []).find((x) => String(x.refundPk).toLowerCase() === mine);
  if (!p) return { ok: false, final: true, why: 'no slash payout of this round names this seed\'s key' };
  const fields = { paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: String(p.msat), claimPk: mine, refundPk: mine, expiration: 0 };
  const secret = lockSecretFor(seed, roundId);
  const store = storage ? lockStoreFor(storage, roundId, secret) : unkeptLockStore();
  if (!given) onStep('joining the federation');
  const client = given || await LockClient.join(invite, toHex(round.federationId), toHex(secret), store);
  onStep('collecting the slash payout');
  const said = JSON.parse(await client.refund(p.txid, Number(p.outIdx), JSON.stringify(fields), toHex(player.secret)));
  const spent = said.accepted !== true && (said.stored_before === null || said.stored_before === undefined);
  const got = { ok: said.accepted === true, final: said.accepted === true || spent, spent, txid: p.txid, outIdx: Number(p.outIdx), amountMsat: BigInt(p.msat),
    ...said, why: said.accepted === true ? undefined : spent ? 'the slash payout is already spent - by this seed\'s key, the only key that can' : (said.error || 'the federation did not accept the refund') };
  if (got.ok && storage) {
    try { storage.setItem(noted, JSON.stringify({ ...got, amountMsat: String(got.amountMsat) })); } catch { /* unkept: a reload asks again */ }
  }
  return { ...got, client };
}
const SLASH_PAYOUT_NOTE = 'arena.slash-payout.';

/** Whether a slash payout of the arbitration service's list (`listed`, GET /slash-payouts) names this seed's key in the round. */
export function slashPayoutMine(listed, { round, roundId, seed, curve, order = 0 } = {}) {
  const mine = toHex(refundKeyOf(playerFor({ ...round, id: roundId }, { seed, curve, order }).pubkey));
  return ((listed && listed.payouts) || []).find((p) => p.round === toHex(roundId) && String(p.refundPk).toLowerCase() === mine) || null;
}
/** Whether this tab already collected that round's slash payout (its note), so nothing is opened for it again. */
// `who` { round, seed, curve }: the phrase whose note it is (kanban #1220); without it no note is this phrase's
export const slashPayoutKept = (storage, roundId, order = 0, who = null) => { try {
  if (!who || !who.seed || !who.round) return false;
  const player = playerFor({ ...who.round, id: roundId }, { seed: who.seed, curve: who.curve, order });
  return !!(storage && storage.getItem(noteKeyOf(SLASH_PAYOUT_NOTE, roundId, toHex(refundKeyOf(player.pubkey)), order))); } catch { return false; } };

/**
 * A SLASH PAYOUT INTO THE PLAYER WALLET: collected by Refund (redeemSlashPayout) into the wallet every
 * deposit and payout lands in, and written in its history as a slash payout.
 */
export async function collectSlashPayout({ round, roundId, invite, seed, curve, LockClient, storage, arbiter, listed = null, fetcher, order = 0 } = {}) {
  const client = await playerWallet({ round, invite, seed, LockClient, storage });
  const got = await redeemSlashPayout({ round, roundId, invite, seed, curve, LockClient, storage, arbiter, listed, client, order, ...(fetcher ? { fetcher } : {}) });
  // WHAT THE REFUND BROUGHT, NOT WHAT THE WALLET GREW WHILE IT RAN (kanban #2350, as collectIntoPlayerWallet): the page can lock the next
  // stake from this same wallet, or an earlier lock's change finish issuing, while the arbitration service and the federation are asked.
  // The refund's own two reads count; one another spend or issue cut counts the payout's amount; a payout read off its kept note came before.
  const creditedMsat = got.ok && !got.kept ? broughtOf(got.amountMsat, got.balance_before, got.balance_after) : 0n;
  if (creditedMsat > 0n) ledgerAppend(storage, round.federationId, { kind: 'slash-payout', msat: String(creditedMsat), round: toHex(roundId) });
  return { ...got, creditedMsat };
}

/**
 * AND THE PLAYER'S OWN STAKE BACK, AFTER THE WINDOW (6d, §23.2 row 1). The signer nodes
 * forfeit a qualifier's lock only once its result is FINAL with the window closed;
 * the page asks only once the signer nodes hold an ACCEPTED settlement, which they make
 * only then. Given, the lock is redeemed into the tab's wallet (`redeemStake`) and
 * kept in the tab; refused because the run did not qualify, it is final - that
 * stake went into the round's pool - and the lock client is asked nothing; refused
 * for anything else (the window, a signer node short), asked again.
 */
export async function returnStake({ round, roundId, invite, seed, curve, LockClient, storage, nodes, fetcher = fetch,
  client = null, onStep = () => {}, refused = false, forfeited = false, lostBeside = false, order = 0, joining = false } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so its stake is not a lock');
  const noted = noteKeyOf(STAKE_NOTE, roundId, toHex(refundKeyOf(playerFor({ ...round, id: roundId }, { seed, curve, order }).pubkey)), order);
  try {
    const kept = storage && storage.getItem(noted);
    if (kept) { const k = JSON.parse(kept); return { ...k, amountMsat: BigInt(k.amountMsat), ok: true, final: true, kept: true }; }
  } catch { /* an unreadable note is no note */ }
  // A REFUSED ROUND IS NEVER SETTLED (§23.2 REFUSED): its stake comes back by the forfeit alone - and so does a stake the
  // look already found forfeited by the signer nodes (kanban #593, playtest 2026-10-23: round 8464c5fd never settled, its seats
  // had signed the forfeit of the unfilled order's locks, and the collect asked for a settlement first - nothing was redeemed)
  if (!refused && !forfeited) {
    const s = await settlementOf({ roundId, nodes, fetcher, needed: settlementAgreement(round, nodes), ...seatProofs(round, curve) });
    if (!s.ok) return { ok: false, final: false, why: s.why };
  }
  let got;
  try {
    got = await redeemStake({ round, roundId, invite, seed, curve, LockClient, storage, nodes, fetcher, client, onStep, order, joining });
  } catch (e) {
    // NOBODY WON (2026-10-03): a loser's stake comes back at settlement when no winner was paid - a signer node
    // whose settlement is not ACCEPTED yet, or whose round has an entry still in its window, says so, and is asked again
    const lost = /that run is \S+ with score/.test(e.message)
      && !/not ACCEPTED at this signer node|still inside its window|keeps no record of what its settlement moved/.test(e.message);
    // NEVER FINAL ON THEIR WORDS (kanban #1163): a stake the round's settlement claimed is read gone in the federation; one it did not claim
    // comes back by the player's key at its expiry - a record closed here on the seats' error text left it in its lock for good
    return { ok: false, final: false, lostSaid: lost,
      why: lost ? 'the seats forfeit this seed\'s lock to nobody: the run did not qualify, so its stake went into the round\'s pool' : e.message };
  }
  const rs = got.redeems;
  const ok = rs.length > 0 && rs.every((r) => r.accepted === true);
  // ALREADY BACK: the signer nodes forfeit only a qualifier's lock, and after that only this seed's
  // refund key can spend it (the committee's claim needs P, which only a loser's gives up) -
  // so a lock the guardians no longer hold came back to this key already (another tab, a
  // reload mid-redeem). Final, and said so; measured before: "not back yet - ... No contract
  // found for given ContractId", asked again every 5 s.
  const spent = !ok && rs.length > 0 && rs.every((r) => r.accepted !== true && (r.stored_before === null || r.stored_before === undefined));
  // A HELD LOCK LEFT WITHOUT A FORFEIT KEEPS THE RECORD OPEN (kanban #4651): redeemStake redeemed the outpoints whose forfeit stands and named the
  // others (`waiting`, #4322); they are still stored under this seed's refund key, so no final note is written - the next look reads them waiting,
  // and owed by refund past their expiry
  const held = Array.isArray(got.waiting) ? got.waiting : [];
  // AND SO DOES A LOCK NOT READ (kanban #8061): it may still be stored, and a final note here made every later look say collected, 0 owed
  const unread = got.unread || 0;
  const res = { ok, final: (ok || spent) && !held.length && !unread, spent, ...(held.length ? { waiting: held } : {}), ...(unread ? { unread } : {}), amountMsat: BigInt(rs.reduce((t, r) => t + Number(r.amount_msat || 0), 0)),
    // what each accepted redeem brought, by its own balance reads (kanban #2350)
    broughtMsat: rs.filter((r) => r.accepted === true).reduce((t, r) => t + broughtOf(r.amount_msat, r.balance_before, r.balance_after), 0n),
    balance_before: rs.length ? rs[0].balance_before : undefined, balance_after: rs.length ? rs[rs.length - 1].balance_after : undefined,
    txid: rs.length ? rs[0].txid : undefined, txids: rs.filter((r) => r.accepted === true).map((r) => r.txid).filter(Boolean), forfeitFrom: rs.length ? rs[0].forfeitFrom : undefined,
    why: ok ? undefined : spent ? 'the stake lock is already spent - back to this seed\'s key, the only key that can after the seats\' forfeit'
      : (rs.find((r) => r.error) || {}).error || 'the federation did not accept the redeem' };
  if (ok && !held.length && !unread && storage) {
    try { storage.setItem(noted, JSON.stringify({ ...res, amountMsat: String(res.amountMsat), broughtMsat: String(res.broughtMsat), ...(lostBeside ? { lostBeside } : {}) })); } catch { /* unkept: a reload asks again */ }
  }
  return { ...res, client: got.client };
}
const STAKE_NOTE = 'arena.stakeback.';

/**
 * WHAT A TAB STILL HAS TO COLLECT, KEPT IN THE TAB (6d). Measured before: a reload
 * after the signer nodes committed the entry lost the collect's state - the join's lock
 * branch is its only setter, and a reload does not pass it - and 60 s after the
 * settlement the federation still held the winner's 978000 msat payout and 980000
 * msat stake. So the join keeps, per round, what the collect needs (the round, the
 * invite, the signer nodes, the tab's seed, the lock), and the page collects from these
 * records on every load until both answers are final.
 */
// ONE RECORD PER ROUND AND PLAYER (ORDER-2116, measured 2026-10-02 05:5xZ): keyed by round alone, a second player in the
// same browser replaced the first's record, the winner's tab looked up the loser's lock, found nothing owed and marked the
// round done - its pending line went at FINAL and its 96000 msat payout stayed in the federation. The record already
// carries its tab's seed; the key now names it too, and a tab reads and marks only its own.
// AND ONE PER ORDER: a tab's orders in one market round are as many entries, each with its own key - each
// its own record (".o<n>" after the seed; order 0, the round's key, keeps the key it always had), and its own notes
const orderTag = (order) => (order ? `.o${Number(order)}` : '');
const collectKey = (roundIdHex, seed, order = 0) => `${COLLECT_NOTE}${roundIdHex}.${(seed instanceof Uint8Array ? toHex(seed) : String(seed || '')).slice(0, 16)}${orderTag(order)}`;
/**
 * A STAKE SUBMITTED AND NOT ANSWERED YET (kanban #7781): the collect record is written as the stake is submitted, marked `unanswered`; the page's own
 * record written after the lock takes its place without the mark. Until settleUnanswered finds the lock held, no look counts it and nothing is said of it.
 * `collect`: { invite, nodes, seed, order, framed }. A record already there is left as it is. (Under the wallet frame's key: not noted here.)
 */
function noteUnanswered(storage, { round, roundId, collect = null }) {
  if (!collect || !(collect.seed instanceof Uint8Array) || collect.framed) return false;
  const roundIdHex = toHex(roundId);
  if (collectRecordKept(storage, roundIdHex, collect.seed, collect.order || 0)) return false;
  const ok = saveCollect(storage, { roundIdHex, round: collect.round || round, invite: collect.invite, nodes: collect.nodes, seed: collect.seed, order: collect.order || 0, unanswered: true });
  if (!ok) console.warn('[arena] #7781 the collect record of this stake was not kept before its answer (the browser refused it)');
  return ok;
}
function collectRecordKept(storage, roundIdHex, seed, order) {
  try {
    const v = storage.getItem(collectKey(roundIdHex, seed, order));
    if (v !== null) {
      try { JSON.parse(v); return true; } catch { console.warn(`[arena] #7781 the collect record of round ${roundIdHex.slice(0, 8)} cannot be read: written again`); return false; }
    }
    const old = order ? null : readJson(storage, `${COLLECT_NOTE}${roundIdHex}`);
    return !!(old && old.seed === toHex(seed));
  } catch { return true; }
}
function dropUnanswered(storage, { roundId, playerPubkey, collect }) {
  // an earlier stake of this round kept aside may still be out: its record stays
  if (orphanLocksOf(storage, { roundId, playerPubkey, seed: collect.seed }).some((l) => !l.gone)) return;
  const key = collectKey(toHex(roundId), collect.seed, collect.order || 0), j = readJson(storage, key);
  if (j && j.unanswered) storage.removeItem(key);
}
const UNANSWERED_GONE_MS = 24 * 3600000;
/**
 * DOES AN ARENA LOCK OF THE ROUND STILL LACK ITS CLAIM KEYS OR CONTRACT IDS (kanban #7959)? Only a record the wallet's answer can still complete
 * (nameByWallet) and that names its transaction: not one a kept lock stands for, nor one the guardians returned the notes of (`refusedTx`).
 */
function arenaFieldsMissing(storage, tag, refusedTx) {
  const saved = readJson(storage, `arena.lock.saved.${tag}`), kept = saved && saved.outpoint && saved.fields ? String(saved.outpoint.txid) : '';
  return recordsOf(storage, tag).some(([, r]) => r.state === 'intent' && lockInDoubt(r) && !!r.txid && !!(r.arena || (r.submitted && r.submitted.arena === true))
    && !wholeRecord(r) && String(r.txid) !== kept && !refusedTx.has(String(r.txid)));
}
/**
 * WHERE AN UNANSWERED RECORD'S STAKE IS (kanban #7781), read from the federation, nothing spent: 'held' - the mark is gone, from now on a record like any;
 * 'live' - a tab is locking right now; 'unnamed' - no transaction is known; 'short' - stored, but an Arena lock still lacks its claim keys or
 * contract ids: the mark stays and every look asks the wallet, until they are written (kanban #7959); 'absent' - not stored, looked at again; 'gone' - dropped: refused for good by the
 * guardians, or not stored at two looks 24 h apart after its expiry; 'other' - `client` is a wallet of another federation, nothing is asked. `federation`:
 * the federation `client` was joined to (hex); a client that names none is believed when it says held, never when it says absent.
 * `ownWallet` (kanban #7782): opens the wallet of the record's phrase and federation; asked only for a stake no record names (once a day when it
 * knows none) or one whose Arena fields are missing.
 */
export async function settleUnanswered(storage, { rec, client, ownWallet = null, curve, federation = null, now = () => Date.now() } = {}) {
  const at = String(federation || (client && typeof client === 'object' && federationOfClient.get(client)) || '').toLowerCase();
  if (at && at !== toHex(rec.round.federationId)) return 'other';
  const roundId = fromHex(rec.roundIdHex), order = Number(rec.order) || 0;
  const key = collectKey(rec.roundIdHex, rec.seed, order);
  const still = () => { const j = readJson(storage, key); return j && j.unanswered && Number(j.savedMs) === Number(rec.savedMs) ? j : null; };
  if (!still()) return 'settled';
  const playerPubkey = playerFor({ ...rec.round, id: roundId }, { seed: rec.seed, curve, order }).pubkey;
  let intent = readJson(storage, lockIntentKey(roundId, playerPubkey));
  if (intent && (!intent.failed || oldFailed(intent)) && !intent.gone && now() - Number(intent.atMs || 0) < LOCK_INTENT_LIVE_MS) return 'live';
  const refusedTx = new Set();
  try { for (const r of ledgerRowsKept(storage, toHex(rec.round.federationId))) if (r && r.kind === 'returned' && r.refusedTx) refusedTx.add(String(r.refusedTx)); } catch { /* none read */ }
  const short = () => arenaFieldsMissing(storage, `${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`, refusedTx);
  if (short() || !(now() - Number(still().askedMs || 0) < UNANSWERED_GONE_MS)) {
    const ask = { roundId, playerPubkey, federationId: rec.round.federationId, seed: rec.seed };
    let own = null;
    if ((await nameByWallet(storage, ask)).open) own = ownWallet ? await ownWallet() : client;
    if (own && (await nameByWallet(storage, { ...ask, wallet: own, marks: !!ownWallet })).asked && ownWallet) {
      const j = still();
      if (!j) return 'settled';
      try { storage.setItem(key, JSON.stringify({ ...j, askedMs: now() })); } catch { /* asked again at the next look */ }
    }
    intent = readJson(storage, lockIntentKey(roundId, playerPubkey));
  }
  const saved = readJson(storage, savedLockKey(roundId, playerPubkey));
  const all = orphanLocksOf(storage, { roundId, playerPubkey, seed: rec.seed, saved });
  const locks = all.filter((l) => !l.gone && !refusedTx.has(toHex(l.outpoint.txid)));
  const drop = () => onLockRecord({ roundId }, () => {
    const tag = `${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`;
    try {
      for (const k of storageKeys(storage)) {
        if (k !== `arena.lock.saved.${tag}` && k !== `arena.lock.intent.${tag}` && !k.startsWith(`arena.lock.orphan.${tag}.`)) continue;
        const j = readJson(storage, k);
        if (j && !j.gone && (j.txid || j.outpoint)) storage.setItem(k, JSON.stringify({ ...j, gone: now() }));
      }
      storage.removeItem(key);
      return 'gone';
    } catch { return 'absent'; }
  });
  if (!locks.length) return all.length && !(intent && intent.submitting && !intent.txid) ? drop() : 'unnamed';
  let height = null, lacking = false;
  for (const l of locks) {
    const st = JSON.parse(await orphanStatus(client, l));
    if (st && st.stored) {
      const j = still();
      if (!j) return 'settled';
      if (!l.fields && short()) { lacking = true; continue; }   // a stored one whose fields are here is taken up all the same: a dead try beside it holds nothing back
      delete j.unanswered; delete j.absentMs;
      j.done = null;   // stored: nothing was collected yet, whatever an older page of this browser wrote
      storage.setItem(key, JSON.stringify(j));
      return 'held';
    }
    height = st && Number(st.block_count) > 0 ? Number(st.block_count) : null;
    if (height === null) return lacking ? 'short' : 'absent';
  }
  if (lacking) return 'short';
  const j = still();
  if (!j) return 'settled';
  if (!at || !locks.every((l) => l.fields && height > Number(l.fields.expiration))) return 'absent';
  if (!j.absentMs) { try { storage.setItem(key, JSON.stringify({ ...j, absentMs: now() })); } catch { /* counted from a later look */ } return 'absent'; }
  return now() - Number(j.absentMs) >= UNANSWERED_GONE_MS ? drop() : 'absent';
}
/**
 * THE STAKES KEPT WITH NO COLLECT RECORD (kanban #7781): a kept lock, an intent or a lock kept aside that names its transaction gets its round's record,
 * marked unanswered. Its key must be one of `seeds` (order 0..32), read before anything is asked; `readRound(id)` answers the contract, its id checked here.
 * `invite` is of `federationId`: a round of another federation takes the invite of a record kept here for that one, and with none known it is left for a
 * page that names it. A round nobody hands is told to `onUnread({ roundIdHex, seed, order })` (takeStrayBack). At most `max` contracts are read a call, from
 * another start each minute. Answers how many records were written.
 */
export async function noteStrayStakes(storage, { seeds, curve, invite, federationId, nodes, readRound, onUnread = () => {}, max = 6, now = () => Date.now() } = {}) {
  const strays = new Map();
  for (const k of storageKeys(storage)) {
    const m = /^arena\.lock\.(?:saved|intent|orphan)\.([0-9a-f]{64})\.[0-9a-f]{16}(?:\.|$)/.exec(k);
    const r = m && readJson(storage, k);
    // one that names no transaction is looked for in the player's wallet (kanban #7782)
    if (!r || r.gone || !(/^[0-9a-f]{64}$/i.test(String(r.txid || (r.outpoint && r.outpoint.txid) || '')) || (r.state === 'intent' && lockLooked(r)))) continue;
    if (r.state === 'intent' && (!r.failed || oldFailed(r)) && now() - Number(r.atMs || 0) < LOCK_INTENT_LIVE_MS) continue;
    const refundPk = String(r.refundPk || (r.fields && r.fields.refundPk) || '').toLowerCase();
    if (refundPk) strays.set(m[1] + refundPk, { id: m[1], refundPk });
  }
  const here = federationId instanceof Uint8Array ? toHex(federationId) : String(federationId || '').toLowerCase();
  const all = [...strays.values()], from = all.length ? Math.floor(now() / 60000) % all.length : 0;
  let written = 0, asked = 0;
  for (const { id, refundPk } of [...all.slice(from), ...all.slice(0, from)]) {
    let own = null;
    for (const seed of seeds) for (let order = 0; order <= ORDER_SCAN && !own; order++) if (owedKeyOf(seed, id, order, curve) === refundPk) own = { seed, order };
    if (!own || collectRecordKept(storage, id, own.seed, own.order)) continue;
    if (asked++ >= max) break;
    let round = null;
    try { round = await readRound(id); } catch { round = null; }
    if (!round) { onUnread({ roundIdHex: id, seed: own.seed, order: own.order }); continue; }
    try { if (toHex(roundId(round)) !== id || !roundLocks(round)) continue; } catch { continue; }
    const fed = toHex(round.federationId);
    const by = here && fed === here ? { invite, nodes } : savedCollects(storage).find((c) => c.round && c.invite && !c.unanswered && toHex(c.round.federationId) === fed);
    if (!by || collectRecordKept(storage, id, own.seed, own.order)) continue;
    if (saveCollect(storage, { roundIdHex: id, round, invite: by.invite, nodes: by.nodes, seed: own.seed, order: own.order, unanswered: true })) written++;
  }
  return written;
}
/**
 * A KEPT STAKE OF A ROUND NOBODY HANDS ANY MORE (kanban #7781), back by the player's own key after its expiry. The contract is not needed: the lock's
 * outpoint and fields are in what this browser keeps, the key comes from the phrase and the round's id. `invite` is of `federationId`; not stored there
 * says nothing (it may be another federation's) and changes nothing. Answers { state: 'back' | 'waiting' | 'not here' | 'refused', msat }.
 */
export async function takeStrayBack(storage, { roundIdHex, seed, order = 0, curve, invite, federationId, LockClient } = {}) {
  const id = fromHex(roundIdHex), playerPubkey = playerFor({ id }, { seed, curve, order }).pubkey;
  const kept = readJson(storage, savedLockKey(id, playerPubkey));
  if (kept && kept.federationId && String(kept.federationId).toLowerCase() !== toHex(federationId)) return { state: 'not here', msat: 0n };
  const ask = { roundId: id, playerPubkey, federationId, seed, roundRead: !!(kept && kept.federationId) };   // a round nobody hands: only a kept record says whose it is
  if ((await nameByWallet(storage, ask)).open)   // kanban #7782
    await nameByWallet(storage, { ...ask, wallet: await openPlayerWallet({ federationId, invite, seed, LockClient, storage }) });
  const locks = new Map();
  for (const l of orphanLocksOf(storage, { roundId: id, playerPubkey, seed, saved: kept })) if (!l.gone && l.fields) locks.set(lockAt(l), l);
  if (!locks.size) return { state: 'not here', msat: 0n };
  const round = { custody: 'FEDERATION', federationId, stakeMsat: [...locks.values()][0].fields.amountMsat };
  const client = await collectWallet({ round, invite, seed, LockClient, storage });
  const due = []; let held = 0;
  for (const l of locks.values()) {
    const st = JSON.parse(await orphanStatus(client, l));
    if (!st.stored) continue;
    held++;
    if (Number(st.stored.blocks_left) <= 0) due.push({ outpoint: l.outpoint, fields: l.fields });
  }
  if (!due.length) return { state: held ? 'waiting' : 'not here', msat: 0n };
  const msat = due.reduce((t, l) => t + BigInt(l.fields.amountMsat), 0n);
  const look = { payoutMsat: 0n, stakeMsat: 0n, refundMsat: msat, owedMsat: msat, stake: { state: 'owed', how: 'refund', msat, locks: due } };
  const c = await collectIntoPlayerWallet({ look, round, roundId: id, invite, seed, curve, LockClient, storage, nodes: [], order });
  return { state: c.collected ? 'back' : 'refused', msat: c.creditedMsat };
}

export function saveCollect(storage, { roundIdHex, round, invite, nodes, seed, stakeLock = null, order = 0, framed = false, unanswered = false } = {}) {
  try {
    const key = collectKey(roundIdHex, seed, order);
    // a record of this round from before the key named its seed, if it is this seed's, moves under the new key
    let old = order ? null : storage.getItem(`${COLLECT_NOTE}${roundIdHex}`);
    try { if (old && JSON.parse(old).seed === toHex(seed)) storage.removeItem(`${COLLECT_NOTE}${roundIdHex}`); else old = null; } catch { old = null; }
    // only this seed's old record carries over: another player's answers are not this one's
    const was = storage.getItem(key) || old;
    let prior = null; try { prior = was ? JSON.parse(was) : null; } catch { /* kanban #7781: an unreadable record is no record, and is written again */ }
    const done = (prior && prior.done) || null;
    const byFrame = !!framed || !!(prior && prior.framed);   // kanban #6823: entered under the wallet frame's key - its payout is never this seed's to judge, in a later tab either
    // THE LOCK IS FOR THE PANEL'S LINE ONLY - the collect finds the lock through the signer nodes.
    // Measured on 0.0.1236: a lock that did not encode threw the whole record away, and
    // with it the collect (978000 + 980000 msat left in the federation). Kept if it encodes.
    let lock = null;
    try {
      if (stakeLock) lock = { outpoint: `${toHex(stakeLock.outpoint.txid)}:${String(stakeLock.outpoint.outIdx)}`, fields: lockFieldsToJson(stakeLock.fields) };
    } catch { lock = null; }
    // THROUGH putRoomy, AS THE LOCK BESIDE IT (kanban #1251, audit 3 FIXES-14): a raw setItem refused for quota left a saved stake lock with no collect
    // record - no expiry refund and no forfeit redeem ran on its own; the storage-full handler frees room and the write is tried again
    putRoomy(storage, key, JSON.stringify({ roundIdHex, round: toHex(encodeRoundContract(round)), invite, nodes, seed: toHex(seed),
      stakeLock: lock, done, savedMs: Date.now(), ...(unanswered ? { unanswered: true } : {}), ...(byFrame ? { framed: true } : {}), ...(order ? { order: Number(order) } : {}) }));
    return true;
  } catch { return false; }
}

/**
 * A DONE COLLECT RECORD SHRINKS TO A TOMBSTONE (kanban #4198, audit q91-longrun-client-1; ruled on #4444, comment 13384). Each round a browser staked in
 * kept ~2,360 characters (the contract, the invite, the seat list, the lock) for good; after ~2,100 rounds its 5,000,000 were full and the next stake's
 * record was refused even after the storage-full tidy (its payout then was never collected by itself). A record that is done with its round wallet read
 * empty (tabMsat '0'), kept more than 72 h ago (the page's re-look window) and that no kept lock, lock intent, orphan lock or lock wallet of its round
 * names keeps only { t: 1, done, savedMs, s: summary } under its key (the key names the round, the seed's first 16 hex and the order): the summary
 * is the history's line - game (16 hex), stake msat, outcome, paid msat, the round's entry close. Details of an old round are read from the network
 * by its id. Every reader takes a tombstone as done; nothing in it can open a collect again (no contract, no seed, no lock).
 * And the kept locks of such a round go first (ruling item 5): arena.lock.saved.<round>.* (and the intent of the same player) when every record of
 * the round is done that way, read again after its kept locks (doneKeptRechecked, #2451), each lock committed, as many records as locks, no orphan.
 */
const COLLECT_TOMB_AFTER_MS = 72 * 3600000;
export const isCollectTomb = (r) => !!(r && r.t === 1);
const collectKeyParts = (k) => { const m = /^arena\.collect\.([0-9a-f]{64})(?:\.([0-9a-f]{16}))?(?:\.o(\d+))?$/i.exec(String(k || '')); return m ? { roundIdHex: m[1].toLowerCase(), seed16: m[2] ? m[2].toLowerCase() : null, order: Number(m[3]) || 0 } : null; };
function collectTombOf(r) {
  const s = {};
  try {
    const c = decodeRoundContract(fromHex(r.round));
    s.g = (c.gameId instanceof Uint8Array ? toHex(c.gameId) : String(c.gameId)).slice(0, 16);
    s.st = String(c.stakeMsat);
    s.e = Number(c.entryCloseMs);
  } catch { /* a contract that does not read: the summary without it */ }
  const pay = String((r.done && r.done.payout) || '');
  s.o = (pay.split(/[:\s]/)[0] || 'done').slice(0, 16);
  const paid = /(\d+) ?msat/.exec(pay); if (paid) s.p = paid[1];
  return JSON.stringify({ t: 1, done: { tabMsat: '0' }, savedMs: Number(r.savedMs) || 0, s });
}
export function compactDoneCollects(storage, { now = () => Date.now() } = {}) {
  let removed = 0, bytes = 0, compacted = 0;
  if (!storage) return { removed, bytes, compacted };
  const keys = storageKeys(storage);
  const old = (r) => r && !isCollectTomb(r) && r.done && typeof r.done === 'object' && r.done.tabMsat === '0' && now() - Number(r.savedMs || 0) > COLLECT_TOMB_AFTER_MS;
  const byRound = new Map();
  for (const k of keys) {
    const p = collectKeyParts(k); if (!p) continue;
    let r; try { r = JSON.parse(storage.getItem(k)); } catch { r = null; }
    if (!byRound.has(p.roundIdHex)) byRound.set(p.roundIdHex, []);
    byRound.get(p.roundIdHex).push({ k, r });
  }
  // what names a round, read once: its orphan locks, kept locks and intents, and every lock wallet
  const orphan = new Set(), saved = new Map(), intent = new Map(), lockDbs = new Set();
  const roundOf = (k, pre) => k.slice(pre.length, pre.length + 64).toLowerCase();
  for (const k of keys) {
    if (k.startsWith('arena.lock.orphan.')) orphan.add(roundOf(k, 'arena.lock.orphan.'));
    else if (k.startsWith('arena.lock.saved.')) { const x = roundOf(k, 'arena.lock.saved.'); if (!saved.has(x)) saved.set(x, []); saved.get(x).push(k); }
    else if (k.startsWith('arena.lock.intent.')) { const x = roundOf(k, 'arena.lock.intent.'); if (!intent.has(x)) intent.set(x, []); intent.get(x).push(k); }
    else { const m = /^(arena\.lockdb\.[0-9a-f]{16}\.[0-9a-f]{16}\.)/.exec(k); if (m) lockDbs.add(m[1]); }
  }
  const drop = (k) => { const v = storage.getItem(k); if (v === null) return; bytes += (k.length + v.length) * 2; storage.removeItem(k); removed++; };
  for (const [round, recs] of byRound) {
    if (!recs.some(({ r }) => old(r)) || orphan.has(round)) continue;
    const locks = saved.get(round) || [];
    if (locks.length && recs.length >= locks.length && recs.every(({ r }) => isCollectTomb(r) || (old(r) && r.doneKeptRechecked))
      && locks.every((k) => { const j = readJson(storage, k); return j && lockStateOf(j) === 'committed'; })) {
      const tags = new Set(locks.map((k) => k.slice('arena.lock.saved.'.length)));
      for (const k of locks) drop(k);
      saved.delete(round);
      const left = (intent.get(round) || []).filter((k) => { if (!tags.has(k.slice('arena.lock.intent.'.length))) return true; drop(k); return false; });
      if (left.length) intent.set(round, left); else intent.delete(round);
    }
    if (saved.has(round) || intent.has(round)) continue;
    for (const { k, r } of recs) {
      if (!old(r)) continue;
      let w = null; try { w = `arena.lockdb.${round.slice(0, 16)}.${toHex(sha256(lockSecretFor(fromHex(String(r.seed)), fromHex(round)))).slice(0, 16)}.`; } catch { w = null; }
      if (!w || lockDbs.has(w)) continue;
      const was = storage.getItem(k), tomb = collectTombOf(r);
      try { storage.setItem(k, tomb); } catch { continue; }
      bytes += (was.length - tomb.length) * 2; compacted++;
    }
  }
  return { removed, bytes, compacted };
}

/** Every collect this tab keeps, oldest first; an unreadable record is skipped. A tombstone (#4198) comes as a done record with no round, invite or seed. */
export function savedCollects(storage, { seed = null } = {}) {
  const out = [];
  const mine = seed instanceof Uint8Array ? toHex(seed) : null;
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (!k || !k.startsWith(COLLECT_NOTE)) continue;
      try {
        const r = JSON.parse(storage.getItem(k));
        if (isCollectTomb(r)) {
          const p = collectKeyParts(k);
          if (!p || (mine && p.seed16 !== mine.slice(0, 16))) continue;
          out.push({ roundIdHex: p.roundIdHex, round: null, invite: null, nodes: null, seed: null, seed16: p.seed16, stakeLock: null,
            done: r.done || { tabMsat: '0' }, savedMs: Number(r.savedMs) || 0, order: p.order, tomb: true, summary: r.s || {} });
          continue;
        }
        if (mine && r.seed !== mine) continue;
        const [txid, outIdx] = r.stakeLock ? String(r.stakeLock.outpoint).split(':') : [null, null];
        out.push({ roundIdHex: r.roundIdHex, round: decodeRoundContract(fromHex(r.round)), contractHex: r.round, invite: r.invite, nodes: r.nodes, seed: fromHex(r.seed),
          stakeLock: r.stakeLock ? { outpoint: { txid: fromHex(txid), outIdx: BigInt(outIdx) }, fields: lockFieldsFromJson(r.stakeLock.fields) } : null,
          done: r.done || null, savedMs: Number(r.savedMs) || 0, order: Number(r.order) || 0, ...(r.unanswered ? { unanswered: true } : {}), ...(r.framed ? { framed: true } : {}), ...(r.stakeLock ? { lockAt: String(r.stakeLock.outpoint) } : {}), ...(Number(r.refusedCloseMs) > 0 ? { refusedCloseMs: Number(r.refusedCloseMs) } : {}) });
      } catch { /* an unreadable record is no record */ }
    }
  } catch { /* no storage: nothing kept */ }
  return out.sort((a, b) => a.savedMs - b.savedMs);
}

/**
 * EVERY SAVED PHRASE OF THIS BROWSER, NOT ONLY THE TAB'S (ruled 2026-10-07): a closed tab's round pays
 * into the wallet of the seed that joined it, and a later tab - which may take another kept phrase, the one with the most
 * wallet entries - still collects it. The tab's own phrase first, then the kept list (`arena.seeds`), each once.
 */
export function browserSeedHexes(storage, tabSeed = null) {
  const out = [];
  const add = (h) => { const x = String(h || '').toLowerCase(); if (/^[0-9a-f]{64}$/.test(x) && !out.includes(x)) out.push(x); };
  add(tabSeed instanceof Uint8Array ? toHex(tabSeed) : tabSeed);
  let kept = [];
  try { kept = JSON.parse((storage && storage.getItem('arena.seeds')) || '[]'); } catch { kept = []; }
  for (const k of Array.isArray(kept) ? kept : []) add(typeof k === 'string' ? k : k && k.hex);
  return out;
}

/**
 * THE ROUND RECORDS A TAB COLLECTS: every record whose seed is one of the browser's saved phrases, each
 * collected into its OWN seed's wallet (`seed` on the record, never the tab's), with `own` saying whether it is the tab's
 * phrase; and, apart, the records whose seed no saved phrase holds - no key is left to redeem them, so they are named
 * `uncollectable` and paid into no other wallet.
 */
export function recordsToCollect(storage, { tabSeed = null } = {}) {
  const seeds = browserSeedHexes(storage, tabSeed);
  const mine = tabSeed instanceof Uint8Array ? toHex(tabSeed) : String(tabSeed || '').toLowerCase();
  const collectable = [], uncollectable = [], unanswered = [];   // kanban #7781: `unanswered` - settled first (settleUnanswered), no words until then
  for (const r of savedCollects(storage, {})) {
    if (r.tomb) continue;   // kanban #4198: done for good, nothing to collect
    const hex = toHex(r.seed);
    if (r.unanswered) { if (seeds.includes(hex)) unanswered.push(Object.assign(r, { own: hex === mine })); continue; }
    if (seeds.includes(hex)) collectable.push(Object.assign(r, { own: hex === mine }));
    else uncollectable.push(Object.assign(r, { own: false, why: 'its seed is not kept in this browser: no key is left to collect it' }));
  }
  return { seeds, collectable, uncollectable, unanswered };
}

/**
 * THE COLLECT'S LINES FOR THE LOBBY (2026-10-07): at most three, only those that apply, in the words of
 * the collect's records line - another kept seed's records (open / done, collected too; or held by another tab), a failed
 * collect, an uncollectable record. `records` as the page keeps them in ARENA_RECORDS ({ round, seed, own, state });
 * `failed` a Map round -> the error; `held` a Set of rounds another tab holds. Each: { text, kind }.
 */
const COLLECT_WHY_CHARS = 120;
export function collectLines(records = [], { failed = new Map(), held = new Set() } = {}) {
  const r8 = (x) => String(x || '').slice(0, 8);
  const lines = [];
  const others = records.filter((r) => !r.own && r.state !== 'uncollectable');
  if (others.length) {
    const seeds = [...new Set(others.map((r) => r8(r.seed)))];
    const each = others.map((r) => `${r8(r.round)} ${held.has(r.round) ? 'held by another tab' : r.state === 'done' ? 'done' : 'open'}`);
    const collected = others.some((r) => !held.has(r.round));
    lines.push({ kind: 'other', text: `Other kept seed${seeds.length > 1 ? 's' : ''} ${seeds.join(', ')}: round${others.length > 1 ? 's' : ''} ${each.join(', ')}${collected ? ', collected too' : ''}` });
  }
  const bad = records.filter((r) => failed.has(r.round));
  if (bad.length) {
    // THE REASON WHOLE, THE ROUND ONCE (kanban #3602, feedback #435): the bound's error (collectWithin) starts with 'round <id>: ', which this
    // line names already, and a cut at 60 characters ended it mid-word ('looked at again on a la'); a long reason is now cut at a word
    let why = String(failed.get(bad[0].round) || '').replace(/^round [0-9a-f]{8,64}: /i, '');
    if (why.length > COLLECT_WHY_CHARS) why = why.slice(0, COLLECT_WHY_CHARS + 1).replace(/\s+\S*$/, '').replace(/[\s,;:\u2013-]+$/, '') + '…';
    const again = /looked at again/.test(why) ? '' : ' - tried again';
    lines.push({ kind: 'failed', text: `Collect failed for round${bad.length > 1 ? 's' : ''} ${bad.map((r) => r8(r.round)).join(', ')}: ${why}${again}` });
  }
  const lost = records.filter((r) => r.state === 'uncollectable');
  if (lost.length) {
    lines.push({ kind: 'uncollectable', text: lost.length > 1
      ? `Uncollectable: rounds ${lost.map((r) => `${r8(r.round)} (seed ${r8(r.seed)})`).join(', ')} - their seeds are not kept in this browser: no key is left to collect them`
      : `Uncollectable: round ${r8(lost[0].round)} (seed ${r8(lost[0].seed)}) - its seed is not kept in this browser: no key is left to collect it` });
  }
  return lines.slice(0, 3);
}

/**
 * WHERE A ROUND'S COLLECT STANDS AFTER A LOOK AND WHAT ITS COLLECT GOT (kanban #1163: a collect of the payout with the stake still in its lock
 * marked the record done, it was never looked at again, and an hour later tidyStorage removed the round's wallet). One answer, from every
 * part's own state: the payout none, gone or collected (or owed and its redeem final); the stake gone, none or collected (or owed and its
 * redeem or refund final); and this tab's round wallet empty. Anything else is open, and the record is looked at again.
 */
/**
 * THE ORDER A COLLECT PASS LOOKS AT ITS RECORDS (kanban #3009, feedback #347): the records of orders that matched nobody first - their whole stake
 * is owed back the moment the window closed - then the rest in their kept order. `unfilled`: a Set of `${roundIdHex}:${order}` keys.
 */
export function collectOrder(records, unfilled = new Set()) {
  const key = (r) => `${String(r.roundIdHex).toLowerCase()}:${Number(r.order) || 0}`;
  return [...(records || [])].map((r, i) => ({ r, i, u: unfilled.has(key(r)) ? 0 : 1 })).sort((a, b) => a.u - b.u || a.i - b.i).map((x) => x.r);
}

export const COLLECT_STATES = Object.freeze({ OPEN: 'open', DONE: 'done' });
const PAYOUT_TERMINAL = new Set(['none', 'gone', 'collected']);
const STAKE_TERMINAL = new Set(['gone', 'none', 'collected']);
export function collectState(look, co = null) {
  if (!look || !look.payout || !look.stake) return { state: 'open', why: 'not looked at' };
  const got = (co && co.got) || {};
  const ok = (x) => !!(x && (x.ok || x.final));
  const payoutDone = PAYOUT_TERMINAL.has(look.payout.state) || (look.payout.state === 'owed' && ok(got.payout));
  const stakeDone = STAKE_TERMINAL.has(look.stake.state)
    || (look.stake.state === 'owed' && (look.stake.how === 'refund' ? ok(got.refund) : ok(got.stake)));
  // A HELD LOCK THE REDEEM LEFT WITHOUT A FORFEIT (kanban #4651): the stake came back by forfeit, a lock under this seed's refund key is still stored
  if (got.stake && Array.isArray(got.stake.waiting) && got.stake.waiting.length) return { state: 'open', why: 'a lock under this seed\'s refund key has no forfeit yet and is still in the federation' };
  // A KEPT FEE LOCK STILL STORED AFTER THE COLLECT (kanban #2149, #2215): the look before the collect said the stake alone was owed, and the
  // collect brought it back while the order's fee lock stayed in the federation - never done on that look; the next look owes the fee
  if (got.feeHeld) return { state: 'open', why: 'this tab\'s fee lock is still in the federation' };
  // AND ANY LOCK THE TAB MADE (kanban #2451, #2497): its stake lock still stored after the collect keeps the record open the same way
  if (got.keptHeld) return { state: 'open', why: 'a lock this tab made is still in the federation' };
  // A LOCK NOT READ IS NOT COLLECTED (kanban #8061): one lock redeemed or refunded beside it, the record was marked done and passed over for good
  if ([look, got.stake, got.refund].some((x) => !!x && x.unread > 0)) return { state: 'open', why: 'a lock could not be read at the federation' };
  const tabEmpty = look.inTabMsat === undefined || (look.inTabMsat !== null && BigInt(look.inTabMsat) === 0n);   // null: not read (kanban #1265)
  if (payoutDone && stakeDone && tabEmpty) return { state: 'done' };
  return { state: 'open', why: [!payoutDone && `payout ${look.payout.state}`, !stakeDone && `stake ${look.stake.state}`, !tabEmpty && 'this tab\'s round wallet holds money'].filter(Boolean).join(', ') };
}

/**
 * A round whose payout and stake answers are both final: the lines kept, and it is not asked again. `look` (and `co`, what its collect got):
 * written only when collectState says done (kanban #1163), with the round wallet's balance read 0 (`tabMsat`), which tidyStorage asks for.
 */
/**
 * A DONE WRITTEN BEFORE #1163 IS LOOKED AT ONCE MORE (kanban #1255, audit 3 #1210 FIXES-15): the older page wrote a record done when its collect
 * redeemed the payout while the stake's forfeit was not signed yet, and the passes skip a done record - that stake stayed in its lock until a
 * manual Rescan. A done without `tabMsat` (which only a done read by collectState carries) is opened again, once per record (`doneRechecked`):
 * the next pass looks at it, and markCollectDone writes it done again only when collectState says so. Answers how many were opened.
 */
export function reopenUncheckedDone(storage, { now = () => Date.now() } = {}) {
  let opened = 0;
  try {
    const keys = [];
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(COLLECT_NOTE)) keys.push(k); }
    for (const k of keys) {
      try {
        const r = JSON.parse(storage.getItem(k));
        if (!r || !r.done || isCollectTomb(r)) continue;   // kanban #4198: a tombstone is never opened again
        const unchecked = !r.doneRechecked && !(typeof r.done === 'object' && r.done.tabMsat !== undefined);
        // A DONE WRITTEN BEFORE THE KEPT LOCKS WERE READ AFTER THE COLLECT (kanban #2451, #2497; the bug of #2149 ran live as audit44, 90d57151a):
        // that page wrote done from the look BEFORE its collect, with the order's fee lock (or the tab's own stake lock) still in the federation,
        // and it carries tabMsat, so the #1255 check leaves it; nothing in it tells the two pages apart. Each done record whose round still keeps a
        // saved lock of the tab's is opened once (`doneKeptRechecked`, kept on the record): the next look reads every kept lock, and markCollectDone
        // writes it done again only when collectState says so - one more look per record, never a loop.
        const keptUnread = !r.doneKeptRechecked && r.roundIdHex && hasSavedLockOf(storage, r.roundIdHex);
        if (!unchecked && !keptUnread) continue;
        storage.setItem(k, JSON.stringify({ ...r, done: null, ...(unchecked ? { doneRechecked: now() } : {}), ...(keptUnread ? { doneKeptRechecked: now() } : {}) }));
        opened++;
      } catch { /* a record that does not read is left as it is */ }
    }
  } catch { /* storage refused */ }
  return opened;
}

// does this round keep a lock this tab saved (any seed of it)? (kanban #2451)
function hasSavedLockOf(storage, roundIdHex) {
  const pre = `arena.lock.saved.${String(roundIdHex).toLowerCase()}.`;
  for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(pre)) return true; }
  return false;
}

export function markCollectDone(storage, roundIdHex, done, seed = null, order = 0, { look = null, co = null } = {}) {
  if (look && collectState(look, co).state !== 'done') return false;
  if (look && done && typeof done === 'object') done = { ...done, tabMsat: '0' };
  try {
    let key = seed ? collectKey(roundIdHex, seed, order) : null;
    if (!key || !storage.getItem(key)) {
      // no seed named, or a record from before the seed key: the round's record under the old key, else its only one
      const keys = [];
      for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k === `${COLLECT_NOTE}${roundIdHex}` || (k && k.startsWith(`${COLLECT_NOTE}${roundIdHex}.`))) keys.push(k); }
      key = keys.includes(`${COLLECT_NOTE}${roundIdHex}`) ? `${COLLECT_NOTE}${roundIdHex}` : keys.length === 1 ? keys[0] : null;
      if (!key) return false;
    }
    const r = JSON.parse(storage.getItem(key));
    if (r && seed && r.seed !== toHex(seed)) return false;
    if (!r) return false;
    storage.setItem(key, JSON.stringify({ ...r, done }));
    return true;
  } catch { return false; }
}
const COLLECT_NOTE = 'arena.collect.';
/** The seats took no entry for that lock (kanban #6902): kept with its record, so a page opened later too knows that only the stake comes back, and from when. No
 *  `closeMs`: taken back, the entry stands after all. `at`: the stake lock it was said of, "txid:index". A refusal is noted on that lock's record alone, as two wallets of
 *  one browser can have the same order number in a round (kanban #7814); without `at` none is noted, and a mark is only taken back, by the number. */
export function markCollectRefused(storage, roundIdHex, order, closeMs, { at = null } = {}) {
  try {
    for (const k of Array.from({ length: storage.length }, (_, i) => storage.key(i))) {
      if (!k || (k !== `${COLLECT_NOTE}${roundIdHex}` && !k.startsWith(`${COLLECT_NOTE}${roundIdHex}.`))) continue;
      const r = JSON.parse(storage.getItem(k)); if (r && !r.done && (at ? !!r.stakeLock && r.stakeLock.outpoint === at : !(Number(closeMs) > 0) && (Number(r.order) || 0) === (Number(order) || 0))) { const { refusedCloseMs: _was, ...rest } = r; storage.setItem(k, JSON.stringify(Number(closeMs) > 0 ? { ...rest, refusedCloseMs: Number(closeMs) } : rest)); }
    }
  } catch { /* said later then, never wrongly */ }
}

/**
 * A WITHDRAWAL CLAIMED ON ANOTHER DEVICE (spec §24, 2026-09-14: alice plays on her
 * desktop, forgets to withdraw, and two hours later plays on her iPhone). The iPhone holds only
 * the seed. Each signer node lists the rounds it settled since `sinceMs` (/settled), each with the keys
 * its settlement pays and the refund keys of its verified locks; this seed's key for each round
 * is derived here and matched against them - the device asks nothing per round, so no signer node
 * learns which rounds it looks for. A matched round's contract is fetched (/round) and must be
 * its id and name a federation. Nothing is spent. Returns the rounds worth keeping - the page
 * keeps them and looks at them as its own.
 */
// A ROUND'S KEY FOR A PHRASE, DERIVED ONCE (kanban #1391, the owner 2026-11-09 "Make sure it is everything fast"; profiled on live UI 604: 3.1 s of every minute
// of an RPS page went to the curve here - every scan derived 33 keys for every settled round each signer node listed, the same rounds as the scan before):
// kept by phrase, round and order; the oldest let go past OWED_KEYS_MAX
const OWED_KEYS = new Map(), OWED_KEYS_MAX = 200000;
const owedKeyOf = (seed, id, order, curve) => {
  const k = toHex(seed) + id + ':' + order;
  let v = OWED_KEYS.get(k);
  if (v === undefined) {
    v = toHex(refundKeyOf(playerFor({ id: fromHex(id) }, { seed, curve, order }).pubkey));
    if (OWED_KEYS.size >= OWED_KEYS_MAX) OWED_KEYS.delete(OWED_KEYS.keys().next().value);
    OWED_KEYS.set(k, v);
  }
  return v;
};
// ONE READ OF THE OWED SCAN, GIVEN UP AFTER SEAT_READ_MS (kanban #1489): null when the seat failed, refused or did not answer in time
// (1.9's OWED_LIST_MAX cap is 2.0's OWED_SETTLED_MAX, newest first)
const OWED_NEXT_MS = 2000, OWED_ROUND_READS = 4;
// how many seats must hand the same fields of a round whose id does not hold them: one more than may be wrong together, a third of seven at most (kanban #6892)
const owedLeast = (seats) => Math.floor(Math.min(Number(seats) || 0, 7) / 3) + 1;
// ONE SEAT'S /settled AND /round?id= ANSWERS ARE READ UP TO A BOUND (kanban #3945, gap in #3834): the owed scan took `r.json()` and
// `r.arrayBuffer()` whole, at every page load - one seat's gzip answer inflating to ~100 MB was held and parsed before the signature
// or the OWED_SETTLED_MAX check. A seat lists at most OWED_SETTLED_MAX rounds, each an id, a state, a time and the keys it paid and refunds
// (at most MAX_PLAYERS_PER_ROUND = 64 of each, 69 bytes a key in JSON: ~9 KB): 16 KB a round is twice that. A round contract is under
// 1 kB; 64 KiB is the bound join.js fetchRound and the seats' own GET /round read keep (#3848). Over a bound = that seat said nothing.
// (OWED_SETTLED_MAX is declared further down; 500 is its value, written out here so the bound is known at load.)
const OWED_SETTLED_BYTES_MAX = 500 * 16 * 1024, OWED_ROUND_BYTES_MAX = 64 * 1024;
// a valid /round?id= answer within OWED_FAST_MS puts its seat first in the owed scan's order; a slower one sends it back (kanban #2041, #2061)
const OWED_FAST_MS = 250;
// ONE SEAT'S LIST, NEWEST cap ENTRIES IN ONE PASS (kanban #1772, #1489 refute 14): the cap was taken after the whole list was
// copied, mapped and sorted - a seat listing a million entries cost the page an O(n log n) sort at every load. Now one pass keeps
// the newest `cap` (a min-heap on madeMs, then position), and only those are sorted. Same entries, same order as before.
const owedNewest = (rounds, cap) => {
  const heap = [];   // min-heap of { x, i, ms }: heap[0] is the oldest kept
  const older = (a, b) => (a.ms - b.ms) || (a.i - b.i);
  const up = (k) => { while (k > 0) { const p = (k - 1) >> 1; if (older(heap[k], heap[p]) >= 0) break; [heap[k], heap[p]] = [heap[p], heap[k]]; k = p; } };
  const down = (k) => {
    for (;;) {
      const l = 2 * k + 1, r = l + 1; let m = k;
      if (l < heap.length && older(heap[l], heap[m]) < 0) m = l;
      if (r < heap.length && older(heap[r], heap[m]) < 0) m = r;
      if (m === k) return;
      [heap[k], heap[m]] = [heap[m], heap[k]]; k = m;
    }
  };
  let n = 0;
  for (let i = 0; i < rounds.length; i++) {
    const x = rounds[i];
    if (!x || typeof x !== 'object') continue;
    const e = { x, i: n++, ms: Number(x.madeMs) || 0 };
    if (heap.length < cap) { heap.push(e); up(heap.length - 1); } else if (cap > 0 && older(heap[0], e) < 0) { heap[0] = e; down(0); }
  }
  // fewer than cap objects: the list as sent (as before); else newest first
  if (n <= cap) return heap.sort((a, b) => a.i - b.i).map((y) => y.x);
  return heap.sort((a, b) => -older(a, b)).map((y) => y.x);
};
const owedRead = (read) => {
  const signal = AbortSignal.timeout(SEAT_READ_MS);
  let t;
  const late = new Promise((resolve) => { t = setTimeout(() => resolve(null), SEAT_READ_MS); });
  return Promise.race([read(signal).catch(() => null), late]).finally(() => clearTimeout(t));
};
// THE SITE A NODE URL IS COUNTED BY IN THE OWED SCAN (kanban #1966): one machine or one domain is one site, however it is spelled
export const owedSiteOf = (n) => {
  let h;
  try { h = new URL(String(n)).hostname.toLowerCase(); } catch { return String(n).toLowerCase(); }
  h = h.replace(/\.+$/, '');
  if (h.startsWith('[') && h.endsWith(']')) {
    const v6 = h.slice(1, -1);
    const [head, tail = null] = v6.split('::');
    const left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
    const groups = tail === null ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
    const g = groups.map((x) => parseInt(x || '0', 16) || 0);
    // ::ffff:a.b.c.d (URL writes it ::ffff:hhhh:hhhh) is the IPv4 a.b.c.d
    if (g.length === 8 && g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff)
      h = [g[6] >> 8, g[6] & 255, g[7] >> 8].join('.');
    else return 'v6:' + g.slice(0, 3).map((x) => x.toString(16)).join(':');
  } else if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) h = h.split('.').slice(0, 3).join('.');
  else return h.split('.').slice(-2).join('.');
  return 'v4:' + h;
};
// `bonded` (kanban #2108, #2123): the node keys (hex) of a census this page checked, or null. Only an answer signed by its node's key
// (settled-list.js) counts, and with `bonded` only one whose key that census bonds; the allowance is one per node key, not per site.
// kanban #2653: how far a seat's signed /settled `since` may lie after the page's own clock (clock skew) and still answer its request
const OWED_SINCE_SKEW_MS = 10 * 60 * 1000;
export async function findOwedRounds({ seed, seeds = null, curve, nodes = [], fetcher = fetch, sinceMs = 0, known = [], knownBySeed = null, bonded = null, least = 1, most = Infinity, pause = null, report = null } = {}) {
  // EVERY SAVED PHRASE AT ONCE (2026-10-07): each signer node's /settled is read once and matched against
  // every phrase's keys - 7 asks on 7 signer nodes, not 7 per phrase. One `seed` (with `known`) is the one-phrase scan as before.
  const list = Array.isArray(seeds) ? seeds : [seed];
  if (!list.length || !list.every((s) => s instanceof Uint8Array && s.length === 32))
    throw new Error('the rounds owed to a player are found from the player\'s 32-byte seed, and none was given');
  const base = (n) => String(n).replace(/\/+$/, '');
  const skipOf = (s) => new Set(((knownBySeed && knownBySeed.get(toHex(s))) || (list.length === 1 ? known : [])).map((h) => String(h).toLowerCase()));
  const skips = list.map(skipOf);
  // KNOWN BY ROUND AND ORDER (kanban #2106): an entry is '<round>:<order>' (a plain round id is its order 0, as older callers pass it). Skipping
  // the whole round while one order's record was kept left another order of it whose record was lost (a full browser, a tab that died between
  // the lock and the record) found by nothing and collected by nothing; now only the kept (round, order) pairs are skipped.
  const isKnown = (i, id, order) => skips[i].has(id + ':' + order) || (order === 0 && skips[i].has(id));
  // ONE SEAT'S WORD COSTS THE PAGE NO UNBOUNDED WORK (kanban #1489): every listed id costs ORDER_SCAN + 1 key derivations per kept
  // phrase on the page's thread - one seat answering /settled with 3000 made-up ids froze the page 16.7 s at every load (99,033
  // derivations). Now a seat's list is taken newest first up to OWED_SETTLED_MAX ids (a seat answers at most 500, round.js settledSince),
  // each id once, and OWED_KEYS_PER_ROUND keys of a round: one seat costs the page at most OWED_SETTLED_MAX x (ORDER_SCAN + 1) a phrase.
  const listed = new Map();
  // EVERY SIGNER NODE AT ONCE, EACH WITHIN SEAT_READ_MS (kanban #1489): read one after another with no timeout, one seat that took
  // the request and never answered stalled the scan for good - a winner whose tab closed was never shown what the honest seats list.
  // The deadline holds the answer's body too, and holds even for a fetcher that ignores the signal.
  const since = Math.max(0, Math.floor(Number(sinceMs) || 0));
  // ONE SITE IS ONE SEAT'S ALLOWANCE, HOWEVER MANY node= ENTRIES OR HOSTNAMES NAME IT (kanban #1832, #1966, #2002, #1489
  // v1-refute-10): a lobby link's node= list has no cap and no dedup (lobby.js lobbyQuery, join.js joinQuery), and the scan runs as
  // soon as the link opens. Eight path spellings of one liar host were eight seats with 500 made-up ids each (132,000 derivations);
  // then one machine named as liar.example, liar.example., its IPv4 literal and its ::ffff: IPv4-mapped literal was still four
  // "hosts" (66,000), and wildcard subdomains as many as the scan-wide budget held (#1966). Each node string is read once, at most
  // OWED_NODES_MAX of them, and every node is counted by its SITE (owedSiteOf): the hostname without trailing dots, an IPv4-mapped
  // IPv6 literal as its IPv4, an IPv4 by its /24, another IPv6 by its /48, a name by its last two labels - every subdomain of one
  // domain is one site. A site gives at most OWED_SETTLED_MAX ids, newest first.
  const scanNodes = [...new Set(nodes.map(base))].slice(0, OWED_NODES_MAX);
  nodes = scanNodes;
  const lists = await Promise.all(nodes.map((node) => owedRead(async (signal) => {
    const r = await fetcher(`${base(node)}/settled?since=${since}`, { signal });
    return r.ok ? readJsonUpTo(r, OWED_SETTLED_BYTES_MAX) : null;   // kanban #3945
  })));
  // ONLY SIGNED ANSWERS COUNT, ONE ALLOWANCE PER NODE KEY (kanban #2108, #2123, decided 2026-11-14 "/settled signed by the census key"):
  // a site was the unit, and the live federation's seats share one host - so they tied with liar domains and shared one 500-id
  // allowance. Now an answer counts only when it names its node and that key signed it (settled-list.js), and - with the census the
  // page checked - only a key that census bonds. Each node key is one allowance (a key answering at several URLs once); an answer of
  // more than a seat ever sends (OWED_SETTLED_MAX) is not read. Unsigned answers (seats before this) add nothing.
  const bondedSet = bonded ? new Set([...bonded].map((k) => String(k).toLowerCase())) : null;
  const verifySig = curve && typeof curve.verify === 'function' ? curve.verify : null;
  const signerOf = (got) => {
    if (!got || !Array.isArray(got.rounds) || got.rounds.length > OWED_SETTLED_MAX || !verifySig) return null;
    const node = String(got.node || '').toLowerCase(), sig = String(got.sig || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(node) || !/^[0-9a-f]{128}$/.test(sig)) return null;
    if (bondedSet && !bondedSet.has(node)) return null;
    let good = false;
    try { good = !!verifySig(fromHex(sig), settledListDigest({ node, since: got.since, rounds: got.rounds }), fromHex(node)); } catch { good = false; }
    return good ? node : null;
  };
  // AT MOST OWED_SETTLED_MAX ROUNDS FROM ONE NODE KEY, NEWEST FIRST, EACH ID ONCE PER SEAT (kanban #1489, #1832, #1966, #2108)
  // EVERY SIGNED ANSWER OF A KEY COUNTS, NOT THE FIRST (kanban #2653, bypass of #2108/#2123): the first signed answer of a key won and
  // the key's answers at later URLs were dropped - so a stranger's URL listed first replayed an honest seat's own signed answer to
  // `since=<far future>` (an empty list) and the seat's real list, with the round owed to this player, was never read. Now every
  // valid signed answer of one key is merged (the union of their rounds, still one allowance per key), and an answer whose signed
  // `since` lies after both the asked one and now (OWED_SINCE_SKEW_MS for clock skew) answers another request and is not read.
  const sinceLimit = Math.max(since, Date.now()) + OWED_SINCE_SKEW_MS;
  const bySite = new Map(), signerAt = new Map();   // signerAt: node url -> the key that signed its list
  // `pause` (kanban #6892): asked after every few ms of work, so that a scan beside a lobby never holds the page's thread for long
  let slice = Date.now(); const breathe = async () => { if (pause && Date.now() - slice > OWED_SLICE_MS) { await pause(); slice = Date.now(); } };
  for (const [n, got] of lists.entries()) { await breathe(); (() => {
    const h = signerOf(got);
    if (!h) return;                                          // unsigned or not bonded
    if (Number(got.since) > sinceLimit) return;              // kanban #2653: a signed `since` after the asked one is not this page's answer
    signerAt.set(nodes[n], h);
    // the seat's newest entries in one pass, objects only (owedNewest, kanban #1772): no sort of a seat's whole list
    const all = owedNewest(got.rounds, OWED_SETTLED_MAX);
    if (!bySite.has(h)) bySite.set(h, []);
    const seen = new Set(), rows = bySite.get(h);
    all.forEach((x, i) => {
      const id = String(x.id || '').toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(id) || seen.has(id)) return;
      seen.add(id);
      rows.push({ x, id, n, i, ms: Number(x.madeMs) || 0 });
    });
  })(); }
  const cap = OWED_SETTLED_MAX;
  const queues = [...bySite.values()].map((rows) => {
    rows.sort((a, b) => (b.ms - a.ms) || (a.n - b.n) || (b.i - a.i));
    const ids = [], keep = new Set();
    for (const r of rows) { if (keep.size >= cap) break; if (!keep.has(r.id)) { keep.add(r.id); ids.push(r.id); } }
    return { ids, rows: rows.filter((r) => keep.has(r.id)) };
  });
  // THE SCAN'S WHOLE BUDGET GOES FIRST TO THE ROUNDS MOST SITES AGREE ON (kanban #2002): one budget of OWED_SCAN_IDS_MAX ids shared
  // "site by site in turn" let four liar spellings cut an honest seat's 500 to 400 and hide the player's oldest round. Now an id
  // is ranked by how many distinct sites list it: every round the seats of a federation all list (7-14 sites) is taken before any
  // round fewer sites list, and a round only one site lists comes last - a liar's made-up ids are derived only with what is left.
  // Among ids that equally many sites list, the sites take turns, newest first within each.
  const agree = new Map();
  for (const q of queues) for (const id of q.ids) agree.set(id, (agree.get(id) || 0) + 1);
  const taken = new Set();
  const tiers = [...new Set(agree.values())].sort((a, b) => b - a);
  for (const c of tiers) {
    if (taken.size >= OWED_SCAN_IDS_MAX) break;
    const tier = queues.map((q) => q.ids.filter((id) => agree.get(id) === c && !taken.has(id)));
    for (let k = 0; taken.size < OWED_SCAN_IDS_MAX && tier.some((t) => k < t.length); k++)
      for (const t of tier) { if (k < t.length && taken.size < OWED_SCAN_IDS_MAX) taken.add(t[k]); }
  }
  // in the order the seats listed them (seat by seat, as before): only which ids are kept is chosen by agreement and age
  for (const { x, id, n } of queues.flatMap((q) => q.rows).filter((r) => taken.has(r.id)).sort((a, b) => (a.n - b.n) || (a.i - b.i))) {
    const l = listed.get(id) || { payouts: new Set(), refunds: new Set(), nodes: new Set() };
    if (nodes[n]) l.nodes.add(nodes[n]);
    for (const k of (Array.isArray(x.payouts) ? x.payouts : []).slice(0, OWED_KEYS_PER_ROUND)) l.payouts.add(String(k).toLowerCase());
    for (const k of (Array.isArray(x.refunds) ? x.refunds : []).slice(0, OWED_KEYS_PER_ROUND)) l.refunds.add(String(k).toLowerCase());
    listed.set(id, l);
  }
  // WHICH ROUNDS ARE THIS PAGE'S, FROM THE KEYS ALONE - no seat is asked anything yet
  // `least` (kanban #6892): a round fewer nodes list is made up, or not worth its keys yet
  let matches = [];
  for (const [id, l] of listed) {
    if (l.nodes.size < least) continue;
    for (let i = 0; i < list.length; i++) {
      // EVERY ORDER'S KEY TOO: a tab's orders in a market round are keyed 0, 1, 2 ... - read up to ORDER_SCAN (32: a bot places 12 a window)
      for (let order = 0; order <= ORDER_SCAN; order++) {
        if (isKnown(i, id, order)) continue;   // kanban #2106: this order's record is kept, not the round's
        await breathe();
        const mine = owedKeyOf(list[i], id, order, curve);
        const payout = l.payouts.has(mine); const lock = l.refunds.has(mine);
        if (payout || lock) matches.push({ id, payout, lock, seed: list[i], order });
      }
    }
  }
  // `most`: those the most nodes list first
  if (matches.length > most) matches = matches.sort((a, b) => listed.get(b.id).nodes.size - listed.get(a.id).nodes.size).slice(0, most);
  // A SILENT SEAT COSTS ONE SCAN OWED_NEXT_MS ONCE, NOT ONCE PER ROUND (kanban #1772, #1489 refute 14): the contracts were read one
  // round after another, each asking the signer nodes in list order - one seat first in the list that took /round?id= and never
  // answered cost OWED_NEXT_MS for every owed round (12 rounds: 24.3 s before anything was kept; a reload paid it all again).
  // Now a seat that has not answered a read within OWED_NEXT_MS goes to the back of this scan's order for every later read, and the
  // rounds' contracts are read OWED_ROUND_READS at a time. Still one read per round from seats that answer at once.
  // A SEAT THAT ANSWERS USELESSLY IS DEMOTED TOO, AND THE SEAT THAT SERVED GOES FIRST (kanban #1907, #1489 refute 14 skeptic 3): only
  // silence sent a seat back, so one that answered every /round?id= with a 404 - or with a contract that is not the round - at
  // 1.9 s, just inside OWED_NEXT_MS, kept its front place and cost every owed round again (3 such seats of 7: 12 rounds 17.3 s;
  // one seat: 48 rounds 23.2 s, all before the page saved anything). Now any read that did not yield the round - silence, an error,
  // a refusal, a wrong or unlockable contract - sends the seat to the back of this scan's order, a seat that returned a valid
  // contract moves to the front, and each read picks its next seat from the scan's order as it stands then (not a copy taken at
  // its start), so reads already under way profit at once. A useless seat costs a scan its delay for the first reads only.
  // ONLY A FAST WINNER GOES FIRST (kanban #2041, #2061, #1489 refute 14 skeptic 4): any valid contract moved its seat to the front,
  // whatever its latency and even after the read was over. The contract is public bytes (its id is its hash), so one seat that
  // copied it and answered every /round?id= at 1.9 s stayed first and cost every owed round 1.9 s again (48 rounds: 23.3 s), and
  // one that answered at 2.1 s was demoted by the OWED_NEXT_MS timer and then promoted back by its late answer (48 rounds: 25.9 s).
  // Now a seat goes to the front only when its valid answer came within OWED_FAST_MS, before this read's OWED_NEXT_MS timer moved
  // on, and won the read; a valid answer slower than OWED_FAST_MS sends the seat to the back like a useless one. Honest seats that
  // all answer slowly only take turns at the front; each read still asks one seat while it answers within OWED_NEXT_MS.
  const cachedOwed = (id) => {
    const c = OWED_ROUNDS.get(id);
    if (c) return c;
    const held = keptRoundContract(id);
    if (held && roundLocks(held)) {
      OWED_ROUNDS.set(id, held);
      if (OWED_ROUNDS.size > 2000) OWED_ROUNDS.delete(OWED_ROUNDS.keys().next().value);
      return held;
    }
    return null;
  };
  const order = nodes.slice();
  const slow = (node) => { const k = order.indexOf(node); if (k >= 0 && k < order.length - 1) { order.splice(k, 1); order.push(node); } };
  const good = (node) => { const k = order.indexOf(node); if (k > 0) { order.splice(k, 1); order.unshift(node); } };
  // A CONTRACT IS TAKEN ONLY WHEN SEVERAL SEATS HAND THE SAME (kanban #6892). A series round's id is made of its series and index alone, so it says nothing of the other fields. The series'
  // template says them all (seriesRoundCheck, as fetchRound), whoever hands them; but a seat hands a template only until a day after its last round, and the scan looks back further. Then every
  // seat that signed a list is asked, whether it still lists the round or not: the fields more than half of the answers name, and at least owedLeast(nodes) - more than a third of seven,
  // counted by the nodes known and not by those that answer, so one more than may be wrong together. Not the round's own threshold of five: with three seats down a win would never be read; what it is worth is still said by five at the settlement. A tie, or too few,
  // is no contract: the round is read again at the next scan. (Any other round's id is the hash of its fields; the seat list outside it decides nothing here.)
  // `sure`: told of the fields more than half of ALL asked seats name, whoever is still to answer
  const agreedContract = (id, template, sure = () => {}) => {
    const asked = [...new Map([...signerAt].map(([n, key]) => [key, n])).values()], least = owedLeast(nodes.length);
    const votes = new Map(); let answers = 0, open = asked.length;
    return new Promise((resolve) => {
      const top = (end) => { const [a] = [...votes.values()].sort((x, y) => y.length - x.length); if (a && a.length >= least && a.length * 2 > asked.length) sure(a[0]); if (a && a.length >= least && a.length * 2 > (end ? answers : asked.length)) resolve(a[0]); else if (end) resolve(null); };
      if (!open) resolve(null);
      for (const node of asked) owedRead(async (signal) => { const r = await fetcher(`${base(node)}/round?id=${id}`, { signal }); if (!r.ok) return null; const c = decodeRoundContract(await bytesUpTo(r, OWED_ROUND_BYTES_MAX)); return toHex(roundId(c)) === id && roundLocks(c) ? c : null; })
        .then((c) => { open -= 1; if (c && template) { if (seriesRoundCheck(c, [template]).ok) resolve(c); } else if (c) { answers += 1; const k = toHex(encodeRoundContract(idBodyOf(c))); if (!votes.has(k)) votes.set(k, []); votes.get(k).push(c); } top(open === 0); });
    });
  };
  const readContract = async (id) => {
    const c = await readOneContract(id);
    if (!c || cachedOwed(id) === c || c.seriesId === undefined || c.seriesId === null) return c;
    // Without a checked census nobody can tell the seats from one box's many addresses: no votes, the round is left for the next scan (kanban #7858).
    // The template is waited for, but once only silent seats are left to ask for it, the votes are taken beside it
    const sid = toHex(c.seriesId), template = seriesTemplateHashed(sid, nodes, fetcher);
    // (kanban #7859). Beside a template still being read only a majority of all asked seats counts: what fewer say waits for it, and is read once
    let votes = null;
    const early = bondedSet ? seriesOnlySilent(sid).then(() => new Promise((sure) => { votes = agreedContract(id, null, sure); })) : new Promise(() => {});
    let good = await Promise.race([template.then(() => null), early]);
    if (!good) { const t = await template; good = t ? (seriesRoundCheck(c, [t]).ok ? c : await agreedContract(id, t)) : bondedSet ? await (votes || agreedContract(id, null)) : null; }
    if (good) keepRoundContract(id, good, 'the owed scan');
    return good;
  };
  const readOneContract = async (id) => {
    const kept0 = cachedOwed(id);
    if (kept0) return kept0;
    while (OWED_ASKING.has(id)) {
      await OWED_ASKING.get(id).catch(() => {});
      const keptAfter = cachedOwed(id);
      if (keptAfter) return keptAfter;
    }
    const listedBy = (listed.get(id) && listed.get(id).nodes) || null;
    let doneFlag = false;
    const run = new Promise((resolve) => {
      const asked = new Set();
      let open = 0, done = false, t = null;
      const finish = (val) => { if (done) return; done = true; clearTimeout(t); resolve(val); };
      const nextSeat = () => (listedBy && order.find((n) => !asked.has(n) && !round404Until(id, n) && listedBy.has(n)))
        || order.find((n) => !asked.has(n) && !round404Until(id, n));
      const ask = () => {
        clearTimeout(t);
        if (done) return;
        const held = cachedOwed(id);
        if (held) { finish(held); return; }
        const node = nextSeat();
        if (node === undefined) { if (!open) finish(null); return; }
        asked.add(node); open += 1;
        let answered = false, timedOut = false;
        const askedAt = Date.now();
        t = setTimeout(() => { if (!answered) { timedOut = true; slow(node); } ask(); }, OWED_NEXT_MS);
        owedRead(async (signal) => {
          const r = await fetcher(`${base(node)}/round?id=${id}`, { signal });
          if (!r.ok) {
            if (r.status === 404) noteRound404(id, node);
            return null;
          }
          const c = decodeRoundContract(await bytesUpTo(r, OWED_ROUND_BYTES_MAX));
          if (toHex(roundId(c)) === id && roundLocks(c)) {
            clearRound404(id, node);
            if (c.seriesId === undefined || c.seriesId === null) keepRoundContract(id, c, node);   // a series round once it is checked (readContract)
            return c;
          }
          return null;
        }).then((c) => {
          answered = true; open -= 1;
          const fast = !timedOut && Date.now() - askedAt <= OWED_FAST_MS;
          if (c && fast && !done) good(node); else if (!c || !fast) slow(node);
          if (done) return;
          if (c) finish(c); else ask();
        });
      };
      ask();
    }).finally(() => {
      doneFlag = true;
      if (OWED_ASKING.get(id) === run) OWED_ASKING.delete(id);
    });
    if (!doneFlag) OWED_ASKING.set(id, run);
    return run;
  };
  const contracts = new Map();
  // A CONTRACT READ ONCE IS KEPT: the id is its hash, so it is the round for good - not read again at every scan
  const wanted = [...new Set(matches.map((m) => m.id))].filter((id) => { const c = cachedOwed(id); if (c) contracts.set(id, c); return !c; });
  let at = 0;
  await Promise.all(Array.from({ length: Math.min(OWED_ROUND_READS, wanted.length) }, async () => {
    while (at < wanted.length) {
      const id = wanted[at++];
      const round = await readContract(id);
      if (round && !OWED_ROUNDS.has(id)) { OWED_ROUNDS.set(id, round); if (OWED_ROUNDS.size > 2000) OWED_ROUNDS.delete(OWED_ROUNDS.keys().next().value); }
      contracts.set(id, round);
    }
  }));
  // `report` (kanban #6892): how many nodes' signed lists were read, and how many rounds of his have no contract yet - whether this scan may count as one
  if (report) report({ answered: new Set(signerAt.values()).size, missed: new Set(matches.map((m) => m.id).filter((id) => !contracts.get(id))).size });
  const found = [];
  for (const m of matches) {
    const round = contracts.get(m.id);
    if (round) found.push({ roundIdHex: m.id, round, payout: m.payout, lock: m.lock, seed: m.seed, order: m.order });
  }
  return found;
}
const OWED_ROUNDS = new Map();   // round id -> its contract, read and checked once
const OWED_ASKING = new Map();   // round id -> in-flight readContract promise (kanban #3797)
export const forgetOwedRounds = () => { OWED_ROUNDS.clear(); OWED_ASKING.clear(); forgetRounds(); };
// how many orders of one market round the seed scan reads keys for (orders 0 ... ORDER_SCAN)
export const ORDER_SCAN = 32;
export const OWED_SLICE_MS = 8;   // a sliced scan's longest piece of work, one key more at the most (kanban #6892)
// how many rounds of one seat's /settled one owed scan derives keys for (newest first), and keys of one round it takes from one seat (kanban #1489)
export const OWED_SETTLED_MAX = 500, OWED_KEYS_PER_ROUND = 4096;
// how many node= entries one owed scan reads (each distinct node string once), and how many ids the whole scan derives keys for,
// over every site, the ids most sites list first (kanban #1832, #2002): a federation lobby names 7-14 seats, and they list the same
// settled rounds
export const OWED_NODES_MAX = 32, OWED_SCAN_IDS_MAX = 2000;

/**
 * THE ROUND'S FEDERATION WALLET IN THIS TAB - the one the payout and the stake were
 * collected into: the same secret (from the seed and the round) and the same store.
 */
export async function tabLockWallet({ round, roundId, invite, seed, LockClient, storage }) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so it has no wallet');
  const secret = lockSecretFor(seed, roundId);
  const store = storage ? lockStoreFor(storage, roundId, secret) : unkeptLockStore();
  return LockClient.join(invite, toHex(round.federationId), toHex(secret), store);
}

/**
 * 6d'S DESTINATION (24A.2): "the client withdraws it over Lightning through any listed
 * gateway". Measured before: the page collected the payout and the stake back into the
 * tab's own federation wallet and never withdrew - a winner who closed the tab kept
 * nothing. The whole withdrawable balance (after the gateway's and the federation's fees,
 * the stock client's own sum) goes to an invoice from the player's own wallet: made by
 * their connected wallet, or pasted. Nothing is remembered between withdraws.
 */
export async function withdrawCollected({ client, invoiceFor, amountMsat = null, gateways = [], onStep = () => {} } = {}) {
  const withdrawable = BigInt(await client.withdrawableMsat());
  if (withdrawable <= 0n) return { ok: false, final: true, withdrawableMsat: 0n, why: 'nothing in this tab\'s wallet to withdraw' };
  // AN AMOUNT THE PLAYER CHOSE (GROSS-INVOICE-2053: the same round tabs under Settings, for withdrawal): n x the stake or a
  // custom amount, never more than the wallet can send after the fees; unnamed, the whole withdrawable balance.
  const asked = amountMsat === null ? withdrawable : BigInt(amountMsat);
  if (asked <= 0n) return { ok: false, final: false, withdrawableMsat: withdrawable, why: 'a withdrawal is more than 0 sat' };
  if (asked > withdrawable) return { ok: false, final: false, withdrawableMsat: withdrawable, why: `the wallet can send ${withdrawable} msat after the fees, less than the ${asked} msat asked` };
  onStep(`asking the player's wallet for an invoice of ${asked} msat`);
  const inv = await invoiceFor(asked);
  if (!inv || !inv.ok) return { ok: false, final: false, withdrawableMsat: withdrawable, why: (inv && inv.why) || 'no invoice to withdraw to' };
  if (amountMsat !== null) {
    let named = null;
    try { named = decodeBolt11(inv.invoice).amountMsat; } catch (e) { return { ok: false, final: false, withdrawableMsat: withdrawable, why: `that is not an invoice (${e.message})` }; }
    if (named !== asked) return { ok: false, final: false, withdrawableMsat: withdrawable,
      why: `the invoice asks ${named === null ? 'any amount' : `${named} msat`}, and ${asked} msat was chosen - nothing was sent` };
  }
  onStep('withdrawing over Lightning');
  // the funded gateway preferred; the lock client never takes the gateway on the invoice's own node
  // kanban #3150: only a named gateway the federation lists is preferred
  const said = JSON.parse(await client.withdraw(inv.invoice, depositGateway('', await listedNamedGateways(client, gateways)) || undefined));
  const ok = said.state === 'Success';
  return { ok, final: ok, withdrawableMsat: withdrawable, invoiceMsat: said.invoice_msat == null ? null : BigInt(said.invoice_msat),
    state: said.state, gateway: said.gateway, balance_before: said.balance_before, balance_after: said.balance_after,
    preimage: typeof said.preimage === 'string' && /^[0-9a-f]{64}$/i.test(said.preimage) ? said.preimage.toLowerCase() : null,
    why: ok ? undefined : `the withdraw ended ${said.state}${said.state === 'Refunded' ? ' - the money is back in this tab\'s wallet' : ''}${said.why ? ` (${said.why})` : ''}` };
}

/**
 * THE WITHDRAW FROM THE PLAYER WALLET (§24A.1: the player "withdraws from over a Lightning invoice whenever he likes, in
 * any amount"; RULED 2026-09-25). The one wallet per seed and federation, opened as the stake opens it, handed to
 * the same withdraw the round's wallet uses (`withdrawCollected`): its whole withdrawable balance to an invoice from the
 * player's own Lightning wallet. A spend - called from the Withdraw press alone, never on a timer.
 */
export async function withdrawPlayerWallet({ round, invite, seed, LockClient, storage, invoiceFor, amountMsat = null, gateways = [], onStep = () => {} } = {}) {
  const client = await playerWallet({ round, invite, seed, LockClient, storage, onStep });
  let out;
  try { out = await withdrawCollected({ client, invoiceFor, amountMsat, gateways, onStep }); } catch (e) {
    // THE STOCK CLIENT'S ANSWER FOR A BALANCE ITS OWN SEND FEES WOULD EAT: nothing to withdraw, and nothing spent.
    if (!/too low to send any amount after fees/i.test(String((e && e.message) || e))) throw e;
    out = { ok: false, final: true, withdrawableMsat: 0n, why: 'nothing in the player wallet to withdraw after the send\'s fees' };
  }
  if (out.ok) ledgerAppend(storage, round.federationId, { kind: 'withdrawal', msat: String(out.invoiceMsat ?? out.withdrawableMsat), state: out.state });
  return { ...out, from: 'the player wallet' };
}

/**
 * A LOCK NO SIGNER NODE WILL SETTLE, BACK BY THE PLAYER'S OWN KEY AFTER ITS EXPIRY (§23.2's default
 * path: nobody acts, the lock expires, the player's key takes it back). W4 / 6d: a player the
 * fee-lock door refused, or a round that never settles - no signer node verified the lock or will
 * forfeit it, so refundStake (which asks the signer nodes where the lock is) finds nothing. The tab's
 * own record (saveLock) holds both locks whole. Each is asked where it stands, spending
 * nothing (lockStatus): gone - nothing to do; before its expiry - not final, and when it comes
 * back; expired - refunded into the tab's wallet, from where the withdraw takes it.
 */
// `given`: the locks to take back as the signer nodes named them (expiredBack) - for a lock this tab keeps no record of
export async function refundKept({ round, roundId, seed, curve, client, storage, kept = null, order = 0, locks: given = null } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so it has no lock to refund');
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  let locks;
  if (given && given.length) locks = given.map((l, i) => ({ kind: i ? 'lock' : 'stake', outpoint: l.outpoint, fields: l.fields }));
  else {
    const held = kept || savedLock(storage, { roundId, playerPubkey: player.pubkey });
    if (!held || !held.lock) return { ok: false, final: true, locks: [], why: 'this tab keeps no lock for this round' };
    locks = [{ kind: 'stake', outpoint: held.lock.outpoint, fields: held.lock.fields }];
    if (held.lock.feeLock) locks.push({ kind: 'fee', outpoint: held.lock.feeLock.outpoint, fields: held.lock.feeLock.fields });
  }
  const each = [];
  for (const l of locks) {
    const txid = toHex(l.outpoint.txid);
    const outIdx = Number(l.outpoint.outIdx);
    const amountMsat = BigInt(l.fields.amountMsat);
    const st = JSON.parse(await lockStatusOf(client, l.fields, txid, outIdx));
    if (!st.stored) { each.push({ kind: l.kind, state: 'gone', amountMsat }); continue; }
    const left = Number(st.stored.blocks_left);
    if (left > 0) {
      each.push({ kind: l.kind, state: 'waiting', amountMsat, blocksLeft: left, blockCount: Number(st.block_count), expiration: Number(l.fields.expiration) });
      continue;
    }
    const said = isArenaLock(l.fields)
      ? await arenaTakeBack(client, l.outpoint, { kind: 'refund' }, player.secret)
      : JSON.parse(await client.refund(txid, outIdx, JSON.stringify(lockFieldsToJson(l.fields)), toHex(player.secret)));
    each.push({ kind: l.kind, state: said.accepted === true ? 'refunded' : 'refused', amountMsat, error: said.error || null,
      balance_before: said.balance_before, balance_after: said.balance_after, txid: said.txid || null });
  }
  const refunded = each.filter((e) => e.state === 'refunded');
  const open = each.some((e) => e.state === 'waiting' || e.state === 'refused');
  return { ok: refunded.length > 0 && !open, final: !open, locks: each,
    refundedMsat: refunded.reduce((t, e) => t + e.amountMsat, 0n),
    balance_before: refunded.length ? refunded[0].balance_before : undefined,
    balance_after: refunded.length ? refunded[refunded.length - 1].balance_after : undefined };
}

/**
 * WHAT THIS SEED IS OWED IN THIS ROUND, SPENDING NOTHING (W4 / 6d). Measured before: the page
 * collected the payout and redeemed the stake into the TAB's wallet (bearer e-cash in
 * sessionStorage) every 5 s, and withdrawing waited for the player - a tab closed in between
 * lost it, and the federation no longer held it (run 15). So the page only LOOKS until the
 * player withdraws: the settlement (the payout to this key), the signer nodes' /stake-lock and
 * /forfeit (the stake back), and the federation's read-only lockStatus (a lock no signer node will
 * settle, after its expiry). `refund` and `redeem` are never called here.
 */
/**
 * A LOCK FOR A ROUND THE SIGNER NODES REFUSE, HANDED TO THEM FOR ITS RETURN (§23.2 REFUSED): POST
 * /refused-lock to every signer node of the round. Each keeps it only on its own record - it refuses the round, the lock
 * stakes no entry there, its image is A0 of a handout it holds for the round. Answers how many kept it, and each one's word.
 */
// A SEAT'S POST ANSWERED WITHIN SEAT_READ_MS, ITS BODY TOO, OR NOT AT ALL (kanban #3060, audit client r4-2-1): measured, one seat that took
// POST /refused-lock (or the handout re-hand) and never answered held lookOwed for good - Promise.all waited on it, so the stake was never
// owed back, not even by the player's own key after the lock's expiry. A seat silent past the bound is one that did not keep the lock.
async function seatPost(fetcher, url, opts, ms = SEAT_READ_MS) {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error(`no answer within ${ms} ms`)), ms); });
  try {
    return await Promise.race([(async () => {
      const r = await fetcher(url, { ...opts, signal: AbortSignal.timeout(ms) });
      return { status: r.status, text: await reasonUpTo(r, 4096) };   // kanban #3946: read up to the cut, not whole and then cut
    })(), late]);
  } finally { clearTimeout(timer); }
}

export async function handRefusedLock({ roundId, lock, nodes, fetcher = fetch } = {}) {
  const body = JSON.stringify({ outpoint: `${toHex(lock.outpoint.txid)}:${lock.outpoint.outIdx}`, fields: lockFieldsToJson(lock.fields) });
  const said = await Promise.all([...new Set(nodes || [])].map(async (node) => {
    try {
      const r = await seatPost(fetcher, `${String(node).replace(/\/+$/, '')}/refused-lock?round=${toHex(roundId)}`, { method: 'POST', body });
      return { node, status: r.status, why: r.text.trim().slice(0, 160) };
    } catch (e) { return { node, status: 0, why: String(e && e.message || e).slice(0, 160) }; }
  }));
  return { kept: said.filter((x) => x.status === 201).length, said };
}

/**
 * The stake owed back at once for the locks of a refused round - the stake and its node-fee lock, both to this seed's
 * refund key (measured live 07:26Z: 49a50535's stake came back and its 2000 msat fee lock stayed for its expiry) - or null
 * when no signer node keeps them as refused.
 */
// once per stake and page: the looks repeat every few seconds, the handout needs handing only once
const HANDOUT_HANDED = new Set();
// EXPIRED AND NOBODY FORFEITS IT (kanban #593, playtest 2026-10-23: round 07e4f3fa's 90 + 4 sat lay in federation 337ae01a past their
// expiry, 157,403, and Rescan said "waiting - no signer node gave a forfeit of this lock: ... that run is VOID with score 0" forever): the
// signer nodes name the lock but sign no forfeit, so §23.2's default path takes it - after its expiry the player's own key takes it back.
// Owed by refund when every lock still stored is past its expiry; null while any is before it (or no wallet to ask).
async function expiredBack(client, locks) {
  if (!client) return null;
  const back = [];
  for (const l of locks || []) {
    const st = JSON.parse(await lockStatusOf(client, l.fields, toHex(l.outpoint.txid), Number(l.outpoint.outIdx)));
    if (!st.stored) continue;
    if (Number(st.stored.blocks_left) > 0) return null;
    back.push({ outpoint: l.outpoint, fields: l.fields });
  }
  if (!back.length) return null;
  return { state: 'owed', how: 'refund', msat: back.reduce((t, l) => t + BigInt(l.fields.amountMsat), 0n), locks: back };
}

// A STAKE NO FORFEIT CAME FOR, WITH WHEN IT COMES BACK ANYWAY (kanban #3006, feedback #346: "180 sat still waiting - no signer node gave
// a forfeit of this lock", shown nowhere in the wallet and with no word of when): the locks go back to the player's key at their
// expiry (§23.2 default path, expiredBack), so the waiting answer carries the latest expiry of them - the Rescan line and the pending
// chip say it, instead of a wait with no end.
export function waitingForfeit(locks, msat, why) {
  const at = (locks || []).map((l) => Number(l && l.fields && l.fields.expiration)).filter((x) => Number.isInteger(x) && x > 0);
  return { state: 'waiting', how: 'forfeit', refused: true, msat, why, ...(at.length ? { expiration: Math.max(...at) } : {}) };
}

async function refusedReturn({ ask, roundId, playerPubkey, locks, nodes, fetcher, client, handoutBody = null, curve = null, contractIdOf = null }) {
  const still = [];
  for (const lock of (locks || []).filter((l) => l && l.outpoint)) {
    const st = JSON.parse(await lockStatusOf(client, lock.fields, toHex(lock.outpoint.txid), Number(lock.outpoint.outIdx)));
    if (st.stored) still.push(lock);
  }
  if (!still.length) return null;
  // PAST ITS EXPIRY, THE PLAYER'S OWN KEY TAKES IT BACK BEFORE ANY SEAT IS ASKED (kanban #3060): the federation's read-only status decides it,
  // so an expired lock never waits on a seat's answer (measured: one silent seat held this whole look)
  { const back = await expiredBack(client, still); if (back) return back; }
  if (!(await ask.may())) return null;   // its entry may still go in: not handed over as refused either (kanban #7819)
  // THE STAKE'S HANDOUT HANDED AGAIN FIRST (kanban #593): a seat keeps the lock only against a handout it holds for the round,
  // and an order cut off mid-join (a seat restarting) may have reached a seat with its lock and without its handout. The tab
  // kept the handout's bytes with the lock; a seat that holds it already answers so
  const handKey = `${toHex(roundId)}:${toHex(playerPubkey)}`;
  // WITH ITS STAKE LOCK SHOWN (kanban #2415, #2481): a stranger's junk handouts can push a never-entered handout out of a full round (#2136),
  // and a seat refuses a new handout for a round it refuses; the lock the federation holds (x-arena-stake-lock, the header a lock-first
  // client sends, #1596) is what lets the seat take this one back - and keeps it from being pushed out again
  if (handoutBody && !HANDOUT_HANDED.has(handKey)) {
    HANDOUT_HANDED.add(handKey);
    const stake = still.find((l) => l.fields && l.fields.paymentImage && l.fields.paymentImage.kind === 'point');
    const shown = stake ? { headers: { 'x-arena-stake-lock': JSON.stringify({ outpoint: `${toHex(stake.outpoint.txid)}:${stake.outpoint.outIdx}`, fields: lockFieldsToJson(stake.fields) }) } } : {};
    await Promise.all([...new Set(nodes || [])].map((node) => seatPost(fetcher, `${String(node).replace(/\/+$/, '')}/handout`, { method: 'POST', body: handoutBody, ...shown }).catch(() => null)));   // kanban #3060
  }
  let kept = 0;
  // the seats at once, the locks in order (kanban #3060, #3166): each seat's answer is bounded by SEAT_READ_MS and every seat is asked in
  // parallel, but the stake (point) locks reach every seat before any fee (hash) lock - a seat keeps a refused fee lock beside the handout
  // whose kept stake lock is of the same transaction (kanban #1945), and a fee that raced ahead of its stake at one seat was kept there
  // under another try's fee id, so its forfeit never gathered and stake plus fee waited for the expiry. Two bounds at most, not one per lock.
  const isStake = (l) => !!(l.fields && l.fields.paymentImage && l.fields.paymentImage.kind === 'point');
  for (const batch of [still.filter(isStake), still.filter((l) => !isStake(l))]) {
    for (const h of await Promise.all(batch.map((lock) => handRefusedLock({ roundId, lock, nodes, fetcher })))) kept += h.kept > 0 ? 1 : 0;
  }
  if (!kept) return null;
  const msat = still.reduce((t, l) => t + BigInt(l.fields.amountMsat), 0n);
  const at = (l) => `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`;
  const named = await findLock({ roundId, playerPubkey, nodes, fetcher });
  // every version the seats name for each outpoint (kanban #1273): a changed one listed first does not stand in for the real one
  const versions = still.map((l) => named.filter((n) => at(n) === at(l))).filter((v) => v.length);
  const found = versions.map((v) => v[0]);
  if (!found.length) return (await expiredBack(client, still)) || waitingForfeit(still, msat, 'handed to the seats, and none names it yet');
  for (const v of versions) {
    let f = null;
    for (const l of v) {
      f = await returnOf({ ask, lock: l, roundId, nodes, fetcher,
        check: forfeitCheck({ curve, fields: l.fields, storedId: await storedIdAt(client, l), contractIdOf }) });
      if (f.ok) break;
    }
    if (!f.ok) return (await expiredBack(client, still)) || waitingForfeit(still, msat, f.why);
  }
  const owed = found.reduce((t, l) => t + BigInt(l.fields.amountMsat), 0n);
  return { state: 'owed', how: 'forfeit', refused: true, msat: owed };
}

// THE FEE LOCK AS THE SEATS NAME IT (kanban #5414 #7978): a browser that never saw the round (the same phrase, empty storage) has no saved lock,
// and /stake-lock names the stake lock only - a called-off round gave back 90 of 100 sat. The entry carries the fee lock's outpoint (GET
// /entry?id=), its fields come from GET /order-locks?entry=. NOTHING HERE IS A SEAT'S WORD ALONE: the entry hashes to the id asked and is this
// player's in this round, the fields refund to this player's key, and the guardians hold exactly their contract at that outpoint. Every seat is
// asked and every version tried. { fee: { outpoint, fields }, entryId } - { none: true } when there is no fee lock or it is spent -
// { unknown: why } when that could not be told (never read as none).
async function namedFeeLock({ roundId, player, nodes, fetcher = fetch, client, contractIdOf, hint = null }) {
  try {
    const locks = await findLock({ roundId, playerPubkey: player.pubkey, nodes, fetcher });
    const ids = [...new Set([hint, ...locks.filter((l) => !l.refused).map((l) => l.entryId)].filter((x) => typeof x === 'string' && /^[0-9a-f]{64}$/i.test(x)).map((x) => x.toLowerCase()))].slice(0, LOCKS_PER_SEAT);
    // no seat names an entry: "none" only on the word of more than half of them
    if (!ids.length) return locks.answered * 2 > locks.asked ? { none: true } : { unknown: 'no seat names this seed\'s entry, so its fee lock is not known yet' };
    const bases = [...new Set((nodes || []).map((n) => seatBaseOf(n).base))];
    const refund = toHex(refundKeyOf(player.pubkey)), round = toHex(roundId), mine = toHex(player.pubkey);
    const entryAt = async (base, id) => {
      try {
        const r = await fetcher(`${base}/entry?id=${id}`, { signal: AbortSignal.timeout(SEAT_READ_MS) });
        if (!r.ok) return null;
        const e = decodeEntryContract(await bytesUpTo(r, SEAT_ANSWER_BYTES_MAX));
        return toHex(entryId(e)) === id && toHex(e.roundId) === round && toHex(e.playerPubkey) === mine ? e : null;
      } catch { return null; }
    };
    // an entry is its hash: the first seat that has it is enough, and one that never answers costs no time (the whole collect has 120 s)
    const firstOf = (reads) => Promise.any(reads.map(async (r) => { const v = await r; if (!v) throw new Error('none'); return v; })).catch(() => null);
    const entries = (await Promise.all(ids.map(async (id) => ({ id, e: await firstOf(bases.map((b) => entryAt(b, id))) })))).filter((x) => x.e);
    if (!entries.length) return { unknown: 'no seat gave this seed\'s entry, so its fee lock is not known yet' };
    let unknown = null;
    for (const { id, e } of entries) {
      const outpoint = e.feeLockOutpoint;
      if (outpoint.txid.every((b) => b === 0)) continue;   // this entry has no fee lock
      const versions = (await Promise.all(bases.map(async (base) => {
        try {
          const r = await fetcher(`${base}/order-locks?entry=${id}`, { signal: AbortSignal.timeout(SEAT_READ_MS) });
          if (!r.ok) return null;
          const fields = lockFieldsFromJson((await readJsonUpTo(r, SEAT_ANSWER_BYTES_MAX)).fee);
          return toHex(fields.refundPk) === refund ? fields : null;
        } catch { return null; }
      }))).filter(Boolean);
      if (!versions.length) { unknown = 'no seat gave the fields of this seed\'s fee lock'; continue; }
      // BOTH KINDS OF LOCK ARE READ at the outpoint: a version of the wrong kind must not make a stored lock read as spent
      const read = async (arena) => {
        if (!client || typeof (arena ? client.arenaLockStatus : client.lockStatus) !== 'function') return null;
        try { return JSON.parse(await lockStatusOf(client, { arena }, toHex(outpoint.txid), Number(outpoint.outIdx))); } catch { return null; }
      };
      const st = { false: await read(false), true: await read(true) };
      const stored = [st.false, st.true].some((x) => x && x.stored);
      const fields = versions.find((f) => {
        const s = st[isArenaLock(f)]; let c = null;
        try { c = String(isArenaLock(f) ? toHex(arenaLockContractId(f)) : contractIdOf(f)).toLowerCase(); } catch { c = null; }
        return !!(s && s.stored) && c === String(s.stored.contract_id || '').toLowerCase();
      });
      if (fields) return { fee: { outpoint, fields }, entryId: id };
      if (stored || !versions.some((f) => st[isArenaLock(f)])) unknown = 'the federation did not confirm the fee lock the seats name';
    }
    return unknown ? { unknown } : { none: true };
  } catch (e) { return { unknown: `the fee lock was not looked up: ${String((e && e.message) || e).slice(0, 80)}` }; }
}

// THE ORDER'S FEE LOCK AS THIS TAB KEPT IT (kanban #2149): the given record's, else this seed's saved lock's, else - with `seek` - the one the
// seats name (#7978). { fee } or { fee: null }; `unknown` when this browser has no record of the lock and the seats could not tell either.
async function keptFeeLock({ kept, storage, roundId, player, seek = null }) {
  let k = null;
  try { k = kept && kept.lock && kept.lock.feeLock ? kept : (storage ? savedLock(storage, { roundId, playerPubkey: player.pubkey }) : null); } catch { k = null; }
  const fee = k && k.lock && k.lock.feeLock;
  if (fee && fee.outpoint && fee.fields) return { fee };
  if (!seek) return { fee: null };
  const named = await namedFeeLock({ ...seek, roundId, player });
  return { fee: named.fee || null, ...(named.unknown && !(kept && kept.lock) && !(k && k.lock) ? { unknown: named.unknown } : {}) };
}

// EVERY LOCK THIS TAB MADE FOR THE ROUND (kanban #2451, #2497): the stake lock and the order's fee lock, as the given record or this seed's
// saved lock keeps them, each { outpoint, fields, fee }. The seats' word decides nothing here - one seat may name the fee lock as the stake lock.
// Only a fee lock no record names is taken from the seats, checked against the guardians (namedFeeLock, #7978; `seek`).
async function keptLocksOf({ kept, storage, roundId, player, seek = null }) {
  const out = [];
  const add = (l, fee) => { if (l && l.outpoint && l.fields && !out.some((o) => lockAt(o) === lockAt(l))) out.push({ outpoint: l.outpoint, fields: l.fields, fee }); };
  let k = null;
  try { k = kept && kept.lock ? kept : (storage ? savedLock(storage, { roundId, playerPubkey: player.pubkey }) : null); } catch { k = null; }
  if (k && k.lock) add(k.lock, false);
  const own = k && k.lock && k.lock.feeLock ? { fee: k.lock.feeLock } : await keptFeeLock({ kept, storage, roundId, player, seek });
  add(own.fee, true);
  if (own.unknown) out.feeUnknown = own.unknown;
  return out;
}
const lockAt = (l) => `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`;

/** The page's ask for this round's refused locks (lock-return.js): over the locks its own record holds, the ones kept aside with them. */
function askerOf({ round, roundId, player, curve, kept = null, storage, nodes, fetcher, joining = false }) {
  const who = { roundId, playerPubkey: player.pubkey };
  const entry = () => { const r = lockRecordOf(storage, who).record || kept; return (r && (r.entry || r.committedTo)) || null; };
  return returnAsker({ round, roundId, player, curve, joining,
    own: async () => [...await keptLocksOf({ kept, storage, roundId, player }), ...orphanLocksOf(storage, { ...who, seed: player.seed }).filter((l) => l.fields)],
    held: async () => { const id = entry(); return !!id && (await entryHeldAt({ entryId: id, nodes, fetcher })).heldBy.length > 0; } });
}
// NOT WHILE THE SEATS HAND AN ORDER'S LOCKS ON (kanban #6087): an unsigned ask begins a return too, at a seat that holds the entry's claim
const RESTING = 'the round closed less than 5 minutes ago and its seats are still handing the locks on: the return is asked for after that';
/** One named lock's forfeit. A refused lock is asked for with the page's signature or not at all: a node of before #7819 begins that return for anybody. An entry's
 *  lock is signed for once the round takes none any more: a seat that holds the entry without the page's claim (lock-claim.js) returns it on that alone. */
async function returnOf({ ask, lock, ...rest }) {
  if (ask.resting()) return { ok: false, why: RESTING };
  const sig = lock.refused || ask.closed() ? await ask.sign(lock.entryId, lock) : null;
  if (lock.refused && !sig) return { ok: false, why: 'the seats keep that lock as refused, and this page does not ask for it back now: it is not in its record, or its entry may still go in' };
  return forfeitOf({ ...rest, entryId: lock.entryId, named: isArenaLock(lock.fields), sig });
}
/** The fee lock's return under its entry: signed when it is time; a seat that holds the entry's stake lock and its claim needs no signature. */
const feeReturnOf = async ({ ask, entryId, fee, ...rest }) => ask.resting() ? { ok: false, why: RESTING } : forfeitOf({ ...rest, entryId, lock: 'fee', named: isArenaLock(fee.fields), sig: await ask.sign(entryId, fee) });

// THE TAB'S KEPT FEE LOCK, WHILE THE FEDERATION STILL HOLDS IT (kanban #1642): null when there is none or it is spent; else the fee's own
// state, read the way the stake's is - { state: 'owed', how: 'refund', locks } past its expiry, { state: 'owed', how: 'forfeit', entryId } when
// the seats give its forfeit, { state: 'waiting' } otherwise. `fee: true` marks it: collectOwed redeems it alone (redeemFee), never the stake again.
async function keptFeeHeld({ ask, round, roundId, player, kept, storage, client, nodes, fetcher, curve, contractIdOf, settled = false }) {
  let k = null;
  try {
    k = kept && kept.lock && kept.lock.feeLock ? kept : savedLock(storage, { roundId, playerPubkey: player.pubkey });
  } catch { k = null; }
  let fee = k && k.lock && k.lock.feeLock, namedUnder = null;
  // A ROUND THAT ENDED WITH A RESULT: the seats are not asked for a fee lock this browser does not know (kanban #7978)
  if (!fee && !settled) {
    const named = await namedFeeLock({ roundId, player, nodes, fetcher, client, contractIdOf });
    // a browser with no record of this round's lock stays open until the seats could tell (kanban #7978)
    if (named.unknown && !(kept && kept.lock) && !(k && k.lock)) return { state: 'waiting', fee: true, why: named.unknown };
    fee = named.fee; namedUnder = named.entryId;
  }
  if (!fee || !fee.outpoint || !fee.fields) return null;
  let st; try { st = JSON.parse(await lockStatusOf(client, fee.fields, toHex(fee.outpoint.txid), Number(fee.outpoint.outIdx))); } catch { return { state: 'waiting', fee: true, msat: BigInt(fee.fields.amountMsat), why: 'the federation was not read for the fee lock' }; }
  if (!st || !st.stored) return null;
  const msat = BigInt(fee.fields.amountMsat);
  const left = Number(st.stored.blocks_left);
  if (!(left > 0)) return { state: 'owed', how: 'refund', fee: true, msat, locks: [{ outpoint: fee.outpoint, fields: fee.fields }] };
  // the entry its forfeit is asked under: the kept record's, else the one the seats name for this seed's stake lock
  let entryId = namedUnder || (k && k.entry) || null;
  if (!entryId) { try { const named = await findLock({ roundId, playerPubkey: player.pubkey, nodes, fetcher }); entryId = (named.find((l) => l.entryId) || {}).entryId || null; } catch { entryId = null; } }
  const waiting = { state: 'waiting', how: 'forfeit', fee: true, msat, blocksLeft: left, blockCount: Number(st.block_count), expiration: Number(fee.fields.expiration) };
  if (!entryId) return { ...waiting, why: 'no seat names this seed\'s entry, so the fee lock\'s forfeit cannot be asked yet' };
  const f = await feeReturnOf({ ask, entryId, fee, roundId, nodes, fetcher,
    check: forfeitCheck({ curve, fields: fee.fields, storedId: st.stored.contract_id || null, contractIdOf }) });
  if (f.ok) return { state: 'owed', how: 'forfeit', fee: true, msat, entryId };
  return { ...waiting, why: f.why };
}

/** THE KEPT FEE LOCK ALONE, REDEEMED BY ITS FORFEIT (kanban #1642): the stake already came back; the fee forfeit the seats give now. */
export async function redeemFee({ round, roundId, invite, seed, curve, LockClient, storage, nodes, fetcher = fetch, client: given = null,
  entryId = null, kept = null, onStep = () => {}, order = 0, joining = false } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so its fee is not a lock');
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  const k = kept && kept.lock && kept.lock.feeLock ? kept : (storage ? savedLock(storage, { roundId, playerPubkey: player.pubkey }) : null);
  let fee = k && k.lock && k.lock.feeLock, eid = entryId || (k && k.entry) || null, joined = given;
  if (!fee) {
    joined = joined || await LockClient.join(invite, toHex(round.federationId), toHex(lockSecretFor(seed, roundId)),
      storage ? lockStoreFor(storage, roundId, lockSecretFor(seed, roundId)) : unkeptLockStore());
    const named = await namedFeeLock({ roundId, player, nodes, fetcher, client: joined, contractIdOf: contractIdVia(LockClient || (joined && joined.constructor)), hint: eid });
    if (!named.fee) return { ok: false, final: false, why: named.unknown || 'this tab keeps no fee lock for this round', client: joined };
    fee = named.fee; eid = named.entryId;
  }
  if (!eid) { const named = await findLock({ roundId, playerPubkey: player.pubkey, nodes, fetcher }); eid = (named.find((l) => l.entryId) || {}).entryId || null; }
  if (!eid) return { ok: false, final: false, why: 'no seat names this seed\'s entry, so the fee lock\'s forfeit cannot be asked yet' };
  onStep('asking the seats for the forfeit of the fee lock');
  const client = joined || await LockClient.join(invite, toHex(round.federationId), toHex(lockSecretFor(seed, roundId)),
    storage ? lockStoreFor(storage, roundId, lockSecretFor(seed, roundId)) : unkeptLockStore());
  const cid = contractIdVia(LockClient || (client && client.constructor));
  const f = await feeReturnOf({ ask: askerOf({ round, roundId, player, curve, kept, storage, nodes, fetcher, joining }), entryId: eid, fee, roundId, nodes, fetcher,
    check: forfeitCheck({ curve, fields: fee.fields, storedId: await storedIdAt(client, fee), contractIdOf: cid }) });
  if (!f.ok) return { ok: false, final: false, why: f.why, client };
  onStep('redeeming the fee lock');
  // an arena lock (2.0) is taken back by the seats' cancel, as redeemStake takes it; a hash lock by the forfeit's redeem
  const said = isArenaLock(fee.fields)
    ? await arenaTakeBack(client, fee.outpoint, { kind: 'cancel', signers: f.signers, signature: f.signature }, player.secret)
    : JSON.parse(await client.redeem(toHex(fee.outpoint.txid), Number(fee.outpoint.outIdx),
      JSON.stringify(lockFieldsToJson(fee.fields)), f.signature, toHex(player.secret)));
  const ok = said.accepted === true;
  return { ok, final: ok, fee: true, amountMsat: BigInt(said.amount_msat || 0), forfeitFrom: f.from,
    balance_before: said.balance_before, balance_after: said.balance_after,
    why: ok ? undefined : said.error || 'the federation did not accept the fee lock\'s redeem', client };
}

/**
 * EVERY OTHER LOCK THIS BROWSER SUBMITTED FOR THE ROUND (kanban #2460, state audit 2026-11-12 SM1 page-4): a refused record kept aside
 * (arena.lock.orphan.*, #1584), an intent left by a closed tab (#1162, copied there too) and an intent still kept with its transaction named.
 * 'refused' was read from a few "not stored" answers, not from the guardians' word, so such a lock may be stored after all, under this
 * player's refund key. Each lock: { outpoint, fields } - fields null when the record cannot rebuild them (an intent from before #2460).
 */
function orphanLocksOf(storage, { roundId, playerPubkey, seed, saved = null }) {
  if (!storage) return [];
  const tag = `${toHex(roundId)}.${toHex(playerPubkey).slice(0, 16)}`;
  const records = [];
  try {
    for (let i = 0; i < storage.length; i++) { const k = storage.key(i); if (k && k.startsWith(`arena.lock.orphan.${tag}.`)) records.push(readJson(storage, k)); }
  } catch { /* storage refused */ }
  const intent = readJson(storage, lockIntentKey(roundId, playerPubkey));
  if (intent && intent.txid) records.push(intent);
  if (saved) records.push(saved);   // kanban #7781
  const locks = [];
  for (const r of records.filter(Boolean)) {
    try {
      if (r.outpoint && r.fields) {
        locks.push({ outpoint: { txid: fromHex(r.outpoint.txid), outIdx: BigInt(r.outpoint.outIdx) }, fields: lockFieldsFromJson(r.fields), ...(r.gone ? { gone: true } : {}) });
        if (r.feeLock && r.feeLock.outpoint && r.feeLock.fields)
          locks.push({ outpoint: { txid: fromHex(r.feeLock.outpoint.txid), outIdx: BigInt(r.feeLock.outpoint.outIdx) }, fields: lockFieldsFromJson(r.feeLock.fields), ...(r.gone ? { gone: true } : {}) });
        continue;
      }
      if (!r.txid) continue;
      const outs = Array.isArray(r.outputs) && r.outputs.length ? r.outputs : [{ role: 'stake', outIdx: 0 }];
      const arena = !!(r.arena || (r.submitted && r.submitted.arena === true));
      for (const o of outs) {
        let fields = null;
        if (arena) fields = arenaOrphanFields(r, o, { roundId, seed });
        else if (r.claimPk && r.refundPk && o.amountMsat !== undefined && Number.isFinite(o.expiration)) {
          const paymentImage = o.role === 'fee' ? { kind: 'hash', bytes: sha256(feeSecretFor(seed, roundId)) }
            : { kind: 'point', bytes: decodeHandout(fromHex(r.body)).commitments[0] };
          fields = { paymentImage, amountMsat: BigInt(o.amountMsat), claimPk: fromHex(r.claimPk), refundPk: fromHex(r.refundPk), expiration: o.expiration };
        }
        locks.push({ outpoint: { txid: fromHex(r.txid), outIdx: BigInt(o.outIdx) }, fields, ...(arena ? { arena: true } : {}), ...(r.gone ? { gone: true } : {}) });
      }
    } catch { /* a record that does not read is left as it is */ }
  }
  return locks;
}
/** An Arena lock's fields rebuilt from what the record keeps (kanban #7959), taken only when they compute the output's own contract id; else null. */
function arenaOrphanFields(r, o, { roundId, seed }) {
  try {
    const { claimKeys, threshold } = r.arena || {};
    if (!claimKeys || !r.refundPk || !o.contractId || !Number.isFinite(o.expiration) || !Number.isFinite(o.fallbackAfter)) return null;
    const paymentImage = o.role === 'fee' ? { kind: 'hash', bytes: sha256(feeSecretFor(seed, roundId)) }
      : { kind: 'point', bytes: decodeHandout(fromHex(r.body)).commitments[0] };
    const fields = { paymentImage, amountMsat: BigInt(o.amountMsat), roundId, claimKeys: claimKeys.map((k) => fromHex(k)), threshold,
      refundPk: fromHex(r.refundPk), expiration: o.expiration, fallbackAfter: o.fallbackAfter, arena: true };
    return toHex(arenaLockContractId(fields)) === String(o.contractId).toLowerCase() ? fields : null;
  } catch { return null; }
}
/** The federation's status of an orphaned lock: an Arena one is asked as one, also when its fields could not be rebuilt. */
const orphanStatus = (client, l) => lockStatusOf(client, l.fields || (l.arena ? { arena: true } : null), toHex(l.outpoint.txid), Number(l.outpoint.outIdx));
/**
 * WHAT A ROUND HAS ALREADY PUT INTO THE WALLET (kanban #7032: a winner read "990 sat, 270 pending" with 90 sat to come): this seed's notes of the
 * payout it collected (one per federation) and of the stake it took back, each written in the same step as its money, summed per leg
 * -> { stake, payout } in msat. An order's notes are its own.
 */
export function landedMsat(storage, { roundId, seed, curve, order = 0 } = {}) {
  const sum = { stake: 0n, payout: 0n };
  if (!storage) return sum;
  const mine = toHex(refundKeyOf(playerFor({ id: roundId }, { seed, curve, order }).pubkey)).slice(0, 16);
  const own = new RegExp(`^arena\\.(payout|stakeback)\\.${toHex(roundId)}\\.${mine}(?:\\.[0-9a-f]{16})?${order ? `\\.o${Number(order)}` : ''}$`);
  for (const k of storageKeys(storage)) {
    const leg = own.exec(k);
    if (!leg) continue;
    try { const a = String(JSON.parse(storage.getItem(k)).amountMsat); if (/^\d+$/.test(a)) sum[leg[1] === 'payout' ? 'payout' : 'stake'] += BigInt(a); } catch { /* an unreadable note counts nothing */ }
  }
  return sum;
}

/** THE ORPHANED LOCKS THE FEDERATION STILL HOLDS (kanban #2460): null when none is; waiting while any is before its expiry (or cannot be
 * rebuilt); else owed by the player's refund key, the locks named for refundKept. Outpoints in `except` (the kept record's) are not counted twice. */
async function orphansHeld(client, locks, except = new Set()) {
  const at = (l) => `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`;
  const seen = new Set(except);
  const back = [];
  let waiting = null; let msat = 0n;
  for (const l of locks) {
    if (seen.has(at(l))) continue;
    seen.add(at(l));
    const st = JSON.parse(await orphanStatus(client, l));
    if (!st || !st.stored) continue;
    if (l.fields) msat += BigInt(l.fields.amountMsat);
    if (Number(st.stored.blocks_left) > 0 || !l.fields) {
      waiting = waiting || { state: 'waiting', how: 'refund', orphan: true, blockCount: Number(st.block_count),
        ...(l.fields ? { expiration: Number(l.fields.expiration) } : { why: `an earlier lock of this round (transaction ${at(l).slice(0, 16)}…) is still stored, and this browser keeps too little of it to refund it` }) };
      continue;
    }
    back.push({ outpoint: l.outpoint, fields: l.fields });
  }
  if (waiting) return { ...waiting, msat };
  if (!back.length) return null;
  return { state: 'owed', how: 'refund', orphan: true, msat, locks: back };
}

export async function lookOwed({ round, roundId, seed, curve, nodes, fetcher = fetch, client = null, storage = null, kept = null, order = 0, LockClient = null,
  joining = false } = {}) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so nothing in it is owed from a lock');
  const player = playerFor({ ...round, id: roundId }, { seed, curve, order });
  const ask = askerOf({ round, roundId, player, curve, kept, storage, nodes, fetcher, joining });
  const mine = toHex(refundKeyOf(player.pubkey));
  const rid = toHex(roundId);
  const note = (k) => { try { const v = storage && storage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; } };
  // STILL AT ITS OUTPOINT? The federation's read-only answer; without a wallet it is not asked.
  // (an Arena lock is read with its own call: `fields` says which; a payout output is a stock contract)
  const held = async (txid, outIdx, fields = null) => !client || !!JSON.parse(await lockStatusOf(client, fields, txid, Number(outIdx))).stored;
  // THE SETTLEMENT THE ROUND'S THRESHOLD OF SEATS AGREES ON (kanban #1163): "none" only on their word, never one seat's
  const s = await settlementOf({ roundId, nodes, fetcher, needed: settlementAgreement(round, nodes), payee: mine, ...seatProofs(round, curve) });
  const contractIdOf = contractIdVia(LockClient || (client && client.constructor));
  let payoutUnread = 0;   // the payout's status answer carried no block count: not read, and not "not there" (kanban #8061)
  const heldPayout = async (txid, outIdx, p) => {
    if (!client) return true;
    const st = JSON.parse(await lockStatusOf(client, null, txid, Number(outIdx)));
    if (!st || st.block_count == null || !Number.isFinite(Number(st.block_count))) { payoutUnread = 1; return false; }
    if (!st.stored) return false;
    if (typeof contractIdOf !== 'function') return true;
    let c = null;
    try { c = String(contractIdOf({ paymentImage: { kind: 'hash', bytes: '00'.repeat(32) }, amountMsat: String(p.msat), claimPk: mine, refundPk: mine, expiration: 0 }) || '').toLowerCase(); } catch { c = null; }
    const stored = String(st.stored.contract_id || '').toLowerCase();
    return !(/^[0-9a-f]{64}$/.test(c || '') && /^[0-9a-f]{64}$/.test(stored) && c !== stored);
  };
  let payout;
  const paidNote = note(noteKeyOf(PAYOUT_NOTE, roundId, mine, order));
  if (paidNote) payout = { state: 'collected', msat: BigInt(paidNote.amountMsat) };
  else if (!s.ok) payout = { state: 'waiting', why: s.why };
  else {
    const at = s.moved.payouts.findIndex((x) => isQualifierTo(x, mine));
    if (at < 0) payout = { state: 'none' };
    // ALREADY SPENT - only this key can: collected before (another tab, an earlier build's timer).
    // A SHORT SETTLEMENT IS NO PROOF OF "GONE" (kanban #2748, #1489 r7-client-1): one seat's ACCEPTED answer naming a made-up txid that pays
    // this key (settlementOf's `short`, below the threshold) found nothing at its outpoint, read 'gone', and the record closed as final -
    // the real settlement the honest seats then accepted was never collected. Below the threshold an outpoint that holds nothing waits.
    // THE CONTRACT AT THE OUTPOINT IS THIS PAYOUT'S (kanban #4287, audit #4138 q93-page-settle-1): any contract the federation held at the
    // outpoint one seat named (another winner's payout, a stake lock) read as this key's payout of any amount - Withdraw shown, the collect
    // pause dropped, a refund the guardians refuse asked for ever. The stored contract id must be the payout's, as heldByGuardians checks a lock
    else if (await heldPayout(s.txid, at, s.moved.payouts[at])) payout = { state: 'owed', msat: BigInt(s.moved.payouts[at].msat) };
    else if (payoutUnread) payout = { state: 'waiting', why: 'the federation could not be read about this payout' };
    else if (s.short) payout = { state: 'waiting', why: `only ${s.agreeing} of the ${s.needed} seats needed name this settlement yet, and its payout is not at its outpoint` };
    else payout = { state: 'gone', msat: BigInt(s.moved.payouts[at].msat) };
  }
  let stake;
  let lockAnswers = null;
  let unread = 0;   // locks of this look the federation could not be read about (kanban #8061): never final while one is left
  const backNote = note(noteKeyOf(STAKE_NOTE, roundId, mine, order));
  // LOST, WITH ANOTHER LOCK OF THIS PLAYER BESIDE THE STAKED ONE (kanban #7814): the other one kept the look open, and its reason stood in for the run's, so the player
  // read a wait. `lostBeside` says the round is lost, and the stake's msat is then the other lock alone. Asked of the seats for a lock the guardians no longer hold: one that
  // came back to the player before is given its forfeit again, and was not lost
  const lostSaidIn = (f) => !f.ok && /that run is \S+ with score/.test(f.why)
    && !/not ACCEPTED at this signer node|still inside its window|keeps no record of what its settlement moved/.test(f.why);
  const lostOf = async (locks) => payout.state === 'none' && (await Promise.all([...new Set(locks.map((l) => l.entryId).filter(Boolean))].map((entryId) => forfeitOf({ roundId, entryId, nodes, fetcher })))).some(lostSaidIn);
  let named = [];
  if (backNote) stake = { state: 'collected', msat: BigInt(backNote.amountMsat), ...(backNote.lostBeside ? { lostBeside: true } : {}) };
  else {
    // ASKED WITH OR WITHOUT A SETTLEMENT (kanban #593, playtest 2026-10-23: round 8464c5fd never ran - no settlement - and its
    // seats had already signed the forfeit of the player's unfilled order; the page asked them nothing and said the 100 sat came
    // back only at the lock's expiry, 1834 blocks on, and showed it nowhere): the signer nodes name the lock and sign its
    // forfeit whenever they owe it, settled or not
    const locks = await findLock({ roundId, playerPubkey: player.pubkey, nodes, fetcher });
    lockAnswers = locks.said ? { asked: locks.asked, answered: locks.answered, said: locks.said } : null;
    // NOBODY ANSWERED IS NOT "NO LOCK" (playtest 2026-10-04: a DELIVERED player's 96 sat stake was never
    // asked back - the page's record of the round ended as if nothing were owed): with no signer node answering where
    // the lock is, the stake is still waiting and the round is looked at again.
    // ONLY THE NAMED LOCKS THE FEDERATION HOLDS (kanban #1238; the seats already answer by this seed's refund key, the guardians check it at the spend)
    named = [...locks];
    const real = await heldByGuardians(client, named, contractIdOf);
    unread = real.unread;
    // none of the named locks is held while this tab's own lock still is: the seats named a lock that is not this stake's
    const ownHeld = async () => {
      if (!client) return false;
      let k = null; try { k = kept || savedLock(storage, { roundId, playerPubkey: player.pubkey }); } catch { k = null; }
      if (!(k && k.lock)) return false;
      const mineHeld = await heldByGuardians(client, [k.lock], contractIdOf);
      unread += mineHeld.unread;
      return mineHeld.length > 0;
    };
    if (!named.length && s.ok && locks.asked > 0 && locks.answered === 0)
      stake = { state: 'waiting', why: `no seat answered where this seed's lock is (${locks.said.join('; ')})` };
    else if (named.length && (real.length || !(await ownHeld()))) {
      const whole = [...new Map(named.map((l) => [`${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`, l])).values()].reduce((t, l) => t + BigInt(l.fields.amountMsat), 0n);   // each outpoint once (kanban #1273)
      if (!real.length) stake = unread > 0 ? { state: 'waiting', why: 'the federation could not be read' } : { state: 'gone', how: 'forfeit', msat: whole };
      else {
        // ONE OUTPOINT, ITS AMOUNT ONCE, AND ONE GOOD FORFEIT FROM ANY OF ITS VERSIONS (kanban #1273): findLock keeps every seat's version of an outpoint
        const byOutpoint = new Map();
        for (const l of real) { const k = `${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`; if (!byOutpoint.has(k)) byOutpoint.set(k, []); byOutpoint.get(k).push(l); }
        const msat = [...byOutpoint.values()].reduce((t, v) => t + BigInt(v[0].fields.amountMsat), 0n);
        // A FORFEIT FOR EVERY LOCK HELD, never the first one named alone (kanban #1238)
        // EACH OUTPOINT ON ITS OWN FORFEIT, AS redeemStake REDEEMS IT (kanban #4651, audit wf20 d1-page-settle-1, gap in #4322): every field of a
        // winner's stake lock but its outpoint is public, so a stranger's 1-sat lock under them at a new outpoint, listed by ONE seat, never got a
        // forfeit - and this loop stopped at it: the whole stake read 'waiting' (its 1 sat counted in), stakeMsat 0, and the collect never reached
        // redeemStake, which since #4322 redeems each outpoint with a standing forfeit. Now every outpoint is asked (at once, each bounded by
        // SEAT_READ_MS, as #4369 asks them); the outpoints with a verified forfeit are owed by forfeit, their amounts only, and the others are named
        // apart (`waiting`) and come back by the refund key at their expiry on a later look. None with a forfeit reads as before.
        const outs = await Promise.all([...byOutpoint.values()].map(async (v) => {
          let g = { ok: false, why: 'no seat gave a forfeit of this lock' };
          for (const l of v) {
            g = await returnOf({ ask, lock: l, roundId, nodes, fetcher,
              check: forfeitCheck({ curve, fields: l.fields, storedId: await storedIdAt(client, l), contractIdOf }) });
            if (g.ok) break;
          }
          return { lock: v[0], f: g };
        }));
        const given = outs.filter((o) => o.f.ok), missing = outs.filter((o) => !o.f.ok);
        const lost = missing.filter((o) => lostSaidIn(o.f)), others = outs.filter((o) => !lost.includes(o));
        const lostBeside = others.length > 0 && payout.state === 'none' && (lost.length > 0 || (!unread && await lostOf(named.filter((l) => !byOutpoint.has(lockAt(l))))));   // a lock not read may still be held and come back (kanban #8061): not called lost
        const beside = lostBeside ? { lostBeside } : {};
        const f = missing.length ? (missing.find((o) => others.includes(o)) || missing[0]).f : { ok: true };
        if (given.length && missing.length)
          stake = { state: 'owed', how: 'forfeit', ...beside, msat: given.reduce((t, o) => t + BigInt(o.lock.fields.amountMsat), 0n),
            waiting: missing.map((o) => ({ outpoint: lockAt(o.lock), msat: String(o.lock.fields.amountMsat), why: o.f.why })) };
        else if (f.ok) stake = { state: 'owed', msat, how: 'forfeit', ...beside };
        // NOBODY WON (2026-10-03) - SAID, NEVER FINAL (kanban #1163: "lost" was decided by a regex over the seats' error text and closed the
        // record with the stake still in its lock): a stake the settlement claimed reads gone above; one still held comes back at its expiry
        else {
          const back = await expiredBack(client, real);
          if (back) stake = lost.length ? back : { ...back, ...beside };   // the staked lock itself past its expiry comes back too: nothing was lost
          else if (lostBeside) stake = { ...waitingForfeit(others.map((o) => o.lock), others.reduce((t, o) => t + BigInt(o.lock.fields.amountMsat), 0n), f.why), lostSaid: true, lostBeside };
          else stake = { state: 'waiting', msat, why: f.why, ...(lost.length ? { lostSaid: true } : {}) };
          // AND EVERY LOCK THE TAB MADE, PAST ITS EXPIRY TOO (kanban #2149, #2215; #2451, #2497): the seats' names decide only which locks the
          // refund starts from - they name the stake lock alone, or one seat names the tab's FEE lock as its stake lock and no seat names the stake
          // lock. Each kept lock (the stake lock and the order's fee lock) still stored past its expiry is refunded in the same pass, beside them
          if (stake.state === 'owed' && stake.how === 'refund') {
            const statusOf = async (l) => { try { return JSON.parse(await lockStatusOf(client, l.fields, toHex(l.outpoint.txid), Number(l.outpoint.outIdx))); } catch { return null; } };
            // the same contract the guardians hold is the same money, at whatever outpoint it was named
            const cids = new Set();
            for (const l of stake.locks) { const st = await statusOf(l); if (st && st.stored && st.stored.contract_id) cids.add(String(st.stored.contract_id)); }
            for (const kl of await keptLocksOf({ kept, storage, roundId, player, seek: s.ok ? null : { nodes, fetcher, client, contractIdOf } })) {
              if (stake.locks.some((l) => lockAt(l) === lockAt(kl))) continue;
              const st = await statusOf(kl);
              if (st && st.stored && st.stored.contract_id && cids.has(String(st.stored.contract_id))) continue;
              if (st && st.stored && !(Number(st.stored.blocks_left) > 0))
                stake = { ...stake, msat: stake.msat + BigInt(kl.fields.amountMsat), locks: [...stake.locks, { outpoint: kl.outpoint, fields: kl.fields }] };
            }
          }
        }
      }
    } else {
      // NO SIGNER NODE KNOWS THE LOCK (refused at the door) OR NO SETTLEMENT YET: the tab's own record,
      // asked of the federation without spending - owed back by the player's key after expiry.
      const held = kept || savedLock(storage, { roundId, playerPubkey: player.pubkey });
      const ls = held && held.lock ? [held.lock, held.lock.feeLock].filter(Boolean) : [];
      // "NONE" IS FINAL ONLY ON ENOUGH SEATS' WORD (kanban #1250, audit 3 FIXES-16): one seat that never sat on the round answering [] while its own
      // seats timed out closed the record with a winner's stake still in its lock; it is waiting until the round's settlement threshold answered
      if (!ls.length) {
        // AND ONLY THE ROUND'S OWN SEATS COUNT (kanban #1355, audit 4 fixesB-6 / CLIENT-5): a seat of the lobby's list that never sat on the round
        // answers [] at once; only the seats that answered the agreed settlement and also where the lock is make the threshold
        const own = new Set(s.seats || []);
        const ownAnswered = (locks.answeredBy || []).filter((n) => own.has(n)).length;
        const enough = ownAnswered >= settlementAgreement(round, nodes);
        stake = { state: s.ok && enough ? 'none' : 'waiting', why: enough ? 'this tab keeps no lock for this round'
          : `this tab keeps no lock for this round, and only ${ownAnswered} of the ${settlementAgreement(round, nodes)} seats of the round's settlement needed answered where its lock is` };
      }
      else if (!client) stake = { state: 'waiting', why: 'the federation was not asked yet' };
      else {
        // §23.2 REFUSED (2026-10-06 08:57: "A round the seats refuse gets an immediate refund"): a lock
        // still in the federation that no signer node knows is handed to them; if they refuse its round they keep it, and
        // its forfeit is the stake owed back now - not after its expiry.
        // the fee lock from the tab's saved lock when the record handed in carries the stake alone (a collect record does)
        const saved = held.lock.feeLock ? null : savedLock(storage, { roundId, playerPubkey: player.pubkey });
        const feeLock = held.lock.feeLock || (saved && saved.lock && saved.lock.feeLock) || null;
        const handoutBody = (held.stake && held.stake.body) || (saved && saved.stake && saved.stake.body) || null;
        const back = await refusedReturn({ ask, roundId, playerPubkey: player.pubkey, locks: [held.lock, feeLock], nodes, fetcher, client, handoutBody, curve, contractIdOf });
        if (back) stake = back;
        else {
          let owed = 0n; let gone = 0; let waiting = null;
          for (const l of ls) {
            const st = JSON.parse(await lockStatusOf(client, l.fields, toHex(l.outpoint.txid), Number(l.outpoint.outIdx)));
            if (!st.stored) { gone++; continue; }
            if (Number(st.stored.blocks_left) > 0) { waiting = { expiration: Number(l.fields.expiration), blockCount: Number(st.block_count) }; continue; }
            owed += BigInt(l.fields.amountMsat);
          }
          const total = ls.reduce((t, l) => t + BigInt(l.fields.amountMsat), 0n);
          if (waiting) stake = { state: 'waiting', how: 'refund', msat: total, ...waiting };
          else if (owed > 0n) stake = { state: 'owed', how: 'refund', msat: owed };
          // GONE AFTER ITS EXPIRY: back to the player's key (this tab's refund, or another start's).
          else stake = { state: 'gone', how: 'refund', msat: total };
        }
      }
    }
  }
  // THE ORDER'S FEE LOCK HAS ITS OWN STATE (kanban #1642, state audit 2026-11-12 SM2 page-1): the seats' /stake-lock names the stake lock
  // only; the fee lock is known from the tab's saved lock alone, and redeemStake asked its forfeit once, beside the stake's. A fee forfeit
  // missed on that one ask (the seats' MuSig for it did not form, a peer timed out) was left out, the stake note was written, and from then
  // on the stake read 'collected' and the round final - the fee lock was never asked again, by forfeit or by the player's key after its
  // expiry. Once the stake is back (or gone), a kept fee lock the federation still holds is what is owed: by its forfeit when the seats
  // give one (asked on every look), by refund once it is past its expiry, waiting before that. A lock the tab made that is still stored
  // is never final.
  if (client && (stake.state === 'collected' || stake.state === 'gone')) {
    const fee = await keptFeeHeld({ ask, round, roundId, player, kept, storage, client, nodes, fetcher, curve, contractIdOf, settled: s.ok });
    if (fee) stake = fee;
  }
  // AN ORPHANED LOCK IS COLLECTED TOO (kanban #2460, state audit 2026-11-12 SM1 page-4): the round's own lock answered (gone, collected,
  // none, lost), a lock this browser submitted earlier for the round and kept aside (arena.lock.orphan.*, #1584 / #1162) or still names in
  // an intent is read where the guardians hold it. Measured before: the first lock, read "not stored" 3x on a reload, was accepted late;
  // the round's collect refunded the second lock, the look read FINAL with nothing owed, the record was marked done, and the first lock's
  // 950,000 msat stayed stored past its expiry for good. Still stored now: waiting before its expiry, owed by refund after - never final.
  // (kanban #5414: and where no lock is known at all - a round never settled whose lock was asked for in a tab that closed)
  if (client && storage && (['collected', 'gone', 'none', 'lost'].includes(stake.state) || (stake.state === 'waiting' && !stake.how && !stake.msat))) {
    const own = new Set();
    try {
      const k = savedLock(storage, { roundId, playerPubkey: player.pubkey });
      for (const l of k && k.lock ? [k.lock, k.lock.feeLock].filter(Boolean) : []) own.add(`${toHex(l.outpoint.txid)}:${l.outpoint.outIdx}`);
    } catch { /* no kept record */ }
    const orphan = await orphansHeld(client, orphanLocksOf(storage, { roundId, playerPubkey: player.pubkey, seed }), own);
    if (orphan) stake = stake.state === 'gone' && stake.how === 'forfeit' && await lostOf(named) ? { ...orphan, lostBeside: true } : orphan;
  }
  const owed = (how) => (stake.state === 'owed' && stake.how === how ? stake.msat : 0n);
  const payoutMsat = payout.state === 'owed' ? payout.msat : 0n;
  // WHAT THIS TAB'S WALLET HOLDS - read, not spent (the stock client throws on an empty one).
  // A WALLET NOT READ IS NOT EMPTY (kanban #1265, audit 4 #1257 CLIENT-1 path e): a look with no client, or a client that cannot read its balance (a Rescan's
  // `{ lockStatus }` wrapper for a round another tab holds), read 0 - and the record was marked done with the wallet's 0, so the tidy removed the wallet that
  // held the round's collected e-cash. Unread is null now: collectState reads it as not empty
  let inTabMsat = null;
  // (the wallet's own "Balance is too low to send any amount after fees" is a read of an empty wallet: 0, as before)
  if (client && typeof client.withdrawableMsat === 'function') { try { inTabMsat = BigInt(await client.withdrawableMsat()); } catch (e) { inTabMsat = /too low/i.test(String(e && e.message || e)) ? 0n : null; } }
  let tabBalanceMsat = null;
  if (client && typeof client.balanceMsat === 'function') { try { tabBalanceMsat = BigInt(await client.balanceMsat()); } catch { tabBalanceMsat = null; } }
  // FINAL: the federation holds nothing more of this seed's in this round. The tab's own balance is apart.
  const final = unread + payoutUnread === 0 && ['none', 'gone', 'collected'].includes(payout.state) && ['lost', 'gone', 'none', 'collected'].includes(stake.state);
  return { payout, stake, payoutMsat, stakeMsat: owed('forfeit'), refundMsat: owed('refund'), stakeLost: stake.state === 'lost' || !!stake.lostSaid || !!stake.lostBeside,
    owedMsat: payoutMsat + owed('forfeit') + owed('refund'), inTabMsat, tabBalanceMsat, final, settled: s.ok,
    settledWhy: s.ok ? null : s.why, lockAnswers, unread: unread + payoutUnread, ...(joining ? { joining } : {}) };   // `joining`: the collect of this look signs for no refused lock either (kanban #7819)
}

/** WHAT THE PLAYER IS OWED, AS THEY SEE IT: yours in the federation until you withdraw, when it comes back, or nothing. */
export function owedToLine(o) {
  if (!o || !o.payout || !o.stake) return '';
  if (o.stake.lostBeside) return lostWords(o.stake.msat, { back: o.stake.state === 'collected', block: o.stake.expiration });
  const parts = [];
  if (o.payoutMsat > 0n) parts.push(`${o.payoutMsat} msat payout`);
  if (o.stakeMsat > 0n) parts.push(`your ${o.stakeMsat} msat stake`);
  if (o.refundMsat > 0n) parts.push(`your ${o.refundMsat} msat of lock back by your own key`);
  if (parts.length) return `${parts.join(' and ')} - yours in the round's federation until you withdraw it; nothing is taken out before you press Withdraw`;
  if (o.stake.state === 'waiting' && o.stake.how === 'refund')
    return `${o.payout.state === 'none' ? 'No payout · ' : ''}Your lock (stake ${o.stake.msat} msat) comes back to your key from federation block ${o.stake.expiration} (now ${o.stake.blockCount})`;
  if (o.final) {
    const p = { none: 'No payout', gone: `Payout ${o.payout.msat} msat: no longer in the federation - your key collected it before (another tab, or an earlier build)`,
      collected: `Payout ${o.payout.msat} msat collected` }[o.payout.state];
    const k = { lost: 'No stake back: the run did not qualify, so its stake went into the round\'s pool',
      gone: o.stake.how === 'forfeit' ? `Stake ${o.stake.msat} msat: no longer in the federation`
        : o.stake.how === 'refund' ? `Stake ${o.stake.msat} msat: no longer in the federation - back to your key after its expiry` : 'No stake back: no lock of yours is left in the federation for this round',
      none: 'No stake back: nothing of yours is left in the federation for this round', collected: `Stake ${o.stake.msat} msat back` }[o.stake.state];
    return `${p} · ${k}`;
  }
  if (o.inTabMsat > 0n) return `${o.inTabMsat} msat is in this tab's wallet - withdraw it before you close the tab`;
  if (!o.settled) return 'Waiting for the seats\' settlement';
  return 'Waiting for the seats';
}

/**
 * COLLECT WHAT IS OWED, INSIDE THE WITHDRAW ONLY (W4 / 6d): the payout redeemed, the stake back
 * by the signer nodes' forfeit or by the player's key after expiry - all into the one wallet the
 * withdraw pays from, in the same action. Nothing is collected while the player is not there.
 */
export async function collectOwed({ look, client, ...ask } = {}) {
  const got = { payout: null, stake: null, refund: null }, joining = !!look.joining;
  if (look.payoutMsat > 0n) got.payout = await redeemPayout({ ...ask, client });
  // the kept fee lock alone, its stake already back (kanban #1642): never the stake's collect again, whose note answers at once
  if (look.stakeMsat > 0n && look.stake && look.stake.fee) got.stake = await redeemFee({ ...ask, client, joining, entryId: look.stake.entryId || null });
  else if (look.stakeMsat > 0n) got.stake = await returnStake({ ...ask, client, joining, refused: !!(look.stake && look.stake.refused),
    forfeited: !!(look.stake && look.stake.state === 'owed' && look.stake.how === 'forfeit'), lostBeside: !!(look.stake && look.stake.lostBeside) });
  if (look.refundMsat > 0n) got.refund = await refundKept({ ...ask, client, locks: (look.stake && look.stake.locks) || null });
  // THE FEE LOCK READ AGAIN AFTER THE COLLECT (kanban #2149, #2215): the page marks the record done from the look taken BEFORE this collect,
  // and a fee forfeit missed on its one ask beside the stake's (or a fee lock the stake's refund did not take) stayed in the federation while
  // that look read the stake alone - the record was closed and the fee never asked again. A kept fee lock still stored (or not read) keeps it open.
  if (got.payout || got.stake || got.refund) {
    try {
      if (ask.round && roundLocks(ask.round) && client && typeof client.lockStatus === 'function') {
        const player = playerFor({ ...ask.round, id: ask.roundId }, { seed: ask.seed, curve: ask.curve, order: ask.order || 0 });
        // EVERY KEPT LOCK, NOT ONLY THE FEE LOCK (kanban #2451, #2497): a refund that took the lock a seat named and left the tab's own stake lock
        const locks = await keptLocksOf({ kept: ask.kept || null, storage: ask.storage || null, roundId: ask.roundId, player,
          seek: look.settled ? null : { nodes: ask.nodes, fetcher: ask.fetcher, client, contractIdOf: contractIdVia(ask.LockClient || client.constructor) } });
        if (locks.feeUnknown) got.feeHeld = true;
        for (const kl of locks) {
          let st = null; try { st = JSON.parse(await lockStatusOf(client, kl.fields, toHex(kl.outpoint.txid), Number(kl.outpoint.outIdx))); } catch { st = null; }
          if (!st || st.stored) { if (kl.fee) got.feeHeld = true; else got.keptHeld = true; }
        }
      }
    } catch { /* no player key here: nothing is read, nothing changed */ }
  }
  return got;
}

/**
 * WINNINGS-AUTO (RULED 2026-10-01): WHAT IS OWED GOES INTO THE PLAYER WALLET BY ITSELF - the payout contract
 * redeemed, the stake back by the signer nodes' forfeit or by the player's key after expiry - the moment it exists, with
 * no press. Into the player's own federation wallet (one per seed and federation) and NOTHING out of it: no Lightning,
 * no withdraw. What arrived is written in the history as a "winnings" row, by what each redeem reports it credited (kanban #2038).
 */
/**
 * WHAT ONE ACCEPTED REDEEM BROUGHT INTO THE WALLET (kanban #2350, live 2026-11-12 05:39Z, round 4e1c1615 never entered: the seats forfeited
 * its 94,000 msat, the federation accepted both redeems, and the history said "Refund +25 of 100 sat"). The row was what the wallet grew by
 * over the whole collect - 24 s of asking seats - and the page's next join locked 100,000 msat out of the same wallet meanwhile, while
 * 31,072 msat of an earlier lock's change finished issuing: 94,000 - 100,000 + 31,072 = 25,072. Each redeem's own two reads (the lock
 * client's, right before its transaction and once it is accepted) are what it brought - the lock's amount less the federation's fee; a
 * read another spend or issue cut (no growth, or more than the lock, or under 90 % of it) is counted at the lock's amount.
 */
export const nearAmount = (msat, amount) => msat * 10n >= amount * 9n;   // what counts as all of `amount`: less the federation's fee, not under 90 % of it (kanban #6556)
export function broughtOf(amountMsat, before, after) {
  const amount = BigInt(amountMsat || 0);
  if (before === undefined || before === null || after === undefined || after === null) return amount;
  const grew = BigInt(after) - BigInt(before);
  return grew > 0n && grew <= amount && nearAmount(grew, amount) ? grew : amount;
}
/** What a collect brought (kanban #2350): the parts the federation accepted in this call, each by broughtOf; a part read off its kept note came before. */
export function collectBrought(got) {
  let t = 0n;
  const p = got && got.payout;
  if (p && p.ok && !p.kept) t += broughtOf(p.amountMsat, p.balance_before, p.balance_after);
  const s = got && got.stake;
  if (s && s.ok && !s.kept) t += s.fee ? broughtOf(s.amountMsat, s.balance_before, s.balance_after) : (s.broughtMsat !== undefined ? BigInt(s.broughtMsat) : BigInt(s.amountMsat || 0));
  const r = got && got.refund;
  if (r && Array.isArray(r.locks)) for (const e of r.locks) if (e.state === 'refunded') t += broughtOf(e.amountMsat, e.balance_before, e.balance_after);
  return t;
}

/**
 * ONE KEPT RECORD'S LOOK AND COLLECT, BOUNDED (kanban #2785, playtest #1481 2026-11-11, round 30da9cec): the page's collect pass awaited each record's
 * look and collect with no bound, and one step that never returned (the round wallet's join while the federation's config would not download)
 * held the pass for the tab's life - "collect loop: still on its last look, started 18:44:27Z - a step has not returned" - so no other record,
 * and no expired lock's refund, was looked at again until a reload. Each record now gets COLLECT_RECORD_MS: past it the pass goes on to the
 * next record and the late step is left to finish on its own (the federation spends a lock once, so a later look reads it gone). Rejects with
 * `late: true`; the work's own answer or error otherwise.
 */
export const COLLECT_RECORD_MS = 120000;
export function collectWithin(work, ms = COLLECT_RECORD_MS, what = 'this record') {
  let timer;
  const late = new Promise((_, no) => { timer = setTimeout(() => no(Object.assign(new Error(`${what}: no answer in ${Math.round(ms / 1000)} s - looked at again on a later pass`), { late: true })), ms); });
  const run = Promise.resolve().then(work);
  run.catch(() => { /* answered after the bound: the pass went on without it */ });
  return Promise.race([run, late]).finally(() => clearTimeout(timer));
}

/**
 * A ROW ONLY FOR MONEY THAT LANDED (kanban #3783, feedback #560, round 9aff4727): the federation accepted the refund of a 1,940 sat stake lock, its
 * notes were still being issued when the lock client's 20 s of balance reads ended, and broughtOf counted a redeem with no growth at the lock's
 * amount (#2350) - the history said "+1,940 sat" while the balance stayed 93 sat. A refund or redeem whose own reads saw no growth and whose
 * transaction the wallet still issues notes for (issuingDetail) has not landed: its row waits under arena.credit.pending.<fed16>.<row id> and is
 * written by landPendingCredits once that transaction issues nothing more. A client that cannot tell (no issuingDetail) counts it as before.
 */
const PENDING_CREDIT_PREFIX = 'arena.credit.pending.';
async function issuingTxids(client) {
  if (!client || typeof client.issuingDetail !== 'function') return null;
  try { return new Set((JSON.parse(await client.issuingDetail()) || []).map((x) => String((x && x.txid) || '').toLowerCase()).filter(Boolean)); } catch { return null; }
}
const grewOn = (before, after) => before !== undefined && before !== null && after !== undefined && after !== null && BigInt(after) > BigInt(before);
/** The transactions of this collect's accepted refunds and redeems whose notes were not seen landing and are still being issued. */
async function arrivingTxids(client, got) {
  const said = [];
  const r = got && got.refund;
  if (r && Array.isArray(r.locks)) for (const e of r.locks) if (e.state === 'refunded' && e.txid && !grewOn(e.balance_before, e.balance_after)) said.push(e.txid);
  const s = got && got.stake;
  if (s && s.ok && !s.kept && !grewOn(s.balance_before, s.balance_after)) for (const t of (s.txids || (s.txid ? [s.txid] : []))) said.push(t);
  if (!said.length) return [];
  const issuing = await issuingTxids(client);
  return issuing ? said.filter((t) => issuing.has(String(t).toLowerCase())) : [];
}
const pendingCreditKeys = (storage, federationId) => {
  const pre = `${PENDING_CREDIT_PREFIX}${toHex(federationId).slice(0, 16)}.`;
  return storageKeys(storage).filter((k) => k.startsWith(pre));
};
/**
 * ONLY THE WALLET THAT MADE THE REFUND LANDS ITS ROW (kanban #3812, state audit 2026-11-12): the waiting row was keyed by federation only, so
 * the pass that went on to the current phrase's round asked THAT wallet's issuingDetail, which never lists a kept phrase's refund txid, and
 * wrote '+X sat' while the kept phrase's notes were still being issued. Each waiting row now names its wallet (sha256 of the wallet secret,
 * 16 hex); landPendingCredits, handed `wallet`, lands only the rows of that wallet. A row written before this (no wallet named) lands as before.
 */
const walletTagOf = (seed, federationId) => { try { return toHex(sha256(walletSecretFor(seed, federationId))).slice(0, 16); } catch { return null; } };
/** Writes each waiting row of this wallet whose transactions it no longer issues notes for; answers how many it wrote. */
export async function landPendingCredits({ client, storage, federationId, wallet = null } = {}) {
  if (!storage || !client || !(federationId instanceof Uint8Array)) return 0;
  const keys = pendingCreditKeys(storage, federationId);
  if (!keys.length) return 0;
  const issuing = await issuingTxids(client);
  let wrote = 0;
  for (const k of keys) {
    let p; try { p = JSON.parse(storage.getItem(k)); } catch { continue; }
    if (!p || !p.rowId) continue;
    if (p.wallet && p.wallet !== wallet) continue;   // kanban #3812: another phrase's wallet - landed in its own record's pass
    if (issuing && (p.txids || []).some((t) => issuing.has(String(t).toLowerCase()))) continue;
    if (ledgerAppend(storage, federationId, p.row, p.rowId) || ledgerIdHeld(storage, federationId, p.rowId)) {
      try { storage.removeItem(k); } catch { /* landed again next pass, the row id keeps it one row */ }
      wrote += 1;
    }
  }
  return wrote;
}

/**
 * THE WALLET A COLLECT PAYS INTO (kanban #5949, protocol-42 devnet, Up or Down round 5dcab6d9: the winner's 100,980 msat payout was never
 * collected - the wallet frame, the only holder of a framed entry's round key, collects from the round's decoded contract, which carries no
 * marketTerms, and every ask ended "no stake is locked to this round: that round names stake_expiry_blocks 496 where §23.1 rules 144"). A
 * collect makes no lock: the lock-span rule a stake is held to (paysIntoALock) is not asked of it. It is the player wallet of the round's
 * federation - the same open wallet playerWallet gives (one per seed and federation) - opened by that federation alone.
 */
function collectWallet({ round, invite, seed, LockClient, storage }) {
  if (!round || !roundLocks(round)) throw new Error('this round names no federation, so nothing of it is collected into a wallet');
  return openPlayerWallet({ federationId: round.federationId, invite, seed, LockClient, storage });
}

export async function collectIntoPlayerWallet({ look, round, roundId, invite, seed, curve, LockClient, storage, nodes, fetcher, order = 0 } = {}) {
  // kanban #3783: rows waiting for their notes are looked at on every pass, also after the round owes nothing more
  if (storage && round && round.federationId instanceof Uint8Array && pendingCreditKeys(storage, round.federationId).length) {
    try { await landPendingCredits({ client: await collectWallet({ round, invite, seed, LockClient, storage }), storage, federationId: round.federationId, wallet: walletTagOf(seed, round.federationId) }); } catch { /* the next pass */ }
  }
  if (!look || !(look.payoutMsat > 0n || look.stakeMsat > 0n || look.refundMsat > 0n)) return { collected: false, creditedMsat: 0n };
  const client = await collectWallet({ round, invite, seed, LockClient, storage });
  const got = await collectOwed({ look, client, round, roundId, invite, seed, curve, LockClient, storage, nodes, order, ...(fetcher ? { fetcher } : {}) });
  // WHAT THE REDEEMS BROUGHT, NOT WHAT THE WALLET GREW WHILE THEY RAN (kanban #2350, #2038): the page locks the next stake from this same wallet meanwhile
  const brought = collectBrought(got);
  // kanban #3783: and only once it landed - notes still being issued for an accepted refund are a row that waits
  const arriving = await arrivingTxids(client, got);
  const creditedMsat = arriving.length ? 0n : brought;
  // and the contracts redeemed in THIS call, the row's key (kanban #2038); an answer from the tab's note (kept) names none
  const parts = [];
  if (got.payout && got.payout.ok && !got.payout.kept) parts.push(`p:${got.payout.txid}:${got.payout.outIdx}`);
  if (got.stake && got.stake.ok && !got.stake.kept) parts.push('s');
  if (got.refund) for (const e of got.refund.locks || []) if (e.state === 'refunded') parts.push(`r:${e.kind}`);
  // A STAKE THAT ONLY CAME BACK IS A REFUND ROW, NOT WINNINGS (2026-10-03: "the money that comes back must be
  // visible in the TX history"): nobody won, or the round was refunded - no payout, the stake (or its expiry refund) back
  const kind = look.payoutMsat > 0n ? 'winnings' : 'refund';
  // ONE ROW PER REDEEMED CONTRACT SET (kanban #2038): keyed by the round, this phrase's key, the order and the contracts redeemed (the payout's
  // outpoint, the stake's redeem, the refunded locks), so two collects that both get an accepted answer for the same contracts write one row
  const mine = toHex(refundKeyOf(playerFor({ ...round, id: roundId }, { seed, curve, order }).pubkey));
  const rowId = `col-${toHex(sha256(new TextEncoder().encode(`${toHex(roundId)}|${mine}|${order}|${parts.join('|')}`))).slice(0, 40)}`;
  if (creditedMsat > 0n) ledgerAppend(storage, round.federationId, { kind, msat: String(creditedMsat), round: toHex(roundId) }, rowId);
  else if (arriving.length && brought > 0n && storage) {
    try { storage.setItem(`${PENDING_CREDIT_PREFIX}${toHex(round.federationId).slice(0, 16)}.${rowId}`,
      JSON.stringify({ rowId, wallet: walletTagOf(seed, round.federationId), txids: arriving, row: { kind, msat: String(brought), round: toHex(roundId) } })); } catch { /* a full browser: no row, the money is not touched */ }
  }
  // COLLECTED ONLY WHEN SOMETHING WAS (kanban #593: this said `collected: true` whatever came of the redeems - the record of round
  // 8464c5fd was marked done with its 100 sat still in the federation, the redeem never tried): a payout, stake or refund the
  // federation accepted, or money that reached the wallet
  const collected = creditedMsat > 0n || [got.payout, got.stake, got.refund].some((x) => x && x.ok);
  return { collected, got, creditedMsat, arrivingMsat: arriving.length ? brought : 0n, why: collected ? null : [got.payout, got.stake, got.refund].filter((x) => x && !x.ok).map((x) => x.why).filter(Boolean).join('; ') || null };
}

/**
 * COLLECT AND WITHDRAW IN ONE ACTION (W4 / 6d): looked at again as the player presses, collected
 * into the one wallet, and at once out to the player's own. With no invoice to pay (no wallet
 * connected, none pasted) nothing is collected: the money stays in the federation, not the tab.
 * A PASTED INVOICE NEVER COLLECTS: it is for a fixed amount, and what the tab can pay after the
 * federation's and the gateway's fees is known only once collected (live, run 15: 978000 +
 * 980000 msat collected became a 1951232 msat balance) - an invoice for the owed amount would
 * fail after the collect and leave the money in the tab. It pays what is already in the tab,
 * and only when it fits; the federation's money leaves through a wallet asked for the exact sum.
 */
export async function collectAndWithdraw({ look = null, client, invoiceFor, canInvoice = true, pasted = null, onStep = () => {}, ...ask } = {}) {
  const none = (why) => ({ payout: null, stake: null, refund: null, look, withdraw: { ok: false, final: false, why } });
  if (!canInvoice) return none('connect your wallet or paste an invoice from it - nothing was collected, it stays in the federation');
  let fixed = null;
  if (pasted) {
    try { fixed = decodeBolt11(pasted).amountMsat; } catch (e) { return none(`that is not an invoice (${e.message}) - nothing was collected`); }
    if (fixed === null) return none('that invoice names no amount, and this withdraw pays only an invoice with one - nothing was collected');
  }
  const seen = look || await lookOwed({ ...ask, client });
  if (fixed !== null && seen.owedMsat > 0n)
    return { ...none(`an invoice pasted for a fixed ${fixed} msat cannot be matched to what this tab can pay after the federation's and the gateway's fees, known only once collected - connect your wallet to withdraw the ${seen.owedMsat} msat the federation holds for you; nothing was collected, it stays in the federation`), look: seen };
  if (fixed !== null && fixed > seen.inTabMsat)
    return { ...none(`the invoice asks ${fixed} msat and this tab's wallet can pay ${seen.inTabMsat} msat - paste one for at most that`), look: seen };
  const got = await collectOwed({ look: seen, client, onStep, ...ask });
  const withdraw = await withdrawCollected({ client, invoiceFor, onStep });
  if (withdraw.ok && ask.round) ledgerAppend(ask.storage, ask.round.federationId,
    { kind: 'withdrawal', msat: String(withdraw.invoiceMsat ?? withdraw.withdrawableMsat), state: withdraw.state });
  return { ...got, look: seen, withdraw };
}

/** THE REFUND AS THE PLAYER SEES IT: when the locks come back, what came back, or that they are gone. */
export function refundLine(k) {
  if (!k || !Array.isArray(k.locks) || !k.locks.length) return '';
  const waiting = k.locks.filter((e) => e.state === 'waiting');
  if (waiting.length) {
    const at = Math.max(...waiting.map((e) => e.expiration));
    return `Your lock${waiting.length > 1 ? 's' : ''} (${waiting.map((e) => `${e.kind} ${e.amountMsat} msat`).join(', ')}) come${waiting.length > 1 ? '' : 's'} back to your key from federation block ${at} (now ${waiting[0].blockCount})`;
  }
  const refused = k.locks.filter((e) => e.state === 'refused');
  if (refused.length) return `Refund refused: ${refused.map((e) => `${e.kind}: ${e.error || 'the federation did not accept it'}`).join('; ')} - asked again`;
  if (k.ok) return `Back by your own key after expiry: ${k.refundedMsat} msat to this tab's wallet (${k.locks.filter((e) => e.state === 'refunded').map((e) => e.kind).join(' + ')} lock${k.locks.length > 1 ? 's' : ''}; balance ${k.balance_before} → ${k.balance_after} msat)`;
  return 'No lock of yours is left in the federation for this round';
}

/** THE WITHDRAW AS THE PLAYER SEES IT: what can go, what went, or why not. */
export function withdrawLine(w, withdrawableMsat = null) {
  if (w && w.ok) return `Withdrawn: ${String(w.invoiceMsat ?? w.withdrawableMsat)} msat to your own wallet over Lightning (this tab's wallet ${w.balance_before} → ${w.balance_after} msat)`;
  if (w && !w.ok && w.why) return `Withdraw: ${w.why}`;
  if (withdrawableMsat !== null && BigInt(withdrawableMsat) > 0n)
    return `${String(withdrawableMsat)} msat is in this tab's wallet - withdraw it to your own wallet before you close the tab`;
  return '';
}

/** THE STAKE AS THE PLAYER SEES IT AFTER THE WINDOW (6d): back, gone into the pool, or not yet. */
export function stakeBackLine(p) {
  if (!p) return '';
  if (p.ok) return `Stake returned: ${String(p.amountMsat)} msat back to this tab's federation wallet by the seats' forfeit`
    + (p.balance_after !== undefined ? ` (balance ${p.balance_before} → ${p.balance_after} msat)` : '');
  if (p.spent) return `Stake already back: ${String(p.amountMsat)} msat - ${p.why}`;
  if (p.final) return `No stake back: ${p.why}`;
  return `Stake: not back yet - ${p.why}`;
}

/** THE PAYOUT AS THE PLAYER SEES IT (6d): collected, none, or still waiting on the signer nodes. */
export function payoutLine(p) {
  if (!p) return '';
  if (p.ok) return `Payout collected: ${String(p.amountMsat)} msat from the round's settlement into this tab's federation wallet`
    + (p.balance_after !== undefined ? ` (balance ${p.balance_before} → ${p.balance_after} msat)` : '');
  if (p.spent) return `Payout already collected: ${String(p.amountMsat)} msat - ${p.why}`;
  if (p.final) return `No payout: ${p.why}`;
  return `Payout: waiting for the seats' settlement - ${p.why}`;
}

/**
 * THE LOCK, HANDED TO EVERY SIGNER NODE (POST /lock). A signer node that verifies it in the
 * federation answers 201 and counts the stake; `ok` is `needed` of them.
 */
// THE PLAYER'S CLAIM ON THE LOCKS ITS ENTRY NAMES (kanban #1897, #1938; protocol lock-claim.js): a BIP-340 signature by the stake point over
// the entry id, made with the stake preimage the page alone holds. A seat that holds it hands the entry's locks to a claimed entry only, so a
// copy of the entry under another session key (posted by anyone who saw it) can never take the player's stake or fee lock - whatever any seat's
// clock says. `lockClaimer(curve, stake)`: the signer the page puts on its stakeLock (`claimFor`), or null when the curve cannot sign.
export function lockClaimer(curve, stake) {
  if (!curve || typeof curve.signSchnorr !== 'function' || !stake || !(stake.preimage instanceof Uint8Array) || stake.preimage.length !== 32) return null;
  const preimage = stake.preimage;
  return (entryIdBytes) => curve.signSchnorr(lockClaimDigest(entryIdBytes), preimage);
}
// The claim to one seat, right after its entry (POST /lock-claim). Never fatal: a seat that missed it still learns it from the seats that took it.
export async function postLockClaim({ node, entryId: eid, claimFor, fetcher = fetch } = {}) {
  if (typeof claimFor !== 'function') return { node, status: 0, why: 'no claim' };
  try {
    const sig = claimFor(eid);
    const r = await seatPost(fetcher, `${String(node).replace(/\/+$/, '')}/lock-claim?entry=${toHex(eid)}`, { method: 'POST', body: sig });   // kanban #3060: bounded
    return { node, status: r.status, why: r.status === 201 ? null : r.text.trim() };
  } catch (e) { return { node, status: 0, why: e.message }; }
}

export async function handLock({ entryId, fields, nodes, needed, fetcher = fetch, door = 'lock' } = {}) {
  if (!(entryId instanceof Uint8Array) || entryId.length !== 32) throw new Error('a lock is handed over for an entry, by its id');
  // `door`: 'lock' for the stake lock, 'fee-lock' for the fee lock (Pick b).
  if (door !== 'lock' && door !== 'fee-lock') throw new Error('a lock is handed to a seat\'s /lock or /fee-lock');
  const body = JSON.stringify(lockFieldsToJson(fields));
  // TO EVERY SIGNER NODE AT ONCE (JOIN-TIME-1359, 2026-10-02: "The join takes too long. Cut that time. PLAY to a
  // committed entry is the clock"): handed one node after another, each answering only once it had asked the federation
  // (two or three client runs, ~1.8 s), the stake lock took ~13 s across 7 and the fee lock ~9 s more - 19 of the paid
  // join's 38 s from PLAY to the stake SEEN at 5 of 7 (measured on testnet4, round 1a21b8d0). Each node checks on its own;
  // the answers keep the nodes' order.
  const said = await Promise.all([...new Set(nodes || [])].map(async (node) => {
    try {
      const r = await fetcher(`${String(node).replace(/\/+$/, '')}/${door}?entry=${toHex(entryId)}`, { method: 'POST', body, signal: AbortSignal.timeout(30000) });   // a seat that never answers is a seat that refused
      return { node, status: r.status, why: (await reasonUpTo(r)).trim() };   // kanban #3946: a 201 or a refusal, its text read to a bound
    } catch (e) {
      return { node, status: 0, why: e.message };
    }
  }));
  const committed = said.filter((s) => s.status === 201).length;
  return { ok: committed >= needed, committed, needed, said };
}

/**
 * THE NOTES FOLLOW THE FEDERATION'S SUCCESSOR, BY THEMSELVES (§23A.6 step 3,: "On its next start and at every
 * settlement it sees, a client whose notes are in a DRAINING federation moves them to the successor: a stock LNv2 send
 * from the old federation paying a stock LNv2 receive invoice in the new one ... In chunks, atomic each, no press; the
 * balance shows moving until it is done, then the new federation's name").
 *
 * `record`: the old federation's FederationRecord as this page verified it (federations.js) - nothing moves on a record
 * that is not DRAINING or names no successor, or when `to` is not that successor. `from` / `to`: the player's wallets in
 * the old and the new federation (the same seed). Each chunk is one send of at most `chunkMsat` (all that can be sent,
 * unnamed): an invoice of exactly that amount from the successor's wallet, paid by the old one (withdrawCollected - the
 * stock send; a refused or refunded send leaves the notes where they were), and waited for until claimed. A chunk that
 * fails is tried again, at most `retries` times in a row. `onState({ state: 'moving' | 'moved' | 'stopped', ... })`.
 * Answers { moved, chunks, state, why }; a stop because this browser could not keep a receive leg (storage full, kanban #2427) answers
 * { moved, movedChunks, leftMsat, state: 'unkept', why } - no `chunks`, so it never reads as a federation found empty.
 */
export const MIGRATE_DUST_MSAT = 10000n;
/**
 * THE GATEWAYS AT OR UNDER THE FEDERATION'S CAP (spec §23A.9, RULED 2026-11-07 kanban #1310, #1324): of `list` (in its order), those whose
 * published send and receive fees - the lock client's gatewayFees, from each gateway's own routing info - are within `feeMax` (the federation
 * record's gatewayFeeMax; none: the reference 0.1 % + 10 sat). A gateway that answers no fees, or a lock client that cannot ask, is not within.
 * Answers { gateways, refused: [{ gateway, why }] }.
 */
export async function gatewaysWithinCap(client, list, feeMax = null) {
  const gateways = [], refused = [];
  for (const g of [...new Set((list || []).filter(Boolean).map(String))]) {
    if (!client || typeof client.gatewayFees !== 'function') { refused.push({ gateway: g, why: 'this wallet cannot read a gateway\'s fees' }); continue; }
    let fees = null;
    try { fees = JSON.parse(await client.gatewayFees(g)); } catch (e) { refused.push({ gateway: g, why: `its fees could not be read: ${e && e.message ? e.message : e}` }); continue; }
    const w = gatewayFeeWithin(fees, feeMax);
    if (w.ok) gateways.push(g); else refused.push({ gateway: g, why: w.why });
  }
  return { gateways, refused };
}
const capWhy = (side, refused) => `no gateway ${side} charges at or under the federation's fee cap, so it waits${refused.length ? ` (${refused.map((r) => `${r.gateway}: ${r.why}`).join('; ')})` : ' (none is listed)'}`;

export async function migrateFromDraining({ from, to, record, toFederationId, chunkMsat = null, retries = 3, maxChunks = 64,
  gateways = [], onState = () => {}, storage = null, fromFederationId = null, feeMax = null, phrase16 = null } = {}) {
  const hex = (b) => (b instanceof Uint8Array ? toHex(b) : String(b || '')).toLowerCase();
  const inRow = { kind: 'moved-in', from: hex(fromFederationId) };
  // DRAINING, or CRITICAL with the safe federation the page chose as `successorId` (evacuatePlayerWallet, 2026-10-13); or CLOSED
  // (kanban #1982: a player away for the whole drain still holds notes in a federation whose record turned CLOSED)
  if (!record || !['DRAINING', 'CRITICAL', 'CLOSED'].includes(record.status)) return { moved: 0n, chunks: 0, state: 'not draining' };
  if (!record.successorId || /^0+$/.test(hex(record.successorId))) return { moved: 0n, chunks: 0, state: 'no successor named' };
  if (hex(record.successorId) !== hex(toFederationId)) return { moved: 0n, chunks: 0, state: 'that wallet is not in the successor' };
  // ONLY THROUGH A GATEWAY AT OR UNDER THE CAP (§23A.9, kanban #1324): the paying leg from the old federation's, the receiving leg in the successor's;
  // none on either side: the move waits and says so
  const pay = await gatewaysWithinCap(from, [...await seatedGatewaysOf(from), ...gateways, ...await federationGateways(from)], feeMax || record.gatewayFeeMax || null);
  const recv = await gatewaysWithinCap(to, [...await seatedGatewaysOf(to), ...await federationGateways(to)], feeMax || record.gatewayFeeMax || null);
  if (!pay.gateways.length || !recv.gateways.length) {
    const why = !pay.gateways.length ? capWhy('of the old federation', pay.refused) : capWhy('of the successor', recv.refused);
    onState({ state: 'waiting', why });
    return { moved: 0n, chunks: 0, state: 'waiting', why };
  }
  let moved = 0n, chunks = 0, failed = 0;
  for (let n = 0; n < maxChunks; n++) {
    let can;
    try { can = BigInt(await from.withdrawableMsat()); } catch (e) {
      if (/too low to send any amount after fees/i.test(String((e && e.message) || e))) can = 0n; else throw e;
    }
    if (can <= MIGRATE_DUST_MSAT) break;
    const amount = chunkMsat !== null && can > BigInt(chunkMsat) ? BigInt(chunkMsat) : can;
    onState({ state: 'moving', leftMsat: can, chunkMsat: amount, movedMsat: moved });
    let made = null, unkept = false, before = null;
    try { before = BigInt(await from.balanceMsat()); } catch { before = null; }
    // A LEG THAT DID NOT LAND (kanban #2183: a full store refused it): no invoice, so withdrawCollected pays nothing, and the move stops
    const out = await withdrawCollected({ client: from, amountMsat: amount, gateways: pay.gateways,
      invoiceFor: async (msat) => { made = JSON.parse(await to.receive(String(msat), recv.gateways[0]));
        if (!moveLegAhead(storage, toFederationId, made, msat, inRow, phrase16, before)) { unkept = true; return { ok: false, why: MOVE_UNKEPT_WHY }; }
        return { ok: true, invoice: made.invoice }; } });
    // A STOP FOR STORAGE IS NOT AN EMPTY FEDERATION (kanban #2427 / #2484): { moved: 0n, chunks: 0 } is what the page reads as "found empty"
    // (ARENA_EVACUATE's evacuatedEmpty - never tried again that page) while `can` msat stay in the DRAINING / CRITICAL federation. This stop
    // answers state 'unkept' with the msat left and no chunk count (the run did not end), so the page tries again at a later status read.
    if (unkept) { onState({ state: 'unkept', movedMsat: moved, leftMsat: can, why: MOVE_UNKEPT_WHY }); return { moved, movedChunks: chunks, leftMsat: can, state: 'unkept', why: MOVE_UNKEPT_WHY }; }
    // NOTHING PAID (no payment made, or Refunded - the money back in the old wallet): the leg written ahead goes
    if (made && !out.ok && (!out.state || out.state === 'Refunded')) pendingDrop(storage, toFederationId, made.operation);
    // kanban #3561: the out row, with its fee, as soon as the notes left - not only once the other federation claimed them
    if (out.ok && made && storage && fromFederationId) {
      let feeMsat = 0n; try { if (before !== null) { const f = before - BigInt(await from.balanceMsat()) - amount; if (f > 0n) feeMsat = f; } } catch { feeMsat = 0n; }
      moveOutRowOnce(storage, fromFederationId, made, { kind: 'moved-out', msat: String(amount), feeMsat: String(feeMsat), to: hex(toFederationId) });
    }
    const final = out.ok && made ? await to.awaitReceive(made.operation) : null;
    if (out.ok && final === 'Claimed') {
      moved += amount; chunks++; failed = 0;
      if (storage) depositEnded(storage, toFederationId, made.operation, final, { invoice: made.invoice, operation: made.operation, amountMsat: amount, row: inRow });
      continue;
    }
    // THE RECEIVE ENDED Expired / Failure: its entry goes; any other answer keeps it for the next page's resume
    if (made && final) depositEnded(storage, toFederationId, made.operation, final, null);
    if (++failed > retries) {
      const why = out.ok ? `the successor's receive ended ${final}` : out.why;
      onState({ state: 'stopped', movedMsat: moved, why });
      return { moved, chunks, state: 'stopped', why };
    }
  }
  onState({ state: 'moved', movedMsat: moved, chunks });
  // FOUND EMPTY, SAID SO (kanban #2289): `empty` only when the wallet held nothing above dust and nothing was moved - a stop
  // ('stopped', the notes still there) or a refusal before the loop answers moved 0 / chunks 0 too, and is never "empty"
  return { moved, chunks, state: 'moved', empty: chunks === 0 && moved === 0n };
}

/**
 * THE PLAYER'S NOTES OUT OF A DRAINING FEDERATION (§23A.6 step 3), as the page runs it: `status` is the round
 * federation's record as federations.js checked it, `successor` the successor's (its own record, checked the same way).
 * Nothing unless the first is DRAINING and names the second, and the second is OPEN with its invite. The player's wallet
 * in each (one seed, walletSecretFor per federation) is opened as the stake opens it; then migrateFromDraining.
 */
export async function migratePlayerWallet({ round, invite, seed, LockClient, storage, status, successor, onState = () => {}, chunkMsat = null } = {}) {
  if (!status || status.status !== 'DRAINING' || !status.successorId) return { moved: 0n, chunks: 0, state: 'not draining' };
  if (!successor || successor.status !== 'OPEN' || !successor.invite) return { moved: 0n, chunks: 0, state: 'no open successor to move to' };
  const from = await playerWallet({ round, invite, seed, LockClient, storage });
  const to = await playerWallet({ round: { ...round, federationId: fromHex(status.successorId) }, invite: successor.invite, seed, LockClient, storage });
  return migrateFromDraining({ from, to, record: { status: 'DRAINING', successorId: status.successorId }, toFederationId: fromHex(status.successorId),
    fromFederationId: round.federationId, storage, onState, chunkMsat, phrase16: phraseOfSeed(seed) });
}

/**
 * THE NOTES OUT OF A DRAINING OR CRITICAL FEDERATION, BY THEMSELVES (2026-10-13 ~12:00Z: "When a federation is draining
 * the client has automatically to move it to a safe federation"): not only at a join into the successor (migratePlayerWallet)
 * but as soon as the page has checked the federations' records - into `target` (federations.js safeFederation: the named
 * successor, else the lowest-load OPEN one). `from`: the draining federation's checked status with its invite. Both wallets
 * of this seed are opened as the stake opens them; then the chunks of migrateFromDraining.
 */
export async function evacuatePlayerWallet({ from, target, seed, LockClient, storage, onState = () => {}, chunkMsat = null, gateways = [] } = {}) {
  // AND OUT OF A CLOSED ONE (kanban #1982): the seats close a drain by its clock, not by the players' notes being out, so a player who
  // did not open the page during the drain still holds notes there - they go to its successor (safeFederation) as a DRAINING one's do
  if (!from || !['DRAINING', 'CRITICAL', 'CLOSED'].includes(from.status) || !from.invite) return { moved: 0n, chunks: 0, state: 'not draining' };
  if (!target || target.status !== 'OPEN' || !target.invite) return { moved: 0n, chunks: 0, state: 'no safe federation to move to' };
  // NO NEW MONEY WHERE NONE IS TAKEN (kanban #2433, after #807): the move invoices the target, so a target that takes no new deposits is refused
  // before a wallet is opened in it - unless the guardians named it as the draining federation's successor
  const named = from.successorId && String(from.successorId).toLowerCase() === String(target.federation).toLowerCase();
  if (!named && !takesDeposits(String(target.federation))) return { moved: 0n, chunks: 0, state: 'no safe federation to move to', why: 'that federation takes no new deposits' };
  const fromId = fromHex(String(from.federation)), toId = fromHex(String(target.federation));
  const a = await openPlayerWallet({ federationId: fromId, invite: from.invite, seed, LockClient, storage });
  const b = await openPlayerWallet({ federationId: toId, invite: target.invite, seed, LockClient, storage });
  return migrateFromDraining({ from: a, to: b, record: { status: from.status, successorId: toId }, toFederationId: toId, fromFederationId: fromId,
    storage, onState, chunkMsat, gateways, phrase16: phraseOfSeed(seed) });
}

/**
 * A ROUND IN ANOTHER FEDERATION IS ENTERED BY A SWAP (§23A.3: "Entering a round in another federation is a swap (§23A.6
 * mechanics: the notes leave the one and arrive in the other through a gateway that serves both, stock LNv2, seconds, the
 * routing fee shown) and the client does it on the press with the fee shown - it is not refused, and it is not the
 * default").
 *
 * THE QUOTE, BEFORE THE PRESS: the amount and the fee its two legs cost - the paying wallet's gateway fee rule and the
 * receiving wallet's (each client's feeRule: base msat + ppm, rounded up) - and whether the paying wallet can send it.
 */
const feeRuleOf = async (c) => {
  if (!c || typeof c.feeRule !== 'function') return null;
  try { const r = JSON.parse(await c.feeRule()); return { ppm: BigInt(r.fee_ppm), baseMsat: BigInt(r.fee_base_msat) }; } catch { return null; }
};
export async function swapQuote({ from, to, amountMsat }) {
  const amount = BigInt(amountMsat);
  const out = await feeRuleOf(from), into = await feeRuleOf(to);
  const legFee = (r) => (r ? r.baseMsat + (amount * r.ppm + 999999n) / 1000000n : 0n);
  const feeMsat = legFee(out) + legFee(into);
  let can = 0n; try { can = BigInt(await from.withdrawableMsat()); } catch { can = 0n; }
  return { amountMsat: amount, feeMsat, totalMsat: amount + feeMsat, withdrawableMsat: can, enough: can >= amount, ruleKnown: !!(out || into) };
}

/** THE SWAP ITSELF: `amountMsat` from `from` to `to` - an invoice from the receiving wallet, paid through a gateway by the
 * paying one (withdrawCollected); the fee measured off the paying wallet's balance, both sides in the history. */
/** At most this many gateway pairs per swap: each Refunded try costs seconds of the round's entry window. */
export const SWAP_PAIRS_MAX = 6;
/**
 * THE SWAP'S GATEWAY PAIRS: [receive, pay], the named gateways first, then each federation's list, never the same
 * gateway on both legs; none listed on either side - one pair of the lock client's own picks ('').
 */
export function swapGatewayPairs(named = [], listedTo = [], listedFrom = [], max = SWAP_PAIRS_MAX) {
  const recv = gatewayOrder(named, listedTo), pay = gatewayOrder(named, listedFrom);
  if (!recv.length || !pay.length) return [[recv[0] || '', '']];
  const out = [];
  for (const r of recv) for (const p of pay) if (gwKey(r) !== gwKey(p) && out.length < max) out.push([r, p]);
  return out.length ? out : [[recv[0], '']];
}
// A MOVE'S RECEIVE LEG, WRITTEN BEFORE ITS PAYMENT (kanban #1774): the invoice and operation of the receiving wallet as a pending entry of its
// federation, with the history row its claim writes (`row`); `phrase16` the moving phrase's, so another phrase's scan never drops it (kanban #1233)
// ANSWERS WHETHER THE LEG IS KEPT (kanban #2183): false only when a store was given and the entry did not land in it (a full store) -
// the caller then pays nothing. No store or no federation named: nothing could be kept, as before.
const MOVE_UNKEPT_WHY = 'this browser could not keep the move (storage full) - nothing was sent';
// AND THE PAYING WALLET'S BALANCE BEFORE THE PAYMENT (kanban #3561, feedback #406/#598): the page counts the leg as the player's, "moving", once that
// wallet no longer holds it (movesInFlight) - until the claim lands, the sats were in neither federation's balance and the total dropped
function moveLegAhead(storage, federationId, made, msat, row, phrase16 = null, beforeMsat = null) {
  if (!storage || !fedHexOf(federationId)) return true;
  if (!made || !made.operation) return false;
  return pendingAdd(storage, federationId, { invoice: made.invoice, operation: made.operation, msat: String(msat), kind: 'move', row,
    ...(beforeMsat !== null && beforeMsat !== undefined ? { beforeMsat: String(beforeMsat) } : {}),
    ...(phrase16 ? { phrase16: String(phrase16).toLowerCase() } : {}) });
}
/**
 * THE MOVES ON THEIR WAY (kanban #3561, feedback #406/#426/#598: "the balance fell from 2,961 to 205 sat ... no withdrawal, move, stake or fee row"): a
 * DRAINING / CRITICAL federation's evacuation, a Move or a join's swap pays out of one federation and is claimed in the other; between the two the
 * sats sat in neither wallet's balance, for as long as the gateway or the claim took (hours, across a seat roll). Every receive leg still pending
 * (arena.deposit.pending, kind 'move') of `phrase16` (or naming none): { to, from, msat, beforeMsat, paid, operation }. `paid`: `from` holds
 * the leg's out row (kanban #4071) - the notes left, whatever that wallet reads since. `beforeMsat` is the paying
 * wallet's balance before the payment - the caller counts the leg only once that wallet reads below `beforeMsat - msat` (the notes left it).
 */
export function movesInFlight(storage, phrase16 = null) {
  if (!storage) return [];
  const want = phrase16 ? String(phrase16).toLowerCase() : null, out = [], seen = new Set();
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(PENDING_PREFIX)) continue;
    const to = k.slice(PENDING_PREFIX.length).split('.')[0];
    if (!/^[0-9a-f]{64}$/.test(to)) continue;
    let list; try { list = readList(storage.getItem(k)); } catch { continue; }
    for (const p of list) {
      if (!p || p.kind !== 'move' || !p.operation || seen.has(String(p.operation))) continue;
      if (want && p.phrase16 && String(p.phrase16).toLowerCase() !== want) continue;
      let msat; try { msat = BigInt(p.msat); } catch { continue; }
      if (msat <= 0n) continue;
      seen.add(String(p.operation));
      let beforeMsat = null; try { beforeMsat = p.beforeMsat !== undefined ? BigInt(p.beforeMsat) : null; } catch { beforeMsat = null; }
      const from = String((p.row && p.row.from) || '').toLowerCase();
      // THE NOTES LEFT, BY THE PAYING SIDE'S OWN RECORD (kanban #4071, state audit 2026-11-12, SM-C5 x SM-MA1): the out row out-<invoiceHash> in
      // `from` is written once the send ended Success. A balance comparison alone read the leg as "still in the paying wallet" as soon as any
      // inflow there (a payout, a deposit, a zap) outgrew the move's fee - the moving sats then counted nowhere until the claim landed
      let paid = false;
      if (/^[0-9a-f]{64}$/.test(from) && p.invoice) {
        try { const h = toHex(decodeBolt11(p.invoice).paymentHash);
          // kanban #4495: or a month's roll-up (#4452) that took the out row in - it keeps the hash under invoices[kind]
          paid = ledgerRowsKept(storage, from).some((r) => r && (r.kind === LEDGER_ROLLUP_KIND ? Object.values(MOVE_OUT_KIND).some((kind) => ledgerRowNames(r, kind, h))
            : String(r.invoiceHash || '').toLowerCase() === h)); } catch { paid = false; }
      }
      out.push({ to, from, msat, beforeMsat, paid, operation: String(p.operation), atMs: Number(p.atMs) || 0 });
    }
  }
  return out;
}
// THE OUT ROW ONCE THE PAYMENT LEFT (kanban #3561): written when the paying wallet's send ended Success, with the fee it cost, once per invoice -
// it was written only after the claim in the other federation, so a claim left to a later page (resumeDeposits writes only the in row) never
// had one, and the fee (feedback #598: 161 sat of a 2,806 sat evacuation) was written nowhere
function moveOutRowOnce(storage, fromFederationId, made, row) {
  if (!storage || !fromFederationId) return false;
  let h = null; try { h = toHex(decodeBolt11(made.invoice).paymentHash); } catch { h = null; }
  return ledgerAppend(storage, fromFederationId, { ...row, ...(h ? { invoiceHash: h } : {}) }, h ? `out-${h}` : null);
}
// `rows`: the history's two kinds - a join's swap, or the player's own Move (movePlayerWallet)
const MOVE_REFUND_WAIT_MS = 30000;
const satText = (msat) => { const m = BigInt(msat); return `${m / 1000n}${m % 1000n ? '.' + String(m % 1000n).padStart(3, '0').replace(/0+$/, '') : ''} sat`; };
export async function swapForRound({ from, to, amountMsat, gateways = [], storage = null, fromFederationId = null, toFederationId = null, onState = () => {},
  rows = ['swapped-out', 'swapped-in'], feeMax = null, feeMaxFrom = null, feeMaxTo = null, phrase16 = null, refundWaitMs = MOVE_REFUND_WAIT_MS, refundPollMs = 1000 }) {
  const amount = BigInt(amountMsat);
  const hex = (b) => (b instanceof Uint8Array ? toHex(b) : String(b || '')).toLowerCase();
  const inRow = { kind: rows[1], from: hex(fromFederationId) };
  onState({ state: 'swapping', amountMsat: amount });
  const before = BigInt(await from.balanceMsat());
  // THE INVOICE IS THE RECEIVING WALLET'S OWN, made for exactly the amount, and paid as a withdraw pays; the lock client never
  // takes the gateway on the invoice's own node. TWO GATEWAYS, PAIR BY PAIR (measured 2026-10-18 on testnet4: left
  // to the lock client's pick, the legs landed on gateway C's node twice - once paying, its one channel's 775 sat leaving no
  // outbound, "InsufficientBalance"; once receiving, gw-b's node then finding "NoRoute" - and every swap ended Refunded):
  // receive through one listed gateway, pay through another, and a payment that ends Refunded - the money back - tries the next
  // pair; any other end stops, as money may be on its way.
  // each leg's own federation's seated gateways first (§23A.9), then the lobby's named, then its list (kanban #2870: the named led, and after a
  // reboot their old quick-tunnel names cost a swap 39.6 s)
  // kanban #3150: the named gateways too only where that leg's federation lists them (a ?gateway= link led both legs before)
  const namedTo = await listedNamedGateways(to, gateways), namedFrom = await listedNamedGateways(from, gateways);
  // and only through gateways at or under the federations' fee cap (§23A.9, kanban #1324): none on a leg, the swap waits and says so
  // EACH LEG UNDER ITS OWN FEDERATION'S CAP (§23A.9 "in the federation record", kanban #1324): the receiving leg the round's, the paying leg the old one's
  const recvOk = await gatewaysWithinCap(to, [...await seatedGatewaysOf(to), ...namedTo, ...await federationGateways(to)], feeMaxTo || feeMax);
  const payOk = await gatewaysWithinCap(from, [...await seatedGatewaysOf(from), ...namedFrom, ...await federationGateways(from)], feeMaxFrom || feeMax);
  if (!recvOk.gateways.length || !payOk.gateways.length) {
    const why = !recvOk.gateways.length ? capWhy('of the round\'s federation', recvOk.refused) : capWhy('of the paying federation', payOk.refused);
    onState({ state: 'waiting', why });
    throw new Error(`the swap ${why}`);
  }
  const pairs = swapGatewayPairs([], recvOk.gateways, payOk.gateways);
  const tried = [];
  let made = null, said = null;
  for (const [recv, pay] of pairs) {
    made = JSON.parse(await to.receive(String(amount), recv));
    // THE RECEIVE LEG IS WRITTEN AHEAD OF THE PAYMENT (kanban #1774, state audit 2026-11-12, SM-C5): a tab closed after the payment left `from`
    // and before the claim in `to` kept nothing naming `to` - the next page never opened its wallet and the paid invoice was never claimed.
    // Now the receive is a pending entry of `to` (arena.deposit.pending, as a deposit's): ledgerFederations names it, resumeDeposits claims it
    // A LEG THAT DID NOT LAND (kanban #2183: a full store refused it) is never paid - a tab closed after the payment would name `to` nowhere
    if (!moveLegAhead(storage, toFederationId, made, amount, inRow, phrase16, before)) {
      onState({ state: 'stopped', why: MOVE_UNKEPT_WHY, tried });
      return { ok: false, state: 'stopped', why: MOVE_UNKEPT_WHY, tried };
    }
    said = JSON.parse(await from.withdraw(made.invoice, pay || undefined));
    if (said.state !== 'Refunded') break;
    pendingDrop(storage, toFederationId, made.operation);   // Refunded: nothing paid into that invoice
    tried.push({ receive: recv, pay, state: said.state });
  }
  // kanban #3561: the out row, with its fee, once the payment left - a claim that does not end here is still a move the history names
  let feeMsat = 0n;
  if (said.state === 'Success') {
    try { const f = before - BigInt(await from.balanceMsat()) - amount; if (f > 0n) feeMsat = f; } catch { feeMsat = 0n; }
    if (storage && fromFederationId) moveOutRowOnce(storage, fromFederationId, made, { kind: rows[0], msat: String(amount), feeMsat: String(feeMsat), to: hex(toFederationId) });
  }
  const final = said.state === 'Success' ? await to.awaitReceive(made.operation) : null;
  // THE RECEIVE ENDED Expired / Failure: its entry goes; Claimed ends below, with its row; anything else keeps it for the next page's resume
  if (final && final !== 'Claimed') depositEnded(storage, toFederationId, made.operation, final, null);
  if (!(said.state === 'Success' && final === 'Claimed')) {
    let why = said.state === 'Success' ? `the receive in the round's federation ended ${final}` : `the payment from the other federation ended ${said.state}${said.state === 'Refunded' ? ` - the money is back there (${tried.length} gateway pair${tried.length === 1 ? '' : 's'} tried)` : ''}`;
    // A FAILED PAYMENT'S HELD SATS, SAID (kanban #3777, feedback #502: "Nothing was moved ... ended Failure" while the balance had fallen 13 sat):
    // LNv2's Failure is a funding transaction the federation rejected (`said.why`, e.g. a note already spent): its notes left the balance at once
    // and come back only through the mint client's refund - later, or for a note spent elsewhere never. Waited for a bounded time, then said.
    let heldMsat = 0n;
    if (said.state === 'Failure') {
      const until = Date.now() + refundWaitMs;
      for (;;) {
        try { heldMsat = before - BigInt(await from.balanceMsat()); } catch { /* read again */ }
        if (heldMsat <= 0n || Date.now() >= until) break;
        await new Promise((r) => setTimeout(r, refundPollMs));
      }
      if (heldMsat < 0n) heldMsat = 0n;
      if (said.why) why += ` (the federation: ${String(said.why).slice(0, 200)})`;
      why += heldMsat > 0n ? ` - ${satText(heldMsat)} of that wallet are still held by the failed payment; its refund was not seen yet (they come back when the federation refunds the notes)`
        : ' - the money is back there';
    }
    onState({ state: 'stopped', why, tried, heldMsat });
    return { ok: false, state: 'stopped', why, tried, heldMsat };
  }
  // the row and the end of the entry written ahead: one transition (depositEnded), the row once per invoice
  if (storage && toFederationId) depositEnded(storage, toFederationId, made.operation, final, { invoice: made.invoice, operation: made.operation, amountMsat: amount, row: inRow });
  onState({ state: 'swapped', amountMsat: amount, feeMsat });
  return { ok: true, state: 'swapped', movedMsat: amount, feeMsat };
}

/**
 * THE PLAYER'S OWN MOVE (kanban #598, the owner 2026-10-23: "Move from Federation X to Federation Y mit einem amount, standardmässig alles von
 * der Federation"): `from` / `to` as { federation (hex), invite }. Both wallets of this seed are opened as the stake opens them; `amountMsat`
 * null moves all that `from` can send after the fees. The swap's two legs (swapForRound), its history rows moved-out / moved-in.
 */
export async function moveCanMsat({ from, seed, LockClient, storage } = {}) {
  const a = await openPlayerWallet({ federationId: fromHex(String(from.federation)), invite: from.invite, seed, LockClient, storage });
  try { return BigInt(await a.withdrawableMsat()); } catch (e) {
    if (/too low to send any amount after fees/i.test(String((e && e.message) || e))) return 0n;
    throw e;
  }
}
export async function movePlayerWallet({ from, to, seed, LockClient, storage, amountMsat = null, gateways = [], onState = () => {}, feeMaxOf = () => null } = {}) {
  if (!from || !to || !from.invite || !to.invite) return { ok: false, state: 'refused', why: 'both federations need their invite' };
  if (String(from.federation).toLowerCase() === String(to.federation).toLowerCase()) return { ok: false, state: 'refused', why: 'choose two different federations' };
  const fromId = fromHex(String(from.federation)), toId = fromHex(String(to.federation));
  const a = await openPlayerWallet({ federationId: fromId, invite: from.invite, seed, LockClient, storage });
  const b = await openPlayerWallet({ federationId: toId, invite: to.invite, seed, LockClient, storage });
  let can;
  try { can = BigInt(await a.withdrawableMsat()); } catch (e) {
    if (/too low to send any amount after fees/i.test(String((e && e.message) || e))) can = 0n; else throw e;
  }
  const amount = amountMsat === null ? can : BigInt(amountMsat);
  if (amount <= 0n) return { ok: false, state: 'refused', canMsat: can, why: can <= 0n ? 'nothing to send from that federation after the fees' : 'a move is more than 0 sat' };
  if (amount > can) return { ok: false, state: 'refused', canMsat: can, why: `that federation can send ${can / 1000n} sat after the fees, less than the ${amount / 1000n} sat asked` };
  const done = await swapForRound({ from: a, to: b, amountMsat: amount, gateways, storage, fromFederationId: fromId, toFederationId: toId, onState, rows: ['moved-out', 'moved-in'],
    feeMaxFrom: feeMaxOf(String(from.federation).toLowerCase()), feeMaxTo: feeMaxOf(String(to.federation).toLowerCase()), phrase16: phraseOfSeed(seed) });
  return { ...done, canMsat: can };
}

/**
 * THE JOIN'S SWAP, AS THE PAGE RUNS IT: the player's wallet in the round's federation and its wallet in `fromInvite`'s (one
 * seed, walletSecretFor per federation), opened as the stake opens them. Nothing when the round's wallet already holds
 * `needMsat`; else the shortfall quoted, `confirm(quote)` asked - the fee shown, the press the player's - and swapped.
 */
export async function swapPlayerWalletForRound({ round, toInvite, fromInvite, fromFederationId, seed, LockClient, storage, needMsat, gateways = [],
  confirm = async () => false, onState = () => {}, openWallet = playerWallet, feeMaxOf = () => null } = {}) {
  const to = await openWallet({ round, invite: toInvite, seed, LockClient, storage });
  const have = BigInt(await to.balanceMsat());
  if (have >= BigInt(needMsat)) return { ok: true, state: 'enough', haveMsat: have };
  const from = await openWallet({ round: { ...round, federationId: fromHex(fromFederationId) }, invite: fromInvite, seed, LockClient, storage });
  const quote = await swapQuote({ from, to, amountMsat: BigInt(needMsat) - have });
  if (!quote.enough) return { ok: false, state: 'short', quote, why: `the wallet in federation ${String(fromFederationId).slice(0, 8)} can send ${quote.withdrawableMsat} msat, less than ${quote.amountMsat}` };
  if (!(await confirm(quote))) return { ok: false, state: 'declined', quote };
  const hexOf = (b) => (b instanceof Uint8Array ? toHex(b) : String(b || '')).toLowerCase();
  const done = await swapForRound({ from, to, amountMsat: quote.amountMsat, gateways, storage, fromFederationId, toFederationId: round.federationId, onState,
    feeMaxFrom: feeMaxOf(hexOf(fromFederationId)), feeMaxTo: feeMaxOf(hexOf(round.federationId)), phrase16: phraseOfSeed(seed) });
  return { ...done, quote };
}

/** The federations this browser keeps a history for (hex): where the player has held notes. */
export function ledgerFederations(storage) {
  const out = [];
  for (const k of storageKeys(storage)) {
    // AND EVERY FEDERATION A DEPOSIT IS STILL PENDING IN (2026-10-20 16:46Z: 1,000 sat paid into b18947f0 "was not reflected" -
    // the gateway funded the incoming contract, but a deposit gets its ledger row only once claimed, and a page reloaded or
    // suspended before the claim opened wallets only where the ledger had rows: the pending deposit was never resumed, claimed or
    // summed). A federation this browser made a deposit invoice in is one it holds a wallet in.
    // (kanban #1179: a pending deposit's key and a history row's name the federation before a dot)
    const f = k.startsWith(PENDING_PREFIX) ? k.slice(PENDING_PREFIX.length).split('.')[0]
      : k.startsWith(LEDGER_PREFIX) && !k.startsWith(LEDGER_READ_PREFIX) ? ledgerFedOfKey(k) : null;
    if (f && /^[0-9a-f]{64}$/.test(f) && !out.includes(f)) out.push(f);
  }
  return out;
}
// THE INVITE EACH WALLET WAS OPENED WITH (arena.federation.invite.<fed>): a held federation's wallet opens from it when no verified
// status names an invite (a CRITICAL or not-yet-listed federation), so its funds are still read and summed
const INVITE_PREFIX = 'arena.federation.invite.';
export function rememberedInvite(storage, federationId) {
  try { return (storage && storage.getItem(INVITE_PREFIX + fedHexOf(federationId))) || null; } catch { return null; }
}
function rememberInvite(storage, federationId, invite) {
  try { if (storage && fedHexOf(federationId) && invite) storage.setItem(INVITE_PREFIX + fedHexOf(federationId), String(invite)); } catch { /* not kept */ }
}
