// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #6074 (live 2026-12-22 23:46Z, round efb1699d): the files came from the browser's store, Unity ran before the round was read, found no core, and a paid entry was
// signed FORFEIT. The program waits for the round now, its files do not. (With the real build in a browser: tools/hosted-nextblock/start-order.mjs.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SRC = readFileSync(process.env.NB_SHELL || new URL('../../../tools/hosted-nextblock/shell.js', import.meta.url), 'utf8');
const W = {}; new Function('window', 'globalThis', 'self', 'document', SRC)(W, W, W, undefined);
const S = W.NB_HOSTED, tick = () => new Promise((ok) => setTimeout(ok, 5));
/** The start of the built framework (Emscripten's run, preRun and run dependencies) and of Unity's loader (the options copied in, its data file a dependency of its own). */
function build(options, dataMs) {
  let deps = 0, called = false; const M = { preRun: [], started: 0 }; Object.assign(M, options);
  M.addRunDependency = () => { deps++; if (M.monitorRunDependencies) M.monitorRunDependencies(deps); };
  const run = () => { if (deps > 0) return; while (M.preRun.length) M.preRun.shift()(M); if (deps > 0) return; if (!called) { called = true; M.started++; M.main(); } };
  M.removeRunDependency = () => { deps--; if (M.monitorRunDependencies) M.monitorRunDependencies(deps); if (deps === 0) run(); };
  M.preRun.push(() => { M.addRunDependency('dataUrl'); setTimeout(() => M.removeRunDependency('dataUrl'), dataMs); });
  return { M, run };
}
for (const [name, dataMs, roundMs] of [['the files at once, the round late', 1, 60], ['the round at once, the files late', 60, 1]])
  test(`#6074 ${name}: the program starts once, with the core in place`, async () => {
    let core = null, seen = [], ready, handed = new Promise((ok) => { ready = ok; });
    const { M, run } = build({ preRun: [S.heldUntil(handed)], main: () => seen.push(core) }, dataMs); run();
    setTimeout(() => { core = 'the core'; ready(); }, roundMs);
    await new Promise((ok) => setTimeout(ok, 30)); assert.equal(M.started, 0); await new Promise((ok) => setTimeout(ok, 90)); assert.deepEqual(seen, ['the core']);
  });
test('#6074 the round is there before the module asks: nothing hangs; it never comes: nothing starts', async () => {
  const a = build({ preRun: [S.heldUntil(Promise.resolve())], main: () => {} }, 1); a.run(); await tick(); await tick(); assert.equal(a.M.started, 1);
  const b = build({ preRun: [S.heldUntil(new Promise(() => {}))], main: () => {} }, 1); b.run(); await tick(); await tick(); await tick(); assert.equal(b.M.started, 0);
});
test('#6074 the shell lets it go only when everything the game reads is set, the chain last', () => {
  assert.match(SRC, /preRun: \[heldUntil\(handed\)\]/); assert.equal((SRC.match(/handedOver\(\);/g) || []).length, 1);
  const at = (x) => { const i = SRC.indexOf(x); assert.ok(i > 0, x); return i; }, go = at('handedOver();');
  for (const x of ['W.BLWP = W.NEXTBLOCK_CORE', 'W.ARENA_PRICES.wrap(W.BLWP)', 'W.ARENA_PRICES.watch(', 'W.ARENA_ROUND = round', 'W.ARENA_ENTRY = entry', 'W.ARENA_JOIN = Object.assign', 'W.ARENA_LOBBY_VIEW = function', 'W.ARENA_ENTRY_REFUSED = function',
    'W.ARENA_RUN_OVER = function', 'W.ARENA_RESUME = {', 'W.ARENA_NODES = inOrderOf', 'W.ARENA_CHAIN = { headers']) assert.ok(at(x) < go, `${x} comes before the start`);
});
test('#6074 the pinned build holds itself this way', { skip: !process.env.NB_HOSTED_DIR }, () => {
  const dir = process.env.NB_HOSTED_DIR, files = JSON.parse(readFileSync(join(dir, 'hosted.json'), 'utf8')).assets.filter((a) => a.type === 'js').map((a) => readFileSync(join(dir, a.file), 'utf8'));
  assert.ok(existsSync(join(dir, 'client.html')));
  assert.ok(files.some((f) => f.includes('function run(args=arguments_){if(runDependencies>0){return}preRun();if(runDependencies>0){return}') && f.includes('Module["addRunDependency"]=addRunDependency')), 'the framework');
  assert.ok(files.some((f) => f.includes('preRun:[],postRun:[]') && f.includes(',t)p[o]=t[o]') && f.includes('p.preRun.push(function(){p.addRunDependency("dataUrl")')), 'the loader');
});
test('#6890 a silent seat is not waited for alone: the others are asked beside it, a late first answer still counts', async () => {
  const wait = (ms, x) => new Promise((ok) => setTimeout(() => ok(x), ms)), asked = [], t0 = Date.now(), never = new Promise(() => {});
  assert.equal(await S.askBeside(['a', 'b', 'c'], (at) => { asked.push(at); return at === 'a' ? never : wait(5, at); }, 40), 'b'); assert.deepEqual(asked, ['a', 'b', 'c']); assert.ok(Date.now() - t0 < 1000);
  assert.equal(await S.askBeside(['a', 'b'], (at) => (at === 'a' ? wait(60, 'late a') : wait(400, 'b')), 20), 'late a');
  const n = []; assert.equal(await S.askBeside(['a', 'b', 'c'], (at) => { n.push(at); if (at === 'a') throw new Error('refused'); return at === 'b' ? null : at; }, 5000), 'c'); assert.deepEqual(n, ['a', 'b', 'c']);
  assert.equal(await S.askBeside(['a', 'b'], () => Promise.reject(new Error('gone')), 20), null); assert.equal(await S.askBeside([], () => 1, 20), null);
  const one = []; assert.equal(await S.askBeside(['a', 'b'], (at) => { one.push(at); return wait(5, at); }, 40), 'a'); await wait(80); assert.deepEqual(one, ['a']);
});
test('#6890 the shell asks no seat after the other without that', () => assert.ok(!/return j && Array\.isArray\(j\.entries\) \? j : ask\(i \+ 1\)/.test(SRC) && SRC.includes('return askBeside(from, function (at, heard, signal)')));
test('#6890 a long answer on a slow line is not silence: no second seat is asked; the seats asked beside a silent one are ended once one has answered whole', async () => {
  const parts = (n, ms, tail) => new Response(new ReadableStream({ async start(c) { for (let i = 0; i < n; i++) { await new Promise((ok) => setTimeout(ok, ms)); c.enqueue(new TextEncoder().encode(i ? ' ' : '{"entries":[')); } c.enqueue(new TextEncoder().encode(tail)); c.close(); } }));
  const slow = []; const j = await S.askBeside(['a', 'b', 'c'], (at, heard) => { slow.push(at); return S.jsonHeard(parts(8, 40, '"é"]}'), heard); }, 150);
  assert.deepEqual(j, { entries: ['é'] }); assert.deepEqual(slow, ['a'], 'one copy');
  const ended = [], won = await S.askBeside(['a', 'b', 'c'], (at, heard, signal) => new Promise((ok) => { signal.addEventListener('abort', () => { ended.push(at); ok(null); }); if (at === 'b') setTimeout(() => ok('b'), 20); }), 30);
  assert.equal(won, 'b'); await tick(); assert.deepEqual(ended.sort(), ['a', 'c']);
  const stuck = []; assert.equal(await S.askBeside(['a', 'b'], (at, heard) => { stuck.push(at); if (at === 'a') { heard(); return new Promise(() => {}); } return Promise.resolve('b'); }, 30), 'b'); assert.deepEqual(stuck, ['a', 'b'], 'one that stops in the middle is not waited for');
});
test('#6890 the round\'s seats are the handoff\'s committee, whatever list the answering seat wrote in', () => {
  const C = { toHex: (b) => Buffer.from(b).toString('hex'), fromHex: (x) => new Uint8Array(Buffer.from(x, 'hex')), roundId: (r) => C.fromHex(r.v1 ? 'ee'.repeat(32) : 'ab'.repeat(32)) };
  const key = (n) => String(n).repeat(64), seven = [3, 1, 2, 4, 5, 6, 7], h = { round: 'ab'.repeat(32), committee: [...seven, 1].map((n) => ({ node: key(n), endpoint: `https://s${n}.example` })) }, of = (ns, more) => ({ nodes: ns.map((n) => C.fromHex(key(n))), blockTicks: 4920, ...more });
  const good = of([1, 2, 3, 4, 5, 6, 7]); assert.equal(S.seatedAs(good, h, C).round, good); assert.equal(S.seatedAs(good, h, C).why, null);
  for (const [list, strange, missing] of [[[8, 9, 1], 2, 6], [[], 0, 7], [[1, 2, 3, 4, 5, 6, 7, 8], 1, 0]]) { const bad = of(list), got = S.seatedAs(bad, h, C);
    assert.deepEqual(got.round.nodes.map(C.toHex), [1, 2, 3, 4, 5, 6, 7].map(key)); assert.equal(got.round.blockTicks, 4920); assert.equal(got.why, `it lists ${strange} seats the draw does not have and leaves out ${missing}`); assert.equal(bad.nodes.length, list.length, 'the kept contract is not touched'); }
  const v1 = of([1, 2], { v1: true }); assert.equal(S.seatedAs(v1, h, C).round, v1);
  assert.ok(SRC.indexOf('seatedAs(named.round, h, C)') > 0 && SRC.indexOf('seatedAs(named.round, h, C)') < SRC.indexOf('W.ARENA_ROUND = round')); assert.ok(!SRC.includes('var round = named.round'));
});
// kanban #6083: a device clock that is wrong. In a browser with the real build: start-order.mjs slow40, ahead40, ahead600, jump.
const at7 = (at, trip = 100) => at.map((x, i) => ({ node: 'n' + i, at: x, trip }));
test('#6083 the middle of the seats\' clocks: one answer a member, two wrong ones of seven move nothing, too few say nothing', () => {
  const mid = (list, last, of = 7) => { const m = S.middleClock(list, of, last); return m && m.at; };
  assert.equal(mid(at7([100, 101, 102, 101, 100])), 101); assert.equal(mid(at7([100, 101, 102, 1e9, 1e9])), 102); assert.equal(mid(at7([100, 101, 102, -1e9, -1e9])), 100);
  assert.equal(mid(at7([100, 101, 102, 101])), null, 'four may still be joined by more'); assert.equal(mid(at7([100, 101, 102, 101]), true), 101); assert.equal(mid(at7([100, 101, 102]), true), null);
  assert.equal(mid([1, 2, 3, 4, 5].map((x) => ({ node: 'one', at: x, trip: 1 })), true), null, 'one seat with five addresses is one'); assert.equal(mid([], true, 0), null);
  assert.equal(mid(at7([-60000, -30000, 100, 101]), true), null, 'four, two of them slow: no three agree');
  assert.equal(mid([...at7([100, 101, 102, 101, 100]), { node: 'n5', at: -9000, trip: 18000 }, { node: 'n6', at: -9000, trip: 18000 }]), 101, 'quick answers go before slow ones');
  assert.equal(S.middleClock(at7([0, 0, 0, 0, 0], 8000), 7).slack, 4000);
});
/** A page, its device and its seats in one time: `right` ms go by; `sleep` moves the device and the seats and not the count. An ask is answered by hand. */
function world({ off = 0, trip = 100 } = {}) {
  const w = { right: 1_000_000, count: 500, off, asks: [], said: [], timers: [], D: null, begun: false };
  w.D = { now: () => w.right + w.off }; w.pass = (ms) => { w.right += ms; w.count += ms; const due = w.timers.filter((t) => (t.ms -= ms) <= 0); w.timers = w.timers.filter((t) => t.ms > 0); due.forEach((t) => t.f()); }; w.sleep = (ms) => { w.right += ms; };
  w.clock = S.seatsClock(w.D, () => w.count, (give) => new Promise((end) => { const t0 = w.count, time = w.right; w.asks.push({ end, answer: (i, err = 0) => give({ node: 'n' + i, at: time + err - t0, trip }), bad: () => give(null) }); }), 7, (x) => w.said.push(x), (f, ms) => w.timers.push({ f, ms }), () => w.begun);
  w.wrong = () => w.D.now() - w.right; w.all = async (n = 5, k = w.asks.length - 1) => { for (let i = 0; i < n; i++) w.asks[k].answer(i); w.asks[k].end(); await tick(); }; return w;
}
test('#6083 the page\'s clock is the seats\': behind, ahead, right, unknown; set in mid-run it moves nothing', async () => {
  for (const [off, n, taken] of [[-40000, 5, true], [40000, 5, true], [600000, 4, true], [1500, 5, false], [-40000, 3, false]]) {
    const w = world({ off }); await w.all(n); if (n > 3) await w.clock.ready; assert.equal(w.wrong(), taken ? 0 : off, `${off} ms off, ${n} seats`); assert.equal(w.said.length, 1);
    assert.match(w.said[0], n < 4 ? /^only 3 of 7 seats' times, 0 did not hold: the device's clock stays/ : new RegExp(`^${n} of 7 seats' times taken, 0 did not hold: this clock is ${(Math.abs(off) / 1000).toFixed(1)} s (behind|ahead of) theirs${taken ? ', theirs is taken' : ''}$`));
    if (n < 4) continue;
    w.pass(1000); w.clock.look(); assert.equal(w.asks.length, 1, 'nothing parted: nobody is asked'); const before = w.wrong();
    w.off += 600000; assert.equal(w.wrong(), before, 'the device\'s clock set in mid-run'); w.clock.look(); assert.equal(w.asks.length, 2); await w.all(); assert.equal(w.wrong(), before);
  }
  const f = world(); f.count += 0.7; assert.ok(Number.isInteger(f.D.now()), 'whole ms, as Date.now gives them');
});
test('#6083 the device sleeps before the start and wakes without network: asked again until the seats answer', async () => {
  const w = world(); await w.all(); w.sleep(40000); assert.equal(w.wrong(), -40000, 'the count stood'); w.clock.look(); assert.equal(w.asks.length, 2); w.asks[1].end(); await tick();
  assert.equal(w.wrong(), -40000); w.clock.look(); w.pass(1000); assert.equal(w.asks.length, 3, 'again after 1 s'); w.asks[2].end(); await tick(); w.pass(2000); assert.equal(w.asks.length, 4, 'and after 2 s more'); await w.all(); assert.equal(w.wrong(), 0);
  for (let i = 0; i < 9; i++) w.pass(5000); assert.equal(w.asks.length, 4, 'then nobody any more');
  const first = world({ off: -40000 }); let ready = 0; first.clock.ready.then(() => { ready++; }); first.asks[0].end(); await tick(); assert.equal(ready, 0, 'nothing is judged by the device\'s clock while the time may still come'); first.pass(1000); await first.all(); assert.equal(first.wrong(), 0, 'the very first ask failed'); assert.equal(ready, 1);
  for (const hang of [false, true]) { const none = world(); let on = 0; none.clock.ready.then(() => { on++; }); for (const ms of [1000, 2000, 4000, 1000]) { if (!hang) none.asks.at(-1).end(); await tick(); if (ms === 1000 && none.asks.length < 2) assert.equal(on, 0); none.pass(ms); await tick(); } assert.equal(on, 1, 'no seat says a time: the game is not held for good'); }
});
test('#6083 an answer to an ask from before the sleep undoes nothing, and counts for nothing', async () => {
  const w = world(); for (let i = 0; i < 5; i++) w.asks[0].answer(i); w.asks[0].end(); await tick(); w.sleep(40000); w.clock.look(); await w.all(); assert.equal(w.wrong(), 0); w.asks[0].answer(5); assert.equal(w.wrong(), 0);
  const x = world(); for (let i = 0; i < 3; i++) x.asks[0].answer(i); x.sleep(40000); x.asks[0].answer(3); x.asks[0].answer(4); assert.equal(x.asks.length, 2, 'the answer itself shows the sleep, before anyone looked'); x.asks[0].end(); await tick(); await x.all(); assert.equal(x.wrong(), 0);
});
test('#6901 once the run has begun the clock is set forward, never back: the game would count down to its start again', async () => {
  for (const [off, begun, left] of [[40000, true, 40000], [40000, false, 0], [-40000, true, 0]]) {
    const w = world({ off }); w.asks[0].end(); await tick(); w.begun = begun; w.pass(1000); await w.all(); assert.equal(w.wrong(), left); assert.equal(/not set back in mid-run$/.test(w.said.at(-1)), left > 0);
  }
  // begun is the bridge's word, never the page's own clock: no game, a session that waits for the start and counts its practice ticks, the run's world without a tick, a tick
  const body = /var begun = function \(\) \{ ([^\n]*) \};\n/.exec(SRC)[1], begun = (net) => new Function('W', body)({ unityInstance: net && { Module: net }, ARENA_JOIN: { held: false } });
  assert.deepEqual([null, {}, { arenaNet: { seen: 90 } }, { arenaNet: { inWorld: true, seen: 0 } }, { arenaNet: { inWorld: true, seen: 1 } }, { arenaRunNet: { inWorld: true, seen: 61 } }].map(begun), [false, false, false, false, true, true]);
  assert.ok(SRC.includes('if (!j.held && begun()) clearInterval(tick);'), 'the start is held again when the right time puts it ahead');
});
test('#6083 answers that took 8 s leave a right clock alone, and still put a wrong one right; answers that did not hold are said', async () => {
  const w = world({ trip: 8000 }); for (let i = 0; i < 5; i++) w.asks[0].answer(i, 4000); w.asks[0].end(); await tick(); assert.equal(w.wrong(), 0);
  const y = world({ trip: 8000, off: -40000 }); for (let i = 0; i < 5; i++) y.asks[0].answer(i, 4000); assert.ok(Math.abs(y.wrong()) <= 4000);
  const z = world(); for (let i = 0; i < 7; i++) z.asks[0].bad(); z.asks[0].end(); await tick(); assert.deepEqual(z.said, ['only 0 of 7 seats\' times, 7 did not hold: the device\'s clock stays until more answer']);
});
test('#6083 the shell asks before it reads any time of the round', () => {
  assert.match(SRC, /entryRead, alone, seatTime\.ready\]\)/); assert.match(SRC, /return !timeKnown \? Infinity :/, 'and the reads are not given up by the device\'s clock'); assert.match(SRC, /Promise\.all\(\[sessionKey, pub, seatTime\.ready\]\)/); assert.equal((SRC.match(/handoffDecode\([^;]*nowMs: 0 \}\)/g) || []).length, 2, 'the handoff\'s end is not judged by the device\'s clock');
  // `var clock` once hid the shell's function clock(ms): nothing was played, and only the browser said so
  const at = /^  (?:function (\w+)\(|var (\w+) = )/gm, names = [...SRC.matchAll(at)].map((m) => m[1] || m[2]); assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), [], 'no name of the shell is declared twice');
  assert.ok(SRC.indexOf('var seatTime = ') < SRC.indexOf('C.joinFromQuery(joinSearchOf(h))'));
});
