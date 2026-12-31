// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5414 F2: in pocket mode nothing opens the old store at this node's page, and the key that brings a failed withdrawal back lies only there.
// It is opened by itself until that payment has ended. Its old notes are aside meanwhile (arena.walletnotes.<name>): the frame may have spent them, and
// the mint puts old notes of a store into the refund transaction, which would then be refused for good. They go back at a later page start.
import { walletStoreNamed, walletName, walletSecretFor, keptForPayment, unpackHex, putRoomy, ledgerFedOfKey, storageKeys } from './page-lock.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';

const OLD_NOTES = 'arena.walletnotes.', OLD_TOLD = 'arena.walletnotes.told.';
const OLD_NOTE_ROW = /^ff0220/;
const INVITE_ROW = /^arena\.federation\.invite\.([0-9a-f]{64})$/;
// The e-cash module's step that waits for its notes, of an operation that has a Lightning send step (0000): the refund's notes, not yet issued.
// After the operation a row names its module (02: e-cash) and the kind of its step, in the order of mintv2's state enum (fedimint v0.12.0: Input 00,
// Output 01): a1<op>0201fd0505.. is how a real store records the output, where a claim's notes wait; 0200 is the input, which a refused funding pays back.
// A deposit invoice and whatever else is received is not waited for: an unpaid one stands for hours.
// The operations that have one.
const refundNotesDue = (rows) => rows.flatMap((k) => { const m = /^a1([0-9a-f]{64})020[01]/.exec(k); return m && rows.some((s) => s.startsWith(`a1${m[1]}0000`) || s.startsWith(`a2${m[1]}0000`)) ? [m[1]] : []; });
export const OLD_STORE_WAIT_MS = 120_000;
// the databases this page has opened: the client it made may still write after it was let go, so neither a second one nor the notes back before the next page
const oldStoresOpened = new Set();

function putBackOne(storage, name) {
  const text = storage.getItem(OLD_NOTES + name);
  if (text === null) return;
  const store = walletStoreNamed(storage, name);
  // No row 2f: the store was taken meanwhile. Bare notes would make one that is joined and not read back, and the seed's read finds them:
  // the copy goes only after the frame is owed that read
  if (!JSON.parse(store.entries()).some(([k]) => String(k).toLowerCase() === '2f')) storage.setItem(OLD_TOLD + name, '1');
  else for (const [k, v] of JSON.parse(text)) store.put(k, v);
  if (storage.getItem(OLD_NOTES + name) === text) storage.removeItem(OLD_NOTES + name);   // only once every row is back, and only the copy that was read
}

// A federation without a history row is named by the invite its wallet was opened with: early on the page may have read no federation yet.
const federationsOf = (storage, federations) => {
  const keys = storageKeys(storage), all = [...federations, ...keys.map(ledgerFedOfKey), ...keys.map((k) => INVITE_ROW.exec(k)?.[1])];
  return new Set(all.map((f) => String(f || '').toLowerCase()).filter((f) => /^[0-9a-f]{64}$/.test(f)));
};

/**
 * A page WITHOUT the pocket opens these stores again as they are: every note row goes back before its first open, under its phrase's lock
 * and never while another tab holds it. `mine(hex)` answers true for the phrase whose lock this tab holds itself (it is not asked again).
 * Notes whose phrase is not among `phrases` stay aside, as do those of a store that has no room. Without Web Locks: all of them, at once.
 */
export async function putBackOldNotes(storage, { locks, phrases = [], federations = [], mine = () => false, log = (line) => console.warn('[arena] #5414 ' + line) } = {}) {
  const names = storageKeys(storage).map((k) => /^arena\.walletnotes\.([0-9a-f]{16}\.[0-9a-f]{16})$/.exec(k)).filter(Boolean).map((m) => m[1]);
  const back = (name) => { try { putBackOne(storage, name); } catch (e) { log('the notes of an old store stay aside: ' + ((e && e.message) || e)); } };
  if (!locks || typeof locks.request !== 'function') { names.forEach(back); return; }
  if (!names.length) return;
  const phraseOf = new Map();
  const feds = federationsOf(storage, federations);
  for (const kept of Array.isArray(phrases) ? phrases : []) {
    const hex = String((kept && kept.hex) || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hex)) continue;
    for (const fed of feds) phraseOf.set(walletName(fromHex(fed), walletSecretFor(fromHex(hex), fromHex(fed))), hex);
  }
  for (const name of names) {   // one after another: two stores of one phrase ask for one lock
    const hex = phraseOf.get(name);
    if (!hex) { log(`the notes of old store ${name} stay aside: no kept phrase names it`); continue; }
    try {
      if (await mine(hex)) back(name);
      else await locks.request('arena.phrase.' + hex.slice(0, 16), { ifAvailable: true }, async (lock) => { if (lock) back(name); });
    } catch (e) { log('the notes of an old store stay aside: ' + ((e && e.message) || e)); }
  }
}

// copy first, then out of the store. No room, or a copy that does not read: false, and nothing is changed
function setOldNotesAside(storage, name) {
  const store = walletStoreNamed(storage, name), low = (k) => String(k).toLowerCase();
  const notes = JSON.parse(store.entries()).filter(([k]) => OLD_NOTE_ROW.test(low(k)));
  if (!notes.length) return true;
  try {
    const had = JSON.parse(storage.getItem(OLD_NOTES + name) || '[]'), have = new Set(had.map(([k]) => low(k)));
    putRoomy(storage, OLD_NOTES + name, JSON.stringify([...had, ...notes.filter(([k]) => !have.has(low(k)))]));
  } catch { return false; }
  for (const [k] of notes) store.remove(k);
  return true;
}

async function finishOneOldStore(o, hex, fed) {
  const { storage, locks, held, opened, now, sleep } = o;
  const seed = fromHex(hex), secret = walletSecretFor(seed, fromHex(fed)), name = walletName(fromHex(fed), secret), prefix = `arena.walletdb.${name}.`;
  const keys = () => storageKeys(storage).filter((k) => k.startsWith(prefix));
  const rows = () => keys().map((k) => unpackHex(k.slice(prefix.length)).toLowerCase());
  const underWay = () => { const ks = keys(); return ks.length > 0 && keptForPayment(prefix, ks); };
  const notes = () => rows().filter((k) => OLD_NOTE_ROW.test(k)).length;
  const running = () => underWay() || refundNotesDue(rows()).length > 0;
  const told = () => storage.getItem(OLD_TOLD + name);
  const openRow = () => { const t = told(); if (t === null || t[0] !== '{') return null; try { return JSON.parse(t); } catch { return { before: 0, more: true }; } };
  // The row written before the open says whether a refund is to be told, whenever the tab ends: judged once nothing runs, in this opening or
  // at a later start before a note goes back. More note rows than before, or the store gone: owed ('1'). Else the row goes.
  // An e-cash step may stand for ever (an old send's, #910). `waitOver`: this opening has waited OLD_STORE_WAIT_MS. A step still due then is written
  // down in the row (`stood`, by operation) and holds no mark back any more, here or at a later start; the row stays while it stands and nothing
  // came, so that its refund is still told should it come. Another operation's step is waited for all the same.
  const judge = (waitOver = false) => {
    const row = openRow();
    if (!row || underWay()) return;
    const due = refundNotesDue(rows()), stood = new Set([...(row.stood || []), ...(waitOver ? due : [])]);
    if (due.some((op) => !stood.has(op))) return;
    if (row.more || !rows().includes('2f') || notes() > row.before) storage.setItem(OLD_TOLD + name, '1');
    else if (!due.length) storage.removeItem(OLD_TOLD + name);
    else if (waitOver) storage.setItem(OLD_TOLD + name, JSON.stringify({ ...row, stood: [...stood] }));
  };
  const h16 = hex.slice(0, 16);
  if (!opened.has(name) && (underWay() || storage.getItem(OLD_NOTES + name) !== null || openRow())
    && locks && typeof locks.request === 'function' && !held.has(h16)) {
    await locks.request('arena.phrase.' + h16, { ifAvailable: true }, async (lock) => {
      if (!lock || held.has(h16) || opened.has(name)) return;
      const mark = 'arena.seed.collecting.' + h16;
      const say = () => { try { storage.setItem(mark, JSON.stringify({ at: now() })); } catch { /* the lock is held all the same */ } };
      held.add(h16); say();
      const beat = setInterval(say, 10000);
      let tried = false;
      try {
        judge();
        if (!underWay() && !openRow()) { putBackOne(storage, name); return; }   // asked again under the lock; a row judge() left open: notes still due
        // notes that came since the row was written are the refund's: noted before they go aside with the old ones
        const was = openRow();
        if (was && notes() > was.before) storage.setItem(OLD_TOLD + name, JSON.stringify({ ...was, more: true }));
        if (!setOldNotesAside(storage, name)) return;
        const more = told() === '1' || !!openRow()?.more, stood = openRow()?.stood;   // one already owed stays owed, sent once nothing runs
        try { putRoomy(storage, OLD_TOLD + name, JSON.stringify({ open: true, before: notes(), ...(more ? { more } : {}), ...(stood ? { stood } : {}) })); } catch { return; }
        tried = true;
        await o.openWallet({ federationHex: fed, seed });   // and nothing is asked of it: it goes on with its payment by itself
        opened.add(name);   // a failed open is tried again at the next run
        for (const from = now(); running() && now() - from < OLD_STORE_WAIT_MS;) await sleep(1000);
        judge(true);   // more notes than before and nothing running: not paid but refunded, and the frame has to read on to see them
      } finally {
        clearInterval(beat); held.delete(h16);
        try { storage.removeItem(mark); } catch { /* stale in 30 s */ }
        if (tried) o.forget(hex);
      }
    });
  }
  if (told() === '1') {
    const copy = toHex(globalThis.crypto.getRandomValues(new Uint8Array(16)));
    // else owed, asked at the next start; a row another tab wrote while the mark was on its way stays
    if (await o.mark({ secret, federation: fed, copy }) === true && told() === '1') storage.removeItem(OLD_TOLD + name);
  }
}

/**
 * Every kept phrase that is not the wallet frame's, in every federation: a store with a payment or its refund under way is opened until it has ended (at most
 * OLD_STORE_WAIT_MS), under that phrase's lock and never while another tab holds it. Nothing is sent. `openWallet({ federationHex, seed })` opens the player
 * wallet, `forget(phraseHex)` lets it go, `mark` is usedMarks().save: it says the frame's copy to read on, once for a refund.
 */
export async function finishOldStores({ storage, locks, phrases = [], federations = [], openWallet, forget = () => {}, held = new Set(), mark,
  opened = oldStoresOpened, now = () => Date.now(), sleep = (ms) => new Promise((go) => setTimeout(go, ms)), log = () => {} }) {
  const o = { storage, locks, held, opened, now, sleep, openWallet, forget, mark };
  const feds = federationsOf(storage, federations);
  for (const kept of Array.isArray(phrases) ? phrases : []) {
    const hex = String((kept && kept.hex) || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(hex) || kept.from === 'pocket') continue;
    for (const fed of feds) {
      try { await finishOneOldStore(o, hex, fed); }
      catch (e) { log(`the old wallet of ${hex.slice(0, 8)} in ${fed.slice(0, 8)} is finished later: ${(e && e.message) || e}`); }
    }
  }
}
