// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// frame-dues, the round's money collected: tab closed, taken back, handed back. The set-up and the stand-ins are in frame-dues-fixture.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pageCurve } from '../src/page-curve.js';
import { pocketLobby } from '../src/pocket-lobby.js';
import { encodeRoundContract } from '../../arena-protocol/src/contracts.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import {
  MIN, DAY, NODES, LOCK_TX, OTHER, SEED, START, STAKE, PAYOUT, wait, realNow, minutes, tabs, idb, scene, idOf, take, reopened, full,
} from './frame-dues-fixture.js';

for (const [when, ms] of [['10 minutes', 10 * MIN], ['3 days', 3 * DAY]]) {
  test(`won, the tab closed and the lobby opened again after ${when}: the payout is in the main wallet once, the row is gone`, async () => {
    const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.at(ms);
    const b = await s.open(); await b.pass(); await b.pass();
    assert.deepEqual([s.fed.bal - base, s.fed.paid], [PAYOUT, [PAYOUT]]); assert.deepEqual(s.rows(), []);
    const n = s.S.asked; await b.pass(); assert.equal(s.S.asked, n, 'nobody is asked for it any more');
  });
  test(`lost, opened again after ${when}: nothing arrives, the row is gone`, async () => {
    const s = scene(); await s.stake(await s.open()); const base = s.fed.bal; s.settle('02' + 'ac'.repeat(32), true); s.at(ms);
    const b = await s.open(); await b.pass(); assert.equal(s.fed.bal, base); assert.deepEqual(s.rows(), []);
  });
}
for (const named of [true, false]) test(`VOID, never settled${named ? '' : ', and no seat ever named the lock'}: the row waits for the lock's time, the stake comes back once, then the row goes`, async () => {
  const s = scene({ named }), { handed } = await s.stake(await s.open()), base = s.fed.bal;
  s.at(10 * MIN); await (await s.open()).pass(); assert.equal(s.fed.bal, base, 'not before the lock\'s time is over'); assert.ok(s.rows().length > 0, 'the row stays');
  s.at(3 * DAY); const b = await s.open(); await b.pass(); await b.pass();
  assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]); assert.equal(handed.ok, true, handed.why);
  s.at(8 * DAY); await (await s.open()).pass(); assert.deepEqual([s.fed.paid, s.rows()], [[STAKE], []]);
});
test('two tabs at once, and a lobby that asks beside them: the money arrives once', async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.at(10 * MIN);
  const [a, b] = [await s.open(), await s.open()]; await Promise.all([a.pass(), b.pass(), b.ask('collect', { contract: s.contractHex, order: 0 })]); await a.pass(); await b.pass();
  assert.deepEqual([s.fed.bal - base, s.fed.paid], [PAYOUT, [PAYOUT]]); assert.deepEqual(s.rows(), []);
});
test('a federation that cannot be read: the row stays, however old, and is collected later', async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.fed.down = true; s.at(30 * DAY);
  await (await s.open()).pass(); assert.equal(s.fed.bal, base); assert.ok(s.rows().length > 0);
  s.fed.down = false; s.at(31 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.equal(s.fed.bal - base, PAYOUT); assert.deepEqual(s.rows(), []);
});
test("nobody of the round's seats can be reached for a month: the row of a won round stays; another player on the device in between takes nothing away", async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); s.S.down = true; s.fed.held.delete(`${LOCK_TX}:0`); s.at(30 * DAY);
  await (await s.open()).pass(); assert.ok(s.rows().length > 0, 'silent seats are no word'); s.S.down = false;
  const kept = s.rows(); await (await s.open(OTHER)).pass(); assert.deepEqual(s.rows(), kept); assert.equal(s.fed.bal, base);
  s.at(31 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.rows()], [PAYOUT, []]);
});
test('the store has a bound: with no room for the row nothing is paid; the page gets no answer beyond yes or no, and a lock of another key is not kept', async () => {
  const { DUE_PREFIX, DUE_ROWS_MAX, frameDues } = await import('../src/frame-dues.js'), s = scene(), tab = await s.open();
  const who = `${DUE_PREFIX}${idOf(SEED).slice(0, 16)}.`; for (let i = 0; i < DUE_ROWS_MAX; i++) { s.local.setItem(`${who}${i.toString(16).padStart(64, '0')}.0`, '{}'); s.local.setItem(`${DUE_PREFIX}${'11'.repeat(8)}.${i}`, '{}'); }
  const no = await tab.ask('pocket.fund', { contract: s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  assert.equal(no.ok, false); assert.match(no.why, /nothing was paid/); assert.equal(s.fed.bal, START);
  s.local.removeItem(`${who}${'0'.repeat(64)}.0`); const { handed, raw } = await s.stake(tab);
  assert.deepEqual(Object.keys(handed).sort(), ['id', 'ok', 'proto']);
  assert.equal((await tab.ask('pocket.lock', { contract: s.contractHex, order: 1, lock: raw })).ok, false, 'order 1 has another round key');
  const full = { ...s.local, get length() { return s.local.length; }, setItem() { throw new Error('quota'); } }; assert.equal(frameDues({ storage: full, player: '11'.repeat(32) }).keep('ab'.repeat(32), 0, s.contractHex), false, 'a full browser');
});
test('the lobby hands the entry\'s lock to the frame right after it is made, with functions its bundle has, and an entry never fails on it', async () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), bundle = readFileSync(new URL('../tools/bundle.js', import.meta.url), 'utf8');
  const a = page.indexOf("            if (window.ARENA_POCKET && player.framed) Promise"), code = page.slice(a, page.indexOf('\n            // ', a)); assert.ok(a > page.indexOf('const made = await ARENACLIENT.lockStake('));
  for (const [, f] of code.matchAll(/ARENACLIENT\.(\w+)/g)) assert.match(bundle, new RegExp(`\\b${f}: ${f}\\b`), f);
  const got = [], run = (lock) => new Function('window', 'ARENACLIENT', 'player', 'named', 'vault', code)({ ARENA_POCKET: { lock } }, { toHex: String, fromHex: String, encodeRoundContract: () => 'cc', savedLockRaw: () => 'raw' }, { framed: true, order: 2 }, {}, () => null);
  run(async (...x) => { got.push(x); }); run(() => { throw new Error('gone'); }); await wait(5); assert.deepEqual(got, [['cc', 2, 'raw']]);
});

// kanban #5414: THE NOTES OF A POCKET NOBODY TOOK
test('#5414 the answer comes after the lobby gave up: the notes are back in the main wallet by themselves, and the round can be paid again', async () => {
  const s = scene(), a = await s.open(); s.fed.sending = async () => { shift += 100_000; }; const late = await s.fund(a); assert.equal(late.ok, true, late.why); s.fed.sending = null;
  assert.equal(s.fed.bal, START - 120_000n); await a.pass(); assert.equal(s.fed.bal, START - 120_000n, 'not while a lobby may still take them');
  shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START, 'back'); await a.pass(); assert.equal(s.fed.bal, START, 'once');
  const again = await s.fund(a); assert.equal(again.ok, true, again.why); assert.equal(s.fed.bal, START - 120_000n);
});
for (const [name, took, confirmed, back] of [['before the lobby took the notes', false, false, true], ['after it took them, not yet confirmed', true, false, false], ['after it confirmed them', true, true, false]]) test(`#5414 the tab closed ${name}: the next frame ${back ? 'takes them back' : 'moves nothing'}`, async () => {
  const s = scene(), a = await s.open(), got = await s.fund(a); assert.equal(got.ok, true, got.why);
  if (took) s.fed.notes.delete(got.ecash); if (confirmed) assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true);
  s.at(4 * MIN); const b = await s.open(); await b.pass(); assert.equal(s.fed.bal, back ? START : START - 120_000n); assert.equal(s.fed.taken.size, confirmed ? 0 : 1);
  assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.')), 'no notes are left lying');
});
test('#5414 no room for the notes after the send: the wallet names them by the send, and they come back', async () => {
  const s = scene(), a = await s.open(), set = s.local.setItem; s.local.setItem = (k, v) => { if (String(v).includes('notes:')) throw new Error('quota'); set(k, v); };
  assert.equal((await s.fund(a)).ok, true); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START);
});
test('#5414 no funding is started that cannot end in time: a wallet still being restored says so at once, a slow one pays nothing', async () => {
  const s = scene(); let restored; globalThis.FED_RESTORED = new Promise((ok) => { restored = ok; }); const a = await s.open(), t = realNow(), no = await s.fundOnce(a);
  assert.equal(no.ok, false); assert.match(no.why, /being restored on this device/); assert.ok(realNow() - t < 1000); restored(); await wait(100);
  s.S.slow = 70_000; const slow = await s.fund(a); assert.equal(slow.ok, false); assert.match(slow.why, /too long.*nothing was paid/); assert.equal(s.fed.bal, START); assert.equal(s.fed.sends.size, 0);
  const ok = await s.fund(a); assert.equal(ok.ok, true, ok.why);
});

// kanban #7202: the time and the entry's close are looked at again after the wait for the ticket's lock, which a take-back of an earlier send holds as long as its wallet call takes
for (const [name, openMs, held] of [['the lobby gave up', 5 * MIN, 70_000], ["the round's entry closed", 150_000, 30_000]]) test(`#7202 a stake waits for the take-back of the same ticket until ${name}: it is not sent`, async () => {
  const s = scene({ openMs }), a = await s.open(); s.fed.sending = async () => { throw new Error('stalled'); }; assert.equal((await s.fund(a)).ok, false); s.fed.sending = null;
  let release, holds; const stalled = new Promise((ok) => { release = ok; }), held1 = new Promise((ok) => { holds = ok; }); s.fed.receiving = () => { holds(); return stalled; };
  shift += 130_000; await a.pass(); await held1;   // the take-back holds the ticket's lock
  let got = null; const asked = s.fund(a).then((r) => { got = r; return r; });
  while (!got && !(await navigator.locks.query()).pending.some((l) => l.name.startsWith('arena-pocket-ticket-'))) await wait(20);
  assert.equal(got, null, 'the second ask waits for that lock');
  shift += held; s.fed.receiving = null; release(); const no = await asked;
  assert.equal(s.fed.sends.size, 1, 'sendEcash was not called again'); assert.equal(no.ok, false); assert.match(no.why, /too long.*nothing was paid/); assert.equal(s.fed.bal, START, 'the first notes are back');
  if (openMs > 150_000) { const again = await s.fund(a); assert.equal(again.ok, true, again.why); }   // the refusal left the ledger's ticket free
});
for (const blocked of [false, true]) test(`#5414 a second account signs in on the same browser${blocked ? ' (cookies kept from the frame)' : ''}: the frame is his, before any ask is answered; pockets and tickets stay with their player`, async () => {
  const s = scene(); globalThis.indexedDB = idb; const a = await s.open(SEED, {}); assert.equal((await a.ask('hello')).player, idOf(SEED)); assert.equal((await s.fund(a)).ok, true);
  const b = await s.open(OTHER, { blocked, after: 60, now: true }); let early = null; b.ask('hello').then((x) => { early = x; }); await wait(300); assert.equal(early, null, 'nobody answers before the hand-over was read');
  assert.equal((await b.ask('hello')).player, idOf(OTHER)); assert.deepEqual((await b.ask('pockets')).pockets, []); assert.equal((await s.fund(b)).ok, true, 'his own pocket of the same round');
  assert.equal((await (await s.open(OTHER, { blocked: true })).ask('hello')).player, idOf(OTHER), 'kept from now on');
  const back = await s.open(SEED, { blocked }); assert.equal((await back.ask('hello')).player, idOf(SEED)); assert.equal((await back.ask('pockets')).pockets.length, 1);
});
test('#5414 a hand-over the frame cannot open: it does not run the account it kept, it asks for the player\'s tap', async () => {
  const s = scene(); globalThis.indexedDB = idb; await s.open(SEED, {}); const b = await s.open(OTHER, { key: 'dd'.repeat(32), blocked: true, now: true }); let got = null; b.ask('hello').then((x) => { got = x; }); await wait(400);
  assert.equal(got, null); assert.equal(b.told.at(-1).needsTap, true); assert.ok(!b.told.some((m) => m.paired));
});
test('#5414 the lobby gave up before the answer came: no money is out of both wallets, and it is told nothing was funded', async () => {
  const s = scene(), a = await s.open(); s.fed.sending = () => wait(700); const r = await a.lobby(400).fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(r.ok, false);
  await wait(800); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START);
});
test('#5841 the answer comes after the lobby gave up: handed back at once, not after minutes; paid back once; the round is funded again, and that stake is not taken back', async () => {
  const s = scene(), a = await s.open(), lobby = a.lobby(400); s.fed.sending = () => wait(700); assert.equal((await lobby.fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) })).ok, false);
  await wait(600); assert.equal(s.fed.bal, START, 'no minute went by, and no pass of the frame'); assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.')), 'nothing is left to be taken back');
  s.fed.sending = null; const again = await lobby.fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(again.ok, true, again.why); await wait(50); assert.equal(s.fed.bal, START - 120_000n);
  shift += 130_000; await a.pass(); await a.pass(); assert.equal(s.fed.bal, START - 120_000n);
});
test('#5841 the frame took the notes back by itself first, and the late answer is handed back behind it: once', async () => {
  const s = scene(), a = await s.open(), got = await s.fund(a); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START);
  const r = await a.ask('pocket.return', { round: s.ridHex, ecash: got.ecash, session: 'ab'.repeat(32) }); assert.equal(r.ok, true, r.why); assert.equal(s.fed.bal, START); assert.equal((await s.fund(a)).ok, true);
});
for (const tabs of [1, 2]) test(`#5841 handed back and taken back in the same moment, ${tabs === 1 ? 'in one frame' : 'in two tabs'}: the sats once, no reading back in full, the round funded again, and the new stake keeps its way back`, async () => {
  const s = scene(), a = await s.open(), got = await s.fund(a), b = tabs === 1 ? a : await s.open(), n = globalThis.FED_RECOVERED; s.fed.apart = true; s.fed.receiving = () => wait(60); shift += 130_000;
  const back = (t) => t.ask('pocket.return', { round: s.ridHex, ecash: got.ecash, session: 'ab'.repeat(32) }), [r] = await Promise.all([back(a.here()), b.pass()]); assert.equal(r.ok, true, r.why); await wait(100);
  assert.equal(s.fed.bal, START); assert.equal(globalThis.FED_RECOVERED, n, 'nothing is read back'); assert.equal((await a.ask('hello')).restoring, null);
  s.fed.receiving = null; const again = await s.fund(a); assert.equal(again.ok, true, again.why); const kept = () => s.local.keys().filter((k) => k.startsWith('arena.wallet.sent.')).map((k) => s.local.getItem(k)).join(); assert.ok(kept().includes(again.ecash));
  await back(b.here()); a.here(); assert.ok(kept().includes(again.ecash), 'the old notes a second time touch nothing of the new stake'); if (tabs === 1) assert.equal((await a.ask('pockets')).pockets[0].state, 'funded', 'nor its pocket'); assert.equal(globalThis.FED_RECOVERED, n); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START, 'and nobody took the new notes: they come back too');
});
test('#5841 the frame was loaded again after it had funded, and only then the late answer is handed back: taken, once, and the round is free', async () => {
  const s = scene(), got = await s.fund(await s.open()), b = await s.open(), r = await b.ask('pocket.return', { round: s.ridHex, ecash: got.ecash, session: 'ab'.repeat(32) }); assert.equal(r.ok, true, r.why); assert.equal(s.fed.bal, START);
  shift += 130_000; await b.pass(); assert.equal(s.fed.bal, START); assert.equal((await s.fund(b)).ok, true);
});
test('#5414 funded in time: the lobby confirms the notes, and they are never taken back', async () => {
  const s = scene(), a = await s.open(), r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(r.ok, true, r.why); await wait(50);
  assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.'))); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START - 120_000n);
});
test('#6972 the lobby\'s "I have the notes" is lost: said again until the frame has answered, so nothing is taken back and nothing read back; an answer ends it', async () => {
  const s = scene(), a = await s.open(), n = globalThis.FED_RECOVERED, client = a.client(), real = client.taken, pauses = []; let asked = 0;
  client.taken = (...x) => { asked += 1; return asked === 1 ? Promise.resolve({ ok: false, why: 'the wallet did not answer' }) : asked === 2 ? Promise.reject(new Error('gone')) : real(...x); };
  const lobby = pocketLobby({ client, sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify, sleep: async (ms) => { pauses.push(ms); } });
  const r = await lobby.fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); assert.equal(r.ok, true, r.why); await wait(100); assert.deepEqual([asked, pauses], [3, [2000, 5000]]);
  assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.sent.'))); shift += 130_000; await a.pass(); assert.equal(s.fed.bal, START - 120_000n); assert.equal(globalThis.FED_RECOVERED, n); assert.equal((await a.ask('hello')).restoring, null);
});
test('#6972 a frame that never answers is not asked for ever, one that knows no such ask is asked once', async () => {
  for (const [why, times] of [['the wallet did not answer: it was loaded again', 6], ['no such ask: pocket.taken', 1]]) { const s = scene(), a = await s.open(), client = a.client(); let asked = 0; client.taken = async () => { asked += 1; return { ok: false, why }; };
    assert.equal((await pocketLobby({ client, sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify, sleep: async () => {} }).fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) })).ok, true); await wait(50); assert.equal(asked, times); }
  const late = scene(), b = await late.open(), client = b.client(); let asked = 0; client.taken = async () => { asked += 1; shift += 70_000; return { ok: false, why: 'the wallet did not answer' }; };
  assert.equal((await pocketLobby({ client, sessionSeedHex: '05'.repeat(32), curve: pageCurve, verify: pageCurve.verify, sleep: async () => {} }).fund({ contractHex: late.contractHex, needMsat: 120000n, receive: take(late) })).ok, true); await wait(50); assert.equal(asked, 2, 'not after the frame\'s own two minutes');
});
test('#5414 notes already spent at another node: not funded, the player is told, the wallet is read back once and pays nothing meanwhile, and no second pocket goes out for the round', async () => {
  const s = scene(), a = await s.open(), n = globalThis.FED_RECOVERED; s.fed.sending = async () => { s.fed.notes.clear(); };
  const r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); s.fed.sending = null;
  assert.equal(r.ok, false); assert.match(r.why, /used elsewhere and is being restored here now: nothing was staked/); assert.ok(r.why.length <= 140);
  assert.match((await s.fundOnce(a)).why, /being restored/); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n + 1, 'read back once');
  assert.match((await s.fund(a)).why, /already funded/, 'the frame cannot tell them from notes the page took'); assert.equal(s.fed.sends.size, 1);
});
test('#5414 with the pocket on, the lobby merges old pockets only, never a main phrase kept at the node', () => {
  const page = readFileSync(new URL('../../../src/arena-ui/index.html', import.meta.url), 'utf8'), line = page.split('\n').find((l) => l.includes('const phrases = kept.filter(')), kept = [{ hex: 'aa'.repeat(32), from: 'imported' }, { hex: 'bb'.repeat(32), from: 'pocket' }, { hex: 'cc'.repeat(32) }];
  const of = (pocket) => new Function('kept', 'window', `${line}; return phrases.map((x) => x.hex.slice(0, 2)).join(' ');`)(kept, { ARENA_POCKET: pocket }); assert.equal(of({}), 'bb'); assert.equal(of(null), 'aa bb cc');
});
for (const kind of ['saved', 'intent']) test(`#5414 the tab closed in the lock (${kind}), before the frame was handed it, and no seat names it: the next lobby hands it over, and the stake comes back after its time`, async () => {
  const s = scene({ named: false }), { raw, vault } = await s.stake(await s.open(), false), base = s.fed.bal, [key] = vault.keys().filter((k) => k.startsWith('arena.lock.saved.')), j = JSON.parse(raw);
  if (kind === 'intent') { vault.removeItem(key); vault.setItem(key.replace('.saved.', '.intent.'), JSON.stringify({ atMs: 1, txid: j.outpoint.txid, body: j.body, claimPk: j.fields.claimPk, refundPk: j.fields.refundPk, outputs: [{ role: 'stake', outIdx: 0, amountMsat: j.fields.amountMsat, expiration: j.fields.expiration }] })); }
  s.at(10 * MIN); await reopened(s, await s.open(), vault); s.at(3 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]);
  s.at(8 * DAY); await (await s.open()).pass(); assert.deepEqual(s.rows(), []);
});
test('#5414 one listed seat says there is no settlement: the row of a won round stays, and is collected when the seats are heard', async () => {
  const s = scene(), { mine } = await s.stake(await s.open()), base = s.fed.bal; s.settle(mine, true); const is = s.S.settled; s.S.settled = null; s.at(8 * DAY);
  await (await s.open(SEED, null, [NODES[1]])).pass(); assert.ok(s.rows().length > 0); s.S.settled = is; const b = await s.open(); await b.pass(); await b.pass(); assert.equal(s.fed.bal - base, PAYOUT);
});

test('#5414 an open deposit holds the read-back up until it is claimed or its invoice is over: its claim lives in the store the read-back empties', async () => {
  const { decodeBolt11 } = await import('../../arena-protocol/src/bolt11.js'), row = (s, atMs) => { const fed = toHex(s.contract.federationId), k = `arena.deposit.pending.${fed}.${'0d'.repeat(32)}`; s.local.setItem(k, JSON.stringify([{ operation: '0d'.repeat(32), atMs, invoice: 'lntb-kept', msat: '1000000' }])); return k; };
  const refused = async (s, a) => { s.fed.sending = async () => { s.fed.notes.clear(); }; const r = await a.lobby().fund({ contractHex: s.contractHex, needMsat: 120000n, receive: take(s) }); s.fed.sending = null; assert.match(r.why, /being restored/); };
  const s = scene(), a = await s.open(), n = globalThis.FED_RECOVERED, k = row(s, Date.now()); await refused(s, a); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n, 'not read back under the open deposit');
  assert.match((await a.ask('deposit', { msat: '5000' })).why, /still have an open invoice over 1000 sat/, 'no second one of another amount'); assert.equal((await a.ask('deposit', { msat: '1000000' })).invoice, 'lntb-kept', 'the open one is shown again');
  // paid play goes on meanwhile; a spent note is refused again and stakes nothing, and every sat of this wallet is there after the read-back
  assert.equal((await a.ask('balance')).ok, true); const next = { ...s.contract, stakeMsat: s.contract.stakeMsat, entryCloseMs: s.contract.entryCloseMs - 1000n }, hex2 = toHex(encodeRoundContract(next)); s.also(next);
  s.fed.sending = async () => { s.fed.notes.clear(); }; const again = await a.lobby().fund({ contractHex: hex2, needMsat: 120000n, receive: take(s) }); s.fed.sending = null; assert.equal(again.ok, false); assert.match(again.why, /nothing was staked/); assert.ok(!s.local.keys().some((x) => x.startsWith('arena.wallet.sent.')));
  s.local.removeItem(k); await a.pass(); await wait(3600); assert.equal(globalThis.FED_RECOVERED, n + 1, 'claimed: read back then');
  const t = scene(), b = await t.open(), m = globalThis.FED_RECOVERED; row(t, Date.now() - 80 * MIN); await refused(t, b); await wait(3600); assert.equal(globalThis.FED_RECOVERED, m + 1, 'a row of an invoice long over holds nothing'); assert.equal((await t.fund(b)).restoring, undefined);
  assert.equal(decodeBolt11('lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp').expirySecs, 60);
});
test('#5414 an entry paid from sats the lobby still held (no pocket funded), its first lock hand-over lost: the frame has its row from the key on, and the stake comes back', async () => {
  const s = scene({ named: false }), { raw, vault } = await s.stake(await s.open(), false), base = s.fed.bal; for (const k of s.local.keys()) if (k.startsWith('arena.wallet.due.')) s.local.removeItem(k);   // as if nothing was funded
  const a = await s.open(); assert.equal((await a.ask('pocket.key', { contract: s.contractHex, order: 0 })).ok, true); assert.ok(raw); s.at(10 * MIN); await reopened(s, await s.open(), vault);
  s.at(3 * DAY); const b = await s.open(); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal - base, s.fed.paid], [STAKE, [STAKE]]);
});
