// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// kanban #7645: the start of a run with seven real seats and the real client in real time, through the close: seats that stand still around the start, a player who begins late, his line cut, one lying seat. What does each
// seat sign? The door sweep passes over a round without a stake, so its look is made here as server.js doorSweep makes it: every 5 s from the door's time on (20 s after the start; from kanban #7651 on 5 s after round.js lastFirstMarkMs), the same seat again after 15 s, unless it holds a result or a
// first mark. A probe run by hand, never by CI: node --test tools/start-real-seats-7645.mjs with NB_REAL=1 or NB_CASE. NB_CLIENT: another client; NB_CASE: only the cases whose name has these words; NB_TABLE: they are printed and nothing is asked of them.
import { test } from 'node:test'; import { readFileSync } from 'node:fs'; import assert from 'node:assert/strict'; import { WebSocket } from 'ws';
import { rig, START, cut, wait } from '../test/marks-rig-6074.js';
import { CORE } from '../../arena-node/test/cores/counter-core.js'; import { assumeAssigned } from '../../arena-node/test/assignment.js';
import { seedWordForEntry } from '../../arena-protocol/src/seed.js'; import { toHex } from '../../arena-protocol/src/hash.js';
import * as roundJs from '../../arena-node/src/round.js';
import { decodePlayerResult, splitSignedResult } from '../../arena-protocol/src/result.js';
const FULL = 2400, WHO = process.env.NB_NAME || 'this client', TABLE = !!process.env.NB_TABLE, ONLY = process.env.NB_CASE || '';
/** `silent`: [[seat, from, to], ...] ms after the start, in which that seat stands still; `len`: the run's length in ticks; `late`: ms after the start at which the first tick runs; `still`: [seats, until ms]; `line`: [from, to] the player's line is cut; `liar`: a seat that refuses every mark. */
async function round(name, { late = 200, still = [[], 0], line = null, liar = null, never = false, silent = [], len: LEN = FULL }) {
  const clock = { t0: Date.now() + 1500, get ms() { return Number(START) + Date.now() - this.t0; } }, r = await rig({ clock, length: LEN }), { client: c, seats, fronts, rid, eid } = r; c.now = () => clock.ms;
  const st = CORE.start(seedWordForEntry(r.entry, new Uint8Array(32).fill(0xbe)), { target: 65536 * LEN, ticks: LEN }), at = () => Date.now() - clock.t0, slept = still[0], asleep = new Set(slept), looked = new Map(), looks = [], timers = [], wakes = [];
  const own = (s) => s.round.results(rid, eid).filter((x) => toHex(new Uint8Array(x.nodePubkey)) === toHex(s.round.pubkey)).map((x) => decodePlayerResult(splitSignedResult(new Uint8Array(x.bytes)).body)).map((x) => `${x.outcome} ${x.score / 65536}`)[0] || (s.round.entryVoid(eid) ? 'VOID' : null);
  const later = (ms, f) => timers.push(setTimeout(f, Math.max(0, ms - at())));
  try {
    seats.forEach((s, i) => { assumeAssigned(s.round, rid, r.contract.nodes); s.verifier.peers = r.bases.filter((_, k) => k !== i); });
    for (const i of asleep) { let ok; const p = new Promise((x) => { ok = x; }); fronts[i].mute = p; fronts[i].frozen = p; later(still[1], () => { fronts[i].mute = null; fronts[i].frozen = null; asleep.delete(i); ok(); }); }
    for (const [i, from, to] of silent) later(from, () => { let ok; const p = new Promise((x) => { ok = x; }); wakes.push(ok); fronts[i].mute = p; fronts[i].frozen = p; asleep.add(i); later(to, () => { if (fronts[i].mute === p) { fronts[i].mute = null; fronts[i].frozen = null; asleep.delete(i); } ok(); }); });
    if (line) { later(line[0], () => fronts.forEach((f) => cut(f, true))); later(line[1], () => fronts.forEach((f) => cut(f, false))); }
    if (liar !== null) fronts[liar].refuse = 'error the checkpoint does not follow the chain head';
    const door = roundJs.lastFirstMarkMs ? Number(roundJs.lastFirstMarkMs(r.contract, 0)) + 5000 - Number(START) : 20000;
    const sweep = setInterval(() => seats.forEach((s, i) => { if (at() < door || asleep.has(i) || at() - (looked.get(i) || -1e9) < 15000 || s.round.hasResult(rid, eid, s.round.pubkey) || s.round.firstMarkHeld(rid, eid)) return; looked.set(i, at()); looks.push(s.verifier.retryClose(rid, eid).catch(() => {})); }), 5000); timers.push(sweep);
    const when = seats.map(() => ({})); let sent = null; timers.push(setInterval(() => { if (sent === null && [...c.marks.values()].length) sent = at(); seats.forEach((s, i) => { if (!when[i].mark && s.round.firstMarkHeld(rid, eid)) when[i].mark = at(); if (!when[i].sign && own(s)) when[i].sign = at(); }); }, 25));
    while (at() < late) await wait(20);
    if (never) { while (at() < Math.max(door + 12000, still[1] + 20000)) await wait(100); }
    const t0 = Date.now(), shown = (t) => { while (st.ticks < t) CORE.step(st, [65536, 0, 0, 0, 0]); return CORE.stateHash(st); };
    if (!never) for (let t = 1; t <= LEN; t++) { while (Date.now() - t0 < t * 50 / 3) await wait(5); c.record([65536, t % 4096, 0, 0, 0]); if (t % 6 === 0) { const d = c.drain(); if (d && d.catch) d.catch(() => {}); } if (t % 60 === 0 && t < LEN) { const m = c.markNow(shown(t), t); if (m && m.catch) m.catch(() => {}); } }
    if (!never) c.finish({ stateHash: shown(LEN), tick: LEN, why: 'the core said DELIVERED' }).catch(() => {}); const early = seats.map(own);
    if (!never) for (const stop = Date.now() + (silent.length ? 30000 : 20000); Date.now() < stop && !(c.finalLink && c.witnessed(c.finalLink.id) >= 7 - (liar === null ? 0 : 1));) await wait(100);
    // a mark is taken for 25 s: what is silent longer than that after the end is awake for the close
    if (silent.length) { for (const f of fronts) { const p = f.mute; f.mute = null; f.frozen = null; void p; } for (const w of wakes) w(); asleep.clear(); await wait(1000); }
    clearInterval(sweep); await Promise.all(looks); for (const s of seats) await new Promise((ok, no) => { const w = new WebSocket(`ws://127.0.0.1:${s.port}/play`); w.on('open', () => w.send(`close ${toHex(rid)}`)); w.on('message', () => { w.close(); ok(); }); w.on('error', no); });
    for (const stop = Date.now() + (silent.length ? 40000 : 25000); Date.now() < stop && !seats.every(own);) await wait(200);
    const end = seats.map(own), good = end.filter((x) => x === `DELIVERED ${LEN}`).length, firsts = [...new Set(seats.map((s) => (s.round.firstMarkHeld(rid, eid) ? s.round.checkpoints(rid, eid).count : 0)))];
    const first = [...c.marks.values()].filter((m) => /^0+$/.test(m.prev)).map((m) => m.tick);
    console.log(`REAL ${name} | ${good >= 5 ? 'WINS' : 'LOST'} | ${good} x DELIVERED, ${end.filter((x) => x === 'VOID').length} VOID | first mark ${first.join('+') || '-'} | in the run [${early.map((x) => x || '-').join(', ')}] | after the close [${end.map((x) => x || 'nothing').join(', ')}] | marks held ${firsts} | ${WHO} | first mark signed at ${sent === null ? '-' : (sent / 1000).toFixed(1)} s, held from [${when.map((x) => (x.mark ? (x.mark / 1000).toFixed(1) : '-')).join(', ')}], the door from ${(door / 1000).toFixed(1)} s, looks from [${seats.map((_, i) => (looked.has(i) ? (looked.get(i) / 1000).toFixed(1) : '-')).join(', ')}], signed at [${when.map((x) => (x.sign ? (x.sign / 1000).toFixed(1) : '-')).join(', ')}]`);
    assert.ok(first.length <= 1, `first marks ${first}`); return { good, early, end };
  } finally { timers.forEach((t) => { clearTimeout(t); clearInterval(t); }); for (const f of fronts) { f.mute = null; f.frozen = null; } await r.close(c); }
}
const CASES = process.env.NB_COURSES ? JSON.parse(readFileSync(process.env.NB_COURSES, 'utf8')) : [['nothing still', {}]];   // NB_COURSES: a file with courses of its own, [[name, { silent, late, len }], ...]
if (!process.env.NB_COURSES) { for (const to of [22000, 25000, 28000]) for (const late of [200, 5000, 9000, 14000]) CASES.push([`three still until ${to / 1000} s, begun ${late / 1000} s`, { late, still: [[1, 2, 3], to] }]);
CASES.push(['home and two still until 25 s, begun 0.2 s', { still: [[0, 1, 2], 25000] }], ['home and two still until 22 s, begun 5 s', { late: 5000, still: [[0, 1, 2], 22000] }], ['home and two still until 28 s, begun 0.2 s', { still: [[0, 1, 2], 28000] }], ['line cut 5 to 9 s', { line: [5000, 9000] }], ['line cut 1 to 12 s, begun 0.2 s', { line: [1000, 12000] }], ['line cut 12 to 16 s, three still until 25 s', { line: [12000, 16000], still: [[1, 2, 3], 25000] }], ['three still until 41 s, begun 0.2 s', { still: [[1, 2, 3], 41000] }], ['he never starts', { never: true }], ['he never starts, three still until 25 s', { never: true, still: [[1, 2, 3], 25000] }], ['one lying seat', { liar: 5 }], ['one lying seat, two still until 25 s', { liar: 5, still: [[1, 2], 25000] }]);
}
test('#7645 real seats: he drives to the end, nobody signs him before it, and at least five seats sign DELIVERED', { concurrency: 4, skip: !process.env.NB_REAL && !process.env.NB_CASE && 'minutes long and in real time: NB_REAL=1, with the seats of kanban #7646 and #7651' }, (t) => Promise.all(CASES.filter(([n]) => ONLY.split(';').some((x) => n.includes(x))).map(([name, o]) => t.test(name, async () => {
  const { good, early, end } = await round(name, o); if (o.never) assert.ok(end.every((x) => x === 'FORFEIT 0'), `${end}`); else if (!TABLE && !/until 41 s/.test(name)) { assert.ok(good >= 5, `${good}`); assert.ok(early.every((x) => x === null), `signed in the run: ${early}`); } }))));
