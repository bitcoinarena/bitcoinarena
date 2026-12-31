// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// frame-dues, a wallet used at several places, too few seats, second orders. The set-up and the stand-ins are in frame-dues-fixture.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageCurve } from '../src/page-curve.js';
import { toHex, fromHex } from '../../arena-protocol/src/hash.js';
import { NETWORK_ID_TESTNET4 } from '../../arena-protocol/src/genesis-ids.js';
import { refundKeyOf } from '../../arena-protocol/src/stake-lock.js';
import { inviteForGuardians } from '../../arena-node/src/invite.js';
import {
  MIN, DAY, SEATS, NODES, OTHER, SEED, START, PAYOUT, wait, whenRead, storageOf, disk, scene, take, full, roundKeyOf, SAID, OTHER_FED, OTHER_ID,
  farAway, withRelay, bal, useAt, readsAtOpen, pair, fundWhenRead, alone, last, there,
} from './frame-dues-fixture.js';

test('#7202 a hand-over names another federation: the wallet stays where its sats are, the round entered before still pays, and it goes on in the other one only when it is empty', async () => {
  const s = scene(), home = toHex(s.contract.federationId), a = await s.open(), { mine } = await s.stake(a), base = s.fed.bal; s.settle(mine, true); s.at(10 * MIN); s.S.names = OTHER_FED;
  const b = await s.open(); await b.pass(); assert.equal(globalThis.FED_ID, home); assert.equal(s.fed.bal - base, PAYOUT, 'the payout is there'); const bal = await b.ask('balance'); assert.deepEqual([bal.ok, bal.mainMsat, bal.federation], [true, String(base + PAYOUT), home], bal.why);
  await b.pass(); assert.equal((await b.ask('balance')).federation, home, 'sats are left'); assert.deepEqual(s.fed.paid, [PAYOUT]);
  s.fed.stuck = true; await b.pass(); assert.equal((await b.ask('balance')).federation, home, 'no gateway answers: nothing can leave just now, and it is not empty');
  s.fed.bal = 40_000n; await b.pass(); await wait(200); assert.equal((await b.ask('balance')).federation, home, 'the rounds of his other browsers were not looked for yet: one of them may still pay here');
  await SAID(b)(); await b.pass(); await wait(200); assert.equal((await b.ask('balance')).federation, OTHER_ID, 'nothing is left'); assert.equal(globalThis.FED_ID, OTHER_ID);
  const c = await s.open(); assert.equal((await c.ask('balance')).federation, OTHER_ID, 'and it stays there');
});
test('#7202 an empty wallet with a round still open does not leave: the payout comes first', async () => {
  const s = scene(), home = toHex(s.contract.federationId), a = await s.open(), { mine } = await s.stake(a); s.fed.bal = 0n; s.S.names = OTHER_FED; const b = await s.open(); await b.pass(); await b.pass(); assert.equal((await b.ask('balance')).federation, home);
  s.settle(mine, true); s.at(10 * MIN); await b.pass(); await b.pass(); assert.deepEqual([s.fed.bal, (await b.ask('balance')).federation], [PAYOUT, home]);
});
test('#7202 a node he was not at yet: the frame opens where the login page knows his sats are, a new wallet where new money goes', async () => {
  const s = scene(), home = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]); s.S.names = OTHER_FED;
  const b = await s.open(SEED, { before: home }, NODES, storageOf()); assert.equal((await b.ask('balance')).federation, toHex(s.contract.federationId));
  const c = await s.open(OTHER, { made: Date.now() }, NODES, storageOf()); assert.equal((await c.ask('balance')).federation, OTHER_ID);
});
test('#7202 lost device, the round won in an earlier federation: the empty wallet goes there by itself, has the payout once, and comes back when it is spent', async () => {
  const { s, home, at, pass, asked } = await farAway(); await pass(); assert.equal(await at(), home); await pass(); assert.deepEqual([s.fed.paid, s.fed.bal, asked[0]], [[PAYOUT], PAYOUT, home]);
  await pass(); assert.equal(await at(), home, 'his winnings are here'); s.fed.bal = 0n; await pass(); assert.equal(await at(), OTHER_ID); await pass(); await pass(); assert.deepEqual([await at(), s.fed.paid], [OTHER_ID, [PAYOUT]], 'and it stays');
});
test('#7202 lost device, a round in an earlier federation while sats lie in this one: named with its amount and what to do, nothing is left behind; it goes once they are out', async () => {
  const { s, home, b, at, pass } = await farAway({ sat: 5_000_000n }); await pass(); assert.equal(await at(), OTHER_ID); const { note } = await b.ask('balance'); assert.match(String(note), /100 sat, is in another federation.*withdraw/); assert.doesNotMatch(String(note), /where you used it last/); assert.deepEqual(s.fed.paid, []);
  s.fed.bal = 0n; await pass(); await pass(); assert.deepEqual([await at(), s.fed.paid], [home, [PAYOUT]]);
});
test('#7202 the earlier federation does not answer: the wallet does not stay shut in it, keeps the round and tries again hours later', async () => {
  const { s, home, disk, b, at, pass } = await farAway(); s.fed.down = true; await pass(); assert.equal(await at(), home); shift += 31 * MIN; await pass(); assert.equal(await at(), OTHER_ID, 'back where he can play'); assert.ok(disk.keys().some((k) => k.startsWith('arena.wallet.due.') && k.includes(s.ridHex)), 'the round is kept');
  shift += 60 * MIN; await pass(); assert.equal(await at(), OTHER_ID); s.fed.down = false; shift += 6 * 60 * MIN; await SAID(b)(); await pass(); await pass(); assert.deepEqual([await at(), s.fed.paid], [home, [PAYOUT]]);
});
test('#7202 a wallet that would go on looks once more for rounds of other browsers when the last look is an hour old: one that ended since pays first', async () => {
  const s = scene({ network: NETWORK_ID_TESTNET4 }), home = toHex(s.contract.federationId); await s.stake(await s.open(), true); const lock = s.S.lock; s.S.lock = null; /* it runs: no seat lists it yet */ s.S.names = OTHER_FED; const disk = storageOf(), b = await s.open(SEED, { before: inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]) }, NODES, disk); await SAID(b)();
  s.S.lock = lock; s.settle(toHex(refundKeyOf(roundKeyOf(s))), true); s.fed.bal = 0n; s.at(60 * MIN); await b.pass(); await wait(200); assert.equal((await b.ask('balance')).federation, home, 'not on an old look');
  await SAID(b)(); await wait(300); await b.pass(); assert.deepEqual([s.fed.paid, (await b.ask('balance')).federation], [[PAYOUT], home]);
});

// kanban #6019: THE FIRST POINT OF A WALLET MADE JUST NOW
test('#6019 a wallet made just now asks the federation how long its history is and keeps that as its first point; one that is read back does not', async () => {
  for (const made of [true, false]) {
    const s = scene(), old = globalThis.WebSocket, base = globalThis.FED_CLIENT; s.S.names = inviteForGuardians(s.contract.federationId, Array.from({ length: 7 }, (_, i) => ({ peer: i, url: `wss://g${i}.example` })));
    globalThis.FED_CLIENT = () => Object.assign(base(), { guardians: async () => JSON.stringify({ guardians: 7, threshold: 5 }) });
    globalThis.WebSocket = class extends old { constructor(url) { super(url); this.guardian = /g\d\.example/.test(url); } send(t) { if (!this.guardian) return super.send(t); const m = JSON.parse(t), mint = m.method.startsWith('module_1_'); setTimeout(() => this.onmessage && this.onmessage({ data: JSON.stringify({ id: m.id, ...(mint ? { result: m.method.endsWith('count') ? 1_600_000 : 'ab'.repeat(32) } : { error: 'no' }) }) }), 0); } };
    try { await s.open(OTHER, made ? { made: Date.now() } : { made: Date.now() - DAY }); await wait(300); } finally { globalThis.WebSocket = old; }
    const k = s.local.keys().find((x) => x.startsWith('arena.wallet.point.')); assert.equal(!!k, made); if (made) assert.equal((await import('../src/restore-point.js')).pointOfText(s.local.getItem(k)).n, 1_590_000);
  }
});
test('#7593 a node\'s copy, opened again after the wallet was used at another node: read on before its number is said; not used elsewhere, it opens as it is', () => withRelay(async (R) => {
  const s = scene(), two = storageOf(), n = () => globalThis.FED_RECOVERED, a = await s.open(); assert.equal(await bal(a), String(START)); await wait(100); const first = n();
  const again = await s.open(); assert.equal(await bal(again), String(START)); assert.equal(n(), first, 'nobody else used it: nothing is read'); await s.fund(again); assert.equal((await again.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true); await wait(150);
  const own = await s.open(); await bal(own); assert.equal(n(), first, 'its own use is no reason either');
  const b = await s.open(SEED, null, NODES, two); await bal(b); await wait(150); const other = n(); assert.ok(other > first, 'the first time there it is read back in full');
  const back = await s.open(); assert.equal(await bal(back), String(s.fed.bal)); assert.equal(n(), other + 1, 'read on once'); await wait(150);
  const still = await s.open(); await bal(still); assert.equal(n(), other + 1, 'and then it is the newest one');
}));
test('#7593 the relay does not answer: the copy is read on rather than an old number said as true, and what it could not tell is told later', () => withRelay(async (R) => {
  const s = scene(), n = () => globalThis.FED_RECOVERED; await bal(await s.open()); await wait(100); const was = n(); R.silent = true; const b = await s.open(); await wait(3300); assert.equal(await bal(b), String(START)); assert.equal(n(), was + 1);
  assert.ok(s.local.keys().some((k) => k.startsWith('arena.wallet.untold.'))); R.silent = false; const c = await s.open(); await bal(c); await wait(200); assert.ok(!s.local.keys().some((k) => k.startsWith('arena.wallet.untold.'))); const m = n(); await bal(await s.open()); assert.equal(n(), m);
}));
test('#7593 two places open at once: the one left behind says so beside its number, and reads nothing behind the other\'s back', () => withRelay(async (R) => {
  const s = scene(), a = await s.open(); await bal(a); await wait(100); const b = await s.open(SEED, null, NODES, storageOf()); await bal(b); await s.fund(b.here()); await wait(150); const n = globalThis.FED_RECOVERED;
  a.here(); await a.pass(); await wait(100); const r = await a.ask('balance'); assert.match(String(r.note), /used at another place/); assert.equal(globalThis.FED_RECOVERED, n);
}));
test('#7593 used at one place, then at another that has not read it: its name is not lost under the other\'s, and both are read on', () => withRelay(async () => {
  const { s, one, two, a, b } = await pair(); await useAt(s, a); await useAt(s, b); assert.match(String((await b.ask('balance')).note), /used at another place/);
  await useAt(s, b); assert.equal(await readsAtOpen(s, two), 1, 'the second use hides it no more than the first'); assert.equal(await readsAtOpen(s, two), 0, 'once'); assert.equal(await readsAtOpen(s, one), 1);
}));
test('#7593 a player\'s rounds at one place write one record, not one each', () => withRelay(async (R) => {
  const { s, a } = await pair(); let writes = 0; const set = R.kept.set.bind(R.kept); R.kept.set = (...x) => { writes += 1; return set(...x); };
  for (let i = 0; i < 4; i++) await useAt(s, a); assert.equal(writes, 1);
}));
test('#7593 used at one place while the other is still reading: the reader\'s name was there before it began, so that use is told, and read the next time', () => withRelay(async (R) => {
  const { s, two, a } = await pair(); await useAt(s, a); let done; for (const k of two.keys().filter((x) => x.startsWith('arena.wallet.last.'))) two.setItem(k, String(s.fed.bal));   // B's old number is by chance the one of now: nothing else makes it leave its name
  globalThis.FED_RESTORED = new Promise((ok) => { done = ok; }); const b = await s.open(SEED, null, NODES, two); await wait(400);   // B reads, and is held in it
  await useAt(s, a); globalThis.FED_RESTORED = null; done(); await bal(b); await wait(250); assert.match(String((await b.here().ask('balance')).note), /used at another place/); assert.equal(await readsAtOpen(s, two), 1); assert.equal(await readsAtOpen(s, two), 0);
  let writes = 0; const set = R.kept.set.bind(R.kept); R.kept.set = (...x) => { writes += 1; return set(...x); }; for (let i = 0; i < 3; i++) { a.here(); await a.pass(); await wait(100); b.here(); await b.pass(); await wait(100); } assert.equal(writes, 0, 'open pages tell each other nothing new');
}));
test('#5414 a win the frame collects by itself is told at once, and one its tab was closed over at the next open', () => withRelay(async () => {
  for (const how of ['told', 'closed']) {
    const { s, one, two, a } = await pair(); a.here(); const { mine } = await s.stake(a); assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session: 'ab'.repeat(32) })).ok, true); await a.ask('balance'); await wait(200); await readsAtOpen(s, two);
    if (how === 'told') { s.settle(mine, true); s.at(10 * MIN); a.here(); await a.pass(); await wait(250); assert.ok(s.fed.paid.includes(PAYOUT)); }
    else { s.fed.bal += 7000n; await bal(await s.open(SEED, null, NODES, one)); await wait(250); }
    assert.equal(await readsAtOpen(s, two), 1, how);
  }
}));
test('#5414 the frame says at the relay that its wallet runs on a pocket, once, and again until it is kept; the wallet\'s own page never does', () => withRelay(async (R) => {
  const { pocketWord } = await import('../src/wallet-point.js'), word = () => pocketWord({ curve: pageCurve, WebSocketImpl: R.Socket, readMs: 200 }), seed = fromHex(SEED);
  assert.equal(await word().says(seed), 'none'); R.silent = true; assert.equal(await word().says(seed), null, 'no answer is not "none"');
  const s = scene(), a = await s.open(); await wait(3300); R.silent = false; assert.equal(await word().says(seed), 'none'); a.here(); for (let i = 0; i < 40 && await word().says(seed) !== 'runs'; i++) await a.pass(); assert.equal(await word().says(seed), 'runs');
  assert.equal(await word().says(fromHex(OTHER)), 'none', 'another wallet'); const n = R.kept.size; await s.open(SEED, null, NODES, storageOf()); await wait(200); assert.equal([...R.kept.keys()].length, n + 0, 'one record a wallet');
}));
test('#7202 "My wallet" after a move is told both federations: it opens in the old one, and goes on once that is empty', async () => {
  const s = scene(), home = toHex(s.contract.federationId), old = inviteForGuardians(s.contract.federationId, [{ peer: 0, url: 'wss://guardian.example' }]), { pairedMessage } = await import('../src/wallet-frame.js'); s.S.names = OTHER_FED;
  const m = pairedMessage({ seedHex: SEED, nodes: NODES, federation: OTHER_FED, before: old }); assert.equal(m.before, old);
  const b = await s.open(SEED, { before: m.before }, NODES, storageOf()); assert.equal((await b.ask('balance')).federation, home); s.fed.bal = 0n; await SAID(b)(); await b.pass(); await wait(250); assert.equal((await b.ask('balance')).federation, OTHER_ID);
});
test('#7202 the lobby still holds sats of a pocket in the wallet\'s federation: the wallet waits for them; few sats that cannot go along are named', async () => {
  const s = scene(), home = toHex(s.contract.federationId); await s.open(); s.S.names = OTHER_FED; const b = await s.open(); s.fed.bal = 40_000n; s.fed.stuck = true;
  await SAID(b)(); await b.ask('balance', { holds: [home] }); await b.pass(); assert.equal((await b.ask('balance', { holds: [home] })).federation, home, 'they are on their way back');
  await b.ask('balance', { holds: [OTHER_ID] }); await b.pass(); await wait(200); const r = await b.ask('balance'); assert.equal(r.federation, OTHER_ID); assert.match(String(r.note), /40 sat stayed behind/);
  shift += 8 * DAY; assert.doesNotMatch(String((await b.ask('balance')).note), /stayed behind/);
});
test('#7202 a browser new to a wallet that may lie in another federation says so beside the number; one that has opened it before does not', async () => {
  const s = scene(), b = await s.open(SEED, { elsewhere: true }, NODES, storageOf()); assert.match(String((await b.ask('balance')).note), /new to your wallet.*another federation/);
  const c = scene(); await c.open(); const d = await c.open(SEED, { elsewhere: true }); assert.doesNotMatch(String((await d.ask('balance')).note), /new to your wallet/);
});

// kanban #6409, #7020: TOO FEW SEATS AT THE FIRST TRY (a roll; the node he plays at never signs): the second one completes it, or says what still can
test('#6409 four seats sign, one more comes back: the same ticket is asked for again and stands; a frame opened anew does the same', async () => {
  for (const anew of [false, true]) { const s = scene(); let a = await s.open(); s.S.off = [5, 6]; const no = await s.fund(a); assert.equal(no.ok, false); assert.match(no.why, /signed by 4 of the round's seats, 5 are needed/); assert.equal(s.fed.sends.size, 0, 'nothing was paid');
    s.S.off = [6]; s.at(20_000); if (anew) a = await s.open(); const r = await s.fund(a); assert.equal(r.ok, true, r.why); assert.equal(s.fed.sends.size, 1); }
});
test('#7020 the first ticket is too old when enough seats are back: a round open for long goes on under the next order, one tap later; a short one says so and uses up no place', async () => {
  const { pocketNext, pocketOrder } = await import('../src/pocket-lobby.js'), { POCKET_TRY_NEXT } = await import('../src/wallet-frame.js');
  const late = async (openMs) => { const s = scene({ openMs }); const a = await s.open(); s.S.off = [5, 6]; assert.equal((await s.fund(a)).ok, false); s.S.off = []; s.at(3 * MIN); return { s, a, r: await s.fund(a) }; };
  const day = await late(8 * 60 * MIN); assert.deepEqual([day.r.ok, day.r.next, day.r.why], [false, true, POCKET_TRY_NEXT]); assert.equal(day.s.fed.sends.size, 0);
  const tab = storageOf(); assert.equal(pocketNext(tab, day.s.ridHex, 0, day.r.why), POCKET_TRY_NEXT); const order = pocketOrder(tab, day.s.ridHex, 0); assert.equal(order, 1);
  const got = await day.a.ask('pocket.fund', { contract: day.s.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order }); assert.equal(got.ok, true, got.why); assert.equal(got.order, 1); assert.equal(day.s.fed.sends.size, 1);
  const lost = scene({ openMs: 8 * 60 * MIN }), l = await lost.open(); lost.S.off = [5, 6]; await lost.fund(l); lost.S.off = []; lost.at(3 * MIN); const gone = await (await lost.open(SEED, null, NODES, storageOf())).ask('pocket.fund', { contract: lost.contractHex, needMsat: '120000', session: 'ab'.repeat(32), order: 0 });
  assert.deepEqual([gone.ok, gone.funded, gone.next], [false, true, undefined], 'a browser that forgot it does not say that nothing was paid');
  const short = await late(5 * MIN); assert.equal(short.r.ok, false); assert.equal(short.r.next, undefined); assert.match(short.r.why, /5 are needed/);
  const s = scene({ openMs: 8 * 60 * MIN }), b = await s.open(); s.S.off = [5, 6]; await s.fund(b); s.at(3 * MIN); const still = await s.fund(b); assert.equal(still.next, undefined, 'too few seats are there: the next order would find no more');
});
test('#7307 two entries of one round: a pocket each, held, taken, given back and kept over a reload apart from each other; an entry never gets two', async () => {
  const s = scene(), a = await s.open(), session = 'ab'.repeat(32), fund = (t, order) => fundWhenRead(t, { contract: s.contractHex, needMsat: '120000', session, order }), states = async (t) => (await t.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort();
  const one = await fund(a, 0), two = await fund(a, 1); assert.deepEqual([one.ok, two.ok, two.order], [true, true, 1], two.why); assert.notEqual(one.player, two.player); assert.notEqual(one.ecash, two.ecash); assert.equal(s.fed.sends.size, 2);
  for (const order of [0, 1]) assert.match((await fund(a, order)).why, /already funded/); assert.equal(s.fed.sends.size, 2, 'an entry is paid once');
  assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session, order: 0 })).ok, true); const back = await a.ask('pocket.return', { round: s.ridHex, session, order: 1, ecash: two.ecash }); assert.equal(back.ok, true, back.why); assert.deepEqual(await states(a), ['0 funded', '1 returned'], 'the first one is still in play');
  const b = await s.open(); assert.deepEqual(await states(b), ['0 funded', '1 returned'], 'after a reload'); assert.match((await fund(b, 0)).why, /already funded|paid/); const again = await fund(b, 1); assert.equal(again.ok, true, again.why);
});
test('#7307 an older lobby names the round alone: "taken" is the newest funded pocket, notes given back go by the notes, and notes of no pocket move nothing', async () => {
  const s = scene(), a = await s.open(), session = 'ab'.repeat(32), fund = (order) => fundWhenRead(a, { contract: s.contractHex, needMsat: '120000', session, order }), states = async () => (await a.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort();
  const one = await fund(0), two = await fund(1); assert.deepEqual([one.ok, two.ok], [true, true], two.why);
  assert.equal((await a.ask('pocket.taken', { round: s.ridHex, session })).ok, true); s.fed.notes.delete(two.ecash);
  const no = await a.ask('pocket.return', { round: s.ridHex, session, ecash: 'notes of nobody' }); assert.equal(no.ok, false); assert.match(no.why, /nothing was moved/); assert.deepEqual(await states(), ['0 funded', '1 funded']);
  const back = await a.ask('pocket.return', { round: s.ridHex, session, ecash: one.ecash }); assert.equal(back.ok, true, back.why); assert.deepEqual(await states(), ['0 returned', '1 funded'], 'the first one came back, the second is still in play');
});
test('#7307 notes handed in with "receive" mark the pocket of their order, never the round\'s other one', async () => {
  const s = scene(), a = await s.open(), session = 'ab'.repeat(32), fund = (order) => fundWhenRead(a, { contract: s.contractHex, needMsat: '120000', session, order }), states = async () => (await a.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort();
  await fund(0); const two = await fund(1); assert.equal(two.ok, true, two.why);
  const r = await a.ask('receive', { round: s.ridHex, order: 1, ecash: two.ecash }); assert.equal(r.ok, true, r.why); assert.deepEqual(await states(), ['0 funded', '1 returned']);
});
test('#7307 the lobby names the entry whose pocket it takes, gives back and reports: a second order whose notes it could not take is given back as the second', async () => {
  const s = scene(), a = await whenRead(await s.open()), P = a.lobby(), take = async (ecash) => { s.fed.notes.delete(ecash); return { state: 'Success' }; };
  assert.equal((await P.fund({ contractHex: s.contractHex, needMsat: 120000n, order: 0, receive: take })).ok, true); const no = await P.fund({ contractHex: s.contractHex, needMsat: 120000n, order: 1, receive: async () => { throw new Error('the wallet is busy'); } }); assert.deepEqual([no.ok, no.returned], [false, true], no.why);
  assert.deepEqual((await a.ask('pockets')).pockets.map((p) => `${p.order} ${p.state}`).sort(), ['0 funded', '1 returned']); assert.equal((await P.fund({ contractHex: s.contractHex, needMsat: 120000n, order: 1, receive: take })).ok, true, 'and it can be tried again');
});
