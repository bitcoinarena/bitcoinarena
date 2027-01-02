// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// EVERY WALLET THIS BROWSER KEEPS, COMBINED INTO THE ONE THIS TAB PLAYS WITH (plan comment 298, Go
// 2026-10-05). index.html's combineWallets is lifted out of the page by its text and run as it is, against fake wallets: the
// browser's kept phrases (arena.seeds), each with its own e-cash; the current phrase's wallet `main`. Each other wallet with
// e-cash sends it all once, the e-cash is kept in the browser BEFORE it is received, received once into `main`, and the kept
// copy dropped only once the federation reissued it in full (Success, AlreadyReceived; a Rejected is kept as refused, kanban #1149). No balance
// moved twice, none stranded. The page's records are moved by ecash-transfer.js, the bundle's (ARENACLIENT carries it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageFunction } from './page-script.js';
import * as TRANSFER from '../src/ecash-transfer.js';
import { tabIdentity } from '../src/identity.js';
import { identitySecretFor } from '../../arena-protocol/src/player-key.js';
import { fromHex, toHex } from '../../arena-protocol/src/hash.js';

const PAGE = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8');
const SRC = (() => {
  const at = PAGE.indexOf('      const combiningBy = new Map();\n      function combineWallets(main, named, round, tapped = false) {');
  assert.ok(at > 0, 'index.html has no combineWallets');
  const end = PAGE.indexOf('        combiningBy.set(fedHex, run);\n        return run;\n      }\n', at);
  return PAGE.slice(at, end + '        combiningBy.set(fedHex, run);\n        return run;\n      }\n'.length);
})();
const hex = (n) => n.toString(16).padStart(2, '0').repeat(32);
const SEEDS = { cur: hex(1), rich: hex(2), poor: hex(3), none: hex(4), held: hex(5) };
const FED = 'fe'.repeat(32);

// a browser: storage, kept phrases, one fake wallet per phrase (e-cash notes it can send once), and the current tab's main
function browser({ balances, receive = () => 'Success', heldLocks = [], pending = [], blwp = {}, handover = null, failWrite = null, tapped = true, tab = SEEDS.cur } = {}) {
  const store = new Map();
  // a tab that holds a phrase writes its heartbeat; a lock without one is taken over (kanban #803)
  for (const h of heldLocks) store.set('arena.seed.held.' + h.slice(0, 16), JSON.stringify({ at: Date.now() }));
  const L = { getItem: (k) => (store.has(k) ? store.get(k) : null), removeItem: (k) => store.delete(k),
    setItem: (k, v) => { if (failWrite && failWrite(k, String(v))) { const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; throw e; } store.set(k, String(v)); } };
  const proxy = new Proxy(L, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: (t, k) => (store.has(k) ? { enumerable: true, configurable: true, value: store.get(k) } : undefined) });
  L.setItem('arena.seeds', JSON.stringify(Object.values(SEEDS).map((h) => ({ hex: h }))));
  for (const p of pending) L.setItem(p.key, JSON.stringify(p.rec));
  const log = [];
  const received = new Set();
  const wallets = new Map();
  for (const [name, h] of Object.entries(SEEDS)) {
    const w = { name, msat: BigInt(balances[name] ?? 0), entries: name === 'none' ? 0 : 3 };
    w.balanceMsat = async () => String(w.msat);
    w.sendAllEcash = async () => { log.push(`send ${name} ${w.msat}`); if (w.msat === 0n) return JSON.stringify({ ecash: '' }); const msat = w.msat; w.msat = 0n; return JSON.stringify({ ecash: `ecash:${name}:${msat}`, msat: String(msat) }); };
    // ITS OWN NOTES TAKEN BACK (kanban #1149: a browser that cannot keep them after the send)
    w.receiveEcash = async (ecash) => { if (received.has(ecash)) return JSON.stringify({ state: 'Rejected' }); received.add(ecash); w.msat += BigInt(ecash.split(':')[2]); log.push(`receive back ${ecash}`); return JSON.stringify({ state: 'Success', msat: ecash.split(':')[2] }); };
    wallets.set(h, w);
  }
  // EACH PHRASE'S BLWP-ERA WALLET: its own e-cash, its own store entries (none unless `blwp` names a balance)
  const ancestors = new Map();
  for (const [name, h] of Object.entries(SEEDS)) {
    const w = { name: name + ' (BLWP)', msat: BigInt(blwp[name] ?? 0), entries: name in blwp ? 2 : 0 };
    w.balanceMsat = async () => String(w.msat);
    w.sendAllEcash = async () => { log.push(`send ${w.name} ${w.msat}`); if (w.msat === 0n) return JSON.stringify({ ecash: '' }); const msat = w.msat; w.msat = 0n; return JSON.stringify({ ecash: `ecash:${name}-blwp:${msat}`, msat: String(msat) }); };
    ancestors.set(h, w);
  }
  const main = { msat: 0n };
  main.receiveEcash = async (ecash) => {
    const state = receive(ecash, received);
    log.push(`receive ${ecash} ${state}`);
    if (state === 'Success') { if (received.has(ecash)) throw new Error('received twice'); received.add(ecash); main.msat += BigInt(ecash.split(':')[2]); }
    if (state === 'throw') throw new Error('the federation did not answer');
    return JSON.stringify({ state, msat: ecash.split(':')[2] });   // the face value, as the 2.0 lock client's receive says it
  };
  const opened = [];
  const ARENACLIENT = { ...TRANSFER, tabIdentity,
    toHex: (b) => (typeof b === 'string' ? b : Buffer.from(b).toString('hex')),
    fromHex: (h) => h,
    phraseWalletEntries: (_L, h, _f, { ancestor = false } = {}) => { const w = (ancestor ? ancestors : wallets).get(h); return w ? w.entries : 0; },
    openPlayerWallet: async ({ seed, ancestor }) => { const w = (ancestor ? ancestors : wallets).get(seed); opened.push(w.name); return w; },
  };
  const window = { ARENA_MOVE_ASKED: tapped, ARENA_LOCK_WASM: async () => ({ default: async () => {}, LockClient: {} }) };   // kanban #6937: the player tapped the move
  // THE OTHER TAB THAT PLAYS WITH A HELD PHRASE (#615), as the page's channel answers for it: `handover` 'answers' sends all and keeps it for the asker
  const asked = [];
  window.ARENA_ASK_HANDOVER = async (phrase16, fed, to16) => {
    asked.push([phrase16, fed, to16]);
    if (handover !== 'answers') return { ok: false, why: 'that tab did not answer in 20 s' };
    const w = [...wallets.entries()].find(([h]) => h.slice(0, 16) === phrase16)[1];
    const sent = JSON.parse(await w.sendAllEcash());
    L.setItem(`arena.ecash.pending.${fed.slice(0, 16)}.1.${phrase16.slice(0, 8)}`, JSON.stringify({ ecash: sent.ecash, msat: sent.msat, from: 'tab', fed, to: to16, at: Date.now() }));
    return { ok: true, msat: sent.msat };
  };
  const locked = [];
  const navigator = { locks: { request: async (name, _o, fn) => { locked.push(name); return fn(heldLocks.some((h) => name === 'arena.phrase.' + h.slice(0, 16)) ? null : { name }); } } };
  const sessionStorage = { getItem: (k) => (k === 'arena.player.seed' ? tab : null) };
  const combineWallets = pageFunction(new URL('../../../src/arena-ui/index.html', import.meta.url), ['vault', 'sessionStorage', 'ARENACLIENT', 'window', 'navigator', 'paintMoney', 'console'],
    SRC, 'return combineWallets;')(() => proxy, sessionStorage, ARENACLIENT, window, navigator, () => {}, { log: (s) => log.push(s) });
  const run = () => combineWallets(main, { federation: 'fed1invite' }, { federationId: FED }, window.ARENA_MOVE_ASKED);
  const runIn = (fed) => window.ARENA_COMBINE_IN(main, fed, 'fed1invite', window.ARENA_MOVE_ASKED);
  const pendingKeys = () => [...store.keys()].filter((k) => k.startsWith('arena.ecash.pending.'));
  return { window, run, runIn, main, wallets, ancestors, log, opened, locked, store, storage: proxy, pendingKeys, asked, state: () => window.ARENA_MERGE_STATE,
    total: () => main.msat + [...wallets.values(), ...ancestors.values()].reduce((t, w) => t + w.msat, 0n) };
}

test('every other wallet with e-cash is swept once into this tab\'s; the current phrase is never swept; nothing is lost or counted twice', async () => {
  const b = browser({ balances: { cur: 0, rich: 300000, poor: 0, none: 0, held: 0 } });
  const before = b.total();
  await b.run();
  assert.equal(b.main.msat, 300000n, 'the rich wallet\'s e-cash is in this tab\'s');
  assert.equal(b.wallets.get(SEEDS.rich).msat, 0n);
  assert.equal(b.total(), before, 'nothing created or lost');
  assert.deepEqual(b.log.filter((l) => l.startsWith('send ')), ['send rich 300000'], 'rich sends once; an empty wallet sends nothing');
  assert.ok(!b.opened.includes('cur'), 'the current phrase is not opened');
  assert.ok(!b.opened.includes('none'), 'a phrase with no wallet entries here is not opened');
  assert.deepEqual(b.pendingKeys(), [], 'the kept copy dropped once received');
  assert.equal(b.log.filter((l) => l.startsWith('receive ')).length, 1);
});

test('an empty wallet is noted and not opened again until its store changes', async () => {
  const b = browser({ balances: { poor: 0 } });
  await b.run();
  assert.ok(b.opened.includes('poor'));
  assert.equal(b.store.get('arena.wallet.empty.' + SEEDS.poor.slice(0, 16)), '3', 'noted with its entry count');
  b.opened.length = 0;
  await b.run();
  assert.ok(!b.opened.includes('poor'), 'not opened again while its store is the same');
  b.wallets.get(SEEDS.poor).entries = 4;
  b.wallets.get(SEEDS.poor).msat = 5000n;
  await b.run();
  assert.ok(b.opened.includes('poor'), 'its store changed: opened again');
  assert.equal(b.main.msat, 5000n);
});

test('the e-cash is kept before it is received: a receive that fails leaves the copy, the next page receives it first, once', async () => {
  let fail = true;
  const b = browser({ balances: { rich: 120000 }, receive: () => (fail ? 'throw' : 'Success') });
  await b.run();
  assert.equal(b.main.msat, 0n, 'not received');
  assert.equal(b.wallets.get(SEEDS.rich).msat, 0n, 'sent');
  const kept = b.pendingKeys();
  assert.equal(kept.length, 1, 'the sent e-cash is kept in the browser - not stranded');
  assert.match(JSON.parse(b.store.get(kept[0])).ecash, /^ecash:rich:120000$/);
  fail = false;
  await b.run();
  assert.equal(b.main.msat, 120000n, 'received from the kept copy');
  assert.deepEqual(b.pendingKeys(), []);
  assert.equal(b.log.filter((l) => l.startsWith('send rich')).length, 1, 'sent once in all');
});

test('a kept copy is dropped on Success and AlreadyReceived - kept as refused on Rejected (kanban #1149), kept as it is on any other state', async () => {
  for (const [state, dropped] of [['Success', true], ['AlreadyReceived', true], ['Rejected', false], ['Pending', false], ['Created', false]]) {
    const b = browser({ balances: {}, receive: () => state, pending: [{ key: 'arena.ecash.pending.1.abcd', rec: { ecash: 'ecash:old:7000', msat: '7000', from: 'abcd' } }] });
    await b.run();
    assert.equal(b.pendingKeys().length === 0, dropped, state);
    if (state === 'Rejected') assert.equal(JSON.parse(b.store.get('arena.ecash.pending.1.abcd')).state, 'refused', 'the evidence stays');
  }
  const bad = browser({ balances: {}, pending: [{ key: 'arena.ecash.pending.2.x', rec: { msat: '1' } }] });
  await bad.run();
  assert.ok(!bad.log.some((l) => l.startsWith('receive ')), 'a kept record with no e-cash is received nothing from');
});

test('a second call while one runs is the same run - nothing swept twice; a phrase another tab holds is skipped', async () => {
  const b = browser({ balances: { rich: 50000 } });
  const [x, y] = [b.run(), b.run()];
  assert.equal(x, y, 'the same promise');
  await x;
  assert.equal(b.log.filter((l) => l.startsWith('send rich')).length, 1);
  assert.equal(b.main.msat, 50000n);
  const held = browser({ balances: { held: 80000, rich: 1000 }, heldLocks: [SEEDS.held] });
  await held.run();
  assert.equal(held.wallets.get(SEEDS.held).msat, 80000n, 'another tab holds that phrase: left where it is');
  assert.ok(!held.opened.includes('held'));
  assert.equal(held.main.msat, 1000n);
});

test('every phrase\'s BLWP-era wallet is swept once into this tab\'s Arena wallet - this tab\'s own phrase\'s too, without its lock ((a))', async () => {
  const b = browser({ balances: { rich: 1000 }, blwp: { cur: 250000, rich: 40000, poor: 0, held: 9000 }, heldLocks: [SEEDS.held] });
  const before = b.total();
  await b.run();
  console.log('  FACTS:', JSON.stringify({ main: String(b.main.msat), sends: b.log.filter((l) => l.startsWith('send ')), locks: b.locked.length }));
  assert.equal(b.main.msat, 250000n + 40000n + 1000n, 'the BLWP-era e-cash and the other phrase\'s Arena e-cash are in this tab\'s wallet');
  assert.equal(b.ancestors.get(SEEDS.cur).msat, 0n, 'this tab\'s own phrase\'s BLWP wallet was not swept');
  assert.equal(b.ancestors.get(SEEDS.held).msat, 9000n, 'a phrase another tab holds: its BLWP wallet left where it is');
  assert.equal(b.total(), before, 'nothing created or lost');
  assert.ok(!b.opened.includes('cur'), 'the current phrase\'s Arena wallet is this tab\'s own, never swept');
  assert.ok(!b.locked.includes('arena.phrase.' + SEEDS.cur.slice(0, 16)), 'this tab took a lock on its own phrase');
  assert.equal(b.store.get('arena.wallet.empty.blwp.' + SEEDS.poor.slice(0, 16)), '2', 'an empty BLWP wallet is noted, apart from its Arena one');
  assert.deepEqual(b.pendingKeys(), [], 'every kept copy received');
  // a second page sweeps nothing again: no e-cash leaves any wallet twice, nothing is counted twice
  const paying = () => b.log.filter((l) => l.startsWith('send ') && !/ 0$/.test(l)).length;
  const paid = paying();
  await b.run();
  assert.equal(paying(), paid, 'a wallet sent e-cash a second time');
  assert.equal(b.main.msat, 291000n, 'nothing counted twice');
});

// 2026-10-20 18:5xZ ("Go and find the 200"; "The wallet must be automatically be merged and be shown"): every federation is merged, not
// only the lobby round's - and a kept e-cash copy is only ever offered to its own federation's wallet
test('another federation is merged on its own; e-cash kept for one federation is never offered to another', async () => {
  const OTHER = 'ab'.repeat(32);
  const b = browser({ balances: { rich: 200000 }, pending: [{ key: 'arena.ecash.pending.' + FED.slice(0, 16) + '.1.x', rec: { ecash: 'ecash:keptfed:9000', msat: '9000', from: 'x', fed: FED } }] });
  await b.runIn(OTHER);
  assert.equal(b.main.msat, 200000n, 'the other phrase\'s 200 sat merged in that federation');
  assert.ok(!b.log.some((l) => l.includes('ecash:keptfed')), 'the copy kept for ' + FED.slice(0, 8) + ' is not offered here');
  assert.equal(b.pendingKeys().filter((k) => k.includes(FED.slice(0, 16))).length, 1, 'and stays for its own federation');
  const kept = b.pendingKeys().find((k) => k.includes(OTHER.slice(0, 16)));
  assert.equal(kept, undefined, 'the merged copy was received and dropped');
  await b.run();
  assert.ok(b.log.some((l) => l.includes('receive ecash:keptfed:9000 Success')), 'its own federation receives it');
});

test('a phrase another tab plays with: that tab is asked to hand its money over, and it lands here; a tab that does not answer is named (#615)', async () => {
  const b = browser({ balances: { held: 3285000 }, heldLocks: [SEEDS.held], handover: 'answers' });
  const before = b.total();
  await b.runIn(FED);
  assert.deepEqual(b.asked, [[SEEDS.held.slice(0, 16), FED, SEEDS.cur.slice(0, 16)]]);
  assert.ok(!b.opened.includes('held'), 'never opened here while another tab holds it');
  assert.equal(b.main.msat, 3285000n, 'the other tab\'s money is in this tab\'s wallet');
  assert.equal(b.total(), before, 'nothing created or lost');
  assert.deepEqual(b.pendingKeys(), []);
  assert.equal(b.state()[FED.slice(0, 16)].state, 'merged');

  const quiet = browser({ balances: { held: 3285000 }, heldLocks: [SEEDS.held] });
  await quiet.runIn(FED);
  assert.equal(quiet.main.msat, 0n);
  const m = quiet.state()[FED.slice(0, 16)];
  assert.equal(m.state, 'stuck');
  assert.match(m.why, /open in another tab of this browser \(that tab did not answer in 20 s\) - close that tab/);
});

test('money handed over to another tab is not taken by this one - until two minutes passed (the asking tab closed) (#615)', async () => {
  // since kanban #6937 the page writes the sender into every string (index.html: fromKey); one without a sender that names another phrase is that phrase's alone (kanban #8238)
  const rec = (at) => ({ ecash: 'ecash:x:7000', msat: '7000', from: 'tab', fromKey: SEEDS.cur.slice(0, 16), fed: FED, to: 'aa'.repeat(8), at });
  const fresh = browser({ balances: {}, pending: [{ key: `arena.ecash.pending.${FED.slice(0, 16)}.1.x`, rec: rec(Date.now()) }] });
  await fresh.runIn(FED);
  assert.equal(fresh.main.msat, 0n);
  assert.equal(fresh.pendingKeys().length, 1, 'left for the tab it was handed to');
  const stale = browser({ balances: {}, pending: [{ key: `arena.ecash.pending.${FED.slice(0, 16)}.1.x`, rec: rec(Date.now() - 130000) }] });
  await stale.runIn(FED);
  assert.equal(stale.main.msat, 7000n, 'stranded for two minutes: merged here');
});

test('the browser refuses the kept copy after the send (storage full): the notes go back into the wallet they left, never lost (kanban #1149)', async () => {
  const b = browser({ balances: { rich: 300000 }, failWrite: (k, v) => k.startsWith('arena.ecash.pending.') && v.includes('ecash:') });
  const before = b.total();
  await b.run();
  assert.equal(b.total(), before, 'every msat is in a wallet: nothing lost');
  assert.equal(b.wallets.get(SEEDS.rich).msat, 300000n, 'back in the wallet they left');
  assert.ok(b.log.includes('receive back ecash:rich:300000'));
  assert.deepEqual(b.pendingKeys(), [], 'the intent is dropped once the notes are back');
});

test('a browser that cannot write the intent sends nothing (kanban #1149)', async () => {
  const b = browser({ balances: { rich: 300000 }, failWrite: (k) => k.startsWith('arena.ecash.pending.') });
  await b.run();
  assert.equal(b.wallets.get(SEEDS.rich).msat, 300000n);
  assert.ok(!b.log.some((l) => l.startsWith('send rich')), 'the wallet was never asked to send');
});

// KANBAN #1388 (audit 2 #1204 CLIENT-13): a merge's send committed (the intent written, the notes spent into a string in the wallet's log) and the tab
// closed before the string was kept. Next load that wallet reads 0: it was marked empty and never opened again, the intent never resolved - its
// notes counted nowhere. Now the intent is resolved before the balance is read, and the wallet is not marked empty while one stays open.
test('#1388 an intent left by a closed tab on a wallet that now reads 0: resolved from the wallet\'s log and merged; not marked empty while it stays open', async () => {
  const key = `arena.ecash.pending.${FED.slice(0, 16)}.5.${SEEDS.rich.slice(0, 8)}`;
  const intent = { v: 3, state: 'intent', kind: 'merge', msat: '5000', from: 'rich', fromKey: SEEDS.rich.slice(0, 16), fed: FED, atMs: 1 };
  const b = browser({ balances: { rich: 0n }, pending: [{ key, rec: intent }] });
  b.wallets.get(SEEDS.rich).sentEcash = async (k) => JSON.stringify(k === key ? { ecash: 'ecash:rich:5000', msat: '5000' } : {});
  await b.run();
  console.log(`  MEASURED #1388: main ${b.main.msat} msat; records left ${JSON.stringify(b.pendingKeys())}; empty mark ${b.store.has('arena.wallet.empty.' + FED.slice(0, 16) + '.' + SEEDS.rich.slice(0, 16))}`);
  assert.equal(b.main.msat, 5000n, 'the notes of the left intent were not merged');
  assert.deepEqual(b.pendingKeys(), []);
  // a lock client that cannot read its log: the intent stays, and the wallet is not marked empty, so the next pass opens it again
  const c = browser({ balances: { rich: 0n }, pending: [{ key, rec: intent }] });
  await c.run();
  assert.deepEqual(c.pendingKeys(), [key], 'the open intent was dropped');
  assert.equal(c.store.has('arena.wallet.empty.' + FED.slice(0, 16) + '.' + SEEDS.rich.slice(0, 16)), false, 'marked empty while its intent is open');
  c.opened.length = 0;
  await c.run();
  assert.ok(c.opened.includes('rich'), 'the wallet with an open intent was not opened again');
});

// KANBAN #6937: nothing moves between two wallets of this browser without the player's tap
const F16 = FED.slice(0, 16), RICH = SEEDS.rich.slice(0, 16), CUR = SEEDS.cur.slice(0, 16);
test('#6937 no tap: another kept wallet and another tab keep their sats, no tab is asked, and what waits is noted for the page to say', async () => {
  const b = browser({ balances: { rich: 300000, held: 80000 }, heldLocks: [SEEDS.held], handover: 'answers', tapped: false }), before = b.total();
  await b.runIn(FED); await b.runIn(FED);
  assert.equal(b.main.msat, 0n); assert.equal(b.wallets.get(SEEDS.rich).msat, 300000n); assert.equal(b.wallets.get(SEEDS.held).msat, 80000n); assert.equal(b.total(), before);
  assert.deepEqual(b.asked, []); assert.ok(!b.log.some((l) => /^send /.test(l))); assert.deepEqual(b.pendingKeys(), []);
  assert.equal(b.store.get(`arena.wallet.known.${F16}.${RICH}`), '300000'); assert.equal(b.opened.filter((x) => x === 'rich').length, 1, 'read once');
  assert.equal(b.state()[F16].state, 'waits for your tap');
});
test('#6937 the tap moves them, also when a run that only reads is still on', async () => {
  const b = browser({ balances: { rich: 300000 }, tapped: false }), before = b.total(), first = b.runIn(FED);
  b.window.ARENA_MOVE_ASKED = true; const second = b.runIn(FED); b.window.ARENA_MOVE_ASKED = false;
  await first; await second; assert.equal(b.main.msat, 300000n); assert.equal(b.total(), before); assert.equal(b.state()[F16].state, 'merged');
});
test('#6937 a kept string goes to the wallet it was made for, or back to its sender; any other waits', async () => {
  const kept = (n, o) => ({ key: `arena.ecash.pending.${F16}.${n}.x`, rec: { ecash: `ecash:s${n}:1000`, msat: '1000', from: 'x', fed: FED, ...o } }), old = Date.now() - 130000;
  const run = async (o) => { const b = browser({ balances: {}, tapped: false, pending: [kept(1, o)] }); await b.runIn(FED); return [Number(b.main.msat), b.pendingKeys().length]; };
  assert.deepEqual(await run({ to: CUR, fromKey: RICH, at: Date.now() }), [1000, 0], 'made for this wallet');
  assert.deepEqual(await run({ fromKey: CUR }), [1000, 0], 'sent by this wallet, on its way at a page swap');
  assert.deepEqual(await run({ fromKey: CUR, to: RICH, at: old }), [1000, 0], 'not taken in time: back to its sender');
  assert.deepEqual(await run({ fromKey: CUR, to: RICH, at: Date.now() }), [0, 1]);
  assert.deepEqual(await run({ fromKey: RICH }), [0, 1], 'another wallet sent it');
  assert.deepEqual(await run({ fromKey: RICH, to: SEEDS.poor.slice(0, 16), at: old }), [0, 1]);
  assert.deepEqual(await run({}), [0, 1], 'it names nobody');
});
test('#6937 by themselves come this phrase\'s own older wallet and a kept pocket of the same player', async () => {
  const b = browser({ balances: { rich: 5000, poor: 7000 }, blwp: { cur: 3000 }, tapped: false });
  b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.cur, from: 'pocket' }, { hex: SEEDS.rich, from: 'pocket' }, { hex: SEEDS.poor, from: 'pocket' }]));
  b.window.ARENA_POCKET = { owns: (h) => String(h).slice(0, 16) === RICH };
  await b.runIn(FED); assert.equal(b.main.msat, 8000n); assert.equal(b.wallets.get(SEEDS.poor).msat, 7000n, 'another player\'s pocket');
});

test('#8238 a kept pocket of another player is never opened and nothing leaves it, not by the tap either; the same for one that names nobody (kanban #8379)', async () => {
  const A = '0a'.repeat(32), B = '0b'.repeat(32), pocket = (hex, player) => ({ hex, from: 'pocket', ...(player ? { player } : {}) });
  const browserOf = (owns) => {
    const b = browser({ balances: { rich: 5000, poor: 7000 }, blwp: { cur: 3000, rich: 2000 } });
    b.store.set('arena.seeds', JSON.stringify([pocket(SEEDS.cur, A), pocket(SEEDS.rich, B), pocket(SEEDS.poor)]));
    if (owns) b.window.ARENA_POCKET = { owns: (h) => owns.includes(String(h).slice(0, 16)) };
    return b;
  };
  const b = browserOf([CUR]), known = `arena.wallet.known.${F16}.${RICH}`; b.store.set(known, '5000');
  await b.runIn(FED); await b.run();
  assert.equal(b.main.msat, 3000n, 'the tab\'s own older wallet alone');
  assert.deepEqual(b.opened.filter((x) => /^(rich|poor)/.test(x)), []); assert.equal(b.wallets.get(SEEDS.poor).msat, 7000n); assert.deepEqual([b.wallets.get(SEEDS.rich).msat, b.ancestors.get(SEEDS.rich).msat], [5000n, 2000n]);
  assert.equal(b.store.get(known), '5000', 'the noted balance stays kept');
  // no pocket module at all: an entry that names a player is another's, the tap leaves it
  const c = browserOf(null); c.store.set('arena.seeds', JSON.stringify([pocket(SEEDS.rich, B), { hex: SEEDS.poor }]));
  await c.runIn(FED); assert.equal(c.main.msat, 10000n); assert.deepEqual(c.opened.filter((x) => x.startsWith('rich')), []);
  // the same player, this tab's own entry without its note yet: left, and moved once the note is there
  const d = browserOf([]); d.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.cur, from: 'pocket' }, pocket(SEEDS.rich, A)]));
  await d.runIn(FED); assert.equal(d.wallets.get(SEEDS.rich).msat, 5000n); assert.deepEqual(d.opened.filter((x) => x.startsWith('rich')), []);
  d.window.ARENA_POCKET.owns = () => true; await d.runIn(FED); assert.equal(d.wallets.get(SEEDS.rich).msat, 0n);
});

test('#8238 a kept string another player\'s pocket sent is not received by the tap; one made for this wallet is', async () => {
  const run = async (o, player, owns) => {
    const b = browser({ balances: {}, pending: [{ key: `arena.ecash.pending.${F16}.1.x`, rec: { ecash: 'ecash:s1:1000', msat: '1000', from: 'x', fed: FED, fromKey: RICH, at: 1, ...o } }] });
    b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.rich, from: 'pocket', ...(player ? { player } : {}) }]));
    if (owns) b.window.ARENA_POCKET = { owns: (h) => String(h).slice(0, 16) === RICH };
    await b.runIn(FED); return [Number(b.main.msat), b.pendingKeys().length, b.state()[F16]?.state === 'waits for your tap'];
  };
  const B = '0b'.repeat(32);
  assert.deepEqual(await run({}, B), [0, 1, false], 'another player\'s pocket sent it: kept, and not said to wait for this player\'s tap');
  assert.deepEqual(await run({ to: CUR }, B), [1000, 0, false], 'made for this wallet');
  assert.deepEqual(await run({}, null), [0, 1, false], 'a pocket that names nobody sent it: kept (kanban #8379)');
  assert.deepEqual(await run({}, B, true), [1000, 0, false], 'this player\'s own pocket');
});

test('#8238 without the pocket module the player\'s own named pocket is still his: summed, offered, moved by the tap and only by it; another player\'s is not', async () => {
  const { schnorr } = await import('@noble/curves/secp256k1.js'), curve = { pointX: (k) => schnorr.getPublicKey(k) };
  const me = toHex(curve.pointX(identitySecretFor(fromHex(SEEDS.cur)))), B = '0b'.repeat(32);
  const b = browser({ balances: { rich: 5000, poor: 7000 }, tapped: false });
  b.window.ARENA_CURVE = curve;
  b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.rich, from: 'pocket', player: me }, { hex: SEEDS.poor, from: 'pocket', player: B }]));
  await b.runIn(FED);
  assert.deepEqual([b.window.ARENA_OTHERS_POCKET(SEEDS.rich), b.window.ARENA_OTHERS_POCKET(SEEDS.poor)], [false, true], 'the sum counts his own, not the other\'s');
  assert.equal(b.main.msat, 0n, 'nothing moves without the tap'); assert.equal(b.wallets.get(SEEDS.rich).msat, 5000n);
  assert.equal(b.state()[F16].state, 'waits for your tap');
  b.window.ARENA_MOVE_ASKED = true; await b.runIn(FED);
  assert.equal(b.main.msat, 5000n); assert.equal(b.wallets.get(SEEDS.rich).msat, 0n);
  assert.equal(b.wallets.get(SEEDS.poor).msat, 7000n); assert.deepEqual(b.opened.filter((x) => x.startsWith('poor')), []);
});

// the sum's loop and the wallet window's list "on its way", each lifted out of the page by its text and run as they are
const slice = (from, to) => { const at = PAGE.indexOf(from), end = PAGE.indexOf(to, at); assert.ok(at > 0 && end > at, 'index.html has no ' + from); return PAGE.slice(at, end); };
const SUM = slice('            let keptHex = new Set([curHex]);', '            for (const [f, m] of by) {');
const ONWAY = slice('      const onWay = [];\n', '      const states = window.ARENA_MERGE_STATE || {};');
const tabStore = { getItem: (k) => (k === 'arena.player.seed' ? SEEDS.cur : null) };
const sumOf = (b) => new Function('L2', 'curHex', 'ARENACLIENT', 'window', 'parts', 'readMsat', 'issuingBy', 'liveElsewhere', 'let movable = 0n;\n' + SUM + '\nreturn { by: [...by.values()], waiting: [...waitBy.values()], waitFrom: [...waitFrom], movable };')(b.storage, SEEDS.cur.slice(0, 16), TRANSFER, b.window, [], new Map(), new Map(), () => false);
const onWayOf = (b) => new Function('L', 'ARENACLIENT', 'window', 'sessionStorage', 'cur', ONWAY + '\nreturn onWay;')(b.storage, TRANSFER, b.window, tabStore, SEEDS.cur);
// every way money is moved: the merge by itself, the one-tap move, the forced move, a stake's top-up
async function everyMove(b) {
  b.window.ARENA_WALLETS = new Map([[FED, b.main]]);
  const o = { extra: { [FED]: 'fed1invite' } };
  await b.runIn(FED);
  await b.window.ARENA_MOVE_IN([FED], 60000, o);
  await b.window.ARENA_MOVE_IN([FED], 60000, { ...o, force: true });
  await b.window.ARENA_MERGE_NOW([FED], 60000, { ...o, force: true });
}
const PA = '0a'.repeat(32), PB = '0b'.repeat(32), WKEY = `arena.ecash.pending.${F16}.1.welcome`;
const forPocket = (to, at) => ({ state: 'kept', ecash: 'ecash:w:3000000', msat: '3000000', fed: FED, to, fromKey: '', at });

test('#8238 a string made for another player\'s kept pocket, with no sender: not summed, not offered, not on its way, not moved by the tap, by the forced move or by a stake\'s top-up, also after two minutes; it is still there afterwards', async () => {
  for (const [age, module] of [[200000, true], [200000, false], [1000, true]]) {
    const rec = forPocket(RICH, Date.now() - age), what = `age ${age} ms, pocket module ${module}`;
    const b = browser({ balances: {}, tapped: false, pending: [{ key: WKEY, rec }] });
    b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.cur, from: 'pocket', player: PA }, { hex: SEEDS.rich, from: 'pocket', player: PB }]));
    if (module) b.window.ARENA_POCKET = { owns: (h) => String(h).slice(0, 16) === CUR };
    const seeds = b.store.get('arena.seeds');
    await b.runIn(FED);
    assert.deepEqual(sumOf(b), { by: [], waiting: [], waitFrom: [], movable: 0n }, 'summed or offered: ' + what);
    assert.deepEqual(onWayOf(b), [], 'on its way: ' + what);
    await everyMove(b);
    assert.ok(!b.log.some((l) => l.startsWith('receive ')), 'received: ' + what);
    assert.equal(b.main.msat, 0n, what);
    assert.equal(b.store.get(WKEY), JSON.stringify(rec), 'the record was changed: ' + what);
    assert.equal(b.store.get('arena.seeds'), seeds, 'the pocket\'s entry was changed: ' + what);
  }
});

test('#8238 its own player signs in again: the same string comes into his pocket by itself', async () => {
  const b = browser({ balances: {}, tapped: false, pending: [{ key: WKEY, rec: forPocket(CUR, Date.now() - 200000) }] });
  b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.cur, from: 'pocket', player: PB }]));
  b.window.ARENA_POCKET = { owns: (h) => String(h).slice(0, 16) === CUR };
  assert.deepEqual(onWayOf(b), [{ federation: FED, sats: 3000 }]);
  await b.runIn(FED);
  assert.equal(b.main.msat, 3000000n);
  assert.deepEqual(b.pendingKeys(), []);
});

test('#8238 a pocket that names nobody, left by a log out or by a closed tab (kanban #8379): its wallet and a string made for it are not summed, offered or moved, tap or not, with and without the pocket module', async () => {
  const POOR = SEEDS.poor.slice(0, 16);
  for (const module of [true, false]) {
    const what = `pocket module ${module}`, rec = forPocket(RICH, Date.now() - 200000);
    const b = browser({ balances: { rich: 5000, poor: 7000 }, tapped: false, pending: [{ key: WKEY, rec }] });
    b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.rich, from: 'pocket', out: 1 }, { hex: SEEDS.poor, from: 'pocket' }]));
    b.store.set(`arena.wallet.known.${F16}.${RICH}`, '5000');
    if (module) b.window.ARENA_POCKET = { owns: () => false };
    const seeds = b.store.get('arena.seeds');
    await b.runIn(FED);
    assert.equal(b.main.msat, 0n, what);
    assert.equal(b.store.get(`arena.wallet.known.${F16}.${POOR}`), undefined, 'the one without `out` is not opened either: ' + what);
    assert.deepEqual(sumOf(b), { by: [], waiting: [], waitFrom: [], movable: 0n }, what);
    assert.deepEqual(onWayOf(b), [], 'on its way: ' + what);
    await everyMove(b);
    assert.deepEqual([b.main.msat, b.wallets.get(SEEDS.rich).msat, b.wallets.get(SEEDS.poor).msat], [0n, 5000n, 7000n], what);
    assert.deepEqual(b.opened.filter((x) => /^(rich|poor)/.test(x)), [], what);
    assert.ok(!b.log.some((l) => l.includes('ecash:w:')), 'the string was received: ' + what);
    assert.equal(b.store.get(WKEY), JSON.stringify(rec), what);
    assert.equal(b.store.get('arena.seeds'), seeds, what);
  }
  // this tab's own pocket is never another's, also with `out` and no mark
  const own = browser({ balances: {} });
  own.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.cur, from: 'pocket', out: 1 }, { hex: SEEDS.rich, from: 'pocket', out: 1 }]));
  own.window.ARENA_POCKET = { owns: (h) => String(h).slice(0, 16) === RICH };
  await own.runIn(FED);
  assert.deepEqual([own.window.ARENA_OTHERS_POCKET(SEEDS.cur), own.window.ARENA_OTHERS_POCKET(SEEDS.rich)], [false, false]);
});

test('#8238 every reader of kept strings in the page asks the one function', () => {
  // the lines that read a kept string without asking on the same line, each named by a piece of its own text
  const without = [
    ['const unfinished = keptKeys.some((k) =>', 'the exchange of this tab\'s own wallet'],
    ['the earlier exchanges were finished in this pass', 'the exchange of this tab\'s own wallet'],
    ["k.endsWith('.welcome')", 'the welcome of this seed only'],
    ['let rec = ARENACLIENT.readEcashTransfer(L, k);', 'the merge\'s pass: it asks below, after this wallet\'s own intents are resolved (checked here)'],
    ["r.state === 'intent' && r.fromKey === fk", 'intents of the named sender'],
    ['const left = ARENACLIENT.readEcashTransfer(L, k);', 'intents of the named sender'],
    ["wallet = k.startsWith('arena.wallet.known.'); let rec = null", 'the same record as the sum\'s line above, which asked'],
  ];
  const lines = PAGE.split('\n').filter((l) => l.includes('readEcashTransfer('));
  const silent = lines.filter((l) => !/othersString\(|ARENA_OTHERS_STRING/.test(l) && !without.some(([piece]) => l.includes(piece)));
  assert.deepEqual(silent.map((l) => l.trim().slice(0, 120)), []);
  assert.ok(SRC.includes('if (othersString(rec, cur)) continue;'), 'the merge\'s pass does not ask');
});

// kanban #8238: a kept string is this player's only when the ends it names are his; an end the list does not know is nobody's
test('#8238 a string that names a phrase the list does not hold, as its target or as its sender: not summed, not on its way, not received; it is still there afterwards', async () => {
  const at = Date.now() - 200000;
  for (const [named, rec] of [['to', forPocket(RICH, at)], ['fromKey', { ...forPocket('', at), fromKey: RICH }]]) for (const module of [true, false]) {
    const what = `named as ${named}, pocket module ${module}`;
    const b = browser({ balances: {}, pending: [{ key: WKEY, rec }] });
    b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.cur, from: 'pocket', player: PA }]));
    if (module) b.window.ARENA_POCKET = { owns: (h) => String(h).slice(0, 16) === CUR };
    await b.runIn(FED);
    assert.deepEqual(sumOf(b), { by: [], waiting: [], waitFrom: [], movable: 0n }, 'summed or offered: ' + what);
    assert.deepEqual(onWayOf(b), [], 'on its way: ' + what);
    await everyMove(b);
    assert.ok(!b.log.some((l) => l.startsWith('receive ')), 'received: ' + what);
    assert.equal(b.main.msat, 0n, what);
    assert.equal(b.store.get(WKEY), JSON.stringify(rec), 'the record was changed: ' + what);
  }
});

// this tab holds the player's pocket CUR, POOR is his older one, RICH is another player's
const twoPlayers = (rec) => {
  const POOR = SEEDS.poor.slice(0, 16), b = browser({ balances: {}, pending: [{ key: WKEY, rec }] });
  b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.cur, from: 'pocket', player: PA }, { hex: SEEDS.poor, from: 'pocket', player: PA }, { hex: SEEDS.rich, from: 'pocket', player: PB }]));
  b.window.ARENA_POCKET = { owns: (h) => [CUR, POOR].includes(String(h).slice(0, 16)) };
  return b;
};

test('#8238 what this player\'s older pocket sent to another player\'s comes home by the tap after two minutes, not before', async () => {
  const run = async (age) => {
    const b = twoPlayers({ ...forPocket(RICH, Date.now() - age), fromKey: SEEDS.poor.slice(0, 16) });
    await b.runIn(FED); return [Number(b.main.msat), b.pendingKeys().length];
  };
  assert.deepEqual(await run(1000), [0, 1], 'still the other wallet\'s to take');
  assert.deepEqual(await run(200000), [3000000, 0], 'not taken in time: back to its sender');
});

test('#8238 what another player\'s pocket sent to this player\'s older pocket is not received or summed by this tab', async () => {
  const b = twoPlayers({ ...forPocket(SEEDS.poor.slice(0, 16), Date.now() - 200000), fromKey: RICH });
  await b.runIn(FED);
  assert.equal(b.main.msat, 0n);
  assert.deepEqual(b.pendingKeys(), [WKEY]);
  assert.deepEqual(sumOf(b), { by: [], waiting: [], waitFrom: [], movable: 0n });
});

test('#8238 the wallet window does not list another player\'s kept pocket; this player\'s older pocket and an imported phrase are listed', () => {
  const b = twoPlayers({ ...forPocket(CUR, 1), state: 'handed' });
  const kept = [...JSON.parse(b.store.get('arena.seeds')), { hex: SEEDS.held, from: 'imported' }];
  b.store.set('arena.seeds', JSON.stringify(kept));
  const WALLETS = slice('      const wallets = kept.filter(', '      const onWay = [];');
  const wallets = new Function('kept', 'cur', 'L', 'known', 'heldElsewhere', 'ARENACLIENT', 'window', WALLETS + '\nreturn wallets;')(kept, SEEDS.cur, b.storage, new Set([FED]), () => false, { phraseWalletEntries: () => 1 }, b.window);
  assert.deepEqual(wallets.map((w) => w.hex), [SEEDS.poor, SEEDS.held]);
});

test('#8238 an old string with no sender that names a phrase the list does not hold stays for that phrase: another tab does not take it after two minutes, the tab of that phrase does', async () => {
  const AWAY = 'aa'.repeat(32), key = `arena.ecash.pending.${F16}.1.x`;
  const rec = { ecash: 'ecash:x:7000', msat: '7000', from: 'tab', fed: FED, to: AWAY.slice(0, 16), at: Date.now() - 200000 };
  const b = browser({ balances: {}, pending: [{ key, rec }] });
  await everyMove(b);
  assert.ok(!b.log.some((l) => l.startsWith('receive ')), 'received');
  assert.equal(b.main.msat, 0n);
  assert.deepEqual(sumOf(b), { by: [], waiting: [], waitFrom: [], movable: 0n });
  assert.deepEqual(onWayOf(b), []);
  assert.equal(b.store.get(key), JSON.stringify(rec), 'the record was changed');
  const there = browser({ balances: {}, pending: [{ key, rec }], tab: AWAY });
  await there.runIn(FED);
  assert.equal(there.main.msat, 7000n, 'the tab of that phrase takes it');
  assert.deepEqual(there.pendingKeys(), []);
});

test('#8238 a string made for another player\'s pocket is not taken after two minutes when its sender is a pocket nobody marked or a kept phrase that is no pocket', async () => {
  const POOR = SEEDS.poor.slice(0, 16), NONE = SEEDS.none.slice(0, 16), AWAY = 'aa'.repeat(8);
  const cases = [
    ['unmarked sender, marked target', [{ hex: SEEDS.cur, from: 'pocket', player: PA }, { hex: SEEDS.poor, from: 'pocket' }, { hex: SEEDS.rich, from: 'pocket', player: PB }], POOR, RICH],
    ['unmarked sender, target left by a log out', [{ hex: SEEDS.cur, from: 'pocket', player: PA }, { hex: SEEDS.poor, from: 'pocket' }, { hex: SEEDS.rich, from: 'pocket', out: true }], POOR, RICH],
    ['kept phrase as sender, target off the list', [{ hex: SEEDS.cur, from: 'pocket', player: PA }, { hex: SEEDS.none }], NONE, AWAY],
  ];
  for (const [what0, list, from, to] of cases) for (const module of [true, false]) {
    const what = `${what0}, pocket module ${module}`, rec = { ...forPocket(to, Date.now() - 200000), fromKey: from };
    const b = browser({ balances: {}, tapped: false, pending: [{ key: WKEY, rec }] });
    b.store.set('arena.seeds', JSON.stringify(list));
    if (module) b.window.ARENA_POCKET = { owns: (h) => String(h).slice(0, 16) === CUR };
    await b.runIn(FED);
    assert.deepEqual(sumOf(b), { by: [], waiting: [], waitFrom: [], movable: 0n }, 'summed or offered: ' + what);
    assert.deepEqual(onWayOf(b), [], 'on its way: ' + what);
    await everyMove(b);
    assert.ok(!b.log.some((l) => l.startsWith('receive ')), 'received: ' + what);
    assert.equal(b.main.msat, 0n, what);
    assert.equal(b.store.get(WKEY), JSON.stringify(rec), 'the record was changed: ' + what);
  }
  const home = browser({ balances: {}, pending: [{ key: WKEY, rec: { ...forPocket(AWAY, Date.now() - 200000), fromKey: NONE } }], tab: SEEDS.none });
  home.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.none }]));
  await home.runIn(FED);
  assert.equal(home.main.msat, 3000000n, 'the sender\'s own tab takes it home');
});

// The merge begins when this tab's wallet opens, which may be before the wallet frame has said who is signed in: until then the player's own older pocket reads as another's
const beforeHello = (over = {}) => {
  const A = '0a'.repeat(32), b = browser({ balances: { rich: 3000000 }, tapped: false, ...over }), frame = { mine: [] };
  b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.rich, from: 'pocket', player: A }, { hex: SEEDS.cur, from: 'pocket', player: A }]));
  b.window.ARENA_POCKET = { owns: (h) => frame.mine.includes(String(h).slice(0, 16)) };
  return { b, frame };
};
const settled = async (f, ms = 5000) => { for (const end = Date.now() + ms; !f() && Date.now() < end;) await new Promise((r) => setTimeout(r, 50)); };
test('an older pocket of the player comes over by itself, once, when the wallet frame says who he is only after the merge ran', async () => {
  const { b, frame } = beforeHello();
  await b.runIn(FED);
  assert.equal(b.main.msat, 0n); assert.deepEqual(b.opened, []);
  frame.mine = [CUR, RICH]; await settled(() => b.main.msat === 3000000n);
  assert.equal(b.main.msat, 3000000n); assert.equal(b.log.filter((l) => l.startsWith('send ')).length, 1); assert.deepEqual(b.pendingKeys(), []);
});
test('the wallet frame says another player, or nothing: the older pocket is not opened and nothing leaves it', async () => {
  for (const mine of [[CUR], []]) {
    const { b, frame } = beforeHello(); await b.runIn(FED); frame.mine = mine; await new Promise((r) => setTimeout(r, 2500));
    assert.equal(b.main.msat, 0n); assert.deepEqual(b.opened, []); assert.equal(b.wallets.get(SEEDS.rich).msat, 3000000n);
  }
});
// the welcome, kept for the pocket it was asked for and not received there: the player logged out first. It has no sender
const welcomeFor = (to, ageMs) => ({ pending: [{ key: `arena.ecash.pending.${F16}.1.welcome`, rec: { v: 3, state: 'kept', ecash: 'ecash:w:3000000', msat: '3000000', fed: FED, to, at: Date.now() - ageMs, from: 'faucet welcome' } }], balances: {} });
test('a string made for the player\'s own older pocket comes by itself, shown as on its way and not as waiting for a tap', async () => {
  const { b, frame } = beforeHello(welcomeFor(RICH, 300000)); frame.mine = [CUR, RICH];
  assert.deepEqual(sumOf(b), { by: [3000000n], waiting: [], waitFrom: [], movable: 0n });
  await b.runIn(FED); assert.equal(b.main.msat, 3000000n); assert.deepEqual(b.pendingKeys(), []); assert.equal(b.state()[F16].state, 'merged');
});
test('a string made for another player\'s pocket, for one that names nobody or one a log out marked, does not come by itself', async () => {
  for (const row of [{ player: '0b'.repeat(32) }, {}, { out: 1 }]) {
    const { b, frame } = beforeHello(welcomeFor(RICH, 300000)); b.store.set('arena.seeds', JSON.stringify([{ hex: SEEDS.rich, from: 'pocket', ...row }, { hex: SEEDS.cur, from: 'pocket', player: '0a'.repeat(32) }]));
    frame.mine = [CUR]; await b.runIn(FED); assert.equal(b.main.msat, 0n); assert.equal(b.pendingKeys().length, 1);
  }
});
test('the same string less than two minutes old is left to the tab it was made for, and comes once the two minutes are over', async () => {
  const { b, frame } = beforeHello(welcomeFor(RICH, 118500)); frame.mine = [CUR, RICH]; await b.runIn(FED); assert.equal(b.main.msat, 0n);
  await settled(() => b.main.msat > 0n); assert.equal(b.main.msat, 3000000n);
});
test('the same string, the wallet frame answering only after the merge ran', async () => {
  for (const age of [300000, 118500]) {
    const { b, frame } = beforeHello(welcomeFor(RICH, age)); await b.runIn(FED); assert.equal(b.main.msat, 0n);
    frame.mine = [CUR, RICH]; await settled(() => b.main.msat > 0n); assert.equal(b.main.msat, 3000000n); assert.deepEqual(b.pendingKeys(), []);
  }
});
test('the device\'s clock set back a month while such a string waits: the merge does not run over and over', async () => {
  const { b, frame } = beforeHello(welcomeFor(RICH, -30 * 86400000)); frame.mine = [CUR, RICH]; let runs = 0;
  const asks = b.window.ARENA_POCKET.owns; b.window.ARENA_POCKET.owns = (h) => { runs += 1; return asks(h); };
  await b.runIn(FED); const first = runs; await new Promise((r) => setTimeout(r, 300)); assert.equal(runs, first); assert.equal(b.pendingKeys().length, 1);
});
