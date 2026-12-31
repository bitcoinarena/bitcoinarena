// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #5414 F2: the old store at this node finishes its payment out in the background, its old notes aside (old-store-finish.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { finishOldStores, putBackOldNotes } from '../src/old-store-finish.js';
import { walletStoreFor, walletSecretFor, tidyStorage, forgetPhrase } from '../src/page-lock.js';

const bytes = (hex) => Uint8Array.from(hex.match(/../g).map((h) => parseInt(h, 16)));
const PHRASE = 'ab'.repeat(32), H16 = PHRASE.slice(0, 16), FED = 'cd'.repeat(32), OP = '11'.repeat(32);
// The step rows are as recorded from a real store (portable-spend-3995.test.js). After the 32-byte operation: the module (00 Lightning, 02 e-cash,
// fdffff transaction), then the kind of its step (Lightning: 00 send, 01 receive; e-cash: 00 input, 01 output)
const SEND = `a1${OP}0000fd0213${OP}c93725f3d1250000`, ENDED = `a2${OP}0000fd0213${OP}c93725f3d1250400`, REFUND = `a1${OP}fdffff${OP}00fd066b030254009486d1`;
const NOTE1 = `ff0220${'01'.repeat(8)}`, NOTE2 = `ff0220${'02'.repeat(8)}`, NEW = `ff0220${'09'.repeat(8)}`, CONFIG = '2f', STATE = '31';

function memStorage() {
  const m = new Map();
  return { m, full: null,
    get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem(k, v) { if (this.full && this.full.test(k)) throw Object.assign(new Error('full'), { name: 'QuotaExceededError' }); m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); } };
}
const storeOf = (s) => walletStoreFor(s, bytes(FED), walletSecretFor(bytes(PHRASE), bytes(FED)));
const fill = (s, keys) => { const st = storeOf(s); for (const k of keys) st.put(k, 'ee'); };
const rows = (s) => JSON.parse(storeOf(s).entries()).map(([k]) => k).filter((k) => [NOTE1, NOTE2, NEW, SEND, ENDED, REFUND, CONFIG, STATE].includes(k)).sort();
const notesOf = (s) => rows(s).filter((k) => k.startsWith('ff0220'));
const copyKeys = (s) => [...s.m.keys()].filter((k) => k.startsWith('arena.walletnotes.') && !k.startsWith('arena.walletnotes.told.'));
const toldKeys = (s) => [...s.m.keys()].filter((k) => k.startsWith('arena.walletnotes.told.'));

// one page start: `ends` says what the opened wallet does at its first wait - 'refund', 'paid', or nothing (it runs on)
function page(s, { script = null, ends = null, busy = false, noLocks = false, saves = [true], die = null, phrases = [{ hex: PHRASE, from: 'node' }], opened = new Set(), locks = null, closes = false } = {}) {
  const seen = { opens: [], atOpen: [], saved: [], forgot: [], locks: [] };
  let t = 0, done = false;
  const deps = { storage: s, phrases, federations: [FED], held: new Set(), opened,
    locks: locks || (noLocks ? undefined : { request: async (name, opts, fn) => { seen.locks.push(name); assert.equal(opts.ifAvailable, true); return fn(busy ? null : {}); } }),
    openWallet: async ({ federationHex, seed }) => { if (die === 'open') throw new Error('closed'); seen.opens.push(federationHex); seen.atOpen.push(rows(s)); assert.equal(seed.length, 32);
      return new Proxy({}, { get: (_, p) => (p === 'then' ? undefined : () => { throw new Error(`the wallet was asked to ${String(p)}`); }) }); },
    forget: (hex) => seen.forgot.push(hex),
    mark: async (m) => { seen.saved.push(m); return saves.length ? saves.shift() : true; },
    now: () => t,
    sleep: async (ms) => { if (closes) throw new Error('closed'); t += ms; script?.[t / 1000]?.(); if (done || !ends) return; done = true; const st = storeOf(s); st.remove(SEND); st.put(ENDED, 'ee'); if (ends === 'refund') st.put(NEW, 'ee'); } };
  return { seen, run: () => finishOldStores(deps), elapsed: () => t };
}

test('nothing under way: no lock asked, nothing opened', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1]);
  const p = page(s); await p.run();
  assert.deepEqual(p.seen.locks, []); assert.deepEqual(p.seen.opens, []); assert.deepEqual(notesOf(s), [NOTE1]);
});

test("a pocket phrase is the frame's: not touched", async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  const p = page(s, { phrases: [{ hex: PHRASE, from: 'pocket' }] }); await p.run();
  assert.deepEqual(p.seen.opens, []); assert.deepEqual(notesOf(s), [NOTE1]);
});

test('the lock held elsewhere, or no Web Locks: next time', async () => {
  for (const how of [{ busy: true }, { noLocks: true }]) {
    const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
    const p = page(s, how); await p.run();
    assert.deepEqual(p.seen.opens, []); assert.deepEqual(notesOf(s), [NOTE1]); assert.deepEqual(copyKeys(s), []);
  }
});

test('notes aside before the open, back at the next start; a refund is marked once', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, NOTE2, SEND]);
  const opened = new Set();
  const p = page(s, { ends: 'refund', opened }); await p.run();
  assert.deepEqual(p.seen.opens, [FED]);
  assert.deepEqual(p.seen.atOpen[0], [CONFIG, STATE, SEND].sort(), 'no old note in the store at the open');
  assert.deepEqual(notesOf(s), [NEW]); assert.equal(copyKeys(s).length, 1);
  assert.deepEqual(p.seen.forgot, [PHRASE]);
  assert.equal(p.seen.saved.length, 1); assert.equal(p.seen.saved[0].federation, FED); assert.match(p.seen.saved[0].copy, /^[0-9a-f]{32}$/);
  assert.deepEqual(p.seen.saved[0].secret, walletSecretFor(bytes(PHRASE), bytes(FED)));
  assert.deepEqual(toldKeys(s), []);
  // the same page, six hours on: the closed client may still write - the notes wait for another start
  await page(s, { opened }).run();
  assert.equal(copyKeys(s).length, 1);
  const next = page(s); await next.run();
  assert.deepEqual(notesOf(s), [NOTE1, NOTE2, NEW].sort()); assert.deepEqual(copyKeys(s), []);
  assert.deepEqual(next.seen.opens, []); assert.equal(next.seen.saved.length, 0);
});

test('a paid withdrawal writes no mark', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  const p = page(s, { ends: 'paid' }); await p.run();
  assert.equal(p.seen.saved.length, 0); assert.deepEqual(toldKeys(s), []);
});

test('a save that fails is owed and asked again at the next start', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  const p = page(s, { ends: 'refund', saves: [false] }); await p.run();
  assert.equal(toldKeys(s).length, 1);
  const again = page(s); await again.run();
  assert.equal(again.seen.saved.length, 1); assert.deepEqual(toldKeys(s), []);
  const third = page(s); await third.run();
  assert.equal(third.seen.saved.length, 0);
});

test('a refund on its way (no send step any more) is finished too', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, ENDED, REFUND]);
  const p = page(s); await p.run();
  assert.deepEqual(p.seen.opens, [FED]); assert.equal(copyKeys(s).length, 1);
});

test('still running after 120 s: rows stay aside, the next start goes on and adds to the copy', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  const p = page(s); await p.run();
  assert.ok(p.elapsed() >= 120000 && p.elapsed() < 130000, String(p.elapsed()));
  assert.equal(p.seen.saved.length, 0); assert.deepEqual(notesOf(s), []);
  fill(s, [NOTE2]);
  const next = page(s, { ends: 'paid' }); await next.run();
  assert.deepEqual(next.seen.atOpen[0].filter((k) => k.startsWith('ff0220')), []);
  await page(s).run();
  assert.deepEqual(notesOf(s), [NOTE1, NOTE2]); assert.deepEqual(copyKeys(s), []);
});

test('closed between the copy and the removal, and between the removal and the open: no row lost', async () => {
  const a = memStorage(); fill(a, [CONFIG, STATE, NOTE1, NOTE2, SEND]);
  const remove = a.removeItem; let n = 0;
  a.removeItem = (k) => { if (k.startsWith('arena.walletdb.') && ++n === 2) { a.removeItem = remove; throw new Error('closed'); } remove(k); };
  await page(a).run().catch(() => {});
  assert.equal(copyKeys(a).length, 1);
  await page(a, { ends: 'paid' }).run();
  await page(a).run();
  assert.deepEqual(notesOf(a), [NOTE1, NOTE2]);
  const b = memStorage(); fill(b, [CONFIG, STATE, NOTE1, NOTE2, SEND]);
  await page(b, { die: 'open' }).run().catch(() => {});
  assert.deepEqual(notesOf(b), []); assert.equal(copyKeys(b).length, 1);
  await page(b, { ends: 'paid' }).run();
  await page(b).run();
  assert.deepEqual(notesOf(b), [NOTE1, NOTE2]);
});

test('closed between the write-back and the end of the copy: the next start ends it', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s, { ends: 'paid' }).run();
  const remove = s.removeItem;
  s.removeItem = (k) => { if (k.startsWith('arena.walletnotes.')) throw new Error('closed'); remove(k); };
  await page(s).run().catch(() => {});
  s.removeItem = remove;
  assert.deepEqual(notesOf(s), [NOTE1]); assert.equal(copyKeys(s).length, 1);
  await page(s).run();
  assert.deepEqual(notesOf(s), [NOTE1]); assert.deepEqual(copyKeys(s), []);
});

test('no room for the copy: nothing changed, nothing opened', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  s.full = /^arena\.walletnotes\./;
  const p = page(s); await p.run();
  assert.deepEqual(p.seen.opens, []); assert.deepEqual(notesOf(s), [NOTE1]);
});

test('a page without the pocket puts the notes back at once, whatever runs', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s).run();
  assert.deepEqual(notesOf(s), []);
  putBackOldNotes(s);
  assert.deepEqual(notesOf(s), [NOTE1]); assert.deepEqual(copyKeys(s), []);
});

// one browser's Web Locks: exclusive, asked with ifAvailable
function lockManager() {
  const busy = new Set();
  return { request: async (name, opts, fn) => { if (busy.has(name)) return fn(null); busy.add(name); try { return await fn({}); } finally { busy.delete(name); } } };
}
const finishLater = (s, ends) => { const st = storeOf(s); st.remove(SEND); st.put(ENDED, 'ee'); if (ends === 'refund') st.put(NEW, 'ee'); };
const plain = { phrases: [{ hex: PHRASE, from: 'node' }], federations: [FED] };

test('the refund comes 130 s later with the tab still open: the next start tells the frame, once', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  const opened = new Set();
  const a = page(s, { opened }); await a.run(); assert.ok(a.elapsed() >= 120000);
  assert.equal(a.seen.saved.length, 0, 'nothing is told while the payment runs');
  finishLater(s, 'refund');   // the client still alive in that page finishes
  const b = page(s); await b.run();
  assert.equal(b.seen.saved.length, 1); assert.equal(b.seen.saved[0].federation, FED); assert.deepEqual(toldKeys(s), []);
  assert.deepEqual(notesOf(s), [NOTE1, NEW].sort());
  const c = page(s); await c.run(); assert.equal(c.seen.saved.length, 0);
});

test('the tab is closed before the refund: one mark at the next start', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s, { closes: true }).run();
  finishLater(s, 'refund');
  const b = page(s); await b.run(); assert.equal(b.seen.saved.length, 1); assert.deepEqual(toldKeys(s), []);
});

test('the tab is closed before the payment was made: no mark', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s, { closes: true }).run();
  finishLater(s, 'paid');
  const b = page(s); await b.run(); assert.equal(b.seen.saved.length, 0); assert.deepEqual(toldKeys(s), []);
});

test('the refund notes are in the store while it still runs: set aside at the next start, the frame is still told', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s, { closes: true }).run();
  fill(s, [NEW]);
  const b = page(s, { ends: 'paid' }); await b.run();
  assert.equal(b.seen.saved.length, 1); assert.deepEqual(toldKeys(s), []);
});

test('put back while another tab holds the phrase: at the next start', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s).run();
  await putBackOldNotes(s, { ...plain, locks: { request: async (name, opts, fn) => { assert.equal(name, 'arena.phrase.' + H16); assert.equal(opts.ifAvailable, true); return fn(null); } } });
  assert.deepEqual(notesOf(s), []); assert.equal(copyKeys(s).length, 1);
  await putBackOldNotes(s, { ...plain, locks: lockManager() });
  assert.deepEqual(notesOf(s), [NOTE1]); assert.deepEqual(copyKeys(s), []);
});

test('notes of a phrase this browser no longer names stay aside, said in the log', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s).run();
  const said = [];
  await putBackOldNotes(s, { phrases: [], federations: [FED], locks: lockManager(), log: (l) => said.push(l) });
  assert.deepEqual(notesOf(s), []); assert.equal(copyKeys(s).length, 1); assert.equal(said.length, 1);
});

test('a page without the pocket puts back while a pocket tab sets aside: every note is somewhere', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, NOTE2, SEND]);
  await page(s).run(); assert.deepEqual(notesOf(s), []); assert.equal(copyKeys(s).length, 1);
  const aside = copyKeys(s)[0], rm = s.removeItem, locks = lockManager(); let other = null;
  s.removeItem = (k) => { if (k === aside && !other) other = page(s, { locks }).run(); rm(k); };
  await putBackOldNotes(s, { ...plain, locks }); await other;
  assert.ok(other, 'the other tab ran');
  const all = notesOf(s).concat(copyKeys(s).flatMap((k) => JSON.parse(s.getItem(k)).map(([x]) => x)));
  assert.deepEqual([...new Set(all)].sort(), [NOTE1, NOTE2]);
});

test('the store was taken for room meanwhile: no store of bare notes, the frame is told', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s).run(); finishLater(s, 'refund');
  tidyStorage(s, { seeds: [PHRASE], current: '77'.repeat(32), federations: [FED], pressureChars: 1 });
  assert.deepEqual(rows(s), [], 'the store was taken for room');
  const b = page(s); await b.run();
  assert.deepEqual(rows(s), []); assert.deepEqual(copyKeys(s), []);
  assert.equal(b.seen.saved.length, 1); assert.deepEqual(toldKeys(s), []);
});

test('a store without its config row gets no notes back; the copy goes only once the frame is owed', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s).run(); const st = storeOf(s); for (const k of [CONFIG, STATE, SEND]) st.remove(k);
  s.full = /^arena\.walletnotes\.told\./;
  const told = toldKeys(s); for (const k of told) s.removeItem(k);
  await putBackOldNotes(s, { ...plain, locks: lockManager() });
  assert.deepEqual(rows(s), []); assert.equal(copyKeys(s).length, 1, 'kept while the row has no room');
  s.full = null;
  await putBackOldNotes(s, { ...plain, locks: lockManager() });
  assert.deepEqual(rows(s), []); assert.deepEqual(copyKeys(s), []);
  const b = page(s); await b.run(); assert.equal(b.seen.saved.length, 1);
});

test('an open that failed is tried again by the same page', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  const opened = new Set();
  await page(s, { die: 'open', opened }).run();
  const again = page(s, { opened, ends: 'paid' }); await again.run();
  assert.deepEqual(again.seen.opens, [FED]);
});

test('a deleted phrase takes its set-aside notes and told row with it; a kept store keeps them', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s).run();
  s.setItem(`arena.ledger.${FED}`, '[]');
  forgetPhrase(s, PHRASE, null, [FED]);
  assert.equal(copyKeys(s).length, 1, 'the payment still runs: kept'); assert.equal(toldKeys(s).length, 1);
  finishLater(s, 'paid');
  forgetPhrase(s, PHRASE, null, [FED]);
  assert.deepEqual(copyKeys(s), []); assert.deepEqual(toldKeys(s), []);
});

// the e-cash module's steps that wait for a refund's notes (its output 02 01; its input 02 00, paid back when the funding is refused), and an unpaid
// deposit invoice (the Lightning receive side, 00 01)
const OP2 = '22'.repeat(32), INVOICE = `a1${OP2}0001fd01af${OP2}0020302a0000`;
const issuingRow = (op, kind = '01') => `a1${op}02${kind}${kind === '01' ? `fd0505${op}01c937190000` : `fd0136${op}c937ec0000`}`;
const KINDS = ['01', '00'];
const later = async (s, n = 3) => { let saved = 0, opens = 0; for (let i = 0; i < n; i++) { const p = page(s); await p.run(); saved += p.seen.saved.length; opens += p.seen.opens.length; } return { saved, opens }; };

// the refund's claim as the client writes it in one commit, the acceptance, and the notes
const claim = (s, kind) => { const st = storeOf(s); st.remove(SEND); for (const k of [ENDED, REFUND, issuingRow(OP, kind)]) st.put(k, 'ee'); };
const accepted = (s) => storeOf(s).remove(REFUND);
const issued = (s, kind) => { const st = storeOf(s); st.put(NEW, 'ee'); st.remove(issuingRow(OP, kind)); };

for (const kind of KINDS) test(`one opening: the refund is accepted at 2 s and its notes come at 5 s: told once (e-cash step 02 ${kind})`, async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  const p = page(s, { script: { 1: () => claim(s, kind), 2: () => accepted(s), 5: () => issued(s, kind) } }); await p.run();
  assert.deepEqual(notesOf(s), [NEW], 'the refund came');
  const r = await later(s);
  assert.equal(p.seen.saved.length + r.saved, 1, `three later starts: ${JSON.stringify(r)}`);
});

for (const kind of KINDS) test(`the tab closes after the refund was accepted, before its notes are issued: a later start opens the store and the frame is told (e-cash step 02 ${kind})`, async () => {
  const ISSUING = issuingRow(OP, kind);
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s, { closes: true }).run();
  const st = storeOf(s); st.remove(SEND); st.put(ENDED, 'ee'); st.put(ISSUING, 'ee');   // what the client had written when the tab closed
  const r = await later(s);
  assert.ok(r.opens > 0, `three later starts: ${JSON.stringify(r)}`);
  const p = page(s);   // the notes are issued in this opening
  let issued = false;
  await finishOldStores({ storage: s, phrases: [{ hex: PHRASE, from: 'node' }], federations: [FED], opened: new Set(), held: new Set(),
    locks: { request: async (n, o, fn) => fn({}) }, openWallet: async () => ({}), mark: async (m) => { p.seen.saved.push(m); return true; }, now: () => 0,
    sleep: async () => { if (issued) return; issued = true; const x = storeOf(s); x.remove(ISSUING); x.put(NEW, 'ee'); } });
  assert.equal(p.seen.saved.length + r.saved, 1, `told row ${s.getItem(toldKeys(s)[0])}`);
});

// an old send of this store whose e-cash step stands for ever (#910)
const OP0 = '33'.repeat(32), stuck = (kind) => [ENDED.replaceAll(OP, OP0), issuingRow(OP0, kind)];

for (const kind of KINDS) test(`an old send's e-cash step stands for ever: a later refund is told all the same, once (e-cash step 02 ${kind})`, async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND, ...stuck(kind)]);
  const p = page(s, { script: { 1: () => claim(s, kind), 2: () => accepted(s), 5: () => issued(s, kind) } }); await p.run();
  assert.ok(p.elapsed() >= 120000, 'the step is waited for once');
  assert.equal(p.seen.saved.length, 1, `told in that opening, row ${s.getItem(toldKeys(s)[0])}`);
  const r = await later(s);
  assert.deepEqual(r, { saved: 0, opens: 0 });
});

test('after a whole wait the stuck step holds no mark back: a refund that came since is told at the next start, before anything is waited for', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND, ...stuck('01')]);
  const a = page(s, { script: { 1: () => claim(s, '01'), 2: () => accepted(s) } }); await a.run();
  assert.equal(a.seen.saved.length, 0, 'no notes yet'); assert.equal(toldKeys(s).length, 1, 'the row stays for a refund that comes later');
  issued(s, '01');   // by the client still alive in that page
  const b = page(s, { closes: true }); await b.run();
  assert.equal(b.seen.saved.length, 1); assert.deepEqual(toldKeys(s), []);
});

test('a stuck step waited out before does not count for a later payment: its own refund is waited for', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND, ...stuck('01')]);
  const a = page(s, { ends: 'paid' }); await a.run(); assert.equal(a.seen.saved.length, 0, 'paid: nothing told');
  // a second payment fails: its refund is accepted and its notes are not there, while another note is
  fill(s, [`a2${OP2}0000fd0213${OP2}c93725f3d1250400`, issuingRow(OP2), NOTE2]);
  const b = page(s, { script: { 5: () => { const st = storeOf(s); st.put(NEW, 'ee'); st.remove(issuingRow(OP2)); } } }); await b.run();
  assert.equal(b.seen.opens.length, 1, 'not told before the store was opened again');
  assert.equal(b.seen.saved.length, 1); assert.deepEqual(toldKeys(s), []);
});

test('an unpaid deposit invoice stands in the store: a refund is told all the same, without waiting for the invoice', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND, INVOICE]);
  const p = page(s, { ends: 'refund' }); await p.run();
  assert.deepEqual(notesOf(s), [NEW], 'the refund came');
  const r = await later(s);
  assert.equal(p.seen.saved.length + r.saved, 1, `three later starts: ${JSON.stringify(r)}, told row ${s.getItem(toldKeys(s)[0])}`);
  assert.ok(p.elapsed() < 10_000, `waited ${p.elapsed()} ms`);
});

test('the told row another tab wrote anew while the mark was on its way stays', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s, { ends: 'refund', saves: [false] }).run();
  const key = toldKeys(s)[0], row = JSON.stringify({ open: true, before: 0, more: true });
  let marked = 0;
  await finishOldStores({ storage: s, phrases: [{ hex: PHRASE, from: 'node' }], federations: [FED], opened: new Set(), held: new Set(),
    locks: { request: async (n, o, fn) => fn({}) }, openWallet: async () => ({}), mark: async () => { marked++; s.setItem(key, row); return true; } });
  assert.equal(marked, 1);
  assert.equal(s.getItem(key), row);
});

test('a page without the pocket puts the notes back of a federation only a remembered invite names', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  await page(s).run();
  assert.equal(copyKeys(s).length, 1, 'aside'); assert.deepEqual(notesOf(s), []);
  s.setItem(`arena.federation.invite.${FED}`, 'fed11invite');   // no history row, and this early the page has read no federation
  await putBackOldNotes(s, { phrases: [{ hex: PHRASE, from: 'node' }], federations: [], locks: { request: async (n, o, fn) => fn({}) }, log: () => {} });
  assert.deepEqual(notesOf(s), [NOTE1]); assert.deepEqual(copyKeys(s), []);
});

test('a payment under way in a federation only a remembered invite names is finished too', async () => {
  const s = memStorage(); fill(s, [CONFIG, STATE, NOTE1, SEND]);
  s.setItem(`arena.federation.invite.${FED}`, 'fed11invite');   // no history row, and the page has read no federation yet
  const opens = [];
  await finishOldStores({ storage: s, phrases: [{ hex: PHRASE, from: 'node' }], federations: [], opened: new Set(), held: new Set(),
    locks: { request: async (n, o, fn) => fn({}) }, openWallet: async ({ federationHex }) => { opens.push(federationHex); throw new Error('closed'); }, mark: async () => true });
  assert.deepEqual(opens, [FED]);
});
