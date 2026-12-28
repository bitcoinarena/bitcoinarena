// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7601 (live round 3ede7cc7, 2026-12-25: a paid player was there 45 s before the start and read four whole chains at once, twice, each cut after 30 s and begun again): the whole chain from
// one seat, the newest headers from the others, and the same check. NB_HEADERS=<file> runs another headers.js, as the one before. Time and line are the test's own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockHashOf, HEADER_BYTES } from '../../arena-protocol/src/chain.js';
import { hash256 } from '../../arena-protocol/src/tx.js';
import { blockOf } from '../../arena-protocol/tools/bond.js';
import { Clock } from './seven-seats-sim.js';
const H = await import(process.env.NB_HEADERS || '../src/headers.js'), { agreedChain, httpProvider } = H, wanted = H.headersWantedUntil || (() => {});
const mine = (n, previous, seed) => { const out = []; let prev = previous; for (let i = 0; i < n; i++) { const { header } = blockOf(hash256, [new Uint8Array(32).fill((seed + i) & 255)], { previous: prev }); out.push(header); prev = blockHashOf(header); } return out; };
const grow = (chain, at, n, seed) => chain.slice(0, at).concat(mine(n, blockHashOf(chain[at - 1]), seed)), hex = (hs) => hs.map((h) => Buffer.from(blockHashOf(h)).toString('hex'));
const LONG = mine(14290, new Uint8Array(32), 1), ANCHOR = blockHashOf(LONG[0]), real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout, setInterval: globalThis.setInterval, clearInterval: globalThis.clearInterval, now: Date.now, timeout: AbortSignal.timeout };
/** A line of `bps` shared evenly by all that comes down it. `seat(i, chain, { hangs: until when it answers nothing, bps: its own })` -> a provider. */
function world({ bps }) {
  const c = new Clock(); c.install(); const t0 = c.t, flows = new Set(), w = { c, t0, bytes: 0, asks: [], now: () => c.t - t0 };
  const step = () => { const on = [...flows].filter((f) => w.now() >= f.from); for (const f of on) f.give(Math.min(bps / on.length, f.bps) / 10); c.at(100, step); }; c.at(100, step);
  w.seat = (name, chain, { hangs = 0, own = Infinity } = {}) => httpProvider(`https://${name}.example/headers`, { fetcher: (url, { signal }) => {
    const q = new URL(url).searchParams.get('from'), body = Buffer.concat(chain.slice(q === null ? 0 : Number(q))); w.asks.push([name, q === null ? 0 : Number(q), w.now()]);
    return new Promise((ok, no) => { signal.addEventListener('abort', () => no(new Error('ended'))); let at = 0, ctl; const f = { bps: own, from: Math.max(hangs, w.now() + 50), give(n) {
      if (!ctl) { ok(new Response(new ReadableStream({ start(x) { ctl = x; }, cancel() { flows.delete(f); } }), { status: 200, headers: q === null ? {} : { 'x-arena-headers-from': q } })); }
      const part = body.subarray(at, at + Math.max(1, Math.floor(n))); at += part.length; w.bytes += part.length; if (part.length) ctl.enqueue(new Uint8Array(part)); if (at >= body.length) { flows.delete(f); ctl.close(); } } };
    signal.addEventListener('abort', () => { flows.delete(f); try { if (ctl) ctl.error(new Error('ended')); } catch { /* over */ } }); flows.add(f); });
  } });
  w.until = async (p, ms) => { let got = null; p.then((x) => { got = { x, at: w.now() }; }, (e) => { got = { x: { ok: false, why: e.message }, at: w.now() }; }); while (!got && w.now() < ms) await c.run(c.t + 100); return got; };
  return w;
}
const back = () => { Object.assign(globalThis, { setTimeout: real.setTimeout, clearTimeout: real.clearTimeout, setInterval: real.setInterval, clearInterval: real.clearInterval }); Date.now = real.now; AbortSignal.timeout = real.timeout; Object.defineProperty(globalThis, 'performance', { value: performance, configurable: true, writable: true }); };
/** What a page reads at its start: the chain for the round's seed, then the session's, up to three times each as the library's callers do. */
const pageReads = async (providers, key) => { for (const what of ['seed', 'session']) { let r; for (let i = 0; i < 3; i++) { r = await agreedChain(providers, { anchor: ANCHOR, keep: key }); if (r.ok) break; } if (!r.ok) return { ok: false, why: `${what}: ${r.why}; ${r.refused}` }; } return { ok: true }; };
const START = 45000;
async function pages(name, w, list) { wanted(w.c.t + START); H.forgetAgreedChains(); const got = await Promise.all(list.map((p, i) => w.until(pageReads(p, `${name}${i}`), 200000))); wanted(0); console.log(`  FACTS ${name}: ${got.map((g) => (g ? `${g.x.ok ? 'agreed' : g.x.why.slice(0, 60)} after ${(g.at / 1000).toFixed(1)} s` : 'never')).join(', ')}; ${(w.bytes / 1e6).toFixed(2)} MB, ${w.asks.filter((a) => a[1] === 0).length} whole reads begun`); for (const g of got) { assert.ok(g && g.x.ok, `${name}: ${g && g.x.why}`); assert.ok(g.at < START - 10000, `after ${g.at} ms`); } return got; }

test('#7601 300 KB/s with two players on the line: both have the chain well before the start, each reads it once', async () => {
  const w = world({ bps: 300000 }); try { await pages('two players', w, [0, 1].map(() => [1, 2, 3, 4].map((i) => w.seat('s' + i, LONG)))); assert.ok(w.bytes < 2.1 * LONG.length * HEADER_BYTES, `${w.bytes} bytes`); } finally { back(); }
});
test('#7601 four seats that hang for 30 s', async () => { const w = world({ bps: 2000000 }); try { await pages('all hang', w, [[1, 2, 3, 4].map((i) => w.seat('s' + i, LONG, { hangs: 30000 }))]); } finally { back(); } });
test('#7601 the first seat trickles, or sends nothing for good, or stops half way: the next goes on from where it was', async () => {
  for (const [name, o] of [['trickles', { own: 2000 }], ['silent', { hangs: 1e9 }]]) { const w = world({ bps: 300000 }); try { await pages(name, w, [[w.seat('s1', LONG, o), ...[2, 3, 4].map((i) => w.seat('s' + i, LONG))]]); assert.ok(w.bytes < 1.1 * LONG.length * HEADER_BYTES, `${w.bytes}`); } finally { back(); } }
  const w = world({ bps: 300000 }), half = w.seat('s1', LONG), stops = Object.assign((ask, o) => half(ask, { ...o, onProgress: () => { o.onProgress(); if (o.from === undefined && o.sofar && o.sofar.bytes && o.sofar.bytes() > 500000) w.c.at(0, () => { fail(new Error('the connection broke')); }); } }), { tag: half.tag, delta: true }); let fail; const s1 = Object.assign((ask, o) => Promise.race([stops(ask, o), new Promise((_, no) => { fail = no; })]), { tag: half.tag, delta: true });
  try { await pages('breaks off', w, [[s1, ...[2, 3, 4].map((i) => w.seat('s' + i, LONG))]]); const second = w.asks.find((a) => a[0] === 's2'); if (H.headersWantedUntil) assert.ok(second[1] > 5000, `from height ${second[1]}`); } finally { back(); }
});
/** Four seats read whole and side by side, as before: the same function with providers that know no `from`. */
const whole = (chains, o) => agreedChain(chains.map((c, i) => Object.assign(async () => c, { tag: 's' + i })), o);
const providersOf = (chains, asks = []) => chains.map((c, i) => httpProvider(`https://s${i}.example/headers`, { fetcher: async (url) => { const q = new URL(url).searchParams.get('from'); asks.push([i, q]); return new Response(Buffer.concat(c.slice(q === null ? 0 : Number(q))), { headers: q === null ? {} : { 'x-arena-headers-from': q } }); } }));
const staged = (chains, o, asks) => agreedChain(providersOf(chains, asks), o);
const said = (r) => ({ ok: r.ok, headers: r.ok ? hex(r.headers) : null, agreed: r.agreed, split: r.split || 0, refused: (r.ok ? r.refused : [r.refused || r.why]).length });
test('#6017 a fresh read: one seat answers the whole chain, the other three only the headers past it, and they agree', async () => {
  H.forgetAgreedChains(); const chain = LONG.slice(0, 300), asks = [], r = await staged([chain, chain, chain, chain], { anchor: ANCHOR, keep: 'net-6017a' }, asks);
  assert.equal(r.ok, true, `${r.why} ${r.refused || ''}`); assert.equal(r.headers.length, 300);
  assert.equal(asks.filter((x) => x[1] === null).length, 1, `whole answers for one fresh read of four seats: ${JSON.stringify(asks)}`);
  assert.equal(r.deltaReads, 0);   // counts answers on a chain held before this read
  const sent = asks.reduce((n, x) => n + Math.max(0, 300 - Number(x[1])), 0); assert.ok(sent <= 300 + 3 * (H.DELTA_BACK_BLOCKS + 1), `${sent} headers`);
});
test('#6017 the first seat never answers, or serves a chain without the anchor: one of the others is read whole, and only one', async () => {
  const chain = LONG.slice(0, 40), never = Object.assign(() => new Promise(() => {}), { tag: 'never.example', delta: true });   // it does not heed the abort either
  for (const [name, first, o] of [['silent', () => never, { timeoutMs: 150 }], ['no anchor', (p) => p, {}]]) {
    H.forgetAgreedChains(); const asks = [], [bad, ...good] = providersOf([LONG.slice(1, 41), chain, chain, chain], asks), r = await agreedChain([first(bad), ...good], { anchor: ANCHOR, keep: `net-6017 ${name}`, ...o });
    assert.equal(r.ok, true, `${name}: ${r.why} ${r.refused || ''}`); assert.deepEqual(hex(r.headers), hex(chain), name); assert.equal(asks.filter((x) => x[0] > 0 && x[1] === null).length, 1, `${name}: ${JSON.stringify(asks)}`);
  }
  H.forgetAgreedChains();
});
test('#7601 a lying first seat: a shorter chain, another branch, bad work, free headers on top, no anchor: the answer is the one four whole reads give', async () => {
  const honest = LONG.slice(0, 80), badAt = (i) => { const bad = honest.slice(); bad[i] = Uint8Array.from(bad[i]); bad[i][76] ^= 1; return bad; }; const lies = { 'a shorter chain': honest.slice(0, 40), 'a little shorter': honest.slice(0, 75), 'another branch, more work': grow(honest, 30, 70, 90), 'a branch at the tip': grow(honest, 74, 9, 91), 'bad work': badAt(75), 'free headers on top': grow(honest, 80, 15, 92), 'no anchor': mine(80, new Uint8Array(32).fill(9), 5), 'one header': honest.slice(0, 1) };
  for (const [name, lie] of Object.entries(lies)) for (const place of [0, 2]) {
    const chains = [honest, honest, honest, honest]; chains[place] = lie; const asks = [], a = await staged(chains, { anchor: ANCHOR }, asks), b = await whole(chains, { anchor: ANCHOR });
    assert.deepEqual(said(a), said(b), name); assert.equal(a.ok, true, name); assert.deepEqual(hex(a.headers).slice(0, 74), hex(honest).slice(0, 74)); assert.ok(asks.filter((x) => x[1] === null).length <= 2, `${name}: ${JSON.stringify(asks)}`);
  }
});
test('#7601 bad work far below the tip: refused in the seat that is read whole; in another it is never asked for, and what that seat does say names the honest chain by its hash', async () => {
  const honest = LONG.slice(0, 80), bad = honest.slice(); bad[40] = Uint8Array.from(bad[40]); bad[40][76] ^= 1; const first = await staged([bad, honest, honest, honest], { anchor: ANCHOR }), other = await staged([honest, bad, honest, honest], { anchor: ANCHOR });
  for (const r of [first, other]) assert.deepEqual(hex(r.headers), hex(honest)); assert.equal(first.refused.length, 1); assert.equal(first.agreed, 3); assert.equal(other.refused.length, 0);
});
test('#7601 the same answer as four whole reads for 300 random sets of chains, lying seats, colluding ones and seats behind among them', async () => {
  let s = 7; const r = (n) => { s = (s * 1103515245 + 12345) & 0x7fffffff; return (s >> 8) % n; }, base = LONG.slice(0, 90); let ok = 0, no = 0;
  for (let k = 0; k < 300; k++) {
    const pool = [base]; for (let i = 0; i < 2; i++) pool.push(grow(base, 20 + r(70), 1 + r(40), 100 + r(100))); const pick = () => { const c = pool[r(4) ? 0 : 1 + r(2)]; return r(3) ? c : c.slice(0, Math.max(2, c.length - r(20))); };
    const chains = [pick(), pick(), pick(), pick()].slice(0, 2 + r(3)), proven = r(4) ? undefined : pool[r(3)].slice(0, 60), a = await staged(chains, { anchor: ANCHOR, proven }), b = await whole(chains, { anchor: ANCHOR }); assert.deepEqual(said(a), said(b), `set ${k}`); if (a.ok) ok++; else no++;
  }
  console.log(`  FACTS agreed ${ok}, refused ${no}`); assert.ok(ok > 50 && no > 5);
});

test('#7601 three seats agree: a fourth that trickles, stands on another branch, or both, is waited for 3 s more and no longer; what it says in time is weighed, and what comes too late is asked for at the next read', async () => {
  const deep = grow(LONG, 14000, 400, 90), more = async (own, bps) => { const w = world({ bps }); try { H.forgetAgreedChains(); wanted(w.c.t + 65000);
    const seats = [1, 2, 3].map((i) => w.seat('s' + i, LONG)).concat(w.seat('s4', deep, { own })), a = await w.until(agreedChain(seats, { anchor: ANCHOR, keep: 'm' }), 200000), n = w.asks.length, b = await w.until(agreedChain(seats, { anchor: ANCHOR, keep: 'm' }), 400000);
    return { a, b, again: w.asks.slice(n).filter((x) => x[0] === 's4') }; } finally { wanted(0); back(); } };
  const all = await whole([LONG, LONG, LONG, deep], { anchor: ANCHOR });
  for (const own of [200, 12000]) { const { a, b, again } = await more(own, 1000000); console.log(`  FACTS another branch at ${own} B/s: ${a.at} ms, the next read ${b.at - a.at} ms`); assert.ok(a.x.ok && b.x.ok); assert.ok(a.at < 10000, `${a.at} ms`); assert.ok(b.at - a.at < 5000);
    assert.deepEqual(hex(a.x.headers.slice(-20)), hex(all.headers.slice(-20)), 'the answer is the one with everybody heard'); assert.equal(a.x.agreed, 3); assert.match(a.x.refused.join(), /not waited for any longer/); assert.ok(again.length >= 1, 'and it is asked again at the next read'); }
  const quick = await more(Infinity, 20000000); assert.equal(quick.a.x.agreed, 3); assert.match(quick.a.x.refused.join(), /do not agree on the chain/, 'heard in time: weighed, and set aside by the rule'); assert.deepEqual(hex(quick.a.x.headers.slice(-20)), hex(all.headers.slice(-20)));
});
test('#7601 two seats against two: nobody has more than half, so nobody is hurried, and the answer waits for all', async () => {
  const deep = grow(LONG, 14000, 400, 90), w = world({ bps: 4000000 }); try { H.forgetAgreedChains(); const got = await w.until(agreedChain([w.seat('a', LONG), w.seat('b', deep, { own: 150000 }), w.seat('c', LONG), w.seat('d', deep)], { anchor: ANCHOR }), 200000), all = await whole([LONG, deep, LONG, deep], { anchor: ANCHOR }); assert.deepEqual(said(got.x), said(all)); } finally { back(); }
});

test('#7601 two seats against two: whoever is fast, no answer or the one with everybody heard, and never the liars\'', async () => {
  const deep = grow(LONG, 14000, 400, 90), all = await whole([LONG, LONG, deep, deep], { anchor: ANCHOR }); assert.equal(all.ok, false, 'everybody heard: no answer');
  for (const [name, fast, slow] of [['the honest ones are fast', LONG, deep], ['the liars are fast', deep, LONG]]) for (const own of [200, 12000, 200000]) {
    const w = world({ bps: 1000000 }); try { wanted(w.c.t + 65000); H.forgetAgreedChains(); const got = await w.until(agreedChain([w.seat('a', fast), w.seat('b', fast), w.seat('c', slow, { own }), w.seat('d', slow, { own })], { anchor: ANCHOR }), 300000); wanted(0);
      console.log(`  FACTS two against two, ${name}, the others at ${own} B/s: ${got.x.ok ? 'AGREED' : 'no answer'} after ${got.at} ms`); assert.equal(got.x.ok, false); assert.ok(got.at < 13000, `${got.at} ms`); } finally { wanted(0); back(); }
  }
});
test('#7601 two agree, the others stand apart from each other: 10 s, then the two; when more than half agree on the tip before that, 400 ms (#6928), and 3 s when they agree only below it', async () => {
  const w = world({ bps: 1000000 }); try { wanted(w.c.t + 65000); H.forgetAgreedChains(); const got = await w.until(agreedChain([w.seat('a', LONG), w.seat('b', LONG), w.seat('c', grow(LONG, 13900, 400, 40), { own: 200 }), w.seat('d', LONG, { hangs: 6000 })], { anchor: ANCHOR }), 300000); assert.ok(got.x.ok); assert.equal(got.x.agreed, 3); assert.ok(got.at > 6000 && got.at < 7000, `${got.at} ms: the third at 6 s, and 400 ms`); } finally { wanted(0); back(); }
  const v = world({ bps: 1000000 }); try { wanted(v.c.t + 65000); H.forgetAgreedChains(); const got = await v.until(agreedChain([v.seat('a', LONG), v.seat('b', LONG), v.seat('c', grow(LONG, 13900, 400, 40), { own: 200 }), v.seat('d', LONG.slice(0, -5), { hangs: 6000 })], { anchor: ANCHOR }), 300000); assert.ok(got.x.ok); assert.ok(got.at > 8000 && got.at < 10500, `${got.at} ms: the third, five blocks behind, at 6 s, and 3 s`); } finally { wanted(0); back(); }
});
test('#7601 seats behind a door that knows only the plain address (404 or 400 to the newest headers alone) are read whole, and answer as four whole reads do', async () => {
  const honest = LONG.slice(0, 80), other = grow(honest, 30, 70, 90), door = (chains, status) => agreedChain(chains.map((c, i) => httpProvider(`https://s${i}.example/headers`, { fetcher: async (url) => (url.endsWith('/headers') ? new Response(Buffer.concat(c)) : new Response('no', { status })) })), { anchor: ANCHOR });
  for (const status of [400, 404]) for (const chains of [[honest, honest, honest, honest], [other, honest, honest, honest], [honest, honest, other, other], [honest, honest]]) { H.forgetAgreedChains(); assert.deepEqual(said(await door(chains, status)), said(await whole(chains, { anchor: ANCHOR })), `${status}`); }
});
