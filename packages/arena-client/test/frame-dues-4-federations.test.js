// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// frame-dues, the ways between an earlier federation and today's. The set-up and the stand-ins are in frame-dues-fixture.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as PL from '../src/page-lock.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import {
  MIN, DAY, NODES, PAY_TX, SEED, START, PAYOUT, wait, storageOf, disk, scene, idOf, opened, SAID, OTHER_FED, OTHER_ID, farAway, bal, alone, dueRow,
  addFar, last, there, NOTE, atHome, twoTabs, keyOf,
} from './frame-dues-fixture.js';

test('#7202 C2-2 the first earlier federation names no invite: the won round in the second is still collected, and the first stays on the list', async () => {
  const x = await alone(), won = dueRow(x), k = addFar(x, 0x33); last(x, won); x.s.fed.bal = 0n; const was = globalThis.FRAME_INVITE; globalThis.FRAME_INVITE = async (c) => (toHex(c.federationId) === x.home ? was(c) : null);
  for (let i = 0; i < 4; i++) await x.pass(); assert.deepEqual([await x.at(), x.s.fed.paid], [x.home, [PAYOUT]]); assert.ok(x.disk.getItem(k));
});
test('#7202 C2-3 the balance there does not answer for 30 minutes: home with the place noted, whatever its row says, and it is looked at again hours later', async () => {
  const x = await there(), k = `arena.wallet.due.${idOf(SEED).slice(0, 16)}.${x.s.ridHex}.0`; x.disk.setItem(k, JSON.stringify({ contract: toHex(encodeRoundContract(x.s.contract)), order: 0, nothing: 'none', lookedMs: Date.now() + 40 * MIN }));
  x.s.fed.mute = true; shift += 31 * MIN; await x.pass(); x.s.fed.mute = false; assert.equal(await x.at(), OTHER_ID); assert.match(await NOTE(x), /earlier federation was not read/);
  x.s.fed.bal = 0n; shift += 7 * 60 * MIN; await SAID(x.b)(); await x.pass(); assert.equal(await x.at(), x.home, 'looked at again'); x.s.fed.bal = PAYOUT; assert.match(await NOTE(x), new RegExp(`${PAYOUT / 1000n} sat lie in an earlier federation.*Withdraw`));
});
test('#7202 100 sat or more there: "Back to today\'s games" goes home at once, the amount stays noted, he is not taken there again by itself, one tap leads back', async () => {
  const x = await there(), n = PAYOUT / 1000n, b = await x.b.ask('balance'); assert.match(b.note, new RegExp(`${n} sat lie in an earlier federation`)); assert.deepEqual(b.way, { go: 'home', label: "Back to today's games" });
  const no = await x.b.ask('deposit', { msat: '1000000' }); assert.equal(no.ok, false); assert.match(no.why, /Back to today's games/); assert.equal(await x.at(), x.home);
  const f = await x.b.ask('pocket.fund', {}); assert.equal(f.ok, false); assert.match(f.why, /Back to today's games/); assert.equal(f.way.go, 'home');
  assert.equal((await x.b.ask('place', { go: 'home' })).ok, true); assert.equal(await x.at(), OTHER_ID); x.s.fed.bal = 0n; assert.match(await NOTE(x), new RegExp(`${n} sat wait in an earlier federation`));
  shift += 8 * 60 * MIN; await SAID(x.b)(); await x.pass(); await x.pass(); assert.equal(await x.at(), OTHER_ID);
  const w = (await x.b.ask('balance')).way; assert.equal(w.go, x.home); assert.equal((await x.b.ask('place', { go: w.go })).ok, true); assert.equal(await x.at(), x.home); assert.equal((await x.b.ask('place', { go: 'ab'.repeat(32) })).ok, false);
});
test('#7202 a deposit asked for while the wallet is away with less than 100 sat: it goes home before any invoice is asked for, the few sats stay noted', async () => {
  const x = await there(); x.s.fed.bal = 40_000n;
  await x.b.ask('deposit', { msat: '1000000' }); assert.equal(await x.at(), OTHER_ID); assert.match(await NOTE(x), /40 sat wait in an earlier federation/);
});
test('#7202 two earlier federations with a won round each: both are collected, one move a look', async () => {
  const x = await alone(), k = addFar(x, 0x33), far2 = '33'.repeat(32), seen = []; x.s.fed.bal = 0n; let row2 = x.disk.getItem(k);
  for (let i = 0; i < 8; i++) { const was = await x.at(); await x.pass(); const at = await x.at(); if (at !== was) seen.push(at.slice(0, 4)); if (at === far2) x.disk.removeItem(k); if (x.s.fed.bal) x.s.fed.bal = 0n; }
  assert.ok(row2); assert.deepEqual(x.s.fed.paid, [PAYOUT]); assert.deepEqual([...seen].sort(), [x.home.slice(0, 4), '3333', OTHER_ID.slice(0, 4)].sort(), 'each once, then home'); assert.equal(seen.at(-1), OTHER_ID.slice(0, 4));
});
test('#7202 a tap while a stake is being funded does not strand the stake', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), f = globalThis.fetch; let open, held = 0, on = false; const gate = new Promise((ok) => { open = ok; }); globalThis.fetch = async (...x) => { if (on) { held += 1; await gate; } return f(...x); };
  const a = await s.open(SEED, null, NODES, disk); await a.ask('balance'); await wait(1500);
  disk.setItem(`arena.wallet.federation.${idOf(SEED).slice(0, 16)}.places`, '{}');
  const key = disk.keys().find((k) => k.endsWith(`.${idOf(SEED).slice(0, 16)}`) && String(disk.getItem(k)).startsWith('fed1')); assert.ok(key, 'invite row');
  disk.setItem(`${key}.places`, JSON.stringify({ [OTHER_ID]: { invite: OTHER_FED, sat: 5000, rounds: [], atMs: Date.now() } }));
  on = true;
  const fund = a.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms: true }); await wait(300);
  const tap = await a.ask('place', { go: OTHER_ID }), sentAtTap = s.fed.sends.size; open(); const r = await fund; globalThis.fetch = f; const at = (await a.ask('balance')).federation;
  s.fed.receiving = async () => { throw new Error('notes of another federation'); }; shift += 4 * MIN; await a.pass(); await wait(300);
  const home = await a.ask('place', { go: 'home' });
  assert.deepEqual([tap.ok, at === OTHER_ID, r.ok], [false, false, true], `${tap.why} / ${r.why}`); assert.match(tap.why, /still on their way/);
  assert.equal(home.ok, true, home.why);
});
for (const [name, what, ask, args] of [['a collect', 'fetch', 'collect', (s) => ({ contract: s.contractHex, order: 0 })], ['a receive', 'receive', 'receive', () => ({ ecash: 'notes:1:x' })],
  ['a deposit whose invoice is being made', 'balance', 'deposit', () => ({ msat: '1000000' })]]) test(`#7202 a tap during ${name}: the wallet goes only when it has ended`, async () => {
  const x = await atHome(); x.arm(what); const run = x.a.ask(ask, args(x.s)); await wait(300); assert.ok(x.held.hit, 'the ask is running');
  let tapped = null; const tap = x.a.ask('place', { go: OTHER_ID }).then((r) => { tapped = r; return r; }); await wait(700);
  const early = tapped; x.open(); const r = await run, t = await tap; x.done();
  assert.equal(early, null, `the tap did not wait: ${JSON.stringify(early)}`); assert.ok(t.ok || /open invoice/.test(t.why), t.why); assert.ok(r, 'the ask was answered');
});
test('#7202 money asked while a move is decided waits for it and runs after', async () => {
  const x = await atHome(); x.arm('balance'); const tap = x.a.ask('place', { go: OTHER_ID }); await wait(300); assert.ok(x.held.hit, 'the move is being decided');
  let said = null; const got = x.a.ask('receive', { ecash: 'notes:1:x' }).then((r) => { said = r; return r; }); await wait(500); const early = said; x.open(); const t = await tap, g = await got; x.done();
  assert.equal(early, null, 'not answered while the move is decided'); assert.equal(t.ok, true, t.why); assert.match(g.why, /being restored/, 'answered by the wallet of the new federation, not yet read back there');
});
test('#7202 the look by itself does not move the wallet while notes are being taken in', async () => {
  const x = await alone(); x.s.fed.bal = 0n; let open, held = 0; const gate = new Promise((ok) => { open = ok; }); x.s.fed.receiving = async () => { held += 1; await gate; };
  const got = x.b.ask('receive', { ecash: 'notes:1:x' }); await wait(300); assert.ok(held); await x.pass(); await x.pass(); const during = await x.at(); x.s.fed.receiving = async () => { throw new Error('refused'); }; open(); await got;
  await x.pass(); await x.pass(); assert.deepEqual([during, await x.at()], [OTHER_ID, x.home], 'stayed while it ran, went after');
});
test('#7202 a tap with notes still being issued: the federation left is kept as not read, never dropped as empty', async () => {
  const x = await atHome(); x.s.fed.bal = 0n; x.issuing(); const t = await x.a.ask('place', { go: OTHER_ID }); x.done(); assert.equal(t.ok, true, t.why);
  assert.deepEqual(Object.entries(x.places()).filter(([f]) => f !== OTHER_ID).map(([, p]) => p.sat), [null]);
});
test('#7202 H2 100 sat or more in a kept federation that the hand-over left for another: shown with the way back; with one federation nothing', async () => {
  const one = scene({ network: NETWORK_ID_TESTNET4 }), d1 = storageOf(), a = await one.open(SEED, { before: undefined }, NODES, d1); await opened(a); const only = await a.ask('balance'); assert.deepEqual([only.way || null, /earlier federation/.test(String(only.note))], [null, false]);
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), b = await s.open('0a'.repeat(32), { before: OTHER_FED }, NODES, disk); await opened(b); const r = await b.ask('balance');
  assert.equal(r.federation, OTHER_ID, 'the wallet stays where it was'); assert.equal(r.way && r.way.go, 'home'); assert.match(String(r.note), /sat lie in an earlier federation/);
  const d = await b.ask('deposit', { msat: '10000000' }); assert.equal(d.ok, false); assert.match(d.why, /lie in an earlier federation/); assert.equal((await b.ask('balance')).federation, OTHER_ID);
  const f = await b.ask('pocket.fund', { contract: s.contractHex, needMsat: '999999999000', session: 'ab'.repeat(32), order: 0 }); assert.equal(f.ok, false); assert.match(f.why, /Your wallet is in an earlier federation just now/); assert.equal(f.way && f.way.go, 'home');
});
test('#7202 H2 two tabs: after one went home, a deposit and a balance in the other are today\'s federation', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), make = globalThis.FED_CLIENT, asked = [], seed = '0b'.repeat(32);
  globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receive() { asked.push(fed); return JSON.stringify({ invoice: 'lntb-h2', operation_id: 'h2' }); }, }; };
  try {
    const one = await s.open(seed, { before: OTHER_FED }, NODES, disk); await opened(one.here()); const two = await s.open(seed, { before: OTHER_FED }, NODES, disk); await opened(two.here()); const three = await s.open(seed, { before: OTHER_FED }, NODES, disk); await opened(three.here());
    assert.equal((await two.here().ask('balance')).federation, OTHER_ID); const home = await one.here().ask('place', { go: 'home' }); assert.equal(home.ok, true, home.why);
    const today = toHex(s.contract.federationId), ask = () => two.here().ask('deposit', { msat: '10000000' }); let d = await ask(); for (let i = 0; i < 40 && d.restoring; i++) { await wait(100); d = await ask(); }   // the wallet it follows into is read first
    assert.equal(d.ok, true, d.why); assert.deepEqual(asked, [today], 'the invoice is today\'s federation\'s');
    assert.equal((await three.here().ask('balance')).federation, today);
  } finally { globalThis.FED_CLIENT = make; }
});
test('#7202 H3 a stake being funded in the other tab is not stranded', async () => {
  const x = await twoTabs('0d'.repeat(32)), { s, one, two } = x; let open; const gate = new Promise((ok) => { open = ok; }); two.here();
  globalThis.COMMITTEE_WAITS = gate; const fund = two.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms: true }); await wait(300); const before = s.fed.sends.size;
  // the tap in tab one. A reply is posted to the window of that moment, so while both tabs are at work to both (the ids of tab one set apart first)
  const w2 = globalThis.window; one.here(); const w1 = globalThis.window; for (let i = 0; i < 4; i++) await one.ask('balance');
  s.fed.bal = 5_000_000n; const moving = one.ask('place', { go: 'home' });
  globalThis.window = { ...w2, parent: { postMessage: (m, o) => { w1.parent.postMessage(m, o); w2.parent.postMessage(m, o); } } };
  await wait(500); open(); const r = await fund, home = await moving; globalThis.COMMITTEE_WAITS = null; two.here();
  assert.equal(r.ok, true, r.why); assert.equal(s.fed.sends.size, before + 1, 'the stake left');
  assert.equal(home.ok, false, 'no move beside a stake on its way'); assert.match(home.why, /still on their way back/);
  assert.equal((await two.here().ask('balance')).federation, x.at, 'the notes belong to the federation the wallet is still in');
});
test('#7202 H3 a deposit tapped while a place to the earlier federation runs asks its invoice at today\'s federation', async () => {
  const asked = [], x = await atHome(asked), today = toHex(x.s.contract.federationId);
  try {
    x.s.fed.bal = 0n; x.issuing(); x.arm('balance'); const tap = x.a.ask('place', { go: OTHER_ID }); await wait(300); assert.ok(x.held.hit, 'the move is running');
    const ask = () => x.a.ask('deposit', { msat: '10000000' }), first = ask(); await wait(300); x.open(); const t = await tap; assert.equal(t.ok, true, t.why);
    let d = await first; assert.equal((await x.a.ask('balance')).federation, today, 'the deposit took the wallet home again');
    for (let i = 0; i < 40 && d.restoring; i++) { await wait(100); d = await ask(); }
    assert.equal(d.ok, true, d.why); assert.deepEqual(asked, [today], 'the invoice is today\'s federation\'s');
  } finally { x.done(); }
});
test('#7202 H3 two tabs: the way home tapped while the other tab\'s invoice is being made comes after it, never beside it', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), make = globalThis.FED_CLIENT, asked = [], seed = '1d'.repeat(32), at = toHex(s.contract.federationId);
  let open; const gate = new Promise((ok) => { open = ok; }); s.fed.word = () => new Promise(() => {});   // the invoice stays unpaid
  globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receive() { asked.push(fed); await gate; return JSON.stringify({ invoice: 'lntb-h3', operation: 'h3' }); } }; };
  try {
    const one = await s.open(seed, { before: mine }, NODES, disk); await opened(one.here()); const two = await s.open(seed, { before: mine }, NODES, disk); await opened(two.here());
    const ask = () => two.here().ask('deposit', { msat: '10000000' }); let deposit = ask(); await wait(300);
    for (let i = 0; i < 40 && !asked.length; i++) { assert.equal((await deposit).restoring, true); deposit = ask(); await wait(300); }
    assert.deepEqual(asked, [at], 'the invoice is being made');
    const key = disk.keys().find((k) => k.endsWith(`.${idOf(seed).slice(0, 16)}`) && String(disk.getItem(k)).startsWith('fed1')); s.S.names = OTHER_FED; disk.setItem(`${key}.next`, OTHER_FED);   // a new hand-over names another one
    const w2 = globalThis.window; one.here(); const w1 = globalThis.window; for (let i = 0; i < 4; i++) await one.ask('balance');   // the ids of tab one set apart from tab two's
    let tapped = null; const moving = one.ask('place', { go: 'home' }).then((r) => { tapped = r; return r; });
    globalThis.window = { ...w2, parent: { postMessage: (m, o) => { w1.parent.postMessage(m, o); w2.parent.postMessage(m, o); } } };
    await wait(700); assert.equal(tapped, null, 'no move beside an invoice being made'); open();
    const d = await deposit, home = await moving; assert.equal(d.ok, true, d.why); assert.deepEqual(asked, [at], 'noted where it was asked');
    assert.equal(home.ok, false, 'an open invoice holds the wallet'); assert.match(home.why, /open invoice/);
    assert.equal((await two.here().ask('balance')).federation, at);
  } finally { globalThis.FED_CLIENT = make; open(); }
});
test('#7202 H3 an ask that never ends lets the move go after 120 s, and its late answer is passed on', async () => {
  const x = await atHome(); x.s.fed.bal = 0n; x.issuing(); x.s.fed.notes.set('notes:1:x', 1000n); x.arm('receive');
  try {
    let got = null; const run = x.a.ask('receive', { ecash: 'notes:1:x' }).then((r) => { got = r; return r; }); await wait(300); assert.ok(x.held.hit, 'the ask is running');
    let tapped = null; const tap = x.a.ask('place', { go: OTHER_ID }).then((r) => { tapped = r; return r; }); await wait(1500); assert.equal(tapped, null, 'the move waits for the ask');
    shift += 120_000; const t = await tap; assert.equal(t.ok, true, t.why); assert.equal(got, null, 'the ask has not answered');
    x.open(); const r = await run; assert.equal(r.ok, true, r.why); assert.equal(r.why, undefined); assert.equal(x.s.fed.bal, 1000n, 'its own work ran to the end');
  } finally { x.open(); x.done(); }
});
test('#7202 H3 a refresh while an ask runs: the move still waits for it', async () => {
  const x = await atHome(); x.s.fed.bal = 0n; x.issuing(); x.arm('receive');
  try {
    const run = x.a.ask('receive', { ecash: 'notes:1:x' }); await wait(300); assert.ok(x.held.hit, 'the ask is running'); await x.a.pair(); await wait(100);
    let tapped = null; const tap = x.a.ask('place', { go: OTHER_ID }).then((r) => { tapped = r; return r; }); await wait(1500); assert.equal(tapped, null, 'the move waits for the ask');
    x.open(); await run; await tap;
  } finally { x.open(); x.done(); }
});
const atHomeTwo = async (seed) => {   // two tabs in E1 whose invoice stays unpaid
  let make; const x = await twoTabs(seed, () => { make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => ({ ...make(), async receive() { return JSON.stringify({ invoice: 'lntb-h4', operation: 'h4' }); } }); });
  x.s.fed.word = () => new Promise(() => {});
  return { ...x, seed, done: () => { globalThis.FED_CLIENT = make; } };
};
test('#7202 H4 a win collected by the tab left behind is shown somewhere', async () => {
  const x = await twoTabs('0c'.repeat(32)), { s, one, two } = x; const st = await s.stake(two.here()); s.fed.bal = 0n; await one.here().ask('balance');
  for (const k of x.disk.keys().filter((k) => /sent/.test(k) && !/due/.test(k))) x.disk.removeItem(k);
  const home = await one.here().ask('place', { go: 'home' }); assert.equal(home.ok, true, home.why);
  s.settle(st.mine, true); s.at(10 * MIN); await two.here().pass(); await two.pass(); assert.deepEqual(s.fed.paid, [PAYOUT], 'collected by tab two in E1');
  const b = await two.here().ask('balance'); assert.notEqual(b.federation, x.at, 'tab two followed');
  assert.equal(b.way && b.way.go, x.at, 'the way to the win'); assert.match(String(b.note), /earlier federation/);
});
test('#7202 H4 one tab leaves with 0 sat and an open round: note and way, back, collected, leaves again: no note', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), at = toHex(s.contract.federationId);
  s.S.names = OTHER_FED; const t = await s.open('0e'.repeat(32), { before: mine }, NODES, disk); await opened(t.here());
  const st = await s.stake(t.here()); s.fed.bal = 0n; for (const k of disk.keys().filter((k) => /sent/.test(k) && !/due/.test(k))) disk.removeItem(k);
  let r = await t.here().ask('place', { go: 'home' }); assert.equal(r.ok, true, r.why);
  await bal(t); let b = await t.here().ask('balance'); assert.equal(b.way && b.way.go, at); assert.match(String(b.note), /A round of yours was open in an earlier federation when you left\. What it owes you lands there/);
  r = await t.here().ask('place', { go: at }); assert.equal(r.ok, true, r.why); await bal(t);
  s.settle(st.mine, true); s.at(10 * MIN); for (let i = 0; i < 5 && !s.fed.paid.length; i++) await t.here().pass(); assert.deepEqual(s.fed.paid, [PAYOUT], 'collected there');
  for (const k of disk.keys().filter((k) => k.startsWith('arena.wallet.due.'))) disk.removeItem(k);   // the round's row has ended (frame-dues drops it once final)
  s.fed.bal = 0n; await t.here().ask('balance'); r = await t.here().ask('place', { go: 'home' }); assert.equal(r.ok, true, r.why);
  b = await t.here().ask('balance'); assert.doesNotMatch(String(b.note), /earlier federation/); assert.equal(b.way || null, null);
});
test('#7202 H4 a tab that follows with an invoice of its own open notes the federation as not read', async () => {
  const x = await atHomeTwo('1e'.repeat(32)), { s, disk, two, at, seed } = x;
  disk.removeItem(`${keyOf(disk, seed)}.next`); const ask = () => two.here().ask('deposit', { msat: '10000000' }); let d = await ask(); for (let i = 0; i < 40 && d.restoring; i++) { await wait(100); d = await ask(); }
  assert.equal(d.ok, true, d.why); s.fed.bal = 0n;
  disk.setItem(keyOf(disk, seed), OTHER_FED);   // as a tab moving the wallet writes it
  const b = await two.here().ask('balance'); assert.notEqual(b.federation, at, 'it followed');
  assert.equal(x.places()[at] && x.places()[at].sat, null, 'the invoice may still be paid'); x.done();
});
test('#7202 H4 holds of the balance ask are read before a stale tab follows', async () => {
  const x = await twoTabs('1f'.repeat(32)), { disk, two, at } = x; await two.here().ask('balance');
  disk.setItem(keyOf(disk, '1f'.repeat(32)), OTHER_FED);
  assert.equal((await two.here().ask('balance', { holds: [at] })).federation, at, 'the lobby holds sats of it: the tab stays');
  await two.here().ask('balance', { holds: [] }); await bal(two); assert.equal((await two.here().ask('balance')).federation, OTHER_ID, 'holds nothing: it follows');
});
test('#7202 H4 a sent row of another federation: nothing asked there, the way back open, and there it comes back once', async () => {
  let make; const got = []; const x = await twoTabs('2e'.repeat(32), () => { make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receiveEcash(e) { got.push(fed); return c.receiveEcash(e); } }; }; });
  const { s, disk, two, at } = x; try {
    two.here(); const f = await two.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0, confirms: true }); assert.equal(f.ok, true, f.why);
    const rows = () => disk.keys().filter((k) => k.startsWith('arena.wallet.sent.')); assert.equal(JSON.parse(disk.getItem(rows()[0])).fed, at);
    s.fed.notes.set(f.ecash, 120_000n); disk.setItem(keyOf(disk, '2e'.repeat(32)), OTHER_FED);
    await bal(two); s.at(10 * MIN); await two.here().pass(); await two.pass(); assert.deepEqual([got, rows().length], [[], 1], 'not asked there, the row stays');
    assert.equal(x.places()[at].sat, null, 'noted with the notes on their way');
    const b = await two.here().ask('place', { go: at }); assert.equal(b.ok, true, b.why); await bal(two);
    for (let i = 0; i < 20 && rows().length; i++) { await two.here().pass(); await two.pass(); await wait(100); }
    assert.deepEqual([got, rows().length], [[at], 0], 'taken back once, in E1');
  } finally { globalThis.FED_CLIENT = make; }
});
for (const [ask, seed] of [['pocket.return', '3c'], ['receive', '3e']]) test(`#7202 H5 a: change after pocket.taken (${ask}): not given to the other federation, taken in its own`, async () => {
  let make; const got = []; const x = await twoTabs(seed.repeat(32), () => { make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const fed = globalThis.FED_ID, c = make(); return { ...c, async receiveEcash(e) { got.push(fed); return c.receiveEcash(e); } }; }; });
  const { s, disk, two, at } = x; try {
    two.here(); const f = await s.fund(two); assert.equal(f.ok, true, f.why); const session = 'ab'.repeat(32), back = () => two.here().ask(ask, { round: s.ridHex, ecash: f.ecash, session, order: 0 });
    const tk = await two.ask('pocket.taken', { round: s.ridHex, session, order: 0 }); assert.equal(tk.ok, true, tk.why); s.fed.notes.set(f.ecash, 120_000n);
    disk.setItem(keyOf(disk, seed.repeat(32)), OTHER_FED); await bal(two); const no = await back();
    assert.equal(no.ok, false); assert.match(no.why, /federation your wallet was in before/); assert.deepEqual(got, [], 'receiveEcash not called');
    assert.equal((await two.ask('pockets')).pockets[0].state, 'funded', 'the pocket stands as it was');
    const b = await two.here().ask('place', { go: at }); assert.equal(b.ok, true, b.why); await bal(two);
    const yes = await back(); assert.equal(yes.ok, true, yes.why); assert.deepEqual(got, [at], 'taken in its own federation');
    assert.equal((await two.ask('pockets')).pockets[0].state, 'returned');
  } finally { globalThis.FED_CLIENT = make; }
});
for (const [waited, paid] of [[30_000, false], [5_000, true]]) test(`#7202 H5 b: a stake that waited ${waited / 1000} s behind a move ${paid ? 'goes through' : 'is refused, nothing is paid'}`, async () => {
  const s = scene(), a = await s.open(); await opened(a.here()); let free; const move = navigator.locks.request(`arena-wallet-place-${idOf(SEED).slice(0, 16)}`, { mode: 'exclusive' }, () => new Promise((ok) => { free = ok; }));
  await wait(50); let said = null; const got = s.fund(a).then((r) => { said = r; return r; }); await wait(300); const early = said; shift += waited; free(); await move; const r = await got;
  assert.equal(early, null, 'it waited for the move'); const rows = s.local.keys().filter((k) => k.startsWith('arena.wallet.sent.')), pockets = (await a.ask('pockets')).pockets;
  assert.equal(r.ok, paid, r.why);
  if (paid) assert.deepEqual([s.fed.sends.size, rows.length, pockets.length], [1, 1, 1]);
  else { assert.equal(r.why, 'your wallet took too long for this round: nothing was paid. Try again'); assert.deepEqual([r.ecash, s.fed.sends.size, rows.length, pockets.length], [undefined, 0, 0, 0]); }
});
test('#7202 H5 c: a round lost while he plays elsewhere: the words say it was open when he left, also 30 days later', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), disk = storageOf(), mine = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), at = toHex(s.contract.federationId);
  s.S.names = OTHER_FED; const t = await s.open('0e'.repeat(32), { before: mine }, NODES, disk); await opened(t.here());
  const st = await s.stake(t.here()); s.fed.bal = 0n; for (const k of disk.keys().filter((k) => /sent/.test(k) && !/due/.test(k))) disk.removeItem(k);
  const r = await t.here().ask('place', { go: 'home' }); assert.equal(r.ok, true, r.why); await bal(t); s.fed.bal = 5_000_000n;
  s.settle('02' + 'ac'.repeat(32), true); s.at(30 * DAY); for (let i = 0; i < 3; i++) await t.here().pass();
  const note = String((await t.here().ask('balance')).note); assert.match(note, /A round of yours was open in an earlier federation when you left\. What it owes you lands there/); assert.doesNotMatch(note, /not settled yet/);
});
test('#7202 H5 d: a move the player asks for while a pass is at its end does not wait until that pass gives up', async () => {
  const { s, home, b, at, pass } = await farAway(); await pass(); assert.equal(await at(), home); await pass(); assert.deepEqual(s.fed.paid, [PAYOUT]); s.fed.bal = 0n;   // empty: this pass ends in a move of its own
  const L = navigator.locks, was = L.request.bind(L); let queued = 0; L.request = (n, o, f) => { if (String(n).startsWith('arena-wallet-place') && o.mode === 'exclusive') queued += 1; return was(n, o, f); };
  try {
    const ran = b.pass(), t = await Promise.race([b.ask('place', { go: 'home' }), wait(10000).then(() => 'still waiting')]); await ran;
    assert.notEqual(t, 'still waiting'); assert.equal(t.ok, true, t.why); assert.ok(queued > 1, 'the pass asked for the place as well'); assert.equal(await at(), OTHER_ID);
  } finally { L.request = was; }
});
test('#7202 H5 d: a pass after one whose own move failed runs as before, and that one moves the wallet', async () => {
  const { s, home, at, pass } = await farAway(); await pass(); assert.equal(await at(), home); await pass(); s.fed.bal = 0n; const L = navigator.locks, was = L.request.bind(L); let failed = 0;
  L.request = (n, o, f) => (String(n).startsWith('arena-wallet-place') && o.mode === 'exclusive' ? (failed += 1, Promise.reject(new Error('no lock'))) : was(n, o, f));
  try { await pass(); } finally { L.request = was; }
  assert.ok(failed, 'its move failed'); assert.equal(await at(), home); await pass(); assert.equal(await at(), OTHER_ID);
});

// kanban #7202: the wallet's own move waits on a lookup that never answers, and the player taps the way home: the wallet in today's federation collects by itself as before
test('#7202 a federation that stops answering during the wallet\'s own move: after the way home the frame collects by itself, without a reload', async () => {
  const s = scene(); s.S.names = inviteForGuardians(fromHex('11'.repeat(32)), [{ peer: 0, url: 'wss://guardian.example' }]);
  const old = await s.open(); await old.ask('earlier'); await old.pass(); await old.pass(); delete s.S.names;   // the wallet's copy is an earlier federation's; the look for earlier rounds is done
  s.fed.bal = 50_000n; s.fed.silent = true;
  const a = await s.open();
  for (let i = 0; i < 100 && !s.fed.asked; i++) await wait(50);
  assert.ok(s.fed.asked > 0, 'the move reads what lies there, and gets no answer');
  const went = await a.ask('place', { go: 'home' }); assert.equal(went.ok, true, went.why);
  s.fed.silent = false; s.fed.bal = START; await wait(250);
  const { mine } = await s.stake(a), base = s.fed.bal; s.settle(mine, true); s.at(10 * MIN);
  await a.pass(); await a.pass();
  assert.deepEqual([s.fed.bal - base >= PAYOUT, s.fed.paid], [true, [PAYOUT]], 'collected by the 60 s timer');
});

// kanban #7202: the time a stake may take to leave counts from the moment the lobby asked, not from when the wallet was ready: the lobby gives up after 90 s
test('#7202 a stake that waited for its turn and for the wallet\'s check, then for the seats, does not leave after the lobby gave up', async () => {
  const s = scene(), a = await s.open(); await a.pass();
  const slow = async (before, seats) => {
    globalThis.COMMITTEE_WAITS = { then: (ok) => { shift += seats; ok(); } };
    const asked = s.fund(a); shift += before;   // `before`: the place held, then the wallet's check
    try { return await asked; } finally { globalThis.COMMITTEE_WAITS = undefined; }
  };
  for (const [before, seats] of [[34_000, 58_000], [24_000, 40_000]]) {
    const no = await slow(before, seats); assert.equal(no.ok, false, `${before} ms before and ${seats} ms for the seats`); assert.match(no.why, /too long.*nothing was paid/);
    assert.equal(s.fed.sends.size, 0); assert.equal(s.fed.bal, START);
  }
  const ok = await slow(5_000, 40_000); assert.equal(ok.ok, true, ok.why);   // in time: it is paid
});

test('#7436 the stake came in, the pot is refused by the guardians: payoutTaken stays false', async () => {
  const s = scene();
  const make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const c = make(), r = c.refund.bind(c); c.refund = async (tx, ...x) => (tx === PAY_TX ? JSON.stringify({ accepted: false, stored_before: { contract_id: null, blocks_left: 0 }, error: 'try again' }) : r(tx, ...x)); return c; };
  const a = await s.open(), { mine } = await s.stake(a); s.settle(mine, true); s.S.handed = true; s.at(10 * MIN);
  const b = await s.open(); const out = [];
  for (let i = 0; i < 2; i++) { const g = await b.ask('collect', { contract: s.contractHex, order: 0 }); out.push([g.ok, g.collected, g.final, g.stakeOpen, g.payoutTaken, g.paid && g.paid.payoutMsat, g.why]); }
  assert.ok(!s.fed.paid.includes(PAYOUT)); assert.deepEqual(out.map((x) => x[4]), [false, false]);
});

test('#7436 another order of this round was won and collected (its ledger row), the pot of this order is refused: payoutTaken stays false', async () => {
  const s = scene();
  const make = globalThis.FED_CLIENT; globalThis.FED_CLIENT = () => { const c = make(), r = c.refund.bind(c); c.refund = async (tx, ...x) => (tx === PAY_TX ? JSON.stringify({ accepted: false, stored_before: { contract_id: null, blocks_left: 0 }, error: 'try again' }) : r(tx, ...x)); return c; };
  const a = await s.open(), { mine } = await s.stake(a); s.settle(mine, true); s.S.handed = true; s.at(10 * MIN);
  s.local.setItem(PL.ledgerKey((await import('../../arena-protocol/src/contracts.js')).decodeRoundContract(fromHex(s.contractHex)).federationId), JSON.stringify([{ atMs: 1, kind: 'winnings', msat: '190000', round: s.ridHex }]));
  const b = await s.open(); const out = [];
  for (let i = 0; i < 2; i++) { const g = await b.ask('collect', { contract: s.contractHex, order: 0 }); out.push([g.ok, g.collected, g.final, g.stakeOpen, g.payoutTaken, g.paid && g.paid.payoutMsat, g.why]); }
  assert.ok(!s.fed.paid.includes(PAYOUT)); assert.deepEqual(out.map((x) => x[4]), [false, false]);
});
