// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074 and #6063 (devnet 2026-12-22): the seat that hosts Next Block dies between the stake and the session, and a tab reloaded after the run's end.
// The hosted shell's own functions (tools/hosted-nextblock/shell.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(process.env.NB_SHELL || new URL('../../../tools/hosted-nextblock/shell.js', import.meta.url), 'utf8');
const W = {}; new Function('window', 'globalThis', 'self', 'document', SRC)(W, W, W, undefined);
const S = W.NB_HOSTED, wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
// the live form: several seats behind one host, told apart by the path; the round's own list names other addresses
const HOST = 'https://seat-host.tail0000aa.example', bond = (n) => ({ nbNode: `node${n}` }), same = (b, c) => b.nbNode === c.homeNode;
/** Client.at over a list of bonds: the first one's seat. `gone` answers 502, `silent` never, `no` refuses in its own words. */
function world({ gone = [], silent = [], no = [] } = {}) {
  const w = { proved: [], asked: [] };
  w.at = async (bonds) => { if (!bonds.length) throw new Error('no bond proves'); w.proved.push(bonds[0].nbNode); return { homeNode: bonds[0].nbNode, base: `${HOST}/${bonds[0].nbNode.replace('node', 'guardian-seat')}` }; };
  w.take = async (c) => { const n = Number(/seat(\d)/.exec(c.base)[1]); w.asked.push(n); if (silent.includes(n)) return new Promise(() => {});
    if (gone.includes(n)) throw new Error('the node did not take the round: its address answered 502'); if (no.includes(n)) throw new Error('the node refused the round: not one of mine'); return 'rid'; };
  return w;
}

test('#6074 a seat that is gone, or answers nothing, is left out: the session goes to the next one that takes the round', async () => {
  const w = world({ gone: [1], silent: [2] });
  const c = await S.seatThatTakes(w.at, [bond(1), bond(2), bond(3)], w.take, same, 60);
  assert.equal(c.base, `${HOST}/guardian-seat3`); assert.deepEqual(w.asked, [1, 2, 3]);
});
test('#6074 #6090 a seat that takes it is kept; one that refuses (just restarted) is left out, and when all refuse the first one\'s words are said', async () => {
  const w = world(); assert.equal((await S.seatThatTakes(w.at, [bond(1), bond(2)], w.take, same, 60)).base, `${HOST}/guardian-seat1`); assert.deepEqual(w.asked, [1]);
  const x = world({ no: [1] }); assert.equal((await S.seatThatTakes(x.at, [bond(1), bond(2)], x.take, same, 60)).base, `${HOST}/guardian-seat2`); assert.deepEqual(x.asked, [1, 2]);
  const y = world({ gone: [1], no: [2, 3] }); assert.equal((await S.seatThatTakes(y.at, [bond(1), bond(2), bond(3)], y.take, same, 60)).base, `${HOST}/guardian-seat2`); assert.deepEqual(y.asked, [1, 2, 3]);
});
test('#6074 the seat that failed is left out even when it was not the first of the list, and when nobody knows which bond it was', async () => {
  const w = world({ gone: [2] }), at = w.at; w.at = async (bonds) => at(bonds.some((b) => b.nbNode === 'node2') ? [bond(2), ...bonds] : bonds);
  const c = await S.seatThatTakes(w.at, [bond(1), bond(2), bond(3)], w.take, same, 60);
  assert.equal(c.homeNode, 'node1'); assert.deepEqual(w.asked, [2, 1], 'node 2 is out, node 1 stays in');
  const x = world({ gone: [1] }); assert.equal((await S.seatThatTakes(x.at, [bond(1), bond(2)], x.take, () => false, 60)).homeNode, 'node2');
});
test('#6074 a seat is asked at its own door, path and all: the host alone is nobody (live 2026-12-22)', () => {
  assert.equal(S.doorOf('wss://seat-host.tail0000aa.example/guardian-5/'), `${HOST}/guardian-5`); assert.equal(S.doorOf('https://seat3.example'), 'https://seat3.example');
  assert.equal(S.doorOf('ftp://x'), null); assert.equal(S.doorOf('nothing'), null);
  assert.match(SRC, /realFetch\(doorOf\(base\) \+ '\/hosting\/ready/); assert.doesNotMatch(SRC, /httpOf\(client\.base\)/, 'no question goes to the host alone');
});
test('#6074 the built bridge drives on past a dead seat, waits while the run is resumed, and with nobody else to send to', () => {
  const c = { state: 'opening', peers: ['b'], resuming: false }; S.drivesOn(c);
  assert.equal(c.state, 'opening'); c.state = 'ready'; assert.equal(c.state, 'ready');
  c.state = 'dropped'; assert.equal(c.state, 'ready'); assert.equal(c.linkState, 'dropped');
  c.resuming = true; assert.equal(c.state, 'dropped'); c.resuming = false; c.peers = []; assert.equal(c.state, 'dropped'); c.peers = ['b']; c.state = 'ended'; assert.equal(c.state, 'ended');
});
test('#6074 the whole run is what the player drove, not what had left the tab when it ended', () => {
  assert.equal(S.runTicksOf({ nextTick: 1500, offered: 4920, joinedEntry: { joinTick: 1061 } }), 3859); assert.equal(S.runTicksOf({ nextTick: 4920, offered: 4920, joinedEntry: { joinTick: 1061 } }), 3859);
});
test('#6074 every seat gone: it ends, with a client whose refusal is said', async () => {
  const w = world({ gone: [1, 2, 3] }), c = await S.seatThatTakes(w.at, [bond(1), bond(2), bond(3)], w.take, same, 60);
  assert.ok(c && c.base); assert.deepEqual(w.asked, [1, 2, 3]);
});
test('#6074 starting over: a hoster that answers is loaded again, a dead one is never; the move to the next rank is not overtaken by a reload', async () => {
  const run = async (answers, { closesAfter = Infinity } = {}) => { const did = []; let moved = false, n = 0;
    await S.startOver({ everyMs: 1, open: () => n < closesAfter, moved: () => moved, reload: () => did.push('reload'), end: (why) => did.push(`end: ${why}`),
      ask: async () => { const a = answers[Math.min(n++, answers.length - 1)]; if (a === 'answers') return { ok: true }; if (a === 'moves') { moved = true; did.push('next rank'); } throw new Error(a === 'moves' ? 'moved to rank 2' : 'no other node of the round stands'); } });
    return did; };
  assert.deepEqual(await run(['answers']), ['reload']);
  assert.deepEqual(await run(['moves']), ['next rank'], 'a reload here would load the dead address');
  assert.deepEqual(await run(['none', 'none', 'moves']), ['next rank'], 'asked again until a node stands');
  assert.deepEqual(await run(['none'], { closesAfter: 3 }), ['end: no other node of the round stands']);
  assert.match(SRC, /cache: 'no-store' \}\)\); \}, needed\); \}, end: end \}\);/, 'the hoster itself is asked, not the browser\'s copy of a file');
});
test('#6074 the seat dies after it took the round, before the socket opens: said as gone within seconds; a slow line is waited for', async () => {
  const never = () => new Promise(() => {}), o = (alive) => ({ firstMs: 5, everyMs: 5, alive });
  await assert.rejects(S.connectWhileAlive(never, o(async () => false)), (e) => S.seatGone(e.message));
  await assert.rejects(S.connectWhileAlive(never, o(async () => { throw new Error('Failed to fetch'); })), (e) => S.seatGone(e.message));
  let asked = 0;   // the seat is there and the socket needs long: opened, never given up
  assert.equal(await S.connectWhileAlive(() => new Promise((ok) => setTimeout(() => ok('open'), 80)), o(async () => { asked++; return true; })), 'open'); assert.ok(asked >= 3);
  let n = 0;   // one missed answer between two good ones is no dead seat
  assert.equal(await S.connectWhileAlive(() => new Promise((ok) => setTimeout(() => ok('open'), 80)), o(async () => (n++ % 2) === 1)), 'open');
  await assert.rejects(S.connectWhileAlive(async () => { throw new Error('the node refused'); }, o(async () => true)), /the node refused/);
  assert.match(SRC, /client\.connectFirst = function \(opt\)/);
});
test('#6074 what counts as gone', () => {
  assert.equal(S.seatGone('the node did not take the round: its address answered 502'), true);
  assert.equal(S.seatGone('the node did not take the entry: its address answered 530'), true);
  assert.equal(S.seatGone('the node did not take the round: no answer (Failed to fetch)'), true);
  assert.equal(S.seatGone('the node refused the entry: that round\'s entry closed'), false); assert.equal(S.seatGone(''), false);
});
test('#6063 the ended run stays in the tab until it is safe: a reload makes it safe and plays nothing', () => {
  const kept = new Map(), tab = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) }, R = 'ab'.repeat(32);
  assert.equal(S.keptOver(tab, R), null);
  S.keepOver(tab, R, { word: 'FINISHING the core said DELIVERED at tick 3085', finalTick: 3085 });
  assert.deepEqual(S.keptOver(tab, R), { word: 'FINISHING the core said DELIVERED at tick 3085', finalTick: 3085 });
  S.forgetOver(tab, R); assert.equal(S.keptOver(tab, R), null);
  // in the page: the handoff goes only once the run is safe, no game is loaded for an ended run, and leaving is asked about until then
  const over = SRC.slice(SRC.indexOf('W.ARENA_RUN_OVER = function'), SRC.indexOf('// A RUN ALREADY BEGUN'));
  assert.doesNotMatch(over, /forgetHandoff/); assert.match(over, /keepOver\(sessionStorage/);
  assert.match(SRC, /var unity = ended0 \? new Promise\(function \(\) \{\}\) : createUnityInstance/);
  assert.match(SRC, /addEventListener\('beforeunload', function \(ev\) \{ if \(!asking\) return/);
  assert.equal((SRC.match(/location\.assign\(/g) || []).length, 1, 'every way out of the page goes through go()');
});
test('#6074 a jammed line is not a dead seat: silence counts only when another seat answers', async () => {
  const says = (m) => async (b) => { if (m[b] === 'throws') throw new Error('Failed to fetch'); return m[b]; }, there = (m, o = ['b', 'c']) => S.seatThere(says(m), 'a', o);
  assert.equal(await there({ a: 200, b: null, c: null }), true); assert.equal(await there({ a: 404, b: 200, c: 200 }), true, 'any word of its own is a yes');
  assert.equal(await there({ a: 502, b: null, c: null }), false, 'the proxy says the seat behind it is gone');
  assert.equal(await there({ a: null, b: null, c: 200 }), false); assert.equal(await there({ a: 'throws', b: 503, c: null }), false, 'any answer shows the line is up');
  assert.equal(await there({ a: null, b: null, c: null }), true, 'nobody answers: the line'); assert.equal(await there({ a: 'throws' }, []), true);
});
test('#6074 every seat slow behind a jammed line: the watch drops nothing; one silent seat among living ones is dropped', async () => {
  const run = async (others) => {
    const c = { linkState: 'ready', publishing: {}, ended: false, resuming: false, gone: 0, homeVanished() { c.gone++; c.linkState = 'dropped'; return true; } };
    const stop = S.watchHome(c, { lateMs: 30, everyMs: 10, alive: () => S.seatThere(async (b) => { await wait(20); return b === 'home' ? null : others; }, 'home', ['x', 'y']) });
    await wait(500); stop(); return c.gone;
  };
  assert.equal(await run(null), 0); assert.equal(await run(200), 1);
});
test('#6074 seats behind one host keep their paths: none is asked at the bare host, none is lost', () => {
  const N = (n) => n.repeat(64), h = { round: N('a'), committee: [{ node: N('1'), endpoint: 'wss://seat-host.tail0000aa.example/guardian-2/' }, { node: N('2'), endpoint: 'https://seat-host.tail0000aa.example/guardian-5' },
    { node: N('3'), endpoint: 'https://seat3.example' }, { node: N('4'), endpoint: 'ftp://x' }] };
  assert.deepEqual(S.seatsOf(h), [`${HOST}/guardian-2`, `${HOST}/guardian-5`, 'https://seat3.example']);
  assert.match(S.joinSearchOf(h), /guardian-2.*guardian-5/);
  const inside = S.seatsOf(h); for (const u of [`${HOST}/guardian-5/price-samples?round=1`, 'wss://seat-host.tail0000aa.example/guardian-2/play', 'https://seat3.example/headers']) assert.equal(S.outsideOf(u, 'https://seat3.example/play/x', inside), null, u);
  assert.equal(S.outsideOf(`${HOST}/guardian-7/entry`, 'https://seat3.example/play/x', inside).kind, 'none', 'another node behind that host stays outside');
});
test('#6126 what the tab signed goes along to the next hoster beside the handoff, and only this entry\'s', () => {
  const store = (o) => { const m = new Map(Object.entries(o)); return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), key: (i) => [...m.keys()][i], get length() { return m.size; } }; };
  const E = 'ab'.repeat(32), F = 'cd'.repeat(32), a = store({ [`arena.mark.${E}`]: '05aa', [`arena.batch.${E}.906`]: '01bb', [`arena.batch.${E}.912`]: '01cc', [`arena.mark.${F}`]: 'ff', 'arena.session.key.x': 'secret' });
  const sent = S.sentOf(a, E); assert.doesNotMatch(sent, /secret|ff/);
  const b = store({ [`arena.mark.${E}`]: '0501' }); assert.equal(S.takeSent(b, E, `#handoff=xyz${sent}`), 3);
  assert.deepEqual(Object.fromEntries(b.m), { [`arena.mark.${E}`]: '05aa', [`arena.batch.${E}.906`]: '01bb', [`arena.batch.${E}.912`]: '01cc' });
  assert.equal(S.sentOf(store({}), E), ''); assert.equal(S.takeSent(b, E, '#handoff=xyz'), 0);
  assert.match(SRC, /sentOf\(sessionStorage, h\.entry\)/); assert.match(SRC, /takeSent\(sessionStorage, h\.entry, hash0\)/);
});
test('#6126 a run this tab kept something of is taken back, also when no seat heard holds a tick; and it stops before it is copied for the next hoster', () => {
  assert.equal(S.begunHere({ begun: false, ticks: 0 }, ''), false); assert.equal(S.begunHere({ begun: true, ticks: 6 }, ''), true); assert.equal(S.begunHere({ begun: false, ticks: 0 }, '&sent=batch.0~01aa'), true);
  assert.match(SRC, /if \(begunHere\(run, sentOf\(sessionStorage, h\.entry\)\)\) \{ W\.ARENA_RESUME/);
  const a = SRC.slice(SRC.indexOf("var away = function (u) {")); assert.match(SRC, /away\(u\); \},\n      onMove/, 'the change of node goes that way'); assert.ok(a.indexOf('n.client.leave()') > 0 && a.indexOf('n.client.leave()') < a.indexOf('sentOf(sessionStorage'), 'left first, then copied');
});
