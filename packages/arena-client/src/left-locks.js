// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// THE STAKE OF A TAB THAT CLOSED BEFORE ITS WALLET ANSWERED (kanban #7924): the intent names no transaction, and the lobby hands the wallet frame only records that do.
// The phrase and federation that sent it are read from the operation log in this browser, without opening a wallet; only that one wallet is then asked
// (page-lock.js nameByWallet). Nothing is spent here: what is named goes to the frame as every record does.
import { nameByWallet, lockInDoubt, LOCK_INTENT_LIVE_MS, lockLogRow, logRowsOf } from './page-lock.js';
import { fromHex } from '../../arena-protocol/src/hash.js';

const LEFT_KEY = /^arena\.lock\.(?:intent|orphan)\.([0-9a-f]{64})\.([0-9a-f]{16})(?:\.|$)/;
const LEFT_HEX64 = /^[0-9a-f]{64}$/;
const LEFT_ANSWER_MS = 30000;   // opening and asking together
const LEFT_PAUSE_MS = 15000, LEFT_PAUSE_MOST_MS = 600000;
const leftLooking = new WeakSet();   // the storages a look runs on right now
const leftKept = new WeakMap();      // storage -> { runs: the wallets (phrase.federation) whose phrase a given-up look still holds, pauses: record -> { ms, until } }

const leftRead = (storage, k) => { try { return JSON.parse(storage.getItem(k)); } catch { return null; } };
const leftUnnamed = (r) => !!r && r.state === 'intent' && !r.txid && lockInDoubt(r);
const leftYoung = (r, now) => now - Number(r.atMs || 0) < LOCK_INTENT_LIVE_MS;

/** Which of the kept phrases, at which federation, has the operation of this submit tag in its log: { seed, federation } (hex), or null. No wallet is opened. */
function leftSender(storage, tag, seeds, federations) {
  const row = lockLogRow(tag);
  for (const seed of seeds) for (const federation of federations) {
    try { if (logRowsOf(storage, fromHex(federation), fromHex(seed)).has(row)) return { seed, federation }; } catch { /* a store that does not read holds no witness */ }
  }
  return null;
}

/** The wallet as one look asks it: given up, it is asked nothing more, and an answer that comes late is not handed on, so nothing is written from it. */
function leftAsked(wallet, until) {
  const live = () => { if (until.over) throw new Error('the look gave this wallet up'); };
  return new Proxy(wallet, { get(t, p) {
    const v = t[p]; if (typeof v !== 'function') return v;
    return async (...a) => { live(); const r = await v.apply(t, a); live(); return r; };
  } });
}

/**
 * ONE LOOK at every intent (and copy kept aside) without a transaction that is older than a live tab's. `seeds` and `federations` are 64 hex;
 * `open(seedHex, federationHex, use, until)` runs `use(wallet)` under that phrase's lock, or does not call it when the phrase is not free. One wallet at a
 * time, never two looks at once; an error or no answer leaves the record as it is for a later look. Answers how many records got a transaction.
 * A WALLET IS GIVEN UP after `answerMs`, opening and asking together, and the look goes on to the next record. A lock client cannot be stopped, so `open` begins
 * nothing once `until.over` (`until.ended` resolves then), and ends, giving the phrase back, only when an opening or reopening that runs has ended; until
 * then that wallet is not opened again. An opening that ends late still hands its wallet to `use`: it is asked then, under a limit of its own of `answerMs`,
 * and what it names is not counted by the look that moved on. A record not named is asked again after a pause that doubles, 15 s to 10 minutes, kept in memory only.
 */
export async function nameLeftLocks(storage, { seeds = [], federations = [], open, now = () => Date.now(), answerMs = LEFT_ANSWER_MS } = {}) {
  if (!storage || typeof open !== 'function' || leftLooking.has(storage)) return 0;
  leftLooking.add(storage);
  if (!leftKept.has(storage)) leftKept.set(storage, { runs: new Set(), pauses: new Map() });
  const { runs, pauses } = leftKept.get(storage), silent = new Set();
  try {
    const hexes = (l) => [...new Set([...l].map((x) => String(x).toLowerCase()).filter((x) => LEFT_HEX64.test(x)))];
    const phrases = hexes(seeds), feds = hexes(federations);
    const keys = Array.from({ length: Number(storage.length) || 0 }, (_, i) => storage.key(i));
    let named = 0;
    for (const k of keys) {
      const m = LEFT_KEY.exec(k || ''); if (!m) continue;
      const [, round, player] = m, tag = `${round}.${player}`, r = leftRead(storage, k);
      if (!leftUnnamed(r) || !r.submitTag || leftYoung(r, now())) continue;   // named already by an earlier record of this look: not asked again
      const live = leftRead(storage, `arena.lock.intent.${tag}`);
      if (leftUnnamed(live) && leftYoung(live, now())) continue;   // a tab may be asking for this round right now: nothing of its is touched
      const sender = leftSender(storage, r.submitTag, phrases, feds);
      if (!sender) continue;
      const which = `${sender.seed}.${sender.federation}`, rec = `${k} ${r.submitTag}`, pause = pauses.get(rec);
      if (runs.has(which) || silent.has(which) || (pause && now() < pause.until)) continue;
      const until = { over: false, ended: null };
      let timer, tried = false;
      until.ended = new Promise((ok) => { timer = setTimeout(() => { until.over = true; ok(); }, answerMs); });
      const askUnder = async (wallet, limit) => {
        const asked = nameByWallet(storage, { roundId: fromHex(round), tag, refundPk: r.refundPk || null, federationId: fromHex(sender.federation), seed: fromHex(sender.seed), wallet: leftAsked(wallet, limit) });
        asked.catch(() => {});   // given up: nobody waits for it
        await Promise.race([asked, limit.ended]);
        if (limit.over) await Promise.resolve(wallet.reopening).catch(() => {});   // it writes the store: the phrase is held until it has ended
      };
      const use = async (wallet) => {
        tried = true; if (!wallet) return;
        if (!until.over) return askUnder(wallet, until);
        // the opening ended after the look had moved on: this wallet is asked now, while its phrase is still held, under a limit of its own.
        // Thrown away instead, a wallet that is always slow to open would never be asked
        // minutes may have passed: another tab may have named the record, or be asking for this round now
        const again = leftRead(storage, k), live = leftRead(storage, `arena.lock.intent.${tag}`);
        if (!leftUnnamed(again) || again.submitTag !== r.submitTag || (leftUnnamed(live) && leftYoung(live, now()))) {
          if (again?.txid) pauses.delete(rec);
          return;
        }
        const late = { over: false, ended: null };
        let lateTimer;
        late.ended = new Promise((ok) => { lateTimer = setTimeout(() => { late.over = true; ok(); }, answerMs); });
        try { await askUnder(wallet, late); } finally { clearTimeout(lateTimer); }
        if (leftRead(storage, k)?.txid) pauses.delete(rec);
      };
      runs.add(which);
      const run = Promise.resolve().then(() => open(sender.seed, sender.federation, use, until)).finally(() => runs.delete(which));
      try {
        await Promise.race([run, until.ended]);
        if (until.over) {   // with nothing running the phrase is back in a moment: the next record may need it
          silent.add(which); await Promise.race([run.catch(() => {}), new Promise((ok) => { setTimeout(ok, 100); })]); throw new Error('the wallet did not answer');
        }
      } catch (e) { tried = true; console.warn(`[arena] #7924 an earlier stake lock of round ${round.slice(0, 8)} is not named yet: ${(e && e.message) || e}`); } finally { clearTimeout(timer); }
      const after = leftRead(storage, k);
      if (after && after.txid) { named++; pauses.delete(rec); } else if (tried) {
        const ms = pause ? Math.min(pause.ms * 2, LEFT_PAUSE_MOST_MS) : LEFT_PAUSE_MS;
        pauses.set(rec, { ms, until: now() + ms });
      }
    }
    return named;
  } finally { leftLooking.delete(storage); }
}
