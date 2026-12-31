// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// frame-dues, the wallet's opening: restore mark, invoices, client glue, traps, refused stakes. The set-up and the stand-ins are in frame-dues-fixture.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as PL from '../src/page-lock.js';
import { pageCurve } from '../src/page-curve.js';
import { encodeRoundContract, roundId } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import {
  MIN, DAY, NODES, LOGIN, OTHER, SEED, START, STAKE, PAYOUT, wait, storageOf, realNow, minutes, dir, WK, idb, scene, idOf, take, reopened, opens,
  withStore, full, withGlue, TRAP, STOPPED, AGAIN, breaking, opened, refusedRound, pair,
} from './frame-dues-fixture.js';

test('#6019 made just now: opened as new, paid at once; a reload with the same hand-over opens the kept wallet again, nothing is read back', withStore(async () => {
  const s = scene(), made = Date.now(), a = await opens(() => s.open(SEED, { made })); globalThis.indexedDB = idb; assert.deepEqual([a.read, a.joined], [0, 1]); assert.equal((await s.fund(a.out)).ok, true);
  const b = await opens(() => s.open(SEED, { made })); assert.equal(b.read, 0); shift += 10 * MIN; assert.equal((await opens(() => s.open(SEED, { made }))).read, 0, 'later too: this copy is whole');
}));
for (const [why, made, before] of [['no mark', () => undefined], ['two minutes old', () => Date.now() - 121_000], ['from a clock ahead', () => Date.now() + 60_000], ['not a number', () => 'now'], ['opened here before, its store gone', () => Date.now(), (s) => s.local.setItem(`arena.frame.opened.${SEED.slice(0, 16)}`, '1')]])
  test(`#6019 in doubt (${why}): read back in full`, withStore(async () => { const s = scene(); globalThis.indexedDB = idb; if (before) before(s); assert.equal((await opens(() => s.open(SEED, { made: made() }))).read, 1); }));
test('#6019 made just now, the open still under way while the lobby asks for the balance: never said to be restoring, and nothing is read then or at the next open', withStore(async () => {
  const s = scene(), made = Date.now(); let go; globalThis.FED_JOINING = new Promise((ok) => { go = ok; }); const got = await opens(async () => { const t = await s.open(SEED, { made }), b = t.ask('balance'); shift += 130_000; const f = s.fund(t); await wait(50); go(); assert.equal((await b).ok, true); const r = await f; assert.equal(r.restoring, undefined, r.why); return t; });
  globalThis.FED_JOINING = null; assert.equal(got.read, 0); assert.equal((await opens(() => s.open(SEED, { made }))).read, 0);
}));
test('#6019 the lock client loads for longer than the mark counts: read back in full', withStore(async () => {
  const s = scene(); globalThis.indexedDB = idb; const made = Date.now() - 119_800, got = await opens(async () => { const t = await s.open(SEED, { made, after: 240 }); await wait(200); return t; }); assert.equal(got.read, 1);
}));
test('#6019 a wallet opened as new whose payout was taken elsewhere: read back once by itself, after its rounds are done, never under an open stake', withStore(async () => {
  const s = scene(), made = Date.now(); const a = await s.open(SEED, { made }), { mine } = await s.stake(a), n = globalThis.FED_RECOVERED; s.settle(mine, false);
  // a round he never entered, of which nobody knows anything, holds nothing up for its 60 days
  const { DUE_PREFIX } = await import('../src/frame-dues.js'), never = { ...s.contract, entryCloseMs: s.contract.entryCloseMs - 1000n }; s.local.setItem(`${DUE_PREFIX}${idOf(SEED).slice(0, 16)}.${toHex(roundId(never))}.0`, JSON.stringify({ contract: toHex(encodeRoundContract(never)), order: 0, nothing: 'none', lookedMs: Date.now() })); s.at(10 * MIN); await a.pass(); assert.equal(globalThis.FED_RECOVERED, n, 'not while its round is still kept');
  s.at(12 * MIN); await a.pass(); await a.pass(); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n + 1); s.at(40 * MIN); await a.pass(); await wait(200); assert.equal(globalThis.FED_RECOVERED, n + 1, 'once');
}));
test('#6019 the login page marks the first hand-over after a creation, and nothing else', async () => {
  const src = readFileSync(new URL('../src/verify-page.js', import.meta.url), 'utf8'), a = src.indexOf('  let newWalletMs = 0'), take = src.slice(a, src.indexOf('\n', src.indexOf('const takeNewWallet', a)));
  const run = new Function('hex', `${take}; return { made: (at) => { newWalletMs = at; seedMade = 'w'; }, take: () => takeNewWallet('w') };`)(String); assert.deepEqual(run.take(), {}); run.made(Date.now()); assert.ok(Math.abs(run.take().made - Date.now()) < 1000); assert.deepEqual(run.take(), {}, 'a second node gets none');
  run.made(Date.now() - 16 * MIN); assert.deepEqual(run.take(), {}); run.made(Date.now() + 5 * MIN); assert.deepEqual(run.take(), {});
  assert.equal((src.match(/newWalletMs = madeMs/g) || []).length, 2); assert.match(src, /if \(!made\.seed\) \{ newWalletMs = madeMs; seedMade = w\.seed; \}/); assert.match(src, /if \(!\(seedMade && hex\(seedMade\) === hex\(s\)\)\) newWalletMs = 0;/);
  const { installPocket } = await import('../src/verify-pocket.js'), { openSealedWallet } = await import('../src/wallet-frame.js'), win = { location: new URL(`${LOGIN}/verify.html?pocket=1`), addEventListener() {}, document: { cookie: `arena_wk=${WK}` }, opener: null };
  const p = installPocket({ win, on: true, pairing: () => ({ seedHex: SEED, nwc: null, nodes: NODES }) }), sealed = async () => (await openSealedWallet(WK, p.handover().walletSealed)).made; await p.prepare({ made: 5 }); assert.equal(await sealed(), 5); await p.prepare({}); assert.equal(await sealed(), undefined, 'the next sealing has none');
});
test('#6019 with the wallet in the frame the tile says how far the restore is, before a game opens', async () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = page.indexOf('    window.ARENA_WALLET_RESTORING = (fedHex) => {'), code = page.slice(a, page.indexOf('    window.ARENA_HOSTED_READY = ', a)); let reads = 0;
  const words = 'Your wallet is being restored on this device: 21 % read. Your sats are safe; you can play as soon as it is done.', w = { ARENA_POCKET: { read: async () => { reads += 1; }, ready: async () => ({ ok: true }) }, ARENA_POCKET_BALANCE: { ok: false, restoring: true, why: words } };
  new Function('window', 'ARENACLIENT', code)(w, {}); const got = w.ARENA_WALLET_RESTORING('ab'.repeat(32)); assert.deepEqual(got, { percent: 21, words }); w.ARENA_WALLET_RESTORING(''); assert.equal(reads, 1, 'not asked at every paint');
  const l = page.indexOf('    window.ARENA_HOSTED_LOOK = async'), look = page.slice(l, page.indexOf('      const k = await window.ARENA_HOSTED_SESSION_KEY(roundIdHex, 0, 0)', l)), run = () => new Function('window', 'ARENACLIENT', `${look} return 'opened'; }; return window.ARENA_HOSTED_LOOK('ab', { stakeMsat: 1n });`)(w, { roundPays: () => true });
  await assert.rejects(run(), /21 % read.*Nothing was placed/); w.ARENA_POCKET_BALANCE = { ok: true, mainMsat: '1' }; assert.equal(await run(), 'opened');
});
test('#6019 paired by the popup (Safari): the mark comes from the hand-over\'s sealed wallet - of this very wallet, and only while it counts', withStore(async () => {
  const pair = async (age, of) => { const s = scene(), made = age === null ? undefined : Date.now() - age; globalThis.indexedDB = idb; return (await opens(async () => { const t = await s.open(SEED, { made, blocked: true }); assert.equal(t.told.at(-1).needsTap, true); await t.popup(of); assert.equal((await t.ask('hello')).player, idOf(SEED), 'the hand-over\'s account'); })).read; };
  assert.equal(await pair(0), 0); assert.equal(await pair(121_000), 1, 'the tap came too late'); assert.equal(await pair(null), 1); assert.equal(await pair(0, OTHER), 1, 'another account gets nothing from this mark');
}));

// kanban #5414: THE LOBBY COMES BACK LATE, AND ROUNDS THAT ARE OVER KEEP NOBODY OUT
test('#5414 the lock handed over on day 20: the row is still there, and the stake comes back; a row nobody ever knew a lock of goes after 60 days', async () => {
  const s = scene({ named: false }), { vault } = await s.stake(await s.open(), false), base = s.fed.bal; for (const d of [3, 8]) { s.at(d * DAY); await (await s.open()).pass(); }
  s.at(20 * DAY); await reopened(s, await s.open(), vault); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]);
  const n = scene({ named: false }); await n.stake(await n.open(), false); n.at(59 * DAY); await (await n.open()).pass(); assert.ok(n.rows().length > 0); n.at(61 * DAY); await (await n.open()).pass(); assert.deepEqual(n.rows(), []);
});
test('#5414 one entered VOID round, its stake back: its row and its notes go after a week, not after 60 days', async () => {
  const s = scene(); await s.stake(await s.open()); const base = s.fed.bal; for (const d of [3, 4, 8]) { s.at(d * DAY); const b = await s.open(); await b.pass(); await b.pass(); } assert.deepEqual([s.fed.bal - base, s.rows()], [STAKE, []]);
});
test('#5414 200 entered VOID rounds, all paid back within the week, their lock records still kept: a new paid entry goes through', async () => {
  const t0 = realNow(), { s, tab, dues, has } = await full((s, i) => ({ ...s.contract, entryCloseMs: BigInt(t0 - 6 * DAY + i * 30 * MIN) }), (s, i, r) => s.local.setItem(`arena.lock.saved.${r}.x`, '{}'));
  await dues.run(async () => ({ nothing: true, final: false, asked: true })); const got = await s.fund(tab); assert.equal(got.ok, true, got.why); assert.deepEqual([has(0), has(1)], [false, true]);
});
test('#5414 200 rounds never entered: the oldest gives way - never one not looked at, looked at too early, whose seats did not say where a lock is, or whose lock was handed over since', async () => {
  const t0 = realNow(), old = (s, i) => ({ ...s.contract, entryCloseMs: BigInt(t0 - 3 * DAY + i * 1000) }), f = await full(old), room = (x) => x.dues.keep('fe'.repeat(32), 0, x.s.contractHex); assert.match((await f.s.fund(f.tab)).why, /nothing was paid/, 'not looked at');
  await f.dues.run(async () => ({ nothing: true, final: false, asked: false })); assert.equal(room(f), false, 'the seats did not answer');
  shift += 20 * MIN; await f.dues.run(async () => ({ nothing: true, final: false, asked: true })); f.s.local.setItem(`arena.lock.saved.${f.rid(0)}.x`, '{}'); assert.equal(room(f), true); assert.deepEqual([f.has(0), f.has(1), f.has(2)], [true, false, true]);
  let looks = 0; shift += 20 * MIN; await f.dues.run(async () => { looks += 1; return { nothing: true, asked: true }; }); assert.ok(looks <= 2, `over: not asked again every ten minutes (${looks})`);
  const y = await full((s, i) => ({ ...s.contract, entryCloseMs: BigInt(t0 - DAY + 3600000 + i * 1000) })); await y.dues.run(async () => ({ nothing: true, final: false, asked: true })); assert.equal(room(y), false, 'within a day of the close');
});

// kanban #5414: AN INVOICE PAID JUST BEFORE THE TAB CLOSED IS CLAIMED BEFORE A READ-BACK EMPTIES THE STORE ITS CLAIM LIVES IN (the critic's D1)
for (const [name, doubt, word] of [['no read-back due', false, 300], ['a read-back due', true, 300], ['a read-back due, the federation silent', true, null]]) test(`#5414 an invoice paid, the tab closed before its claim, the player back 80 minutes later (${name}): the deposit is never lost, and paid play is not shut`, withStore(async () => {
  const s = scene(); globalThis.indexedDB = idb; await s.open(SEED, { made: Date.now() }); const fid = toHex(s.contract.federationId), op = '0d'.repeat(32), k = `arena.deposit.pending.${fid}.${op}`, base = s.fed.bal, make = globalThis.FED_CLIENT; let paid = true;
  s.local.setItem(k, JSON.stringify([{ operation: op, atMs: Date.now(), invoice: 'lnbc', msat: '5000000', phrase16: SEED.slice(0, 16) }])); if (doubt) s.local.setItem(`arena.wallet.recheck.${idOf(SEED).slice(0, 16)}`, '1');
  s.at(80 * MIN); const seen = globalThis.FED_RECOVERED || 0;   // a fresh page: another client over the same store, whose claim runs only while the store is as it was
  globalThis.FED_CLIENT = () => { const c = make(), claim = word === null ? new Promise(() => {}) : wait(word).then(() => { if (paid && (globalThis.FED_RECOVERED || 0) === seen) { paid = false; s.fed.bal += 5_000_000n; } return 'Claimed'; }); return { ...c, awaitReceive: () => claim }; };
  const other = mkdtempSync(join(tmpdir(), 'arena-frame-again-')); writeFileSync(join(other, 'package.json'), '{"type":"module"}'); writeFileSync(join(other, 'blwp_lock_client.js'), readFileSync(join(dir, 'blwp_lock_client.js'), 'utf8')); globalThis.FRAME_DIR = other;
  try {
    const b = await s.open(SEED, {}); await b.pass();
    if (word === null) { await wait(21_000); assert.equal((globalThis.FED_RECOVERED || 0) - seen, 0, 'put off'); assert.equal((await b.ask('balance')).ok, true, 'and played on'); assert.ok(s.local.getItem(k)); return; }
    await wait(4000); assert.equal(s.fed.bal - base, 5_000_000n); assert.equal(s.local.getItem(k), null, 'its record goes'); assert.equal((globalThis.FED_RECOVERED || 0) - seen, doubt ? 1 : 0);
  } finally { globalThis.FRAME_DIR = null; }
}));
test('#6823 back from a paid round whose entry is closed: the frame opens its wallet and collects at once, the lock client starts once, and the payout arrives', async () => {
  const s = scene(), first = await s.open(), { mine } = await s.stake(first), base = s.fed.bal; s.settle(mine, true);
  assert.equal((await first.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true); s.at(10 * MIN);   // as the lobby confirms them: no notes to take back open the wallet first
  await withGlue(async (T) => {
    const b = await s.open(); await wait(400); const said = await b.ask('balance');
    assert.equal(T.starts, 1, 'one start'); assert.equal(said.ok, true, said.why); await b.pass();
    assert.deepEqual([s.fed.bal - base, s.rows()], [PAYOUT, []]);
  });
});
test('#6823 a lock client that did not load is loaded again by the next ask', async () => {
  const s = scene(); await withGlue(async (T) => { T.fail = 1; const a = await s.open(); await wait(200); assert.equal(T.starts, 0); await a.ask('balance'); await wait(300); const said = await a.ask('balance'); assert.equal(said.ok, true, said.why); assert.equal(T.starts, 1); });
});
test('#6823 the lock client breaks: every ask open in it is answered at once, new ones are refused, the lobby is told, the frame alone loads again once, and a second break soon after loads nothing', async () => {
  const s = scene(); await breaking(async (T) => {
    const a = await s.open(); await opened(a); T.trap = () => new Promise(() => {});   // a trap: the call never answers
    const open = [a.ask('balance'), a.ask('receive', { ecash: 'notes:1:x' }), a.ask('deposit', { msat: '1000000' })]; await wait(20); assert.equal(a.reloads, 0);
    const t = realNow(); a.broke(new TypeError('a fault of the page')); await wait(80); assert.equal(a.reloads, 0, 'another error is none of this'); a.broke(TRAP()); a.broke(TRAP());
    for (const r of await Promise.all(open)) { assert.equal(r.ok, false); assert.match(r.why, /Your wallet stopped and is opening again/); }
    assert.ok(realNow() - t < 1000, 'at once'); assert.match((await a.ask('balance')).why, STOPPED); assert.match(a.told.filter((m) => m.t === 'state').at(-1).stopped, STOPPED);
    assert.throws(() => PL.walletStoreFor(s.local, new Uint8Array(32), new Uint8Array(32).fill(1)).put('aa', '01'), (e) => STOPPED.test(e.message), 'its store takes nothing more');
    await wait(200); assert.equal(a.reloads, 1); await a.pass(); assert.equal(a.reloads, 1, 'once');
    // the frame's next document: opens and answers; broken again, it stays as it is
    PL.shutWalletStores(null); T.trap = null; const b = await s.open(); assert.equal(b.told.some((m) => m.fresh === true), true); await opened(b); assert.equal((await b.ask('balance')).mainMsat, String(START));
    b.broke(TRAP()); await wait(200); assert.equal(b.reloads, 0, 'no loop'); assert.match((await b.ask('balance')).why, AGAIN);
    PL.shutWalletStores(null); s.at(11 * MIN); const c = await s.open(); await opened(c); c.broke(TRAP()); await wait(200); assert.equal(c.reloads, 1, 'much later: once more');
  });
});
test('#6823 a call that itself throws the trap is noticed too, and with no place to count the loads the frame never loads itself again', async () => {
  const s = scene(); await breaking(async (T) => {
    globalThis.sessionStorage = undefined; const a = await s.open(); await opened(a); T.trap = () => { throw TRAP(); };
    assert.match((await a.ask('balance')).why, AGAIN); await wait(200); assert.equal(a.reloads, 0);
  });
});
test('#6823 the stake asked for in the very moment: nothing is handed out, the notes that had left the store come back after the reload, once', async () => {
  const s = scene(); await breaking(async (T) => {
    const a = await s.open(); await opened(a); s.fed.sending = () => new Promise(() => {}); const asked = s.fund(a); for (let i = 0; i < 40 && s.fed.bal === START; i++) await wait(25);
    assert.equal(s.fed.bal, START - 120_000n, 'sent in the store, the answer never came'); a.broke(TRAP()); const got = await asked; assert.equal(got.ok, false); assert.equal(got.ecash, undefined); await wait(300); assert.equal(a.reloads, 1);
    s.fed.sending = null; PL.shutWalletStores(null); shift += 130_000; const b = await s.open(); await b.pass(); await wait(300); await b.pass(); assert.equal(s.fed.bal, START); await b.pass(); assert.equal(s.fed.bal, START, 'once');
  });
});
test('#6823 the frame collected by itself: a lobby that asks afterwards is told what the round paid, and before the settlement that it is open', async () => {
  const s = scene(), a = await s.open(), { mine } = await s.stake(a); s.at(6 * MIN); const early = await a.ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([early.ok, early.collected, early.final, early.open], [true, false, false, true], early.why);
  s.settle(mine, true); s.at(10 * MIN); const b = await s.open(); await b.pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
  const said = await b.ask('collect', { contract: s.contractHex, order: 0 }); assert.deepEqual([said.ok, said.final, said.open, said.paid.payoutMsat, said.payoutTaken], [true, true, false, String(PAYOUT), true], said.why);   // payoutTaken: in this wallet, not only owed (kanban #7436) assert.deepEqual(s.fed.paid, [PAYOUT], 'and nothing is paid twice');
});
test('#6823 what the frame answers of a lost round and of one called off', async () => {
  const s = scene(), a = await s.open(); await s.stake(a); s.settle('02' + 'ac'.repeat(32), true); s.at(10 * MIN); const l = await a.ask('collect', { contract: s.contractHex, order: 0 });
  assert.deepEqual([l.ok, l.final, l.lost, l.open, l.paid], [true, true, true, false, { payoutMsat: '0', stakeMsat: '0', refundMsat: '0' }], l.why);
  const v = scene(), b = await v.open(); await v.stake(b); v.at(3 * DAY); const r = await b.ask('collect', { contract: v.contractHex, order: 0 }); assert.deepEqual([r.ok, r.collected, r.lost, r.open, r.paid.refundMsat], [true, true, false, false, String(STAKE)], r.why);
});
test('#6823 broken again within ten minutes and nobody reloads the page: the frame does it itself once the ten minutes are over', async () => {
  const s = scene(); await breaking(async (T, restarts) => {
    restarts.setItem('arena.wallet.restarted', String(Date.now() - 4 * MIN)); const a = await s.open(); await opened(a); const later = [], real = globalThis.setTimeout;
    globalThis.setTimeout = (f, ms, ...x) => { if (ms > 5 * MIN) { later.push([f, ms]); return 0; } return real(f, ms, ...x); };
    try { a.broke(TRAP()); await wait(200); assert.equal(a.reloads, 0); assert.equal(later.length, 1); assert.ok(Math.abs(later[0][1] - 6 * MIN) < 2000, String(later[0][1])); shift += 6 * MIN; later[0][0](); await wait(100); assert.equal(a.reloads, 1); assert.ok(Date.now() - Number(restarts.getItem('arena.wallet.restarted')) < 2000, 'counted'); }
    finally { globalThis.setTimeout = real; }
  });
});
test('#6902 a round the seats refuse as a whole gives the stake back at once, long before its entry closes', async () => {
  const x = await refusedRound('round'); x.refused(); const got = await x.tick(); assert.equal(got.ok, true, got.why); assert.equal(got.collected, true, got.why);
  assert.deepEqual([x.s.fed.bal - x.base, x.s.fed.paid, shift], [STAKE, [STAKE], 0]); assert.equal(x.said(), STAKE, 'and said to be back at once'); await x.tick(); assert.equal(x.asks.length, 1, 'and nobody asks again');
});
test('#6902 a round still offered: asked at once and then only when the seats give an unentered lock back, two minutes after the close', async () => {
  const x = await refusedRound('entry'); x.refused(); assert.equal((await x.tick()).collected, false); assert.equal(x.s.fed.bal, x.base);
  for (let t = 15_000; t < 7 * MIN + 5000; t += 15_000) { shift = t; await x.tick(); } assert.deepEqual(x.asks, [0], 'nobody is asked in between');
  shift = 7 * MIN + 6000; const got = await x.tick(); assert.equal(got.collected, true, got.why); assert.deepEqual([x.s.fed.bal - x.base, x.s.fed.paid], [STAKE, [STAKE]]); assert.equal(x.said(), STAKE); assert.ok(x.s.S.returns <= 4 * NODES.length, `${x.s.S.returns} posts`);
});
test('#6902 the frame had taken the stake by itself before the lobby asked: said within seconds, not ten minutes later', async () => {
  const x = await refusedRound('entry'); x.refused(); await x.tick(); shift = 8 * MIN; const b = await x.s.open(); x.use(b); await b.pass(); assert.equal(x.s.fed.bal - x.base, STAKE, 'its own pass');
  await x.tick(); assert.equal(x.said(), STAKE); assert.deepEqual(x.s.fed.paid, [STAKE]);
});
test('#6902 the page: a refusal after the lock starts it, for the newest entry of the round or the one named; without a lock or a pocket nothing is asked', () => {
  const page = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), a = page.indexOf('    window.ARENA_STAKE_REFUSED = '); assert.ok(a > 0, 'ARENA_STAKE_REFUSED');
  const code = page.slice(a, page.indexOf('    try { window.ARENA_POCKET_FRAMED = ', a)), rid = 'ab'.repeat(32), got = [], kept = [], first = { order: 0 }, third = { order: 2 }, w = { ARENA_POCKET: {}, ARENA_POCKET_FRAMED: { [`${rid}:0`]: first, [`${rid}:2`]: third, [`${'cd'.repeat(32)}:5`]: { order: 5 } }, ARENA_POCKET_COLLECT: async () => { got.push('asked'); } };
  new Function('window', 'ARENACLIENT', 'vault', code)(w, { framedRefused: (r, close) => got.push([r, close]), markCollectRefused: (v, round, order) => kept.push(order) }, () => null);
  w.ARENA_STAKE_REFUSED(rid, 7); w.ARENA_STAKE_REFUSED(rid, 7, 0); w.ARENA_STAKE_REFUSED('ef'.repeat(32), 7); w.ARENA_POCKET = null; w.ARENA_STAKE_REFUSED(rid, 7);
  assert.deepEqual(got, [[third, 7], 'asked', [first, 7], 'asked']); assert.deepEqual(kept, [2, 0]);
  assert.match(page, /if \(window\.ARENA_STAKE_REFUSED && \(entry === 'in' \|\| \(x && entry === 'no'\)\)\) window\.ARENA_STAKE_REFUSED\(/);
});
// a stake lock as a collect record keeps it: a refusal is noted on the lock it was said of (kanban #7814)
const lockNo = (n) => { const key = new Uint8Array(33).fill(2); return { outpoint: { txid: new Uint8Array(32).fill(n), outIdx: 0n }, fields: { paymentImage: { kind: 'point', bytes: key }, amountMsat: 1n, claimPk: key, refundPk: key, expiration: 1 } }; }, lockAt = (n) => ({ at: `${toHex(new Uint8Array(32).fill(n))}:0` });
test('#6902 the browser was closed and opened again: the record still says that the entry was refused, for that entry alone', async () => {
  const s = scene(), store = storageOf(), rec = (order) => PL.saveCollect(store, { invite: 'i', roundIdHex: s.ridHex, seed: fromHex(SEED), nodes: ['https://a'], order, framed: true, round: s.contract, stakeLock: lockNo(order + 1) });
  rec(0); rec(1); PL.markCollectRefused(store, s.ridHex, 1, 7, lockAt(2)); const read = [...PL.savedCollects(store)].map((r) => [r.order, r.refusedCloseMs]).sort();
  assert.deepEqual(read, [[0, undefined], [1, 7]]);
  const page = readFileSync(process.env.PAGE_HTML || new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'); assert.match(page, /if \(fr && !fr\.returnMs && rec\.refusedCloseMs && \(!fr\.lockAt \|\| fr\.lockAt === rec\.lockAt\) && ARENACLIENT\.framedRefused\) ARENACLIENT\.framedRefused\(fr, rec\.refusedCloseMs\);/);
});
test('#6902 an entry that was not settled and then counts and wins: the mark is gone, also in the record a reload reads, and the winnings are waited for and named', async () => {
  const { framedRefused, collectFramedRound, framedHold } = await import('../src/pocket-lobby.js'), s = scene(), store = storageOf(), close = Number(s.contract.entryCloseMs);
  PL.saveCollect(store, { invite: 'i', roundIdHex: s.ridHex, seed: fromHex(SEED), nodes: ['https://a'], order: 0, framed: true, round: s.contract, stakeLock: lockNo(1) });
  PL.markCollectRefused(store, s.ridHex, 0, close, lockAt(1)); assert.equal([...PL.savedCollects(store)][0].refusedCloseMs, close); PL.markCollectRefused(store, s.ridHex, 0, 0, lockAt(1)); assert.equal([...PL.savedCollects(store)][0].refusedCloseMs, undefined);
  const r = { contractHex: 'aa', order: 0 }; framedRefused(r, close); assert.ok(r.returnMs > close); framedRefused(r, 0); assert.equal(r.returnMs, undefined);
  const answers = [{ ok: true, collected: true, creditedMsat: '100000', final: false, open: true, paid: { payoutMsat: '0', stakeMsat: '100000', refundMsat: '0' } }, { ok: true, collected: true, creditedMsat: '90000', final: true, open: false, paid: { payoutMsat: '90000', stakeMsat: '100000', refundMsat: '0' } }];
  const pocket = { collect: async () => answers.shift() }; await collectFramedRound(pocket, r, { nowMs: 1000 }); assert.equal(framedHold(r).state, 'hold', 'the winnings may follow'); await collectFramedRound(pocket, r, { nowMs: 17000 });
  const h = framedHold(r); assert.deepEqual([h.state, h.payoutMsat, h.stakeMsat], ['collected', 90000n, 100000n]);
});

// kanban #7819: A REFUSED LOCK COMES BACK ONLY ON ITS PLAYER'S SIGNATURE. The key is the frame's, the join is the lobby's: the frame signs before the close on the lobby's word alone
test('#7819 a refused entry\'s stake and fee come back at once: the frame signs both, the node\'s page none', async () => {
  const x = await refusedRound('round', 2000n), { s } = x; x.refused(); const got = await x.tick(); assert.equal(got.ok, true, got.why);
  assert.deepEqual([s.fed.bal - x.base, [...s.fed.paid].sort(), shift], [STAKE + 2000n, [STAKE, 2000n].sort(), 0], got.why); assert.ok(s.S.asks.length > 0 && s.S.asks.every(Boolean), 'an ask went out unsigned');
  // the lobby's own look of that round: its seed is the session's, so it finds no lock of its own and signs nothing
  const y = await refusedRound('round', 2000n), rid = roundId(y.s.contract); y.s.S.kept = new Set(y.s.S.locks);
  const look = await PL.lookOwed({ round: { ...y.s.contract, id: rid }, roundId: rid, seed: fromHex('05'.repeat(32)), curve: pageCurve, nodes: NODES.map((n) => n.endpoint), storage: y.s.vault, client: globalThis.FED_CLIENT() });
  assert.equal(look.owedMsat, 0n); assert.deepEqual(y.s.S.asks, []);
});
test('#7819 without the lobby\'s word the frame signs nothing before the close, also when the lock is already kept as refused; afterwards it collects alone', async () => {
  const { s, base } = await refusedRound('round', 2000n); s.S.kept = new Set(s.S.locks); const a = await s.open();
  const early = await a.ask('collect', { contract: s.contractHex, order: 0 }); assert.equal(early.ok, true, early.why); await a.pass();
  assert.deepEqual([s.fed.bal - base, s.S.asks], [0n, []]);
  s.at(6 * MIN); const b = await s.open(); await b.pass(); await b.pass(); assert.equal(s.fed.bal - base, STAKE + 2000n); assert.ok(s.S.asks.every(Boolean));
});
test('#7819 the lobby\'s word costs a player at most the round: for an entry that counts nothing goes back and its payout arrives, and a lock the frame does not keep is not signed for', async () => {
  const x = await refusedRound('round'), { s } = x; s.S.kept = new Set(s.S.locks); s.S.counted = true; x.refused(); const got = await x.tick(); assert.deepEqual([got.ok, got.collected, s.fed.bal - x.base], [true, false, 0n], got.why);
  s.S.refuses = null; s.settle(toHex(s.refundPk), true); s.at(10 * MIN); await (await s.open()).pass(); assert.deepEqual(s.fed.paid, [PAYOUT]);
  const y = await refusedRound('round'), twin = { ...y.s.S.lock, entryId: 'aa'.repeat(32), outpoint: `${'ab'.repeat(32)}:0` }, other = { ...y.s.S.lock, entryId: 'ab'.repeat(32), fields: { ...y.s.S.lock.fields, expiration: y.s.S.lock.fields.expiration + 1 } };
  for (const l of [twin, other]) { y.s.S.kept = new Set([l]); y.s.S.locks = []; y.refused(); y.r.nextMs = 0; await y.tick(); assert.deepEqual([y.s.S.asks, y.s.fed.bal - y.base], [[], 0n], l.outpoint); }
});

// kanban #6824: THE FRAME READS A WALLET BACK THAT WAS JOINED EMPTY
test('#6824 a frame\'s wallet joined empty: read back once no round of it is open and the lobby says it is quiet, whatever old invoice records lie there; the player told meanwhile; a wallet read back before is left alone', async () => {
  const { walletStoreFor, walletSecretFor, HEAL_WORDS } = await import('../src/page-lock.js'), { inviteFederationId } = await import('../src/federations.js'), n = () => globalThis.FED_RECOVERED;
  for (const [state, due] of [['01020000', true], ['01020100', false]]) {
    const s = scene(), a = await s.open(), { mine } = await s.stake(a), fed = inviteFederationId(s.local.getItem('arena.wallet.invite')), secret = walletSecretFor(Uint8Array.from(Buffer.from(SEED, 'hex')), fed), st = walletStoreFor(s.local, fed, secret);
    st.entries(); st.put('2f', 'c0'); st.put('31', state); s.local.setItem(`arena.walletstale.${s.local.keys().find((k) => k.startsWith('arena.walletdb.')).split('.').slice(2, 4).join('.')}`, '{}');
    // an invoice record whose claim no wallet knows any more, and one of another account
    for (const [op, phrase16] of [['gone', SEED.slice(0, 16)], ['other', '77'.repeat(8)]]) s.local.setItem(`arena.deposit.pending.${toHex(fed)}.${op}`, JSON.stringify([{ atMs: Date.now() - 7200000, operation: op, msat: '1000', phrase16 }]));
    const was = n(), quiet = (yes) => a.ask('balance', { quiet: yes }); await quiet(true); await a.pass(); assert.equal(n(), was, 'its round is open'); s.settle(mine, true); s.at(10 * MIN); await a.pass(); await a.pass(); assert.deepEqual(s.rows(), []);
    let go; globalThis.FED_RESTORED = new Promise((r) => { go = r; }); await a.pass(); await quiet(false); await a.pass(); await wait(50); assert.equal(n(), was, 'not said to be quiet'); await quiet(true); await a.pass(); await wait(50); assert.equal(n(), was + (due ? 1 : 0), state);
    const hello = await a.ask('hello', {}); assert.equal(hello.restoring, due ? HEAL_WORDS : null); go(); await wait(3600); assert.equal((await a.ask('hello', {})).restoring, null); await quiet(true); await a.pass(); await wait(50); assert.equal(n(), was + (due ? 1 : 0), 'once'); globalThis.FED_RESTORED = null;
  }
});
